import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type AppConfig } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createDbPool, type DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import type { AdminActor } from '../../src/modules/admin/admin.types.js';
import {
  createPlatformBackup,
  preflightRestoreBackup,
  restorePlatformBackup,
  verifyBackupIntegrity,
} from '../../src/modules/ops/backup.service.js';
import { uploadAuthorizedFile, uploadNewFileVersion } from '../../src/modules/ops/files.service.js';
import { LocalFileStorageAdapter, setStorageAdapterForTests } from '../../src/modules/ops/storage.adapter.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';
import { findFreeLoopbackPort } from '../helpers/test-db.js';

const execFileAsync = promisify(execFile);

interface Pg18EphemeralCluster {
  name: string;
  port: number;
  dataDir: string;
  pwFile: string;
  superPassword: string;
  ownerPassword: string;
  appPassword: string;
  superUrl: string;
  config: AppConfig;
  ownerPool: DbPool;
  appPool: DbPool;
  stop: () => Promise<void>;
}

async function resolveExecutablePath(candidate: string): Promise<string | null> {
  if (path.isAbsolute(candidate)) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await execFileAsync('which', [candidate]);
    const resolved = stdout.trim();
    return resolved.length > 0 ? resolved : null;
  } catch {
    return null;
  }
}

async function resolvePg18ClientBinary(
  toolName: 'pg_dump' | 'pg_restore',
  explicitOverride: string | undefined
): Promise<string> {
  if (explicitOverride && explicitOverride.trim().length > 0) {
    const resolved = await resolveExecutablePath(explicitOverride.trim());
    if (!resolved) {
      throw new Error(`Configured ${toolName} override not found: ${explicitOverride}`);
    }
    const { stdout } = await execFileAsync(resolved, ['--version']);
    if (!/\b18\./.test(stdout)) {
      throw new Error(`Expected PostgreSQL 18.x ${toolName}, got: ${stdout.trim()}`);
    }
    return resolved;
  }

  const candidates = [
    `/opt/homebrew/opt/postgresql@18/bin/${toolName}`,
    `/usr/local/opt/postgresql@18/bin/${toolName}`,
    `/usr/lib/postgresql/18/bin/${toolName}`,
    toolName,
  ];
  for (const candidate of candidates) {
    const resolved = await resolveExecutablePath(candidate);
    if (!resolved) continue;
    try {
      const { stdout } = await execFileAsync(resolved, ['--version']);
      if (/\b18\./.test(stdout)) {
        return resolved;
      }
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    `PostgreSQL 18.x ${toolName} bulunamadı. Linux/CI için postgresql-client-18 (macOS için postgresql@18) kurun veya PG_DUMP_BIN / PG_RESTORE_BIN (ya da PG18_DUMP_BIN / PG18_RESTORE_BIN) ayarlayın.`
  );
}

async function resolvePg18Tools(): Promise<{ pgDumpBin: string; pgRestoreBin: string }> {
  const [pgDumpBin, pgRestoreBin] = await Promise.all([
    resolvePg18ClientBinary('pg_dump', process.env.PG18_DUMP_BIN || process.env.PG_DUMP_BIN),
    resolvePg18ClientBinary('pg_restore', process.env.PG18_RESTORE_BIN || process.env.PG_RESTORE_BIN),
  ]);
  return { pgDumpBin, pgRestoreBin };
}

async function resolveEmbeddedPgBinaries(): Promise<{ initdbBin: string; pgCtlBin: string }> {
  const platformName = process.platform === 'win32' ? 'windows' : process.platform;
  const embeddedPkg = `@embedded-postgres/${platformName}-${process.arch}`;
  const mod = (await import(embeddedPkg)) as { initdb: string; pg_ctl: string };
  await fs.access(mod.initdb);
  await fs.access(mod.pg_ctl);
  return { initdbBin: mod.initdb, pgCtlBin: mod.pg_ctl };
}

async function startEmbeddedPg18Cluster(name: string): Promise<Pg18EphemeralCluster> {
  const { initdbBin, pgCtlBin } = await resolveEmbeddedPgBinaries();

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), `y23-pg18-${name}-`));
  const pwFile = path.join(os.tmpdir(), `y23-pg18-${name}-${randomBytes(6).toString('hex')}.pw`);
  const superPassword = `Pg18Super_${randomBytes(12).toString('hex')}`;
  const ownerPassword = `Pg18Owner_${randomBytes(12).toString('hex')}`;
  const appPassword = `Pg18App_${randomBytes(12).toString('hex')}`;
  const port = await findFreeLoopbackPort();
  let started = false;
  let ownerPool: DbPool | null = null;
  let appPool: DbPool | null = null;

  const stop = async () => {
    await appPool?.end().catch(() => undefined);
    await ownerPool?.end().catch(() => undefined);
    if (started) {
      await execFileAsync(pgCtlBin, ['-D', dataDir, '-m', 'fast', 'stop']).catch(() => undefined);
      started = false;
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(pwFile, { force: true }).catch(() => undefined);
  };

  try {
    await fs.chmod(dataDir, 0o700);
    await fs.writeFile(pwFile, `${superPassword}\n`, { mode: 0o600 });

    await execFileAsync(initdbBin, [
      '-D',
      dataDir,
      '-U',
      'postgres',
      '--encoding=UTF8',
      '--locale=C',
      '--auth=scram-sha-256',
      `--pwfile=${pwFile}`,
    ]);

    await fs.appendFile(
      path.join(dataDir, 'postgresql.conf'),
      `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nunix_socket_directories = ''\n`
    );

    await execFileAsync(pgCtlBin, ['-D', dataDir, '-l', path.join(dataDir, 'server.log'), '-w', 'start']);
    started = true;

    const adminClient = new pg.Client({
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password: superPassword,
      database: 'postgres',
    });
    await adminClient.connect();
    try {
      const roleSql = (role: string, pw: string) =>
        `CREATE ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${adminClient.escapeLiteral(pw)}`;
      await adminClient.query(roleSql('lims_owner', ownerPassword));
      await adminClient.query(roleSql('lims_app', appPassword));
      await adminClient.query(`CREATE DATABASE agro_lims_test OWNER lims_owner`);
      await adminClient.query(`REVOKE ALL ON DATABASE agro_lims_test FROM PUBLIC`);
      await adminClient.query(`GRANT CONNECT ON DATABASE agro_lims_test TO lims_owner, lims_app`);
    } finally {
      await adminClient.end();
    }

    const dbAdmin = new pg.Client({
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password: superPassword,
      database: 'agro_lims_test',
    });
    await dbAdmin.connect();
    try {
      await dbAdmin.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
      await dbAdmin.query('ALTER SCHEMA public OWNER TO lims_owner');
      await dbAdmin.query('GRANT ALL ON SCHEMA public TO lims_owner');
    } finally {
      await dbAdmin.end();
    }

    const appUrl = `postgres://lims_app:${appPassword}@127.0.0.1:${port}/agro_lims_test`;
    const migrateUrl = `postgres://lims_owner:${ownerPassword}@127.0.0.1:${port}/agro_lims_test`;
    const superUrl = `postgres://postgres:${superPassword}@127.0.0.1:${port}/agro_lims_test`;

    const config = loadConfig(
      {
        NODE_ENV: 'test',
        DATABASE_APP_URL: appUrl,
        DATABASE_MIGRATE_URL: migrateUrl,
        ALLOWED_ORIGINS: 'http://127.0.0.1:5173',
      },
      {}
    );

    ownerPool = createDbPool(migrateUrl, 4);
    appPool = createDbPool(appUrl, 6);
    await runMigrations(ownerPool);

    return {
      name,
      port,
      dataDir,
      pwFile,
      superPassword,
      ownerPassword,
      appPassword,
      superUrl,
      config,
      ownerPool,
      appPool,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function copyDirRecursive(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDirRecursive(s, d);
    } else if (entry.isFile()) {
      await fs.copyFile(s, d);
    }
  }
}

async function introspectSchemaFingerprint(pool: DbPool) {
  const [verRes, migRes, tblRes, roleRes, tblGrantRes, colGrantRes, fnRes, trigRes, rlsRes, polRes] =
    await Promise.all([
      pool.query<{ server_version: string }>(`SHOW server_version`),
      pool.query<{ version: string; filename: string; checksum_sha256: string }>(
        `SELECT version, filename, checksum_sha256 FROM public.schema_migrations ORDER BY version ASC`
      ),
      pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name ASC`
      ),
      pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
        `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('lims_app', 'lims_owner') ORDER BY rolname ASC`
      ),
      pool.query<{ grantee: string; table_name: string; privilege_type: string }>(
        `SELECT grantee, table_name, privilege_type
         FROM information_schema.role_table_grants
         WHERE table_schema = 'public' AND grantee IN ('lims_app', 'lims_owner')
         ORDER BY grantee, table_name, privilege_type`
      ),
      pool.query<{ grantee: string; table_name: string; column_name: string; privilege_type: string }>(
        `SELECT grantee, table_name, column_name, privilege_type
         FROM information_schema.role_column_grants
         WHERE table_schema = 'public' AND table_name = 'sessions' AND grantee IN ('lims_app', 'lims_owner')
         ORDER BY grantee, column_name, privilege_type`
      ),
      pool.query<{ sig: string }>(
        `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS sig
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
         ORDER BY sig ASC`
      ),
      pool.query<{ key: string }>(
        `SELECT c.relname || '.' || t.tgname AS key
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND NOT t.tgisinternal
         ORDER BY key ASC`
      ),
      pool.query<{ tablename: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname AS tablename, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r'
         ORDER BY c.relname ASC`
      ),
      pool.query<{ tablename: string; policyname: string; cmd: string }>(
        `SELECT tablename, policyname, cmd
         FROM pg_policies
         WHERE schemaname = 'public'
         ORDER BY tablename, policyname, cmd`
      ),
    ]);

  return {
    serverVersion: verRes.rows[0]!.server_version,
    migrations: migRes.rows,
    tables: tblRes.rows.map((r) => r.table_name),
    roles: roleRes.rows,
    tableGrants: tblGrantRes.rows,
    sessionColumnGrants: colGrantRes.rows,
    functions: fnRes.rows.map((r) => r.sig),
    triggers: trigRes.rows.map((r) => r.key),
    rlsFlags: rlsRes.rows,
    policies: polRes.rows,
  };
}

describe('Y23.3.2: Real PostgreSQL 18.4 Cross-Cluster Custom-Format Backup & Restore Verification', () => {
  let pg18DumpBin = '';
  let pg18RestoreBin = '';
  let sourceCluster: Pg18EphemeralCluster;
  let targetCluster: Pg18EphemeralCluster;
  let srcStorageDir = '';
  let tgtStorageDir = '';
  let backupTmpDir = '';
  let failureWorkDir = '';

  beforeAll(async () => {
    const tools = await resolvePg18Tools();
    pg18DumpBin = tools.pgDumpBin;
    pg18RestoreBin = tools.pgRestoreBin;

    srcStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-pg18-src-storage-'));
    tgtStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-pg18-tgt-storage-'));
    backupTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-pg18-backups-'));
    failureWorkDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-pg18-failcases-'));

    sourceCluster = await startEmbeddedPg18Cluster('src');
    targetCluster = await startEmbeddedPg18Cluster('tgt');
  }, 120_000);

  afterAll(async () => {
    setStorageAdapterForTests(null);
    await sourceCluster?.stop();
    await targetCluster?.stop();
    for (const dir of [srcStorageDir, tgtStorageDir, backupTmpDir, failureWorkDir]) {
      if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('creates a PG 18.4 custom dump via application backup flow, restores to a separate PG 18.4 cluster, and verifies full parity + failure cases', async () => {
    // 1. Seed source PG 18.4 cluster & upload multi-version file (v1 + v2) + insert a stale session
    await seedDevelopmentData(sourceCluster.ownerPool);
    const piRes = await sourceCluster.ownerPool.query<{ id: string; password_hash: string; email: string }>(
      `SELECT id, password_hash, email FROM public.users WHERE email = 'aylin.kaya@agrobiotech.local'`
    );
    const labRes = await sourceCluster.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.labs WHERE code = 'AGRO-GENOMICS-01'`
    );
    const piId = piRes.rows[0]!.id;
    const genomicsLabId = labRes.rows[0]!.id;
    await sourceCluster.ownerPool.query(`UPDATE public.users SET is_platform_admin = true WHERE id = $1`, [piId]);

    const srcTokenHash = hashTokenSha256(generateSecureToken(32));
    await sourceCluster.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
      [piId, genomicsLabId, srcTokenHash, hashTokenSha256(generateSecureToken(24))]
    );
    const staleTokenHash = hashTokenSha256(generateSecureToken(32));
    await sourceCluster.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
      [piId, genomicsLabId, staleTokenHash, hashTokenSha256(generateSecureToken(24))]
    );

    const srcActor: AdminActor = {
      userId: piId,
      labId: genomicsLabId,
      role: 'principal_investigator',
      sessionTokenHash: srcTokenHash,
      ipAddress: '127.0.0.1',
    };

    setStorageAdapterForTests(new LocalFileStorageAdapter(srcStorageDir));
    const v1Text = 'pg18-cross-cluster-v1-blob-payload';
    const v2Text = 'pg18-cross-cluster-v2-blob-payload';
    const uploaded = await uploadAuthorizedFile(sourceCluster.appPool, srcActor, {
      filename: 'pg18-parity-v1.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from(v1Text, 'utf8'),
      entityType: 'sample',
      entityId: null,
    });
    await uploadNewFileVersion(sourceCluster.appPool, srcActor, uploaded.id, {
      filename: 'pg18-parity-v2.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from(v2Text, 'utf8'),
    });

    // 2. Create full custom-format dump on PG 18.4 using PG 18 tools
    const backup = await createPlatformBackup(sourceCluster.appPool, srcActor, {
      backupDir: backupTmpDir,
      databaseUrl: sourceCluster.superUrl,
      pgDumpBin: pg18DumpBin,
    });
    expect(backup.status).toBe('completed');
    expect(backup.backupType).toBe('pg_dump_and_storage');
    const backupDir = path.dirname(backup.manifestPath!);

    // Verify PGDMP custom-format header
    const dbHeader = Buffer.alloc(5);
    const fh = await fs.open(backup.dbArtifactPath!, 'r');
    try {
      await fh.read(dbHeader, 0, 5, 0);
    } finally {
      await fh.close();
    }
    expect(dbHeader.toString('ascii')).toBe('PGDMP');

    // Revoke staleTokenHash AFTER backup so restore must NOT resurrect it
    await sourceCluster.ownerPool.query(`UPDATE public.sessions SET revoked_at = now() WHERE token_hash = $1`, [
      staleTokenHash,
    ]);

    const verifySrc = await verifyBackupIntegrity(sourceCluster.appPool, srcActor, backup.id);
    expect(verifySrc.ok).toBe(true);
    expect(verifySrc.storageFilesChecked).toBeGreaterThanOrEqual(2);

    // 3. Provision matching acting admin identity on SEPARATE Target PG 18.4 cluster before restore
    await targetCluster.ownerPool.query(
      `INSERT INTO public.labs (id, code, name, department, is_active)
       VALUES ($1, 'TGT-INIT', 'Target Init Lab', 'Genomics', true)`,
      [genomicsLabId]
    );
    await targetCluster.ownerPool.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_active, is_platform_admin)
       VALUES ($1, $2, 'Target Admin', $3, true, true)`,
      [piId, piRes.rows[0]!.email, piRes.rows[0]!.password_hash]
    );
    await targetCluster.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'principal_investigator', true, true)`,
      [genomicsLabId, piId]
    );
    const tgtTokenHash = hashTokenSha256(generateSecureToken(32));
    await targetCluster.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
      [piId, genomicsLabId, tgtTokenHash, hashTokenSha256(generateSecureToken(24))]
    );
    const tgtActor: AdminActor = {
      userId: piId,
      labId: genomicsLabId,
      role: 'principal_investigator',
      sessionTokenHash: tgtTokenHash,
      ipAddress: '127.0.0.1',
    };

    setStorageAdapterForTests(new LocalFileStorageAdapter(tgtStorageDir));
    const preflightTgt = await preflightRestoreBackup(targetCluster.appPool, tgtActor, {
      backupDir,
      backupRootDir: backupTmpDir,
      pgRestoreBin: pg18RestoreBin,
    });
    expect(preflightTgt.compatible).toBe(true);
    expect(preflightTgt.dbDumpSha256Verified).toBe(true);
    expect(preflightTgt.storageFilesSha256Verified).toBe(true);
    expect(preflightTgt.pgRestoreTocVerified).toBe(true);
    expect(preflightTgt.issues).toEqual([]);

    // 4. Restore into the SEPARATE Target PG 18.4 cluster & storage dir
    const restoreRes = await restorePlatformBackup(targetCluster.appPool, tgtActor, {
      backupDir,
      backupRootDir: backupTmpDir,
      targetDatabaseUrl: targetCluster.superUrl,
      targetStorageRoot: tgtStorageDir,
      pgRestoreBin: pg18RestoreBin,
      pgDumpBin: pg18DumpBin,
      createSafetyBackup: true,
      safetyBackupDir: backupTmpDir,
    });
    expect(restoreRes.restored).toBe(true);
    expect(restoreRes.backupFormat).toBe('pg_dump_custom');
    expect(restoreRes.restoredFilesCount).toBeGreaterThanOrEqual(2);
    expect(restoreRes.safetyBackupId).toBeTruthy();
    expect(restoreRes.sessionInvalidated).toBe(false);

    // 5. Full Schema, Migrations, Roles, Grants, Functions, Triggers, RLS & Policy Parity Check
    const srcFingerprint = await introspectSchemaFingerprint(sourceCluster.ownerPool);
    const tgtFingerprint = await introspectSchemaFingerprint(targetCluster.ownerPool);

    expect(srcFingerprint.serverVersion).toMatch(/^18\.4/);
    expect(tgtFingerprint.serverVersion).toMatch(/^18\.4/);
    expect(tgtFingerprint.migrations.length).toBeGreaterThanOrEqual(26);
    expect(tgtFingerprint.migrations).toEqual(srcFingerprint.migrations);
    expect(tgtFingerprint.tables).toEqual(srcFingerprint.tables);
    expect(tgtFingerprint.roles).toEqual([
      { rolname: 'lims_app', rolsuper: false, rolbypassrls: false },
      { rolname: 'lims_owner', rolsuper: false, rolbypassrls: false },
    ]);
    expect(tgtFingerprint.tableGrants).toEqual(srcFingerprint.tableGrants);
    expect(tgtFingerprint.sessionColumnGrants).toEqual(srcFingerprint.sessionColumnGrants);
    expect(
      tgtFingerprint.sessionColumnGrants.some(
        (g) => g.grantee === 'lims_app' && (g.column_name === 'token_hash' || g.column_name === 'csrf_token_hash')
      )
    ).toBe(false);
    expect(
      tgtFingerprint.tableGrants.some(
        (g) =>
          g.grantee === 'lims_app' &&
          g.privilege_type === 'DELETE' &&
          ['stored_files', 'stored_file_versions', 'backup_records'].includes(g.table_name)
      )
    ).toBe(false);
    expect(tgtFingerprint.functions).toEqual(srcFingerprint.functions);
    expect(tgtFingerprint.triggers).toEqual(srcFingerprint.triggers);
    expect(tgtFingerprint.rlsFlags).toEqual(srcFingerprint.rlsFlags);
    expect(tgtFingerprint.policies).toEqual(srcFingerprint.policies);

    // 6. Data, Sessions, stored_files + stored_file_versions & Blob SHA-256 Parity
    for (const tbl of ['labs', 'users', 'projects', 'samples', 'stored_files', 'stored_file_versions']) {
      const sCnt = (await sourceCluster.ownerPool.query<{ c: number }>(`SELECT count(*)::int AS c FROM public.${tbl}`)).rows[0]!.c;
      const tCnt = (await targetCluster.ownerPool.query<{ c: number }>(`SELECT count(*)::int AS c FROM public.${tbl}`)).rows[0]!.c;
      expect(tCnt).toBe(sCnt);
    }

    const tgtStaleSess = await targetCluster.ownerPool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text AS revoked_at FROM public.sessions WHERE token_hash = $1`,
      [staleTokenHash]
    );
    expect(tgtStaleSess.rows[0]?.revoked_at).toBeTruthy();

    const tgtVersions = await targetCluster.ownerPool.query<{
      version_number: number;
      size_bytes: number;
      sha256_checksum: string;
      storage_key: string;
      parent_current_version: number;
      parent_sha256: string;
    }>(
      `SELECT v.version_number, v.size_bytes::int AS size_bytes, v.sha256_checksum, v.storage_key,
              sf.current_version AS parent_current_version, sf.sha256_checksum AS parent_sha256
       FROM public.stored_file_versions v
       JOIN public.stored_files sf ON sf.id = v.file_id
       WHERE v.file_id = $1
       ORDER BY v.version_number ASC`,
      [uploaded.id]
    );
    expect(tgtVersions.rows).toHaveLength(2);
    expect(tgtVersions.rows[1]!.parent_current_version).toBe(2);
    expect(tgtVersions.rows[1]!.parent_sha256).toBe(tgtVersions.rows[1]!.sha256_checksum);

    const tgtAdapter = new LocalFileStorageAdapter(tgtStorageDir);
    const restoredV1 = await tgtAdapter.getObject(tgtVersions.rows[0]!.storage_key);
    const restoredV2 = await tgtAdapter.getObject(tgtVersions.rows[1]!.storage_key);
    expect(restoredV1.toString('utf8')).toBe(v1Text);
    expect(restoredV2.toString('utf8')).toBe(v2Text);
    expect(createHash('sha256').update(restoredV1).digest('hex')).toBe(tgtVersions.rows[0]!.sha256_checksum);
    expect(createHash('sha256').update(restoredV2).digest('hex')).toBe(tgtVersions.rows[1]!.sha256_checksum);

    // 7. PG 18.4 Failure Scenarios
    // 7a. Missing pg_dump binary persists failed record and cleans up staging
    const failDumpRoot = path.join(failureWorkDir, 'missing-pgdump');
    await fs.mkdir(failDumpRoot, { recursive: true });
    await expect(
      createPlatformBackup(targetCluster.appPool, tgtActor, {
        backupDir: failDumpRoot,
        databaseUrl: targetCluster.superUrl,
        pgDumpBin: '/nonexistent/pg18/pg_dump',
      })
    ).rejects.toThrow(/pg_dump aracı/);
    expect(await fs.readdir(failDumpRoot)).toEqual([]);
    const failedRec = await targetCluster.ownerPool.query<{ status: string }>(
      `SELECT status FROM public.backup_records WHERE status = 'failed'`
    );
    expect(failedRec.rows.length).toBeGreaterThanOrEqual(1);

    // 7b. Corrupted db.dump fails SHA-256 preflight & restore before touching Target DB
    const corruptDir = path.join(failureWorkDir, 'bkp-corrupt');
    await copyDirRecursive(backupDir, corruptDir);
    const corruptDumpPath = path.join(corruptDir, 'db.dump');
    const origBytes = await fs.readFile(corruptDumpPath);
    origBytes[0] = origBytes[0]! ^ 0xff;
    await fs.writeFile(corruptDumpPath, origBytes);

    const preCorrupt = await preflightRestoreBackup(targetCluster.appPool, tgtActor, {
      backupDir: corruptDir,
      backupRootDir: failureWorkDir,
      pgRestoreBin: pg18RestoreBin,
    });
    expect(preCorrupt.compatible).toBe(false);
    expect(preCorrupt.dbDumpSha256Verified).toBe(false);
    await expect(
      restorePlatformBackup(targetCluster.appPool, tgtActor, {
        backupDir: corruptDir,
        backupRootDir: failureWorkDir,
        pgRestoreBin: pg18RestoreBin,
      })
    ).rejects.toThrow(/SHA-256 doğrulamasından geçemedi/);

    // 7c. Non-PGDMP garbage dump with updated matching SHA-256 fails pg_restore 18 TOC check
    const badTocDir = path.join(failureWorkDir, 'bkp-bad-toc');
    await copyDirRecursive(backupDir, badTocDir);
    const fakeDumpBytes = Buffer.from('NOT_A_VALID_PGDMP_ARCHIVE', 'utf8');
    await fs.writeFile(path.join(badTocDir, 'db.dump'), fakeDumpBytes);
    const badManifestRaw = JSON.parse(await fs.readFile(path.join(badTocDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    badManifestRaw.dbSha256 = createHash('sha256').update(fakeDumpBytes).digest('hex');
    badManifestRaw.dbSizeBytes = fakeDumpBytes.length;
    await fs.writeFile(path.join(badTocDir, 'manifest.json'), JSON.stringify(badManifestRaw, null, 2));

    const preBadToc = await preflightRestoreBackup(targetCluster.appPool, tgtActor, {
      backupDir: badTocDir,
      backupRootDir: failureWorkDir,
      pgRestoreBin: pg18RestoreBin,
    });
    expect(preBadToc.compatible).toBe(false);
    expect(preBadToc.dbDumpSha256Verified).toBe(true);
    expect(preBadToc.pgRestoreTocVerified).toBe(false);
    await expect(
      restorePlatformBackup(targetCluster.appPool, tgtActor, {
        backupDir: badTocDir,
        backupRootDir: failureWorkDir,
        pgRestoreBin: pg18RestoreBin,
      })
    ).rejects.toThrow();

    // 7d. Future migration & PG major version mismatch rejected before restore
    const futureMigDir = path.join(failureWorkDir, 'bkp-future-mig');
    await copyDirRecursive(backupDir, futureMigDir);
    const fmManifest = JSON.parse(await fs.readFile(path.join(futureMigDir, 'manifest.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    fmManifest.latestMigrationVersion = '999';
    fmManifest.pgVersion = 'PostgreSQL 19.0';
    await fs.writeFile(path.join(futureMigDir, 'manifest.json'), JSON.stringify(fmManifest, null, 2));
    await expect(
      restorePlatformBackup(targetCluster.appPool, tgtActor, {
        backupDir: futureMigDir,
        backupRootDir: failureWorkDir,
        pgRestoreBin: pg18RestoreBin,
      })
    ).rejects.toThrow(/daha yeni/);

    // 7e. Forced mid-transaction pg_restore SQL failure proves --single-transaction --exit-on-error atomic rollback
    const samplesBeforeRollback = (
      await targetCluster.ownerPool.query<{ c: number }>(`SELECT count(*)::int AS c FROM public.samples`)
    ).rows[0]!.c;
    const superHoldClient = new pg.Client({ connectionString: targetCluster.superUrl });
    await superHoldClient.connect();
    try {
      await superHoldClient.query(`CREATE SCHEMA external_hold`);
      await superHoldClient.query(
        `CREATE TABLE external_hold.lab_guard (lab_id uuid REFERENCES public.labs(id) ON DELETE RESTRICT)`
      );
      await expect(
        restorePlatformBackup(targetCluster.appPool, tgtActor, {
          backupDir,
          backupRootDir: backupTmpDir,
          targetDatabaseUrl: targetCluster.superUrl,
          targetStorageRoot: tgtStorageDir,
          pgRestoreBin: pg18RestoreBin,
          createSafetyBackup: false,
        })
      ).rejects.toThrow(/Veritabanı geri yükleme işlemi başarısız oldu/);
    } finally {
      await superHoldClient.query(`DROP SCHEMA IF EXISTS external_hold CASCADE`).catch(() => undefined);
      await superHoldClient.end().catch(() => undefined);
    }

    // Confirm Target PG 18.4 DB & storage remain 100% intact (all prior DROPs rolled back cleanly)
    const afterCheck = await targetCluster.ownerPool.query<{ c: number }>(
      `SELECT count(*)::int AS c FROM public.samples`
    );
    expect(afterCheck.rows[0]!.c).toBe(samplesBeforeRollback);
    const intactV2 = await tgtAdapter.getObject(tgtVersions.rows[1]!.storage_key);
    expect(intactV2.toString('utf8')).toBe(v2Text);
  }, 120_000);
});

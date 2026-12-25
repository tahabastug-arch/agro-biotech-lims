import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig, type AppConfig } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createDbPool, type DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import type { AdminActor } from '../../src/modules/admin/admin.types.js';
import {
  assertNotInRestoreRecoveryMode,
  BACKUP_OP_ADVISORY_LOCK_KEY,
  createPlatformBackup,
  getSanitizedRestoreRecoveryStatus,
  inspectAndInitializeRestoreRecoveryState,
  isRestoreRecoveryRequired,
  readRestoreRecoveryStateSync,
  resetRestoreRecoveryCacheForTests,
  RESTORE_RECOVERY_STATE_FILENAME,
  restorePlatformBackup,
} from '../../src/modules/ops/backup.service.js';
import {
  archiveAuthorizedFile,
  uploadAuthorizedFile,
  uploadNewFileVersion,
} from '../../src/modules/ops/files.service.js';
import {
  enqueueBackgroundJob,
  processNextBackgroundJob,
} from '../../src/modules/ops/jobs.service.js';
import {
  LocalFileStorageAdapter,
  setStorageAdapterForTests,
} from '../../src/modules/ops/storage.adapter.js';
import { hashTokenSha256 } from '../../src/security/token.js';
import { findFreeLoopbackPort, setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

const execFileAsync = promisify(execFile);

interface PgClusterHarness {
  serverVersion: string;
  config: AppConfig;
  ownerPool: DbPool;
  appPool: DbPool;
  superUrl: string;
  pgDumpBin: string;
  pgRestoreBin: string;
  stop: () => Promise<void>;
}

interface HttpSession {
  cookies: Record<string, string>;
  csrfToken: string;
  userId: string;
  labId: string;
  tokenHash: string;
}

function parseCookiesFromHeaders(rawSetCookie: string | string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawSetCookie) return out;
  const list = Array.isArray(rawSetCookie) ? rawSetCookie : [rawSetCookie];
  for (const item of list) {
    const first = item.split(';', 1)[0] ?? '';
    const eqIdx = first.indexOf('=');
    if (eqIdx > 0) {
      out[first.slice(0, eqIdx).trim()] = first.slice(eqIdx + 1).trim();
    }
  }
  return out;
}

function formatCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

async function listFilesRecursive(rootDir: string): Promise<string[]> {
  const results: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(rootDir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursive(full)));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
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

async function resolvePgClientBinary(
  toolName: 'pg_dump' | 'pg_restore',
  pgMajor: '16' | '18',
  explicitOverride: string | undefined
): Promise<string> {
  const versionPattern = new RegExp(`\\b${pgMajor}\\.`);
  if (explicitOverride && explicitOverride.trim().length > 0) {
    const resolved = await resolveExecutablePath(explicitOverride.trim());
    if (!resolved) {
      throw new Error(`Configured ${toolName} override not found: ${explicitOverride}`);
    }
    const { stdout } = await execFileAsync(resolved, ['--version']);
    if (!versionPattern.test(stdout)) {
      throw new Error(`Expected PostgreSQL ${pgMajor}.x ${toolName}, got: ${stdout.trim()}`);
    }
    return resolved;
  }

  const candidates = [
    `/opt/homebrew/opt/postgresql@${pgMajor}/bin/${toolName}`,
    `/usr/local/opt/postgresql@${pgMajor}/bin/${toolName}`,
    `/usr/lib/postgresql/${pgMajor}/bin/${toolName}`,
    toolName,
  ];
  for (const candidate of candidates) {
    const resolved = await resolveExecutablePath(candidate);
    if (!resolved) continue;
    try {
      const { stdout } = await execFileAsync(resolved, ['--version']);
      if (versionPattern.test(stdout)) {
        return resolved;
      }
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    `PostgreSQL ${pgMajor}.x ${toolName} bulunamadı. Linux/CI için postgresql-client-${pgMajor} (macOS için postgresql@${pgMajor}) kurun veya PG_DUMP_BIN / PG_RESTORE_BIN ayarlayın.`
  );
}

async function resolveBinaryPair(pgMajor: '16' | '18'): Promise<{ pgDumpBin: string; pgRestoreBin: string }> {
  const dumpOverride =
    pgMajor === '18' ? process.env.PG18_DUMP_BIN || process.env.PG_DUMP_BIN : process.env.PG_DUMP_BIN;
  const restoreOverride =
    pgMajor === '18' ? process.env.PG18_RESTORE_BIN || process.env.PG_RESTORE_BIN : process.env.PG_RESTORE_BIN;
  const [pgDumpBin, pgRestoreBin] = await Promise.all([
    resolvePgClientBinary('pg_dump', pgMajor, dumpOverride),
    resolvePgClientBinary('pg_restore', pgMajor, restoreOverride),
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

async function startClusterHarness(): Promise<PgClusterHarness> {
  const extPort = process.env.Y20_DOCKER_PG16_PORT;
  const extPassword = process.env.Y20_DOCKER_PG16_ADMIN_PASSWORD;
  if (extPort && extPassword) {
    const env: TestDbEnvironment = await setupTestDatabase();
    await runMigrations(env.ownerPool);
    const { pgDumpBin, pgRestoreBin } = await resolveBinaryPair('16');
    const superUrl = `postgres://postgres:${encodeURIComponent(extPassword)}@127.0.0.1:${extPort}/${env.cluster.database}`;
    return {
      serverVersion: env.cluster.serverVersion,
      config: env.config,
      ownerPool: env.ownerPool,
      appPool: env.appPool,
      superUrl,
      pgDumpBin,
      pgRestoreBin,
      stop: async () => {
        await env.teardown();
      },
    };
  }

  const { initdbBin, pgCtlBin } = await resolveEmbeddedPgBinaries();

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-recovery-pg18-'));
  const pwFile = path.join(os.tmpdir(), `y23-recovery-pg18-${randomBytes(6).toString('hex')}.pw`);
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

    const admin = new pg.Client({
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password: superPassword,
      database: 'postgres',
    });
    await admin.connect();
    let serverVersion = '18.4';
    try {
      const verRes = await admin.query<{ server_version: string }>('SHOW server_version');
      serverVersion = verRes.rows[0]?.server_version ?? serverVersion;
      const roleSql = (role: string, pw: string) =>
        `CREATE ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${admin.escapeLiteral(pw)}`;
      await admin.query(roleSql('lims_owner', ownerPassword));
      await admin.query(roleSql('lims_app', appPassword));
      await admin.query(`CREATE DATABASE agro_lims_test OWNER lims_owner`);
      await admin.query(`REVOKE ALL ON DATABASE agro_lims_test FROM PUBLIC`);
      await admin.query(`GRANT CONNECT ON DATABASE agro_lims_test TO lims_owner, lims_app`);
    } finally {
      await admin.end();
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
        ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
      },
      {}
    );
    ownerPool = createDbPool(migrateUrl, 4);
    appPool = createDbPool(appUrl, 6);
    await runMigrations(ownerPool);

    const { pgDumpBin, pgRestoreBin } = await resolveBinaryPair('18');
    return {
      serverVersion,
      config,
      ownerPool,
      appPool,
      superUrl,
      pgDumpBin,
      pgRestoreBin,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function loginViaHttp(
  app: FastifyInstance,
  origin: string,
  email: string,
  password: string
): Promise<HttpSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { email, password },
  });
  expect(res.statusCode).toBe(200);
  const cookies = parseCookiesFromHeaders(res.headers['set-cookie']);
  const body = res.json() as {
    csrfToken: string;
    user: { id: string };
    activeLab: { id: string };
  };
  const rawToken = cookies['lims_session'];
  expect(rawToken).toBeTruthy();
  return {
    cookies,
    csrfToken: body.csrfToken,
    userId: body.user.id,
    labId: body.activeLab.id,
    tokenHash: hashTokenSha256(rawToken!),
  };
}

describe('Y23.3.2: Post-Restore Storage Recovery Mode & Failure Scenarios', () => {
  const trustedOrigin = 'http://127.0.0.1:5173';
  const prevEnv: Record<string, string | undefined> = {};

  let harness: PgClusterHarness;
  let storageTmpDir: string;
  let backupTmpDir: string;
  let app: FastifyInstance;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;
  let piSession: HttpSession;
  let researcherSession: HttpSession;
  let platActor: AdminActor;
  let wheatProjectId: string;

  beforeAll(async () => {
    for (const k of [
      'BACKUP_LOCAL_ROOT',
      'STORAGE_LOCAL_ROOT',
      'DATABASE_BACKUP_URL',
      'PG_DUMP_BIN',
      'PG_RESTORE_BIN',
    ]) {
      prevEnv[k] = process.env[k];
    }

    harness = await startClusterHarness();
    seeded = await seedDevelopmentData(harness.ownerPool);

    storageTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-recovery-storage-'));
    backupTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-recovery-backups-'));

    process.env.BACKUP_LOCAL_ROOT = backupTmpDir;
    process.env.STORAGE_LOCAL_ROOT = storageTmpDir;
    process.env.DATABASE_BACKUP_URL = harness.superUrl;
    process.env.PG_DUMP_BIN = harness.pgDumpBin;
    process.env.PG_RESTORE_BIN = harness.pgRestoreBin;

    setStorageAdapterForTests(new LocalFileStorageAdapter(storageTmpDir));
    resetRestoreRecoveryCacheForTests();

    await harness.ownerPool.query(
      `UPDATE public.users SET is_platform_admin = true WHERE email = $1`,
      [seeded.users.piEmail]
    );
    const projRes = await harness.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE code = 'PRJ-2026-WHEAT-DREB' LIMIT 1`
    );
    wheatProjectId = projRes.rows[0]!.id;

    app = await buildApp({ config: harness.config, pool: harness.appPool });
    piSession = await loginViaHttp(app, trustedOrigin, seeded.users.piEmail, seeded.users.demoPassword);
    researcherSession = await loginViaHttp(
      app,
      trustedOrigin,
      seeded.users.researcherEmail,
      seeded.users.demoPassword
    );
    platActor = {
      userId: piSession.userId,
      labId: piSession.labId,
      role: 'principal_investigator',
      sessionTokenHash: piSession.tokenHash,
      ipAddress: '127.0.0.1',
    };

    const readyRes = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json()).toMatchObject({ status: 'ready', recoveryRequired: false });
  }, 60_000);

  afterAll(async () => {
    setStorageAdapterForTests(null);
    resetRestoreRecoveryCacheForTests();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
    await app?.close().catch(() => undefined);
    await harness?.stop();
    if (storageTmpDir) {
      await fs.rm(storageTmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
    if (backupTmpDir) {
      await fs.rm(backupTmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('1. locks fail-closed on post-DB storage failure, survives failed recovery, and clears via safety backup', async () => {
    const adapter = new LocalFileStorageAdapter(storageTmpDir);

    const file1 = await uploadAuthorizedFile(harness.appPool, platActor, {
      filename: 'recovery-doc1.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('doc1-v1-baseline', 'utf8'),
      entityType: 'project',
      entityId: wheatProjectId,
    });

    const backupA = await createPlatformBackup(harness.appPool, platActor, {
      backupDir: backupTmpDir,
      databaseUrl: harness.superUrl,
      pgDumpBin: harness.pgDumpBin,
    });
    expect(backupA.status).toBe('completed');

    const file1v2 = await uploadNewFileVersion(harness.appPool, platActor, file1.id, {
      filename: 'recovery-doc1-v2.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('doc1-v2-post-backup-A', 'utf8'),
    });
    const file2 = await uploadAuthorizedFile(harness.appPool, platActor, {
      filename: 'recovery-doc2.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('doc2-v1-post-backup-A', 'utf8'),
      entityType: 'project',
      entityId: wheatProjectId,
    });

    const v2KeyRes = await harness.ownerPool.query<{ storage_key: string; sha256_checksum: string }>(
      `SELECT storage_key, sha256_checksum FROM public.stored_file_versions WHERE file_id = $1 AND version_number = 2`,
      [file1v2.id]
    );
    const file2KeyRes = await harness.ownerPool.query<{ storage_key: string; sha256_checksum: string }>(
      `SELECT storage_key, sha256_checksum FROM public.stored_file_versions WHERE file_id = $1 AND version_number = 1`,
      [file2.id]
    );
    const v2Key = v2KeyRes.rows[0]!.storage_key;
    const v2Sha = v2KeyRes.rows[0]!.sha256_checksum;
    const file2Key = file2KeyRes.rows[0]!.storage_key;
    const file2Sha = file2KeyRes.rows[0]!.sha256_checksum;

    // Trigger post-DB storage failure
    await expect(
      restorePlatformBackup(harness.appPool, platActor, {
        backupDir: path.dirname(backupA.manifestPath!),
        backupRootDir: backupTmpDir,
        targetDatabaseUrl: harness.superUrl,
        pgRestoreBin: harness.pgRestoreBin,
        pgDumpBin: harness.pgDumpBin,
        createSafetyBackup: true,
        safetyBackupDir: backupTmpDir,
        requireConfirmation: true,
        confirmOverwrite: true,
        _simulatePostDbStorageRenameFailure: true,
      })
    ).rejects.toMatchObject({ code: 'RESTORE_STORAGE_PARTIAL_FAILURE', statusCode: 500 });

    // Check durable marker file on disk
    const markerPath = path.join(storageTmpDir, RESTORE_RECOVERY_STATE_FILENAME);
    const markerStat = await fs.lstat(markerPath);
    expect(markerStat.mode & 0o777).toBe(0o600);
    const state = readRestoreRecoveryStateSync(storageTmpDir);
    expect(state).not.toBeNull();
    expect(state!.phase).toBe('recovery_required');
    expect(state!.failedPhase).toBe('storage_swap');
    expect(state!.dbRestored).toBe(true);
    expect(state!.storageRestored).toBe(false);
    const safetyBackupId = state!.safetyBackupId;
    expect(safetyBackupId).toBeTruthy();
    expect(isRestoreRecoveryRequired()).toBe(true);

    // Health endpoints & admin recovery-status checks
    const readyDuringLock = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyDuringLock.statusCode).toBe(503);
    expect(readyDuringLock.json()).toMatchObject({ status: 'degraded', recoveryRequired: true });

    const liveDuringLock = await app.inject({ method: 'GET', url: '/health/live' });
    expect(liveDuringLock.statusCode).toBe(200);
    expect(liveDuringLock.json()).toMatchObject({ status: 'alive', recoveryRequired: true });

    const statusAdminRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/backups/recovery-status',
      headers: { cookie: formatCookieHeader(piSession.cookies) },
    });
    expect(statusAdminRes.statusCode).toBe(200);
    const statusAdminBody = statusAdminRes.json();
    expect(statusAdminBody).toMatchObject({
      recoveryRequired: true,
      phase: 'recovery_required',
      failedPhase: 'storage_swap',
      safetyBackupId,
      safetyBackupAvailable: true,
      dbRestored: true,
      storageRestored: false,
    });
    expect(JSON.stringify(statusAdminBody)).not.toContain(storageTmpDir);
    expect(JSON.stringify(statusAdminBody)).not.toContain(backupTmpDir);

    // P0-3 session revocation revokes non-acting sessions on restore, and /auth/login remains usable
    const revokedResearcherRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/backups/recovery-status',
      headers: { cookie: formatCookieHeader(researcherSession.cookies) },
    });
    expect(revokedResearcherRes.statusCode).toBe(401);

    const freshResearcherSession = await loginViaHttp(
      app,
      trustedOrigin,
      seeded.users.researcherEmail,
      seeded.users.demoPassword
    );
    const statusNonAdminRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/backups/recovery-status',
      headers: { cookie: formatCookieHeader(freshResearcherSession.cookies) },
    });
    expect(statusNonAdminRes.statusCode).toBe(403);
    expect(statusNonAdminRes.json().error.code).toBe('FORBIDDEN_PLATFORM_ADMIN');

    // Operational HTTP routes & service mutations blocked with 503 RESTORE_RECOVERY_REQUIRED
    for (const reqOpts of [
      {
        method: 'GET' as const,
        url: '/api/v1/samples',
        headers: { cookie: formatCookieHeader(piSession.cookies) },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/samples',
        headers: {
          origin: trustedOrigin,
          cookie: formatCookieHeader(piSession.cookies),
          'x-csrf-token': piSession.csrfToken,
        },
        payload: { projectId: wheatProjectId, sampleCode: 'SMP-BLOCKED', sampleName: 'Blocked', materialType: 'leaf' },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/ops/backups',
        headers: {
          origin: trustedOrigin,
          cookie: formatCookieHeader(piSession.cookies),
          'x-csrf-token': piSession.csrfToken,
        },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/ops/files',
        headers: {
          origin: trustedOrigin,
          cookie: formatCookieHeader(piSession.cookies),
          'x-csrf-token': piSession.csrfToken,
        },
        payload: {},
      },
    ]) {
      const blockedRes = await app.inject(reqOpts);
      expect(blockedRes.statusCode).toBe(503);
      expect(blockedRes.json().error.code).toBe('RESTORE_RECOVERY_REQUIRED');
    }

    await expect(
      uploadAuthorizedFile(harness.appPool, platActor, {
        filename: 'blocked.txt',
        mimeType: 'text/plain',
        bytes: Buffer.from('blocked', 'utf8'),
        entityType: 'project',
        entityId: wheatProjectId,
      })
    ).rejects.toMatchObject({ code: 'RESTORE_RECOVERY_REQUIRED', statusCode: 503 });

    await expect(
      uploadNewFileVersion(harness.appPool, platActor, file1.id, {
        filename: 'blocked-v3.txt',
        mimeType: 'text/plain',
        bytes: Buffer.from('blocked-v3', 'utf8'),
      })
    ).rejects.toMatchObject({ code: 'RESTORE_RECOVERY_REQUIRED', statusCode: 503 });

    await expect(archiveAuthorizedFile(harness.appPool, platActor, file1.id)).rejects.toMatchObject({
      code: 'RESTORE_RECOVERY_REQUIRED',
      statusCode: 503,
    });

    await expect(
      createPlatformBackup(harness.appPool, platActor, {
        backupDir: backupTmpDir,
        databaseUrl: harness.superUrl,
        pgDumpBin: harness.pgDumpBin,
      })
    ).rejects.toMatchObject({ code: 'RESTORE_RECOVERY_REQUIRED', statusCode: 503 });

    await expect(
      enqueueBackgroundJob(harness.appPool, platActor, { jobType: 'csv_import', payload: {} })
    ).rejects.toMatchObject({ code: 'RESTORE_RECOVERY_REQUIRED', statusCode: 503 });

    // Worker must NOT process pending jobs during recovery lock
    const syntheticJob = await harness.ownerPool.query<{ id: string }>(
      `INSERT INTO public.background_jobs (lab_id, created_by_user_id, job_type, status, payload)
       VALUES ($1, $2, 'csv_import', 'pending', '{}'::jsonb)
       RETURNING id`,
      [platActor.labId, platActor.userId]
    );
    const workerRes = await processNextBackgroundJob(harness.appPool);
    expect(workerRes).toEqual({ processed: false });
    const jobRow = await harness.ownerPool.query<{ status: string; attempt_count: number }>(
      `SELECT status, attempt_count FROM public.background_jobs WHERE id = $1`,
      [syntheticJob.rows[0]!.id]
    );
    expect(jobRow.rows[0]).toEqual({ status: 'pending', attempt_count: 0 });

    // Failed recovery attempt MUST keep lock and preserve original safetyBackupId
    await expect(
      restorePlatformBackup(harness.appPool, platActor, {
        backupDir: path.dirname(backupA.manifestPath!),
        backupRootDir: backupTmpDir,
        targetDatabaseUrl: harness.superUrl,
        pgRestoreBin: harness.pgRestoreBin,
        pgDumpBin: harness.pgDumpBin,
        createSafetyBackup: false,
        requireConfirmation: true,
        confirmOverwrite: true,
        _simulatePostDbStorageRenameFailure: true,
      })
    ).rejects.toMatchObject({ code: 'RESTORE_STORAGE_PARTIAL_FAILURE' });

    const stateAfterFailedRecovery = readRestoreRecoveryStateSync(storageTmpDir);
    expect(stateAfterFailedRecovery?.phase).toBe('recovery_required');
    expect(stateAfterFailedRecovery?.safetyBackupId).toBe(safetyBackupId);

    // Recover via HTTP POST /api/v1/ops/backups/:safetyBackupId/restore
    const recoverRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ops/backups/${safetyBackupId}/restore`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piSession.cookies),
        'x-csrf-token': piSession.csrfToken,
      },
      payload: { confirmOverwrite: true },
    });
    expect(recoverRes.statusCode).toBe(200);
    expect(recoverRes.json()).toMatchObject({
      restored: true,
      backupId: safetyBackupId,
    });

    await expect(fs.lstat(markerPath)).rejects.toThrow();
    expect(isRestoreRecoveryRequired()).toBe(false);

    const readyAfterRecover = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyAfterRecover.statusCode).toBe(200);
    expect(readyAfterRecover.json()).toMatchObject({ status: 'ready', recoveryRequired: false });

    const statusAfterRecover = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/backups/recovery-status',
      headers: { cookie: formatCookieHeader(piSession.cookies) },
    });
    expect(statusAfterRecover.statusCode).toBe(200);
    expect(statusAfterRecover.json().recoveryRequired).toBe(false);

    // Verify DB & storage consistency restored to safety backup state
    const restoredV2Bytes = await adapter.getObject(v2Key);
    const restoredFile2Bytes = await adapter.getObject(file2Key);
    expect(sha256Hex(restoredV2Bytes)).toBe(v2Sha);
    expect(sha256Hex(restoredFile2Bytes)).toBe(file2Sha);
    const filesInDb = await harness.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.stored_files WHERE id = ANY($1::uuid[])`,
      [[file1.id, file2.id]]
    );
    expect(filesInDb.rowCount).toBe(2);

    // Normal operations work again
    const samplesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/samples',
      headers: { cookie: formatCookieHeader(piSession.cookies) },
    });
    expect(samplesRes.statusCode).toBe(200);
  });

  it('2. rolls back partial swapped storage objects cleanly when swap fails mid-way (index 1)', async () => {
    const backupB = await createPlatformBackup(harness.appPool, platActor, {
      backupDir: backupTmpDir,
      databaseUrl: harness.superUrl,
      pgDumpBin: harness.pgDumpBin,
    });
    const manifestB = JSON.parse(await fs.readFile(backupB.manifestPath!, 'utf8')) as {
      storageArtifacts: Array<{ storageKey: string; sha256Checksum: string }>;
    };
    expect(manifestB.storageArtifacts.length).toBeGreaterThanOrEqual(2);

    const extraFile = await uploadAuthorizedFile(harness.appPool, platActor, {
      filename: 'mid-swap-extra.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('mid-swap-extra-content', 'utf8'),
      entityType: 'project',
      entityId: wheatProjectId,
    });
    const backupS = await createPlatformBackup(harness.appPool, platActor, {
      backupDir: backupTmpDir,
      databaseUrl: harness.superUrl,
      pgDumpBin: harness.pgDumpBin,
    });

    const key0 = manifestB.storageArtifacts[0]!.storageKey;
    const key0Path = path.join(storageTmpDir, key0);
    const sentinel0 = Buffer.from('PRE_SWAP_SENTINEL_0', 'utf8');
    await fs.writeFile(key0Path, sentinel0);

    await expect(
      restorePlatformBackup(harness.appPool, platActor, {
        backupDir: path.dirname(backupB.manifestPath!),
        backupRootDir: backupTmpDir,
        targetDatabaseUrl: harness.superUrl,
        pgRestoreBin: harness.pgRestoreBin,
        pgDumpBin: harness.pgDumpBin,
        createSafetyBackup: false,
        requireConfirmation: true,
        confirmOverwrite: true,
        _simulatePostDbStorageRenameFailure: 1,
      })
    ).rejects.toMatchObject({ code: 'RESTORE_STORAGE_PARTIAL_FAILURE' });

    const afterRollback0 = await fs.readFile(key0Path);
    expect(afterRollback0.equals(sentinel0)).toBe(true);

    const allFilesAfterFail = await listFilesRecursive(storageTmpDir);
    expect(allFilesAfterFail.some((p) => /\.restore-(staged|prev)-/.test(p))).toBe(false);
    expect(isRestoreRecoveryRequired()).toBe(true);

    // Recover using backupS (valid safety snapshot with genuine key0 + extraFile)
    const recoverRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ops/backups/${backupS.id}/restore`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piSession.cookies),
        'x-csrf-token': piSession.csrfToken,
      },
      payload: { confirmOverwrite: true },
    });
    expect(recoverRes.statusCode).toBe(200);
    expect(isRestoreRecoveryRequired()).toBe(false);

    const restoredKey0 = await fs.readFile(key0Path);
    expect(sha256Hex(restoredKey0)).toBe(manifestB.storageArtifacts[0]!.sha256Checksum);
    const extraCheck = await harness.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.stored_files WHERE id = $1`,
      [extraFile.id]
    );
    expect(extraCheck.rowCount).toBe(1);
  });

  it('3. promotes interrupted storage_swapping crash marker on fresh startup, cleans temp files, and allows recovery', async () => {
    const backupC = await createPlatformBackup(harness.appPool, platActor, {
      backupDir: backupTmpDir,
      databaseUrl: harness.superUrl,
      pgDumpBin: harness.pgDumpBin,
    });
    const postCrashFile = await uploadAuthorizedFile(harness.appPool, platActor, {
      filename: 'crash-sentinel.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('crash-sentinel-safety-bytes', 'utf8'),
      entityType: 'project',
      entityId: wheatProjectId,
    });

    await expect(
      restorePlatformBackup(harness.appPool, platActor, {
        backupDir: path.dirname(backupC.manifestPath!),
        backupRootDir: backupTmpDir,
        targetDatabaseUrl: harness.superUrl,
        pgRestoreBin: harness.pgRestoreBin,
        pgDumpBin: harness.pgDumpBin,
        createSafetyBackup: true,
        safetyBackupDir: backupTmpDir,
        requireConfirmation: true,
        confirmOverwrite: true,
        _simulateCrashAfterDbRestore: true,
      })
    ).rejects.toThrow('SIMULATED_CRASH_AFTER_DB_RESTORE');

    const markerPath = path.join(storageTmpDir, RESTORE_RECOVERY_STATE_FILENAME);
    const rawCrashState = JSON.parse(await fs.readFile(markerPath, 'utf8')) as {
      phase: string;
      safetyBackupId: string | null;
      dbRestored: boolean;
      storageRestored: boolean;
    };
    expect(rawCrashState.phase).toBe('storage_swapping');
    expect(rawCrashState.dbRestored).toBe(true);
    expect(rawCrashState.storageRestored).toBe(false);
    expect(rawCrashState.safetyBackupId).toBeTruthy();

    const filesBeforeRestart = await listFilesRecursive(storageTmpDir);
    expect(filesBeforeRestart.some((p) => /\.restore-staged-/.test(p))).toBe(true);

    // Simulate process restart with fresh buildApp()
    await app.close();
    resetRestoreRecoveryCacheForTests();
    app = await buildApp({ config: harness.config, pool: harness.appPool });

    const promotedState = readRestoreRecoveryStateSync(storageTmpDir);
    expect(promotedState?.phase).toBe('recovery_required');
    expect(promotedState?.failedPhase).toBe('interrupted_on_restart');
    expect(promotedState?.safetyBackupId).toBe(rawCrashState.safetyBackupId);

    const filesAfterRestart = await listFilesRecursive(storageTmpDir);
    expect(filesAfterRestart.some((p) => /\.restore-(staged|prev)-/.test(p))).toBe(false);

    const readyRes = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyRes.statusCode).toBe(503);
    expect(readyRes.json().recoveryRequired).toBe(true);

    const blockedUploadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ops/files',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piSession.cookies),
        'x-csrf-token': piSession.csrfToken,
      },
      payload: {},
    });
    expect(blockedUploadRes.statusCode).toBe(503);
    expect(blockedUploadRes.json().error.code).toBe('RESTORE_RECOVERY_REQUIRED');

    expect(await processNextBackgroundJob(harness.appPool)).toEqual({ processed: false });

    const recoverRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ops/backups/${rawCrashState.safetyBackupId}/restore`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piSession.cookies),
        'x-csrf-token': piSession.csrfToken,
      },
      payload: { confirmOverwrite: true },
    });
    expect(recoverRes.statusCode).toBe(200);
    expect(isRestoreRecoveryRequired()).toBe(false);

    const postCrashDb = await harness.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.stored_files WHERE id = $1`,
      [postCrashFile.id]
    );
    expect(postCrashDb.rowCount).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);
  });

  it('4. rejects insufficient disk space with 507 INSUFFICIENT_DISK_SPACE without locking recovery', async () => {
    const validBackup = await createPlatformBackup(harness.appPool, platActor, {
      backupDir: backupTmpDir,
      databaseUrl: harness.superUrl,
      pgDumpBin: harness.pgDumpBin,
    });

    await expect(
      restorePlatformBackup(harness.appPool, platActor, {
        backupDir: path.dirname(validBackup.manifestPath!),
        backupRootDir: backupTmpDir,
        targetDatabaseUrl: harness.superUrl,
        pgRestoreBin: harness.pgRestoreBin,
        createSafetyBackup: false,
        requireConfirmation: true,
        confirmOverwrite: true,
        minFreeBytes: Number.MAX_SAFE_INTEGER,
      })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_DISK_SPACE', statusCode: 507 });

    expect(isRestoreRecoveryRequired()).toBe(false);
  });

  it('5. aborts cleanly on safety backup verification failure without modifying DB or engaging lock', async () => {
    const beforeFiles = await harness.ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.stored_files`
    );
    const validBackup = await createPlatformBackup(harness.appPool, platActor, {
      backupDir: backupTmpDir,
      databaseUrl: harness.superUrl,
      pgDumpBin: harness.pgDumpBin,
    });

    const sentinelFile = await uploadAuthorizedFile(harness.appPool, platActor, {
      filename: 'safety-abort-sentinel.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('must-stay-intact', 'utf8'),
      entityType: 'project',
      entityId: wheatProjectId,
    });

    await expect(
      restorePlatformBackup(harness.appPool, platActor, {
        backupDir: path.dirname(validBackup.manifestPath!),
        backupRootDir: backupTmpDir,
        targetDatabaseUrl: harness.superUrl,
        pgRestoreBin: harness.pgRestoreBin,
        pgDumpBin: harness.pgDumpBin,
        createSafetyBackup: true,
        safetyBackupDir: backupTmpDir,
        requireConfirmation: true,
        confirmOverwrite: true,
        _simulateSafetyBackupVerifyFailure: true,
      })
    ).rejects.toMatchObject({ code: 'SAFETY_BACKUP_VERIFICATION_FAILED', statusCode: 500 });

    expect(isRestoreRecoveryRequired()).toBe(false);
    const afterCheck = await harness.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.stored_files WHERE id = $1`,
      [sentinelFile.id]
    );
    expect(afterCheck.rowCount).toBe(1);
    const afterCount = await harness.ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.stored_files`
    );
    expect(afterCount.rows[0]!.cnt).toBe(beforeFiles.rows[0]!.cnt + 1);
  });

  it('6. rejects competing HTTP/service restore requests with 409 BACKUP_IN_PROGRESS', async () => {
    const backup = await createPlatformBackup(harness.appPool, platActor, {
      backupDir: backupTmpDir,
      databaseUrl: harness.superUrl,
      pgDumpBin: harness.pgDumpBin,
    });

    // Part A: Cross-connection PostgreSQL advisory lock contention
    const lockHolder = await harness.appPool.connect();
    try {
      const lockRes = await lockHolder.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
        [BACKUP_OP_ADVISORY_LOCK_KEY]
      );
      expect(lockRes.rows[0]?.acquired).toBe(true);

      const contendedHttp = await app.inject({
        method: 'POST',
        url: `/api/v1/ops/backups/${backup.id}/restore`,
        headers: {
          origin: trustedOrigin,
          cookie: formatCookieHeader(piSession.cookies),
          'x-csrf-token': piSession.csrfToken,
        },
        payload: { confirmOverwrite: true, createSafetyBackup: false },
      });
      expect(contendedHttp.statusCode).toBe(409);
      expect(contendedHttp.json().error.code).toBe('BACKUP_IN_PROGRESS');
    } finally {
      await lockHolder
        .query(`SELECT pg_advisory_unlock(hashtext($1))`, [BACKUP_OP_ADVISORY_LOCK_KEY])
        .catch(() => undefined);
      lockHolder.release();
    }

    // Part B: Simultaneous in-process HTTP restore calls -> one 200, one 409 BACKUP_IN_PROGRESS
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/ops/backups/${backup.id}/restore`,
        headers: {
          origin: trustedOrigin,
          cookie: formatCookieHeader(piSession.cookies),
          'x-csrf-token': piSession.csrfToken,
        },
        payload: { confirmOverwrite: true, createSafetyBackup: false },
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/ops/backups/${backup.id}/restore`,
        headers: {
          origin: trustedOrigin,
          cookie: formatCookieHeader(piSession.cookies),
          'x-csrf-token': piSession.csrfToken,
        },
        payload: { confirmOverwrite: true, createSafetyBackup: false },
      }),
    ]);

    const sorted = [r1, r2].sort((a, b) => a.statusCode - b.statusCode);
    expect(sorted[0]!.statusCode).toBe(200);
    expect(sorted[0]!.json().restored).toBe(true);
    expect(sorted[1]!.statusCode).toBe(409);
    expect(sorted[1]!.json().error.code).toBe('BACKUP_IN_PROGRESS');
  });

  it('7. fails closed on malformed or symlinked .restore-recovery-state.json', async () => {
    const corruptRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-corrupt-marker-'));
    const symlinkRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-symlink-marker-'));
    const outsideTarget = path.join(symlinkRoot, 'outside.json');
    try {
      await fs.writeFile(path.join(corruptRoot, RESTORE_RECOVERY_STATE_FILENAME), '{corrupt-json', 'utf8');
      resetRestoreRecoveryCacheForTests();
      expect(isRestoreRecoveryRequired(corruptRoot)).toBe(true);
      expect(getSanitizedRestoreRecoveryStatus(corruptRoot)).toMatchObject({
        recoveryRequired: true,
        phase: 'recovery_required',
        errorCode: 'RESTORE_RECOVERY_STATE_CORRUPT',
      });
      expect(() => assertNotInRestoreRecoveryMode(corruptRoot)).toThrow(/kurtarma modunda/);

      await fs.writeFile(
        outsideTarget,
        JSON.stringify({
          schemaVersion: 1,
          restoreOpId: '11111111-1111-4111-8111-111111111111',
          phase: 'recovery_required',
          backupId: 'fake',
          backupDir: '',
          safetyBackupId: null,
          safetyBackupDir: null,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          dbRestored: true,
          storageRestored: false,
        }),
        'utf8'
      );
      await fs.symlink(outsideTarget, path.join(symlinkRoot, RESTORE_RECOVERY_STATE_FILENAME));
      resetRestoreRecoveryCacheForTests();
      expect(isRestoreRecoveryRequired(symlinkRoot)).toBe(true);
      expect(getSanitizedRestoreRecoveryStatus(symlinkRoot)).toMatchObject({
        recoveryRequired: true,
        phase: 'recovery_required',
        errorCode: 'RESTORE_RECOVERY_STATE_SYMLINK',
      });

      // Startup initializer also fails closed without following symlink
      const initRes = await inspectAndInitializeRestoreRecoveryState(symlinkRoot);
      expect(initRes?.phase).toBe('recovery_required');
    } finally {
      await fs.rm(corruptRoot, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(symlinkRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

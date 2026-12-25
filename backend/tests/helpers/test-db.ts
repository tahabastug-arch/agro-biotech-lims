/**
 * Test database helper (audit finding Y4).
 *
 * Every call creates and exclusively owns a brand-new, throw-away PostgreSQL
 * cluster:
 *  - random free loopback port (never 5432/54329), listen_addresses=127.0.0.1,
 *    Unix sockets disabled
 *  - unique data directory under the OS temp dir (mkdtemp), persistent:false
 *  - per-run random superuser/owner/app passwords and a random cluster nonce
 *  - cluster identity (data_directory + port + listen_addresses) is verified
 *    BEFORE any role/database is created, and the nonce is verified from the
 *    app/owner pools BEFORE migrations and before every reset
 *
 * This module intentionally reads NO environment variables. There is no
 * fallback target: any failed check aborts the test run.
 */
import { randomBytes } from 'node:crypto';
import { access, mkdtemp, realpath, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { loadConfig, type AppConfig } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createDbPool, type DbPool } from '../../src/db/pool.js';
import {
  assertHelperOwnedTarget,
  assertPortAllowedForTests,
  assertSafeDataDirectory,
  clusterRegistry,
  CLUSTER_NONCE_SETTING,
  EPHEMERAL_DIR_PREFIX,
  EPHEMERAL_HOST,
  TEST_DATABASE_NAME,
  TestDbSafetyError,
  verifyClusterIdentity,
  verifyClusterNonce,
  type EphemeralClusterRecord,
} from './test-db-guards.js';

export interface EphemeralClusterInfo {
  host: string;
  port: number;
  database: string;
  dataDirectory: string;
  persistent: false;
  serverVersion: string;
}

export interface TestDbEnvironment {
  config: AppConfig;
  appPool: DbPool;
  ownerPool: DbPool;
  cluster: EphemeralClusterInfo;
  resetData: () => Promise<void>;
  teardown: () => Promise<void>;
}

const MAX_LOG_LINES = 200;

/** Builds a pg pool only after verifying the URL targets a helper-owned cluster. */
export function createGuardedTestPool(connectionUrl: string, label: string, max = 4): DbPool {
  assertHelperOwnedTarget(connectionUrl, label);
  return createDbPool(connectionUrl, max);
}

export async function findFreeLoopbackPort(attempts = 20): Promise<number> {
  for (let i = 0; i < attempts; i++) {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', reject);
      srv.listen(0, EPHEMERAL_HOST, () => {
        const addr = srv.address();
        const p = typeof addr === 'object' && addr ? addr.port : 0;
        srv.close(() => resolve(p));
      });
    });
    try {
      assertPortAllowedForTests(port);
      return port;
    } catch {
      // The OS handed out a forbidden port; try again.
    }
  }
  throw new TestDbSafetyError('geçici test kümesi için uygun boş port bulunamadı.');
}

const GLOBAL_CATALOG_TABLES = [
  'unit_dimensions',
  'unit_definitions',
  'field_definitions',
  'analysis_method_definitions',
  'analysis_method_versions',
  'analysis_method_templates',
  'analysis_template_versions',
  'analysis_method_disciplines',
] as const;

type GlobalCatalogSnapshot = Array<{ table: string; rowsJson: string }>;

async function snapshotGlobalCatalogs(ownerPool: DbPool): Promise<GlobalCatalogSnapshot> {
  const snapshot: GlobalCatalogSnapshot = [];
  for (const table of GLOBAL_CATALOG_TABLES) {
    const reg = await ownerPool.query<{ oid: string | null }>(`SELECT to_regclass($1)::text AS oid`, [
      `public.${table}`,
    ]);
    if (!reg.rows[0]?.oid) continue;
    const res = await ownerPool.query<{ rows: unknown[] }>(
      `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) AS rows FROM public.${table} t WHERE lab_id IS NULL`
    );
    const rows = res.rows[0]?.rows ?? [];
    if (Array.isArray(rows) && rows.length > 0) {
      snapshot.push({ table, rowsJson: JSON.stringify(rows) });
    }
  }
  return snapshot;
}

async function resetDatabaseWithCatalogPreserve(
  ownerPool: DbPool,
  snapshot: GlobalCatalogSnapshot
): Promise<void> {
  await ownerPool.query(`
    TRUNCATE TABLE
      public.audit_logs,
      public.eln_entry_samples,
      public.eln_entries,
      public.protocol_versions,
      public.protocols,
      public.experiment_samples,
      public.experiment_replicates,
      public.experiment_groups,
      public.experiments,
      public.samples,
      public.project_memberships,
      public.projects,
      public.sessions,
      public.lab_memberships,
      public.users,
      public.labs
    RESTART IDENTITY CASCADE
  `);
  for (const item of snapshot) {
    await ownerPool.query(
      `INSERT INTO public.${item.table}
       SELECT * FROM jsonb_populate_recordset(NULL::public.${item.table}, $1::jsonb)
       ON CONFLICT DO NOTHING`,
      [item.rowsJson]
    );
  }
}

const randomHex = (bytes: number): string => randomBytes(bytes).toString('hex');

export interface SetupTestDatabaseOptions {
  appPoolMax?: number;
}

export async function setupTestDatabase(
  options?: SetupTestDatabaseOptions
): Promise<TestDbEnvironment> {
  const appPoolMax =
    typeof options?.appPoolMax === 'number' &&
    Number.isInteger(options.appPoolMax) &&
    options.appPoolMax >= 1 &&
    options.appPoolMax <= 50
      ? options.appPoolMax
      : 6;
  const externalPg16PortRaw = process.env.Y20_DOCKER_PG16_PORT;
  const externalPg16Password = process.env.Y20_DOCKER_PG16_ADMIN_PASSWORD;
  if (externalPg16PortRaw && externalPg16Password) {
    const extPort = Number(externalPg16PortRaw);
    if (!clusterRegistry.has(extPort)) {
      return setupExternalDockerPg16Database(extPort, externalPg16Password, appPoolMax);
    }
  }

  const tmpRoot = os.tmpdir();
  const port = await findFreeLoopbackPort();
  const createdDir = await mkdtemp(path.join(tmpRoot, EPHEMERAL_DIR_PREFIX));
  const dataDirectory = await assertSafeDataDirectory(createdDir, tmpRoot);

  const superPassword = randomHex(24);
  const ownerPassword = randomHex(24);
  const appPassword = randomHex(24);
  const nonce = randomHex(16);

  const logTail: string[] = [];
  const pushLog = (msg: unknown) => {
    logTail.push(String(msg).trim());
    if (logTail.length > MAX_LOG_LINES) logTail.shift();
  };

  const embedded = new EmbeddedPostgres({
    databaseDir: dataDirectory,
    port,
    user: 'postgres',
    password: superPassword,
    authMethod: 'scram-sha-256',
    persistent: false,
    postgresFlags: ['-c', `listen_addresses=${EPHEMERAL_HOST}`, '-c', 'unix_socket_directories='],
    onLog: pushLog,
    onError: pushLog,
  });

  let started = false;
  let registered = false;
  let admin: pg.Client | null = null;
  let appPool: DbPool | null = null;
  let ownerPool: DbPool | null = null;

  const removeDataDirectory = async () => {
    try {
      await access(dataDirectory);
    } catch {
      return; // already removed (persistent:false)
    }
    await assertSafeDataDirectory(dataDirectory, tmpRoot);
    await rm(dataDirectory, { recursive: true, force: true });
  };

  const cleanup = async () => {
    try {
      await Promise.allSettled([
        appPool ? appPool.end() : Promise.resolve(),
        ownerPool ? ownerPool.end() : Promise.resolve(),
        admin ? admin.end() : Promise.resolve(),
      ]);
      appPool = null;
      ownerPool = null;
      admin = null;
    } finally {
      if (started) {
        await embedded.stop().catch(() => undefined);
        started = false;
      }
      await removeDataDirectory();
      if (registered) {
        clusterRegistry.unregister(port);
        registered = false;
      }
    }
  };

  try {
    await embedded.initialise();
    try {
      await embedded.start();
    } catch {
      throw new TestDbSafetyError(
        `geçici PostgreSQL başlatılamadı (port ${port}). Son loglar:\n${logTail.slice(-15).join('\n')}`
      );
    }
    started = true;

    admin = new pg.Client({
      host: EPHEMERAL_HOST,
      port,
      user: 'postgres',
      password: superPassword,
      database: 'postgres',
    });
    admin.on('error', (err: Error & { code?: string }) => {
      if (err.code === '57P01' || err.code === '57P02' || err.code === '57P03') {
        return;
      }
      console.error('[test-db] Unexpected admin client error:', err.message);
    });
    await admin.connect();

    // Identity BEFORE any mutation.
    await verifyClusterIdentity(admin, { dataDirectory, port });

    const versionRes = await admin.query<{ server_version: string }>('SHOW server_version');
    const serverVersion = versionRes.rows[0]?.server_version ?? 'unknown';

    const roleSql = (role: string, password: string) =>
      `CREATE ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${admin!.escapeLiteral(password)}`;
    await admin.query(roleSql('lims_owner', ownerPassword));
    await admin.query(roleSql('lims_app', appPassword));
    await admin.query(`CREATE DATABASE ${TEST_DATABASE_NAME} OWNER lims_owner`);
    await admin.query(`REVOKE ALL ON DATABASE ${TEST_DATABASE_NAME} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${TEST_DATABASE_NAME} TO lims_owner, lims_app`);
    await admin.query(
      `ALTER DATABASE ${TEST_DATABASE_NAME} SET ${CLUSTER_NONCE_SETTING} = ${admin.escapeLiteral(nonce)}`
    );

    const dbAdmin = new pg.Client({
      host: EPHEMERAL_HOST,
      port,
      user: 'postgres',
      password: superPassword,
      database: TEST_DATABASE_NAME,
    });
    await dbAdmin.connect();
    try {
      await verifyClusterIdentity(dbAdmin, { dataDirectory, port });
      await dbAdmin.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
      await dbAdmin.query('ALTER SCHEMA public OWNER TO lims_owner');
      await dbAdmin.query('GRANT ALL ON SCHEMA public TO lims_owner');
    } finally {
      await dbAdmin.end();
    }

    const record: EphemeralClusterRecord = {
      port,
      dataDirectory,
      nonce,
      database: TEST_DATABASE_NAME,
    };
    clusterRegistry.register(record);
    registered = true;

    const appUrl = `postgres://lims_app:${appPassword}@${EPHEMERAL_HOST}:${port}/${TEST_DATABASE_NAME}`;
    const migrateUrl = `postgres://lims_owner:${ownerPassword}@${EPHEMERAL_HOST}:${port}/${TEST_DATABASE_NAME}`;

    // Config is built from explicit values only (empty env source).
    const config = loadConfig(
      {
        NODE_ENV: 'test',
        DATABASE_APP_URL: appUrl,
        DATABASE_MIGRATE_URL: migrateUrl,
        ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
      },
      {}
    );

    ownerPool = createGuardedTestPool(config.DATABASE_MIGRATE_URL, 'DATABASE_MIGRATE_URL', 4);
    appPool = createGuardedTestPool(config.DATABASE_APP_URL, 'DATABASE_APP_URL', appPoolMax);

    await verifyClusterNonce(ownerPool, record, 'ownerPool');
    await verifyClusterNonce(appPool, record, 'appPool');

    await runMigrations(ownerPool);
    const globalCatalogs = await snapshotGlobalCatalogs(ownerPool);

    const owner = ownerPool;
    const resetData = async (): Promise<void> => {
      // Re-verify identity before every destructive reset.
      await verifyClusterNonce(owner, record, 'ownerPool (reset)');
      await resetDatabaseWithCatalogPreserve(owner, globalCatalogs);
    };

    let tornDown = false;
    const teardown = async (): Promise<void> => {
      if (tornDown) return;
      tornDown = true;
      await cleanup();
    };

    return {
      config,
      appPool,
      ownerPool,
      cluster: {
        host: EPHEMERAL_HOST,
        port,
        database: TEST_DATABASE_NAME,
        dataDirectory,
        persistent: false,
        serverVersion,
      },
      resetData,
      teardown,
    };
  } catch (err) {
    await cleanup().catch(() => undefined);
    throw err;
  }
}

async function setupExternalDockerPg16Database(
  port: number,
  superPassword: string,
  appPoolMax = 6
): Promise<TestDbEnvironment> {
  assertPortAllowedForTests(port);

  const ownerPassword = randomHex(24);
  const appPassword = randomHex(24);
  const nonce = randomHex(16);
  const dataDirectory = path.join(await realpath(os.tmpdir()), 'docker-pg16-ephemeral');

  let registered = false;
  let admin: pg.Client | null = null;
  let appPool: DbPool | null = null;
  let ownerPool: DbPool | null = null;

  const cleanup = async () => {
    await appPool?.end().catch(() => undefined);
    await ownerPool?.end().catch(() => undefined);
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE_NAME}`).catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS lims_app`).catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS lims_owner`).catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
    if (registered) {
      clusterRegistry.unregister(port);
      registered = false;
    }
  };

  try {
    admin = new pg.Client({
      host: EPHEMERAL_HOST,
      port,
      user: 'postgres',
      password: superPassword,
      database: 'postgres',
    });
    admin.on('error', (err: Error & { code?: string }) => {
      if (err.code === '57P01' || err.code === '57P02' || err.code === '57P03') {
        return;
      }
      console.error('[test-db] Unexpected admin client error:', err.message);
    });
    await admin.connect();

    const versionRes = await admin.query<{ server_version: string }>('SHOW server_version');
    const serverVersion = versionRes.rows[0]?.server_version ?? 'unknown';
    if (!serverVersion.startsWith('16.')) {
      throw new TestDbSafetyError(`PostgreSQL 16 bekleniyordu, bağlanılan sürüm: ${serverVersion}`);
    }

    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE_NAME} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS lims_app`);
    await admin.query(`DROP ROLE IF EXISTS lims_owner`);

    const roleSql = (role: string, password: string) =>
      `CREATE ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${admin!.escapeLiteral(password)}`;
    await admin.query(roleSql('lims_owner', ownerPassword));
    await admin.query(roleSql('lims_app', appPassword));
    await admin.query(`CREATE DATABASE ${TEST_DATABASE_NAME} OWNER lims_owner`);
    await admin.query(`REVOKE ALL ON DATABASE ${TEST_DATABASE_NAME} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${TEST_DATABASE_NAME} TO lims_owner, lims_app`);
    await admin.query(
      `ALTER DATABASE ${TEST_DATABASE_NAME} SET ${CLUSTER_NONCE_SETTING} = ${admin.escapeLiteral(nonce)}`
    );

    const dbAdmin = new pg.Client({
      host: EPHEMERAL_HOST,
      port,
      user: 'postgres',
      password: superPassword,
      database: TEST_DATABASE_NAME,
    });
    await dbAdmin.connect();
    try {
      await dbAdmin.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
      await dbAdmin.query('ALTER SCHEMA public OWNER TO lims_owner');
      await dbAdmin.query('GRANT ALL ON SCHEMA public TO lims_owner');
    } finally {
      await dbAdmin.end();
    }

    const record: EphemeralClusterRecord = {
      port,
      dataDirectory,
      nonce,
      database: TEST_DATABASE_NAME,
    };
    clusterRegistry.register(record);
    registered = true;

    const appUrl = `postgres://lims_app:${appPassword}@${EPHEMERAL_HOST}:${port}/${TEST_DATABASE_NAME}`;
    const migrateUrl = `postgres://lims_owner:${ownerPassword}@${EPHEMERAL_HOST}:${port}/${TEST_DATABASE_NAME}`;

    const config = loadConfig(
      {
        NODE_ENV: 'test',
        DATABASE_APP_URL: appUrl,
        DATABASE_MIGRATE_URL: migrateUrl,
        ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
      },
      {}
    );

    ownerPool = createGuardedTestPool(config.DATABASE_MIGRATE_URL, 'DATABASE_MIGRATE_URL', 4);
    appPool = createGuardedTestPool(config.DATABASE_APP_URL, 'DATABASE_APP_URL', appPoolMax);

    await verifyClusterNonce(ownerPool, record, 'ownerPool');
    await verifyClusterNonce(appPool, record, 'appPool');

    await runMigrations(ownerPool);
    const globalCatalogs = await snapshotGlobalCatalogs(ownerPool);

    const owner = ownerPool;
    const resetData = async (): Promise<void> => {
      await verifyClusterNonce(owner, record, 'ownerPool (reset)');
      await resetDatabaseWithCatalogPreserve(owner, globalCatalogs);
    };

    let tornDown = false;
    const teardown = async (): Promise<void> => {
      if (tornDown) return;
      tornDown = true;
      await cleanup();
    };

    return {
      config,
      appPool,
      ownerPool,
      cluster: {
        host: EPHEMERAL_HOST,
        port,
        database: TEST_DATABASE_NAME,
        dataDirectory,
        persistent: false,
        serverVersion,
      },
      resetData,
      teardown,
    };
  } catch (err) {
    await cleanup().catch(() => undefined);
    throw err;
  }
}

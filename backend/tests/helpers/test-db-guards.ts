/**
 * Pure safety guards for the test database helper (audit finding Y4).
 *
 * These functions never open network connections themselves; they validate
 * targets *before* any connection is attempted, and verify the identity of a
 * cluster through an injected `Queryable` once connected.
 */
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { DEV_DATABASE_PORTS, parseDatabaseUrl } from '../../src/config/env.js';

export const EPHEMERAL_DIR_PREFIX = 'agro-lims-pgtest-';
export const TEST_DATABASE_NAME = 'agro_lims_test';
export const EPHEMERAL_HOST = '127.0.0.1';
export const CLUSTER_NONCE_SETTING = 'lims_test.cluster_nonce';

/** Legacy knobs that used to redirect tests to arbitrary servers. Their presence aborts the run. */
export const FORBIDDEN_TEST_ENV_VARS = [
  'TEST_POSTGRES_ADMIN_URL',
  'TEST_DATABASE_APP_URL',
  'TEST_DATABASE_MIGRATE_URL',
] as const;

/** Variables that could influence `pg` defaults or app config; scrubbed from the test process. */
const SCRUBBED_ENV_EXACT: ReadonlySet<string> = new Set([
  'DATABASE_APP_URL',
  'DATABASE_MIGRATE_URL',
  'DATABASE_URL',
]);

export class TestDbSafetyError extends Error {
  constructor(message: string) {
    super(`TEST DB SAFETY BLOCK: ${message}`);
    this.name = 'TestDbSafetyError';
  }
}

export interface EphemeralClusterRecord {
  port: number;
  dataDirectory: string;
  nonce: string;
  database: string;
}

/** In-process registry of clusters created (and owned) by the test helper. */
export class EphemeralClusterRegistry {
  private readonly byPort = new Map<number, EphemeralClusterRecord>();

  register(record: EphemeralClusterRecord): void {
    assertPortAllowedForTests(record.port);
    if (this.byPort.has(record.port)) {
      throw new TestDbSafetyError(`port ${record.port} zaten kayıtlı bir geçici kümeye ait.`);
    }
    if (!record.database.endsWith('_test')) {
      throw new TestDbSafetyError(`veritabanı adı "_test" ile bitmeli.`);
    }
    if (!/^[0-9a-f]{32,}$/.test(record.nonce)) {
      throw new TestDbSafetyError('küme nonce değeri en az 128-bit hex olmalı.');
    }
    this.byPort.set(record.port, { ...record });
  }

  unregister(port: number): void {
    this.byPort.delete(port);
  }

  get(port: number): EphemeralClusterRecord | undefined {
    const record = this.byPort.get(port);
    return record ? { ...record } : undefined;
  }

  has(port: number): boolean {
    return this.byPort.has(port);
  }
}

export const clusterRegistry = new EphemeralClusterRegistry();

/**
 * Throws if a forbidden redirect variable is present; returns the list of
 * variables that must be removed from the test process environment.
 */
export function inspectTestEnvironment(env: Readonly<Record<string, string | undefined>>): string[] {
  const forbidden = FORBIDDEN_TEST_ENV_VARS.filter((key) => env[key] !== undefined && env[key] !== '');
  if (forbidden.length > 0) {
    throw new TestDbSafetyError(
      `${forbidden.join(', ')} artık desteklenmiyor ve tanımlıyken testler başlatılmaz. ` +
        'Testler yalnızca kendi oluşturdukları geçici PostgreSQL kümesini kullanır; bu değişkenleri kaldırın.'
    );
  }
  return Object.keys(env).filter((key) => SCRUBBED_ENV_EXACT.has(key) || /^PG[A-Z]+$/.test(key));
}

export function assertPortAllowedForTests(port: number): void {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new TestDbSafetyError(`port ${String(port)} geçici test kümesi için geçersiz.`);
  }
  if (DEV_DATABASE_PORTS.has(port)) {
    throw new TestDbSafetyError(
      `port ${port} geliştirme/varsayılan PostgreSQL portudur; testler bu porta asla bağlanmaz.`
    );
  }
}

/**
 * Validates — without connecting — that a connection URL targets a cluster
 * registered by the helper. Rejects dev ports, non-loopback hosts, query-string
 * overrides, unknown ports, and mismatched database names.
 */
export function assertHelperOwnedTarget(
  connectionUrl: string,
  label: string,
  registry: EphemeralClusterRegistry = clusterRegistry
): EphemeralClusterRecord {
  let target;
  try {
    target = parseDatabaseUrl(connectionUrl, label);
  } catch (err) {
    throw new TestDbSafetyError((err as Error).message);
  }
  if (target.paramKeys.length > 0) {
    throw new TestDbSafetyError(`${label}: test bağlantı URL'sinde sorgu parametresine izin verilmez.`);
  }
  if (target.host !== EPHEMERAL_HOST) {
    throw new TestDbSafetyError(`${label}: host "${target.host}" kabul edilmez; yalnızca ${EPHEMERAL_HOST}.`);
  }
  assertPortAllowedForTests(target.port);
  const record = registry.get(target.port);
  if (!record) {
    throw new TestDbSafetyError(
      `${label}: port ${target.port} üzerindeki küme test yardımcısı tarafından oluşturulmadı.`
    );
  }
  if (target.database !== record.database) {
    throw new TestDbSafetyError(`${label}: veritabanı "${target.database}" kayıtlı test veritabanı değil.`);
  }
  return record;
}

async function realpathOrNull(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
}

/** Ensures a data directory is a helper-created directory directly under `tmpRoot`. */
export async function assertSafeDataDirectory(dataDirectory: string, tmpRoot: string): Promise<string> {
  const resolvedDir = await realpathOrNull(dataDirectory);
  const resolvedRoot = await realpathOrNull(tmpRoot);
  if (!resolvedDir || !resolvedRoot) {
    throw new TestDbSafetyError('geçici veri dizini çözümlenemedi.');
  }
  if (path.dirname(resolvedDir) !== resolvedRoot || !path.basename(resolvedDir).startsWith(EPHEMERAL_DIR_PREFIX)) {
    throw new TestDbSafetyError(`veri dizini "${resolvedDir}" yardımcının geçici dizini değil.`);
  }
  return resolvedDir;
}

export interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[]
  ): Promise<{ rows: R[] }>;
}

/**
 * Superuser-level identity check, executed BEFORE the helper mutates anything:
 * the server we reached must be running from our own data directory, on our
 * port, listening only on 127.0.0.1.
 */
export async function verifyClusterIdentity(
  admin: Queryable,
  expected: { dataDirectory: string; port: number }
): Promise<void> {
  const res = await admin.query<{ data_directory: string; port: string; listen_addresses: string }>(
    `SELECT current_setting('data_directory') AS data_directory,
            current_setting('port') AS port,
            current_setting('listen_addresses') AS listen_addresses`
  );
  const row = res.rows[0];
  if (!row) {
    throw new TestDbSafetyError('küme kimliği okunamadı.');
  }
  const actualDir = await realpathOrNull(row.data_directory);
  const expectedDir = await realpathOrNull(expected.dataDirectory);
  if (!actualDir || !expectedDir || actualDir !== expectedDir) {
    throw new TestDbSafetyError(
      'bağlanılan sunucunun veri dizini yardımcının oluşturduğu dizin değil; başka bir kümeye bağlanılmış olabilir.'
    );
  }
  if (Number.parseInt(row.port, 10) !== expected.port) {
    throw new TestDbSafetyError(`bağlanılan sunucu portu (${row.port}) beklenen port (${expected.port}) değil.`);
  }
  if (row.listen_addresses !== EPHEMERAL_HOST) {
    throw new TestDbSafetyError(`listen_addresses "${row.listen_addresses}" yalnızca ${EPHEMERAL_HOST} olmalı.`);
  }
}

/**
 * Role-agnostic identity check usable from the non-superuser app/owner pools:
 * the per-run random nonce is stored as a database-level setting only on the
 * helper's own cluster.
 */
export async function verifyClusterNonce(
  q: Queryable,
  expected: { nonce: string; port: number; database: string },
  label: string
): Promise<void> {
  const res = await q.query<{ nonce: string | null; db: string; port: number | null }>(
    `SELECT current_setting('${CLUSTER_NONCE_SETTING}', true) AS nonce,
            current_database() AS db,
            inet_server_port() AS port`
  );
  const row = res.rows[0];
  if (!row || row.nonce !== expected.nonce || row.db !== expected.database || row.port !== expected.port) {
    throw new TestDbSafetyError(
      `${label}: bağlantı, yardımcının oluşturduğu geçici kümeye ait değil (nonce/port/veritabanı uyuşmuyor).`
    );
  }
}

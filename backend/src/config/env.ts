import { z } from 'zod';

/**
 * Application configuration loader.
 *
 * Security model (audit finding O11):
 *  - There are NO in-code database credentials or connection-string defaults.
 *    All environments must provide DATABASE_APP_URL / DATABASE_MIGRATE_URL
 *    explicitly (development loads them from `.env` via `node --env-file`).
 *  - NODE_ENV must be set explicitly; a missing NODE_ENV never silently
 *    becomes "development" (which would relax production checks).
 *  - In production, secrets must be strong and must not be known
 *    development/example values; ALLOWED_ORIGINS must be explicit HTTPS origins.
 *  - Error messages never echo connection strings or secrets.
 */

export type NodeEnv = 'development' | 'test' | 'production';

export interface AppConfig {
  NODE_ENV: NodeEnv;
  HOST: string;
  PORT: number;
  DESKTOP_LOCAL_MODE: boolean;
  ALLOWED_ORIGINS: string[];
  TRUST_PROXY: string[] | boolean;
  SESSION_COOKIE_NAME: string;
  SESSION_TTL_HOURS: number;
  DATABASE_APP_URL: string;
  DATABASE_MIGRATE_URL: string;
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {
  public readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Geçersiz yapılandırma:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

/** Ports used by local development / default PostgreSQL servers. Tests must never use them. */
export const DEV_DATABASE_PORTS: ReadonlySet<number> = new Set([5432, 54329]);

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export const MIN_PRODUCTION_SECRET_LENGTH = 16;

/** Secrets that have appeared in this repository's scripts, examples, or tests. */
export const KNOWN_INSECURE_SECRETS: ReadonlySet<string> = new Set([
  'local_dev_app_pw',
  'local_dev_owner_pw',
  'local_pg_superuser_pw',
  'test_only_app_pw',
  'test_only_owner_pw',
  'postgres_local_test_admin',
  'example_dev_only_superuser_pw',
  'example_dev_only_owner_pw',
  'example_dev_only_app_pw',
  'CHANGE_ME_LOCAL_APP_DEV_ONLY',
  'CHANGE_ME_LOCAL_OWNER_DEV_ONLY',
  'postgres',
  'password',
]);

const PLACEHOLDER_SECRET_PATTERN =
  /change[_-]?me|example|placeholder|dev[_-]?only|test[_-]?only|local[_-]?(dev|pg)|insecure/i;

/**
 * libpq/pg connection-string query parameters that can silently override the
 * host, port, credentials, or database encoded in the URL authority/path
 * (e.g. `postgres://u:p@127.0.0.1:55001/x_test?host=prod.example.com`).
 * These are rejected in every environment.
 */
const CONNECTION_OVERRIDE_PARAMS: ReadonlySet<string> = new Set([
  'host',
  'hostaddr',
  'port',
  'user',
  'password',
  'dbname',
  'database',
  'service',
  'servicefile',
  'passfile',
  'options',
]);

/** Query parameters permitted in non-test environments (TLS and diagnostics only). */
const ALLOWED_CONNECTION_PARAMS: ReadonlySet<string> = new Set([
  'sslmode',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'application_name',
]);

export interface ParsedDatabaseUrl {
  user: string;
  password: string;
  host: string;
  port: number;
  database: string;
  paramKeys: string[];
}

/**
 * Strictly parses a PostgreSQL connection URL. Throws messages that reference
 * only the provided label, never the URL itself (which contains a secret).
 */
export function parseDatabaseUrl(connectionUrl: string, label: string): ParsedDatabaseUrl {
  let parsed: URL;
  try {
    parsed = new URL(connectionUrl);
  } catch {
    throw new Error(`${label}: geçerli bir PostgreSQL bağlantı URL'si değil.`);
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`${label}: protokol "postgres:" veya "postgresql:" olmalı.`);
  }

  const host = parsed.hostname;
  if (!host || host.startsWith('%2F') || host.startsWith('/')) {
    throw new Error(`${label}: açık bir TCP host adı içermeli (Unix soket yolu kabul edilmez).`);
  }

  const portText = parsed.port || '5432';
  const port = Number.parseInt(portText, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== portText) {
    throw new Error(`${label}: port geçersiz.`);
  }

  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!database || database.includes('/')) {
    throw new Error(`${label}: veritabanı adı içermeli.`);
  }

  const user = decodeURIComponent(parsed.username);
  if (!user) {
    throw new Error(`${label}: kullanıcı adı içermeli.`);
  }

  const password = decodeURIComponent(parsed.password);
  if (!password) {
    throw new Error(`${label}: parola içermeli.`);
  }

  const paramKeys = [...new Set([...parsed.searchParams.keys()].map((k) => k.toLowerCase()))];
  for (const key of paramKeys) {
    if (CONNECTION_OVERRIDE_PARAMS.has(key)) {
      throw new Error(
        `${label}: "${key}" sorgu parametresi host/port/kimlik/veritabanını geçersiz kılabileceği için reddedildi.`
      );
    }
  }

  return {
    user,
    password,
    host,
    port,
    database,
    paramKeys,
  };
}

/**
 * Ensures a database URL used under NODE_ENV=test can only target a local,
 * non-development-port, `*_test` database with no query-string overrides.
 * (Defense in depth: the test helper additionally verifies cluster identity.)
 */
export function assertSafeTestDatabaseUrl(connectionUrl: string, label: string): void {
  let target: ParsedDatabaseUrl;
  try {
    target = parseDatabaseUrl(connectionUrl, label);
  } catch (err) {
    throw new Error(`SECURITY SAFETY BLOCK: ${(err as Error).message}`);
  }

  const problems: string[] = [];
  if (!target.database.endsWith('_test')) {
    problems.push(`veritabanı "${target.database}" "_test" ile bitmiyor`);
  }
  if (!LOOPBACK_HOSTNAMES.has(target.host)) {
    problems.push(`host "${target.host}" yerel loopback adresi değil`);
  }
  if (DEV_DATABASE_PORTS.has(target.port)) {
    problems.push(`port ${target.port} geliştirme/varsayılan PostgreSQL portu`);
  }
  if (target.paramKeys.length > 0) {
    problems.push('test bağlantı URL\'sinde sorgu parametresine izin verilmez');
  }

  if (problems.length > 0) {
    throw new Error(
      `SECURITY SAFETY BLOCK: ${label} test için güvenli değil (${problems.join('; ')}). ` +
        'Testler yalnızca test yardımcısının oluşturduğu geçici kümeyi hedefleyebilir.'
    );
  }
}

function validateOrigins(
  raw: string,
  nodeEnv: NodeEnv,
  desktopLocalMode: boolean,
  issues: string[]
): string[] {
  const entries = raw
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);

  if (entries.length === 0) {
    issues.push('ALLOWED_ORIGINS en az bir origin içermeli.');
    return [];
  }

  for (const entry of entries) {
    if (entry === '*' || entry.toLowerCase() === 'null') {
      issues.push(`ALLOWED_ORIGINS: "${entry}" joker/null origin olarak kabul edilmez.`);
      continue;
    }
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      issues.push(`ALLOWED_ORIGINS: "${entry}" geçerli bir origin değil.`);
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      issues.push(`ALLOWED_ORIGINS: "${entry}" http(s) olmalı.`);
      continue;
    }
    if (url.origin !== entry) {
      issues.push(
        `ALLOWED_ORIGINS: "${entry}" yalnızca şema+host+port içermeli (yol/sondaki "/" olmadan), beklenen "${url.origin}".`
      );
      continue;
    }
    if (nodeEnv === 'production') {
      if (desktopLocalMode) {
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
          issues.push(
            `ALLOWED_ORIGINS: DESKTOP_LOCAL_MODE=true iken üretimde yalnızca açık "http://127.0.0.1:<port>" origin'ine izin verilir ("${entry}" reddedildi).`
          );
        }
      } else {
        if (url.protocol !== 'https:') {
          issues.push(`ALLOWED_ORIGINS: üretimde "${entry}" HTTPS olmalı.`);
        }
        if (LOOPBACK_HOSTNAMES.has(url.hostname)) {
          issues.push(`ALLOWED_ORIGINS: üretimde loopback origin "${entry}" kabul edilmez.`);
        }
      }
    }
  }
  return entries;
}

function validateProductionDatabaseUrl(
  target: ParsedDatabaseUrl,
  label: string,
  issues: string[]
): void {
  const secret = target.password;
  if (!secret) {
    issues.push(`${label}: üretimde parola zorunlu.`);
  } else {
    if (secret.length < MIN_PRODUCTION_SECRET_LENGTH) {
      issues.push(`${label}: üretim parolası en az ${MIN_PRODUCTION_SECRET_LENGTH} karakter olmalı.`);
    }
    if (KNOWN_INSECURE_SECRETS.has(secret) || PLACEHOLDER_SECRET_PATTERN.test(secret)) {
      issues.push(`${label}: bilinen geliştirme/örnek parolası üretimde kullanılamaz.`);
    }
  }
  if (/_(dev|test)$/i.test(target.database)) {
    issues.push(`${label}: üretimde "_dev"/"_test" veritabanı hedeflenemez.`);
  }
  for (const key of target.paramKeys) {
    if (!ALLOWED_CONNECTION_PARAMS.has(key)) {
      issues.push(`${label}: "${key}" sorgu parametresine izin verilmez.`);
    }
  }
}

const PrimitiveSchema = z.object({
  HOST: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535),
  SESSION_COOKIE_NAME: z.string().min(3).max(64),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720),
});

const DEV_DEFAULT_ALLOWED_ORIGINS = 'http://localhost:5173,http://127.0.0.1:5173';

function parseTrustProxy(
  raw: string | undefined,
  nodeEnv: NodeEnv,
  issues: string[]
): string[] | boolean {
  if (raw === undefined) {
    return nodeEnv === 'production' ? ['loopback', 'uniquelocal'] : false;
  }
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'false') {
    return false;
  }
  if (trimmed.toLowerCase() === 'true' || trimmed === '*') {
    if (nodeEnv === 'production') {
      issues.push(
        'TRUST_PROXY: üretimde koşulsuz "true" veya "*" kullanılamaz; güvenilen proxy IP/CIDR veya "loopback,uniquelocal" belirtin.'
      );
      return false;
    }
    return true;
  }
  const entries = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    return false;
  }
  return entries;
}

/**
 * Loads and validates configuration.
 *
 * @param overrides explicit values (take precedence over `source`)
 * @param source environment source (defaults to process.env; injectable for tests)
 * @throws ConfigError listing every problem (without secret values)
 */
export function loadConfig(
  env: EnvSource = process.env,
  fallbackSource: EnvSource = {}
): AppConfig {
  const pick = (key: string): string | undefined => {
    const value = key in env ? env[key] : fallbackSource[key];
    return value === undefined || value === '' ? undefined : value;
  };

  const issues: string[] = [];

  const nodeEnvRaw = pick('NODE_ENV');
  if (nodeEnvRaw !== 'development' && nodeEnvRaw !== 'test' && nodeEnvRaw !== 'production') {
    throw new ConfigError([
      nodeEnvRaw === undefined
        ? 'NODE_ENV açıkça tanımlanmalı (development | test | production).'
        : 'NODE_ENV yalnızca development | test | production olabilir.',
    ]);
  }
  const nodeEnv: NodeEnv = nodeEnvRaw;

  const primitives = PrimitiveSchema.safeParse({
    HOST: pick('HOST') ?? '127.0.0.1',
    PORT: pick('PORT') ?? '4000',
    SESSION_COOKIE_NAME: pick('SESSION_COOKIE_NAME') ?? 'lims_session',
    SESSION_TTL_HOURS: pick('SESSION_TTL_HOURS') ?? '12',
  });
  if (!primitives.success) {
    for (const issue of primitives.error.issues) {
      issues.push(`${issue.path.join('.')}: geçersiz değer.`);
    }
  }

  const rawDesktopLocalMode = pick('DESKTOP_LOCAL_MODE');
  let desktopLocalMode = false;
  if (rawDesktopLocalMode !== undefined) {
    const normalized = rawDesktopLocalMode.trim().toLowerCase();
    if (normalized === 'true') {
      desktopLocalMode = true;
    } else if (normalized === 'false') {
      desktopLocalMode = false;
    } else {
      issues.push('DESKTOP_LOCAL_MODE yalnızca "true" veya "false" olabilir.');
    }
  }

  if (desktopLocalMode && primitives.success && primitives.data.HOST !== '127.0.0.1') {
    issues.push('DESKTOP_LOCAL_MODE=true olduğunda HOST yalnızca "127.0.0.1" olabilir.');
  }

  const rawOrigins = pick('ALLOWED_ORIGINS');
  let allowedOrigins: string[] = [];
  if (rawOrigins === undefined) {
    if (nodeEnv === 'production') {
      issues.push('ALLOWED_ORIGINS üretimde açıkça tanımlanmalı.');
    } else {
      allowedOrigins = validateOrigins(DEV_DEFAULT_ALLOWED_ORIGINS, nodeEnv, desktopLocalMode, issues);
    }
  } else {
    allowedOrigins = validateOrigins(rawOrigins, nodeEnv, desktopLocalMode, issues);
  }

  const databaseUrls: Partial<Record<'DATABASE_APP_URL' | 'DATABASE_MIGRATE_URL', string>> = {};
  const parsedTargets: Partial<Record<'DATABASE_APP_URL' | 'DATABASE_MIGRATE_URL', ParsedDatabaseUrl>> = {};

  for (const label of ['DATABASE_APP_URL', 'DATABASE_MIGRATE_URL'] as const) {
    const value = pick(label);
    if (value === undefined) {
      issues.push(
        `${label} tanımlı değil. Geliştirmede .env dosyasını oluşturun (cp .env.example .env); ` +
          'kodda varsayılan bağlantı bilgisi yoktur.'
      );
      continue;
    }
    databaseUrls[label] = value;
    try {
      parsedTargets[label] = parseDatabaseUrl(value, label);
    } catch (err) {
      issues.push((err as Error).message);
      continue;
    }
    if (nodeEnv === 'test') {
      try {
        assertSafeTestDatabaseUrl(value, label);
      } catch (err) {
        issues.push((err as Error).message);
      }
    }
    if (nodeEnv === 'production') {
      validateProductionDatabaseUrl(parsedTargets[label]!, label, issues);
    }
  }

  const appTarget = parsedTargets.DATABASE_APP_URL;
  const migrateTarget = parsedTargets.DATABASE_MIGRATE_URL;
  if (appTarget && migrateTarget && appTarget.user === migrateTarget.user) {
    issues.push(
      'SECURITY CONFIGURATION ERROR: DATABASE_APP_URL and DATABASE_MIGRATE_URL must use distinct database roles.'
    );
  }
  if (
    nodeEnv === 'production' &&
    appTarget &&
    migrateTarget &&
    appTarget.password === migrateTarget.password
  ) {
    issues.push(
      'SECURITY CONFIGURATION ERROR: DATABASE_APP_URL and DATABASE_MIGRATE_URL must use distinct passwords in production.'
    );
  }

  const trustProxy = parseTrustProxy(pick('TRUST_PROXY'), nodeEnv, issues);

  if (issues.length > 0 || !primitives.success) {
    throw new ConfigError(issues);
  }

  return {
    NODE_ENV: nodeEnv,
    HOST: primitives.data.HOST,
    PORT: primitives.data.PORT,
    DESKTOP_LOCAL_MODE: desktopLocalMode,
    ALLOWED_ORIGINS: allowedOrigins,
    TRUST_PROXY: trustProxy,
    SESSION_COOKIE_NAME: primitives.data.SESSION_COOKIE_NAME,
    SESSION_TTL_HOURS: primitives.data.SESSION_TTL_HOURS,
    DATABASE_APP_URL: databaseUrls.DATABASE_APP_URL!,
    DATABASE_MIGRATE_URL: databaseUrls.DATABASE_MIGRATE_URL!,
  };
}

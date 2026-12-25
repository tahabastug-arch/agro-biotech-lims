import pg from 'pg';

const { Pool } = pg;

export type DbPool = pg.Pool;
export type DbClient = pg.PoolClient;

const EXPECTED_SHUTDOWN_PG_CODES = new Set(['57P01', '57P02', '57P03']);

export function createDbPool(connectionString: string, maxConnections = 10): DbPool {
  const pool = new Pool({
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  // Prevent unhandled EventEmitter errors when idle/ending clients receive
  // backend termination notices (e.g., 57P01 during graceful PG shutdown),
  // while still surfacing unexpected runtime pool errors.
  pool.on('error', (err: Error & { code?: string }) => {
    const isExpectedShutdown =
      pool.ending || (typeof err.code === 'string' && EXPECTED_SHUTDOWN_PG_CODES.has(err.code));
    if (isExpectedShutdown) {
      return;
    }
    console.error('[db/pool] Unexpected idle client error:', err.message);
  });

  return pool;
}

export interface RuntimeRoleAuditResult {
  currentUser: string;
  isSuperuser: boolean;
  canBypassRls: boolean;
  canCreateDb: boolean;
  canCreateRole: boolean;
  ownedPublicTableCount: number;
}

/**
 * Verifies at runtime that the application database connection does NOT use
 * a superuser, BYPASSRLS, CREATEDB, CREATEROLE, or table-owner role.
 */
export async function verifyRuntimeRoleSecurity(appPool: DbPool): Promise<RuntimeRoleAuditResult> {
  const roleRes = await appPool.query<{
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
  }>(
    `SELECT
       r.rolname,
       r.rolsuper,
       r.rolbypassrls,
       r.rolcreatedb,
       r.rolcreaterole
     FROM pg_catalog.pg_roles r
     WHERE r.rolname = current_user`
  );

  const roleRow = roleRes.rows[0];
  if (!roleRow) {
    throw new Error('Unable to inspect current_user in pg_roles');
  }

  const ownedTablesRes = await appPool.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM pg_catalog.pg_tables
     WHERE schemaname = 'public'
       AND tableowner = current_user`
  );

  const ownedPublicTableCount = Number.parseInt(ownedTablesRes.rows[0]?.count ?? '0', 10);

  const audit: RuntimeRoleAuditResult = {
    currentUser: roleRow.rolname,
    isSuperuser: roleRow.rolsuper,
    canBypassRls: roleRow.rolbypassrls,
    canCreateDb: roleRow.rolcreatedb,
    canCreateRole: roleRow.rolcreaterole,
    ownedPublicTableCount,
  };

  if (audit.isSuperuser) {
    throw new Error(
      `SECURITY VIOLATION: Application database role "${audit.currentUser}" has SUPERUSER privilege.`
    );
  }
  if (audit.canBypassRls) {
    throw new Error(
      `SECURITY VIOLATION: Application database role "${audit.currentUser}" has BYPASSRLS privilege.`
    );
  }
  if (audit.canCreateDb || audit.canCreateRole) {
    throw new Error(
      `SECURITY VIOLATION: Application database role "${audit.currentUser}" has administrative CREATEDB/CREATEROLE privileges.`
    );
  }
  if (audit.ownedPublicTableCount > 0) {
    throw new Error(
      `SECURITY VIOLATION: Application database role "${audit.currentUser}" owns ${audit.ownedPublicTableCount} table(s) in schema public.`
    );
  }

  return audit;
}

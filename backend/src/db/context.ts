import { AppError } from '../security/errors.js';
import type { DbClient, DbPool } from './pool.js';

export interface TransactionOptions {
  statementTimeoutMs?: number | undefined;
  idleInTransactionTimeoutMs?: number | undefined;
}

export interface AuthenticatedDbContext extends TransactionOptions {
  sessionTokenHash: string;
  userId?: string | undefined;
  labId?: string | undefined;
}

const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS = 10_000;

const FATAL_PG_ERROR_CODES = new Set([
  '25P03', // idle_in_transaction_session_timeout (FATAL: terminating connection)
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '57P04', // database_dropped
  '58000', // system_error
  '58030', // io_error
  'XX000', // internal_error
]);

/**
 * Classifies whether a PostgreSQL / socket error permanently invalidates the
 * underlying connection so it must be evicted from the pool via `client.release(err)`.
 *
 * Recoverable query cancellations such as `57014` (`query_canceled` / `statement_timeout`)
 * leave the backend process and protocol stream intact after `ROLLBACK` and therefore
 * return `false`.
 */
export function isFatalConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const pgErr = error as {
    code?: unknown;
    syscall?: unknown;
    message?: unknown;
  };

  if (typeof pgErr.code === 'string') {
    if (pgErr.code === '57014') {
      return false;
    }
    if (pgErr.code.startsWith('08') || FATAL_PG_ERROR_CODES.has(pgErr.code)) {
      return true;
    }
  }

  if (typeof pgErr.syscall === 'string') {
    return true;
  }

  if (
    typeof pgErr.message === 'string' &&
    /Connection terminated|terminating connection|Client has encountered a connection error|ECONNRESET|EPIPE|socket hang up/i.test(
      pgErr.message
    )
  ) {
    return true;
  }

  return false;
}

function sanitizeTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}

/**
 * Runs a callback inside an explicit SQL transaction (BEGIN ... COMMIT / ROLLBACK)
 * with bounded transaction-local `statement_timeout` and `idle_in_transaction_session_timeout`.
 *
 * Connection pool hygiene policy:
 * - Recoverable errors (e.g. `57014` statement_timeout) where `ROLLBACK` succeeds
 *   return the healthy connection to the pool (`client.release()`).
 * - Fatal connection/session errors (`25P03`, `08xxx`, `57P01`–`57P04`, socket failures),
 *   any error thrown during `COMMIT` (ambiguous commit outcome), or any failure during
 *   `ROLLBACK` evict the connection from the pool (`client.release(releaseError)`).
 */
export async function withTransaction<T>(
  pool: DbPool,
  operation: (client: DbClient) => Promise<T>,
  options?: TransactionOptions
): Promise<T> {
  const client = await pool.connect();
  const statementTimeoutMs = sanitizeTimeoutMs(
    options?.statementTimeoutMs,
    DEFAULT_STATEMENT_TIMEOUT_MS
  );
  const idleInTxTimeoutMs = sanitizeTimeoutMs(
    options?.idleInTransactionTimeoutMs,
    DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS
  );

  let releaseError: Error | undefined;
  let asyncConnectionError: Error | undefined;
  let commitAttempted = false;

  const onClientError = (err: Error) => {
    asyncConnectionError = err;
  };
  if (typeof client.on === 'function') {
    client.on('error', onClientError);
  }

  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT
         pg_catalog.set_config('statement_timeout', $1, true),
         pg_catalog.set_config('idle_in_transaction_session_timeout', $2, true)`,
      [String(statementTimeoutMs), String(idleInTxTimeoutMs)]
    );

    const result = await operation(client);

    commitAttempted = true;
    await client.query('COMMIT');
    return result;
  } catch (error) {
    const primaryError =
      error instanceof Error ? error : new Error(String(error));

    if (
      commitAttempted ||
      asyncConnectionError !== undefined ||
      isFatalConnectionError(error)
    ) {
      releaseError = asyncConnectionError ?? primaryError;
    }

    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      releaseError =
        asyncConnectionError ??
        (rollbackErr instanceof Error
          ? rollbackErr
          : new Error(String(rollbackErr)));
    }

    throw error;
  } finally {
    if (typeof client.removeListener === 'function') {
      client.removeListener('error', onClientError);
    }
    client.release(releaseError);
  }
}

/**
 * Runs a callback inside an explicit SQL transaction with the transaction-local
 * PostgreSQL RLS session context variable (`app.current_session_token_hash`).
 *
 * Passing `true` (`is_local`) to `set_config` guarantees the session token hash
 * is scoped strictly to the current transaction and never leaks across pool checkouts.
 */
export async function withAuthenticatedDbContext<T>(
  pool: DbPool,
  context: AuthenticatedDbContext,
  operation: (client: DbClient) => Promise<T>
): Promise<T> {
  if (
    typeof context.sessionTokenHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(context.sessionTokenHash)
  ) {
    throw new Error('Invalid sessionTokenHash format for authenticated DB context');
  }

  return withTransaction(
    pool,
    async (client) => {
      await client.query(
        `SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`,
        [context.sessionTokenHash]
      );

      if (context.userId !== undefined || context.labId !== undefined) {
        const identityRes = await client.query<{
          user_id: string | null;
          lab_id: string | null;
        }>(
          `SELECT
             public.app_current_user_id() AS user_id,
             public.app_current_lab_id() AS lab_id`
        );
        const resolved = identityRes.rows[0];
        if (
          !resolved ||
          (context.userId !== undefined && resolved.user_id !== context.userId) ||
          (context.labId !== undefined && resolved.lab_id !== context.labId)
        ) {
          throw new AppError(
            403,
            'SESSION_IDENTITY_MISMATCH',
            'Oturum kimliği ile işlem bağlamı uyuşmuyor.'
          );
        }
      }

      return operation(client);
    },
    {
      statementTimeoutMs: context.statementTimeoutMs,
      idleInTransactionTimeoutMs: context.idleInTransactionTimeoutMs,
    }
  );
}

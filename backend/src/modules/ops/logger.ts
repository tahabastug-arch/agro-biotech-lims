import type { DbPool } from '../../db/pool.js';
import type { SystemLogItem, SystemLogLevel } from './ops.types.js';

const SENSITIVE_KEY_PATTERN =
  /pass(word)?|token|secret|cookie|authorization|csrf|session|hash|database_.*url|connectionstring|dsn|private_key|api_key/i;

const CONNECTION_URL_PATTERN = /postgres(?:ql)?:\/\/[^\s'"]+/gi;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;

export function sanitizeLogString(value: string): string {
  return value
    .replace(CONNECTION_URL_PATTERN, 'postgresql://[REDACTED]')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .slice(0, 1000);
}

export function sanitizeLogMetadata(input: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4 || !input || typeof input !== 'object' || Array.isArray(input)) {
    return {};
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (typeof v === 'string') {
      out[k] = sanitizeLogString(v);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 20).map((item) => (typeof item === 'string' ? sanitizeLogString(item) : item));
    } else if (typeof v === 'object') {
      out[k] = sanitizeLogMetadata(v, depth + 1);
    }
  }
  return out;
}

export interface LogSystemEventInput {
  level: SystemLogLevel;
  module: string;
  action: string;
  message: string;
  requestId?: string | null;
  userId?: string | null;
  labId?: string | null;
  errorCode?: string | null;
  durationMs?: number | null;
  metadata?: Record<string, unknown>;
}

export async function recordSystemLog(pool: DbPool, input: LogSystemEventInput): Promise<void> {
  const sanitizedMessage = sanitizeLogString(input.message);
  const sanitizedMetadata = sanitizeLogMetadata(input.metadata ?? {});
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.round(input.durationMs)
      : null;

  try {
    await pool.query(
      `INSERT INTO public.system_logs (
         lab_id, user_id, request_id, level, module, action, error_code, duration_ms, message, metadata
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        input.labId ?? null,
        input.userId ?? null,
        input.requestId ? sanitizeLogString(input.requestId).slice(0, 120) : null,
        input.level,
        input.module.slice(0, 80),
        input.action.slice(0, 120),
        input.errorCode ? input.errorCode.slice(0, 80) : null,
        durationMs,
        sanitizedMessage,
        JSON.stringify(sanitizedMetadata),
      ]
    );

    // Escalate fatal errors or repeated errors (>= 3 in last 10 minutes) to admin_notifications
    if (input.level === 'fatal' || input.level === 'error') {
      let shouldEscalate = input.level === 'fatal';
      if (!shouldEscalate) {
        const countRes = await pool.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt
           FROM public.system_logs
           WHERE level IN ('error', 'fatal')
             AND module = $1
             AND action = $2
             AND created_at >= now() - interval '10 minutes'`,
          [input.module.slice(0, 80), input.action.slice(0, 120)]
        );
        shouldEscalate = (countRes.rows[0]?.cnt ?? 0) === 3;
      }

      if (shouldEscalate) {
        const adminRes = await pool.query<{ id: string }>(
          `SELECT id FROM public.users WHERE is_platform_admin = true AND is_active = true LIMIT 5`
        );
        for (const admin of adminRes.rows) {
          await pool.query(
            `INSERT INTO public.admin_notifications (
               lab_id, recipient_user_id, notification_type, title, message, entity_type, entity_id
             ) VALUES ($1, $2, 'system_alert', $3, $4, 'system_log', NULL)`,
            [
              input.labId ?? null,
              admin.id,
              `Sistem Hatası (${input.module}.${input.action})`,
              sanitizedMessage.slice(0, 400),
            ]
          );
        }
      }
    }
  } catch {
    // Operational logging must never crash request handling
  }
}

export async function listAuthorizedSystemLogs(
  client: import('pg').PoolClient,
  params: { labId: string | null; isPlatformAdmin: boolean; level?: SystemLogLevel; module?: string; limit?: number }
): Promise<SystemLogItem[]> {
  const limit = Math.min(200, Math.max(1, params.limit ?? 50));
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (!params.isPlatformAdmin && params.labId) {
    values.push(params.labId);
    conditions.push(`sl.lab_id = $${values.length}`);
  } else if (params.isPlatformAdmin && params.labId) {
    values.push(params.labId);
    conditions.push(`sl.lab_id = $${values.length}`);
  }
  if (params.level) {
    values.push(params.level);
    conditions.push(`sl.level = $${values.length}`);
  }
  if (params.module) {
    values.push(params.module);
    conditions.push(`sl.module = $${values.length}`);
  }

  values.push(limit);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await client.query<SystemLogItem>(
    `SELECT sl.id, sl.lab_id AS "labId", sl.user_id AS "userId", sl.request_id AS "requestId",
            sl.level, sl.module, sl.action, sl.error_code AS "errorCode", sl.duration_ms AS "durationMs",
            sl.message, sl.metadata, sl.created_at::text AS "createdAt"
     FROM public.system_logs sl
     ${whereClause}
     ORDER BY sl.created_at DESC
     LIMIT $${values.length}`,
    values
  );
  return res.rows;
}

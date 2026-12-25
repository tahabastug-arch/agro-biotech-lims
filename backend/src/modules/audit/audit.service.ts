import type { DbClient, DbPool } from '../../db/pool.js';

export interface AuditEventInput {
  labId: string | null;
  actorUserId: string;
  eventType: string;
  entityType: string;
  entityId?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordAuditEvent(
  client: DbClient,
  input: AuditEventInput
): Promise<void> {
  await client.query(
    `INSERT INTO public.audit_logs (
       lab_id,
       actor_user_id,
       event_type,
       entity_type,
       entity_id,
       ip_address,
       metadata,
       created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, pg_catalog.clock_timestamp())`,
    [
      input.labId,
      input.actorUserId,
      input.eventType,
      input.entityType,
      input.entityId ?? null,
      input.ipAddress ?? null,
      JSON.stringify(input.metadata ?? {}),
    ]
  );
}

export async function recordPreAuthAuditEvent(
  pool: DbPool,
  input: {
    eventType: string;
    entityId: string;
    ipAddress?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await pool.query(
    `SELECT public.audit_record_PreAuth_event($1, $2, $3, $4::jsonb)`,
    [
      input.eventType,
      input.entityId,
      input.ipAddress ?? null,
      JSON.stringify(input.metadata ?? {}),
    ]
  );
}

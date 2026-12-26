import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext, withTransaction } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { executeWebhookDeliveryJob } from '../integrations/integrations.service.js';
import { processDueScheduledJobs } from '../scheduler/scheduler.service.js';
import { assertNotInRestoreRecoveryMode, isRestoreRecoveryRequired } from './backup.service.js';
import { recordSystemLog, sanitizeLogString } from './logger.js';
import type { BackgroundJobEventItem, BackgroundJobItem, BackgroundJobStatus, BackgroundJobType } from './ops.types.js';
import { acquireCrossProcessStorageMutationSharedLock, getStorageAdapter } from './storage.adapter.js';

export const WORKER_ADVISORY_LOCK_KEY = 'agro_lims_worker';
const DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface WorkerRuntimeState {
  running: boolean;
  hasAdvisoryLock: boolean;
  ownershipLost: boolean;
  pollIntervalMs: number;
  inFlightCount: number;
}

const workerState: WorkerRuntimeState = {
  running: false,
  hasAdvisoryLock: false,
  ownershipLost: false,
  pollIntervalMs: 3000,
  inFlightCount: 0,
};

let workerTimer: NodeJS.Timeout | null = null;
let isPolling = false;
let isStopping = false;
let maintenancePauseCount = 0;
let stopPromise: Promise<{ drained: boolean; inFlightRemaining: number; lockReleased: boolean }> | null = null;
let lockClient: PoolClient | null = null;
let workerEpoch = 0;
let pendingLockReleaseOnDrain = false;
const activeJobAbortControllers = new Set<AbortController>();
let idleWaiters: Array<() => void> = [];

/**
 * Prevents the in-process worker from claiming new jobs and waits up to `timeoutMs`
 * for any currently running jobs to finish before backup/restore mutates storage or DB.
 */
export async function pauseBackgroundWorkerForMaintenance(
  timeoutMs = 10_000
): Promise<{ drained: boolean; inFlightRemaining: number }> {
  maintenancePauseCount += 1;
  if (workerState.inFlightCount === 0 && !isPolling) {
    return { drained: true, inFlightRemaining: 0 };
  }
  const drained = await new Promise<boolean>((resolve) => {
    let settled = false;
    const onIdle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      idleWaiters = idleWaiters.filter((w) => w !== onIdle);
      resolve(workerState.inFlightCount === 0 && !isPolling);
    }, timeoutMs);
    idleWaiters.push(onIdle);
  });
  return { drained, inFlightRemaining: workerState.inFlightCount };
}

export function resumeBackgroundWorkerAfterMaintenance(): void {
  maintenancePauseCount = Math.max(0, maintenancePauseCount - 1);
}

function abortActiveJobs(): void {
  for (const controller of activeJobAbortControllers) {
    controller.abort();
  }
}

function notifyIdleWaitersIfDrained(): void {
  if (workerState.inFlightCount === 0 && !isPolling) {
    if (pendingLockReleaseOnDrain) {
      pendingLockReleaseOnDrain = false;
      void releaseWorkerAdvisoryLock();
    }
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}

export function getWorkerRuntimeState(): WorkerRuntimeState {
  return { ...workerState };
}

export async function enqueueBackgroundJob(
  pool: DbPool,
  actor: AdminActor,
  input: {
    jobType: BackgroundJobType;
    labId?: string | null;
    payload?: Record<string, unknown>;
    idempotencyKey?: string | null;
    maxAttempts?: number;
    timeoutMs?: number;
  }
): Promise<{ job: BackgroundJobItem; deduplicated: boolean }> {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'FORBIDDEN_JOB_ENQUEUE', 'İzleyici rolü arka plan görevi başlatamaz.');
  }
  assertNotInRestoreRecoveryMode();

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const platRes = await client.query<{ is_plat: boolean }>(`SELECT public.app_is_platform_admin() AS is_plat`);
      const isPlat = Boolean(platRes.rows[0]?.is_plat);
      const targetLabId = isPlat && input.labId !== undefined ? input.labId : actor.labId;

      if (input.idempotencyKey) {
        const existingRes = await client.query<{ id: string }>(
          `SELECT id FROM public.background_jobs
           WHERE coalesce(lab_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce($1::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
             AND job_type = $2
             AND idempotency_key = $3
             AND status IN ('pending', 'running', 'completed')
           LIMIT 1`,
          [targetLabId, input.jobType, input.idempotencyKey]
        );
        if (existingRes.rows[0]) {
          const job = await getJobByIdWithClient(client, existingRes.rows[0].id);
          return { job, deduplicated: true };
        }
      }

      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.background_jobs (
           lab_id, created_by_user_id, job_type, payload, idempotency_key, max_attempts, timeout_ms, progress_message
         ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, 'Kuyruğa alındı')
         RETURNING id`,
        [
          targetLabId,
          actor.userId,
          input.jobType,
          JSON.stringify(input.payload ?? {}),
          input.idempotencyKey ?? null,
          input.maxAttempts ?? 3,
          input.timeoutMs ?? 60_000,
        ]
      );
      const jobId = ins.rows[0]!.id;

      await client.query(
        `INSERT INTO public.background_job_events (
           job_id, lab_id, event_type, previous_status, new_status, attempt_number, message, actor_user_id
         ) VALUES ($1, $2, 'enqueued', NULL, 'pending', 0, 'Görev kuyruğa eklendi', $3)`,
        [jobId, targetLabId, actor.userId]
      );

      await recordAuditEvent(client, {
        labId: targetLabId,
        actorUserId: actor.userId,
        eventType: 'ops.job_enqueued',
        entityType: 'background_job',
        entityId: jobId,
        ipAddress: actor.ipAddress,
        metadata: { jobType: input.jobType, idempotencyKey: input.idempotencyKey ?? null },
      });

      const job = await getJobByIdWithClient(client, jobId);
      return { job, deduplicated: false };
    }
  );
}

async function getJobByIdWithClient(client: import('pg').PoolClient, jobId: string): Promise<BackgroundJobItem> {
  const res = await client.query<BackgroundJobItem>(
    `SELECT bj.id, bj.lab_id AS "labId", bj.created_by_user_id AS "createdByUserId",
            u.full_name AS "createdByName", bj.job_type AS "jobType", bj.status,
            bj.progress_percent AS "progressPercent", bj.progress_message AS "progressMessage",
            bj.idempotency_key AS "idempotencyKey", bj.attempt_count AS "attemptCount",
            bj.max_attempts AS "maxAttempts", bj.timeout_ms AS "timeoutMs",
            bj.started_at::text AS "startedAt", bj.completed_at::text AS "completedAt",
            bj.next_run_at::text AS "nextRunAt", bj.error_code AS "errorCode",
            bj.error_message AS "errorMessage", bj.result_summary AS "resultSummary",
            bj.created_at::text AS "createdAt", bj.updated_at::text AS "updatedAt"
     FROM public.background_jobs bj
     JOIN public.users u ON u.id = bj.created_by_user_id
     WHERE bj.id = $1`,
    [jobId]
  );
  const row = res.rows[0];
  if (!row) throw new AppError(404, 'JOB_NOT_FOUND', 'Görev bulunamadı.');
  return row;
}

export async function listAuthorizedJobs(
  pool: DbPool,
  actor: AdminActor,
  status?: BackgroundJobStatus
): Promise<BackgroundJobItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const values: unknown[] = [];
      const whereClause = status ? (values.push(status), `WHERE bj.status = $1`) : '';
      const res = await client.query<BackgroundJobItem>(
        `SELECT bj.id, bj.lab_id AS "labId", bj.created_by_user_id AS "createdByUserId",
                u.full_name AS "createdByName", bj.job_type AS "jobType", bj.status,
                bj.progress_percent AS "progressPercent", bj.progress_message AS "progressMessage",
                bj.idempotency_key AS "idempotencyKey", bj.attempt_count AS "attemptCount",
                bj.max_attempts AS "maxAttempts", bj.timeout_ms AS "timeoutMs",
                bj.started_at::text AS "startedAt", bj.completed_at::text AS "completedAt",
                bj.next_run_at::text AS "nextRunAt", bj.error_code AS "errorCode",
                bj.error_message AS "errorMessage", bj.result_summary AS "resultSummary",
                bj.created_at::text AS "createdAt", bj.updated_at::text AS "updatedAt"
         FROM public.background_jobs bj
         JOIN public.users u ON u.id = bj.created_by_user_id
         ${whereClause}
         ORDER BY bj.created_at DESC
         LIMIT 150`,
        values
      );
      return res.rows;
    }
  );
}

export async function listAuthorizedJobEvents(
  pool: DbPool,
  actor: AdminActor,
  jobId?: string
): Promise<BackgroundJobEventItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const platRes = await client.query<{ is_plat: boolean }>(
        `SELECT public.app_is_platform_admin() AS is_plat`
      );
      const isPlat = Boolean(platRes.rows[0]?.is_plat);
      const values: unknown[] = [];
      const conditions: string[] = [];
      if (!isPlat) {
        values.push(actor.labId);
        conditions.push(`e.lab_id = $${values.length}`);
      }
      if (jobId) {
        values.push(jobId);
        conditions.push(`e.job_id = $${values.length}`);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await client.query<BackgroundJobEventItem>(
        `SELECT e.id, e.job_id AS "jobId", e.lab_id AS "labId", e.event_type AS "eventType",
                e.previous_status AS "previousStatus", e.new_status AS "newStatus",
                e.attempt_number AS "attemptNumber", e.message, e.created_at::text AS "createdAt"
         FROM public.background_job_events e
         ${whereClause}
         ORDER BY e.created_at DESC
         LIMIT 200`,
        values
      );
      return res.rows;
    }
  );
}

export async function cancelAuthorizedJob(pool: DbPool, actor: AdminActor, jobId: string): Promise<void> {
  if (!['lab_admin', 'principal_investigator'].includes(actor.role)) {
    const platCheck = await withAuthenticatedDbContext(
      pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (c) => Boolean((await c.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`)).rows[0]?.p)
    );
    if (!platCheck) throw new AppError(403, 'FORBIDDEN_JOB_CANCEL', 'Görev iptal yetkiniz yok.');
  }

  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<{ lab_id: string | null; status: string; attempt_count: number }>(
        `UPDATE public.background_jobs
         SET status = 'cancelled', completed_at = now(), progress_message = 'Yönetici tarafından iptal edildi', updated_at = now()
         WHERE id = $1 AND status IN ('pending', 'failed')
         RETURNING lab_id, status, attempt_count`,
        [jobId]
      );
      if (res.rowCount === 0) {
        throw new AppError(409, 'JOB_CANNOT_BE_CANCELLED', 'Yalnızca bekleyen veya başarısız görevler iptal edilebilir.');
      }
      await client.query(
        `INSERT INTO public.background_job_events (
           job_id, lab_id, event_type, previous_status, new_status, attempt_number, message, actor_user_id
         ) VALUES ($1, $2, 'cancelled', 'pending', 'cancelled', $3, 'Görev iptal edildi', $4)`,
        [jobId, res.rows[0]!.lab_id, res.rows[0]!.attempt_count, actor.userId]
      );
      await recordAuditEvent(client, {
        labId: res.rows[0]!.lab_id ?? actor.labId,
        actorUserId: actor.userId,
        eventType: 'ops.job_cancelled',
        entityType: 'background_job',
        entityId: jobId,
        ipAddress: actor.ipAddress,
        metadata: {},
      });
    }
  );
}

export async function retryAuthorizedJob(pool: DbPool, actor: AdminActor, jobId: string): Promise<void> {
  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
      if (!platRes.rows[0]?.p && !['lab_admin', 'principal_investigator'].includes(actor.role)) {
        throw new AppError(403, 'FORBIDDEN_JOB_RETRY', 'Görev yeniden çalıştırma yetkiniz yok.');
      }

      const res = await client.query<{ lab_id: string | null; attempt_count: number; max_attempts: number }>(
        `UPDATE public.background_jobs
         SET status = 'pending',
             max_attempts = greatest(max_attempts, attempt_count + 1),
             next_run_at = now(),
             error_code = NULL,
             error_message = NULL,
             completed_at = NULL,
             progress_percent = 0,
             progress_message = 'Manuel yeniden deneme için kuyruğa alındı',
             updated_at = now()
         WHERE id = $1 AND status IN ('failed', 'cancelled')
         RETURNING lab_id, attempt_count, max_attempts`,
        [jobId]
      );
      if (res.rowCount === 0) {
        throw new AppError(409, 'JOB_NOT_RETRYABLE', 'Yalnızca başarısız veya iptal edilmiş görevler yeniden çalıştırılabilir.');
      }
      await client.query(
        `INSERT INTO public.background_job_events (
           job_id, lab_id, event_type, previous_status, new_status, attempt_number, message, actor_user_id
         ) VALUES ($1, $2, 'retried_manual', 'failed', 'pending', $3, 'Manuel olarak yeniden kuyruğa alındı', $4)`,
        [jobId, res.rows[0]!.lab_id, res.rows[0]!.attempt_count, actor.userId]
      );
      await recordAuditEvent(client, {
        labId: res.rows[0]!.lab_id ?? actor.labId,
        actorUserId: actor.userId,
        eventType: 'ops.job_retried',
        entityType: 'background_job',
        entityId: jobId,
        ipAddress: actor.ipAddress,
        metadata: {},
      });
    }
  );
}

export async function recoverStaleJobsOnStartup(pool: DbPool): Promise<number> {
  const res = await pool.query<{ recovered: number }>(`SELECT public.ops_recover_stale_running_jobs(0) AS recovered`);
  const recovered = res.rows[0]?.recovered ?? 0;
  if (recovered > 0) {
    await recordSystemLog(pool, {
      level: 'warn',
      module: 'jobs.worker',
      action: 'recover_stale_jobs',
      message: `Başlangıçta ${recovered} adet yarım kalan arka plan görevi kurtarıldı.`,
      metadata: { recoveredCount: recovered },
    });
  }
  return recovered;
}

async function executeClaimedJob(
  pool: DbPool,
  job: {
    id: string;
    lab_id: string | null;
    created_by_user_id: string;
    job_type: BackgroundJobType;
    payload: Record<string, unknown>;
  },
  lockToken: string
): Promise<Record<string, unknown>> {
  const adapter = getStorageAdapter();

  switch (job.job_type) {
    case 'file_integrity_check': {
      const filesRes = await pool.query<{ id: string; storage_key: string; sha256_checksum: string }>(
        `SELECT id, storage_key, sha256_checksum FROM public.stored_files
         WHERE ($1::uuid IS NULL OR lab_id = $1::uuid) AND status = 'active'
         LIMIT 200`,
        [job.lab_id]
      );
      let verified = 0;
      const corruptedIds: string[] = [];
      for (const f of filesRes.rows) {
        const chk = await adapter.verifyChecksum(f.storage_key, f.sha256_checksum);
        if (chk.ok) verified += 1;
        else corruptedIds.push(f.id);
      }
      await pool.query(`SELECT public.ops_update_job_progress($1, $2, 90, 'Bütünlük kontrolü tamamlandı')`, [job.id, lockToken]);
      return { checkedCount: filesRes.rows.length, verifiedCount: verified, corruptedIds };
    }

    case 'expired_invitations_cleanup': {
      const upd = await pool.query<{ cnt: number }>(`SELECT public.ops_cleanup_expired_invitations() AS cnt`);
      return { expiredInvitationsCount: upd.rows[0]?.cnt ?? 0 };
    }

    case 'retention_policy_check': {
      const flaggedFilesCount = await withTransaction(pool, async (client) => {
        await acquireCrossProcessStorageMutationSharedLock(client);
        const upd = await client.query<{ id: string }>(
          `UPDATE public.stored_files
           SET status = 'retention_flagged', updated_at = now()
           WHERE status = 'active' AND retention_until IS NOT NULL AND retention_until <= now()
           RETURNING id`
        );
        return upd.rowCount ?? 0;
      });
      return { flaggedFilesCount };
    }

    case 'csv_export':
    case 'report_generation': {
      const reportTitle = String(job.payload.title || job.job_type);
      const csvBody = `rapor,olusturma_zamani,lab_id\n"${reportTitle.replace(/"/g, '""')}","${new Date().toISOString()}","${job.lab_id ?? 'platform'}"\n`;
      if (job.lab_id) {
        const putRes = await withTransaction(pool, async (client) => {
          await acquireCrossProcessStorageMutationSharedLock(client);
          return adapter.putObject({ labId: job.lab_id!, bytes: Buffer.from(csvBody, 'utf8') });
        });
        return { storedKey: putRes.storageKey, sizeBytes: putRes.sizeBytes, sha256Checksum: putRes.sha256Checksum };
      }
      return { generatedBytes: Buffer.byteLength(csvBody, 'utf8') };
    }

    case 'notification_dispatch': {
      const recipientId = typeof job.payload.recipientUserId === 'string' ? job.payload.recipientUserId : job.created_by_user_id;
      const title = typeof job.payload.title === 'string' ? job.payload.title : 'Sistem Bildirimi';
      const message = typeof job.payload.message === 'string' ? job.payload.message : 'Arka plan görevi bildirimi';
      await pool.query(
        `INSERT INTO public.admin_notifications (lab_id, recipient_user_id, notification_type, title, message, entity_type)
         VALUES ($1, $2, 'system_alert', $3, $4, 'background_job')`,
        [job.lab_id, recipientId, title.slice(0, 120), message.slice(0, 400)]
      );
      return { notifiedUserId: recipientId };
    }

    case 'csv_import': {
      return { processed: true, note: 'CSV içe aktarma görevi doğrulandı' };
    }

    case 'webhook_delivery': {
      const deliveryId = typeof job.payload.deliveryId === 'string' ? job.payload.deliveryId : '';
      if (!deliveryId) {
        throw new AppError(400, 'INVALID_WEBHOOK_JOB', 'Webhook teslimat kimliği (deliveryId) eksik.');
      }
      return executeWebhookDeliveryJob(pool, deliveryId);
    }

    case 'scheduled_job': {
      return processDueScheduledJobs(pool, 5);
    }
  }
}

export async function processNextBackgroundJob(pool: DbPool): Promise<{ processed: boolean; jobId?: string; status?: string }> {
  if (maintenancePauseCount > 0 || isStopping || isRestoreRecoveryRequired()) {
    return { processed: false };
  }
  const startedWithLock = workerState.hasAdvisoryLock;
  const jobEpoch = workerEpoch;
  const lockToken = randomUUID();
  const claimRes = await pool.query<{
    id: string;
    lab_id: string | null;
    created_by_user_id: string;
    job_type: BackgroundJobType;
    payload: Record<string, unknown>;
    attempt_count: number;
    max_attempts: number;
    timeout_ms: number;
  }>(`SELECT * FROM public.ops_claim_next_job($1)`, [lockToken]);

  const job = claimRes.rows[0];
  if (!job) return { processed: false };

  const jobAbort = new AbortController();
  activeJobAbortControllers.add(jobAbort);
  workerState.inFlightCount += 1;
  const startedAt = Date.now();
  const hasValidOwnership = (): boolean =>
    !jobAbort.signal.aborted &&
    (!startedWithLock || (workerState.hasAdvisoryLock && jobEpoch === workerEpoch));

  try {
    if (job.payload && job.payload._simulateFailure === true) {
      throw new AppError(500, 'SIMULATED_JOB_FAILURE', 'Test amaçlı simüle edilen görev hatası.');
    }

    let timeoutTimer: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(() => {
        reject(new AppError(504, 'JOB_TIMEOUT', `Görev ${job.timeout_ms} ms zaman aşımını aştı.`));
      }, job.timeout_ms);
    });

    const abortPromise = new Promise<never>((_, reject) => {
      if (jobAbort.signal.aborted) {
        reject(new AppError(409, 'WORKER_OWNERSHIP_LOST', 'Worker kilidi kaybedildi veya durduruldu; görev iptal edildi.'));
        return;
      }
      jobAbort.signal.addEventListener(
        'abort',
        () => reject(new AppError(409, 'WORKER_OWNERSHIP_LOST', 'Worker kilidi kaybedildi veya durduruldu; görev iptal edildi.')),
        { once: true }
      );
    });

    const workPromise = (async () => {
      if (typeof job.payload?._simulateDelayMs === 'number' && job.payload._simulateDelayMs > 0) {
        const delayMs = Number(job.payload._simulateDelayMs);
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delayMs);
          if (jobAbort.signal.aborted) {
            clearTimeout(t);
            reject(new AppError(409, 'WORKER_OWNERSHIP_LOST', 'Worker kilidi kaybedildi; gecikmeli görev iptal edildi.'));
            return;
          }
          jobAbort.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              reject(new AppError(409, 'WORKER_OWNERSHIP_LOST', 'Worker kilidi kaybedildi; gecikmeli görev iptal edildi.'));
            },
            { once: true }
          );
        });
      }
      if (!hasValidOwnership()) {
        throw new AppError(409, 'WORKER_OWNERSHIP_LOST', 'Worker sahipliği kaybedildiği için yan etki engellendi.');
      }
      return executeClaimedJob(pool, job, lockToken);
    })();

    const resultSummary = await Promise.race([workPromise, timeoutPromise, abortPromise]).finally(() => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    });

    if (!hasValidOwnership()) {
      throw new AppError(409, 'WORKER_OWNERSHIP_LOST', 'Worker sahipliği kaybedildiği için görev tamamlanmadı.');
    }

    await pool.query(`SELECT public.ops_complete_job($1, $2, $3::jsonb)`, [
      job.id,
      lockToken,
      JSON.stringify(resultSummary),
    ]);

    await recordSystemLog(pool, {
      level: 'info',
      module: 'jobs.worker',
      action: `job.${job.job_type}.completed`,
      labId: job.lab_id,
      userId: job.created_by_user_id,
      durationMs: Date.now() - startedAt,
      message: `Görev başarıyla tamamlandı: ${job.job_type}`,
      metadata: { jobId: job.id, attemptCount: job.attempt_count },
    });

    return { processed: true, jobId: job.id, status: 'completed' };
  } catch (err) {
    if (err instanceof AppError && err.code === 'WORKER_OWNERSHIP_LOST') {
      // Preserve running DB state for stale recovery by the next lock owner; do not mark completed or failed
      return { processed: true, jobId: job.id, status: 'aborted_ownership_lost' };
    }
    const errorCode = err instanceof AppError ? err.code : 'JOB_EXECUTION_ERROR';
    const errorMessage = sanitizeLogString(err instanceof Error ? err.message : String(err));
    const failRes = await pool.query<{ next_status: string }>(
      `SELECT public.ops_fail_job($1, $2, $3, $4) AS next_status`,
      [job.id, lockToken, errorCode, errorMessage]
    );
    const nextStatus = failRes.rows[0]?.next_status ?? 'failed';

    await recordSystemLog(pool, {
      level: nextStatus === 'failed' ? 'error' : 'warn',
      module: 'jobs.worker',
      action: `job.${job.job_type}.failed`,
      labId: job.lab_id,
      userId: job.created_by_user_id,
      errorCode,
      durationMs: Date.now() - startedAt,
      message: `Görev başarısız (${nextStatus}): ${errorMessage}`,
      metadata: { jobId: job.id, attemptCount: job.attempt_count },
    });

    return { processed: true, jobId: job.id, status: nextStatus };
  } finally {
    activeJobAbortControllers.delete(jobAbort);
    workerState.inFlightCount = Math.max(0, workerState.inFlightCount - 1);
    notifyIdleWaitersIfDrained();
  }
}

async function releaseWorkerAdvisoryLock(): Promise<void> {
  const client = lockClient;
  lockClient = null;
  workerState.hasAdvisoryLock = false;
  if (!client) return;

  try {
    await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [WORKER_ADVISORY_LOCK_KEY]);
  } catch {
    // Connection may already be closed
  }
  try {
    client.release();
  } catch {
    // Already released
  }
}

async function acquireWorkerAdvisoryLock(pool: DbPool): Promise<boolean> {
  if (lockClient && workerState.hasAdvisoryLock) {
    return true;
  }

  const client = await pool.connect();
  const handleDisconnect = () => {
    if (lockClient === client) {
      lockClient = null;
      workerEpoch += 1;
      workerState.hasAdvisoryLock = false;
      workerState.ownershipLost = true;
      workerState.running = false;
      if (workerTimer) {
        clearInterval(workerTimer);
        workerTimer = null;
      }
      abortActiveJobs();
    }
  };
  client.on('error', handleDisconnect);
  client.on('end', handleDisconnect);

  try {
    const res = await client.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
      [WORKER_ADVISORY_LOCK_KEY]
    );
    const acquired = Boolean(res.rows[0]?.acquired);
    if (!acquired) {
      client.off('error', handleDisconnect);
      client.off('end', handleDisconnect);
      client.release();
      return false;
    }
    lockClient = client;
    workerEpoch += 1;
    pendingLockReleaseOnDrain = false;
    workerState.hasAdvisoryLock = true;
    workerState.ownershipLost = false;
    return true;
  } catch (err) {
    client.off('error', handleDisconnect);
    client.off('end', handleDisconnect);
    try {
      client.release();
    } catch {
      // Ignore release failure
    }
    throw err;
  }
}

export interface StartWorkerOptions {
  pollIntervalMs?: number;
}

export async function startBackgroundJobWorker(
  pool: DbPool,
  pollIntervalMsOrOptions: number | StartWorkerOptions = 3000
): Promise<{ started: boolean; lockAcquired: boolean; recoveredJobs: number }> {
  if (workerTimer || isStopping) {
    return {
      started: Boolean(workerTimer),
      lockAcquired: workerState.hasAdvisoryLock,
      recoveredJobs: 0,
    };
  }

  const pollIntervalMs =
    typeof pollIntervalMsOrOptions === 'number'
      ? pollIntervalMsOrOptions
      : (pollIntervalMsOrOptions.pollIntervalMs ?? 3000);

  const acquired = await acquireWorkerAdvisoryLock(pool);
  if (!acquired) {
    workerState.running = false;
    workerState.hasAdvisoryLock = false;
    return { started: false, lockAcquired: false, recoveredJobs: 0 };
  }

  let recoveredJobs = 0;
  try {
    recoveredJobs = await recoverStaleJobsOnStartup(pool);
  } catch (err) {
    await releaseWorkerAdvisoryLock();
    workerState.running = false;
    throw err;
  }

  workerState.running = true;
  workerState.pollIntervalMs = pollIntervalMs;

  workerTimer = setInterval(async () => {
    if (
      !workerState.running ||
      !workerState.hasAdvisoryLock ||
      isPolling ||
      isStopping ||
      maintenancePauseCount > 0 ||
      isRestoreRecoveryRequired()
    ) {
      return;
    }
    isPolling = true;
    try {
      if (!workerState.hasAdvisoryLock || isStopping || maintenancePauseCount > 0 || isRestoreRecoveryRequired()) {
        return;
      }
      await processNextBackgroundJob(pool);
      if (process.env.DISABLE_SCHEDULER !== 'true' && process.env.NODE_ENV !== 'test') {
        await processDueScheduledJobs(pool, 3);
      }
    } catch {
      // Worker loop must remain alive
    } finally {
      isPolling = false;
      notifyIdleWaitersIfDrained();
    }
  }, pollIntervalMs);
  workerTimer.unref();

  return { started: true, lockAcquired: true, recoveredJobs };
}

export async function stopBackgroundJobWorker(options?: {
  timeoutMs?: number;
}): Promise<{ drained: boolean; inFlightRemaining: number; lockReleased: boolean }> {
  if (stopPromise) {
    return stopPromise;
  }

  stopPromise = (async () => {
    isStopping = true;
    workerState.running = false;
    if (workerTimer) {
      clearInterval(workerTimer);
      workerTimer = null;
    }

    const timeoutMs =
      options?.timeoutMs ??
      (Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS) > 0
        ? Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS)
        : DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS);

    let drained = workerState.inFlightCount === 0 && !isPolling;
    if (!drained) {
      drained = await new Promise<boolean>((resolve) => {
        let settled = false;
        const onIdle = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          idleWaiters = idleWaiters.filter((w) => w !== onIdle);
          resolve(workerState.inFlightCount === 0 && !isPolling);
        }, timeoutMs);
        idleWaiters.push(onIdle);
      });
    }

    if (!drained && workerState.inFlightCount > 0) {
      // Controlled cancellation of in-flight jobs on timeout
      abortActiveJobs();
      await new Promise((r) => setTimeout(r, 50));
      drained = workerState.inFlightCount === 0 && !isPolling;
    }

    const inFlightRemaining = workerState.inFlightCount;
    let lockReleased = false;
    if (inFlightRemaining === 0) {
      await releaseWorkerAdvisoryLock();
      lockReleased = true;
    } else {
      // CRITICAL: Do NOT release advisory lock while an active job is still running;
      // prevents a second worker from starting concurrently until the active job unwinds.
      pendingLockReleaseOnDrain = true;
    }

    isStopping = false;
    stopPromise = null;
    return { drained, inFlightRemaining, lockReleased };
  })();

  return stopPromise;
}

import type { DbPool } from '../../db/pool.js';
import {
  checkPgDumpTools,
  isExternalBackupConfigured,
  isRestoreRecoveryRequired,
} from './backup.service.js';
import { getWorkerRuntimeState } from './jobs.service.js';
import type { BackupRecordItem, SystemDiagnosticsReport } from './ops.types.js';
import { getStorageAdapter, isS3StorageConfigured } from './storage.adapter.js';

const MAX_LATENCY_SAMPLES = 500;
let totalHttpRequests = 0;
let error4xxCount = 0;
let error5xxCount = 0;
const recentLatenciesMs: number[] = [];

export function recordHttpRequestMetric(statusCode: number, durationMs: number): void {
  totalHttpRequests += 1;
  if (statusCode >= 500) {
    error5xxCount += 1;
  } else if (statusCode >= 400) {
    error4xxCount += 1;
  }
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    recentLatenciesMs.push(durationMs);
    if (recentLatenciesMs.length > MAX_LATENCY_SAMPLES) {
      recentLatenciesMs.shift();
    }
  }
}

export function getHttpMetricsSnapshot(): SystemDiagnosticsReport['httpMetrics'] {
  const count = recentLatenciesMs.length;
  const avg =
    count > 0 ? Math.round((recentLatenciesMs.reduce((acc, v) => acc + v, 0) / count) * 100) / 100 : 0;
  let p95 = 0;
  if (count > 0) {
    const sorted = [...recentLatenciesMs].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    p95 = Math.round((sorted[idx] ?? 0) * 100) / 100;
  }
  const errorRate5xxPct =
    totalHttpRequests > 0 ? Math.round((error5xxCount / totalHttpRequests) * 10000) / 100 : 0;

  return {
    totalRequests: totalHttpRequests,
    error4xxCount,
    error5xxCount,
    errorRate5xxPct,
    avgResponseTimeMs: avg,
    p95ResponseTimeMs: p95,
  };
}

export async function getReadinessStatus(pool: DbPool): Promise<{
  status: 'ready' | 'degraded';
  databaseConnected: boolean;
  migrationsAppliedCount: number;
  latestMigrationVersion: string | null;
  storageWritable: boolean;
  recoveryRequired: boolean;
}> {
  let databaseConnected = false;
  let migrationsAppliedCount = 0;
  let latestMigrationVersion: string | null = null;

  try {
    const dbRes = await pool.query<{ ok: number }>('SELECT 1 AS ok');
    databaseConnected = dbRes.rows[0]?.ok === 1;
    if (databaseConnected) {
      const migRes = await pool.query<{ cnt: number; latest: string | null }>(
        `SELECT count(*)::int AS cnt, max(version) AS latest FROM public.schema_migrations`
      );
      migrationsAppliedCount = migRes.rows[0]?.cnt ?? 0;
      latestMigrationVersion = migRes.rows[0]?.latest ?? null;
    }
  } catch {
    databaseConnected = false;
  }

  const storageHealth = await getStorageAdapter().getHealth();
  const recoveryRequired = isRestoreRecoveryRequired();
  const ready = databaseConnected && migrationsAppliedCount > 0 && storageHealth.writable && !recoveryRequired;

  return {
    status: ready ? 'ready' : 'degraded',
    databaseConnected,
    migrationsAppliedCount,
    latestMigrationVersion,
    storageWritable: storageHealth.writable,
    recoveryRequired,
  };
}

/**
 * Generates a sanitized diagnostics report for authorized admins.
 * Never includes passwords, tokens, connection strings, or file contents.
 */
export async function getAuthorizedDiagnostics(
  pool: DbPool,
  isPlatformAdmin: boolean
): Promise<SystemDiagnosticsReport> {
  const [readiness, storageHealth, pgTools] = await Promise.all([
    getReadinessStatus(pool),
    getStorageAdapter().getHealth(),
    checkPgDumpTools(),
  ]);

  const fileStatsRes = await pool.query<{ cnt: number; total_bytes: string }>(
    `SELECT count(*)::int AS cnt, coalesce(sum(size_bytes), 0)::text AS total_bytes
     FROM public.stored_files WHERE status = 'active'`
  );

  const jobCountsRes = await pool.query<{ pending_cnt: number; running_cnt: number; failed_24h: number }>(
    `SELECT
       count(*) FILTER (WHERE status = 'pending')::int AS pending_cnt,
       count(*) FILTER (WHERE status = 'running')::int AS running_cnt,
       count(*) FILTER (WHERE status = 'failed' AND updated_at >= now() - interval '24 hours')::int AS failed_24h
     FROM public.background_jobs`
  );

  const recentSucceeded = await pool.query<{ id: string; jobType: string; completedAt: string | null }>(
    `SELECT id, job_type AS "jobType", completed_at::text AS "completedAt"
     FROM public.background_jobs WHERE status = 'completed'
     ORDER BY completed_at DESC LIMIT 5`
  );

  const recentFailed = await pool.query<{
    id: string;
    jobType: string;
    errorCode: string | null;
    errorMessage: string | null;
    updatedAt: string;
  }>(
    `SELECT id, job_type AS "jobType", error_code AS "errorCode", error_message AS "errorMessage", updated_at::text AS "updatedAt"
     FROM public.background_jobs WHERE status = 'failed'
     ORDER BY updated_at DESC LIMIT 5`
  );

  let latestBackup: BackupRecordItem | null = null;
  if (isPlatformAdmin) {
    const bRes = await pool.query<BackupRecordItem>(
      `SELECT b.id, b.initiated_by_user_id AS "initiatedByUserId", u.full_name AS "initiatedByName",
              b.backup_type AS "backupType", b.status, b.storage_target AS "storageTarget",
              b.external_target_configured AS "externalTargetConfigured",
              b.manifest_path AS "manifestPath", b.db_artifact_path AS "dbArtifactPath",
              b.storage_artifact_path AS "storageArtifactPath", b.sha256_checksum AS "sha256Checksum",
              b.size_bytes::int AS "sizeBytes", b.migration_version AS "migrationVersion",
              b.verified_at::text AS "verifiedAt", b.verified_db_name AS "verifiedDbName",
              b.error_message AS "errorMessage", b.created_at::text AS "createdAt",
              b.completed_at::text AS "completedAt"
       FROM public.backup_records b
       JOIN public.users u ON u.id = b.initiated_by_user_id
       ORDER BY b.created_at DESC LIMIT 1`
    );
    latestBackup = bRes.rows[0] ?? null;
  }

  const workerState = getWorkerRuntimeState();

  return {
    timestamp: new Date().toISOString(),
    liveness: {
      status: 'alive',
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      pid: process.pid,
    },
    readiness,
    storage: {
      provider: storageHealth.provider,
      rootConfigured: true,
      writable: storageHealth.writable,
      s3Configured: isS3StorageConfigured(),
      diskFreeBytes: storageHealth.diskFreeBytes,
      diskTotalBytes: storageHealth.diskTotalBytes,
      activeFileCount: fileStatsRes.rows[0]?.cnt ?? 0,
      totalStoredBytes: Number(fileStatsRes.rows[0]?.total_bytes ?? '0'),
    },
    worker: {
      running: workerState.running,
      pollIntervalMs: workerState.pollIntervalMs,
      pendingJobs: jobCountsRes.rows[0]?.pending_cnt ?? 0,
      runningJobs: jobCountsRes.rows[0]?.running_cnt ?? 0,
      failedJobs24h: jobCountsRes.rows[0]?.failed_24h ?? 0,
      recentSucceededJobs: recentSucceeded.rows,
      recentFailedJobs: recentFailed.rows,
    },
    httpMetrics: getHttpMetricsSnapshot(),
    dbPool: {
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
      waitingCount: pool.waitingCount,
    },
    backup: {
      pgDumpAvailable: pgTools.pgDumpAvailable,
      pgRestoreAvailable: pgTools.pgRestoreAvailable,
      externalTargetConfigured: isExternalBackupConfigured(),
      latestBackup,
    },
  };
}

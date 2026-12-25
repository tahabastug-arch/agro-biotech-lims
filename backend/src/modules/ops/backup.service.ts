import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import { createDbPool, type DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { pauseBackgroundWorkerForMaintenance, resumeBackgroundWorkerAfterMaintenance } from './jobs.service.js';
import { recordSystemLog, sanitizeLogString } from './logger.js';
import type { BackupRecordItem, BackupRestorePreflightReport } from './ops.types.js';
import {
  acquireCrossProcessStorageSnapshotBarrier,
  getStorageAdapter,
  LocalFileStorageAdapter,
} from './storage.adapter.js';

const execFileAsync = promisify(execFile);

export const BACKUP_OP_ADVISORY_LOCK_KEY = 'agro_lims_backup_op';

let backupOperationInProgress = false;
let restoreInProgress = false;
let backupOpWaiters: Array<() => void> = [];

export const RESTORE_RECOVERY_STATE_FILENAME = '.restore-recovery-state.json';

export type RestoreRecoveryPhase = 'db_restoring' | 'storage_swapping' | 'recovery_required';

export interface RestoreRecoveryState {
  schemaVersion: 1;
  restoreOpId: string;
  phase: RestoreRecoveryPhase;
  backupId: string;
  backupDir: string;
  safetyBackupId: string | null;
  safetyBackupDir: string | null;
  startedAt: string;
  updatedAt: string;
  failedAt?: string;
  failedPhase?: 'storage_swap' | 'interrupted_on_restart';
  errorCode?: string;
  errorMessage?: string;
  dbRestored: boolean;
  storageRestored: boolean;
}

export interface SanitizedRestoreRecoveryStatus {
  recoveryRequired: boolean;
  phase: RestoreRecoveryPhase | null;
  backupId: string | null;
  safetyBackupId: string | null;
  safetyBackupAvailable: boolean;
  failedAt: string | null;
  failedPhase: 'storage_swap' | 'interrupted_on_restart' | null;
  errorCode: string | null;
  errorMessage: string | null;
  dbRestored: boolean;
  storageRestored: boolean;
}

const recoveryStateCacheByRoot = new Map<string, RestoreRecoveryState | null>();

export function resolveActiveStorageRootDir(explicitTargetRoot?: string): string {
  if (explicitTargetRoot) {
    return path.resolve(explicitTargetRoot);
  }
  const adapter = getStorageAdapter();
  if (adapter instanceof LocalFileStorageAdapter) {
    return path.resolve(adapter.getRootDir());
  }
  return path.resolve(process.env.STORAGE_LOCAL_ROOT || path.resolve(process.cwd(), '.storage'));
}

function canonicalizePathWithExistingAncestorSync(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = resolved;
  while (!fsSync.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realExisting = fsSync.realpathSync(cursor);
  return missingSegments.length > 0 ? path.join(realExisting, ...missingSegments) : realExisting;
}

function markerLstatExistsSync(markerPath: string): boolean {
  try {
    fsSync.lstatSync(markerPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return false;
    }
    return true;
  }
}

function buildFailClosedCorruptRecoveryState(
  errorCode: 'RESTORE_RECOVERY_STATE_CORRUPT' | 'RESTORE_RECOVERY_STATE_SYMLINK',
  message: string
): RestoreRecoveryState {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    restoreOpId: '00000000-0000-0000-0000-000000000000',
    phase: 'recovery_required',
    backupId: 'unknown',
    backupDir: '',
    safetyBackupId: null,
    safetyBackupDir: null,
    startedAt: now,
    updatedAt: now,
    failedAt: now,
    failedPhase: 'interrupted_on_restart',
    errorCode,
    errorMessage: message,
    dbRestored: true,
    storageRestored: false,
  };
}

function readRecoveryMarkerFromDiskSync(canonicalRoot: string): RestoreRecoveryState | null {
  const markerPath = path.join(canonicalRoot, RESTORE_RECOVERY_STATE_FILENAME);
  let st: fsSync.Stats;
  try {
    st = fsSync.lstatSync(markerPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    return buildFailClosedCorruptRecoveryState(
      'RESTORE_RECOVERY_STATE_CORRUPT',
      'Kurtarma durum dosyası okunamadı; güvenli kurtarma kilidi devrede.'
    );
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    return buildFailClosedCorruptRecoveryState(
      'RESTORE_RECOVERY_STATE_SYMLINK',
      'Kurtarma durum dosyası geçersiz türde veya sembolik bağlantı.'
    );
  }

  try {
    const raw = fsSync.readFileSync(markerPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<RestoreRecoveryState> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== 1 ||
      (parsed.phase !== 'db_restoring' &&
        parsed.phase !== 'storage_swapping' &&
        parsed.phase !== 'recovery_required') ||
      typeof parsed.backupId !== 'string' ||
      typeof parsed.restoreOpId !== 'string'
    ) {
      return buildFailClosedCorruptRecoveryState(
        'RESTORE_RECOVERY_STATE_CORRUPT',
        'Kurtarma durum dosyası şeması bozuk; güvenli kurtarma kilidi devrede.'
      );
    }
    return parsed as RestoreRecoveryState;
  } catch {
    return buildFailClosedCorruptRecoveryState(
      'RESTORE_RECOVERY_STATE_CORRUPT',
      'Kurtarma durum dosyası çözümlenemedi; güvenli kurtarma kilidi devrede.'
    );
  }
}

export function resetRestoreRecoveryCacheForTests(): void {
  recoveryStateCacheByRoot.clear();
}

export function readRestoreRecoveryStateSync(explicitTargetRoot?: string): RestoreRecoveryState | null {
  const canonicalRoot = canonicalizePathWithExistingAncestorSync(
    resolveActiveStorageRootDir(explicitTargetRoot)
  );
  const markerPath = path.join(canonicalRoot, RESTORE_RECOVERY_STATE_FILENAME);
  if (recoveryStateCacheByRoot.has(canonicalRoot)) {
    const cached = recoveryStateCacheByRoot.get(canonicalRoot) ?? null;
    const existsOnDisk = markerLstatExistsSync(markerPath);
    if (cached === null && !existsOnDisk) {
      return null;
    }
    if (cached !== null && existsOnDisk) {
      return cached;
    }
  }
  const onDisk = readRecoveryMarkerFromDiskSync(canonicalRoot);
  recoveryStateCacheByRoot.set(canonicalRoot, onDisk);
  return onDisk;
}

function isRecoveryRequiredState(state: RestoreRecoveryState | null): boolean {
  if (!state) return false;
  if (state.phase === 'recovery_required') {
    return true;
  }
  if (state.phase === 'storage_swapping' || state.phase === 'db_restoring') {
    return !restoreInProgress;
  }
  return false;
}

export function isRestoreRecoveryRequired(explicitTargetRoot?: string): boolean {
  return isRecoveryRequiredState(readRestoreRecoveryStateSync(explicitTargetRoot));
}

export function getSanitizedRestoreRecoveryStatus(
  explicitTargetRoot?: string
): SanitizedRestoreRecoveryStatus {
  const state = readRestoreRecoveryStateSync(explicitTargetRoot);
  if (!state) {
    return {
      recoveryRequired: false,
      phase: null,
      backupId: null,
      safetyBackupId: null,
      safetyBackupAvailable: false,
      failedAt: null,
      failedPhase: null,
      errorCode: null,
      errorMessage: null,
      dbRestored: false,
      storageRestored: false,
    };
  }
  return {
    recoveryRequired: isRecoveryRequiredState(state),
    phase: state.phase,
    backupId: state.backupId,
    safetyBackupId: state.safetyBackupId ?? null,
    safetyBackupAvailable: Boolean(state.safetyBackupId),
    failedAt: state.failedAt ?? null,
    failedPhase: state.failedPhase ?? null,
    errorCode: state.errorCode ?? null,
    errorMessage: state.errorMessage ?? null,
    dbRestored: Boolean(state.dbRestored),
    storageRestored: Boolean(state.storageRestored),
  };
}

export function assertNotInRestoreRecoveryMode(explicitTargetRoot?: string): void {
  const state = readRestoreRecoveryStateSync(explicitTargetRoot);
  if (isRecoveryRequiredState(state)) {
    throw new AppError(
      503,
      'RESTORE_RECOVERY_REQUIRED',
      `Sistem önceki kısmi geri yükleme kesintisi nedeniyle kurtarma modunda kilitlidir. Güvenlik yedeği (${state?.safetyBackupId ?? 'yok'}) ile tam geri yüklemeyi tamamlayın.`
    );
  }
}

async function writeRestoreRecoveryStateAtomic(
  canonicalRoot: string,
  state: RestoreRecoveryState
): Promise<void> {
  await fs.mkdir(canonicalRoot, { recursive: true });
  const markerPath = path.join(canonicalRoot, RESTORE_RECOVERY_STATE_FILENAME);
  try {
    const st = await fs.lstat(markerPath);
    if (st.isSymbolicLink()) {
      throw new AppError(500, 'SYMLINK_NOT_ALLOWED', 'Kurtarma durum dosyası sembolik bağlantı olamaz.');
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
  }

  const tmpPath = `${markerPath}.tmp-${randomUUID()}`;
  const payload = `${JSON.stringify(state, null, 2)}\n`;
  const handle = await fs.open(tmpPath, 'w', 0o600);
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.chmod(tmpPath, 0o600);
  await fs.rename(tmpPath, markerPath);
  try {
    const dirHandle = await fs.open(canonicalRoot, 'r');
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } catch {
    // Ignore filesystems where directory fsync is unsupported
  }
  recoveryStateCacheByRoot.set(canonicalRoot, state);
}

async function clearRestoreRecoveryState(canonicalRoot: string): Promise<void> {
  const markerPath = path.join(canonicalRoot, RESTORE_RECOVERY_STATE_FILENAME);
  try {
    await fs.unlink(markerPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }
  try {
    const dirHandle = await fs.open(canonicalRoot, 'r');
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } catch {
    // Ignore filesystems where directory fsync is unsupported
  }
  recoveryStateCacheByRoot.set(canonicalRoot, null);
}

async function cleanupOrphanedRestoreTempFiles(dirPath: string): Promise<void> {
  let entries: fsSync.Dirent[];
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await cleanupOrphanedRestoreTempFiles(fullPath);
    } else if (
      entry.isFile() &&
      (/\.restore-(staged|prev)-[0-9a-f-]+$/i.test(entry.name) ||
        entry.name.startsWith(`${RESTORE_RECOVERY_STATE_FILENAME}.tmp-`))
    ) {
      await fs.unlink(fullPath).catch(() => undefined);
    }
  }
}

export async function inspectAndInitializeRestoreRecoveryState(
  explicitTargetRoot?: string
): Promise<RestoreRecoveryState | null> {
  const canonicalRoot = canonicalizePathWithExistingAncestorSync(
    resolveActiveStorageRootDir(explicitTargetRoot)
  );
  const onDisk = readRecoveryMarkerFromDiskSync(canonicalRoot);
  if (!onDisk) {
    recoveryStateCacheByRoot.set(canonicalRoot, null);
    return null;
  }

  if (onDisk.phase === 'db_restoring' || onDisk.phase === 'storage_swapping') {
    await cleanupOrphanedRestoreTempFiles(canonicalRoot);
    const nowIso = new Date().toISOString();
    const promoted: RestoreRecoveryState = {
      ...onDisk,
      phase: 'recovery_required',
      updatedAt: nowIso,
      failedAt: onDisk.failedAt ?? nowIso,
      failedPhase: 'interrupted_on_restart',
      errorCode: onDisk.errorCode ?? 'RESTORE_INTERRUPTED_ON_RESTART',
      errorMessage:
        onDisk.errorMessage ??
        'Önceki geri yükleme işlemi veritabanı/depolama geçişi sırasında yarıda kesildi; sistem güvenli kurtarma modunda başlatıldı.',
    };
    if (
      onDisk.errorCode !== 'RESTORE_RECOVERY_STATE_CORRUPT' &&
      onDisk.errorCode !== 'RESTORE_RECOVERY_STATE_SYMLINK'
    ) {
      await writeRestoreRecoveryStateAtomic(canonicalRoot, promoted);
    } else {
      recoveryStateCacheByRoot.set(canonicalRoot, promoted);
    }
    return promoted;
  }

  recoveryStateCacheByRoot.set(canonicalRoot, onDisk);
  return onDisk;
}

export function isBackupOrRestoreInProgress(): boolean {
  return backupOperationInProgress || restoreInProgress;
}

export function isRestoreInProgress(): boolean {
  return restoreInProgress;
}

export async function waitForBackupOrRestoreDrain(timeoutMs = 30_000): Promise<boolean> {
  if (!isBackupOrRestoreInProgress()) {
    return true;
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const onDone = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      backupOpWaiters = backupOpWaiters.filter((w) => w !== onDone);
      resolve(!isBackupOrRestoreInProgress());
    }, timeoutMs);
    backupOpWaiters.push(onDone);
  });
}

function notifyBackupOpWaitersIfIdle(): void {
  if (!isBackupOrRestoreInProgress() && backupOpWaiters.length > 0) {
    const waiters = backupOpWaiters;
    backupOpWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}

export type BackupFormat = 'pg_dump_custom' | 'limited_metadata_export_v1';

export interface BackupManifestV2 {
  formatVersion: 2;
  backupFormat: BackupFormat;
  backupId: string;
  createdAt: string;
  appVersion: string;
  pgVersion: string | null;
  latestMigrationVersion: string | null;
  externalTargetConfigured: boolean;
  dbArtifactFilename: string;
  dbSha256: string;
  dbSizeBytes: number;
  fileCount: number;
  totalStorageBytes: number;
  storageArtifacts: Array<{
    id: string;
    storageKey: string;
    sha256Checksum: string;
    sizeBytes: number;
    backupRelPath: string;
  }>;
}

async function resolveBinary(envOverride: string | undefined, defaultName: string): Promise<string | null> {
  const candidate = envOverride?.trim() || defaultName;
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

export async function checkPgDumpTools(): Promise<{ pgDumpAvailable: boolean; pgRestoreAvailable: boolean }> {
  const [pgDump, pgRestore] = await Promise.all([
    resolveBinary(process.env.PG_DUMP_BIN, 'pg_dump'),
    resolveBinary(process.env.PG_RESTORE_BIN, 'pg_restore'),
  ]);
  return { pgDumpAvailable: Boolean(pgDump), pgRestoreAvailable: Boolean(pgRestore) };
}

export function getBackupRootDir(): string {
  return path.resolve(process.env.BACKUP_LOCAL_ROOT || path.resolve(process.cwd(), '.backups'));
}

export function isExternalBackupConfigured(): boolean {
  return Boolean(process.env.BACKUP_EXTERNAL_TARGET_URI);
}

async function sha256File(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  const bytes = await fs.readFile(filePath);
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.length,
  };
}

function parsePgMajorVersion(versionString: string | null): number | null {
  if (!versionString) return null;
  const match = versionString.match(/PostgreSQL\s+(\d+)/i) ?? versionString.match(/^(\d+)\./);
  return match ? Number(match[1]) : null;
}

function buildPgToolConnectionParams(databaseUrl: string): {
  args: string[];
  env: NodeJS.ProcessEnv;
} {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new AppError(500, 'INVALID_BACKUP_DATABASE_URL', 'Yedekleme veritabanı bağlantı adresi geçersiz.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new AppError(500, 'INVALID_BACKUP_DATABASE_URL', 'Yedekleme veritabanı protokolü geçersiz.');
  }
  const host = parsed.hostname;
  const port = parsed.port || '5432';
  const username = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const dbname = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!host || !username || !dbname) {
    throw new AppError(500, 'INVALID_BACKUP_DATABASE_URL', 'Yedekleme veritabanı bağlantı bilgileri eksik.');
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (password) {
    env.PGPASSWORD = password;
  }
  return {
    args: ['--host', host, '--port', port, '--username', username, '--dbname', dbname],
    env,
  };
}

interface OperationLockHandle {
  isHealthy: () => boolean;
  release: () => Promise<void>;
}

async function acquireBackupOperationLock(pool: DbPool): Promise<OperationLockHandle> {
  if (backupOperationInProgress) {
    throw new AppError(409, 'BACKUP_IN_PROGRESS', 'Başka bir yedekleme veya geri yükleme işlemi devam ediyor.');
  }
  backupOperationInProgress = true;

  let lockClient: PoolClient | null = null;
  let healthy = true;
  let disconnectError: Error | undefined;
  const onDisconnect = (err?: unknown) => {
    healthy = false;
    if (err instanceof Error) {
      disconnectError = err;
    } else if (!disconnectError) {
      disconnectError = new Error('Backup operation advisory lock connection closed');
    }
  };

  try {
    lockClient = await pool.connect();
    lockClient.on('error', onDisconnect);
    lockClient.on('end', onDisconnect);
    const res = await lockClient.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
      [BACKUP_OP_ADVISORY_LOCK_KEY]
    );
    if (!res.rows[0]?.acquired) {
      lockClient.off('error', onDisconnect);
      lockClient.off('end', onDisconnect);
      lockClient.release(disconnectError);
      lockClient = null;
      throw new AppError(409, 'BACKUP_IN_PROGRESS', 'Başka bir süreçte yedekleme veya geri yükleme işlemi devam ediyor.');
    }
  } catch (err) {
    if (lockClient) {
      lockClient.off('error', onDisconnect);
      lockClient.off('end', onDisconnect);
      try {
        lockClient.release(disconnectError);
      } catch {
        // Ignore release error
      }
    }
    backupOperationInProgress = false;
    notifyBackupOpWaitersIfIdle();
    throw err;
  }

  let released = false;
  return {
    isHealthy: () => healthy,
    release: async () => {
      if (released) return;
      released = true;
      try {
        if (lockClient) {
          lockClient.off('error', onDisconnect);
          lockClient.off('end', onDisconnect);
          if (healthy) {
            await lockClient
              .query(`SELECT pg_advisory_unlock(hashtext($1))`, [BACKUP_OP_ADVISORY_LOCK_KEY])
              .catch(() => undefined);
          }
          lockClient.release(disconnectError);
        }
      } finally {
        backupOperationInProgress = false;
        notifyBackupOpWaitersIfIdle();
      }
    },
  };
}

export async function getAuthorizedBackupById(
  pool: DbPool,
  actor: AdminActor,
  backupId: string
): Promise<BackupRecordItem | null> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
      if (!platRes.rows[0]?.p) {
        throw new AppError(403, 'FORBIDDEN_PLATFORM_ADMIN', 'Yedekleme geçmişini yalnızca Platform Yöneticisi görüntüleyebilir.');
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(backupId)) {
        return null;
      }
      const res = await client.query<BackupRecordItem>(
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
         WHERE b.id = $1`,
        [backupId]
      );
      return res.rows[0] ?? null;
    }
  );
}

export async function listAuthorizedBackups(pool: DbPool, actor: AdminActor): Promise<BackupRecordItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
      if (!platRes.rows[0]?.p) {
        throw new AppError(403, 'FORBIDDEN_PLATFORM_ADMIN', 'Yedekleme geçmişini yalnızca Platform Yöneticisi görüntüleyebilir.');
      }
      const res = await client.query<BackupRecordItem>(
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
         ORDER BY b.created_at DESC
         LIMIT 50`
      );
      return res.rows;
    }
  );
}

async function executeBackupInternal(
  pool: DbPool,
  actor: AdminActor,
  mode: 'full_pg_dump' | 'limited_metadata_export',
  options?: {
    backupDir?: string;
    databaseUrl?: string;
    pgDumpBin?: string;
    minFreeBytes?: number;
    alreadyHoldingOpLock?: boolean;
  }
): Promise<BackupRecordItem> {
  if (!options?.alreadyHoldingOpLock) {
    assertNotInRestoreRecoveryMode();
  }
  const opLock = options?.alreadyHoldingOpLock ? null : await acquireBackupOperationLock(pool);
  try {
    const { backupId, backupRoot, externalConfigured } = await withAuthenticatedDbContext(
      pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (client) => {
        const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
        if (!platRes.rows[0]?.p) {
          throw new AppError(403, 'FORBIDDEN_PLATFORM_ADMIN', 'Yedekleme işlemini yalnızca Platform Yöneticisi başlatabilir.');
        }

        const resolvedRoot = options?.backupDir ? path.resolve(options.backupDir) : getBackupRootDir();
        await fs.mkdir(resolvedRoot, { recursive: true });
        try {
          const sfs = await fs.statfs(resolvedRoot);
          const freeBytes = Number(sfs.bavail) * Number(sfs.bsize);
          const minRequired =
            options?.minFreeBytes ??
            (Number(process.env.BACKUP_MIN_FREE_BYTES) > 0
              ? Number(process.env.BACKUP_MIN_FREE_BYTES)
              : 16 * 1024 * 1024);
          if (freeBytes < minRequired) {
            throw new AppError(507, 'INSUFFICIENT_DISK_SPACE', 'Yedekleme için yeterli boş disk alanı yok.');
          }
        } catch (err) {
          if (err instanceof AppError) throw err;
        }

        const extConfigured = isExternalBackupConfigured();
        const backupType =
          mode === 'full_pg_dump' ? 'pg_dump_and_storage' : 'full_logical_and_storage';
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.backup_records (
             initiated_by_user_id, backup_type, status, storage_target, external_target_configured
           ) VALUES ($1, $2, 'running', $3, $4)
           RETURNING id`,
          [actor.userId, backupType, extConfigured ? 'external_and_local' : 'local_backup_dir', extConfigured]
        );
        return {
          backupId: ins.rows[0]!.id,
          backupRoot: resolvedRoot,
          externalConfigured: extConfigured,
        };
      }
    );

    const stagingDir = path.join(backupRoot, `.staging-${backupId}-${randomUUID()}`);
    const finalDir = path.join(backupRoot, `backup-${backupId}`);
    let renamedToFinal = false;

    await pauseBackgroundWorkerForMaintenance(10_000);
    let barrier: { release: () => Promise<void>; isHealthy: () => boolean } | null = null;
    try {
      barrier = await acquireCrossProcessStorageSnapshotBarrier(pool);
      await fs.mkdir(stagingDir, { recursive: true });

      const readSnapshot = await withAuthenticatedDbContext(
        pool,
        { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
        async (client) => {
          const pgVerRes = await client.query<{ v: string }>(`SELECT version() AS v`);
          const migRes = await client.query<{ version: string; filename: string; checksum_sha256: string }>(
            `SELECT version, filename, checksum_sha256 FROM public.schema_migrations ORDER BY version ASC`
          );
          const labsRes = await client.query(
            `SELECT id, code, name, department, is_active FROM public.labs ORDER BY created_at ASC`
          );
          const usersRes = await client.query(
            `SELECT id, email, full_name, title, is_active, is_platform_admin FROM public.users ORDER BY created_at ASC`
          );
          const filesRes = await client.query<{
            id: string;
            lab_id: string;
            original_filename: string;
            sha256_checksum: string;
            size_bytes: number | string;
            storage_key: string;
            status: string;
          }>(
            `SELECT id, lab_id, original_filename, sha256_checksum, size_bytes, storage_key, status
             FROM public.stored_files ORDER BY created_at ASC`
          );
          const versionsRes = await client.query<{
            id: string;
            file_id: string;
            sha256_checksum: string;
            size_bytes: number | string;
            storage_key: string;
            status: string;
          }>(
            `SELECT v.id, v.file_id, v.sha256_checksum, v.size_bytes, v.storage_key, sf.status
             FROM public.stored_file_versions v
             JOIN public.stored_files sf ON sf.id = v.file_id
             ORDER BY v.created_at ASC`
          );

          return {
            pgVersion: pgVerRes.rows[0]?.v ?? null,
            migrations: migRes.rows,
            labs: labsRes.rows,
            users: usersRes.rows,
            files: filesRes.rows,
            fileVersions: versionsRes.rows,
            labsRowCount: labsRes.rowCount ?? 0,
            usersRowCount: usersRes.rowCount ?? 0,
            filesRowCount: filesRes.rowCount ?? 0,
          };
        }
      );

      const latestMigration = readSnapshot.migrations[readSnapshot.migrations.length - 1]?.version ?? null;
      const adapter = getStorageAdapter();
      const stagingStorageDir = path.join(stagingDir, 'storage');
      await fs.mkdir(stagingStorageDir, { recursive: true });

      const uniqueArtifactsByKey = new Map<
        string,
        {
          id: string;
          storageKey: string;
          sha256Checksum: string;
          sizeBytes: number;
          status: string;
        }
      >();

      for (const f of readSnapshot.files) {
        if (!uniqueArtifactsByKey.has(f.storage_key)) {
          uniqueArtifactsByKey.set(f.storage_key, {
            id: f.id,
            storageKey: f.storage_key,
            sha256Checksum: f.sha256_checksum,
            sizeBytes: Number(f.size_bytes),
            status: f.status,
          });
        }
      }
      for (const v of readSnapshot.fileVersions) {
        if (!uniqueArtifactsByKey.has(v.storage_key)) {
          uniqueArtifactsByKey.set(v.storage_key, {
            id: v.id,
            storageKey: v.storage_key,
            sha256Checksum: v.sha256_checksum,
            sizeBytes: Number(v.size_bytes),
            status: v.status,
          });
        }
      }

      const copiedFiles: BackupManifestV2['storageArtifacts'] = [];
      let totalStorageBytes = 0;

      for (const art of uniqueArtifactsByKey.values()) {
        const head = await adapter.headObject(art.storageKey);
        if (!head.exists) {
          if (art.status === 'active') {
            throw new AppError(500, 'BACKUP_STORAGE_FILE_MISSING', `Aktif depolama dosyası eksik: ${art.id}`);
          }
          continue;
        }
        const bytes = await adapter.getObject(art.storageKey);
        const actualSha = createHash('sha256').update(bytes).digest('hex');
        if (art.sha256Checksum && actualSha !== art.sha256Checksum) {
          throw new AppError(
            500,
            'BACKUP_STORAGE_CHECKSUM_MISMATCH',
            `Depolama dosyası bütünlük hatası: ${art.id}`
          );
        }
        if (Number.isFinite(art.sizeBytes) && bytes.length !== art.sizeBytes) {
          throw new AppError(
            500,
            'BACKUP_STORAGE_SIZE_MISMATCH',
            `Depolama dosyası boyut uyuşmazlığı: ${art.id}`
          );
        }
        const dest = path.join(stagingStorageDir, `${art.id}.bin`);
        await fs.writeFile(dest, bytes, { mode: 0o600 });
        const copiedInfo = await sha256File(dest);
        if (copiedInfo.sha256 !== actualSha || copiedInfo.sizeBytes !== bytes.length) {
          throw new AppError(500, 'BACKUP_COPY_VERIFICATION_FAILED', `Kopyalanan dosya doğrulanamadı: ${art.id}`);
        }
        totalStorageBytes += copiedInfo.sizeBytes;
        copiedFiles.push({
          id: art.id,
          storageKey: art.storageKey,
          sha256Checksum: actualSha,
          sizeBytes: copiedInfo.sizeBytes,
          backupRelPath: `storage/${art.id}.bin`,
        });
      }

      let backupFormat: BackupFormat;
      let dbArtifactFilename: string;
      let dbSha256: string;
      let dbSizeBytes: number;
      const createdAt = new Date().toISOString();

      if (mode === 'full_pg_dump') {
        const pgDumpBin = await resolveBinary(options?.pgDumpBin ?? process.env.PG_DUMP_BIN, 'pg_dump');
        const pgDumpUrl =
          options?.databaseUrl ??
          process.env.DATABASE_BACKUP_URL ??
          process.env.DATABASE_MIGRATE_URL ??
          process.env.DATABASE_APP_URL;
        if (!pgDumpBin || !pgDumpUrl) {
          throw new AppError(
            500,
            'PG_DUMP_UNAVAILABLE',
            'Tam yedekleme için pg_dump aracı ve veritabanı bağlantı adresi gereklidir.'
          );
        }
        const conn = buildPgToolConnectionParams(pgDumpUrl);
        backupFormat = 'pg_dump_custom';
        dbArtifactFilename = 'db.dump';
        const stagingDbDumpPath = path.join(stagingDir, dbArtifactFilename);
        try {
          await execFileAsync(
            pgDumpBin,
            ['--format=custom', ...conn.args, '--file', stagingDbDumpPath],
            { maxBuffer: 64 * 1024 * 1024, env: conn.env }
          );
        } catch (err) {
          const msg = sanitizeLogString(err instanceof Error ? err.message : String(err));
          throw new AppError(500, 'PG_DUMP_FAILED', `pg_dump çalıştırılamadı: ${msg}`);
        }
        const dumpInfo = await sha256File(stagingDbDumpPath);
        dbSha256 = dumpInfo.sha256;
        dbSizeBytes = dumpInfo.sizeBytes;
      } else {
        backupFormat = 'limited_metadata_export_v1';
        dbArtifactFilename = 'db-snapshot.json';
        const snapshot = {
          format: 'limited_metadata_export_v1',
          backupId,
          createdAt,
          latestMigrationVersion: latestMigration,
          migrations: readSnapshot.migrations,
          counts: {
            labs: readSnapshot.labsRowCount,
            users: readSnapshot.usersRowCount,
            storedFiles: readSnapshot.filesRowCount,
          },
          data: {
            labs: readSnapshot.labs,
            users: readSnapshot.users,
            storedFiles: readSnapshot.files,
          },
          storageArtifacts: copiedFiles,
        };
        const stagingDbJsonPath = path.join(stagingDir, dbArtifactFilename);
        const dbBuffer = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
        await fs.writeFile(stagingDbJsonPath, dbBuffer, { mode: 0o600 });
        dbSha256 = createHash('sha256').update(dbBuffer).digest('hex');
        dbSizeBytes = dbBuffer.length;
      }

      if ((opLock && !opLock.isHealthy()) || !barrier.isHealthy()) {
        throw new AppError(
          500,
          'BACKUP_BARRIER_LOST',
          'Yedekleme sırasında kilit veya depolama tutarlılık bariyeri bağlantısı koptu.'
        );
      }

      const finalManifestPath = path.join(finalDir, 'manifest.json');
      const finalDbArtifactPath = path.join(finalDir, dbArtifactFilename);
      const finalStorageDir = path.join(finalDir, 'storage');

      const manifest: BackupManifestV2 = {
        formatVersion: 2,
        backupFormat,
        backupId,
        createdAt,
        appVersion: process.env.npm_package_version ?? '1.0.0-rc.6',
        pgVersion: readSnapshot.pgVersion,
        latestMigrationVersion: latestMigration,
        externalTargetConfigured: externalConfigured,
        dbArtifactFilename,
        dbSha256,
        dbSizeBytes,
        fileCount: copiedFiles.length,
        totalStorageBytes,
        storageArtifacts: copiedFiles,
      };

      const stagingManifestPath = path.join(stagingDir, 'manifest.json');
      await fs.writeFile(stagingManifestPath, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), {
        mode: 0o600,
      });

      // Atomic rename on same filesystem exposes completed backup only after full verification
      await fs.rename(stagingDir, finalDir);
      renamedToFinal = true;

      const totalReportedBytes = dbSizeBytes + totalStorageBytes;

      return await withAuthenticatedDbContext(
        pool,
        { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.backup_records
             SET status = 'completed',
                 manifest_path = $2,
                 db_artifact_path = $3,
                 storage_artifact_path = $4,
                 sha256_checksum = $5,
                 size_bytes = $6,
                 migration_version = $7,
                 completed_at = now()
             WHERE id = $1`,
            [backupId, finalManifestPath, finalDbArtifactPath, finalStorageDir, dbSha256, totalReportedBytes, latestMigration]
          );

          await recordAuditEvent(client, {
            labId: actor.labId,
            actorUserId: actor.userId,
            eventType: 'ops.backup_created',
            entityType: 'backup_record',
            entityId: backupId,
            ipAddress: actor.ipAddress,
            metadata: {
              backupFormat,
              sha256Checksum: dbSha256,
              sizeBytes: totalReportedBytes,
              dbSizeBytes,
              totalStorageBytes,
              fileCount: copiedFiles.length,
              latestMigration,
            },
          });

          const out = await client.query<BackupRecordItem>(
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
             WHERE b.id = $1`,
            [backupId]
          );
          return out.rows[0]!;
        }
      );
    } catch (err) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      if (renamedToFinal) {
        await fs.rm(finalDir, { recursive: true, force: true }).catch(() => undefined);
      }
      const msg = sanitizeLogString(err instanceof Error ? err.message : String(err));
      await withAuthenticatedDbContext(
        pool,
        { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.backup_records SET status = 'failed', error_message = $2, completed_at = now() WHERE id = $1`,
            [backupId, msg.slice(0, 500)]
          );
        }
      ).catch(() => undefined);
      throw err;
    } finally {
      if (barrier) {
        await barrier.release();
      }
      resumeBackgroundWorkerAfterMaintenance();
    }
  } finally {
    if (opLock) {
      await opLock.release();
    }
  }
}

/**
 * Creates a full PostgreSQL custom-format backup (`pg_dump --format=custom`)
 * coordinated with a cross-process storage & metadata barrier.
 * Fails closed if `pg_dump` is unavailable (never silently falls back to JSON).
 */
export async function createPlatformBackup(
  pool: DbPool,
  actor: AdminActor,
  options?: {
    backupDir?: string;
    databaseUrl?: string;
    pgDumpBin?: string;
    minFreeBytes?: number;
  }
): Promise<BackupRecordItem> {
  return executeBackupInternal(pool, actor, 'full_pg_dump', options);
}

/**
 * Exports a limited JSON metadata snapshot + storage copy (explicitly NOT a full PostgreSQL backup
 * and cannot be used for full database restore).
 */
export async function exportLimitedMetadataSnapshot(
  pool: DbPool,
  actor: AdminActor,
  options?: {
    backupDir?: string;
  }
): Promise<BackupRecordItem> {
  return executeBackupInternal(pool, actor, 'limited_metadata_export', options);
}

export async function verifyBackupIntegrity(
  pool: DbPool,
  actor: AdminActor,
  backupId: string
): Promise<{ ok: boolean; expectedSha256: string | null; actualSha256: string | null; storageFilesChecked: number }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
      if (!platRes.rows[0]?.p) {
        throw new AppError(403, 'FORBIDDEN_PLATFORM_ADMIN', 'Yedek doğrulamasını yalnızca Platform Yöneticisi yapabilir.');
      }

      const recRes = await client.query<{
        manifest_path: string | null;
        db_artifact_path: string | null;
        storage_artifact_path: string | null;
        sha256_checksum: string | null;
      }>(
        `SELECT manifest_path, db_artifact_path, storage_artifact_path, sha256_checksum
         FROM public.backup_records WHERE id = $1`,
        [backupId]
      );
      const rec = recRes.rows[0];
      if (!rec || !rec.db_artifact_path || !rec.sha256_checksum) {
        throw new AppError(404, 'BACKUP_NOT_FOUND', 'Yedek kaydı veya dosyası bulunamadı.');
      }

      const backupDirRaw = rec.manifest_path ? path.dirname(rec.manifest_path) : path.dirname(rec.db_artifact_path);
      let realBackupDir: string;
      try {
        const dirLstat = await fs.lstat(backupDirRaw);
        if (dirLstat.isSymbolicLink()) {
          return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256: null, storageFilesChecked: 0 };
        }
        realBackupDir = await fs.realpath(backupDirRaw);
      } catch {
        return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256: null, storageFilesChecked: 0 };
      }

      let dbArtifactPath: string;
      try {
        dbArtifactPath = await assertNoSymlinkAndInsideRoot(rec.db_artifact_path, realBackupDir);
      } catch {
        return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256: null, storageFilesChecked: 0 };
      }

      let actualSha256: string;
      let dbInfo: { sha256: string; sizeBytes: number };
      try {
        dbInfo = await sha256File(dbArtifactPath);
        actualSha256 = dbInfo.sha256;
      } catch {
        return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256: null, storageFilesChecked: 0 };
      }

      if (actualSha256 !== rec.sha256_checksum) {
        return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: 0 };
      }

      let storageArtifacts: Array<{ id: string; sha256Checksum: string; sizeBytes?: number; backupRelPath?: string }> = [];
      if (rec.manifest_path) {
        try {
          const safeManifestPath = await assertNoSymlinkAndInsideRoot(rec.manifest_path, realBackupDir);
          const manifestRaw = await fs.readFile(safeManifestPath, 'utf8');
          const manifest = JSON.parse(manifestRaw) as Partial<BackupManifestV2>;
          if (manifest.dbSha256 && manifest.dbSha256 !== actualSha256) {
            return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: 0 };
          }
          if (typeof manifest.dbSizeBytes === 'number' && manifest.dbSizeBytes !== dbInfo.sizeBytes) {
            return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: 0 };
          }
          if (Array.isArray(manifest.storageArtifacts)) {
            if (typeof manifest.fileCount === 'number' && manifest.fileCount !== manifest.storageArtifacts.length) {
              return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: 0 };
            }
            storageArtifacts = manifest.storageArtifacts;
          }
        } catch {
          return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: 0 };
        }
      } else {
        const bytes = await fs.readFile(dbArtifactPath);
        const parsed = JSON.parse(bytes.toString('utf8')) as {
          storageArtifacts?: Array<{ id: string; sha256Checksum: string; sizeBytes?: number; backupRelPath?: string }>;
        };
        if (Array.isArray(parsed.storageArtifacts)) {
          storageArtifacts = parsed.storageArtifacts;
        }
      }

      let checked = 0;
      if (rec.storage_artifact_path) {
        for (const art of storageArtifacts) {
          const rel = art.backupRelPath || `storage/${art.id}.bin`;
          try {
            assertSimpleRelativeArtifactPath(rel, 'backupRelPath');
            const candidatePath = rec.manifest_path
              ? path.join(realBackupDir, rel)
              : path.join(rec.storage_artifact_path, `${art.id}.bin`);
            const filePath = await assertNoSymlinkAndInsideRoot(candidatePath, realBackupDir);
            const fInfo = await sha256File(filePath);
            if (fInfo.sha256 !== art.sha256Checksum) {
              return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: checked };
            }
            if (typeof art.sizeBytes === 'number' && fInfo.sizeBytes !== art.sizeBytes) {
              return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: checked };
            }
          } catch {
            return { ok: false, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: checked };
          }
          checked += 1;
        }
      }

      await client.query(`UPDATE public.backup_records SET status = 'verified', verified_at = now() WHERE id = $1`, [backupId]);
      return { ok: true, expectedSha256: rec.sha256_checksum, actualSha256, storageFilesChecked: checked };
    }
  );
}

/**
 * Resolves a backup directory strictly inside `backupRoot`, blocking path traversal (`..`, `/`, `\`, null byte).
 */
export function resolveSafeBackupDirWithinRoot(
  backupRoot: string,
  candidateIdOrFolder: string
): string {
  const trimmed = candidateIdOrFolder.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    throw new AppError(400, 'INVALID_BACKUP_PATH', 'Geçersiz yedek dizini veya kimliği.');
  }
  const normalizedRoot = path.resolve(backupRoot);
  const folderName =
    trimmed.startsWith('backup-') || trimmed.startsWith('agro-lims-backup-')
      ? trimmed
      : `backup-${trimmed}`;
  const resolved = path.resolve(normalizedRoot, folderName);
  if (!resolved.startsWith(normalizedRoot + path.sep)) {
    throw new AppError(400, 'INVALID_BACKUP_PATH', 'Yedek dizini izin verilen kök dizin dışında olamaz.');
  }
  return resolved;
}

/**
 * Verifies that `candidatePath` is NOT a symbolic link and its canonical `fs.realpath`
 * resolves strictly inside `rootDir`'s canonical `fs.realpath`.
 */
export async function assertNoSymlinkAndInsideRoot(
  candidatePath: string,
  rootDir: string
): Promise<string> {
  let lstatInfo;
  try {
    lstatInfo = await fs.lstat(candidatePath);
  } catch {
    throw new AppError(400, 'INVALID_BACKUP_PATH', 'Yedek dizini veya dosyası bulunamadı.');
  }
  if (lstatInfo.isSymbolicLink()) {
    throw new AppError(
      400,
      'SYMLINK_NOT_ALLOWED',
      'Yedekleme dizininde veya dosyalarında sembolik bağlantıya (symlink) izin verilmez.'
    );
  }
  const [realRoot, realCandidate] = await Promise.all([
    fs.realpath(rootDir),
    fs.realpath(candidatePath),
  ]);
  if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + path.sep)) {
    throw new AppError(
      400,
      'INVALID_BACKUP_PATH',
      'Yedek dizini veya dosyası izin verilen kök dizin dışına çıkamaz.'
    );
  }
  return realCandidate;
}

function assertSimpleRelativeArtifactPath(relPath: string, label: string): void {
  if (
    !relPath ||
    relPath.includes('\0') ||
    relPath.includes('..') ||
    path.isAbsolute(relPath) ||
    relPath.includes('\\')
  ) {
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', `Geçersiz manifest dosya yolu (${label}).`);
  }
}

async function validateBackupPackageOnDisk(
  backupDir: string,
  backupRootDir?: string
): Promise<{
  realBackupDir: string;
  manifest: BackupManifestV2;
  dbArtifactPath: string;
}> {
  let dirLstat;
  try {
    dirLstat = await fs.lstat(backupDir);
  } catch {
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', 'Yedek manifest dosyası okunamadı veya geçersiz.');
  }
  if (dirLstat.isSymbolicLink()) {
    throw new AppError(
      400,
      'SYMLINK_NOT_ALLOWED',
      'Yedekleme dizininde sembolik bağlantıya (symlink) izin verilmez.'
    );
  }
  const realBackupDir = backupRootDir
    ? await assertNoSymlinkAndInsideRoot(backupDir, backupRootDir)
    : await fs.realpath(backupDir);

  const manifestCandidate = path.join(realBackupDir, 'manifest.json');
  let manifestPath: string;
  try {
    manifestPath = await assertNoSymlinkAndInsideRoot(manifestCandidate, realBackupDir);
  } catch (err) {
    if (err instanceof AppError && err.code === 'SYMLINK_NOT_ALLOWED') throw err;
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', 'Yedek manifest dosyası okunamadı veya geçersiz.');
  }

  let manifest: BackupManifestV2;
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    manifest = JSON.parse(raw) as BackupManifestV2;
  } catch {
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', 'Yedek manifest dosyası okunamadı veya geçersiz.');
  }

  if (manifest.formatVersion !== 2 || !manifest.dbArtifactFilename || !manifest.dbSha256) {
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', 'Desteklenmeyen veya bozuk yedek manifest formatı.');
  }

  if (manifest.backupFormat !== 'pg_dump_custom') {
    throw new AppError(
      400,
      'UNSUPPORTED_RESTORE_FORMAT',
      `Yalnızca pg_dump_custom tam yedek formatı geri yüklenebilir (alınan: ${String(manifest.backupFormat)}).`
    );
  }

  if (
    path.basename(manifest.dbArtifactFilename) !== manifest.dbArtifactFilename ||
    manifest.dbArtifactFilename.includes('..') ||
    manifest.dbArtifactFilename.includes('\0')
  ) {
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', 'Geçersiz veritabanı yedek dosya adı.');
  }

  const dbCandidate = path.join(realBackupDir, manifest.dbArtifactFilename);
  let dbArtifactPath: string;
  try {
    dbArtifactPath = await assertNoSymlinkAndInsideRoot(dbCandidate, realBackupDir);
  } catch (err) {
    if (err instanceof AppError && err.code === 'SYMLINK_NOT_ALLOWED') throw err;
    throw new AppError(400, 'BACKUP_DB_ARTIFACT_MISSING', 'Yedek veritabanı dosyası bulunamadı.');
  }

  let dbInfo: { sha256: string; sizeBytes: number };
  try {
    dbInfo = await sha256File(dbArtifactPath);
  } catch {
    throw new AppError(400, 'BACKUP_DB_ARTIFACT_MISSING', 'Yedek veritabanı dosyası bulunamadı.');
  }
  if (dbInfo.sha256 !== manifest.dbSha256) {
    throw new AppError(400, 'BACKUP_CHECKSUM_MISMATCH', 'Yedek veritabanı dosyası SHA-256 doğrulamasından geçemedi.');
  }
  if (typeof manifest.dbSizeBytes !== 'number' || dbInfo.sizeBytes !== manifest.dbSizeBytes) {
    throw new AppError(400, 'BACKUP_SIZE_MISMATCH', 'Yedek veritabanı dosyası boyut doğrulamasından geçemedi.');
  }

  if (!Array.isArray(manifest.storageArtifacts)) {
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', 'Yedek manifest depolama listesi geçersiz.');
  }
  if (typeof manifest.fileCount === 'number' && manifest.fileCount !== manifest.storageArtifacts.length) {
    throw new AppError(400, 'INVALID_BACKUP_MANIFEST', 'Yedek manifest dosya sayısı depolama listesiyle uyuşmuyor.');
  }

  for (const art of manifest.storageArtifacts) {
    const rel = art.backupRelPath || `storage/${art.id}.bin`;
    assertSimpleRelativeArtifactPath(rel, 'backupRelPath');
    assertSimpleRelativeArtifactPath(art.storageKey, 'storageKey');
    const srcCandidate = path.join(realBackupDir, rel);
    let srcFile: string;
    try {
      srcFile = await assertNoSymlinkAndInsideRoot(srcCandidate, realBackupDir);
    } catch (err) {
      if (err instanceof AppError && err.code === 'SYMLINK_NOT_ALLOWED') throw err;
      throw new AppError(400, 'BACKUP_STORAGE_ARTIFACT_MISSING', `Yedek depolama dosyası eksik: ${art.id}`);
    }
    let fInfo: { sha256: string; sizeBytes: number };
    try {
      fInfo = await sha256File(srcFile);
    } catch {
      throw new AppError(400, 'BACKUP_STORAGE_ARTIFACT_MISSING', `Yedek depolama dosyası eksik: ${art.id}`);
    }
    if (fInfo.sha256 !== art.sha256Checksum) {
      throw new AppError(400, 'BACKUP_STORAGE_CHECKSUM_MISMATCH', `Yedek depolama dosyası bozuk: ${art.id}`);
    }
    if (typeof art.sizeBytes !== 'number' || fInfo.sizeBytes !== art.sizeBytes) {
      throw new AppError(400, 'BACKUP_STORAGE_SIZE_MISMATCH', `Yedek depolama dosyası boyutu uyuşmuyor: ${art.id}`);
    }
  }

  return { realBackupDir, manifest, dbArtifactPath };
}

/**
 * Non-destructively validates a backup manifest, SHA-256 checksums, PostgreSQL/migration compatibility,
 * pg_restore archive TOC, and available disk space before starting a restore workflow.
 */
export async function preflightRestoreBackup(
  pool: DbPool,
  actor: AdminActor,
  options: {
    backupId?: string;
    backupDir?: string;
    backupRootDir?: string;
    pgRestoreBin?: string;
  }
): Promise<BackupRestorePreflightReport> {
  const { currentPgMajor, currentLatestMigration, dbManifestPath } =
    await withAuthenticatedDbContext(
      pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (client) => {
        const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
        if (!platRes.rows[0]?.p) {
          throw new AppError(
            403,
            'FORBIDDEN_PLATFORM_ADMIN',
            'Geri yükleme ön doğrulamasını yalnızca Platform Yöneticisi yapabilir.'
          );
        }
        const verRes = await client.query<{ v: string }>(`SELECT version() AS v`);
        const pgMajor = parsePgMajorVersion(verRes.rows[0]?.v ?? null);

        const migRes = await client.query<{ version: string }>(
          `SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1`
        );
        const latestMig = migRes.rows[0]?.version ?? null;

        let manifestPath: string | null = null;
        if (options.backupId && /^[0-9a-f-]{36}$/i.test(options.backupId)) {
          const recRes = await client.query<{ manifest_path: string | null }>(
            `SELECT manifest_path FROM public.backup_records WHERE id = $1`,
            [options.backupId]
          );
          manifestPath = recRes.rows[0]?.manifest_path ?? null;
        }
        return {
          currentPgMajor: pgMajor,
          currentLatestMigration: latestMig,
          dbManifestPath: manifestPath,
        };
      }
    );

  const rootDir = path.resolve(options.backupRootDir ?? getBackupRootDir());
  let backupDir: string;
  if (options.backupDir) {
    backupDir = path.resolve(options.backupDir);
    if (options.backupRootDir) {
      backupDir = await assertNoSymlinkAndInsideRoot(backupDir, rootDir);
    }
  } else if (dbManifestPath) {
    const candidate = path.resolve(path.dirname(dbManifestPath));
    backupDir = options.backupRootDir
      ? await assertNoSymlinkAndInsideRoot(candidate, rootDir)
      : candidate;
  } else if (options.backupId) {
    const candidate = resolveSafeBackupDirWithinRoot(rootDir, options.backupId);
    backupDir = await assertNoSymlinkAndInsideRoot(candidate, rootDir);
  } else {
    throw new AppError(400, 'INVALID_BACKUP_PATH', 'Doğrulanacak yedek belirtilmedi.');
  }

  const issues: string[] = [];
  let realBackupDir: string;
  try {
    const dirLstat = await fs.lstat(backupDir);
    if (dirLstat.isSymbolicLink()) {
      throw new AppError(400, 'SYMLINK_NOT_ALLOWED', 'Yedekleme dizininde sembolik bağlantıya (symlink) izin verilmez.');
    }
    realBackupDir = await fs.realpath(backupDir);
  } catch (err) {
    if (err instanceof AppError && err.code === 'SYMLINK_NOT_ALLOWED') throw err;
    realBackupDir = backupDir;
  }

  let manifest: BackupManifestV2 | null = null;
  try {
    const manifestCandidate = path.join(realBackupDir, 'manifest.json');
    const safeManifestPath = await assertNoSymlinkAndInsideRoot(manifestCandidate, realBackupDir);
    const raw = await fs.readFile(safeManifestPath, 'utf8');
    manifest = JSON.parse(raw) as BackupManifestV2;
  } catch (err) {
    if (err instanceof AppError && err.code === 'SYMLINK_NOT_ALLOWED') {
      issues.push('Manifest dosyası sembolik bağlantı (symlink) olamaz.');
    } else {
      issues.push('Yedek manifest dosyası (manifest.json) okunamadı veya geçersiz.');
    }
  }

  if (!manifest) {
    return {
      compatible: false,
      backupId: options.backupId ?? path.basename(realBackupDir),
      backupDir: realBackupDir,
      backupFormat: 'unknown',
      createdAt: null,
      pgVersion: null,
      latestMigrationVersion: null,
      currentSystemMigrationVersion: currentLatestMigration,
      dbSizeBytes: 0,
      storageFileCount: 0,
      totalStorageBytes: 0,
      expectedDbSha256: null,
      actualDbSha256: null,
      dbDumpSha256Verified: false,
      storageFilesSha256Verified: false,
      pgRestoreTocVerified: false,
      sufficientDiskSpace: false,
      issues,
    };
  }

  if (manifest.formatVersion !== 2 || !manifest.dbArtifactFilename || !manifest.dbSha256) {
    issues.push('Desteklenmeyen veya eksik yedek manifest şeması (formatVersion 2 gerekli).');
  }
  if (manifest.backupFormat !== 'pg_dump_custom') {
    issues.push(
      `Yalnızca pg_dump_custom tam yedek formatı geri yüklenebilir (mevcut: ${String(manifest.backupFormat)}).`
    );
  }

  let actualDbSha256: string | null = null;
  let dbDumpSha256Verified = false;
  let dbArtifactPath = path.join(realBackupDir, 'db.dump');
  const dbFilenameValid =
    typeof manifest.dbArtifactFilename === 'string' &&
    manifest.dbArtifactFilename.length > 0 &&
    path.basename(manifest.dbArtifactFilename) === manifest.dbArtifactFilename &&
    !manifest.dbArtifactFilename.includes('..') &&
    !manifest.dbArtifactFilename.includes('\0');

  if (!dbFilenameValid) {
    issues.push('Geçersiz veritabanı yedek dosya adı (manifest dbArtifactFilename).');
  } else {
    try {
      dbArtifactPath = await assertNoSymlinkAndInsideRoot(
        path.join(realBackupDir, manifest.dbArtifactFilename),
        realBackupDir
      );
      const dbInfo = await sha256File(dbArtifactPath);
      actualDbSha256 = dbInfo.sha256;
      if (dbInfo.sha256 === manifest.dbSha256) {
        if (typeof manifest.dbSizeBytes === 'number' && dbInfo.sizeBytes !== manifest.dbSizeBytes) {
          issues.push('Veritabanı yedek dosyası (db.dump) boyutu manifest ile uyuşmuyor.');
        } else {
          dbDumpSha256Verified = true;
        }
      } else {
        issues.push('Veritabanı yedek dosyası (db.dump) SHA-256 bütünlük kontrolünden geçemedi.');
      }
    } catch (err) {
      if (err instanceof AppError && err.code === 'SYMLINK_NOT_ALLOWED') {
        issues.push('Veritabanı yedek dosyası (db.dump) sembolik bağlantı (symlink) olamaz.');
      } else {
        issues.push('Veritabanı yedek dosyası (db.dump) bulunamadı veya okunamadı.');
      }
    }
  }

  let storageFilesSha256Verified = true;
  if (!Array.isArray(manifest.storageArtifacts)) {
    storageFilesSha256Verified = false;
    issues.push('Manifest depolama dosya listesi geçersiz.');
  } else {
    if (typeof manifest.fileCount === 'number' && manifest.fileCount !== manifest.storageArtifacts.length) {
      storageFilesSha256Verified = false;
      issues.push('Manifest dosya sayısı (fileCount) depolama listesiyle uyuşmuyor.');
    }
    for (const art of manifest.storageArtifacts) {
      const rel = art.backupRelPath || `storage/${art.id}.bin`;
      try {
        assertSimpleRelativeArtifactPath(rel, 'backupRelPath');
        assertSimpleRelativeArtifactPath(art.storageKey, 'storageKey');
        const srcFile = await assertNoSymlinkAndInsideRoot(path.join(realBackupDir, rel), realBackupDir);
        const fInfo = await sha256File(srcFile);
        if (fInfo.sha256 !== art.sha256Checksum) {
          storageFilesSha256Verified = false;
          issues.push(`Depolama dosyası SHA-256 uyuşmazlığı: ${art.id}`);
        } else if (typeof art.sizeBytes !== 'number' || fInfo.sizeBytes !== art.sizeBytes) {
          storageFilesSha256Verified = false;
          issues.push(`Depolama dosyası boyutu manifest ile uyuşmuyor: ${art.id}`);
        }
      } catch (err) {
        storageFilesSha256Verified = false;
        if (err instanceof AppError && (err.code === 'INVALID_BACKUP_MANIFEST' || err.code === 'SYMLINK_NOT_ALLOWED')) {
          issues.push(err.message);
        } else {
          issues.push(`Yedek depolama dosyası eksik: ${art.id}`);
        }
      }
    }
  }

  const backupPgMajor = parsePgMajorVersion(manifest.pgVersion);
  if (backupPgMajor !== null && currentPgMajor !== null && backupPgMajor > currentPgMajor) {
    issues.push(
      `Yedek PostgreSQL ana sürümü (${backupPgMajor}) mevcut sunucudan (${currentPgMajor}) daha yeni.`
    );
  }

  if (
    manifest.latestMigrationVersion &&
    currentLatestMigration &&
    manifest.latestMigrationVersion > currentLatestMigration
  ) {
    issues.push(
      `Yedek şema sürümü (${manifest.latestMigrationVersion}) mevcut uygulama sürümünden (${currentLatestMigration}) daha yeni.`
    );
  }

  let pgRestoreTocVerified = false;
  const pgRestoreBin = await resolveBinary(
    options.pgRestoreBin ?? process.env.PG_RESTORE_BIN,
    'pg_restore'
  );
  if (!pgRestoreBin) {
    issues.push('pg_restore aracı bulunamadı.');
  } else if (dbDumpSha256Verified && manifest.backupFormat === 'pg_dump_custom') {
    try {
      await execFileAsync(pgRestoreBin, ['--list', dbArtifactPath], {
        maxBuffer: 16 * 1024 * 1024,
      });
      pgRestoreTocVerified = true;
    } catch {
      issues.push('pg_restore arşiv içindekiler tablosu (TOC) doğrulanamadı.');
    }
  }

  let sufficientDiskSpace = true;
  try {
    const stat = await fs.statfs(rootDir);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    const requiredBytes =
      (manifest.dbSizeBytes || 0) * 2 +
      (manifest.totalStorageBytes || 0) * 2 +
      32 * 1024 * 1024;
    if (freeBytes < requiredBytes) {
      sufficientDiskSpace = false;
      issues.push('Geri yükleme ve güvenlik yedeği için yeterli boş disk alanı bulunmuyor.');
    }
  } catch {
    // Ignore if statfs is unsupported on virtual filesystem
  }

  return {
    compatible: issues.length === 0,
    backupId: manifest.backupId,
    backupDir,
    backupFormat: manifest.backupFormat,
    createdAt: manifest.createdAt,
    pgVersion: manifest.pgVersion,
    latestMigrationVersion: manifest.latestMigrationVersion,
    currentSystemMigrationVersion: currentLatestMigration,
    dbSizeBytes: manifest.dbSizeBytes ?? 0,
    storageFileCount: manifest.fileCount ?? (manifest.storageArtifacts?.length ?? 0),
    totalStorageBytes: manifest.totalStorageBytes ?? 0,
    expectedDbSha256: manifest.dbSha256 ?? null,
    actualDbSha256,
    dbDumpSha256Verified,
    storageFilesSha256Verified,
    pgRestoreTocVerified,
    sufficientDiskSpace,
    issues,
  };
}

async function reconcileBackupsAndSessionAfterLiveRestore(
  targetDatabaseUrl: string,
  backupDirsToScan: string[],
  actor: AdminActor,
  capturedSession: {
    id: string;
    user_id: string;
    active_lab_id: string;
    token_hash: string;
    csrf_token_hash: string;
    ip_address: string | null;
    user_agent: string | null;
    expires_at: string;
  } | null
): Promise<{ sessionInvalidated: boolean; fallbackAdminUserId: string | null }> {
  const adminPool = createDbPool(targetDatabaseUrl, 1);
  try {
    const client = await adminPool.connect();
    try {
      await client.query('BEGIN');

      // Revoke ALL sessions restored from the historical DB snapshot so revoked/expired
      // sessions are never resurrected across a restore.
      await client.query(`UPDATE public.sessions SET revoked_at = now() WHERE revoked_at IS NULL`);

      const adminUserRes = await client.query<{ id: string }>(
        `SELECT id FROM public.users WHERE is_platform_admin = true AND is_active = true ORDER BY created_at ASC LIMIT 1`
      );
      const fallbackAdminUserId = adminUserRes.rows[0]?.id ?? null;

      // Reconcile completed backup manifests on disk back into public.backup_records
      // so the restored backup shows status='completed' (instead of mid-dump 'running')
      // and the pre-restore safety backup remains listed in public.backup_records.
      if (fallbackAdminUserId) {
        const uniqueDirs = Array.from(new Set(backupDirsToScan.map((d) => path.resolve(d))));
        for (const rootDir of uniqueDirs) {
          let realRootDir: string;
          try {
            realRootDir = await fs.realpath(rootDir);
          } catch {
            continue;
          }
          let entries: string[] = [];
          try {
            entries = await fs.readdir(realRootDir);
          } catch {
            continue;
          }
          for (const entry of entries) {
            if (!entry.startsWith('backup-') && !entry.startsWith('agro-lims-backup-')) continue;
            const folderPath = path.join(realRootDir, entry);
            try {
              const safeFolder = await assertNoSymlinkAndInsideRoot(folderPath, realRootDir);
              const safeManifestPath = await assertNoSymlinkAndInsideRoot(
                path.join(safeFolder, 'manifest.json'),
                safeFolder
              );
              const raw = await fs.readFile(safeManifestPath, 'utf8');
              const m = JSON.parse(raw) as BackupManifestV2;
              if (
                m.formatVersion !== 2 ||
                !m.backupId ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(m.backupId) ||
                !m.dbSha256
              ) {
                continue;
              }
              const dbFilename = m.dbArtifactFilename || 'db.dump';
              if (
                path.basename(dbFilename) !== dbFilename ||
                dbFilename.includes('..') ||
                dbFilename.includes('\0')
              ) {
                continue;
              }
              const dbArtPath = path.join(safeFolder, dbFilename);
              const storageArtPath = path.join(safeFolder, 'storage');
              const totalBytes = (m.dbSizeBytes || 0) + (m.totalStorageBytes || 0);
              const bType =
                m.backupFormat === 'pg_dump_custom'
                  ? 'pg_dump_and_storage'
                  : 'full_logical_and_storage';
              await client.query(
                `INSERT INTO public.backup_records (
                   id, initiated_by_user_id, backup_type, status, storage_target,
                   external_target_configured, manifest_path, db_artifact_path, storage_artifact_path,
                   sha256_checksum, size_bytes, migration_version, created_at, completed_at
                 ) VALUES ($1, $2, $3, 'completed', $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
                 ON CONFLICT (id) DO UPDATE
                   SET status = CASE WHEN public.backup_records.status = 'verified' THEN 'verified' ELSE 'completed' END,
                       manifest_path = EXCLUDED.manifest_path,
                       db_artifact_path = EXCLUDED.db_artifact_path,
                       storage_artifact_path = EXCLUDED.storage_artifact_path,
                       sha256_checksum = EXCLUDED.sha256_checksum,
                       size_bytes = EXCLUDED.size_bytes,
                       migration_version = EXCLUDED.migration_version,
                       completed_at = COALESCE(public.backup_records.completed_at, EXCLUDED.completed_at)`,
                [
                  m.backupId,
                  fallbackAdminUserId,
                  bType,
                  safeFolder,
                  Boolean(m.externalTargetConfigured),
                  safeManifestPath,
                  dbArtPath,
                  storageArtPath,
                  m.dbSha256,
                  totalBytes,
                  m.latestMigrationVersion,
                  m.createdAt || new Date().toISOString(),
                ]
              );
            } catch {
              // Ignore unreadable or unsafe folder
            }
          }
        }
      }

      // Check whether the acting admin still exists as active platform_admin & active lab member in restored DB
      const actorValidRes = await client.query<{ ok: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM public.users u
           JOIN public.labs l ON l.id = $2 AND l.is_active = true
           JOIN public.lab_memberships lm ON lm.user_id = u.id AND lm.lab_id = l.id AND lm.is_active = true
           WHERE u.id = $1 AND u.is_active = true AND u.is_platform_admin = true
         ) AS ok`,
        [actor.userId, actor.labId]
      );
      const actorStillValid = actorValidRes.rows[0]?.ok === true;
      if (!actorStillValid || !capturedSession) {
        await client.query('COMMIT');
        return { sessionInvalidated: true, fallbackAdminUserId };
      }

      // Re-activate ONLY the acting administrator's current session (deleting any prior collision by id or token_hash)
      await client.query(
        `DELETE FROM public.sessions WHERE id = $1 OR token_hash = $2`,
        [capturedSession.id, capturedSession.token_hash]
      );
      await client.query(
        `INSERT INTO public.sessions (
           id, user_id, active_lab_id, token_hash, csrf_token_hash, ip_address, user_agent, expires_at, revoked_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL)`,
        [
          capturedSession.id,
          capturedSession.user_id,
          capturedSession.active_lab_id,
          capturedSession.token_hash,
          capturedSession.csrf_token_hash,
          capturedSession.ip_address,
          capturedSession.user_agent,
          capturedSession.expires_at,
        ]
      );

      await client.query('COMMIT');
      return { sessionInvalidated: false, fallbackAdminUserId };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await adminPool.end().catch(() => undefined);
  }
}

export async function restorePlatformBackup(
  pool: DbPool,
  actor: AdminActor,
  options: {
    backupDir: string;
    backupRootDir?: string;
    targetDatabaseUrl?: string;
    targetStorageRoot?: string;
    pgRestoreBin?: string;
    pgDumpBin?: string;
    createSafetyBackup?: boolean;
    safetyBackupDir?: string;
    requireConfirmation?: boolean;
    confirmOverwrite?: boolean;
    minFreeBytes?: number;
    _simulatePostDbStorageRenameFailure?: boolean | number;
    _simulateCrashAfterDbRestore?: boolean;
    _simulateSafetyBackupVerifyFailure?: boolean;
  }
): Promise<{
  restored: boolean;
  backupId: string;
  backupFormat: 'pg_dump_custom';
  restoredFilesCount: number;
  safetyBackupId: string | null;
  sessionInvalidated?: boolean;
}> {
  const hasSimulationHook =
    options._simulatePostDbStorageRenameFailure !== undefined ||
    options._simulateCrashAfterDbRestore === true ||
    options._simulateSafetyBackupVerifyFailure === true;
  if (hasSimulationHook && process.env.NODE_ENV !== 'test') {
    throw new AppError(
      400,
      'SIMULATION_HOOKS_TEST_ONLY',
      'Geri yükleme hata simülasyon seçenekleri yalnızca test ortamında kullanılabilir.'
    );
  }

  if (options.requireConfirmation && options.confirmOverwrite !== true) {
    throw new AppError(
      400,
      'RESTORE_CONFIRMATION_REQUIRED',
      'Geri yükleme işlemi mevcut laboratuvar verilerinin üzerine yazacağı için açık kullanıcı onayı (confirmOverwrite: true) zorunludur.'
    );
  }

  const configuredStorageRoot = resolveActiveStorageRootDir(options.targetStorageRoot);
  const trackingRoot = canonicalizePathWithExistingAncestorSync(configuredStorageRoot);

  // 1. Validate manifest, symlinks, format, checksums, and disk space BEFORE touching pool/live state
  const backupDirInput = path.resolve(options.backupDir);
  const initialPkg = await validateBackupPackageOnDisk(backupDirInput, options.backupRootDir);
  let { realBackupDir, manifest, dbArtifactPath } = initialPkg;

  try {
    const stat = await fs.statfs(realBackupDir);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    const minRequired =
      options.minFreeBytes ??
      (Number(process.env.BACKUP_MIN_FREE_BYTES) > 0
        ? Number(process.env.BACKUP_MIN_FREE_BYTES)
        : (manifest.dbSizeBytes || 0) * 2 + (manifest.totalStorageBytes || 0) * 2 + 16 * 1024 * 1024);
    if (freeBytes < minRequired) {
      throw new AppError(
        507,
        'INSUFFICIENT_DISK_SPACE',
        'Geri yükleme ve güvenlik yedeği için yeterli boş disk alanı yok.'
      );
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
  }

  const opLock = await acquireBackupOperationLock(pool);
  try {
    // 2. Verify admin permission + DB version & migration compatibility
    const { currentPgMajor, currentLatestMigration } = await withAuthenticatedDbContext(
      pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (client) => {
        const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
        if (!platRes.rows[0]?.p) {
          throw new AppError(403, 'FORBIDDEN_PLATFORM_ADMIN', 'Geri yükleme işlemini yalnızca Platform Yöneticisi yapabilir.');
        }
        const verRes = await client.query<{ v: string }>(`SELECT version() AS v`);
        const pgMajor = parsePgMajorVersion(verRes.rows[0]?.v ?? null);

        const migRes = await client.query<{ version: string }>(
          `SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1`
        );
        const latestMig = migRes.rows[0]?.version ?? null;

        return { currentPgMajor: pgMajor, currentLatestMigration: latestMig };
      }
    );

    const backupPgMajor = parsePgMajorVersion(manifest.pgVersion);
    if (backupPgMajor !== null && currentPgMajor !== null && backupPgMajor > currentPgMajor) {
      throw new AppError(
        400,
        'INCOMPATIBLE_PG_VERSION',
        `Yedek PostgreSQL sürümü (${backupPgMajor}) hedef sunucudan (${currentPgMajor}) daha yeni.`
      );
    }
    if (
      manifest.latestMigrationVersion &&
      currentLatestMigration &&
      manifest.latestMigrationVersion > currentLatestMigration
    ) {
      throw new AppError(
        400,
        'INCOMPATIBLE_MIGRATION_VERSION',
        `Yedek şema sürümü (${manifest.latestMigrationVersion}) mevcut uygulamadan (${currentLatestMigration}) daha yeni.`
      );
    }

    const pgRestoreBin = await resolveBinary(options.pgRestoreBin ?? process.env.PG_RESTORE_BIN, 'pg_restore');
    if (!pgRestoreBin) {
      throw new AppError(500, 'PG_RESTORE_UNAVAILABLE', 'pg_restore aracı bulunamadı.');
    }
    await execFileAsync(pgRestoreBin, ['--list', dbArtifactPath], { maxBuffer: 16 * 1024 * 1024 });

    let capturedSession: {
      id: string;
      user_id: string;
      active_lab_id: string;
      token_hash: string;
      csrf_token_hash: string;
      ip_address: string | null;
      user_agent: string | null;
      expires_at: string;
    } | null = null;
    if (options.targetDatabaseUrl) {
      const sessPool = createDbPool(options.targetDatabaseUrl, 1);
      try {
        const sRes = await sessPool.query<{
          id: string;
          user_id: string;
          active_lab_id: string;
          token_hash: string;
          csrf_token_hash: string;
          ip_address: string | null;
          user_agent: string | null;
          expires_at: string;
        }>(
          `SELECT id, user_id, active_lab_id, token_hash, csrf_token_hash,
                  ip_address::text AS ip_address, user_agent, expires_at::text AS expires_at
           FROM public.sessions
           WHERE token_hash = $1
             AND revoked_at IS NULL
             AND expires_at > now()
           LIMIT 1`,
          [actor.sessionTokenHash]
        );
        capturedSession = sRes.rows[0] ?? null;
      } finally {
        await sessPool.end().catch(() => undefined);
      }
    }

    // 3. Pre-restore safety backup under opLock (eliminates unlocked TOCTOU gap)
    // During an active recovery lock, keep the pre-incident safetyBackupId/safetyBackupDir intact.
    const existingRecoveryState = readRestoreRecoveryStateSync(trackingRoot);
    let safetyBackupId: string | null = existingRecoveryState?.safetyBackupId ?? null;
    let safetyBackupDir: string | null = existingRecoveryState?.safetyBackupDir ?? null;
    if (options.createSafetyBackup && !existingRecoveryState) {
      const safety = await executeBackupInternal(pool, actor, 'full_pg_dump', {
        backupDir: options.safetyBackupDir,
        databaseUrl: options.targetDatabaseUrl,
        pgDumpBin: options.pgDumpBin,
        alreadyHoldingOpLock: true,
      });
      if (!safety.manifestPath) {
        throw new AppError(500, 'SAFETY_BACKUP_VERIFICATION_FAILED', 'Güvenlik yedeği manifesti oluşturulamadı.');
      }
      try {
        const safetyPkg = await validateBackupPackageOnDisk(
          path.dirname(safety.manifestPath),
          options.safetyBackupDir
        );
        await execFileAsync(pgRestoreBin, ['--list', safetyPkg.dbArtifactPath], { maxBuffer: 16 * 1024 * 1024 });
        if (options._simulateSafetyBackupVerifyFailure) {
          throw new Error('SIMULATED_SAFETY_BACKUP_VERIFY_FAILURE');
        }
      } catch (err) {
        throw new AppError(
          500,
          'SAFETY_BACKUP_VERIFICATION_FAILED',
          `Güvenlik yedeği doğrulaması başarısız olduğu için geri yükleme durduruldu: ${
            err instanceof Error ? sanitizeLogString(err.message) : String(err)
          }`
        );
      }
      safetyBackupId = safety.id;
      safetyBackupDir = path.dirname(safety.manifestPath);
    }

    // 4. Pause worker, block HTTP mutations via restoreInProgress, and acquire cross-process storage barrier
    await pauseBackgroundWorkerForMaintenance(10_000);
    restoreInProgress = true;
    let barrier: { release: () => Promise<void>; isHealthy: () => boolean } | null = null;
    const restoreOpId = randomUUID();
    const restoreStartedAt = new Date().toISOString();
    let simulatedCrash = false;
    const stagedOperations: Array<{
      stagedPath: string;
      targetPath: string;
      prevBackupPath: string | null;
      swapped: boolean;
    }> = [];

    try {
      barrier = await acquireCrossProcessStorageSnapshotBarrier(pool);

      const revalidatedPkg = await validateBackupPackageOnDisk(backupDirInput, options.backupRootDir);
      realBackupDir = revalidatedPkg.realBackupDir;
      manifest = revalidatedPkg.manifest;
      dbArtifactPath = revalidatedPkg.dbArtifactPath;
      await execFileAsync(pgRestoreBin, ['--list', dbArtifactPath], { maxBuffer: 16 * 1024 * 1024 });

      // 4A. Pre-stage all storage artifacts BEFORE running pg_restore
      const storageRoot = path.resolve(
        options.targetStorageRoot ??
          (getStorageAdapter() instanceof LocalFileStorageAdapter
            ? (getStorageAdapter() as LocalFileStorageAdapter).getRootDir()
            : path.resolve(process.cwd(), '.storage'))
      );
      await fs.mkdir(storageRoot, { recursive: true });
      const realStorageRoot = await fs.realpath(storageRoot);

      for (const art of manifest.storageArtifacts ?? []) {
        const srcFile = path.join(realBackupDir, art.backupRelPath || `storage/${art.id}.bin`);
        const targetPath = path.resolve(realStorageRoot, art.storageKey);
        if (!targetPath.startsWith(realStorageRoot + path.sep)) {
          throw new AppError(400, 'INVALID_STORAGE_KEY', `Geçersiz depolama yolu: ${art.storageKey}`);
        }
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        const realParent = await assertNoSymlinkAndInsideRoot(path.dirname(targetPath), realStorageRoot);
        const safeTargetPath = path.join(realParent, path.basename(targetPath));

        const stagedPath = `${safeTargetPath}.restore-staged-${restoreOpId}`;
        await fs.copyFile(srcFile, stagedPath);
        await fs.chmod(stagedPath, 0o600);
        const stagedCheck = await sha256File(stagedPath);
        if (stagedCheck.sha256 !== art.sha256Checksum || stagedCheck.sizeBytes !== art.sizeBytes) {
          throw new AppError(
            500,
            'RESTORE_STAGING_CHECKSUM_FAILED',
            `Ön hazırlık depolama dosyası bütünlük doğrulaması başarısız: ${art.id}`
          );
        }

        let prevBackupPath: string | null = null;
        try {
          const existingStat = await fs.lstat(safeTargetPath);
          if (existingStat.isSymbolicLink()) {
            throw new AppError(400, 'SYMLINK_NOT_ALLOWED', 'Hedef depolama konumunda sembolik bağlantıya izin verilmez.');
          }
          prevBackupPath = `${safeTargetPath}.restore-prev-${restoreOpId}`;
          await fs.copyFile(safeTargetPath, prevBackupPath);
          await fs.chmod(prevBackupPath, 0o600);
        } catch (err) {
          if (err instanceof AppError) throw err;
          prevBackupPath = null;
        }

        stagedOperations.push({
          stagedPath,
          targetPath: safeTargetPath,
          prevBackupPath,
          swapped: false,
        });
      }

      if (!opLock.isHealthy() || !barrier.isHealthy()) {
        throw new AppError(500, 'BACKUP_BARRIER_LOST', 'Geri yükleme öncesi kilit veya depolama bariyeri bağlantısı koptu.');
      }

      // 4B. Database restore inside single atomic transaction (--single-transaction --exit-on-error)
      const restoreStateBase: Omit<
        RestoreRecoveryState,
        'phase' | 'updatedAt' | 'dbRestored' | 'storageRestored'
      > = {
        schemaVersion: 1,
        restoreOpId,
        backupId: manifest.backupId,
        backupDir: realBackupDir,
        safetyBackupId,
        safetyBackupDir,
        startedAt: existingRecoveryState?.startedAt ?? restoreStartedAt,
      };

      let sessionInvalidated = false;
      if (options.targetDatabaseUrl) {
        await writeRestoreRecoveryStateAtomic(trackingRoot, {
          ...restoreStateBase,
          phase: 'db_restoring',
          updatedAt: new Date().toISOString(),
          dbRestored: false,
          storageRestored: false,
        });

        const conn = buildPgToolConnectionParams(options.targetDatabaseUrl);
        try {
          await execFileAsync(
            pgRestoreBin,
            [
              '--clean',
              '--if-exists',
              '--single-transaction',
              '--exit-on-error',
              ...conn.args,
              dbArtifactPath,
            ],
            { maxBuffer: 64 * 1024 * 1024, env: conn.env }
          );
        } catch (restoreErr) {
          const msg = sanitizeLogString(restoreErr instanceof Error ? restoreErr.message : String(restoreErr));
          if (existingRecoveryState) {
            await writeRestoreRecoveryStateAtomic(trackingRoot, {
              ...existingRecoveryState,
              updatedAt: new Date().toISOString(),
              errorCode: 'PG_RESTORE_FAILED',
              errorMessage: `Kurtarma sırasında veritabanı geri yükleme işlemi başarısız oldu: ${msg}`.slice(
                0,
                500
              ),
            }).catch(() => undefined);
          } else {
            await clearRestoreRecoveryState(trackingRoot).catch(() => undefined);
          }
          throw new AppError(
            500,
            'PG_RESTORE_FAILED',
            `Veritabanı geri yükleme işlemi başarısız oldu (tek işlem geri alındı): ${msg}`
          );
        }

        const scanDirsSet = new Set<string>([path.dirname(realBackupDir), getBackupRootDir()]);
        if (options.safetyBackupDir) {
          scanDirsSet.add(path.resolve(options.safetyBackupDir));
        }
        if (safetyBackupDir && safetyBackupDir.trim().length > 0) {
          scanDirsSet.add(path.dirname(safetyBackupDir));
        }
        const recResult = await reconcileBackupsAndSessionAfterLiveRestore(
          options.targetDatabaseUrl,
          Array.from(scanDirsSet),
          actor,
          capturedSession
        );
        sessionInvalidated = recResult.sessionInvalidated;
      }

      // Persist durable boundary BEFORE mutating storage files (detects crash between DB restore and storage swap)
      await writeRestoreRecoveryStateAtomic(trackingRoot, {
        ...restoreStateBase,
        phase: 'storage_swapping',
        updatedAt: new Date().toISOString(),
        dbRestored: Boolean(options.targetDatabaseUrl),
        storageRestored: false,
      });

      if (options._simulateCrashAfterDbRestore) {
        simulatedCrash = true;
        throw new Error('SIMULATED_CRASH_AFTER_DB_RESTORE');
      }

      // 4C. Swap pre-staged storage objects into place via same-directory atomic rename
      let restoredFilesCount = 0;
      try {
        if (options._simulatePostDbStorageRenameFailure === true) {
          throw new Error('SIMULATED_POST_DB_STORAGE_SWAP_FAILURE');
        }
        for (let swapIdx = 0; swapIdx < stagedOperations.length; swapIdx += 1) {
          if (
            typeof options._simulatePostDbStorageRenameFailure === 'number' &&
            swapIdx === options._simulatePostDbStorageRenameFailure
          ) {
            throw new Error(`SIMULATED_POST_DB_STORAGE_SWAP_FAILURE_AT_${swapIdx}`);
          }
          const op = stagedOperations[swapIdx]!;
          await fs.rename(op.stagedPath, op.targetPath);
          op.swapped = true;
          restoredFilesCount += 1;
        }
      } catch (storageErr) {
        for (const op of stagedOperations) {
          if (op.swapped && op.prevBackupPath) {
            await fs.rename(op.prevBackupPath, op.targetPath).catch(() => undefined);
          } else if (op.swapped && !op.prevBackupPath) {
            await fs.unlink(op.targetPath).catch(() => undefined);
          }
        }
        const failureTimestamp = new Date().toISOString();
        const storageErrMsg = sanitizeLogString(
          storageErr instanceof Error ? storageErr.message : String(storageErr)
        );
        await writeRestoreRecoveryStateAtomic(trackingRoot, {
          ...restoreStateBase,
          phase: 'recovery_required',
          updatedAt: failureTimestamp,
          failedAt: failureTimestamp,
          failedPhase: 'storage_swap',
          errorCode: 'RESTORE_STORAGE_PARTIAL_FAILURE',
          errorMessage: `PostgreSQL geri yüklendi ancak dosya deposu değişimi başarısız oldu: ${storageErrMsg}`.slice(
            0,
            500
          ),
          dbRestored: Boolean(options.targetDatabaseUrl),
          storageRestored: false,
        }).catch(() => undefined);

        await recordSystemLog(pool, {
          level: 'fatal',
          module: 'ops.backup',
          action: 'restore_partial_failure',
          userId: actor.userId,
          labId: actor.labId,
          errorCode: 'RESTORE_STORAGE_PARTIAL_FAILURE',
          message: `PostgreSQL geri yüklendi ancak dosya deposu değişimi başarısız oldu: ${storageErrMsg}`,
          metadata: {
            backupId: manifest.backupId,
            safetyBackupId,
            dbRestored: Boolean(options.targetDatabaseUrl),
            storageRestored: false,
          },
        }).catch(() => undefined);

        throw new AppError(
          500,
          'RESTORE_STORAGE_PARTIAL_FAILURE',
          `Veritabanı seçilen yedeğe döndürüldü ancak dosya deposu geri yüklemesi sırasında hata oluştu (veritabanı ve dosya sistemi arasında tekil atomik işlem bulunmamaktadır). Otomatik oluşturulan güvenlik yedeği (${safetyBackupId ?? 'yok'}) ile tam geri yükleme tekrar çalıştırılabilir.`
        );
      }

      await clearRestoreRecoveryState(trackingRoot);

      if (!sessionInvalidated) {
        await withAuthenticatedDbContext(
          pool,
          { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
          async (client) => {
            await recordAuditEvent(client, {
              labId: actor.labId,
              actorUserId: actor.userId,
              eventType: 'ops.backup_restored',
              entityType: 'backup_record',
              entityId: manifest.backupId,
              ipAddress: actor.ipAddress,
              metadata: {
                backupFormat: manifest.backupFormat,
                restoredFilesCount,
                safetyBackupId,
              },
            });
          }
        );
      }

      return {
        restored: true,
        backupId: manifest.backupId,
        backupFormat: 'pg_dump_custom',
        restoredFilesCount,
        safetyBackupId,
        sessionInvalidated,
      };
    } finally {
      if (!simulatedCrash) {
        for (const op of stagedOperations) {
          await fs.unlink(op.stagedPath).catch(() => undefined);
          if (op.prevBackupPath) {
            await fs.unlink(op.prevBackupPath).catch(() => undefined);
          }
        }
      }
      restoreInProgress = false;
      if (barrier) {
        await barrier.release();
      }
      resumeBackgroundWorkerAfterMaintenance();
      notifyBackupOpWaitersIfIdle();
    }
  } finally {
    await opLock.release();
  }
}

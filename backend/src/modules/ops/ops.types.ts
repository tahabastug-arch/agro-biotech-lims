export type StorageProvider = 'local_fs' | 's3_compatible';

export type StoredFileEntityType =
  | 'project'
  | 'laboratory_activity'
  | 'sample'
  | 'experiment'
  | 'eln_entry'
  | 'protocol'
  | 'plant_material'
  | 'analysis'
  | 'quality_event'
  | 'controlled_document'
  | 'worklist'
  | 'dataset'
  | 'analytical_run'
  | 'instrument_import'
  | 'scheduled_report'
  | 'molecular_plasmid'
  | 'molecular_construct'
  | 'system'
  | 'other';

export type RetentionPolicy = 'standard' | 'regulatory_long_term' | 'temporary';
export type StoredFileStatus = 'active' | 'archived' | 'retention_flagged';

export interface StoredFileItem {
  id: string;
  labId: string;
  ownerUserId: string;
  ownerName: string;
  uploadedByUserId: string;
  uploadedByName: string;
  entityType: StoredFileEntityType;
  entityId: string | null;
  originalFilename: string;
  mimeType: string;
  detectedMimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  storageProvider: StorageProvider;
  currentVersion: number;
  retentionPolicy: RetentionPolicy;
  retentionUntil: string | null;
  status: StoredFileStatus;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredFileVersionItem {
  id: string;
  fileId: string;
  versionNumber: number;
  originalFilename: string;
  mimeType: string;
  detectedMimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  uploadedByUserId: string;
  uploadedByName: string;
  notes: string | null;
  createdAt: string;
}

export type BackgroundJobType =
  | 'csv_export'
  | 'csv_import'
  | 'report_generation'
  | 'file_integrity_check'
  | 'expired_invitations_cleanup'
  | 'notification_dispatch'
  | 'retention_policy_check'
  | 'webhook_delivery'
  | 'scheduled_job';

export type BackgroundJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface BackgroundJobItem {
  id: string;
  labId: string | null;
  createdByUserId: string;
  createdByName: string;
  jobType: BackgroundJobType;
  status: BackgroundJobStatus;
  progressPercent: number;
  progressMessage: string | null;
  idempotencyKey: string | null;
  attemptCount: number;
  maxAttempts: number;
  timeoutMs: number;
  startedAt: string | null;
  completedAt: string | null;
  nextRunAt: string;
  errorCode: string | null;
  errorMessage: string | null;
  resultSummary: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackgroundJobEventItem {
  id: string;
  jobId: string;
  labId: string | null;
  eventType: string;
  previousStatus: string | null;
  newStatus: string | null;
  attemptNumber: number;
  message: string | null;
  createdAt: string;
}

export type SystemLogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface SystemLogItem {
  id: string;
  labId: string | null;
  userId: string | null;
  requestId: string | null;
  level: SystemLogLevel;
  module: string;
  action: string;
  errorCode: string | null;
  durationMs: number | null;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface BackupRecordItem {
  id: string;
  initiatedByUserId: string;
  initiatedByName: string;
  backupType: 'full_logical_and_storage' | 'pg_dump_and_storage' | 'storage_only';
  status: 'running' | 'completed' | 'failed' | 'verified';
  storageTarget: string;
  externalTargetConfigured: boolean;
  manifestPath: string | null;
  dbArtifactPath: string | null;
  storageArtifactPath: string | null;
  sha256Checksum: string | null;
  sizeBytes: number | null;
  migrationVersion: string | null;
  verifiedAt: string | null;
  verifiedDbName: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface BackupRestorePreflightReport {
  compatible: boolean;
  backupId: string;
  backupDir: string;
  backupFormat: string;
  createdAt: string | null;
  pgVersion: string | null;
  latestMigrationVersion: string | null;
  currentSystemMigrationVersion: string | null;
  dbSizeBytes: number;
  storageFileCount: number;
  totalStorageBytes: number;
  expectedDbSha256: string | null;
  actualDbSha256: string | null;
  dbDumpSha256Verified: boolean;
  storageFilesSha256Verified: boolean;
  pgRestoreTocVerified: boolean;
  sufficientDiskSpace: boolean;
  issues: string[];
}

export interface SystemDiagnosticsReport {
  timestamp: string;
  liveness: { status: 'alive'; uptimeSeconds: number; nodeVersion: string; pid: number };
  readiness: {
    status: 'ready' | 'degraded';
    databaseConnected: boolean;
    migrationsAppliedCount: number;
    latestMigrationVersion: string | null;
    storageWritable: boolean;
    recoveryRequired?: boolean;
  };
  storage: {
    provider: StorageProvider;
    rootConfigured: boolean;
    writable: boolean;
    s3Configured: boolean;
    diskFreeBytes: number | null;
    diskTotalBytes: number | null;
    activeFileCount: number;
    totalStoredBytes: number;
  };
  worker: {
    running: boolean;
    pollIntervalMs: number;
    pendingJobs: number;
    runningJobs: number;
    failedJobs24h: number;
    recentSucceededJobs: Array<{ id: string; jobType: string; completedAt: string | null }>;
    recentFailedJobs: Array<{ id: string; jobType: string; errorCode: string | null; errorMessage: string | null; updatedAt: string }>;
  };
  httpMetrics: {
    totalRequests: number;
    error4xxCount: number;
    error5xxCount: number;
    errorRate5xxPct: number;
    avgResponseTimeMs: number;
    p95ResponseTimeMs: number;
  };
  dbPool: {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
  };
  backup: {
    pgDumpAvailable: boolean;
    pgRestoreAvailable: boolean;
    externalTargetConfigured: boolean;
    latestBackup: BackupRecordItem | null;
  };
}

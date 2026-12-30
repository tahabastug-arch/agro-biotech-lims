import React, { useCallback, useEffect, useState } from 'react';
import {
  archiveOpsFileApi,
  cancelOpsJobApi,
  createOpsBackupApi,
  enqueueOpsJobApi,
  fetchOpsBackupsApi,
  fetchOpsDiagnosticsApi,
  fetchOpsFilesApi,
  fetchOpsFileVersionsApi,
  fetchOpsJobEventsApi,
  fetchOpsJobsApi,
  fetchOpsLogsApi,
  preflightOpsBackupRestoreApi,
  restoreOpsBackupApi,
  retryOpsJobApi,
  runNextOpsJobApi,
  uploadOpsFileApi,
  verifyOpsBackupApi,
} from '../api/client.js';
import type {
  AdminCapabilities,
  BackgroundJobEventItem,
  BackgroundJobItem,
  BackgroundJobType,
  BackupRecordItem,
  BackupRestorePreflightReport,
  BackupRestoreResult,
  StoredFileItem,
  StoredFileVersionItem,
  SystemDiagnosticsReport,
  SystemLogItem,
} from '../types/api.js';
import { LicenseAndUpdatePanel } from './LicenseAndUpdatePanel.js';
import { useI18n } from '../i18n/index.js';
import type { trOpsIntegrations } from '../i18n/locales/tr/opsIntegrations.js';

interface OpsSectionProps {
  caps: AdminCapabilities | null;
}

type OpsIntegrationsKey = keyof typeof trOpsIntegrations;

type OpsSubTab =
  | 'health'
  | 'jobs'
  | 'job_history'
  | 'storage'
  | 'backups'
  | 'license'
  | 'logs'
  | 'diagnostics';

const OPS_TABS: Array<[OpsSubTab, OpsIntegrationsKey]> = [
  ['health', 'ops.tab.health'],
  ['jobs', 'ops.tab.jobs'],
  ['job_history', 'ops.tab.jobHistory'],
  ['storage', 'ops.tab.storage'],
  ['backups', 'ops.tab.backups'],
  ['license', 'ops.tab.license'],
  ['logs', 'ops.tab.logs'],
  ['diagnostics', 'ops.tab.diagnostics'],
];

const JOB_TYPE_KEYS: Record<BackgroundJobType, OpsIntegrationsKey> = {
  r_analysis_execution: 'ops.jobType.r_analysis_execution',
  csv_export: 'ops.jobType.csv_export',
  csv_import: 'ops.jobType.csv_import',
  report_generation: 'ops.jobType.report_generation',
  file_integrity_check: 'ops.jobType.file_integrity_check',
  expired_invitations_cleanup: 'ops.jobType.expired_invitations_cleanup',
  notification_dispatch: 'ops.jobType.notification_dispatch',
  retention_policy_check: 'ops.jobType.retention_policy_check',
};

const JOB_STATUS_KEYS: Record<string, OpsIntegrationsKey> = {
  pending: 'ops.jobStatus.pending',
  running: 'ops.jobStatus.running',
  completed: 'ops.jobStatus.completed',
  failed: 'ops.jobStatus.failed',
  cancelled: 'ops.jobStatus.cancelled',
};

const FILE_STATUS_KEYS: Record<StoredFileItem['status'], OpsIntegrationsKey> = {
  active: 'ops.storage.status.active',
  archived: 'ops.storage.status.archived',
  retention_flagged: 'ops.storage.status.retention_flagged',
};

const BACKUP_STATUS_KEYS: Record<BackupRecordItem['status'], OpsIntegrationsKey> = {
  running: 'ops.backups.status.running',
  completed: 'ops.backups.status.completed',
  failed: 'ops.backups.status.failed',
  verified: 'ops.backups.status.verified',
};

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function OpsSection({ caps }: OpsSectionProps): React.JSX.Element {
  const { t, formatDate, formatNumber } = useI18n();
  const [opsTab, setOpsTab] = useState<OpsSubTab>('health');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [diag, setDiag] = useState<SystemDiagnosticsReport | null>(null);
  const [jobs, setJobs] = useState<BackgroundJobItem[]>([]);
  const [jobEvents, setJobEvents] = useState<BackgroundJobEventItem[]>([]);
  const [files, setFiles] = useState<StoredFileItem[]>([]);
  const [selectedFileVersions, setSelectedFileVersions] = useState<StoredFileVersionItem[]>([]);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [backups, setBackups] = useState<BackupRecordItem[]>([]);
  const [backupRootDir, setBackupRootDir] = useState<string | null>(null);
  const [creatingBackup, setCreatingBackup] = useState(false);

  // Controlled multi-step restore workflow state
  const [restoreTarget, setRestoreTarget] = useState<BackupRecordItem | null>(null);
  const [restoreStep, setRestoreStep] = useState<'preflight' | 'confirm' | 'result'>('preflight');
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightReport, setPreflightReport] = useState<BackupRestorePreflightReport | null>(null);
  const [confirmOverwriteChecked, setConfirmOverwriteChecked] = useState(false);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [restoreResult, setRestoreResult] = useState<BackupRestoreResult | null>(null);

  const [logs, setLogs] = useState<SystemLogItem[]>([]);
  const [logLevelFilter, setLogLevelFilter] = useState<'' | 'info' | 'warn' | 'error' | 'fatal'>('');
  const [newJobType, setNewJobType] = useState<BackgroundJobType>('file_integrity_check');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (opsTab === 'health' || opsTab === 'diagnostics') {
        const d = await fetchOpsDiagnosticsApi();
        setDiag(d);
      } else if (opsTab === 'jobs') {
        const res = await fetchOpsJobsApi();
        setJobs(res.items);
      } else if (opsTab === 'job_history') {
        const res = await fetchOpsJobEventsApi();
        setJobEvents(res.items);
      } else if (opsTab === 'storage') {
        const res = await fetchOpsFilesApi();
        setFiles(res.items);
      } else if (opsTab === 'backups') {
        if (caps?.isPlatformAdmin) {
          const res = await fetchOpsBackupsApi();
          setBackups(res.items);
          setBackupRootDir(res.backupRootDir ?? null);
        }
      } else if (opsTab === 'logs') {
        const res = await fetchOpsLogsApi(logLevelFilter ? { level: logLevelFilter } : undefined);
        setLogs(res.items);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ops.error.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [opsTab, caps?.isPlatformAdmin, logLevelFilter, t]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]!);
      }
      const base64 = btoa(binary);
      await uploadOpsFileApi({
        filename: file.name,
        mimeType: file.type || 'text/plain',
        contentBase64: base64,
        entityType: 'system',
        retentionPolicy: 'standard',
      });
      setNotice(t('ops.notice.fileUploaded', { filename: file.name }));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ops.error.fileUploadFailed'));
    } finally {
      e.target.value = '';
    }
  };

  const resolveJobTypeLabel = (jobType: string): string => {
    const key = JOB_TYPE_KEYS[jobType as BackgroundJobType];
    return key ? t(key) : jobType;
  };

  const resolveJobStatusLabel = (status: string | null | undefined): string => {
    if (!status) return '—';
    const key = JOB_STATUS_KEYS[status];
    return key ? t(key) : status;
  };

  return (
    <div className="section-stack">
      <div className="ui-tab-strip">
        {OPS_TABS.map(([key, labelKey]) => (
          <button
            key={key}
            type="button"
            className={`ui-tab-pill ${opsTab === key ? 'active' : ''}`}
            onClick={() => setOpsTab(key)}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>

      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="ui-notice-success">{notice}</div>}
      {loading && <p className="muted-text">{t('ops.loading')}</p>}

      {opsTab === 'health' && diag && (
        <div className="section-stack">
          <div className="ui-metrics-grid">
            <div className="metric-card">
              <div className="metric-label">{t('ops.health.livenessLabel')}</div>
              <div className="metric-value metric-value-sm">
                {diag.liveness.status === 'alive'
                  ? t('ops.health.statusAlive')
                  : t('ops.health.statusStopped')}
              </div>
              <div className="small-text muted-text tabular-nums">
                {t('ops.health.uptimeSeconds', { seconds: formatNumber(diag.liveness.uptimeSeconds) })}
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('ops.health.readinessLabel')}</div>
              <div className="metric-value metric-value-sm">
                {diag.readiness.status === 'ready'
                  ? t('ops.health.statusReady')
                  : t('ops.health.statusDegraded')}
              </div>
              <div className="small-text muted-text">
                {t('ops.health.dbLabel')}{' '}
                {diag.readiness.databaseConnected
                  ? t('ops.health.dbConnected')
                  : t('ops.health.dbDisconnected')}{' '}
                · {t('ops.health.migrationLabel')}{' '}
                <span className="mono-code">{diag.readiness.latestMigrationVersion || '—'}</span>
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('ops.health.storageLabel')}</div>
              <div className="metric-value metric-value-sm">
                {diag.storage.writable
                  ? t('ops.health.storageWritable')
                  : t('ops.health.storageReadOnly')}
              </div>
              <div className="small-text muted-text tabular-nums">
                {t('ops.health.activeFilesSummary', {
                  count: formatNumber(diag.storage.activeFileCount),
                  size: formatBytes(diag.storage.totalStoredBytes),
                })}
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('ops.health.queueLabel')}</div>
              <div className="metric-value metric-value-sm">
                {diag.worker.running ? t('ops.health.workerActive') : t('ops.health.workerIdle')}
              </div>
              <div className="small-text muted-text tabular-nums">
                {t('ops.health.pendingJobs', { count: formatNumber(diag.worker.pendingJobs) })}
              </div>
            </div>
          </div>

          <div className="ui-detail-grid-2">
            <div className="card ui-card-stack">
              <h4 className="ui-card-title">{t('ops.health.recentSucceededTitle')}</h4>
              {diag.worker.recentSucceededJobs.length === 0 ? (
                <p className="muted-text small-text">{t('ops.health.recentSucceededEmpty')}</p>
              ) : (
                diag.worker.recentSucceededJobs.map((j) => (
                  <div key={j.id} className="ui-feed-row">
                    <strong>{resolveJobTypeLabel(j.jobType)}</strong> ·{' '}
                    <span className="tabular-nums">
                      {j.completedAt ? formatDate(j.completedAt, DATE_TIME_OPTIONS) : '—'}
                    </span>
                  </div>
                ))
              )}
            </div>
            <div className="card ui-card-stack">
              <h4 className="ui-card-title">{t('ops.health.recentFailedTitle')}</h4>
              {diag.worker.recentFailedJobs.length === 0 ? (
                <p className="muted-text small-text">{t('ops.health.recentFailedEmpty')}</p>
              ) : (
                diag.worker.recentFailedJobs.map((j) => (
                  <div key={j.id} className="ui-feed-row ui-feed-row-danger">
                    <strong>{resolveJobTypeLabel(j.jobType)}</strong> (
                    {j.errorCode || t('ops.health.errorFallbackCode')}): {j.errorMessage}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {opsTab === 'jobs' && (
        <div className="ops-subpanel-stack">
          <div className="ops-toolbar-row">
            <select value={newJobType} onChange={(e) => setNewJobType(e.target.value as BackgroundJobType)}>
              <option value="file_integrity_check">{t('ops.jobType.file_integrity_check')}</option>
              <option value="expired_invitations_cleanup">
                {t('ops.jobType.expired_invitations_cleanup')}
              </option>
              <option value="retention_policy_check">
                {t('ops.jobType.retention_policy_check')}
              </option>
              <option value="report_generation">{t('ops.jobs.optionReportGeneration')}</option>
            </select>
            <button
              type="button"
              className="btn-primary"
              onClick={async () => {
                await enqueueOpsJobApi({ jobType: newJobType });
                setNotice(t('ops.jobs.enqueuedNotice'));
                await loadData();
              }}
            >
              {t('ops.jobs.enqueueBtn')}
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                const res = await runNextOpsJobApi();
                setNotice(
                  res.processed
                    ? t('ops.jobs.processedNotice', { status: resolveJobStatusLabel(res.status) })
                    : t('ops.jobs.queueEmptyNotice')
                );
                await loadData();
              }}
            >
              {t('ops.jobs.runNextBtn')}
            </button>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('ops.jobs.table.jobType')}</th>
                  <th>{t('ops.jobs.table.status')}</th>
                  <th className="col-numeric">{t('ops.jobs.table.progress')}</th>
                  <th className="col-numeric">{t('ops.jobs.table.attempts')}</th>
                  <th>{t('ops.jobs.table.createdBy')}</th>
                  <th>{t('ops.jobs.table.infoError')}</th>
                  <th className="col-actions">{t('ops.jobs.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td>{resolveJobTypeLabel(j.jobType)}</td>
                    <td>{resolveJobStatusLabel(j.status)}</td>
                    <td className="col-numeric">{t('ops.jobs.progressPct', { percent: j.progressPercent })}</td>
                    <td className="col-numeric">{j.attemptCount} / {j.maxAttempts}</td>
                    <td>{j.createdByName}</td>
                    <td className="ops-job-info-cell">{j.errorMessage || j.progressMessage || '—'}</td>
                    <td className="col-actions">
                      <div className="ops-job-actions">
                        {(j.status === 'pending' || j.status === 'failed') && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={async () => {
                              await cancelOpsJobApi(j.id);
                              setNotice(t('ops.jobs.cancelledNotice'));
                              await loadData();
                            }}
                          >
                            {t('ops.jobs.cancelBtn')}
                          </button>
                        )}
                        {(j.status === 'failed' || j.status === 'cancelled') && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={async () => {
                              await retryOpsJobApi(j.id);
                              setNotice(t('ops.jobs.retriedNotice'));
                              await loadData();
                            }}
                          >
                            {t('ops.jobs.retryBtn')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {opsTab === 'job_history' && (
        <table className="data-table">
          <thead>
            <tr>
              <th>{t('ops.jobHistory.table.time')}</th>
              <th>{t('ops.jobHistory.table.jobId')}</th>
              <th>{t('ops.jobHistory.table.event')}</th>
              <th>{t('ops.jobHistory.table.statusTransition')}</th>
              <th>{t('ops.jobHistory.table.attempt')}</th>
              <th>{t('ops.jobHistory.table.message')}</th>
            </tr>
          </thead>
          <tbody>
            {jobEvents.map((ev) => (
              <tr key={ev.id}>
                <td>{formatDate(ev.createdAt, DATE_TIME_OPTIONS)}</td>
                <td><code>{ev.jobId.slice(0, 8)}</code></td>
                <td>{ev.eventType}</td>
                <td>
                  {resolveJobStatusLabel(ev.previousStatus)} → {resolveJobStatusLabel(ev.newStatus)}
                </td>
                <td>{ev.attemptNumber}</td>
                <td>{ev.message || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {opsTab === 'storage' && (
        <div className="section-stack">
          <div className="ui-action-row">
            <label className="btn-primary ui-file-label">
              {t('ops.storage.uploadBtn')}
              <input type="file" className="sr-only-input" onChange={handleFileUpload} />
            </label>
            <span className="small-text muted-text">
              {t('ops.storage.allowedHint')}
            </span>
          </div>

          <div className="table-responsive">
            <table className="data-table data-table-dense">
              <thead>
                <tr>
                  <th>{t('ops.storage.table.filename')}</th>
                  <th>{t('ops.storage.table.typeSize')}</th>
                  <th className="text-right">{t('ops.storage.table.version')}</th>
                  <th>{t('ops.storage.table.sha256')}</th>
                  <th>{t('ops.storage.table.status')}</th>
                  <th>{t('ops.storage.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => {
                  const fileStatusKey = FILE_STATUS_KEYS[f.status];
                  return (
                    <tr key={f.id}>
                      <td>{f.originalFilename}</td>
                      <td className="tabular-nums">
                        {f.detectedMimeType} ({formatBytes(f.sizeBytes)})
                      </td>
                      <td className="text-right tabular-nums">v{f.currentVersion}</td>
                      <td>
                        <code className="mono-code">{f.sha256Checksum.slice(0, 12)}…</code>
                      </td>
                      <td>{fileStatusKey ? t(fileStatusKey) : f.status}</td>
                      <td>
                        <div className="ui-action-row">
                          <a className="btn-secondary btn-sm" href={`/ops/files/${encodeURIComponent(f.id)}/download`}>
                            {t('ops.storage.downloadBtn')}
                          </a>
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={async () => {
                              const res = await fetchOpsFileVersionsApi(f.id);
                              setSelectedFileId(f.id);
                              setSelectedFileVersions(res.items);
                            }}
                          >
                            {t('ops.storage.versionsBtn')}
                          </button>
                          {f.status !== 'archived' && (
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={async () => {
                                await archiveOpsFileApi(f.id);
                                setNotice(t('ops.storage.archivedNotice'));
                                await loadData();
                              }}
                            >
                              {t('ops.storage.archiveBtn')}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {selectedFileId && (
            <div className="card ui-card-stack">
              <h4 className="ui-card-title">
                {t('ops.storage.versionsTitlePrefix')} (
                <span className="mono-code">{selectedFileId.slice(0, 8)}</span>)
              </h4>
              {selectedFileVersions.map((v) => (
                <div key={v.id} className="ui-feed-row">
                  <strong>v{v.versionNumber}</strong> · {v.originalFilename} (
                  <span className="tabular-nums">{formatBytes(v.sizeBytes)}</span>) · SHA-256:{' '}
                  <code className="mono-code">{v.sha256Checksum.slice(0, 12)}</code> ·{' '}
                  {v.uploadedByName}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {opsTab === 'backups' && (
        <div className="section-stack" data-testid="ops-backups-panel">
          {!caps?.isPlatformAdmin ? (
            <div className="error-banner">
              {t('ops.backups.platformAdminOnly')}
            </div>
          ) : (
            <>
              <div className="ui-subtle-panel ui-toolbar-row">
                <div className="ui-card-stack">
                  <strong>{t('ops.backups.title')}</strong>
                  <span className="small-text muted-text">
                    {t('ops.backups.descPrefix')}
                    <code>pg_dump --format=custom</code>
                    {t('ops.backups.descSuffix')}
                  </span>
                  {backupRootDir && (
                    <span className="small-text muted-text">
                      {t('ops.backups.rootDirLabel')}{' '}
                      <code className="mono-code" data-testid="backup-root-dir">
                        {backupRootDir}
                      </code>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={creatingBackup}
                  onClick={async () => {
                    setError(null);
                    setNotice(null);
                    setCreatingBackup(true);
                    try {
                      const res = await createOpsBackupApi();
                      setNotice(
                        t('ops.backups.createdNotice', {
                          id: res.backup.id.slice(0, 8),
                          size: formatBytes(res.backup.sizeBytes),
                        })
                      );
                      await loadData();
                    } catch (err) {
                      setError(
                        err instanceof Error ? err.message : t('ops.backups.createFailed')
                      );
                    } finally {
                      setCreatingBackup(false);
                    }
                  }}
                >
                  {creatingBackup ? t('ops.backups.creatingBtn') : t('ops.backups.createBtn')}
                </button>
              </div>

              {restoreTarget && (
                <div
                  className="card ui-card-stack ui-accent-frame"
                  data-testid="controlled-restore-modal"
                >
                  <div className="ui-toolbar-row">
                    <h4 className="ui-card-title">
                      {t('ops.backups.restore.titlePrefix')}{' '}
                      <code className="mono-code">{restoreTarget.id.slice(0, 8)}</code>
                    </h4>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={restoringBackup}
                      onClick={() => {
                        setRestoreTarget(null);
                        setPreflightReport(null);
                        setRestoreResult(null);
                        setConfirmOverwriteChecked(false);
                        setConfirmPhrase('');
                      }}
                    >
                      {t('ops.backups.restore.closeBtn')}
                    </button>
                  </div>

                  {restoreStep === 'preflight' && (
                    <div className="ui-card-stack" data-testid="restore-step-preflight">
                      <div>
                        <strong>{t('ops.backups.restore.step1Title')}</strong>
                        <p className="section-desc">
                          {t('ops.backups.restore.step1Desc')}
                        </p>
                      </div>

                      {preflightLoading && (
                        <p className="muted-text">
                          {t('ops.backups.restore.preflightLoading')}
                        </p>
                      )}

                      {preflightReport && (
                        <div
                          className={
                            preflightReport.compatible
                              ? 'ui-notice-success ui-card-stack'
                              : 'ui-notice-danger ui-card-stack'
                          }
                        >
                          <div>
                            <strong>{t('ops.backups.restore.compatibilityLabel')}</strong>{' '}
                            {preflightReport.compatible
                              ? t('ops.backups.restore.compatibleReady')
                              : t('ops.backups.restore.incompatible')}
                          </div>
                          <div>
                            <strong>{t('ops.backups.restore.backupFormatLabel')}</strong>{' '}
                            <code className="mono-code">{preflightReport.backupFormat}</code> ·{' '}
                            <strong>{t('ops.backups.restore.dateLabel')}</strong>{' '}
                            <span className="tabular-nums">
                              {preflightReport.createdAt
                                ? formatDate(preflightReport.createdAt, DATE_TIME_OPTIONS)
                                : '—'}
                            </span>
                          </div>
                          <div>
                            <strong>{t('ops.backups.restore.pgSchemaVersionLabel')}</strong>{' '}
                            {preflightReport.pgVersion || '—'} ·{' '}
                            {t('ops.backups.restore.backupMigrationLabel')}{' '}
                            <code className="mono-code">
                              {preflightReport.latestMigrationVersion || '—'}
                            </code>{' '}
                            ({t('ops.backups.restore.currentSystemLabel')}{' '}
                            <code className="mono-code">
                              {preflightReport.currentSystemMigrationVersion || '—'}
                            </code>
                            )
                          </div>
                          <div>
                            <strong>{t('ops.backups.restore.dbSha256Label')}</strong>{' '}
                            {preflightReport.dbDumpSha256Verified
                              ? t('ops.backups.restore.verified')
                              : t('ops.backups.restore.failed')}{' '}
                            (
                            <span className="tabular-nums">
                              {formatBytes(preflightReport.dbSizeBytes)}
                            </span>
                            ) · <strong>{t('ops.backups.restore.pgRestoreTocLabel')}</strong>{' '}
                            {preflightReport.pgRestoreTocVerified
                              ? t('ops.backups.restore.verified')
                              : t('ops.backups.restore.failed')}
                          </div>
                          <div>
                            <strong>{t('ops.backups.restore.storageSha256Label')}</strong>{' '}
                            {preflightReport.storageFilesSha256Verified
                              ? t('ops.backups.restore.verified')
                              : t('ops.backups.restore.failed')}{' '}
                            (
                            <span className="tabular-nums">
                              {t('ops.backups.restore.storageFilesCount', {
                                count: formatNumber(preflightReport.storageFileCount),
                                size: formatBytes(preflightReport.totalStorageBytes),
                              })}
                            </span>
                            ) · <strong>{t('ops.backups.restore.diskSpaceLabel')}</strong>{' '}
                            {preflightReport.sufficientDiskSpace
                              ? t('ops.backups.restore.diskSpaceSufficient')
                              : t('ops.backups.restore.diskSpaceInsufficient')}
                          </div>
                          <div>
                            <strong>{t('ops.backups.restore.backupDirLabel')}</strong>{' '}
                            <code className="mono-code">{preflightReport.backupDir}</code>
                          </div>

                          {preflightReport.issues.length > 0 && (
                            <div className="text-danger">
                              <strong>{t('ops.backups.restore.issuesLabel')}</strong>
                              <ul className="summary-artifact-list">
                                {preflightReport.issues.map((iss, idx) => (
                                  <li key={idx}>{iss}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="ui-action-row-end">
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={!preflightReport?.compatible || preflightLoading}
                          onClick={() => {
                            setConfirmOverwriteChecked(false);
                            setConfirmPhrase('');
                            setRestoreStep('confirm');
                          }}
                        >
                          {t('ops.backups.restore.nextStepBtn')}
                        </button>
                      </div>
                    </div>
                  )}

                  {restoreStep === 'confirm' && preflightReport && (
                    <div className="ui-card-stack" data-testid="restore-step-confirm">
                      <div className="ui-notice-warning">
                        <strong>{t('ops.backups.restore.step2Title')}</strong>
                        <p>
                          {t('ops.backups.restore.step2BodyPrefix')}{' '}
                          <strong>
                            {preflightReport.createdAt
                              ? formatDate(preflightReport.createdAt, DATE_TIME_OPTIONS)
                              : restoreTarget.createdAt}
                          </strong>
                          {t('ops.backups.restore.step2BodyMid')}{' '}
                          <strong>{t('ops.backups.restore.safetyBackupStrong')}</strong>{' '}
                          {t('ops.backups.restore.step2BodySuffix')}
                        </p>
                      </div>

                      <label className="filter-checkbox-label">
                        <input
                          type="checkbox"
                          checked={confirmOverwriteChecked}
                          onChange={(e) => setConfirmOverwriteChecked(e.target.checked)}
                        />
                        <span>{t('ops.backups.restore.checkboxLabel')}</span>
                      </label>

                      <div className="form-group">
                        <label htmlFor="restore-confirm-phrase-input">
                          {t('ops.backups.restore.confirmPromptPrefix')}{' '}
                          <strong>{t('ops.backups.restore.confirmPhrase')}</strong>{' '}
                          {t('ops.backups.restore.confirmPromptSuffix')}
                        </label>
                        <input
                          id="restore-confirm-phrase-input"
                          type="text"
                          value={confirmPhrase}
                          onChange={(e) => setConfirmPhrase(e.target.value)}
                          placeholder={t('ops.backups.restore.confirmPhrase')}
                        />
                      </div>

                      <div className="ui-toolbar-row">
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={restoringBackup}
                          onClick={() => setRestoreStep('preflight')}
                        >
                          {t('ops.backups.restore.backToPreflightBtn')}
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={
                            restoringBackup ||
                            !confirmOverwriteChecked ||
                            confirmPhrase.trim().toUpperCase() !==
                              t('ops.backups.restore.confirmPhrase').toUpperCase()
                          }
                          onClick={async () => {
                            setError(null);
                            setNotice(null);
                            setRestoringBackup(true);
                            try {
                              const res = await restoreOpsBackupApi(restoreTarget.id, {
                                confirmOverwrite: true,
                                createSafetyBackup: true,
                              });
                              setRestoreResult(res);
                              setRestoreStep('result');
                              setNotice(
                                t('ops.backups.restore.successNotice', {
                                  backupId: res.backupId.slice(0, 8),
                                  safetyBackupId: res.safetyBackupId?.slice(0, 8) || '—',
                                })
                              );
                              if (!res.sessionInvalidated) {
                                await loadData();
                              }
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : t('ops.backups.restore.failedError')
                              );
                            } finally {
                              setRestoringBackup(false);
                            }
                          }}
                        >
                          {restoringBackup
                            ? t('ops.backups.restore.executingBtn')
                            : t('ops.backups.restore.executeBtn')}
                        </button>
                      </div>
                    </div>
                  )}

                  {restoreStep === 'result' && restoreResult && (
                    <div className="ui-notice-success ui-card-stack" data-testid="restore-step-result">
                      <strong>{t('ops.backups.restore.step3Title')}</strong>
                      <div>
                        <strong>{t('ops.backups.restore.restoredBackupIdLabel')}</strong>{' '}
                        <code className="mono-code">{restoreResult.backupId}</code>
                      </div>
                      <div>
                        <strong>{t('ops.backups.restore.safetyBackupIdLabel')}</strong>{' '}
                        <code className="mono-code">{restoreResult.safetyBackupId ?? '—'}</code>
                      </div>
                      <div>
                        <strong>{t('ops.backups.restore.restoredFilesCountLabel')}</strong>{' '}
                        <span className="tabular-nums">
                          {formatNumber(restoreResult.restoredFilesCount)}
                        </span>
                      </div>
                      <div>
                        <strong>{t('ops.backups.restore.sessionStatusLabel')}</strong>{' '}
                        {restoreResult.sessionInvalidated
                          ? t('ops.backups.restore.sessionInvalidated')
                          : t('ops.backups.restore.sessionVerified')}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="table-responsive">
                <table className="data-table data-table-dense">
                  <thead>
                    <tr>
                      <th>{t('ops.backups.table.date')}</th>
                      <th>{t('ops.backups.table.typeFormat')}</th>
                      <th>{t('ops.backups.table.status')}</th>
                      <th>{t('ops.backups.table.migration')}</th>
                      <th>{t('ops.backups.table.sizeSha256')}</th>
                      <th>{t('ops.backups.table.locationError')}</th>
                      <th>{t('ops.backups.table.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backups.map((b) => {
                      const isFullPgDump = b.backupType === 'pg_dump_and_storage';
                      const canRestore =
                        isFullPgDump && (b.status === 'completed' || b.status === 'verified');
                      const backupStatusKey = BACKUP_STATUS_KEYS[b.status];
                      return (
                        <tr key={b.id}>
                          <td className="tabular-nums">
                            {formatDate(b.createdAt, DATE_TIME_OPTIONS)}
                          </td>
                          <td>
                            {isFullPgDump ? (
                              <span className="text-accent">
                                {t('ops.backups.typeFullPgDump')}
                              </span>
                            ) : (
                              <span className="muted-text">
                                {t('ops.backups.typeLimitedMetadata', {
                                  backupType: b.backupType,
                                })}
                              </span>
                            )}
                          </td>
                          <td>
                            <strong>{backupStatusKey ? t(backupStatusKey) : b.status}</strong>
                            {b.verifiedAt && (
                              <div className="small-text text-success tabular-nums">
                                {t('ops.backups.verifiedAt', {
                                  time: formatDate(b.verifiedAt, TIME_OPTIONS),
                                })}
                              </div>
                            )}
                          </td>
                          <td>
                            <code className="mono-code">{b.migrationVersion || '—'}</code>
                          </td>
                          <td className="tabular-nums">
                            {formatBytes(b.sizeBytes)} ·{' '}
                            <code className="mono-code">{b.sha256Checksum?.slice(0, 12) || '—'}</code>
                          </td>
                          <td className="small-text ui-break-cell">
                            {b.status === 'failed' && b.errorMessage ? (
                              <span className="text-danger">
                                {t('ops.backups.errorPrefix', { message: b.errorMessage })}
                              </span>
                            ) : (
                              <code className="mono-code">
                                {b.storageTarget || b.manifestPath || '—'}
                              </code>
                            )}
                          </td>
                          <td>
                            <div className="ui-action-row">
                              {b.status !== 'failed' && (
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  onClick={async () => {
                                    setError(null);
                                    setNotice(null);
                                    try {
                                      const v = await verifyOpsBackupApi(b.id);
                                      setNotice(
                                        v.ok
                                          ? t('ops.backups.verifySuccessNotice', {
                                              count: formatNumber(v.storageFilesChecked),
                                            })
                                          : t('ops.backups.verifyFailedNotice')
                                      );
                                      await loadData();
                                    } catch (err) {
                                      setError(
                                        err instanceof Error
                                          ? err.message
                                          : t('ops.backups.verifyError')
                                      );
                                    }
                                  }}
                                >
                                  {t('ops.backups.verifyBtn')}
                                </button>
                              )}
                              {canRestore && (
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  onClick={async () => {
                                    setError(null);
                                    setNotice(null);
                                    setRestoreTarget(b);
                                    setRestoreStep('preflight');
                                    setPreflightReport(null);
                                    setRestoreResult(null);
                                    setPreflightLoading(true);
                                    try {
                                      const rep = await preflightOpsBackupRestoreApi(b.id);
                                      setPreflightReport(rep);
                                    } catch (err) {
                                      setError(
                                        err instanceof Error
                                          ? err.message
                                          : t('ops.backups.preflightError')
                                      );
                                    } finally {
                                      setPreflightLoading(false);
                                    }
                                  }}
                                >
                                  {t('ops.backups.restoreBtn')}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {opsTab === 'license' && (
        <LicenseAndUpdatePanel
          isPlatformAdmin={Boolean(caps?.isPlatformAdmin)}
          onNavigateToBackups={() => setOpsTab('backups')}
        />
      )}

      {opsTab === 'logs' && (
        <div className="ops-logs-stack">
          <div className="ops-toolbar-row">
            <select value={logLevelFilter} onChange={(e) => setLogLevelFilter(e.target.value as '' | 'info' | 'warn' | 'error' | 'fatal')}>
              <option value="">{t('ops.logs.allLevels')}</option>
              <option value="info">{t('ops.logs.level.info')}</option>
              <option value="warn">{t('ops.logs.level.warn')}</option>
              <option value="error">{t('ops.logs.level.error')}</option>
              <option value="fatal">{t('ops.logs.level.fatal')}</option>
            </select>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('ops.logs.table.time')}</th>
                  <th>{t('ops.logs.table.level')}</th>
                  <th>{t('ops.logs.table.moduleAction')}</th>
                  <th>{t('ops.logs.table.errorCode')}</th>
                  <th>{t('ops.logs.table.message')}</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="mono-code">{formatDate(l.createdAt, DATE_TIME_OPTIONS)}</td>
                    <td><strong>{l.level.toUpperCase()}</strong></td>
                    <td>{l.module} / {l.action}</td>
                    <td className="mono-code">{l.errorCode || '—'}</td>
                    <td className="ops-job-info-cell">{l.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {opsTab === 'diagnostics' && diag && (
        <div className="card ops-diagnostics-card">
          <h4 className="ops-diagnostics-title">{t('ops.diagnostics.title')}</h4>
          <div>
            <strong>{t('ops.diagnostics.nodePidLabel')}</strong> {diag.liveness.nodeVersion}{' '}
            {t('ops.diagnostics.pidValue', { pid: diag.liveness.pid })}
          </div>
          <div>
            <strong>{t('ops.diagnostics.postgresLabel')}</strong>{' '}
            {diag.readiness.databaseConnected
              ? t('ops.diagnostics.dbConnected')
              : t('ops.diagnostics.dbNotConnected')}{' '}
            ·{' '}
            {t('ops.diagnostics.migrationsApplied', {
              count: formatNumber(diag.readiness.migrationsAppliedCount),
              latest: diag.readiness.latestMigrationVersion || '—',
            })}
          </div>
          <div>
            <strong>{t('ops.diagnostics.storageProviderLabel')}</strong> {diag.storage.provider} ·{' '}
            {t('ops.diagnostics.s3ConfiguredLabel')}{' '}
            {diag.storage.s3Configured
              ? t('ops.diagnostics.yes')
              : t('ops.diagnostics.noLocalStorage')}{' '}
            · {t('ops.diagnostics.freeDisk', { size: formatBytes(diag.storage.diskFreeBytes) })}
          </div>
          <div>
            <strong>{t('ops.diagnostics.pgDumpLabel')}</strong>{' '}
            {diag.backup.pgDumpAvailable
              ? t('ops.diagnostics.pgDumpAvailable')
              : t('ops.diagnostics.pgDumpUnavailable')}{' '}
            · {t('ops.diagnostics.externalTargetLabel')}{' '}
            {diag.backup.externalTargetConfigured
              ? t('ops.diagnostics.configured')
              : t('ops.diagnostics.notConfigured')}
          </div>
        </div>
      )}
    </div>
  );
}

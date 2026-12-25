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

interface OpsSectionProps {
  caps: AdminCapabilities | null;
}

type OpsSubTab =
  | 'health'
  | 'jobs'
  | 'job_history'
  | 'storage'
  | 'backups'
  | 'license'
  | 'logs'
  | 'diagnostics';

const JOB_TYPE_LABELS: Record<BackgroundJobType, string> = {
  r_analysis_execution: 'R İstatistiksel Analiz',
  csv_export: 'CSV Dışa Aktarma',
  csv_import: 'CSV İçe Aktarma',
  report_generation: 'Rapor Üretimi',
  file_integrity_check: 'Dosya Bütünlük Kontrolü',
  expired_invitations_cleanup: 'Süresi Dolan Davet Temizliği',
  notification_dispatch: 'Bildirim Dağıtımı',
  retention_policy_check: 'Saklama Politikası Kontrolü',
};

const JOB_STATUS_LABELS: Record<string, string> = {
  pending: 'Bekliyor',
  running: 'Çalışıyor',
  completed: 'Tamamlandı',
  failed: 'Başarısız',
  cancelled: 'İptal Edildi',
};

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function OpsSection({ caps }: OpsSectionProps): React.JSX.Element {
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
      setError(err instanceof Error ? err.message : 'Operasyon verileri yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [opsTab, caps?.isPlatformAdmin, logLevelFilter]);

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
      setNotice(`Dosya güvenli depolamaya yüklendi: ${file.name}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dosya yüklenemedi.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="section-stack">
      <div className="ui-action-row">
        {(
          [
            ['health', 'Sistem Sağlığı'],
            ['jobs', 'Arka Plan Görevleri'],
            ['job_history', 'Görev Geçmişi'],
            ['storage', 'Dosya Depolama'],
            ['backups', 'Yedekleme Geçmişi'],
            ['license', 'Sürüm & Lisans'],
            ['logs', 'Sistem Logları'],
            ['diagnostics', 'Tanılama'],
          ] as Array<[OpsSubTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`module-tab-btn ${opsTab === key ? 'active' : ''}`}
            onClick={() => setOpsTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="ui-notice-success">{notice}</div>}
      {loading && <p className="muted-text">Yükleniyor...</p>}

      {opsTab === 'health' && diag && (
        <div className="section-stack">
          <div className="ui-metrics-grid">
            <div className="metric-card">
              <div className="metric-label">Canlılık (Liveness)</div>
              <div className="metric-value metric-value-sm">
                {diag.liveness.status === 'alive' ? 'Çalışıyor' : 'Durdu'}
              </div>
              <div className="small-text muted-text tabular-nums">
                Çalışma Süresi: {diag.liveness.uptimeSeconds} sn
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Hazırlık (Readiness)</div>
              <div className="metric-value metric-value-sm">
                {diag.readiness.status === 'ready' ? 'Hazır' : 'Kısıtlı'}
              </div>
              <div className="small-text muted-text">
                DB: {diag.readiness.databaseConnected ? 'Bağlı' : 'Yok'} · Migration:{' '}
                <span className="mono-code">{diag.readiness.latestMigrationVersion || '—'}</span>
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Dosya Depolama</div>
              <div className="metric-value metric-value-sm">
                {diag.storage.writable ? 'Yazılabilir' : 'Salt Okunur'}
              </div>
              <div className="small-text muted-text tabular-nums">
                {diag.storage.activeFileCount} dosya ({formatBytes(diag.storage.totalStoredBytes)})
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">İş Kuyruğu</div>
              <div className="metric-value metric-value-sm">
                {diag.worker.running ? 'İşleyici Aktif' : 'Beklemede'}
              </div>
              <div className="small-text muted-text tabular-nums">
                Bekleyen: {diag.worker.pendingJobs}
              </div>
            </div>
          </div>

          <div className="ui-detail-grid-2">
            <div className="card ui-card-stack">
              <h4 className="ui-card-title">Son Başarılı Görevler</h4>
              {diag.worker.recentSucceededJobs.length === 0 ? (
                <p className="muted-text small-text">Henüz tamamlanan görev yok.</p>
              ) : (
                diag.worker.recentSucceededJobs.map((j) => (
                  <div key={j.id} className="ui-feed-row">
                    <strong>{JOB_TYPE_LABELS[j.jobType as BackgroundJobType] || j.jobType}</strong> ·{' '}
                    <span className="tabular-nums">
                      {j.completedAt ? new Date(j.completedAt).toLocaleString('tr-TR') : '—'}
                    </span>
                  </div>
                ))
              )}
            </div>
            <div className="card ui-card-stack">
              <h4 className="ui-card-title">Son Başarısız Görevler</h4>
              {diag.worker.recentFailedJobs.length === 0 ? (
                <p className="muted-text small-text">Son 24 saatte başarısız görev yok.</p>
              ) : (
                diag.worker.recentFailedJobs.map((j) => (
                  <div key={j.id} className="ui-feed-row ui-feed-row-danger">
                    <strong>{j.jobType}</strong> ({j.errorCode || 'HATA'}): {j.errorMessage}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {opsTab === 'jobs' && (
        <div style={{ display: 'grid', gap: '0.9rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <select value={newJobType} onChange={(e) => setNewJobType(e.target.value as BackgroundJobType)}>
              <option value="file_integrity_check">Dosya Bütünlük Kontrolü</option>
              <option value="expired_invitations_cleanup">Süresi Dolan Davet Temizliği</option>
              <option value="retention_policy_check">Saklama Politikası Kontrolü</option>
              <option value="report_generation">Sistem Raporu Üretimi</option>
            </select>
            <button
              type="button"
              className="btn-primary"
              onClick={async () => {
                await enqueueOpsJobApi({ jobType: newJobType });
                setNotice('Görev kuyruğa eklendi.');
                await loadData();
              }}
            >
              Görevi Kuyruğa Ekle
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                const res = await runNextOpsJobApi();
                setNotice(res.processed ? `Görev işlendi (${res.status}).` : 'Kuyrukta bekleyen görev yok.');
                await loadData();
              }}
            >
              Sıradaki Görevi Çalıştır
            </button>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Görev Türü</th>
                <th>Durum</th>
                <th>İlerleme</th>
                <th>Deneme</th>
                <th>Başlatan</th>
                <th>Hata / Bilgi</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td>{JOB_TYPE_LABELS[j.jobType] || j.jobType}</td>
                  <td>{JOB_STATUS_LABELS[j.status] || j.status}</td>
                  <td>%{j.progressPercent}</td>
                  <td>{j.attemptCount} / {j.maxAttempts}</td>
                  <td>{j.createdByName}</td>
                  <td style={{ fontSize: '0.82rem' }}>{j.errorMessage || j.progressMessage || '—'}</td>
                  <td style={{ display: 'flex', gap: '0.35rem' }}>
                    {(j.status === 'pending' || j.status === 'failed') && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await cancelOpsJobApi(j.id);
                          setNotice('Görev iptal edildi.');
                          await loadData();
                        }}
                      >
                        İptal
                      </button>
                    )}
                    {(j.status === 'failed' || j.status === 'cancelled') && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await retryOpsJobApi(j.id);
                          setNotice('Görev yeniden kuyruğa alındı.');
                          await loadData();
                        }}
                      >
                        Yeniden Dene
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {opsTab === 'job_history' && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Zaman</th>
              <th>Görev ID</th>
              <th>Olay</th>
              <th>Durum Geçişi</th>
              <th>Deneme</th>
              <th>Açıklama</th>
            </tr>
          </thead>
          <tbody>
            {jobEvents.map((ev) => (
              <tr key={ev.id}>
                <td>{new Date(ev.createdAt).toLocaleString('tr-TR')}</td>
                <td><code>{ev.jobId.slice(0, 8)}</code></td>
                <td>{ev.eventType}</td>
                <td>{ev.previousStatus || '—'} → {ev.newStatus || '—'}</td>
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
              Güvenli Dosya Yükle
              <input type="file" className="sr-only-input" onChange={handleFileUpload} />
            </label>
            <span className="small-text muted-text">
              Yalnızca izin verilen türler (PDF, PNG, JPEG, CSV, JSON, XLSX, TXT, R) ve azami 25 MB.
            </span>
          </div>

          <div className="table-responsive">
            <table className="data-table data-table-dense">
              <thead>
                <tr>
                  <th>Dosya Adı</th>
                  <th>Tür / Boyut</th>
                  <th className="text-right">Sürüm</th>
                  <th>SHA-256</th>
                  <th>Durum</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.id}>
                    <td>{f.originalFilename}</td>
                    <td className="tabular-nums">
                      {f.detectedMimeType} ({formatBytes(f.sizeBytes)})
                    </td>
                    <td className="text-right tabular-nums">v{f.currentVersion}</td>
                    <td>
                      <code className="mono-code">{f.sha256Checksum.slice(0, 12)}…</code>
                    </td>
                    <td>{f.status}</td>
                    <td>
                      <div className="ui-action-row">
                        <a className="btn-secondary btn-sm" href={`/ops/files/${encodeURIComponent(f.id)}/download`}>
                          İndir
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
                          Sürümler
                        </button>
                        {f.status !== 'archived' && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={async () => {
                              await archiveOpsFileApi(f.id);
                              setNotice('Dosya arşivlendi.');
                              await loadData();
                            }}
                          >
                            Arşivle
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {selectedFileId && (
            <div className="card ui-card-stack">
              <h4 className="ui-card-title">
                Dosya Sürüm Geçmişi (<span className="mono-code">{selectedFileId.slice(0, 8)}</span>)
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
              Yedekleme yönetimi yalnızca Platform Yöneticisi tarafından kullanılabilir.
            </div>
          ) : (
            <>
              <div className="ui-subtle-panel ui-toolbar-row">
                <div className="ui-card-stack">
                  <strong>Tam Veritabanı ve Dosya Deposu Yedekleme Yönetimi</strong>
                  <span className="small-text muted-text">
                    Her tam yedek, PostgreSQL 16 (<code>pg_dump --format=custom</code>) ve tüm aktif
                    laboratuvar dosyalarının SHA-256 doğrulamalı tutarlı paketini oluşturur.
                  </span>
                  {backupRootDir && (
                    <span className="small-text muted-text">
                      Yerel Yedekleme Dizini:{' '}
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
                        `Tam platform yedeği başarıyla oluşturuldu (${res.backup.id.slice(0, 8)} · ${formatBytes(res.backup.sizeBytes)}).`
                      );
                      await loadData();
                    } catch (err) {
                      setError(
                        err instanceof Error ? err.message : 'Yedekleme işlemi sırasında hata oluştu.'
                      );
                    } finally {
                      setCreatingBackup(false);
                    }
                  }}
                >
                  {creatingBackup ? 'Tam Yedek Alınıyor...' : 'Yeni Tam Yedek Al'}
                </button>
              </div>

              {restoreTarget && (
                <div
                  className="card ui-card-stack ui-accent-frame"
                  data-testid="controlled-restore-modal"
                >
                  <div className="ui-toolbar-row">
                    <h4 className="ui-card-title">
                      Kontrollü Yedekten Geri Yükleme İş Akışı —{' '}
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
                      Kapat
                    </button>
                  </div>

                  {restoreStep === 'preflight' && (
                    <div className="ui-card-stack" data-testid="restore-step-preflight">
                      <div>
                        <strong>Adım 1 / 3: Yedek Paketi Ön Doğrulaması (Preflight)</strong>
                        <p className="section-desc">
                          Geri yükleme başlatılmadan önce manifest, SHA-256 dosya bütünlüğü, PostgreSQL
                          ve şema sürümü uyumluluğu ile boş disk alanı kontrol edilir.
                        </p>
                      </div>

                      {preflightLoading && (
                        <p className="muted-text">
                          Yedek paketi bütünlüğü ve uyumluluğu doğrulanıyor...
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
                            <strong>Uyumluluk Durumu:</strong>{' '}
                            {preflightReport.compatible
                              ? 'Uyumlu ve Geri Yüklemeye Hazır'
                              : 'Uyumsuz / Doğrulama Hatası'}
                          </div>
                          <div>
                            <strong>Yedek Formatı:</strong>{' '}
                            <code className="mono-code">{preflightReport.backupFormat}</code> ·{' '}
                            <strong>Tarih:</strong>{' '}
                            <span className="tabular-nums">
                              {preflightReport.createdAt
                                ? new Date(preflightReport.createdAt).toLocaleString('tr-TR')
                                : '—'}
                            </span>
                          </div>
                          <div>
                            <strong>PostgreSQL / Şema Sürümü:</strong> {preflightReport.pgVersion || '—'} ·{' '}
                            Yedek Migration:{' '}
                            <code className="mono-code">
                              {preflightReport.latestMigrationVersion || '—'}
                            </code>{' '}
                            (Mevcut Sistem:{' '}
                            <code className="mono-code">
                              {preflightReport.currentSystemMigrationVersion || '—'}
                            </code>
                            )
                          </div>
                          <div>
                            <strong>Veritabanı SHA-256:</strong>{' '}
                            {preflightReport.dbDumpSha256Verified ? 'Doğrulandı' : 'Başarısız'} (
                            <span className="tabular-nums">
                              {formatBytes(preflightReport.dbSizeBytes)}
                            </span>
                            ) · <strong>pg_restore TOC:</strong>{' '}
                            {preflightReport.pgRestoreTocVerified ? 'Doğrulandı' : 'Başarısız'}
                          </div>
                          <div>
                            <strong>Dosya Deposu SHA-256:</strong>{' '}
                            {preflightReport.storageFilesSha256Verified ? 'Doğrulandı' : 'Başarısız'} (
                            <span className="tabular-nums">
                              {preflightReport.storageFileCount} dosya ·{' '}
                              {formatBytes(preflightReport.totalStorageBytes)}
                            </span>
                            ) · <strong>Disk Alanı:</strong>{' '}
                            {preflightReport.sufficientDiskSpace ? 'Yeterli' : 'Yetersiz'}
                          </div>
                          <div>
                            <strong>Yedek Dizini:</strong>{' '}
                            <code className="mono-code">{preflightReport.backupDir}</code>
                          </div>

                          {preflightReport.issues.length > 0 && (
                            <div className="text-danger">
                              <strong>Tespit Edilen Engeller:</strong>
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
                          Etki ve Onay Adımına Geç →
                        </button>
                      </div>
                    </div>
                  )}

                  {restoreStep === 'confirm' && preflightReport && (
                    <div className="ui-card-stack" data-testid="restore-step-confirm">
                      <div className="ui-notice-warning">
                        <strong>Adım 2 / 3: Kritik Veri Değişimi Uyarısı ve Güvenlik Yedeği</strong>
                        <p>
                          Bu işlem mevcut laboratuvar veritabanını ve dosya deposunu{' '}
                          <strong>
                            {preflightReport.createdAt
                              ? new Date(preflightReport.createdAt).toLocaleString('tr-TR')
                              : restoreTarget.createdAt}
                          </strong>{' '}
                          tarihli yedek durumuna döndürecektir. İşlem başlamadan önce mevcut durumun
                          otomatik bir <strong>Güvenlik Yedeği (Pre-Restore Safety Backup)</strong>{' '}
                          alınacaktır; güvenlik yedeği başarısız olursa mevcut verilerinize dokunulmadan
                          işlem iptal edilir.
                        </p>
                      </div>

                      <label className="filter-checkbox-label">
                        <input
                          type="checkbox"
                          checked={confirmOverwriteChecked}
                          onChange={(e) => setConfirmOverwriteChecked(e.target.checked)}
                        />
                        <span>
                          Mevcut laboratuvar verilerinin seçilen yedek ile değiştirileceğini ve işlem
                          öncesinde otomatik güvenlik yedeği alınacağını onaylıyorum.
                        </span>
                      </label>

                      <div className="form-group">
                        <label htmlFor="restore-confirm-phrase-input">
                          İşlemi onaylamak için kutuya <strong>GERİ YÜKLE</strong> yazınız:
                        </label>
                        <input
                          id="restore-confirm-phrase-input"
                          type="text"
                          value={confirmPhrase}
                          onChange={(e) => setConfirmPhrase(e.target.value)}
                          placeholder="GERİ YÜKLE"
                        />
                      </div>

                      <div className="ui-toolbar-row">
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={restoringBackup}
                          onClick={() => setRestoreStep('preflight')}
                        >
                          ← Ön Doğrulamaya Dön
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={
                            restoringBackup ||
                            !confirmOverwriteChecked ||
                            confirmPhrase.trim().toUpperCase() !== 'GERİ YÜKLE'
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
                                `Yedek başarıyla geri yüklendi (${res.backupId.slice(0, 8)}). Güvenlik yedeği: ${res.safetyBackupId?.slice(0, 8) || '—'}`
                              );
                              if (!res.sessionInvalidated) {
                                await loadData();
                              }
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Yedekten geri yükleme sırasında hata oluştu.'
                              );
                            } finally {
                              setRestoringBackup(false);
                            }
                          }}
                        >
                          {restoringBackup
                            ? 'Güvenlik Yedeği Alınıyor ve Geri Yükleniyor...'
                            : 'Güvenlik Yedeği Al ve Geri Yüklemeyi Başlat'}
                        </button>
                      </div>
                    </div>
                  )}

                  {restoreStep === 'result' && restoreResult && (
                    <div className="ui-notice-success ui-card-stack" data-testid="restore-step-result">
                      <strong>Adım 3 / 3: Geri Yükleme Tamamlandı ve Doğrulandı</strong>
                      <div>
                        <strong>Geri Yüklenen Yedek ID:</strong>{' '}
                        <code className="mono-code">{restoreResult.backupId}</code>
                      </div>
                      <div>
                        <strong>Oluşturulan Otomatik Güvenlik Yedeği ID:</strong>{' '}
                        <code className="mono-code">{restoreResult.safetyBackupId ?? '—'}</code>
                      </div>
                      <div>
                        <strong>Geri Yüklenen Dosya Sayısı:</strong>{' '}
                        <span className="tabular-nums">{restoreResult.restoredFilesCount}</span>
                      </div>
                      <div>
                        <strong>Oturum Durumu:</strong>{' '}
                        {restoreResult.sessionInvalidated
                          ? 'Geri yüklenen yedek farklı bir kullanıcı/oturum durumuna ait olduğu için yeniden oturum açmanız gerekmektedir.'
                          : 'Yönetici oturumu ve veritabanı bütünlüğü doğrulandı.'}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="table-responsive">
                <table className="data-table data-table-dense">
                  <thead>
                    <tr>
                      <th>Tarih</th>
                      <th>Tür / Format</th>
                      <th>Durum</th>
                      <th>Migration</th>
                      <th>Boyut / SHA-256</th>
                      <th>Konum / Hata</th>
                      <th>İşlemler</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backups.map((b) => {
                      const isFullPgDump = b.backupType === 'pg_dump_and_storage';
                      const canRestore =
                        isFullPgDump && (b.status === 'completed' || b.status === 'verified');
                      return (
                        <tr key={b.id}>
                          <td className="tabular-nums">
                            {new Date(b.createdAt).toLocaleString('tr-TR')}
                          </td>
                          <td>
                            {isFullPgDump ? (
                              <span className="text-accent">Tam Yedek (pg_dump_custom)</span>
                            ) : (
                              <span className="muted-text">
                                Kısıtlı Metadata Dışa Aktarımı ({b.backupType})
                              </span>
                            )}
                          </td>
                          <td>
                            <strong>{b.status}</strong>
                            {b.verifiedAt && (
                              <div className="small-text text-success tabular-nums">
                                Doğrulandı: {new Date(b.verifiedAt).toLocaleTimeString('tr-TR')}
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
                              <span className="text-danger">Hata: {b.errorMessage}</span>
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
                                          ? `Yedek bütünlüğü doğrulandı (${v.storageFilesChecked} dosya, SHA-256 eşleşti).`
                                          : 'Yedek bütünlüğü doğrulaması başarısız!'
                                      );
                                      await loadData();
                                    } catch (err) {
                                      setError(
                                        err instanceof Error
                                          ? err.message
                                          : 'Yedek doğrulaması başarısız.'
                                      );
                                    }
                                  }}
                                >
                                  Bütünlüğü Doğrula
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
                                          : 'Geri yükleme ön doğrulaması yapılamadı.'
                                      );
                                    } finally {
                                      setPreflightLoading(false);
                                    }
                                  }}
                                >
                                  Yedekten Geri Yükle...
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
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <select value={logLevelFilter} onChange={(e) => setLogLevelFilter(e.target.value as '' | 'info' | 'warn' | 'error' | 'fatal')}>
              <option value="">Tüm Seviyeler</option>
              <option value="info">Info</option>
              <option value="warn">Warn</option>
              <option value="error">Error</option>
              <option value="fatal">Fatal</option>
            </select>
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>Zaman</th>
                <th>Seviye</th>
                <th>Modül / İşlem</th>
                <th>Hata Kodu</th>
                <th>Mesaj</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td>{new Date(l.createdAt).toLocaleString('tr-TR')}</td>
                  <td><strong>{l.level.toUpperCase()}</strong></td>
                  <td>{l.module} / {l.action}</td>
                  <td>{l.errorCode || '—'}</td>
                  <td>{l.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {opsTab === 'diagnostics' && diag && (
        <div className="card" style={{ padding: '1rem', display: 'grid', gap: '0.6rem', fontSize: '0.9rem' }}>
          <h4 style={{ margin: 0 }}>Sistem Tanılama Özeti (Hassas Veriler Maskelenmiştir)</h4>
          <div><strong>Node.js / PID:</strong> {diag.liveness.nodeVersion} (PID: {diag.liveness.pid})</div>
          <div><strong>PostgreSQL:</strong> {diag.readiness.databaseConnected ? 'Bağlı' : 'Bağlantı Yok'} · Uygulanan Migration: {diag.readiness.migrationsAppliedCount} (Son: {diag.readiness.latestMigrationVersion})</div>
          <div><strong>Depolama Sağlayıcı:</strong> {diag.storage.provider} · S3 Yapılandırıldı mı: {diag.storage.s3Configured ? 'Evet' : 'Hayır (Yerel Depolama)'} · Boş Disk: {formatBytes(diag.storage.diskFreeBytes)}</div>
          <div><strong>pg_dump / pg_restore:</strong> {diag.backup.pgDumpAvailable ? 'Mevcut' : 'Kurulu değil (Mantıksal yedek modu aktif)'} · Harici Yedek Hedefi: {diag.backup.externalTargetConfigured ? 'Yapılandırıldı' : 'Yapılandırılmadı'}</div>
        </div>
      )}
    </div>
  );
}

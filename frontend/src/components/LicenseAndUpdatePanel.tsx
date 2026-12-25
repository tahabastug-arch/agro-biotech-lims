import React, { useCallback, useEffect, useState } from 'react';
import {
  createOpsBackupApi,
  getLegalNotices,
  getLicenseStatus,
} from '../api/client.js';
import type {
  DesktopOfflineUpdateReport,
  LegalNoticesPayload,
  OpenSourceLicenseInfo,
} from '../types/api.js';

export interface LicenseAndUpdatePanelProps {
  isPlatformAdmin: boolean;
  onNavigateToBackups?: () => void;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function LicenseAndUpdatePanel({
  isPlatformAdmin,
  onNavigateToBackups,
}: LicenseAndUpdatePanelProps): React.JSX.Element {
  const [licenseInfo, setLicenseInfo] = useState<OpenSourceLicenseInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [verifyingUpdate, setVerifyingUpdate] = useState(false);
  const [updateReport, setUpdateReport] = useState<DesktopOfflineUpdateReport | null>(null);
  const [creatingBackup, setCreatingBackup] = useState(false);

  const [legalOpen, setLegalOpen] = useState(false);
  const [legalTab, setLegalTab] = useState<'license' | 'notices'>('license');
  const [legalData, setLegalData] = useState<LegalNoticesPayload | null>(null);
  const [legalLoading, setLegalLoading] = useState(false);
  const [legalError, setLegalError] = useState<string | null>(null);

  const desktopBridge =
    typeof window !== 'undefined' ? window.agroDesktop : undefined;
  const hasDesktopUpdateVerifier = typeof desktopBridge?.verifyOfflineUpdate === 'function';

  const loadInfo = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const info = await getLicenseStatus();
      setLicenseInfo(info);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sürüm ve lisans bilgisi alınamadı.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const handleDesktopVerifyUpdate = async () => {
    if (!desktopBridge?.verifyOfflineUpdate) return;
    setVerifyingUpdate(true);
    setError(null);
    setNotice(null);
    try {
      const report = await desktopBridge.verifyOfflineUpdate();
      if (report.canceled) {
        return;
      }
      setUpdateReport(report);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Çevrimdışı güncelleme doğrulaması başarısız oldu.'
      );
    } finally {
      setVerifyingUpdate(false);
    }
  };

  const handlePreUpdateBackup = async () => {
    setCreatingBackup(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createOpsBackupApi();
      setNotice(
        `Güncelleme öncesi tam yedek başarıyla alındı (${res.backup.id.slice(0, 8)} · ${formatBytes(res.backup.sizeBytes)}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Güncelleme öncesi yedekleme başarısız oldu.');
    } finally {
      setCreatingBackup(false);
    }
  };

  const loadLegalNotices = useCallback(async () => {
    setLegalLoading(true);
    setLegalError(null);
    try {
      const payload = await getLegalNotices();
      setLegalData(payload);
    } catch (err) {
      setLegalError(
        err instanceof Error ? err.message : 'Açık kaynak lisansı ve üçüncü taraf bildirimleri yüklenemedi.'
      );
    } finally {
      setLegalLoading(false);
    }
  }, []);

  const handleToggleLegalSection = () => {
    const nextOpen = !legalOpen;
    setLegalOpen(nextOpen);
    if (nextOpen && !legalData && !legalLoading) {
      void loadLegalNotices();
    }
  };

  const activeLegalDoc = legalData
    ? legalTab === 'license'
      ? {
          filename: 'LICENSE',
          mimeType: 'text/plain;charset=utf-8',
          content: legalData.licenseText,
          downloadLabel: 'LICENSE İndir',
        }
      : {
          filename: 'THIRD_PARTY_NOTICES.txt',
          mimeType: 'text/plain;charset=utf-8',
          content: legalData.thirdPartyNoticesText,
          downloadLabel: 'THIRD_PARTY_NOTICES.txt İndir',
        }
    : null;

  const handleDownloadActiveLegalDoc = () => {
    if (!activeLegalDoc || typeof document === 'undefined' || typeof Blob === 'undefined') return;
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const blob = new Blob([activeLegalDoc.content], { type: activeLegalDoc.mimeType });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = activeLegalDoc.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  };

  return (
    <div className="section-stack" data-testid="license-and-update-panel">
      {error && (
        <div className="error-banner" role="alert" data-testid="license-error-banner">
          {error}
        </div>
      )}
      {notice && (
        <div className="ui-notice-success" data-testid="license-notice-banner">
          {notice}
        </div>
      )}

      {/* 1. Sürüm ve Açık Kaynak Lisansı Özeti */}
      <div className="card ui-card-stack" data-testid="open-source-license-card">
        <div className="ui-toolbar-row">
          <div>
            <h3 className="ui-card-title">Sürüm, Güncelleme ve Açık Kaynak Lisansı</h3>
            <p className="section-desc">
              Agro-Biotech LIMS, yerel-öncelikli ve koşulsuz sınırsız bir açık kaynak laboratuvar
              bilgi yönetim sistemidir.
            </p>
          </div>
          <div className="ui-action-row">
            <span data-testid="oss-license-badge" className="badge badge-success">
              GNU AGPL-3.0
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={loading}
              onClick={() => void loadInfo()}
            >
              Yenile
            </button>
          </div>
        </div>

        {loading && !licenseInfo && <p className="muted-text">Sürüm bilgisi yükleniyor...</p>}

        <div className="ui-metrics-grid">
          <div className="metric-card">
            <div className="metric-label">Uygulama Sürümü</div>
            <div className="metric-value metric-value-sm mono-code" data-testid="app-version-value">
              {licenseInfo?.version ?? '—'}
            </div>
            <div className="small-text muted-text">
              Sıfır R bağımlılığı · Yerel PostgreSQL / Docker
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">Açık Kaynak Lisansı</div>
            <div className="metric-value metric-value-sm">
              {licenseInfo?.licenseName ?? 'GNU Affero General Public License v3.0'}
            </div>
            <div className="small-text muted-text">
              SPDX: <code className="mono-code">{licenseInfo?.license ?? 'AGPL-3.0-only'}</code> ·{' '}
              {licenseInfo?.copyright ?? 'Copyright (C) 2026 Taha Baştuğ'}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">Özellik Kapsamı</div>
            <div className="metric-value metric-value-sm">Sınırsız Tam Erişim</div>
            <div className="small-text muted-text">
              Tüm modüller, 14 bilimsel disiplin, QMS/CAPA, sınırsız kullanıcı ve laboratuvar
            </div>
          </div>
        </div>

        <div className="ui-subtle-panel small-text">
          Bu yazılım <strong>GNU Affero General Public License v3.0 (AGPL-3.0-only)</strong>{' '}
          koşulları altında özgür ve açık kaynaklı olarak dağıtılmaktadır. Değiştirilmiş sürümlerin
          ağ üzerinden sunulması hâlinde karşılık gelen kaynak kodun kullanıcılara sağlanması
          gerekir (AGPL-3.0 Bölüm 13).
        </div>
      </div>

      {/* 2. Çevrimdışı Güncelleme Doğrulaması */}
      <div className="card ui-card-stack" data-testid="offline-update-card">
        <div>
          <h3 className="ui-card-title">Çevrimdışı Güncelleme Paketi Doğrulaması</h3>
          <p className="section-desc">
            Air-gapped güncellemelerde manifest, Ed25519 <code>.sig</code> imzası, SHA-256
            bütünlüğü ve sürüm/migration downgrade engeli ağ bağlantısı olmadan doğrulanır.
          </p>
        </div>

        <div className="ui-action-row">
          {hasDesktopUpdateVerifier && (
            <button
              type="button"
              className="btn-primary"
              data-testid="desktop-verify-update-btn"
              disabled={verifyingUpdate}
              onClick={() => void handleDesktopVerifyUpdate()}
            >
              {verifyingUpdate
                ? 'Güncelleme Paketi Doğrulanıyor...'
                : 'Çevrimdışı Güncelleme Paketini Doğrula'}
            </button>
          )}

          {isPlatformAdmin && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="pre-update-backup-btn"
              disabled={creatingBackup}
              onClick={() => void handlePreUpdateBackup()}
            >
              {creatingBackup ? 'Tam Yedek Alınıyor...' : 'Güncelleme Öncesi Tam Yedek Al'}
            </button>
          )}

          {onNavigateToBackups && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="go-to-backups-btn"
              onClick={onNavigateToBackups}
            >
              Yedekleme Geçmişine Git →
            </button>
          )}
        </div>

        {!hasDesktopUpdateVerifier && (
          <div data-testid="web-update-cli-info" className="ui-subtle-panel small-text">
            <strong>Web / Docker Modu Doğrulama Aracı:</strong> Sunucu kurulumlarında çevrimdışı
            güncelleme paketini kurmadan önce aşağıdaki CLI komutuyla doğrulayın:
            <pre className="ui-code-block">
              {`node scripts/update-verify-cli.mjs verify-bundle \\\n  --manifest <manifest.json> \\\n  --sig <manifest.sig> \\\n  --artifact <paket-dosyasi> \\\n  --public-key <release-public.pem>`}
            </pre>
          </div>
        )}

        {updateReport && (
          <div
            data-testid="offline-update-result"
            className={
              updateReport.ok ? 'ui-notice-success ui-card-stack' : 'ui-notice-danger ui-card-stack'
            }
          >
            <div>
              <strong>Doğrulama Sonucu:</strong>{' '}
              {updateReport.ok ? 'Başarılı (İmza ve SHA-256 Doğrulandı)' : 'Doğrulama Başarısız'} ·
              Kod: <code className="mono-code">{updateReport.reasonCode}</code>
            </div>
            {updateReport.message && <div>{updateReport.message}</div>}
            <div>
              <strong>Sürüm:</strong>{' '}
              <code className="mono-code">{updateReport.currentVersion}</code> →{' '}
              <code className="mono-code">{updateReport.targetVersion ?? '—'}</code>
            </div>
            <div>
              <strong>Paket:</strong>{' '}
              <code className="mono-code">{updateReport.artifactName ?? '—'}</code> (
              <span className="tabular-nums">{formatBytes(updateReport.sizeBytes)}</span>)
            </div>
            {updateReport.sha256 && (
              <div>
                <strong>SHA-256:</strong> <code className="mono-code">{updateReport.sha256}</code>
              </div>
            )}
            {updateReport.downgradeBlocked && (
              <div data-testid="downgrade-blocked-badge" className="text-danger">
                Downgrade Engellendi: Hedef sürüm veya şema migration seviyesi mevcut kurulumdan
                eski olduğu için paket reddedildi.
              </div>
            )}
            {updateReport.warnings.length > 0 && (
              <ul className="summary-artifact-list">
                {updateReport.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* 3. GNU AGPL-3.0 Lisans Metni ve Üçüncü Taraf Bildirimleri */}
      <div className="card ui-card-stack" data-testid="legal-notices-card">
        <div className="ui-toolbar-row">
          <div>
            <h3 className="ui-card-title">Açık Kaynak Lisansı ve Üçüncü Taraf Bildirimleri</h3>
            <p className="section-desc">
              GNU AGPL-3.0 tam lisans metni (<code>LICENSE</code>) ve gömülü PostgreSQL / Node.js /
              Electron / npm üçüncü taraf açık kaynak bildirimleri (
              <code>THIRD_PARTY_NOTICES.txt</code>).
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            data-testid="toggle-legal-notices-btn"
            aria-expanded={legalOpen}
            onClick={handleToggleLegalSection}
          >
            {legalOpen ? 'Gizle' : 'Belgeleri Görüntüle'}
          </button>
        </div>

        {legalOpen && (
          <div className="ui-card-stack" data-testid="legal-notices-body">
            {legalError && (
              <div className="error-banner" role="alert" data-testid="legal-notices-error">
                {legalError}
              </div>
            )}

            {legalLoading && !legalData && (
              <p className="muted-text small-text">Lisans belgeleri yükleniyor...</p>
            )}

            {legalData && (
              <>
                <div className="ui-toolbar-row">
                  <div className="ui-action-row" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={legalTab === 'license'}
                      className={legalTab === 'license' ? 'btn-primary' : 'btn-secondary'}
                      data-testid="legal-tab-license"
                      onClick={() => setLegalTab('license')}
                    >
                      GNU AGPL-3.0 (LICENSE)
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={legalTab === 'notices'}
                      className={legalTab === 'notices' ? 'btn-primary' : 'btn-secondary'}
                      data-testid="legal-tab-notices"
                      onClick={() => setLegalTab('notices')}
                    >
                      Üçüncü Taraf Bildirimleri ({legalData.packageCount})
                    </button>
                  </div>

                  {activeLegalDoc && (
                    <button
                      type="button"
                      className="btn-secondary"
                      data-testid="download-legal-doc-btn"
                      onClick={handleDownloadActiveLegalDoc}
                    >
                      {activeLegalDoc.downloadLabel}
                    </button>
                  )}
                </div>

                {legalTab === 'notices' && (
                  <div
                    data-testid="legal-notices-summary"
                    className="ui-subtle-panel small-text"
                  >
                    {legalData.thirdPartyNoticesSummary}
                  </div>
                )}

                {activeLegalDoc && (
                  <pre className="ui-code-block" style={{ maxHeight: '420px', overflow: 'auto' }}>
                    {activeLegalDoc.content}
                  </pre>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

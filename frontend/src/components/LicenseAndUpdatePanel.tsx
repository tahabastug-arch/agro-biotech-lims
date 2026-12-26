import React, { useCallback, useEffect, useState } from 'react';
import {
  createOpsBackupApi,
  getLegalNotices,
  getLicenseStatus,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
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
  const { t } = useI18n();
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
      setError(err instanceof Error ? err.message : t('admin.license.error.loadInfo'));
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
        err instanceof Error ? err.message : t('admin.license.error.verifyUpdate')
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
        t('admin.license.notice.backupCreated', {
          id: res.backup.id.slice(0, 8),
          size: formatBytes(res.backup.sizeBytes),
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.license.error.backupFailed'));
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
        err instanceof Error ? err.message : t('admin.license.error.loadLegal')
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
          downloadLabel: t('admin.license.downloadLicenseLabel'),
        }
      : {
          filename: 'THIRD_PARTY_NOTICES.txt',
          mimeType: 'text/plain;charset=utf-8',
          content: legalData.thirdPartyNoticesText,
          downloadLabel: t('admin.license.downloadNoticesLabel'),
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

      {/* 1. Version & Open-Source License Summary */}
      <div className="card ui-card-stack" data-testid="open-source-license-card">
        <div className="ui-toolbar-row">
          <div>
            <h3 className="ui-card-title">{t('admin.license.summaryTitle')}</h3>
            <p className="section-desc">{t('admin.license.summaryDesc')}</p>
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
              {t('admin.license.refreshBtn')}
            </button>
          </div>
        </div>

        {loading && !licenseInfo && (
          <p className="muted-text">{t('admin.license.loadingVersion')}</p>
        )}

        <div className="ui-metrics-grid">
          <div className="metric-card">
            <div className="metric-label">{t('admin.license.metric.appVersion')}</div>
            <div className="metric-value metric-value-sm mono-code" data-testid="app-version-value">
              {licenseInfo?.version ?? '—'}
            </div>
            <div className="small-text muted-text">
              {t('admin.license.metric.appVersionDesc')}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">{t('admin.license.metric.ossLicense')}</div>
            <div className="metric-value metric-value-sm">
              {licenseInfo?.licenseName ?? 'GNU Affero General Public License v3.0'}
            </div>
            <div className="small-text muted-text">
              SPDX: <code className="mono-code">{licenseInfo?.license ?? 'AGPL-3.0-only'}</code> ·{' '}
              {licenseInfo?.copyright ?? 'Copyright (C) 2026 Taha Baştuğ'}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">{t('admin.license.metric.featureScope')}</div>
            <div className="metric-value metric-value-sm">
              {t('admin.license.metric.unlimitedAccess')}
            </div>
            <div className="small-text muted-text">
              {t('admin.license.metric.featureScopeDesc')}
            </div>
          </div>
        </div>

        <div className="ui-subtle-panel small-text">
          {t('admin.license.agplNoticePrefix')}{' '}
          <strong>GNU Affero General Public License v3.0 (AGPL-3.0-only)</strong>{' '}
          {t('admin.license.agplNoticeSuffix')}
        </div>
      </div>

      {/* 2. Offline Update Verification */}
      <div className="card ui-card-stack" data-testid="offline-update-card">
        <div>
          <h3 className="ui-card-title">{t('admin.license.offlineUpdateTitle')}</h3>
          <p className="section-desc">
            {t('admin.license.offlineUpdateDescPrefix')} <code>.sig</code>{' '}
            {t('admin.license.offlineUpdateDescSuffix')}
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
                ? t('admin.license.verifyingUpdateBtn')
                : t('admin.license.verifyUpdateBtn')}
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
              {creatingBackup
                ? t('admin.license.creatingBackupBtn')
                : t('admin.license.preUpdateBackupBtn')}
            </button>
          )}

          {onNavigateToBackups && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="go-to-backups-btn"
              onClick={onNavigateToBackups}
            >
              {t('admin.license.goToBackupsBtn')}
            </button>
          )}
        </div>

        {!hasDesktopUpdateVerifier && (
          <div data-testid="web-update-cli-info" className="ui-subtle-panel small-text">
            <strong>{t('admin.license.webCliTitle')}</strong> {t('admin.license.webCliDesc')}
            <pre className="ui-code-block">
              {`node scripts/update-verify-cli.mjs verify-bundle \\\n  --manifest <manifest.json> \\\n  --sig <manifest.sig> \\\n  --artifact <${t('admin.license.webCliArtifactPlaceholder')}> \\\n  --public-key <release-public.pem>`}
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
              <strong>{t('admin.license.report.resultLabel')}</strong>{' '}
              {updateReport.ok
                ? t('admin.license.report.passed')
                : t('admin.license.report.failed')}{' '}
              · {t('admin.license.report.codeLabel')}{' '}
              <code className="mono-code">{updateReport.reasonCode}</code>
            </div>
            {updateReport.message && <div>{updateReport.message}</div>}
            <div>
              <strong>{t('admin.license.report.versionLabel')}</strong>{' '}
              <code className="mono-code">{updateReport.currentVersion}</code> →{' '}
              <code className="mono-code">{updateReport.targetVersion ?? '—'}</code>
            </div>
            <div>
              <strong>{t('admin.license.report.artifactLabel')}</strong>{' '}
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
                {t('admin.license.report.downgradeBlocked')}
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

      {/* 3. GNU AGPL-3.0 License Text and Third-Party Notices */}
      <div className="card ui-card-stack" data-testid="legal-notices-card">
        <div className="ui-toolbar-row">
          <div>
            <h3 className="ui-card-title">{t('admin.license.legalTitle')}</h3>
            <p className="section-desc">
              {t('admin.license.legalDescPrefix')}
              <code>LICENSE</code>
              {t('admin.license.legalDescMid')}
              <code>THIRD_PARTY_NOTICES.txt</code>
              {t('admin.license.legalDescSuffix')}
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            data-testid="toggle-legal-notices-btn"
            aria-expanded={legalOpen}
            onClick={handleToggleLegalSection}
          >
            {legalOpen ? t('admin.license.hideLegalBtn') : t('admin.license.showLegalBtn')}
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
              <p className="muted-text small-text">{t('admin.license.loadingLegal')}</p>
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
                      {t('admin.license.legalTabLicense')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={legalTab === 'notices'}
                      className={legalTab === 'notices' ? 'btn-primary' : 'btn-secondary'}
                      data-testid="legal-tab-notices"
                      onClick={() => setLegalTab('notices')}
                    >
                      {t('admin.license.legalTabNotices', { count: legalData.packageCount })}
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

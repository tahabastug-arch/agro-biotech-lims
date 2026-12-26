import React, { useEffect, useState } from 'react';
import {
  fetchComplianceSettingsApi,
  updateComplianceSettingsApi,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type { LabComplianceSettings } from '../types/api.js';

export interface ComplianceSettingsPanelProps {
  labId: string;
  canManage: boolean;
}

export const ComplianceSettingsPanel: React.FC<ComplianceSettingsPanelProps> = ({
  labId,
  canManage,
}) => {
  const { t } = useI18n();
  const [settings, setSettings] = useState<LabComplianceSettings | null>(null);
  const [strictMode, setStrictMode] = useState(false);
  const [requireReauth, setRequireReauth] = useState(false);
  const [requireReason, setRequireReason] = useState(true);
  const [coaHeader, setCoaHeader] = useState('');
  const [coaFooter, setCoaFooter] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void fetchComplianceSettingsApi()
      .then((res) => {
        if (!active) return;
        const s = res.settings;
        setSettings(s);
        setStrictMode(s.iso17025StrictMode);
        setRequireReauth(s.requireReauthForApproval);
        setRequireReason(s.requireSignatureReason);
        setCoaHeader(s.coaHeaderText ?? '');
        setCoaFooter(s.coaFooterText ?? '');
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : t('compliance.error.load'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [labId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await updateComplianceSettingsApi({
        iso17025StrictMode: strictMode,
        requireReauthForApproval: requireReauth,
        requireSignatureReason: requireReason,
        coaHeaderText: coaHeader.trim() || null,
        coaFooterText: coaFooter.trim() || null,
      });
      setSettings(res.settings);
      setStrictMode(res.settings.iso17025StrictMode);
      setRequireReauth(res.settings.requireReauthForApproval);
      setRequireReason(res.settings.requireSignatureReason);
      setNotice(t('compliance.notice.saved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('compliance.error.save'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card phase2-compliance-card" data-testid="compliance-settings-card">
      <div className="phase2-subpanel-header">
        <div>
          <h3>{t('compliance.title')}</h3>
          <p className="muted-text">{t('compliance.description')}</p>
        </div>
        <span className={`badge ${strictMode ? 'badge-success' : ''}`}>
          {strictMode ? t('compliance.badgeStrictActive') : t('compliance.badgeAcademicMode')}
        </span>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      {loading ? (
        <div className="muted-text">{t('compliance.loading')}</div>
      ) : (
        <form onSubmit={(e) => void handleSave(e)} className="phase2-compliance-form">
          <label className="phase2-checkbox-row">
            <input
              type="checkbox"
              data-testid="compliance-strict-mode-toggle"
              disabled={!canManage}
              checked={strictMode}
              onChange={(e) => {
                const next = e.target.checked;
                setStrictMode(next);
                if (next) setRequireReauth(true);
              }}
            />
            <span>
              <strong>{t('compliance.strictModeLabelStrong')}</strong>
              {t('compliance.strictModeLabelDesc')}
            </span>
          </label>

          <label className="phase2-checkbox-row">
            <input
              type="checkbox"
              data-testid="compliance-reauth-toggle"
              disabled={!canManage}
              checked={requireReauth}
              onChange={(e) => setRequireReauth(e.target.checked)}
            />
            <span>{t('compliance.reauthLabel')}</span>
          </label>

          <label className="phase2-checkbox-row">
            <input
              type="checkbox"
              data-testid="compliance-reason-toggle"
              disabled={!canManage}
              checked={requireReason}
              onChange={(e) => setRequireReason(e.target.checked)}
            />
            <span>{t('compliance.reasonLabel')}</span>
          </label>

          <div className="phase2-form-grid">
            <label>
              {t('compliance.coaHeaderLabel')}
              <input
                type="text"
                maxLength={500}
                disabled={!canManage}
                placeholder={t('compliance.coaHeaderPlaceholder')}
                value={coaHeader}
                onChange={(e) => setCoaHeader(e.target.value)}
              />
            </label>
            <label>
              {t('compliance.coaFooterLabel')}
              <input
                type="text"
                maxLength={500}
                disabled={!canManage}
                placeholder={t('compliance.coaFooterPlaceholder')}
                value={coaFooter}
                onChange={(e) => setCoaFooter(e.target.value)}
              />
            </label>
          </div>

          {canManage && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <button
                type="submit"
                className="btn-primary"
                data-testid="compliance-save-btn"
                disabled={saving}
              >
                {saving ? t('compliance.savingBtn') : t('compliance.saveBtn')}
              </button>
              {settings?.updatedAt && (
                <span className="muted-text">
                  {t('compliance.lastUpdated', {
                    date: settings.updatedAt.slice(0, 19).replace('T', ' '),
                  })}
                </span>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  );
};

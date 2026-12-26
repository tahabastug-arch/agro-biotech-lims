import React, { useCallback, useEffect, useState } from 'react';
import {
  createWebhookApi,
  deleteWebhookApi,
  fetchSmtpSettingsApi,
  fetchWebhookDeliveriesApi,
  fetchWebhooksApi,
  testSmtpSettingsApi,
  testWebhookApi,
  updateSmtpSettingsApi,
  updateWebhookApi,
} from '../api/client.js';
import type {
  LabSmtpSettingsItem,
  WebhookDeliveryItem,
  WebhookEventOption,
  WebhookSubscriptionItem,
} from '../types/api.js';
import { useI18n } from '../i18n/index.js';
import type { trOpsIntegrations } from '../i18n/locales/tr/opsIntegrations.js';
import { Drawer } from './ui/Drawer.js';

export interface IntegrationsPanelProps {
  labId: string;
  canManage: boolean;
}

type OpsIntegrationsKey = keyof typeof trOpsIntegrations;

const DELIVERY_STATUS_KEYS: Record<WebhookDeliveryItem['status'], OpsIntegrationsKey> = {
  queued: 'integrations.deliveryStatus.queued',
  delivered: 'integrations.deliveryStatus.delivered',
  failed: 'integrations.deliveryStatus.failed',
};

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

export const IntegrationsPanel: React.FC<IntegrationsPanelProps> = ({ labId, canManage }) => {
  const { t, formatDate } = useI18n();
  const [webhooks, setWebhooks] = useState<WebhookSubscriptionItem[]>([]);
  const [availableEvents, setAvailableEvents] = useState<WebhookEventOption[]>([]);
  const [selectedWebhookId, setSelectedWebhookId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Webhook Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whSecret, setWhSecret] = useState('');
  const [whEvents, setWhEvents] = useState<string[]>(['inventory.low_stock']);
  const [whActive, setWhActive] = useState(false);
  const [savingWh, setSavingWh] = useState(false);
  const [createdWebhookSecret, setCreatedWebhookSecret] = useState<string | null>(null);

  // SMTP State
  const [smtp, setSmtp] = useState<LabSmtpSettingsItem | null>(null);
  const [smtpEnabled, setSmtpEnabled] = useState(false);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [smtpFromEmail, setSmtpFromEmail] = useState('');
  const [smtpFromName, setSmtpFromName] = useState('Agro-Biotech LIMS');
  const [smtpRecipientsText, setSmtpRecipientsText] = useState('');
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);

  const loadAll = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [whRes, smtpRes] = await Promise.all([fetchWebhooksApi(), fetchSmtpSettingsApi()]);
      setWebhooks(whRes.items);
      setAvailableEvents(whRes.availableEvents);
      const s = smtpRes.settings;
      setSmtp(s);
      setSmtpEnabled(s.enabled);
      setSmtpHost(s.host ?? '');
      setSmtpPort(String(s.port ?? 587));
      setSmtpSecure(s.secure);
      setSmtpUser(s.username ?? '');
      setSmtpPassword('');
      setSmtpFromEmail(s.fromEmail ?? '');
      setSmtpFromName(s.fromName ?? 'Agro-Biotech LIMS');
      setSmtpRecipientsText((s.recipientEmails ?? []).join(', '));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [canManage, t]);

  useEffect(() => {
    void loadAll();
  }, [labId, loadAll]);

  async function loadDeliveries(webhookId: string) {
    setSelectedWebhookId(webhookId);
    try {
      const res = await fetchWebhookDeliveriesApi(webhookId);
      setDeliveries(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.deliveriesLoadFailed'));
    }
  }

  async function handleCreateWebhook(e?: React.FormEvent) {
    e?.preventDefault();
    if (whName.trim().length < 2 || whUrl.trim().length < 8 || whEvents.length === 0) {
      setError(t('integrations.error.webhookRequiredFields'));
      return;
    }
    setSavingWh(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createWebhookApi({
        name: whName.trim(),
        targetUrl: whUrl.trim(),
        secretHmac: whSecret.trim() || undefined,
        eventTypes: whEvents,
        isActive: whActive,
      });
      setCreatedWebhookSecret(res.secretHmac);
      setDrawerOpen(false);
      setWhName('');
      setWhUrl('');
      setWhSecret('');
      setWhEvents(['inventory.low_stock']);
      setWhActive(false);
      setNotice(t('integrations.notice.webhookCreated', { name: res.webhook.name }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.webhookCreateFailed'));
    } finally {
      setSavingWh(false);
    }
  }

  async function handleToggleWebhookActive(wh: WebhookSubscriptionItem) {
    setError(null);
    try {
      await updateWebhookApi(wh.id, { isActive: !wh.isActive });
      setNotice(
        !wh.isActive
          ? t('integrations.notice.webhookEnabled', { name: wh.name })
          : t('integrations.notice.webhookDisabled', { name: wh.name })
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.webhookUpdateFailed'));
    }
  }

  async function handleTestWebhook(wh: WebhookSubscriptionItem) {
    setError(null);
    setNotice(null);
    try {
      const res = await testWebhookApi(wh.id);
      const statusKey = DELIVERY_STATUS_KEYS[res.delivery.status];
      const statusLabel = statusKey ? t(statusKey) : res.delivery.status;
      const details = `${statusLabel}${res.delivery.httpStatus ? ` · HTTP ${res.delivery.httpStatus}` : ''}`;
      setNotice(t('integrations.notice.webhookTestSent', { details }));
      await loadAll();
      await loadDeliveries(wh.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.webhookTestFailed'));
    }
  }

  async function handleDeleteWebhook(wh: WebhookSubscriptionItem) {
    setError(null);
    try {
      await deleteWebhookApi(wh.id);
      if (selectedWebhookId === wh.id) {
        setSelectedWebhookId(null);
        setDeliveries([]);
      }
      setNotice(t('integrations.notice.webhookDeleted', { name: wh.name }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.webhookDeleteFailed'));
    }
  }

  async function handleSaveSmtp(e: React.FormEvent) {
    e.preventDefault();
    setSavingSmtp(true);
    setError(null);
    setNotice(null);
    try {
      const recipients = smtpRecipientsText
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await updateSmtpSettingsApi({
        enabled: smtpEnabled,
        host: smtpHost.trim() || null,
        port: Number.parseInt(smtpPort, 10) || 587,
        secure: smtpSecure,
        username: smtpUser.trim() || null,
        password: smtpPassword.length > 0 ? smtpPassword : undefined,
        fromEmail: smtpFromEmail.trim() || null,
        fromName: smtpFromName.trim() || null,
        recipientEmails: recipients,
      });
      setSmtp(res.settings);
      setSmtpPassword('');
      setNotice(t('integrations.notice.smtpSaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.smtpSaveFailed'));
    } finally {
      setSavingSmtp(false);
    }
  }

  async function handleTestSmtp() {
    setTestingSmtp(true);
    setError(null);
    setNotice(null);
    try {
      const res = await testSmtpSettingsApi();
      setNotice(
        t('integrations.notice.smtpTestSent', { recipients: res.result.accepted.join(', ') })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('integrations.error.smtpTestFailed'));
    } finally {
      setTestingSmtp(false);
    }
  }

  if (!canManage) {
    return (
      <div className="ui-subcard" data-testid="integrations-forbidden">
        <p className="muted-text" style={{ margin: 0 }}>
          {t('integrations.forbiddenPrefix')}
          <code>lab_admin</code>
          {t('integrations.forbiddenSuffix')}
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gap: '1.1rem', minWidth: 0 }} data-testid="integrations-panel">
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="ui-notice-success">{notice}</div>}

      {createdWebhookSecret && (
        <div className="ui-subcard" data-testid="webhook-secret-banner">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <strong>{t('integrations.secretBanner.title')}</strong>
            <button type="button" className="btn-secondary" onClick={() => setCreatedWebhookSecret(null)}>
              {t('integrations.secretBanner.close')}
            </button>
          </div>
          <code style={{ display: 'block', marginTop: '0.4rem', wordBreak: 'break-all' }}>
            {createdWebhookSecret}
          </code>
        </div>
      )}

      {/* Outgoing Webhooks Card */}
      <div className="ui-subcard" style={{ minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
            marginBottom: '0.75rem',
          }}
        >
          <div>
            <h3 style={{ margin: 0 }}>{t('integrations.webhooks.title')}</h3>
            <p className="muted-text" style={{ margin: '0.2rem 0 0' }}>
              {t('integrations.webhooks.subtitlePrefix')}{' '}
              <code>X-AgroLIMS-Signature: sha256=...</code>{' '}
              {t('integrations.webhooks.subtitleSuffix')}
            </p>
          </div>
          <button
            type="button"
            className="btn-primary"
            data-testid="open-create-webhook-drawer-btn"
            onClick={() => {
              setError(null);
              setDrawerOpen(true);
            }}
          >
            {t('integrations.webhooks.newBtn')}
          </button>
        </div>

        {loading ? (
          <p className="muted-text">{t('integrations.webhooks.loading')}</p>
        ) : webhooks.length === 0 ? (
          <p className="muted-text" data-testid="webhooks-empty-state">
            {t('integrations.webhooks.empty')}
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('integrations.webhooks.table.nameUrl')}</th>
                  <th>{t('integrations.webhooks.table.events')}</th>
                  <th>{t('integrations.webhooks.table.status')}</th>
                  <th>{t('integrations.webhooks.table.lastTriggered')}</th>
                  <th>{t('integrations.webhooks.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {webhooks.map((wh) => (
                  <tr key={wh.id} data-testid={`webhook-row-${wh.id}`}>
                    <td>
                      <strong>{wh.name}</strong>
                      <div className="muted-text" style={{ wordBreak: 'break-all' }}>
                        {wh.targetUrl}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                        {wh.eventTypes.map((ev) => (
                          <span key={ev} className="badge">
                            {ev}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <span className={`badge ${wh.isActive ? 'badge-success' : ''}`}>
                        {wh.isActive ? t('integrations.status.active') : t('integrations.status.inactive')}
                      </span>
                    </td>
                    <td>
                      {wh.lastTriggeredAt
                        ? `${formatDate(wh.lastTriggeredAt, DATE_TIME_OPTIONS)}${wh.lastStatusCode ? ` (HTTP ${wh.lastStatusCode})` : ''}`
                        : t('integrations.webhooks.neverTriggered')}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void handleToggleWebhookActive(wh)}
                        >
                          {wh.isActive
                            ? t('integrations.webhooks.action.disable')
                            : t('integrations.webhooks.action.enable')}
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          data-testid={`webhook-test-btn-${wh.id}`}
                          onClick={() => void handleTestWebhook(wh)}
                        >
                          {t('integrations.webhooks.action.test')}
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          data-testid={`webhook-deliveries-btn-${wh.id}`}
                          onClick={() => void loadDeliveries(wh.id)}
                        >
                          {t('integrations.webhooks.action.deliveries')}
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void handleDeleteWebhook(wh)}
                        >
                          {t('integrations.webhooks.action.delete')}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {selectedWebhookId && (
          <div style={{ marginTop: '0.9rem' }} data-testid="webhook-deliveries-section">
            <h4 style={{ margin: '0 0 0.45rem' }}>{t('integrations.deliveries.title')}</h4>
            {deliveries.length === 0 ? (
              <p className="muted-text">{t('integrations.deliveries.empty')}</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('integrations.deliveries.table.event')}</th>
                      <th>{t('integrations.deliveries.table.status')}</th>
                      <th>{t('integrations.deliveries.table.http')}</th>
                      <th>{t('integrations.deliveries.table.attempts')}</th>
                      <th>{t('integrations.deliveries.table.summaryError')}</th>
                      <th>{t('integrations.deliveries.table.time')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deliveries.map((d) => {
                      const statusKey = DELIVERY_STATUS_KEYS[d.status];
                      return (
                        <tr key={d.id}>
                          <td><code>{d.eventType}</code></td>
                          <td>
                            <span
                              className={`badge ${
                                d.status === 'delivered'
                                  ? 'badge-success'
                                  : d.status === 'failed'
                                    ? 'badge-danger'
                                    : ''
                              }`}
                            >
                              {statusKey ? t(statusKey) : d.status}
                            </span>
                          </td>
                          <td>{d.httpStatus ?? '—'}</td>
                          <td>{d.attemptCount}</td>
                          <td>{d.errorMessage ?? d.responseExcerpt ?? '—'}</td>
                          <td>{formatDate(d.createdAt, DATE_TIME_OPTIONS)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Optional SMTP Settings Card */}
      <div className="ui-subcard" data-testid="smtp-settings-card" style={{ minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            flexWrap: 'wrap',
            gap: '0.75rem',
            marginBottom: '0.75rem',
          }}
        >
          <div>
            <h3 style={{ margin: 0 }}>{t('integrations.smtp.title')}</h3>
            <p className="muted-text" style={{ margin: '0.2rem 0 0' }}>
              {t('integrations.smtp.subtitlePrefix')}{' '}
              <strong>{t('integrations.smtp.subtitleDisabledStrong')}</strong>
              {t('integrations.smtp.subtitleSuffix')}
            </p>
          </div>
          <span className={`badge ${smtpEnabled ? 'badge-success' : ''}`}>
            {smtpEnabled ? t('integrations.smtp.badgeActive') : t('integrations.smtp.badgeDisabled')}
          </span>
        </div>

        <form onSubmit={(e) => void handleSaveSmtp(e)} style={{ display: 'grid', gap: '0.75rem' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              data-testid="smtp-enabled-toggle"
              checked={smtpEnabled}
              onChange={(e) => setSmtpEnabled(e.target.checked)}
            />
            <span>{t('integrations.smtp.enableLabel')}</span>
          </label>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: '0.75rem',
            }}
          >
            <label>
              {t('integrations.smtp.hostLabel')}
              <input
                type="text"
                data-testid="smtp-host-input"
                placeholder={t('integrations.smtp.hostPlaceholder')}
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
              />
            </label>
            <label>
              {t('integrations.smtp.portLabel')}
              <input
                type="number"
                min={1}
                max={65535}
                data-testid="smtp-port-input"
                value={smtpPort}
                onChange={(e) => setSmtpPort(e.target.value)}
              />
            </label>
            <label>
              {t('integrations.smtp.usernameLabel')}
              <input
                type="text"
                placeholder={t('integrations.smtp.usernamePlaceholder')}
                value={smtpUser}
                onChange={(e) => setSmtpUser(e.target.value)}
              />
            </label>
            <label>
              {t('integrations.smtp.passwordLabel')}{' '}
              {smtp?.hasPassword ? t('integrations.smtp.passwordSavedHint') : ''}
              <input
                type="password"
                data-testid="smtp-password-input"
                autoComplete="new-password"
                placeholder={smtp?.hasPassword ? '••••••••••••' : t('integrations.smtp.passwordPlaceholder')}
                value={smtpPassword}
                onChange={(e) => setSmtpPassword(e.target.value)}
              />
            </label>
            <label>
              {t('integrations.smtp.fromEmailLabel')}
              <input
                type="email"
                data-testid="smtp-from-email-input"
                placeholder={t('integrations.smtp.fromEmailPlaceholder')}
                value={smtpFromEmail}
                onChange={(e) => setSmtpFromEmail(e.target.value)}
              />
            </label>
            <label>
              {t('integrations.smtp.fromNameLabel')}
              <input
                type="text"
                value={smtpFromName}
                onChange={(e) => setSmtpFromName(e.target.value)}
              />
            </label>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={smtpSecure}
              onChange={(e) => setSmtpSecure(e.target.checked)}
            />
            <span>{t('integrations.smtp.secureLabel')}</span>
          </label>

          <label>
            {t('integrations.smtp.recipientsLabel')}
            <input
              type="text"
              data-testid="smtp-recipients-input"
              placeholder={t('integrations.smtp.recipientsPlaceholder')}
              value={smtpRecipientsText}
              onChange={(e) => setSmtpRecipientsText(e.target.value)}
            />
          </label>

          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="submit"
              className="btn-primary"
              data-testid="smtp-save-btn"
              disabled={savingSmtp}
            >
              {savingSmtp ? t('integrations.smtp.savingBtn') : t('integrations.smtp.saveBtn')}
            </button>
            <button
              type="button"
              className="btn-secondary"
              data-testid="smtp-test-btn"
              disabled={testingSmtp || !smtpEnabled}
              onClick={() => void handleTestSmtp()}
            >
              {testingSmtp ? t('integrations.smtp.sendingTestBtn') : t('integrations.smtp.sendTestBtn')}
            </button>
          </div>
        </form>
      </div>

      {/* Create Webhook Drawer with fixed footer */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={t('integrations.drawer.title')}
        subtitle={t('integrations.drawer.subtitle')}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setDrawerOpen(false)}>
              {t('integrations.drawer.cancel')}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="submit-create-webhook-btn"
              disabled={savingWh}
              onClick={() => void handleCreateWebhook()}
            >
              {savingWh ? t('integrations.drawer.saving') : t('integrations.drawer.submit')}
            </button>
          </>
        }
      >
        <form onSubmit={(e) => void handleCreateWebhook(e)} style={{ display: 'grid', gap: '0.85rem' }}>
          <label>
            {t('integrations.drawer.nameLabel')}
            <input
              type="text"
              required
              data-testid="webhook-name-input"
              placeholder={t('integrations.drawer.namePlaceholder')}
              value={whName}
              onChange={(e) => setWhName(e.target.value)}
            />
          </label>

          <label>
            {t('integrations.drawer.urlLabel')}
            <input
              type="url"
              required
              data-testid="webhook-url-input"
              placeholder={t('integrations.drawer.urlPlaceholder')}
              value={whUrl}
              onChange={(e) => setWhUrl(e.target.value)}
            />
          </label>

          <label>
            {t('integrations.drawer.secretLabel')}
            <input
              type="text"
              placeholder={t('integrations.drawer.secretPlaceholder')}
              value={whSecret}
              onChange={(e) => setWhSecret(e.target.value)}
            />
          </label>

          <div>
            <div style={{ fontWeight: 600, marginBottom: '0.35rem' }}>
              {t('integrations.drawer.eventsLabel')}
            </div>
            <div style={{ display: 'grid', gap: '0.35rem' }}>
              {availableEvents.map((ev) => (
                <label key={ev.key} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    data-testid={`webhook-event-${ev.key}`}
                    checked={whEvents.includes(ev.key)}
                    onChange={() =>
                      setWhEvents((prev) =>
                        prev.includes(ev.key) ? prev.filter((k) => k !== ev.key) : [...prev, ev.key]
                      )
                    }
                  />
                  <code>{ev.key}</code>
                  <span className="muted-text">— {ev.label}</span>
                </label>
              ))}
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={whActive}
              onChange={(e) => setWhActive(e.target.checked)}
            />
            <span>{t('integrations.drawer.activateImmediately')}</span>
          </label>
        </form>
      </Drawer>
    </div>
  );
};

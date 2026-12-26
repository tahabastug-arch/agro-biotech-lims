import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildApiUrl,
  createApiTokenApi,
  fetchApiTokensApi,
  revokeApiTokenApi,
} from '../api/client.js';
import type { ApiTokenItem, ApiTokenScopeDefinition } from '../types/api.js';
import { useI18n } from '../i18n/index.js';
import { Drawer } from './ui/Drawer.js';

export interface ApiTokensAndDocsPanelProps {
  labId: string;
}

type CodeExampleLang = 'curl' | 'python' | 'r';

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

export const ApiTokensAndDocsPanel: React.FC<ApiTokensAndDocsPanelProps> = ({ labId }) => {
  const { t, formatDate } = useI18n();
  const [tokens, setTokens] = useState<ApiTokenItem[]>([]);
  const [availableScopes, setAvailableScopes] = useState<ApiTokenScopeDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState<string>('90');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(['analysis.view']);

  const [createdRawToken, setCreatedRawToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [exampleLang, setExampleLang] = useState<CodeExampleLang>('curl');

  const docsUrl = buildApiUrl('/docs');
  const openApiUrl = buildApiUrl('/openapi.json');

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchApiTokensApi();
      setTokens(res.items);
      setAvailableScopes(res.availableScopes);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('apiTokens.error.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadTokens();
  }, [labId, loadTokens]);

  const scopesByCategory = useMemo(() => {
    const map = new Map<string, ApiTokenScopeDefinition[]>();
    for (const s of availableScopes) {
      const list = map.get(s.category) ?? [];
      list.push(s);
      map.set(s.category, list);
    }
    return [...map.entries()];
  }, [availableScopes]);

  function toggleScope(scopeKey: string) {
    setSelectedScopes((prev) =>
      prev.includes(scopeKey) ? prev.filter((k) => k !== scopeKey) : [...prev, scopeKey]
    );
  }

  async function handleCreateToken(e?: React.FormEvent) {
    e?.preventDefault();
    if (name.trim().length < 2) {
      setError(t('apiTokens.error.nameMinLength'));
      return;
    }
    if (selectedScopes.length === 0) {
      setError(t('apiTokens.error.scopeRequired'));
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const daysNum = expiresInDays.trim() ? Number.parseInt(expiresInDays.trim(), 10) : null;
      const res = await createApiTokenApi({
        name: name.trim(),
        scopes: selectedScopes,
        expiresInDays: Number.isFinite(daysNum) && daysNum! > 0 ? daysNum : null,
      });
      setCreatedRawToken(res.rawToken);
      setCopiedToken(false);
      setDrawerOpen(false);
      setName('');
      setSelectedScopes(['analysis.view']);
      setNotice(t('apiTokens.notice.created'));
      await loadTokens();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('apiTokens.error.createFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevokeToken(token: ApiTokenItem) {
    setError(null);
    setNotice(null);
    try {
      await revokeApiTokenApi(token.id);
      setNotice(
        t('apiTokens.notice.revoked', { name: token.name, prefix: token.tokenPrefix })
      );
      await loadTokens();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('apiTokens.error.revokeFailed'));
    }
  }

  async function handleCopyRawToken() {
    if (!createdRawToken) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(createdRawToken);
      }
      setCopiedToken(true);
    } catch {
      setCopiedToken(false);
    }
  }

  const codeSnippet = useMemo(() => {
    const tokenPlaceholder = createdRawToken ?? t('apiTokens.snippet.tokenPlaceholder');
    if (exampleLang === 'python') {
      return `import requests\n\nresp = requests.get(\n    "http://127.0.0.1:4000/api/v1/samples",\n    headers={"Authorization": "Bearer ${tokenPlaceholder}"},\n    timeout=15,\n)\nprint(resp.status_code, resp.json())`;
    }
    if (exampleLang === 'r') {
      return `library(httr2)\n\nreq <- request("http://127.0.0.1:4000/api/v1/samples") |>\n  req_headers(Authorization = "Bearer ${tokenPlaceholder}")\nresp <- req_perform(req)\nresp_body_json(resp)`;
    }
    return `curl -sS "http://127.0.0.1:4000/api/v1/samples" \\\n  -H "Authorization: Bearer ${tokenPlaceholder}" \\\n  -H "Accept: application/json"`;
  }, [exampleLang, createdRawToken, t]);

  return (
    <div style={{ display: 'grid', gap: '1rem', minWidth: 0 }} data-testid="api-tokens-docs-panel">
      {/* OpenAPI 3.1 Quick Access Card */}
      <div className="ui-subcard" data-testid="openapi-quick-access-card">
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
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: '0 0 0.25rem' }}>{t('apiTokens.docs.title')}</h3>
            <p className="muted-text" style={{ margin: 0 }}>
              {t('apiTokens.docs.subtitlePrefix')}{' '}
              <strong>{t('apiTokens.docs.effectivePermissionFormula')}</strong>
              {t('apiTokens.docs.subtitleSuffix')}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <a
              href={docsUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-secondary"
              data-testid="openapi-docs-link"
              style={{ textDecoration: 'none' }}
            >
              {t('apiTokens.docs.interactiveDocsBtn')}
            </a>
            <a
              href={openApiUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-secondary"
              data-testid="openapi-json-link"
              style={{ textDecoration: 'none' }}
            >
              {t('apiTokens.docs.openApiJsonBtn')}
            </a>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
          {(
            [
              ['curl', 'cURL'],
              ['python', 'Python (requests)'],
              ['r', 'R (httr2)'],
            ] as Array<[CodeExampleLang, string]>
          ).map(([lang, label]) => (
            <button
              key={lang}
              type="button"
              className={`ui-tab-pill ${exampleLang === lang ? 'active' : ''}`}
              onClick={() => setExampleLang(lang)}
            >
              {label}
            </button>
          ))}
        </div>
        <pre
          style={{
            margin: 0,
            padding: '0.75rem',
            borderRadius: '8px',
            overflowX: 'auto',
            fontSize: '0.8rem',
            background: 'var(--bg-subtle, var(--bg-surface))',
            border: '1px solid var(--border-default)',
          }}
          data-testid="api-code-example"
        >
          {codeSnippet}
        </pre>
      </div>

      {/* One-time raw token warning banner */}
      {createdRawToken && (
        <div
          className="ui-subcard"
          data-testid="pat-onetime-banner"
          style={{
            border: '1px solid var(--accent-primary)',
            background: 'var(--accent-subtle, var(--bg-surface))',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <strong>{t('apiTokens.onetime.title')}</strong>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button
                type="button"
                className="btn-primary"
                data-testid="pat-copy-btn"
                onClick={() => void handleCopyRawToken()}
              >
                {copiedToken ? t('apiTokens.onetime.copied') : t('apiTokens.onetime.copyBtn')}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setCreatedRawToken(null)}
              >
                {t('apiTokens.onetime.hideBtn')}
              </button>
            </div>
          </div>
          <p className="muted-text" style={{ margin: '0.4rem 0' }}>
            {t('apiTokens.onetime.warning')}
          </p>
          <code
            data-testid="pat-raw-token-value"
            style={{
              display: 'block',
              padding: '0.6rem 0.75rem',
              borderRadius: '6px',
              wordBreak: 'break-all',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-default)',
              fontWeight: 600,
            }}
          >
            {createdRawToken}
          </code>
        </div>
      )}

      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="ui-notice-success">{notice}</div>}

      {/* PAT List Card */}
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
            <h3 style={{ margin: 0 }}>{t('apiTokens.list.title')}</h3>
            <p className="muted-text" style={{ margin: '0.2rem 0 0' }}>
              {t('apiTokens.list.subtitle')}
            </p>
          </div>
          <button
            type="button"
            className="btn-primary"
            data-testid="open-create-pat-drawer-btn"
            onClick={() => {
              setError(null);
              setDrawerOpen(true);
            }}
          >
            {t('apiTokens.list.newBtn')}
          </button>
        </div>

        {loading ? (
          <p className="muted-text">{t('apiTokens.list.loading')}</p>
        ) : tokens.length === 0 ? (
          <p className="muted-text" data-testid="pat-empty-state">
            {t('apiTokens.list.empty')}
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('apiTokens.table.namePrefix')}</th>
                  <th>{t('apiTokens.table.owner')}</th>
                  <th>{t('apiTokens.table.scopes')}</th>
                  <th>{t('apiTokens.table.lastUsed')}</th>
                  <th>{t('apiTokens.table.expires')}</th>
                  <th>{t('apiTokens.table.status')}</th>
                  <th>{t('apiTokens.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((token) => {
                  const isRevoked = Boolean(token.revokedAt);
                  const isExpired = Boolean(token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now());
                  return (
                    <tr key={token.id} data-testid={`pat-row-${token.id}`}>
                      <td>
                        <strong>{token.name}</strong>
                        <div className="muted-text">
                          <code>{token.tokenPrefix}••••••••</code>
                        </div>
                      </td>
                      <td>
                        <div>{token.userFullName}</div>
                        <div className="muted-text">{token.userEmail}</div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                          {token.scopes.map((sc) => (
                            <span key={sc} className="badge">
                              {sc}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        {token.lastUsedAt
                          ? formatDate(token.lastUsedAt, DATE_TIME_OPTIONS)
                          : t('apiTokens.table.neverUsed')}
                      </td>
                      <td>
                        {token.expiresAt
                          ? formatDate(token.expiresAt)
                          : t('apiTokens.table.noExpiry')}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            isRevoked ? 'badge-danger' : isExpired ? 'badge-warning' : 'badge-success'
                          }`}
                        >
                          {isRevoked
                            ? t('apiTokens.status.revoked')
                            : isExpired
                              ? t('apiTokens.status.expired')
                              : t('apiTokens.status.active')}
                        </span>
                      </td>
                      <td>
                        {!isRevoked && (
                          <button
                            type="button"
                            className="btn-secondary"
                            data-testid={`revoke-pat-btn-${token.id}`}
                            onClick={() => void handleRevokeToken(token)}
                          >
                            {t('apiTokens.action.revoke')}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create API Token Drawer with fixed footer */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={t('apiTokens.drawer.title')}
        subtitle={t('apiTokens.drawer.subtitle')}
        footer={
          <>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setDrawerOpen(false)}
              disabled={submitting}
            >
              {t('apiTokens.drawer.cancel')}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="submit-create-pat-btn"
              disabled={submitting}
              onClick={() => void handleCreateToken()}
            >
              {submitting ? t('apiTokens.drawer.submitting') : t('apiTokens.drawer.submit')}
            </button>
          </>
        }
      >
        <form onSubmit={(e) => void handleCreateToken(e)} style={{ display: 'grid', gap: '0.85rem' }}>
          <label>
            {t('apiTokens.form.nameLabel')}
            <input
              type="text"
              required
              minLength={2}
              maxLength={120}
              data-testid="pat-name-input"
              placeholder={t('apiTokens.form.namePlaceholder')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <label>
            {t('apiTokens.form.expiryLabel')}
            <input
              type="number"
              min={1}
              max={365}
              data-testid="pat-expiry-input"
              placeholder="90"
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
            />
          </label>

          <div>
            <div style={{ fontWeight: 600, marginBottom: '0.4rem' }}>
              {t('apiTokens.form.scopesLabel', { count: selectedScopes.length })}
            </div>
            <div style={{ display: 'grid', gap: '0.6rem' }}>
              {scopesByCategory.map(([category, items]) => (
                <div
                  key={category}
                  style={{
                    padding: '0.6rem 0.75rem',
                    border: '1px solid var(--border-default)',
                    borderRadius: '8px',
                  }}
                >
                  <div style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                    {category}
                  </div>
                  <div style={{ display: 'grid', gap: '0.3rem' }}>
                    {items.map((scope) => (
                      <label
                        key={scope.key}
                        style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem' }}
                      >
                        <input
                          type="checkbox"
                          data-testid={`pat-scope-${scope.key}`}
                          checked={selectedScopes.includes(scope.key)}
                          onChange={() => toggleScope(scope.key)}
                        />
                        <code>{scope.key}</code>
                        <span className="muted-text">— {scope.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </form>
      </Drawer>
    </div>
  );
};

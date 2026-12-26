import React, { useState } from 'react';
import { useTheme } from '../hooks/useTheme.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type { HealthResponse } from '../types/api.js';
import { LanguageSwitcher } from './ui/LanguageSwitcher.js';

interface LoginViewProps {
  health: HealthResponse | null;
  desktopLocalMode?: boolean;
  onLogin: (email: string, password: string) => Promise<void>;
}

const DEMO_ACCOUNTS: Array<{
  labelKey: TranslationKey;
  name: string;
  email: string;
  scopeKey: TranslationKey;
}> = [
  {
    labelKey: 'auth.demoAccount1Label',
    name: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
    scopeKey: 'auth.demoAccount1Scope',
  },
  {
    labelKey: 'auth.demoAccount2Label',
    name: 'Dr. Emre Demir',
    email: 'emre.demir@agrobiotech.local',
    scopeKey: 'auth.demoAccount2Scope',
  },
  {
    labelKey: 'auth.demoAccount3Label',
    name: 'Doç. Dr. Selin Acar',
    email: 'selin.acar@agrobiotech.local',
    scopeKey: 'auth.demoAccount3Scope',
  },
];

export const LoginView: React.FC<LoginViewProps> = ({
  health,
  desktopLocalMode = false,
  onLogin,
}) => {
  const { theme, toggleTheme } = useTheme();
  const { t } = useI18n();
  const [email, setEmail] = useState(desktopLocalMode ? '' : 'aylin.kaya@agrobiotech.local');
  const [password, setPassword] = useState(desktopLocalMode ? '' : 'BiotechLab!2026');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);
    try {
      await onLogin(email, password);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('auth.errorFallback')
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-topbar">
        <div className="login-topbar-brand">
          <span className="topbar-brand-dot" aria-hidden="true" />
          <span className="login-topbar-name">AGRO-BIOTECH LIMS</span>
          <span className="login-topbar-version mono-code">v1.0.0</span>
        </div>

        <div className="login-topbar-actions">
          <LanguageSwitcher testId="login-lang-switcher" />
          <button
            type="button"
            className="login-theme-btn"
            data-testid="login-theme-toggle"
            aria-label={theme === 'dark' ? t('common.lightTheme') : t('common.darkTheme')}
            title={theme === 'dark' ? t('common.lightThemeTitle') : t('common.darkThemeTitle')}
            onClick={toggleTheme}
          >
            {theme === 'light' ? (
              <>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  data-theme-icon="moon"
                  aria-hidden="true"
                >
                  <path d="M13.2 9.9A5.5 5.5 0 0 1 6.1 2.8a5.5 5.5 0 1 0 7.1 7.1Z" />
                </svg>
                <span>{t('common.darkTheme')}</span>
              </>
            ) : (
              <>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  data-theme-icon="sun"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="8" r="3" />
                  <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.58 3.58l1.06 1.06M11.36 11.36l1.06 1.06M12.42 3.58l-1.06 1.06M4.64 11.36l-1.06 1.06" />
                </svg>
                <span>{t('common.lightTheme')}</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="login-stage">
        <div className="login-card">
          <div className="login-header">
            <div className="login-header-meta">
              <span className="brand-badge">{t('auth.brandBadge')}</span>
              <span className="health-pill">
                <span
                  className={`status-dot ${health?.status === 'ok' ? 'online' : 'offline'}`}
                />
                <span>
                  {health?.status === 'ok'
                    ? t('auth.dbConnected', { database: health.database })
                    : t('auth.systemChecking')}
                </span>
              </span>
            </div>
            <h1>{t('auth.title')}</h1>
            <p className="subtitle">{t('auth.subtitle')}</p>
          </div>

          <form onSubmit={handleSubmit} className="login-form">
            {errorMessage && (
              <div className="error-banner" role="alert">
                {errorMessage}
              </div>
            )}

            <div className="form-group">
              <label htmlFor="email-input">{t('auth.emailLabel')}</label>
              <input
                id="email-input"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('auth.emailPlaceholder')}
              />
            </div>

            <div className="form-group">
              <label htmlFor="password-input">{t('auth.passwordLabel')}</label>
              <input
                id="password-input"
                type="password"
                required
                minLength={8}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <button type="submit" className="primary-btn login-submit-btn" disabled={submitting}>
              {submitting ? t('auth.submitLoading') : t('auth.submitIdle')}
            </button>
          </form>

          {!desktopLocalMode && (
            <div className="dev-accounts-panel">
              <h3>{t('auth.devAccountsTitle')}</h3>
              <p className="dev-note">
                {t('auth.devAccountsNotePrefix')}{' '}
                <code className="mono-code">BiotechLab!2026</code>
                {t('auth.devAccountsNoteSuffix')}
              </p>
              <div className="demo-account-list">
                {DEMO_ACCOUNTS.map((acct) => (
                  <button
                    key={acct.email}
                    type="button"
                    className={`demo-account-btn ${email === acct.email ? 'selected' : ''}`}
                    onClick={() => {
                      setEmail(acct.email);
                      setPassword('BiotechLab!2026');
                      setErrorMessage(null);
                    }}
                  >
                    <div className="demo-account-top">
                      <strong>{acct.name}</strong>
                      <span className="demo-role-tag">{t(acct.labelKey)}</span>
                    </div>
                    <div className="demo-email">{acct.email}</div>
                    <div className="demo-scope">{t(acct.scopeKey)}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

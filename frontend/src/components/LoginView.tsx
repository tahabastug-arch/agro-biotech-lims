import React, { useState } from 'react';
import { useTheme } from '../hooks/useTheme.js';
import type { HealthResponse } from '../types/api.js';

interface LoginViewProps {
  health: HealthResponse | null;
  desktopLocalMode?: boolean;
  onLogin: (email: string, password: string) => Promise<void>;
}

const DEMO_ACCOUNTS = [
  {
    label: 'Baş Araştırmacı (PI) — Çoklu Laboratuvar Üyeliği',
    name: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
    scopeNote: 'Genomik Lab (3 proje, patent dahil) + Fitopatoloji Lab (1 proje)',
  },
  {
    label: 'Moleküler Biyoloji Araştırmacısı',
    name: 'Dr. Emre Demir',
    email: 'emre.demir@agrobiotech.local',
    scopeNote: 'Genomik Lab (yalnızca yetkili olduğu 2 proje; patent projesi RLS ile gizli)',
  },
  {
    label: 'Fitopatoloji Baş Araştırmacısı',
    name: 'Doç. Dr. Selin Acar',
    email: 'selin.acar@agrobiotech.local',
    scopeNote: 'Fitopatoloji Lab (yalnızca kendi laboratuvarının projeleri)',
  },
];

export const LoginView: React.FC<LoginViewProps> = ({
  health,
  desktopLocalMode = false,
  onLogin,
}) => {
  const { theme, toggleTheme } = useTheme();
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
        err instanceof Error ? err.message : 'Giriş sırasında bir hata oluştu.'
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
          <span className="login-topbar-version mono-code">v1.0.0-rc.6</span>
        </div>

        <button
          type="button"
          className="login-theme-btn"
          data-testid="login-theme-toggle"
          aria-label={theme === 'dark' ? 'Açık Tema' : 'Koyu Tema'}
          title={
            theme === 'dark'
              ? 'Açık Tema (Precision Lab)'
              : 'Koyu Tema (Instrument Studio)'
          }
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
              <span>Koyu Tema</span>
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
              <span>Açık Tema</span>
            </>
          )}
        </button>
      </div>

      <div className="login-stage">
        <div className="login-card">
          <div className="login-header">
            <div className="login-header-meta">
              <span className="brand-badge">LABORATUVAR YÖNETİM PLATFORMU</span>
              <span className="health-pill">
                <span
                  className={`status-dot ${health?.status === 'ok' ? 'online' : 'offline'}`}
                />
                <span>
                  {health?.status === 'ok'
                    ? `PostgreSQL Bağlı (${health.database})`
                    : 'Sistem Kontrol Ediliyor'}
                </span>
              </span>
            </div>
            <h1>Araştırma Oturumu Açın</h1>
            <p className="subtitle">
              Çoklu laboratuvar yetkilendirmesi, deney ve numune izlenebilirliği, PostgreSQL
              FORCE RLS tabanlı veri izolasyonu.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="login-form">
            {errorMessage && (
              <div className="error-banner" role="alert">
                {errorMessage}
              </div>
            )}

            <div className="form-group">
              <label htmlFor="email-input">Kurumsal E-posta</label>
              <input
                id="email-input"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ornek@agrobiotech.local"
              />
            </div>

            <div className="form-group">
              <label htmlFor="password-input">Parola</label>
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
              {submitting ? 'Doğrulanıyor...' : 'Güvenli Oturum Aç'}
            </button>
          </form>

          {!desktopLocalMode && (
            <div className="dev-accounts-panel">
              <h3>Yerel Geliştirme Test Hesapları</h3>
              <p className="dev-note">
                Farklı laboratuvar ve RLS sınırlarını test etmek için bir hesap seçin (Parola:{' '}
                <code className="mono-code">BiotechLab!2026</code>):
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
                      <span className="demo-role-tag">{acct.label}</span>
                    </div>
                    <div className="demo-email">{acct.email}</div>
                    <div className="demo-scope">{acct.scopeNote}</div>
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

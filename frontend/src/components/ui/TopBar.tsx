import React, { useEffect, useRef, useState } from 'react';
import type { ThemeMode } from '../../hooks/useTheme.js';
import type {
  AuthSessionPayload,
  LabRole,
} from '../../types/api.js';

export const ROLE_LABELS: Record<LabRole, string> = {
  lab_admin: 'Laboratuvar Yöneticisi',
  principal_investigator: 'Baş Araştırmacı (PI)',
  researcher: 'Araştırmacı',
  analyst: 'Analist',
  technician: 'Laboratuvar Teknisyeni',
  quality_manager: 'Kalite Yöneticisi',
  viewer: 'Gözlemci',
};

export interface TopBarProps {
  session: AuthSessionPayload;
  activeSectionTitle: string;
  sidebarCollapsed: boolean;
  switchingLab: boolean;
  theme: ThemeMode;
  onToggleSidebar: () => void;
  onLabChange: (labId: string) => void;
  onOpenCommandPalette: () => void;
  onToggleTheme: () => void;
  onLogout: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  session,
  activeSectionTitle,
  sidebarCollapsed,
  switchingLab,
  theme,
  onToggleSidebar,
  onLabChange,
  onOpenCommandPalette,
  onToggleTheme,
  onLogout,
}) => {
  const [rlsOpen, setRlsOpen] = useState(false);
  const rlsContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!rlsOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRlsOpen(false);
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const container = rlsContainerRef.current;
      const target = event.target as Node | null;
      if (container && target && typeof container.contains === 'function' && !container.contains(target)) {
        setRlsOpen(false);
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('mousedown', handlePointerDown);
    }
    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('keydown', handleKeyDown);
        window.removeEventListener('mousedown', handlePointerDown);
      }
    };
  }, [rlsOpen]);

  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent ?? '');
  const shortcutHint = isMac ? '⌘K' : 'Ctrl+K';

  return (
    <header className="app-topbar" data-testid="app-topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="topbar-icon-btn"
          data-testid="sidebar-toggle-btn"
          aria-label={sidebarCollapsed ? 'Sol menüyü genişlet' : 'Sol menüyü daralt'}
          title={sidebarCollapsed ? 'Sol menüyü genişlet' : 'Sol menüyü daralt'}
          aria-expanded={!sidebarCollapsed}
          onClick={onToggleSidebar}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.6" />
            <path d="M5.75 2.25v11.5" />
          </svg>
        </button>

        <span className="topbar-brand-mark" title="Agro-Biotech LIMS">
          <span className="topbar-brand-dot" aria-hidden="true" />
          <span className="topbar-brand-text">LIMS</span>
        </span>

        <span className="topbar-sep" aria-hidden="true">
          /
        </span>

        {session.memberships.length > 1 ? (
          <div className="topbar-lab-picker">
            <label htmlFor="lab-select" className="sr-only">
              Aktif Laboratuvar Bağlamı
            </label>
            <select
              id="lab-select"
              className="topbar-lab-select"
              value={session.activeLab.id}
              disabled={switchingLab}
              onChange={(e) => onLabChange(e.target.value)}
            >
              {session.memberships.map((m) => (
                <option key={m.labId} value={m.labId}>
                  {m.labCode} — {m.labName} ({ROLE_LABELS[m.role]})
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="topbar-lab-static" title={`${session.activeLab.name} · ${session.activeLab.department}`}>
            <span className="topbar-lab-code mono-code">{session.activeLab.code}</span>
            <span className="topbar-lab-name">{session.activeLab.name}</span>
          </div>
        )}

        <span className="topbar-sep topbar-section-sep" aria-hidden="true">
          /
        </span>
        <h1 className="topbar-section-title" data-testid="topbar-section-title">
          {activeSectionTitle}
        </h1>
      </div>

      <div className="topbar-center">
        <button
          type="button"
          className="topbar-cmd-trigger"
          data-testid="command-palette-trigger"
          aria-label="Hızlı komut paletini aç"
          onClick={onOpenCommandPalette}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="7.25" cy="7.25" r="4.75" />
            <path d="m13.75 13.75-3.1-3.1" />
          </svg>
          <span className="topbar-cmd-placeholder">Modül veya işlem ara...</span>
          <kbd className="topbar-kbd mono-code">{shortcutHint}</kbd>
        </button>
      </div>

      <div className="topbar-right">
        <div className="topbar-rls-wrap" ref={rlsContainerRef}>
          <button
            type="button"
            className={`topbar-rls-btn${rlsOpen ? ' active' : ''}`}
            data-testid="rls-status-btn"
            aria-expanded={rlsOpen}
            aria-haspopup="dialog"
            title="Oturum ve RLS güvenlik ayrıntıları"
            onClick={() => setRlsOpen((prev) => !prev)}
          >
            <span className="topbar-rls-dot" aria-hidden="true" />
            <span>RLS Aktif</span>
          </button>

          {rlsOpen && (
            <div
              className="topbar-rls-popover"
              role="dialog"
              aria-label="Oturum ve RLS Güvenlik Ayrıntıları"
              data-testid="rls-popover"
            >
              <div className="rls-popover-header">
                <span className="rls-popover-title">Oturum &amp; RLS İzolasyonu</span>
                <span className="rls-popover-pill">Doğrulandı</span>
              </div>
              <dl className="rls-popover-list">
                <div>
                  <dt>Veritabanı Rolü</dt>
                  <dd className="mono-code">lims_app (NOBYPASSRLS)</dd>
                </div>
                <div>
                  <dt>Satır Düzeyi Güvenlik</dt>
                  <dd className="mono-code">FORCE RLS</dd>
                </div>
                <div>
                  <dt>Oturum Bağlamı</dt>
                  <dd className="mono-code">app.current_session_token_hash</dd>
                </div>
                <div>
                  <dt>Aktif Laboratuvar ID</dt>
                  <dd className="mono-code">{session.activeLab.id}</dd>
                </div>
                <div>
                  <dt>Aktif Rol / Üyelik</dt>
                  <dd>
                    {ROLE_LABELS[session.activeLab.role]} · {session.memberships.length} lab
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </div>

        <button
          type="button"
          className="topbar-icon-btn"
          data-testid="theme-toggle-btn"
          aria-label={theme === 'dark' ? 'Açık Tema' : 'Koyu Tema'}
          title={
            theme === 'dark'
              ? 'Açık Tema (Precision Lab)'
              : 'Koyu Tema (Instrument Studio)'
          }
          onClick={onToggleTheme}
        >
          {theme === 'light' ? (
            <svg
              width="16"
              height="16"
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
          ) : (
            <svg
              width="16"
              height="16"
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
          )}
        </button>

        <div className="topbar-user" title={`${session.user.fullName} (${session.user.email})`}>
          <span className="topbar-user-name">{session.user.fullName}</span>
          <span className="topbar-user-role">{ROLE_LABELS[session.activeLab.role]}</span>
        </div>

        <button
          type="button"
          className="topbar-logout-btn"
          data-testid="logout-btn"
          onClick={onLogout}
          title="Güvenli Çıkış"
        >
          Çıkış
        </button>
      </div>
    </header>
  );
};

import React from 'react';
import type { ThemeMode } from '../../hooks/useTheme.js';
import { useI18n, type TranslationKey } from '../../i18n/index.js';
import type {
  AuthSessionPayload,
  LabRole,
  UnifiedNotificationItem,
} from '../../types/api.js';
import { NotificationCenterPopover } from '../NotificationCenterPopover.js';
import { UiTooltip } from './UiTooltip.js';

export const ROLE_LABELS: Record<LabRole, string> = {
  lab_admin: 'Laboratuvar Yöneticisi',
  principal_investigator: 'Baş Araştırmacı (PI)',
  researcher: 'Araştırmacı',
  analyst: 'Analist',
  technician: 'Laboratuvar Teknisyeni',
  quality_manager: 'Kalite Yöneticisi',
  viewer: 'Gözlemci',
};

const ROLE_KEYS: Record<LabRole, TranslationKey> = {
  lab_admin: 'topbar.role.lab_admin',
  principal_investigator: 'topbar.role.principal_investigator',
  researcher: 'topbar.role.researcher',
  analyst: 'topbar.role.analyst',
  technician: 'topbar.role.technician',
  quality_manager: 'topbar.role.quality_manager',
  viewer: 'topbar.role.viewer',
};

export function getRoleLabel(
  role: LabRole,
  t: (key: TranslationKey) => string
): string {
  return t(ROLE_KEYS[role]);
}

export interface TopBarProps {
  session: AuthSessionPayload;
  activeSectionTitle: string;
  sidebarCollapsed: boolean;
  theme: ThemeMode;
  onToggleSidebar: () => void;
  onOpenCommandPalette: () => void;
  onOpenQuickScan?: () => void;
  onNavigateNotification?: (item: UnifiedNotificationItem) => void;
  onToggleTheme: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  session,
  activeSectionTitle,
  sidebarCollapsed,
  theme,
  onToggleSidebar,
  onOpenCommandPalette,
  onOpenQuickScan,
  onNavigateNotification,
  onToggleTheme,
}) => {
  const { t } = useI18n();
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent ?? '');
  const shortcutHint = isMac ? '⌘K' : 'Ctrl+K';

  return (
    <header className="app-topbar" data-testid="app-topbar">
      <div className="topbar-left">
        <UiTooltip
          content={sidebarCollapsed ? t('topbar.expandSidebar') : t('topbar.collapseSidebar')}
        >
          <button
            type="button"
            className="topbar-icon-btn"
            data-testid="sidebar-toggle-btn"
            aria-label={sidebarCollapsed ? t('topbar.expandSidebar') : t('topbar.collapseSidebar')}
            title={sidebarCollapsed ? t('topbar.expandSidebar') : t('topbar.collapseSidebar')}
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
        </UiTooltip>

        <h1 className="topbar-section-title" data-testid="topbar-section-title">
          {activeSectionTitle}
        </h1>
      </div>

      <div className="topbar-center">
        <UiTooltip content={t('topbar.commandPaletteAria')} shortcut={shortcutHint}>
          <button
            type="button"
            className="topbar-cmd-trigger"
            data-testid="command-palette-trigger"
            aria-label={t('topbar.commandPaletteAria')}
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
            <span className="topbar-cmd-placeholder">{t('topbar.commandPalettePlaceholder')}</span>
            <kbd className="topbar-kbd mono-code">{shortcutHint}</kbd>
          </button>
        </UiTooltip>
      </div>

      <div className="topbar-right">
        {onOpenQuickScan && (
          <UiTooltip content={t('topbar.quickScanTitle')}>
            <button
              type="button"
              className="topbar-icon-btn"
              data-testid="quick-scan-trigger-btn"
              aria-label={t('topbar.quickScanAria')}
              title={t('topbar.quickScanTitle')}
              onClick={onOpenQuickScan}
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
                <path d="M2 5V3a1 1 0 0 1 1-1h2M11 2h2a1 1 0 0 1 1 1v2M14 11v2a1 1 0 0 1-1 1h-2M5 14H3a1 1 0 0 1-1-1v-2" />
                <path d="M5 5.5v5M7.5 5.5v5M10.5 5.5v5" />
              </svg>
            </button>
          </UiTooltip>
        )}

        {onNavigateNotification && (
          <NotificationCenterPopover
            activeLabId={session.activeLab.id}
            onNavigateNotification={onNavigateNotification}
          />
        )}

        <UiTooltip
          content={theme === 'dark' ? t('common.lightThemeTitle') : t('common.darkThemeTitle')}
        >
          <button
            type="button"
            className="topbar-icon-btn"
            data-testid="theme-toggle-btn"
            aria-label={theme === 'dark' ? t('common.lightTheme') : t('common.darkTheme')}
            title={theme === 'dark' ? t('common.lightThemeTitle') : t('common.darkThemeTitle')}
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
        </UiTooltip>
      </div>
    </header>
  );
};

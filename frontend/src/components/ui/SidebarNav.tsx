import React, { useEffect, useRef, useState } from 'react';
import type { ThemeMode } from '../../hooks/useTheme.js';
import { useI18n } from '../../i18n/index.js';
import {
  getLifecycleBadgeLabel,
  resolveModuleDisplayName,
  resolveSidebarGroupLabel,
  type ResolvedModuleNavItem,
  type SidebarGroupKey,
} from '../../modules/moduleRegistry.js';
import type { AuthSessionPayload } from '../../types/api.js';
import { getRoleLabel } from './TopBar.js';
import { UiDropdownMenu } from './UiDropdownMenu.js';
import { UiSelect } from './UiSelect.js';

export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'agrolims-sidebar-collapsed';

export interface SidebarGroupDefinition {
  key: SidebarGroupKey;
  label: string;
}

export const SIDEBAR_GROUPS: readonly SidebarGroupDefinition[] = [
  { key: 'research', label: 'Araştırma' },
  { key: 'laboratory', label: 'Laboratuvar' },
  { key: 'data_quality', label: 'Veri & Kalite' },
  { key: 'disciplines_admin', label: 'Disiplinler & Yönetim' },
];

const RESEARCH_ORDER = ['workflows', 'projects', 'experiments', 'eln'];
const LABORATORY_ORDER = ['samples', 'worklists', 'inventory', 'equipment', 'activities'];
const DATA_QUALITY_ORDER = ['datasets', 'analyses', 'quality'];

export function resolveSidebarGroup(mod: ResolvedModuleNavItem): SidebarGroupKey {
  if (mod.sidebarGroup) {
    return mod.sidebarGroup;
  }
  if (mod.navigationGroup === 'discipline' || mod.navigationGroup === 'governance') {
    return 'disciplines_admin';
  }
  if (RESEARCH_ORDER.includes(mod.tabKey)) return 'research';
  if (LABORATORY_ORDER.includes(mod.tabKey)) return 'laboratory';
  if (DATA_QUALITY_ORDER.includes(mod.tabKey)) return 'data_quality';
  return 'disciplines_admin';
}

function getWithinGroupSortRank(group: SidebarGroupKey, mod: ResolvedModuleNavItem): number {
  if (group === 'research') {
    const idx = RESEARCH_ORDER.indexOf(mod.tabKey);
    return idx >= 0 ? idx : 100 + mod.order;
  }
  if (group === 'laboratory') {
    const idx = LABORATORY_ORDER.indexOf(mod.tabKey);
    return idx >= 0 ? idx : 100 + mod.order;
  }
  if (group === 'data_quality') {
    const idx = DATA_QUALITY_ORDER.indexOf(mod.tabKey);
    return idx >= 0 ? idx : 100 + mod.order;
  }
  if (mod.navigationGroup === 'discipline') {
    return mod.order;
  }
  return 1000 + mod.order;
}

export function groupModulesForSidebar(
  modules: ResolvedModuleNavItem[]
): Array<{ group: SidebarGroupDefinition; items: ResolvedModuleNavItem[] }> {
  const buckets = new Map<SidebarGroupKey, ResolvedModuleNavItem[]>(
    SIDEBAR_GROUPS.map((g) => [g.key, []])
  );

  for (const mod of modules) {
    const groupKey = resolveSidebarGroup(mod);
    buckets.get(groupKey)!.push(mod);
  }

  return SIDEBAR_GROUPS.map((group) => ({
    group,
    items: (buckets.get(group.key) ?? []).sort(
      (a, b) => getWithinGroupSortRank(group.key, a) - getWithinGroupSortRank(group.key, b)
    ),
  })).filter((entry) => entry.items.length > 0);
}

function getInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

export const NavIcon: React.FC<{ name: string; className?: string }> = ({ name, className }) => {
  const common = {
    width: 16,
    height: 16,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    className: className ? `nav-icon ${className}` : 'nav-icon',
  };

  switch (name) {
    case 'workflow':
      return (
        <svg {...common}>
          <circle cx="3.5" cy="3.5" r="1.75" />
          <circle cx="12.5" cy="3.5" r="1.75" />
          <circle cx="8" cy="12.5" r="1.75" />
          <path d="M5.25 3.5h5.5M4.5 5l2.6 5.8M11.5 5L8.9 10.8" />
        </svg>
      );
    case 'folder':
      return (
        <svg {...common}>
          <path d="M2 4.25A1.25 1.25 0 0 1 3.25 3h3l1.4 1.5h5.1A1.25 1.25 0 0 1 14 5.75v6A1.25 1.25 0 0 1 12.75 13h-9.5A1.25 1.25 0 0 1 2 11.75v-7.5Z" />
        </svg>
      );
    case 'flask':
      return (
        <svg {...common}>
          <path d="M6 2h4M6.75 2v3.7L3.1 12a1.3 1.3 0 0 0 1.13 1.95h7.54A1.3 1.3 0 0 0 12.9 12L9.25 5.7V2" />
          <path d="M5 9.75h6" />
        </svg>
      );
    case 'notebook':
      return (
        <svg {...common}>
          <rect x="3" y="2" width="10.5" height="12" rx="1.4" />
          <path d="M5.5 2v12M7.75 5.5h3.5M7.75 8.25h3.5" />
        </svg>
      );
    case 'vial':
      return (
        <svg {...common}>
          <path d="M9.75 2.25 13.75 6.25M10.75 3.25l-6.6 6.6a2.12 2.12 0 1 0 3 3l6.6-6.6" />
          <path d="M6.25 7.75h3" />
        </svg>
      );
    case 'boxes':
      return (
        <svg {...common}>
          <path d="M8 2 13.25 5v6L8 14l-5.25-3V5L8 2Z" />
          <path d="M2.75 5 8 8l5.25-3M8 8v6" />
        </svg>
      );
    case 'microscope':
      return (
        <svg {...common}>
          <path d="M6.5 2.5h2.5v4.25H6.5zM5.5 6.75h4.5M8 6.75a3.5 3.5 0 0 1 3.5 3.5v1.25M3.5 13.5h9M5 10.5h3.5" />
        </svg>
      );
    case 'activity':
      return (
        <svg {...common}>
          <path d="M1.75 8h2.5l1.6-4.25L9.1 12.25 10.85 8h3.4" />
        </svg>
      );
    case 'database':
      return (
        <svg {...common}>
          <ellipse cx="8" cy="3.75" rx="5.25" ry="1.75" />
          <path d="M2.75 3.75v8.5c0 .97 2.35 1.75 5.25 1.75s5.25-.78 5.25-1.75v-8.5" />
          <path d="M2.75 8c0 .97 2.35 1.75 5.25 1.75s5.25-.78 5.25-1.75" />
        </svg>
      );
    case 'chart':
      return (
        <svg {...common}>
          <path d="M2.5 13.25h11M4.25 13.25V8.75M8 13.25V4.25M11.75 13.25V6.75" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...common}>
          <path d="M8 2 13 4v3.8c0 3.05-2.1 5.15-5 6.2-2.9-1.05-5-3.15-5-6.2V4l5-2Z" />
          <path d="m5.8 8.1 1.45 1.45 2.95-3.05" />
        </svg>
      );
    case 'sprout':
      return (
        <svg {...common}>
          <path d="M8 13.75V7.5" />
          <path d="M8 8.5C8 5.5 10.2 3.5 13.25 3.5c0 3-2 5-5.25 5Z" />
          <path d="M8 10C8 7.5 6 5.75 2.75 5.75c0 2.75 1.85 4.25 5.25 4.25Z" />
        </svg>
      );
    case 'atom':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="1.25" />
          <ellipse cx="8" cy="8" rx="5.75" ry="2.4" transform="rotate(35 8 8)" />
          <ellipse cx="8" cy="8" rx="5.75" ry="2.4" transform="rotate(-35 8 8)" />
        </svg>
      );
    case 'dna':
      return (
        <svg {...common}>
          <path d="M4.5 2c0 3.2 7 3.2 7 6.5S4.5 11.8 4.5 14" />
          <path d="M11.5 2c0 3.2-7 3.2-7 6.5s7 3.3 7 5.5" />
          <path d="M5.5 4.25h5M6 8h4M5.5 11.75h5" />
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          <rect x="2" y="2" width="12" height="12" rx="1.4" />
          <circle cx="5.2" cy="5.2" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="8" cy="5.2" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="10.8" cy="5.2" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="5.2" cy="8" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="8" cy="8" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="10.8" cy="8" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="5.2" cy="10.8" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="8" cy="10.8" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="10.8" cy="10.8" r="0.85" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="2.25" />
          <path d="M8 2v1.4M8 12.6V14M2 8h1.4M12.6 8H14M3.75 3.75l1 1M11.25 11.25l1 1M12.25 3.75l-1 1M4.75 11.25l-1 1" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="0.8" />
          <rect x="9" y="2.5" width="4.5" height="4.5" rx="0.8" />
          <rect x="2.5" y="9" width="4.5" height="4.5" rx="0.8" />
          <rect x="9" y="9" width="4.5" height="4.5" rx="0.8" />
        </svg>
      );
  }
};

export interface SidebarNavProps {
  session?: AuthSessionPayload;
  modules: ResolvedModuleNavItem[];
  activeTabKey: string;
  projectsCount: number;
  collapsed: boolean;
  mobileOpen: boolean;
  switchingLab?: boolean;
  theme?: ThemeMode;
  onSelectTab: (tabKey: string) => void;
  onCloseMobile: () => void;
  onLabChange?: (labId: string) => void;
  onToggleTheme?: () => void;
  onLogout?: () => void;
}

export const SidebarNav: React.FC<SidebarNavProps> = ({
  session,
  modules,
  activeTabKey,
  projectsCount,
  collapsed,
  mobileOpen,
  switchingLab = false,
  theme = 'light',
  onSelectTab,
  onCloseMobile,
  onLabChange,
  onToggleTheme,
  onLogout,
}) => {
  const { locale, setLocale, t } = useI18n();
  const grouped = groupModulesForSidebar(modules);
  const [rlsOpen, setRlsOpen] = useState(false);
  const rlsPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!rlsOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRlsOpen(false);
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const container = rlsPopoverRef.current;
      const target = event.target as Node | null;
      if (
        container &&
        target &&
        typeof container.contains === 'function' &&
        !container.contains(target)
      ) {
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

  const roleLabel = session ? getRoleLabel(session.activeLab.role, t) : '';
  const nextLocale = locale === 'tr' ? 'en' : 'tr';

  return (
    <>
      {mobileOpen && (
        <div
          className="app-sidebar-backdrop"
          aria-hidden="true"
          onClick={onCloseMobile}
        />
      )}
      <aside
        className={`app-sidebar${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`}
        data-testid="app-sidebar"
        data-collapsed={collapsed ? 'true' : 'false'}
      >
        <div className="sidebar-traffic-spacer" aria-hidden="true" />

        {session && (
          <div className="sidebar-header">
            <div className="sidebar-brand" title="Agro-Biotech LIMS">
              <span className="sidebar-brand-mark" aria-hidden="true">
                <span className="sidebar-brand-dot" />
              </span>
              <span className="sidebar-brand-name">Agro-Biotech LIMS</span>
            </div>

            <div className="sidebar-lab-block">
              {session.memberships.length > 1 && onLabChange ? (
                <UiSelect
                  id="lab-select"
                  testId="sidebar-lab-select"
                  size="sm"
                  ariaLabel={t('topbar.activeLabContext')}
                  value={session.activeLab.id}
                  disabled={switchingLab}
                  onValueChange={onLabChange}
                  className="sidebar-lab-select"
                  options={session.memberships.map((m) => ({
                    value: m.labId,
                    label: `${m.labCode} — ${m.labName}`,
                  }))}
                />
              ) : (
                <div
                  className="sidebar-lab-static"
                  title={`${session.activeLab.name} · ${session.activeLab.department}`}
                >
                  <span className="sidebar-lab-code mono-code">{session.activeLab.code}</span>
                  <span className="sidebar-lab-name">{session.activeLab.name}</span>
                </div>
              )}
            </div>
          </div>
        )}

        <nav
          className="sidebar-nav"
          aria-label={t('nav.ariaLabel')}
          role="tablist"
          aria-orientation="vertical"
        >
          {grouped.map(({ group, items }) => {
            const localizedGroupLabel = resolveSidebarGroupLabel(group.key, locale);
            return (
              <div
                key={group.key}
                className="sidebar-group"
                data-sidebar-group={group.key}
              >
                <div className="sidebar-group-label" aria-hidden={collapsed}>
                  {localizedGroupLabel}
                </div>
                <div className="sidebar-group-items">
                  {items.map((mod) => {
                    const displayName = resolveModuleDisplayName(mod, locale);
                    const count = mod.badgeCount?.({ projectsCount });
                    const lifecycleBadge = getLifecycleBadgeLabel(mod.lifecycleStatus, locale);
                    const isSelected = activeTabKey === mod.tabKey;
                    const tooltipParts = [displayName];
                    if (typeof count === 'number') tooltipParts.push(`(${count})`);
                    if (lifecycleBadge) tooltipParts.push(`[${lifecycleBadge}]`);
                    const fullLabel = tooltipParts.join(' ');

                    return (
                      <button
                        key={mod.tabKey}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        aria-label={fullLabel}
                        title={collapsed ? fullLabel : undefined}
                        data-module-key={mod.moduleKey}
                        data-tab-key={mod.tabKey}
                        data-lifecycle-status={mod.lifecycleStatus}
                        className={`sidebar-nav-item${isSelected ? ' active' : ''}`}
                        onClick={() => {
                          onSelectTab(mod.tabKey);
                          onCloseMobile();
                        }}
                      >
                        <span className="sidebar-nav-icon">
                          <NavIcon name={mod.icon} />
                        </span>
                        <span className="sidebar-nav-label">{displayName}</span>
                        {typeof count === 'number' && (
                          <span className="sidebar-nav-badge mono-code">{count}</span>
                        )}
                        {lifecycleBadge && !collapsed && (
                          <span
                            className="sidebar-nav-lifecycle"
                            title={lifecycleBadge}
                          >
                            {mod.lifecycleStatus === 'disabled_readonly' ? 'RO' : '!'}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {session && (
          <div className="sidebar-footer" ref={rlsPopoverRef}>
            {rlsOpen && (
              <div
                className="sidebar-rls-popover"
                role="dialog"
                aria-label={t('topbar.rlsPopoverAria')}
                data-testid="rls-popover"
              >
                <div className="rls-popover-header">
                  <span className="rls-popover-title">{t('topbar.rlsPopoverTitle')}</span>
                  <span className="rls-popover-pill">{t('topbar.rlsVerified')}</span>
                </div>
                <dl className="rls-popover-list">
                  <div>
                    <dt>{t('topbar.rlsDbRole')}</dt>
                    <dd className="mono-code">lims_app (NOBYPASSRLS)</dd>
                  </div>
                  <div>
                    <dt>{t('topbar.rlsRowLevelSecurity')}</dt>
                    <dd className="mono-code">FORCE RLS</dd>
                  </div>
                  <div>
                    <dt>{t('topbar.rlsSessionContext')}</dt>
                    <dd className="mono-code">app.current_session_token_hash</dd>
                  </div>
                  <div>
                    <dt>{t('topbar.rlsActiveLabId')}</dt>
                    <dd className="mono-code">{session.activeLab.id}</dd>
                  </div>
                  <div>
                    <dt>{t('topbar.rlsActiveRoleMembership')}</dt>
                    <dd>
                      {roleLabel} · {t('topbar.labsCount', { count: session.memberships.length })}
                    </dd>
                  </div>
                </dl>
              </div>
            )}

            <UiDropdownMenu
              side="top"
              align="start"
              sideOffset={8}
              ariaLabel={t('topbar.accountMenuAria')}
              contentTestId="sidebar-account-menu"
              label={
                <span className="sidebar-account-menu-header">
                  <span>{session.user.fullName}</span>
                  <span className="sidebar-account-menu-email">{session.user.email}</span>
                </span>
              }
              items={[
                ...(onToggleTheme
                  ? [
                      {
                        id: 'theme',
                        testId: 'account-menu-theme',
                        label:
                          theme === 'dark' ? t('common.lightTheme') : t('common.darkTheme'),
                        shortcut: theme === 'dark' ? '☀' : '☾',
                        onSelect: onToggleTheme,
                      },
                    ]
                  : []),
                {
                  id: 'language',
                  testId: 'account-menu-lang',
                  label: t('topbar.accountSwitchLanguage'),
                  shortcut: locale.toUpperCase(),
                  onSelect: () => setLocale(nextLocale),
                },
                {
                  id: 'rls',
                  testId: 'rls-status-btn',
                  label: t('topbar.rlsActive'),
                  shortcut: 'RLS',
                  onSelect: () => setRlsOpen((prev) => !prev),
                },
                ...(onLogout
                  ? [
                      {
                        id: 'logout',
                        testId: 'logout-btn',
                        label: t('topbar.logoutLabel'),
                        danger: true,
                        onSelect: onLogout,
                      },
                    ]
                  : []),
              ]}
              trigger={
                <button
                  type="button"
                  className="sidebar-profile-trigger"
                  data-testid="sidebar-account-trigger"
                  aria-label={t('topbar.accountMenuAria')}
                  title={`${session.user.fullName} · ${roleLabel} · ${t('topbar.rlsActive')}`}
                >
                  <span className="sidebar-avatar" aria-hidden="true">
                    {getInitials(session.user.fullName)}
                    <span className="sidebar-rls-indicator" />
                  </span>
                  <span className="sidebar-profile-meta">
                    <span className="sidebar-profile-name">{session.user.fullName}</span>
                    <span className="sidebar-profile-sub">
                      <span className="sidebar-profile-role">{roleLabel}</span>
                      <span className="sidebar-profile-dot" aria-hidden="true">·</span>
                      <span className="sidebar-profile-rls">{t('topbar.rlsActive')}</span>
                    </span>
                  </span>
                  <svg
                    className="sidebar-profile-chevron"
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
                    <path d="m5 6.5 3-3 3 3M5 9.5l3 3 3-3" />
                  </svg>
                </button>
              }
            />
          </div>
        )}
      </aside>
    </>
  );
};

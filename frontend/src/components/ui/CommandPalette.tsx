import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Command } from 'cmdk';
import type { ThemeMode } from '../../hooks/useTheme.js';
import { useI18n } from '../../i18n/index.js';
import {
  resolveModuleDescription,
  resolveModuleDisplayName,
  resolveSidebarGroupLabel,
  type ResolvedModuleNavItem,
} from '../../modules/moduleRegistry.js';
import type { UserLabMembership } from '../../types/api.js';
import { isFullBrowserDom } from '../../utils/domEnv.js';
import { NavIcon, resolveSidebarGroup } from './SidebarNav.js';
import { getRoleLabel } from './TopBar.js';

export interface CommandPaletteProps {
  open: boolean;
  modules: ResolvedModuleNavItem[];
  activeTabKey: string;
  memberships: UserLabMembership[];
  activeLabId: string;
  theme: ThemeMode;
  onClose: () => void;
  onSelectModule: (tabKey: string) => void;
  onSwitchLab: (labId: string) => void;
  onToggleTheme: () => void;
  onOpenQuickScan?: () => void;
}

interface PaletteItem {
  id: string;
  categoryKey: 'modules' | 'labs' | 'appearance';
  categoryLabel: string;
  label: string;
  hint?: string;
  icon: string;
  keywords: string;
  isCurrent?: boolean;
  onSelect: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  modules,
  activeTabKey,
  memberships,
  activeLabId,
  theme,
  onClose,
  onSelectModule,
  onSwitchLab,
  onToggleTheme,
  onOpenQuickScan,
}) => {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const useCmdk = isFullBrowserDom();
  const intlLocale = locale === 'tr' ? 'tr-TR' : 'en-US';

  const items = useMemo<PaletteItem[]>(() => {
    const modulesCategory = t('palette.category.modules');
    const labsCategory = t('palette.category.labs');
    const appearanceCategory = t('palette.category.appearance');

    const list: PaletteItem[] = modules.map((mod) => {
      const displayName = resolveModuleDisplayName(mod, locale);
      const description = resolveModuleDescription(mod, locale);
      const groupLabel = resolveSidebarGroupLabel(resolveSidebarGroup(mod), locale);
      return {
        id: `mod:${mod.tabKey}`,
        categoryKey: 'modules',
        categoryLabel: modulesCategory,
        label: displayName,
        hint: groupLabel,
        icon: mod.icon,
        keywords: `${displayName} ${description} ${mod.tabKey} ${mod.moduleKey} ${groupLabel}`,
        isCurrent: mod.tabKey === activeTabKey,
        onSelect: () => {
          onSelectModule(mod.tabKey);
          onClose();
        },
      };
    });

    if (memberships.length > 1) {
      for (const m of memberships) {
        list.push({
          id: `lab:${m.labId}`,
          categoryKey: 'labs',
          categoryLabel: labsCategory,
          label: `${m.labCode} — ${m.labName}`,
          hint: getRoleLabel(m.role, t),
          icon: 'microscope',
          keywords: `${m.labCode} ${m.labName} ${m.department} ${t('palette.labKeywords')}`,
          isCurrent: m.labId === activeLabId,
          onSelect: () => {
            if (m.labId !== activeLabId) {
              onSwitchLab(m.labId);
            }
            onClose();
          },
        });
      }
    }

    if (onOpenQuickScan) {
      list.push({
        id: 'action:quick-scan',
        categoryKey: 'appearance',
        categoryLabel: appearanceCategory,
        label: t('palette.quickScanLabel'),
        hint: t('palette.quickScanHint'),
        icon: 'microscope',
        keywords: t('palette.quickScanKeywords'),
        onSelect: () => {
          onClose();
          onOpenQuickScan();
        },
      });
    }

    list.push({
      id: 'action:toggle-theme',
      categoryKey: 'appearance',
      categoryLabel: appearanceCategory,
      label:
        theme === 'light'
          ? t('palette.toggleThemeToDark')
          : t('palette.toggleThemeToLight'),
      hint: theme === 'light' ? t('palette.darkModeHint') : t('palette.lightModeHint'),
      icon: 'settings',
      keywords: t('palette.toggleThemeKeywords'),
      onSelect: () => {
        onToggleTheme();
        onClose();
      },
    });

    return list;
  }, [
    modules,
    activeTabKey,
    memberships,
    activeLabId,
    theme,
    locale,
    t,
    onSelectModule,
    onSwitchLab,
    onToggleTheme,
    onOpenQuickScan,
    onClose,
  ]);

  const groupedItems = useMemo(() => {
    const groups: Array<{
      key: PaletteItem['categoryKey'];
      label: string;
      items: PaletteItem[];
    }> = [];
    const order: PaletteItem['categoryKey'][] = ['modules', 'labs', 'appearance'];
    for (const key of order) {
      const bucket = items.filter((item) => item.categoryKey === key);
      if (bucket.length > 0) {
        groups.push({
          key,
          label: bucket[0]!.categoryLabel,
          items: bucket,
        });
      }
    }
    return groups;
  }, [items]);

  const filteredItems = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase(intlLocale);
    if (!normalized) return items;
    return items.filter(
      (item) =>
        item.label.toLocaleLowerCase(intlLocale).includes(normalized) ||
        item.keywords.toLocaleLowerCase(intlLocale).includes(normalized)
    );
  }, [items, query, intlLocale]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      if (inputRef.current && typeof inputRef.current.focus === 'function') {
        inputRef.current.focus();
      }
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (useCmdk || filteredItems.length === 0) return;

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filteredItems.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const selected = filteredItems[activeIndex] ?? filteredItems[0];
        selected?.onSelect();
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('keydown', handleKeyDown);
      }
    };
  }, [open, useCmdk, filteredItems, activeIndex, onClose]);

  if (!open) {
    return null;
  }

  const searchIcon = (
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
      <circle cx="7.25" cy="7.25" r="4.75" />
      <path d="m13.75 13.75-3.1-3.1" />
    </svg>
  );

  const footer = (
    <div className="cmd-palette-footer">
      <span>
        <kbd className="mono-code">↑↓</kbd> {t('palette.footerNavigate')}
      </span>
      <span>
        <kbd className="mono-code">↵</kbd> {t('palette.footerSelect')}
      </span>
      <span>
        <kbd className="mono-code">ESC</kbd> {t('palette.footerClose')}
      </span>
    </div>
  );

  if (useCmdk) {
    return (
      <div
        className="cmd-palette-backdrop"
        data-testid="command-palette-backdrop"
        onClick={onClose}
      >
        <Command
          className="cmd-palette-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t('palette.dialogAria')}
          label={t('palette.dialogAria')}
          data-testid="command-palette"
          loop
          filter={(value, search, keywords) => {
            const q = search.trim().toLocaleLowerCase(intlLocale);
            if (!q) return 1;
            const haystack = `${value} ${(keywords ?? []).join(' ')}`.toLocaleLowerCase(intlLocale);
            return haystack.includes(q) ? 1 : 0;
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="cmd-palette-search">
            {searchIcon}
            <Command.Input
              ref={inputRef}
              className="cmd-palette-input"
              data-testid="command-palette-input"
              placeholder={t('palette.searchPlaceholder')}
              value={query}
              onValueChange={setQuery}
              autoFocus
            />
            <kbd className="cmd-palette-esc mono-code">ESC</kbd>
          </div>

          <Command.List
            className="cmd-palette-list"
            aria-label={t('palette.resultsAria')}
          >
            <Command.Empty className="cmd-palette-empty">
              {t('palette.empty')}
            </Command.Empty>

            {groupedItems.map((group) => (
              <Command.Group key={group.key} heading={group.label}>
                {group.items.map((item) => (
                  <Command.Item
                    key={item.id}
                    value={`${item.label} ${item.id}`}
                    keywords={item.keywords.split(/\s+/).filter(Boolean)}
                    data-command-id={item.id}
                    className="cmd-palette-item"
                    onSelect={item.onSelect}
                  >
                    <span className="cmd-palette-item-left">
                      <NavIcon name={item.icon} />
                      <span className="cmd-palette-item-label">{item.label}</span>
                    </span>
                    <span className="cmd-palette-item-right">
                      {item.isCurrent && (
                        <span className="cmd-palette-current">
                          {t('palette.activeBadge')}
                        </span>
                      )}
                      {item.hint && (
                        <span className="cmd-palette-hint">{item.hint}</span>
                      )}
                      {item.categoryKey !== 'modules' && (
                        <span className="cmd-palette-cat">{item.categoryLabel}</span>
                      )}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
          </Command.List>

          {footer}
        </Command>
      </div>
    );
  }

  return (
    <div
      className="cmd-palette-backdrop"
      data-testid="command-palette-backdrop"
      onClick={onClose}
    >
      <div
        className="cmd-palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.dialogAria')}
        data-testid="command-palette"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cmd-palette-search">
          {searchIcon}
          <input
            ref={inputRef}
            type="text"
            className="cmd-palette-input"
            data-testid="command-palette-input"
            placeholder={t('palette.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd className="cmd-palette-esc mono-code">ESC</kbd>
        </div>

        <div className="cmd-palette-list" role="listbox" aria-label={t('palette.resultsAria')}>
          {filteredItems.length === 0 ? (
            <div className="cmd-palette-empty">{t('palette.empty')}</div>
          ) : (
            filteredItems.map((item, idx) => {
              const isHighlighted = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isHighlighted}
                  data-command-id={item.id}
                  className={`cmd-palette-item${isHighlighted ? ' highlighted' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={item.onSelect}
                >
                  <span className="cmd-palette-item-left">
                    <NavIcon name={item.icon} />
                    <span className="cmd-palette-item-label">{item.label}</span>
                  </span>
                  <span className="cmd-palette-item-right">
                    {item.isCurrent && (
                      <span className="cmd-palette-current">{t('palette.activeBadge')}</span>
                    )}
                    {item.hint && <span className="cmd-palette-hint">{item.hint}</span>}
                    {item.categoryKey !== 'modules' && (
                      <span className="cmd-palette-cat">{item.categoryLabel}</span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {footer}
      </div>
    </div>
  );
};

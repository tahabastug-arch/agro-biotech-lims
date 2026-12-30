import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  fetchNotificationCenterApi,
  markAllNotificationsReadApi,
  markNotificationReadApi,
} from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type {
  NotificationCategory,
  NotificationCenterResponse,
  UnifiedNotificationItem,
} from '../types/api.js';
import { isFullBrowserDom } from '../utils/domEnv.js';
import { UiTooltip } from './ui/UiTooltip.js';

const CATEGORY_TABS: Array<{ key: 'all' | NotificationCategory; labelKey: TranslationKey }> = [
  { key: 'all', labelKey: 'notifications.cat.all' },
  { key: 'inventory', labelKey: 'notifications.cat.inventory' },
  { key: 'equipment', labelKey: 'notifications.cat.equipment' },
  { key: 'plant_storage', labelKey: 'notifications.cat.plant_storage' },
  { key: 'quality', labelKey: 'notifications.cat.quality' },
  { key: 'admin', labelKey: 'notifications.cat.admin' },
  { key: 'system', labelKey: 'notifications.cat.system' },
];

export interface NotificationCenterPopoverProps {
  activeLabId: string;
  onNavigateNotification: (item: UnifiedNotificationItem) => void;
}

export const NotificationCenterPopover: React.FC<NotificationCenterPopoverProps> = ({
  activeLabId,
  onNavigateNotification,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<'all' | NotificationCategory>('all');
  const [data, setData] = useState<NotificationCenterResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const useRadixPortal = isFullBrowserDom();

  const loadNotifications = useCallback(
    async (selectedCategory: 'all' | NotificationCategory) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchNotificationCenterApi({
          category: selectedCategory === 'all' ? undefined : selectedCategory,
          limit: 60,
        });
        setData(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('notifications.loadError'));
      } finally {
        setLoading(false);
      }
    },
    [t]
  );

  useEffect(() => {
    void loadNotifications(category);
  }, [activeLabId, category, loadNotifications]);

  useEffect(() => {
    if (!open) return;
    void loadNotifications(category);

    if (useRadixPortal) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const handlePointerDown = (event: MouseEvent) => {
      const container = wrapRef.current;
      const target = event.target as Node | null;
      if (container && target && typeof container.contains === 'function' && !container.contains(target)) {
        setOpen(false);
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
  }, [open, category, loadNotifications, useRadixPortal]);

  const handleMarkRead = async (item: UnifiedNotificationItem) => {
    setBusyId(item.id);
    try {
      await markNotificationReadApi(item.id);
      await loadNotifications(category);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('notifications.markReadError'));
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    setBusyId('__all__');
    try {
      await markAllNotificationsReadApi(category === 'all' ? undefined : category);
      await loadNotifications(category);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('notifications.markAllError'));
    } finally {
      setBusyId(null);
    }
  };

  const unreadCount = data?.unreadCount ?? 0;

  const popoverInner = (
    <>
      <div className="notif-popover-header">
        <div>
          <strong>{t('notifications.title')}</strong>
          <span className="notif-popover-sub">
            {unreadCount > 0
              ? t('notifications.unreadCount', { count: unreadCount })
              : t('notifications.allRead')}
          </span>
        </div>
        <button
          type="button"
          className="secondary-btn notif-readall-btn"
          data-testid="notification-read-all-btn"
          disabled={busyId === '__all__' || unreadCount === 0}
          onClick={() => void handleMarkAllRead()}
        >
          {t('notifications.markAllReadBtn')}
        </button>
      </div>

      <div className="notif-cat-tabs" role="tablist" aria-label={t('notifications.categoriesAria')}>
        {CATEGORY_TABS.map((tab) => {
          const count =
            tab.key === 'all' ? unreadCount : data?.countsByCategory?.[tab.key] ?? 0;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={category === tab.key}
              data-testid={`notif-cat-${tab.key}`}
              className={`notif-cat-tab${category === tab.key ? ' active' : ''}`}
              onClick={() => setCategory(tab.key)}
            >
              {t(tab.labelKey)}
              {count > 0 && <span className="notif-cat-count">{count}</span>}
            </button>
          );
        })}
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="notif-list">
        {loading && !data ? (
          <div className="notif-empty">{t('notifications.loading')}</div>
        ) : !data || data.items.length === 0 ? (
          <div className="notif-empty" data-testid="notif-empty">
            {t('notifications.empty')}
          </div>
        ) : (
          data.items.map((item) => (
            <div
              key={item.id}
              data-testid={`notif-item-${item.id}`}
              className={`notif-item severity-${item.severity}${item.isRead ? ' read' : ' unread'}`}
            >
              <button
                type="button"
                className="notif-item-main"
                onClick={() => {
                  onNavigateNotification(item);
                  setOpen(false);
                }}
              >
                <div className="notif-item-top">
                  <span className={`notif-severity-pill sev-${item.severity}`}>
                    {item.severity === 'critical'
                      ? t('notifications.sev.critical')
                      : item.severity === 'warning'
                        ? t('notifications.sev.warning')
                        : t('notifications.sev.info')}
                  </span>
                  <span className="notif-item-time">
                    {item.createdAt.slice(0, 16).replace('T', ' ')}
                  </span>
                </div>
                <div className="notif-item-title">{item.title}</div>
                <div className="notif-item-msg">{item.message}</div>
              </button>
              {!item.isRead && (
                <button
                  type="button"
                  className="notif-mark-btn"
                  data-testid={`notif-mark-read-${item.id}`}
                  disabled={busyId === item.id}
                  onClick={() => void handleMarkRead(item)}
                  title={t('notifications.markReadTitle')}
                >
                  {t('notifications.markReadBtn')}
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </>
  );

  const bellIcon = (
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
      <path d="M12 5.75a4 4 0 1 0-8 0c0 3.75-1.5 4.75-1.5 4.75h11S12 9.5 12 5.75Z" />
      <path d="M9.15 13a1.4 1.4 0 0 1-2.3 0" />
    </svg>
  );

  if (useRadixPortal) {
    return (
      <div className="topbar-notif-wrap" ref={wrapRef}>
        <Popover.Root open={open} onOpenChange={setOpen}>
          <UiTooltip content={t('notifications.title')} disabled={open}>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={`topbar-icon-btn topbar-notif-btn${open ? ' active' : ''}`}
                data-testid="notification-bell-btn"
                aria-label={t('notifications.ariaLabel')}
                aria-expanded={open}
                aria-haspopup="dialog"
              >
                {bellIcon}
                {unreadCount > 0 && (
                  <span className="topbar-notif-badge" data-testid="notification-unread-badge">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>
            </Popover.Trigger>
          </UiTooltip>
          <Popover.Portal>
            <Popover.Content
              className="topbar-notif-popover is-portal"
              role="dialog"
              aria-label={t('notifications.dialogAria')}
              data-testid="notification-center-popover"
              align="end"
              sideOffset={8}
              collisionPadding={12}
            >
              {popoverInner}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    );
  }

  return (
    <div className="topbar-notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`topbar-icon-btn topbar-notif-btn${open ? ' active' : ''}`}
        data-testid="notification-bell-btn"
        aria-label={t('notifications.ariaLabel')}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t('notifications.title')}
        onClick={() => setOpen((prev) => !prev)}
      >
        {bellIcon}
        {unreadCount > 0 && (
          <span className="topbar-notif-badge" data-testid="notification-unread-badge">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="topbar-notif-popover"
          role="dialog"
          aria-label={t('notifications.dialogAria')}
          data-testid="notification-center-popover"
        >
          {popoverInner}
        </div>
      )}
    </div>
  );
};

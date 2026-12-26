import React, { useEffect, useId } from 'react';
import { useI18n } from '../../i18n/index.js';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerMeta?: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'md' | 'lg';
  ariaLabel?: string;
  children: React.ReactNode;
}

export const Drawer: React.FC<DrawerProps> = ({
  open,
  onClose,
  title,
  subtitle,
  headerMeta,
  footer,
  size = 'md',
  ariaLabel,
  children,
}) => {
  const titleId = useId();
  const { t } = useI18n();

  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };

    if (typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      if (typeof window.removeEventListener === 'function') {
        window.removeEventListener('keydown', handleKeyDown);
      }
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="ui-drawer-backdrop"
      data-testid="ui-drawer-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        className={`ui-drawer-panel ui-drawer-${size}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={ariaLabel ? undefined : titleId}
        aria-label={ariaLabel}
        data-testid="ui-drawer-panel"
      >
        <header className="ui-drawer-header">
          <div className="ui-drawer-header-content">
            {headerMeta && <div className="ui-drawer-meta">{headerMeta}</div>}
            <h3 id={titleId} className="ui-drawer-title">
              {title}
            </h3>
            {subtitle && <p className="ui-drawer-subtitle">{subtitle}</p>}
          </div>
          <button
            type="button"
            className="ui-drawer-close-btn"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            ✕
          </button>
        </header>

        <div className="ui-drawer-body">{children}</div>

        {footer && <footer className="ui-drawer-footer">{footer}</footer>}
      </aside>
    </div>
  );
};

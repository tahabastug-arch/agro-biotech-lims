import React, { useEffect, useId } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useI18n } from '../../i18n/index.js';
import { isFullBrowserDom } from '../../utils/domEnv.js';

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

const EASE_OUT_QUINT: [number, number, number, number] = [0.23, 1, 0.32, 1];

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
  const subtitleId = useId();
  const { t } = useI18n();
  const useRadixPortal = isFullBrowserDom();

  useEffect(() => {
    if (useRadixPortal || !open || typeof window === 'undefined') {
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
  }, [useRadixPortal, open, onClose]);

  if (!useRadixPortal) {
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
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div
                className="ui-drawer-backdrop"
                data-testid="ui-drawer-backdrop"
                initial={{ opacity: 0 }}
                animate={{
                  opacity: 1,
                  transition: { duration: 0.22, ease: EASE_OUT_QUINT },
                }}
                exit={{
                  opacity: 0,
                  pointerEvents: 'none',
                  transition: { duration: 0.16, ease: EASE_OUT_QUINT },
                }}
              />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              forceMount
              aria-label={ariaLabel}
              aria-describedby={subtitle ? subtitleId : undefined}
            >
              <motion.aside
                className={`ui-drawer-panel ui-drawer-${size}`}
                data-testid="ui-drawer-panel"
                initial={{ x: '100%' }}
                animate={{
                  x: 0,
                  transition: { type: 'spring', bounce: 0, duration: 0.32 },
                }}
                exit={{
                  x: '100%',
                  pointerEvents: 'none',
                  transition: { duration: 0.22, ease: EASE_OUT_QUINT },
                }}
              >
                <header className="ui-drawer-header">
                  <div className="ui-drawer-header-content">
                    {headerMeta && <div className="ui-drawer-meta">{headerMeta}</div>}
                    <Dialog.Title asChild>
                      <h3 id={titleId} className="ui-drawer-title">
                        {title}
                      </h3>
                    </Dialog.Title>
                    {subtitle && (
                      <Dialog.Description asChild>
                        <p id={subtitleId} className="ui-drawer-subtitle">
                          {subtitle}
                        </p>
                      </Dialog.Description>
                    )}
                  </div>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      className="ui-drawer-close-btn"
                      aria-label={t('common.close')}
                    >
                      ✕
                    </button>
                  </Dialog.Close>
                </header>

                <div className="ui-drawer-body">{children}</div>

                {footer && <footer className="ui-drawer-footer">{footer}</footer>}
              </motion.aside>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
};

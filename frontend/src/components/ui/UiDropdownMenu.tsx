import React, { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { isFullBrowserDom } from '../../utils/domEnv.js';

export interface UiDropdownMenuItem {
  id: string;
  label: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  testId?: string;
  onSelect: () => void;
}

export interface UiDropdownMenuProps {
  trigger: React.ReactElement<{ onClick?: (e: React.MouseEvent) => void; 'aria-expanded'?: boolean }>;
  label?: React.ReactNode;
  items: UiDropdownMenuItem[];
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  sideOffset?: number;
  ariaLabel?: string;
  contentTestId?: string;
}

export const UiDropdownMenu: React.FC<UiDropdownMenuProps> = ({
  trigger,
  label,
  items,
  align = 'end',
  side = 'bottom',
  sideOffset = 6,
  ariaLabel,
  contentTestId,
}) => {
  const [fallbackOpen, setFallbackOpen] = useState(false);

  if (!isFullBrowserDom()) {
    const clonedTrigger = React.cloneElement(trigger, {
      'aria-expanded': fallbackOpen,
      onClick: (e: React.MouseEvent) => {
        trigger.props.onClick?.(e);
        setFallbackOpen((prev) => !prev);
      },
    });
    return (
      <div className="ui-dropdown-fallback-wrap">
        {clonedTrigger}
        {fallbackOpen && (
          <div
            className="ui-dropdown-content"
            role="menu"
            aria-label={ariaLabel}
            data-testid={contentTestId}
          >
            {label && (
              <>
                <div className="ui-dropdown-label">{label}</div>
                <div className="ui-dropdown-separator" />
              </>
            )}
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-testid={item.testId}
                className={`ui-dropdown-item${item.danger ? ' is-danger' : ''}`}
                disabled={item.disabled}
                onClick={() => {
                  setFallbackOpen(false);
                  item.onSelect();
                }}
              >
                <span>{item.label}</span>
                {item.shortcut && (
                  <kbd className="ui-tooltip-shortcut">{item.shortcut}</kbd>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="ui-dropdown-content"
          align={align}
          side={side}
          sideOffset={sideOffset}
          collisionPadding={8}
          aria-label={ariaLabel}
          data-testid={contentTestId}
        >
          {label && (
            <>
              <DropdownMenu.Label className="ui-dropdown-label">
                {label}
              </DropdownMenu.Label>
              <DropdownMenu.Separator className="ui-dropdown-separator" />
            </>
          )}
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.id}
              data-testid={item.testId}
              className={`ui-dropdown-item${item.danger ? ' is-danger' : ''}`}
              disabled={item.disabled}
              onSelect={item.onSelect}
            >
              <span>{item.label}</span>
              {item.shortcut && (
                <kbd className="ui-tooltip-shortcut">{item.shortcut}</kbd>
              )}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
};

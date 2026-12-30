import React from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { isFullBrowserDom } from '../../utils/domEnv.js';

export interface UiTooltipProviderProps {
  delayDuration?: number;
  children: React.ReactNode;
}

export const UiTooltipProvider: React.FC<UiTooltipProviderProps> = ({
  delayDuration = 280,
  children,
}) => {
  if (!isFullBrowserDom()) {
    return <>{children}</>;
  }
  return (
    <Tooltip.Provider delayDuration={delayDuration} skipDelayDuration={120}>
      {children}
    </Tooltip.Provider>
  );
};

export interface UiTooltipProps {
  content: React.ReactNode;
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  disabled?: boolean;
  children: React.ReactElement;
}

export const UiTooltip: React.FC<UiTooltipProps> = ({
  content,
  shortcut,
  side = 'bottom',
  align = 'center',
  sideOffset = 6,
  disabled = false,
  children,
}) => {
  if (disabled || !content || !isFullBrowserDom()) {
    return children;
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="ui-tooltip-content"
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
        >
          <span>{content}</span>
          {shortcut && <kbd className="ui-tooltip-shortcut">{shortcut}</kbd>}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
};

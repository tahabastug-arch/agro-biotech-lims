import React from 'react';
import * as Select from '@radix-ui/react-select';
import { isFullBrowserDom } from '../../utils/domEnv.js';

const EMPTY_SENTINEL = '__agrolims_select_empty__';

export interface UiSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface UiSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: UiSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  id?: string;
  className?: string;
  disabled?: boolean;
  testId?: string;
  size?: 'sm' | 'md';
}

export const UiSelect: React.FC<UiSelectProps> = ({
  value,
  onValueChange,
  options,
  placeholder,
  ariaLabel,
  id,
  className,
  disabled = false,
  testId,
  size = 'md',
}) => {
  if (!isFullBrowserDom()) {
    return (
      <select
        id={id}
        aria-label={ariaLabel}
        data-testid={testId}
        disabled={disabled}
        value={value}
        className={`ui-select-native${size === 'sm' ? ' ui-select-native-sm' : ''}${className ? ` ${className}` : ''}`}
        onChange={(e) => onValueChange(e.target.value)}
      >
        {options.map((opt) => (
          <option key={opt.value || EMPTY_SENTINEL} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  }

  const encodedValue = value === '' ? EMPTY_SENTINEL : value;

  return (
    <Select.Root
      value={encodedValue}
      onValueChange={(next) => onValueChange(next === EMPTY_SENTINEL ? '' : next)}
      disabled={disabled}
    >
      <Select.Trigger
        id={id}
        aria-label={ariaLabel}
        data-testid={testId}
        className={`ui-select-trigger${size === 'sm' ? ' ui-select-trigger-sm' : ''}${className ? ` ${className}` : ''}`}
      >
        <Select.Value placeholder={placeholder} />
        <Select.Icon className="ui-select-chevron" aria-hidden="true">
          <svg
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
          </svg>
        </Select.Icon>
      </Select.Trigger>

      <Select.Portal>
        <Select.Content
          className="ui-select-content"
          position="popper"
          sideOffset={4}
          collisionPadding={8}
        >
          <Select.Viewport className="ui-select-viewport">
            {options.map((opt) => {
              const itemValue = opt.value === '' ? EMPTY_SENTINEL : opt.value;
              return (
                <Select.Item
                  key={itemValue}
                  value={itemValue}
                  disabled={opt.disabled}
                  className="ui-select-item"
                >
                  <Select.ItemText>{opt.label}</Select.ItemText>
                  <Select.ItemIndicator className="ui-select-check" aria-hidden="true">
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="m3.5 8.5 3 3 6-6.5" />
                    </svg>
                  </Select.ItemIndicator>
                </Select.Item>
              );
            })}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
};

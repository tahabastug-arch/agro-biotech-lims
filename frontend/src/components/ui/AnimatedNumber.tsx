import React from 'react';
import NumberFlow, { type Format } from '@number-flow/react';
import { supportsNumberFlow } from '../../utils/domEnv.js';

export interface AnimatedNumberProps {
  value: number;
  suffix?: string;
  prefix?: string;
  format?: Format;
  className?: string;
}

export const AnimatedNumber: React.FC<AnimatedNumberProps> = ({
  value,
  suffix,
  prefix,
  format,
  className,
}) => {
  const safeValue = Number.isFinite(value) ? value : 0;
  const mergedClass = className ? `tabular-nums ${className}` : 'tabular-nums';

  if (!supportsNumberFlow()) {
    return (
      <span className={mergedClass}>
        {prefix ?? ''}
        {safeValue}
        {suffix ?? ''}
      </span>
    );
  }

  return (
    <NumberFlow
      value={safeValue}
      prefix={prefix}
      suffix={suffix}
      format={format}
      className={mergedClass}
      transformTiming={{ duration: 280, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }}
      spinTiming={{ duration: 280, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }}
      opacityTiming={{ duration: 160, easing: 'ease-out' }}
    />
  );
};

import React, { Suspense } from 'react';
import { supportsECharts } from '../../utils/domEnv.js';
import type { EChartOptionFactory } from './echartTheme.js';

const LazyEChartCanvas = React.lazy(() => import('./EChartCanvas.js'));

export type EChartSize = 'compact' | 'sm' | 'md' | 'lg';

export interface EChartViewProps {
  buildOption: EChartOptionFactory;
  ariaLabel: string;
  size?: EChartSize;
  className?: string;
  testId?: string;
  fallback?: React.ReactNode;
  onChartHover?: (params: Record<string, unknown>) => void;
  onChartLeave?: () => void;
}

export const EChartView: React.FC<EChartViewProps> = ({
  buildOption,
  ariaLabel,
  size = 'md',
  className,
  testId,
  fallback,
  onChartHover,
  onChartLeave,
}) => {
  const sizeClass = `echart-size-${size}`;
  const combinedClass = className ? `${sizeClass} ${className}` : sizeClass;

  if (!supportsECharts()) {
    if (fallback !== undefined) {
      return <>{fallback}</>;
    }
    return (
      <div
        className={`echart-fallback ${combinedClass}`}
        role="img"
        aria-label={ariaLabel}
        data-testid={testId}
      />
    );
  }

  return (
    <Suspense
      fallback={
        <div
          className={`echart-skeleton ${combinedClass}`}
          role="status"
          aria-busy="true"
          aria-label={ariaLabel}
        />
      }
    >
      <LazyEChartCanvas
        buildOption={buildOption}
        ariaLabel={ariaLabel}
        className={combinedClass}
        testId={testId}
        onChartHover={onChartHover}
        onChartLeave={onChartLeave}
      />
    </Suspense>
  );
};

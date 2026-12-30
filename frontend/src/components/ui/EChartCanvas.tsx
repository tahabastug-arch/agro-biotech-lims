import React, { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, LineChart, ScatterChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';
import { prefersReducedMotion } from '../../utils/domEnv.js';
import { readEChartThemeTokens, type EChartOptionFactory } from './echartTheme.js';

echarts.use([
  BarChart,
  BoxplotChart,
  LineChart,
  ScatterChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  MarkLineComponent,
  MarkAreaComponent,
  CanvasRenderer,
]);

export interface EChartCanvasProps {
  buildOption: EChartOptionFactory;
  ariaLabel: string;
  className?: string;
  testId?: string;
  onChartHover?: (params: Record<string, unknown>) => void;
  onChartLeave?: () => void;
}

const EChartCanvas: React.FC<EChartCanvasProps> = ({
  buildOption,
  ariaLabel,
  className,
  testId,
  onChartHover,
  onChartLeave,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const hoverCbRef = useRef(onChartHover);
  const leaveCbRef = useRef(onChartLeave);
  hoverCbRef.current = onChartHover;
  leaveCbRef.current = onChartLeave;

  const [themeTick, setThemeTick] = useState(0);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion());

  // Watch data-theme changes on <html> for instant light/dark chart refresh
  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return;
    }
    const observer = new MutationObserver(() => {
      setThemeTick((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  // Watch prefers-reduced-motion changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    setReducedMotion(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
    return undefined;
  }, []);

  // Initialize ECharts instance + ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const instance = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = instance;

    const handleMouseOver = (params: unknown) => {
      if (hoverCbRef.current && params && typeof params === 'object') {
        hoverCbRef.current(params as Record<string, unknown>);
      }
    };
    const handleGlobalOut = () => {
      leaveCbRef.current?.();
    };

    instance.on('mouseover', handleMouseOver);
    instance.on('globalout', handleGlobalOut);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (chartRef.current && !chartRef.current.isDisposed()) {
          chartRef.current.resize();
        }
      });
      ro.observe(el);
    }

    return () => {
      ro?.disconnect();
      instance.off('mouseover', handleMouseOver);
      instance.off('globalout', handleGlobalOut);
      if (!instance.isDisposed()) {
        instance.dispose();
      }
      chartRef.current = null;
    };
  }, []);

  // Apply option with runtime CSS tokens + reduced motion + tabular-nums tooltip
  useEffect(() => {
    const instance = chartRef.current;
    if (!instance || instance.isDisposed()) return;

    const tokens = readEChartThemeTokens();
    const rawOption = buildOption(tokens);
    const existingTooltip =
      rawOption.tooltip && !Array.isArray(rawOption.tooltip)
        ? (rawOption.tooltip as Record<string, unknown>)
        : {};

    const mergedOption: EChartsCoreOption = {
      backgroundColor: 'transparent',
      textStyle: {
        fontFamily: tokens.fontSans,
        color: tokens.textPrimary,
      },
      ...rawOption,
      animation: reducedMotion ? false : (rawOption.animation ?? true),
      animationDuration: reducedMotion ? 0 : (rawOption.animationDuration ?? 260),
      animationEasing: rawOption.animationEasing ?? 'cubicOut',
      tooltip: {
        confine: true,
        backgroundColor: tokens.bgElevated,
        borderColor: tokens.borderDefault,
        borderWidth: 1,
        padding: [8, 10],
        textStyle: {
          color: tokens.textPrimary,
          fontFamily: tokens.fontSans,
          fontSize: 12,
        },
        extraCssText: `font-variant-numeric: tabular-nums; border-radius: 8px; box-shadow: ${tokens.shadowPopover};`,
        ...existingTooltip,
      },
    };

    instance.setOption(mergedOption, true);
  }, [buildOption, themeTick, reducedMotion]);

  return (
    <div
      ref={containerRef}
      className={className ? `echart-canvas-host ${className}` : 'echart-canvas-host'}
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
    />
  );
};

export default EChartCanvas;

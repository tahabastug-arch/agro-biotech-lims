import type { EChartsCoreOption } from 'echarts/core';

export interface EChartThemeTokens {
  series: readonly string[];
  grid: string;
  axis: string;
  primary: string;
  primaryFill: string;
  mean: string;
  outlier: string;
  tolerance: string;
  toleranceFill: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderSubtle: string;
  borderDefault: string;
  bgSurface: string;
  bgElevated: string;
  bgSubtle: string;
  fontSans: string;
  fontMono: string;
  shadowPopover: string;
  isDark: boolean;
}

export type EChartOptionFactory = (tokens: EChartThemeTokens) => EChartsCoreOption;

function readCssVar(style: CSSStyleDeclaration | null, name: string, fallback = ''): string {
  if (!style) return fallback;
  const val = style.getPropertyValue(name).trim();
  return val || fallback;
}

export function readEChartThemeTokens(): EChartThemeTokens {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const style =
    root && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(root)
      : null;

  const isDark = root?.getAttribute('data-theme') === 'dark';

  const series = [
    readCssVar(style, '--chart-series-1'),
    readCssVar(style, '--chart-series-2'),
    readCssVar(style, '--chart-series-3'),
    readCssVar(style, '--chart-series-4'),
    readCssVar(style, '--chart-series-5'),
    readCssVar(style, '--chart-series-6'),
    readCssVar(style, '--chart-series-7'),
    readCssVar(style, '--chart-series-8'),
  ];

  return {
    series,
    grid: readCssVar(style, '--chart-grid'),
    axis: readCssVar(style, '--chart-axis'),
    primary: readCssVar(style, '--chart-primary'),
    primaryFill: readCssVar(style, '--chart-primary-fill'),
    mean: readCssVar(style, '--chart-mean'),
    outlier: readCssVar(style, '--chart-outlier'),
    tolerance: readCssVar(style, '--chart-tolerance'),
    toleranceFill: readCssVar(style, '--chart-tolerance-fill'),
    textPrimary: readCssVar(style, '--text-primary'),
    textSecondary: readCssVar(style, '--text-secondary'),
    textMuted: readCssVar(style, '--text-muted'),
    borderSubtle: readCssVar(style, '--border-subtle'),
    borderDefault: readCssVar(style, '--border-default'),
    bgSurface: readCssVar(style, '--bg-surface'),
    bgElevated: readCssVar(style, '--bg-elevated'),
    bgSubtle: readCssVar(style, '--bg-subtle'),
    fontSans: readCssVar(style, '--font-sans', 'sans-serif'),
    fontMono: readCssVar(style, '--font-mono', 'monospace'),
    shadowPopover: readCssVar(style, '--shadow-popover', 'none'),
    isDark,
  };
}

export function resolveChartTokenColor(tokenOrVar: string, tokens: EChartThemeTokens): string {
  const match = /^var\((--[a-zA-Z0-9-]+)\)$/.exec(tokenOrVar.trim());
  if (!match) return tokenOrVar;
  const varName = match[1]!;
  switch (varName) {
    case '--chart-series-1':
      return tokens.series[0] ?? tokens.primary;
    case '--chart-series-2':
      return tokens.series[1] ?? tokens.primary;
    case '--chart-series-3':
      return tokens.series[2] ?? tokens.primary;
    case '--chart-series-4':
      return tokens.series[3] ?? tokens.primary;
    case '--chart-series-5':
      return tokens.series[4] ?? tokens.primary;
    case '--chart-series-6':
      return tokens.series[5] ?? tokens.primary;
    case '--chart-series-7':
      return tokens.series[6] ?? tokens.primary;
    case '--chart-series-8':
      return tokens.series[7] ?? tokens.primary;
    case '--chart-outlier':
      return tokens.outlier;
    case '--chart-mean':
      return tokens.mean;
    case '--chart-tolerance':
      return tokens.tolerance;
    case '--chart-primary':
      return tokens.primary;
    default: {
      if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const val = window.getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
        if (val) return val;
      }
      return tokens.primary;
    }
  }
}

export function escapeTooltipHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

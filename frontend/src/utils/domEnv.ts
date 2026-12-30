export function isFullBrowserDom(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof window.getComputedStyle === 'function' &&
    typeof document.createRange === 'function'
  );
}

export function supportsNumberFlow(): boolean {
  return (
    isFullBrowserDom() &&
    typeof customElements !== 'undefined' &&
    typeof customElements.define === 'function'
  );
}

export function supportsECharts(): boolean {
  return (
    isFullBrowserDom() &&
    typeof ResizeObserver !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined'
  );
}

export function supportsSvgDom(): boolean {
  return typeof document !== 'undefined' && typeof document.createElementNS === 'function';
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

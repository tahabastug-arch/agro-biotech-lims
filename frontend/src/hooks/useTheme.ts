import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'agrolims-theme';

const themeSubscribers = new Set<(theme: ThemeMode) => void>();

function notifyThemeSubscribers(next: ThemeMode): void {
  for (const subscriber of themeSubscribers) {
    subscriber(next);
  }
}

function readStoredTheme(): ThemeMode {
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage?.getItem(THEME_STORAGE_KEY);
      if (stored === 'light' || stored === 'dark') {
        return stored;
      }
    } catch {
      // Ignore storage access errors (e.g., restricted environments)
    }
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    const domTheme = document.documentElement.getAttribute('data-theme');
    if (domTheme === 'light' || domTheme === 'dark') {
      return domTheme;
    }
  }
  return 'light';
}

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

export function useTheme(): {
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
} {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const initial = readStoredTheme();
    applyThemeToDocument(initial);
    return initial;
  });

  useEffect(() => {
    const onThemeChange = (next: ThemeMode) => {
      setThemeState((prev) => (prev === next ? prev : next));
    };
    themeSubscribers.add(onThemeChange);
    return () => {
      themeSubscribers.delete(onThemeChange);
    };
  }, []);

  useEffect(() => {
    applyThemeToDocument(theme);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage?.setItem(THEME_STORAGE_KEY, theme);
      } catch {
        // Ignore storage write errors
      }
    }
  }, [theme]);

  const setTheme = useCallback((next: ThemeMode) => {
    applyThemeToDocument(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage?.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors
      }
    }
    setThemeState(next);
    notifyThemeSubscribers(next);
  }, []);

  const toggleTheme = useCallback(() => {
    const current = readStoredTheme();
    const next: ThemeMode = current === 'light' ? 'dark' : 'light';
    setTheme(next);
  }, [setTheme]);

  return { theme, setTheme, toggleTheme };
}

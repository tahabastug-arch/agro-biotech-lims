import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { en } from './locales/en.js';
import { tr } from './locales/tr.js';
import type { Locale, TranslationDictionary, TranslationKey, TranslationParams } from './types.js';

export const LOCALE_STORAGE_KEY = 'agrolims.locale';
export const DEFAULT_LOCALE: Locale = 'tr';

const DICTIONARIES: Record<Locale, TranslationDictionary> = {
  tr,
  en,
};

const INTL_LOCALE_TAG: Record<Locale, string> = {
  tr: 'tr-TR',
  en: 'en-US',
};

let fallbackLocale: Locale = DEFAULT_LOCALE;
const localeSubscribers = new Set<(locale: Locale) => void>();

function notifyLocaleSubscribers(next: Locale): void {
  for (const subscriber of localeSubscribers) {
    subscriber(next);
  }
}

export function isSupportedLocale(value: unknown): value is Locale {
  return value === 'tr' || value === 'en';
}

export function readStoredLocale(): Locale {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (isSupportedLocale(stored)) {
        return stored;
      }
      return DEFAULT_LOCALE;
    } catch {
      // Ignore storage access errors and fall back to memory
    }
  }
  return fallbackLocale;
}

export function applyLocaleToDocument(locale: Locale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    try {
      document.documentElement.lang = locale;
    } catch {
      // Ignore read-only shim environments
    }
    if (typeof document.documentElement.setAttribute === 'function') {
      document.documentElement.setAttribute('lang', locale);
    }
  }
}

export function getActiveLocale(): Locale {
  return readStoredLocale();
}

export function setActiveLocale(next: Locale): void {
  const normalized: Locale = isSupportedLocale(next) ? next : DEFAULT_LOCALE;
  fallbackLocale = normalized;
  applyLocaleToDocument(normalized);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage write errors
    }
  }
  notifyLocaleSubscribers(normalized);
}

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token: string) => {
    const val = params[token];
    return val !== undefined ? String(val) : match;
  });
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: TranslationParams
): string {
  const dict = DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
  const template = dict[key] ?? DICTIONARIES[DEFAULT_LOCALE][key] ?? key;
  return interpolate(template, params);
}

export function formatDateForLocale(
  locale: Locale,
  value: Date | string | number | null | undefined,
  options?: Intl.DateTimeFormatOptions
): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return typeof value === 'string' ? value : '—';
  }
  return new Intl.DateTimeFormat(
    INTL_LOCALE_TAG[locale],
    options ?? { year: 'numeric', month: '2-digit', day: '2-digit' }
  ).format(date);
}

export function formatNumberForLocale(
  locale: Locale,
  value: number | string | null | undefined,
  options?: Intl.NumberFormatOptions
): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    return String(value);
  }
  return new Intl.NumberFormat(INTL_LOCALE_TAG[locale], options).format(num);
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
  formatDate: (
    value: Date | string | number | null | undefined,
    options?: Intl.DateTimeFormatOptions
  ) => string;
  formatNumber: (
    value: number | string | null | undefined,
    options?: Intl.NumberFormatOptions
  ) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  initialLocale?: Locale;
  children: React.ReactNode;
}

export const I18nProvider: React.FC<I18nProviderProps> = ({ initialLocale, children }) => {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const resolved = initialLocale && isSupportedLocale(initialLocale)
      ? initialLocale
      : readStoredLocale();
    fallbackLocale = resolved;
    applyLocaleToDocument(resolved);
    if (initialLocale && typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, resolved);
      } catch {
        // Ignore storage write errors
      }
    }
    return resolved;
  });

  useEffect(() => {
    const onChange = (next: Locale) => {
      setLocaleState((prev) => (prev === next ? prev : next));
    };
    localeSubscribers.add(onChange);
    return () => {
      localeSubscribers.delete(onChange);
    };
  }, []);

  useEffect(() => {
    applyLocaleToDocument(locale);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    setActiveLocale(next);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: (key, params) => translate(locale, key, params),
      formatDate: (val, options) => formatDateForLocale(locale, val, options),
      formatNumber: (val, options) => formatNumberForLocale(locale, val, options),
    }),
    [locale, setLocale]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  const [standaloneLocale, setStandaloneLocale] = useState<Locale>(() => {
    const initial = readStoredLocale();
    applyLocaleToDocument(initial);
    return initial;
  });

  useEffect(() => {
    if (ctx) return;
    const onChange = (next: Locale) => {
      setStandaloneLocale((prev) => (prev === next ? prev : next));
    };
    localeSubscribers.add(onChange);
    return () => {
      localeSubscribers.delete(onChange);
    };
  }, [ctx]);

  const setStandalone = useCallback((next: Locale) => {
    setStandaloneLocale(next);
    setActiveLocale(next);
  }, []);

  const standaloneValue = useMemo<I18nContextValue>(
    () => ({
      locale: standaloneLocale,
      setLocale: setStandalone,
      t: (key, params) => translate(standaloneLocale, key, params),
      formatDate: (val, options) => formatDateForLocale(standaloneLocale, val, options),
      formatNumber: (val, options) => formatNumberForLocale(standaloneLocale, val, options),
    }),
    [standaloneLocale, setStandalone]
  );

  return ctx ?? standaloneValue;
}

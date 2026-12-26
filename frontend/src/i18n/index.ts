export {
  DEFAULT_LOCALE,
  I18nProvider,
  LOCALE_STORAGE_KEY,
  applyLocaleToDocument,
  formatDateForLocale,
  formatNumberForLocale,
  getActiveLocale,
  interpolate,
  isSupportedLocale,
  readStoredLocale,
  setActiveLocale,
  translate,
  useI18n,
  type I18nContextValue,
  type I18nProviderProps,
} from './I18nContext.js';
export { en } from './locales/en.js';
export { tr } from './locales/tr.js';
export type {
  Locale,
  TranslationDictionary,
  TranslationKey,
  TranslationParams,
} from './types.js';

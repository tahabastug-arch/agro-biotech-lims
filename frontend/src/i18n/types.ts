import type { tr } from './locales/tr.js';

export type Locale = 'tr' | 'en';

export type TranslationParams = Record<string, string | number>;

export type TranslationKey = keyof typeof tr;

export type TranslationDictionary = Record<TranslationKey, string>;

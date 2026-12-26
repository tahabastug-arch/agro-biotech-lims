export type SupportedLocale = 'tr' | 'en';

export const DEFAULT_LOCALE: SupportedLocale = 'tr';

/**
 * Safely parses a single locale string (e.g. "tr", "en", "en-US", "tr-TR")
 * into a SupportedLocale, returning null if unrecognized.
 */
export function parseLocaleValue(value: unknown): SupportedLocale | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) {
    return 'en';
  }
  if (normalized === 'tr' || normalized.startsWith('tr-') || normalized.startsWith('tr_')) {
    return 'tr';
  }
  return null;
}

/**
 * Parses an HTTP Accept-Language header respecting quality weights (`q=`).
 * Returns the highest-priority supported locale (`tr` or `en`), or null if none match.
 */
export function parseAcceptLanguageHeader(
  header: string | string[] | undefined
): SupportedLocale | null {
  if (!header) return null;
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (typeof raw !== 'string' || !raw.trim()) return null;

  const candidates = raw
    .split(',')
    .map((part, idx) => {
      const segments = part.trim().split(';');
      const tag = segments[0]?.trim() ?? '';
      let q = 1;
      for (let i = 1; i < segments.length; i += 1) {
        const seg = segments[i]?.trim().toLowerCase() ?? '';
        if (seg.startsWith('q=')) {
          const parsed = Number.parseFloat(seg.slice(2));
          if (Number.isFinite(parsed)) {
            q = Math.max(0, Math.min(1, parsed));
          }
        }
      }
      return { locale: parseLocaleValue(tag), q, idx };
    })
    .filter((c): c is { locale: SupportedLocale; q: number; idx: number } => c.locale !== null && c.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.idx - b.idx));

  return candidates[0]?.locale ?? null;
}

/**
 * Resolves the request locale from `?lang=tr|en` query parameter first,
 * then `Accept-Language` header, falling back safely to `'tr'`.
 */
export function resolveRequestLocale(request: {
  query?: unknown;
  headers?: Record<string, unknown>;
}): SupportedLocale {
  const queryObj =
    request.query && typeof request.query === 'object'
      ? (request.query as Record<string, unknown>)
      : undefined;

  if (queryObj && 'lang' in queryObj) {
    const rawLang = queryObj.lang;
    const candidate = Array.isArray(rawLang) ? rawLang[0] : rawLang;
    const fromQuery = parseLocaleValue(candidate);
    if (fromQuery) {
      return fromQuery;
    }
  }

  const acceptLangRaw = request.headers?.['accept-language'];
  if (typeof acceptLangRaw === 'string' || Array.isArray(acceptLangRaw)) {
    const fromHeader = parseAcceptLanguageHeader(acceptLangRaw as string | string[]);
    if (fromHeader) {
      return fromHeader;
    }
  }

  return DEFAULT_LOCALE;
}

/**
 * Formats an ISO timestamp string for PDF/report output according to locale.
 * Preserves existing `YYYY-MM-DD HH:mm:ss` style for `tr` and uses `en-US` UTC formatting for `en`.
 */
export function formatPdfTimestamp(
  isoValue: string | null | undefined,
  locale: SupportedLocale = DEFAULT_LOCALE
): string {
  if (!isoValue) return '—';
  if (locale === 'tr') {
    return isoValue.slice(0, 19).replace('T', ' ');
  }
  const dt = new Date(isoValue);
  if (Number.isNaN(dt.getTime())) {
    return isoValue.slice(0, 19).replace('T', ' ');
  }
  const formatted = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(dt);
  return `${formatted} UTC`;
}

/**
 * Formats an ISO date string (YYYY-MM-DD or timestamp) according to locale.
 */
export function formatPdfDate(
  isoValue: string | null | undefined,
  locale: SupportedLocale = DEFAULT_LOCALE
): string {
  if (!isoValue) return '—';
  if (locale === 'tr') {
    return isoValue.slice(0, 10);
  }
  const datePart = isoValue.slice(0, 10);
  const dt = new Date(`${datePart}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) {
    return datePart;
  }
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(dt);
}

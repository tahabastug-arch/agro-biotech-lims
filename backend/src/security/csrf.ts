import { AppError } from './errors.js';
import { verifyTokenAgainstHash } from './token.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isStateChangingMethod(method: string): boolean {
  return STATE_CHANGING_METHODS.has(method.toUpperCase());
}

/**
 * Validates that the request Origin (or Referer origin) matches one of the configured allowed origins.
 * Throws a 403 AppError if the origin is missing or untrusted on state-changing requests.
 */
export function verifyRequestOrigin(
  headers: { origin?: string | undefined; referer?: string | undefined },
  allowedOrigins: readonly string[]
): void {
  let candidateOrigin = headers.origin;

  if (!candidateOrigin && headers.referer) {
    try {
      const refUrl = new URL(headers.referer);
      candidateOrigin = refUrl.origin;
    } catch {
      throw new AppError(403, 'CSRF_INVALID_ORIGIN', 'Geçersiz Referer başlığı.');
    }
  }

  if (!candidateOrigin) {
    throw new AppError(
      403,
      'CSRF_ORIGIN_REQUIRED',
      'Durum değiştiren isteklerde Origin başlığı zorunludur.'
    );
  }

  if (!allowedOrigins.includes(candidateOrigin)) {
    throw new AppError(
      403,
      'CSRF_UNTRUSTED_ORIGIN',
      'İstek kaynağı (Origin) güvenlik politikası tarafından reddedildi.'
    );
  }
}

/**
 * Validates the X-CSRF-Token header against the session's stored SHA-256 CSRF token hash.
 */
export function verifySessionCsrfToken(
  providedHeaderValue: string | string[] | undefined,
  expectedCsrfTokenHash: string
): void {
  const token = Array.isArray(providedHeaderValue)
    ? providedHeaderValue[0]
    : providedHeaderValue;

  if (!token || !verifyTokenAgainstHash(token, expectedCsrfTokenHash)) {
    throw new AppError(
      403,
      'CSRF_TOKEN_INVALID',
      'Geçersiz veya eksik CSRF doğrulama belirteci.'
    );
  }
}

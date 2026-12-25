import { describe, expect, it } from 'vitest';
import {
  isStateChangingMethod,
  verifyRequestOrigin,
  verifySessionCsrfToken,
} from '../../src/security/csrf.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';

describe('CSRF & Origin Protection Controls', () => {
  const allowedOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];

  it('correctly identifies state-changing HTTP methods', () => {
    expect(isStateChangingMethod('POST')).toBe(true);
    expect(isStateChangingMethod('PUT')).toBe(true);
    expect(isStateChangingMethod('PATCH')).toBe(true);
    expect(isStateChangingMethod('DELETE')).toBe(true);
    expect(isStateChangingMethod('GET')).toBe(false);
    expect(isStateChangingMethod('HEAD')).toBe(false);
    expect(isStateChangingMethod('OPTIONS')).toBe(false);
  });

  it('accepts trusted Origin headers and Referer fallback', () => {
    expect(() =>
      verifyRequestOrigin({ origin: 'http://localhost:5173' }, allowedOrigins)
    ).not.toThrow();

    expect(() =>
      verifyRequestOrigin(
        { referer: 'http://127.0.0.1:5173/projects?filter=active' },
        allowedOrigins
      )
    ).not.toThrow();
  });

  it('rejects missing or untrusted Origin headers on state-changing requests', () => {
    expect(() => verifyRequestOrigin({}, allowedOrigins)).toThrow(/CSRF_ORIGIN_REQUIRED|Origin/);

    expect(() =>
      verifyRequestOrigin({ origin: 'https://evil-attacker.example' }, allowedOrigins)
    ).toThrow(/reddedildi/);
  });

  it('validates session-bound CSRF token against SHA-256 hash in constant time', () => {
    const rawCsrf = generateSecureToken(32);
    const csrfHash = hashTokenSha256(rawCsrf);

    expect(() => verifySessionCsrfToken(rawCsrf, csrfHash)).not.toThrow();
    expect(() => verifySessionCsrfToken(undefined, csrfHash)).toThrow();
    expect(() => verifySessionCsrfToken('forged-csrf-token', csrfHash)).toThrow();
  });
});

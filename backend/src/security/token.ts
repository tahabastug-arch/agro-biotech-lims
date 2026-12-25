import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Generates a high-entropy URL-safe token from CSPRNG bytes.
 */
export function generateSecureToken(byteLength = 32): string {
  if (byteLength < 16) {
    throw new Error('Token entropy must be at least 16 bytes (128 bits)');
  }
  return randomBytes(byteLength).toString('base64url');
}

/**
 * Computes the hex-encoded SHA-256 digest of a token for database storage.
 * Raw session and CSRF tokens are never persisted in the database.
 */
export function hashTokenSha256(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/**
 * Compares two SHA-256 hex digests in constant time.
 */
export function verifyTokenAgainstHash(rawToken: string, expectedSha256Hex: string): boolean {
  if (!rawToken || expectedSha256Hex.length !== 64) {
    return false;
  }
  const actualHex = hashTokenSha256(rawToken);
  const actualBuf = Buffer.from(actualHex, 'utf8');
  const expectedBuf = Buffer.from(expectedSha256Hex, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

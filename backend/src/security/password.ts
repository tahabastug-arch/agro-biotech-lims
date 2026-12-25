import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

export const SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  keylen: 64,
  maxmem: 64 * 1024 * 1024,
} as const;

export const SCRYPT_LIMITS = {
  minN: 1024,
  maxN: 32768,
  minR: 1,
  maxR: 16,
  minP: 1,
  maxP: 4,
  minSaltBytes: 16,
  maxSaltBytes: 64,
  minKeyBytes: 32,
  maxKeyBytes: 64,
  maxKdfSpecLength: 160,
  maxPhcLength: 256,
  maxWorkProduct: 32768 * 8 * 2,
  maxMemoryBytes: SCRYPT_PARAMS.maxmem,
} as const;

const SALT_BYTES = 16;
const BASE64URL_SALT_REGEX = /^[A-Za-z0-9_-]{22,86}$/;
const BASE64URL_HASH_REGEX = /^[A-Za-z0-9_-]{43,86}$/;
const PARAM_SEGMENT_REGEX = /^n=([1-9][0-9]{0,5}),r=([1-9][0-9]{0,1}),p=([1-9][0-9]{0,1})$/;

/**
 * Syntactically valid 133-character PHC string with all-zero salt and key.
 * Passed to `auth_verify_password_for_login` when `derivePasswordPhcFromKdfSpec`
 * rejects a malformed KDF spec (after executing dummy scrypt work) so that the
 * database verification function still runs its standard lookup and digest path.
 */
export const SYNTHETIC_INVALID_CANDIDATE_PHC =
  '$scrypt$n=16384,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/**
 * Computes the exact byte buffer requirement checked by OpenSSL `EVP_PBE_scrypt`:
 * `128 * r * (N + p + 2) + 64` bytes.
 */
export function calculateScryptMemoryBytes(N: number, r: number, p: number): number {
  return 128 * r * (N + p + 2) + 64;
}

/**
 * Parses and validates an scrypt parameter segment (`n=<N>,r=<r>,p=<p>`) against
 * individual bounds, power-of-two `N`, CPU work product, and the 64 MiB `maxmem` limit.
 */
export function parseAndValidateScryptParams(
  paramSegment: string
): { N: number; r: number; p: number } | null {
  const match = PARAM_SEGMENT_REGEX.exec(paramSegment);
  if (!match) {
    return null;
  }

  const N = Number.parseInt(match[1]!, 10);
  const r = Number.parseInt(match[2]!, 10);
  const p = Number.parseInt(match[3]!, 10);

  if (
    !Number.isSafeInteger(N) ||
    !Number.isSafeInteger(r) ||
    !Number.isSafeInteger(p) ||
    N < SCRYPT_LIMITS.minN ||
    N > SCRYPT_LIMITS.maxN ||
    (N & (N - 1)) !== 0 ||
    r < SCRYPT_LIMITS.minR ||
    r > SCRYPT_LIMITS.maxR ||
    p < SCRYPT_LIMITS.minP ||
    p > SCRYPT_LIMITS.maxP ||
    N * r * p > SCRYPT_LIMITS.maxWorkProduct ||
    calculateScryptMemoryBytes(N, r, p) > SCRYPT_LIMITS.maxMemoryBytes
  ) {
    return null;
  }

  return { N, r, p };
}

function runScrypt(
  password: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keylen: number; maxmem: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      password.normalize('NFKC'),
      salt,
      params.keylen,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: params.maxmem,
      },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      }
    );
  });
}

/**
 * Hashes a plaintext password using memory-hard scrypt (N=16384, r=8, p=1, 64-byte key)
 * and serializes it into a PHC-formatted string.
 */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8 || password.length > 256) {
    throw new Error('Password length must be between 8 and 256 characters');
  }
  const salt = randomBytes(SALT_BYTES);
  const derivedKey = await runScrypt(password, salt, SCRYPT_PARAMS);
  const saltB64 = salt.toString('base64url');
  const hashB64 = derivedKey.toString('base64url');
  return `$scrypt$n=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}$${saltB64}$${hashB64}`;
}

/**
 * Derives a candidate full PHC string (`$scrypt$n=<N>,r=<r>,p=<p>$<saltB64>$<hashB64>`)
 * from a plaintext password and a non-secret KDF parameter/salt prefix
 * (`$scrypt$n=<N>,r=<r>,p=<p>$<saltB64>`) returned by `auth_lookup_user_for_login`.
 *
 * If the KDF specification or password is invalid or exceeds allowed memory/work
 * bounds, performs dummy scrypt work with default parameters before returning null
 * so invalid KDF paths do not skip password derivation work.
 */
export async function derivePasswordPhcFromKdfSpec(
  password: string,
  kdfSpec: string | undefined | null
): Promise<string | null> {
  if (
    !password ||
    password.length > 256 ||
    !kdfSpec ||
    kdfSpec.length > SCRYPT_LIMITS.maxKdfSpecLength
  ) {
    await performDummyPasswordWork(password || 'dummy-password');
    return null;
  }

  const parts = kdfSpec.split('$');
  // Expected: ['', 'scrypt', 'n=16384,r=8,p=1', '<saltB64>']
  if (parts.length !== 4 || parts[0] !== '' || parts[1] !== 'scrypt') {
    await performDummyPasswordWork(password);
    return null;
  }

  const paramSegment = parts[2];
  const saltSegment = parts[3];
  if (!paramSegment || !saltSegment || !BASE64URL_SALT_REGEX.test(saltSegment)) {
    await performDummyPasswordWork(password);
    return null;
  }

  const validatedParams = parseAndValidateScryptParams(paramSegment);
  if (!validatedParams) {
    await performDummyPasswordWork(password);
    return null;
  }

  const salt = Buffer.from(saltSegment, 'base64url');
  if (salt.length < SCRYPT_LIMITS.minSaltBytes || salt.length > SCRYPT_LIMITS.maxSaltBytes) {
    await performDummyPasswordWork(password);
    return null;
  }

  const { N, r, p } = validatedParams;

  try {
    const derivedKey = await runScrypt(password, salt, {
      N,
      r,
      p,
      keylen: SCRYPT_PARAMS.keylen,
      maxmem: SCRYPT_PARAMS.maxmem,
    });
    const hashB64 = derivedKey.toString('base64url');
    return `$scrypt$n=${N},r=${r},p=${p}$${saltSegment}$${hashB64}`;
  } catch {
    await performDummyPasswordWork(password);
    return null;
  }
}

/**
 * Verifies a plaintext password against a PHC-formatted scrypt hash using
 * `crypto.timingSafeEqual` on the derived key buffers.
 */
export async function verifyPassword(password: string, storedPhcHash: string): Promise<boolean> {
  if (
    !password ||
    password.length > 256 ||
    !storedPhcHash ||
    storedPhcHash.length > SCRYPT_LIMITS.maxPhcLength
  ) {
    return false;
  }

  const parts = storedPhcHash.split('$');
  // Expected: ['', 'scrypt', 'n=16384,r=8,p=1', '<saltB64>', '<hashB64>']
  if (parts.length !== 5 || parts[0] !== '' || parts[1] !== 'scrypt') {
    return false;
  }

  const paramSegment = parts[2];
  const saltSegment = parts[3];
  const hashSegment = parts[4];
  if (
    !paramSegment ||
    !saltSegment ||
    !hashSegment ||
    !BASE64URL_SALT_REGEX.test(saltSegment) ||
    !BASE64URL_HASH_REGEX.test(hashSegment)
  ) {
    return false;
  }

  const validatedParams = parseAndValidateScryptParams(paramSegment);
  if (!validatedParams) {
    return false;
  }

  const salt = Buffer.from(saltSegment, 'base64url');
  const expectedKey = Buffer.from(hashSegment, 'base64url');
  if (
    salt.length < SCRYPT_LIMITS.minSaltBytes ||
    salt.length > SCRYPT_LIMITS.maxSaltBytes ||
    expectedKey.length < SCRYPT_LIMITS.minKeyBytes ||
    expectedKey.length > SCRYPT_LIMITS.maxKeyBytes
  ) {
    return false;
  }

  const { N, r, p } = validatedParams;

  try {
    const derivedKey = await runScrypt(password, salt, {
      N,
      r,
      p,
      keylen: expectedKey.length,
      maxmem: SCRYPT_PARAMS.maxmem,
    });

    if (derivedKey.length !== expectedKey.length) {
      return false;
    }

    return timingSafeEqual(derivedKey, expectedKey);
  } catch {
    return false;
  }
}

const DUMMY_SALT = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');

/**
 * Performs a dummy scrypt computation with the default KDF parameters when a
 * KDF specification or password input is rejected, avoiding skipped KDF work.
 */
export async function performDummyPasswordWork(password: string): Promise<void> {
  await runScrypt(password.slice(0, 256) || 'dummy-password', DUMMY_SALT, SCRYPT_PARAMS);
}

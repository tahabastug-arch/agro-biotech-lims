import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { assertSafeTestDatabaseUrl } from '../../src/config/env.js';
import {
  isFatalConnectionError,
  withAuthenticatedDbContext,
  withTransaction,
} from '../../src/db/context.js';
import type { DbClient, DbPool } from '../../src/db/pool.js';
import {
  loginWithPassword,
  verifySessionByRawToken,
} from '../../src/modules/auth/auth.service.js';
import { listAuthorizedProjects } from '../../src/modules/projects/projects.service.js';
import {
  calculateScryptMemoryBytes,
  derivePasswordPhcFromKdfSpec,
  hashPassword,
  parseAndValidateScryptParams,
  performDummyPasswordWork,
  SCRYPT_LIMITS,
  SCRYPT_PARAMS,
  SYNTHETIC_INVALID_CANDIDATE_PHC,
  verifyPassword,
} from '../../src/security/password.js';
import {
  generateSecureToken,
  hashTokenSha256,
  verifyTokenAgainstHash,
} from '../../src/security/token.js';

describe('Password Hashing & Verification (scrypt PHC)', () => {
  it('hashes a valid password into PHC scrypt format and verifies it accurately', async () => {
    const raw = 'AgroBiotech#SecurePass2026';
    const hashed = await hashPassword(raw);

    expect(hashed.startsWith('$scrypt$n=16384,r=8,p=1$')).toBe(true);
    expect(hashed).not.toContain(raw);

    const isValid = await verifyPassword(raw, hashed);
    expect(isValid).toBe(true);

    const isWrongValid = await verifyPassword('AgroBiotech#WrongPass2026', hashed);
    expect(isWrongValid).toBe(false);
  });

  it('produces unique salts for identical passwords', async () => {
    const h1 = await hashPassword('SamePassword!1234');
    const h2 = await hashPassword('SamePassword!1234');
    expect(h1).not.toBe(h2);
  });

  it('rejects malformed or weak password lengths and malformed hashes', async () => {
    await expect(hashPassword('short')).rejects.toThrow();
    expect(await verifyPassword('validPass123', 'not-a-valid-phc-hash')).toBe(false);
    expect(await verifyPassword('', '$scrypt$n=16384,r=8,p=1$abc$def')).toBe(false);
    expect(await verifyPassword('validPass123', 'A'.repeat(300))).toBe(false);
  });

  it('executes dummy password work without throwing', async () => {
    await expect(performDummyPasswordWork('nonexistent-user-pass')).resolves.toBeUndefined();
  });

  it('derives candidate PHC hash from non-secret KDF salt spec without requiring the stored digest (Y1)', async () => {
    const raw = 'AgroBiotech#SecurePass2026';
    const fullPhc = await hashPassword(raw);
    const parts = fullPhc.split('$');
    const kdfSpecOnly = `$scrypt$${parts[2]}$${parts[3]}`;

    const candidateMatch = await derivePasswordPhcFromKdfSpec(raw, kdfSpecOnly);
    expect(candidateMatch).toBe(fullPhc);

    const candidateMismatch = await derivePasswordPhcFromKdfSpec('WrongPass!2026', kdfSpecOnly);
    expect(candidateMismatch).not.toBeNull();
    expect(candidateMismatch).not.toBe(fullPhc);

    expect(await derivePasswordPhcFromKdfSpec(raw, 'malformed-spec')).toBeNull();
    expect(await derivePasswordPhcFromKdfSpec('', kdfSpecOnly)).toBeNull();
  });

  it('enforces scrypt N/r/p and 64 MiB maxmem bounds and executes dummy work on invalid KDF specs (Y1.B)', async () => {
    // Valid parameter combinations within 64 MiB maxmem
    expect(parseAndValidateScryptParams('n=16384,r=8,p=1')).toEqual({ N: 16384, r: 8, p: 1 });
    expect(parseAndValidateScryptParams('n=32768,r=8,p=1')).toEqual({ N: 32768, r: 8, p: 1 });
    expect(calculateScryptMemoryBytes(16384, 8, 1)).toBeLessThanOrEqual(SCRYPT_PARAMS.maxmem);
    expect(calculateScryptMemoryBytes(32768, 8, 1)).toBeLessThanOrEqual(SCRYPT_PARAMS.maxmem);

    // Combinations that exceed 64 MiB (67,108,864 bytes) or work limits must be rejected before OpenSSL call
    expect(calculateScryptMemoryBytes(65536, 8, 1)).toBeGreaterThan(SCRYPT_PARAMS.maxmem);
    expect(calculateScryptMemoryBytes(32768, 16, 1)).toBeGreaterThan(SCRYPT_PARAMS.maxmem);
    expect(parseAndValidateScryptParams('n=65536,r=8,p=1')).toBeNull();
    expect(parseAndValidateScryptParams('n=131072,r=8,p=1')).toBeNull();
    expect(parseAndValidateScryptParams('n=32768,r=16,p=1')).toBeNull();
    expect(parseAndValidateScryptParams('n=32768,r=8,p=4')).toBeNull(); // exceeds maxWorkProduct
    expect(parseAndValidateScryptParams('n=15000,r=8,p=1')).toBeNull(); // N not power of 2
    expect(parseAndValidateScryptParams('n=16384abc,r=8,p=1')).toBeNull();
    expect(parseAndValidateScryptParams('n=16384,r=8,p=1,extra=1')).toBeNull();

    // Verify SYNTHETIC_INVALID_CANDIDATE_PHC matches strict PHC length & format
    expect(SYNTHETIC_INVALID_CANDIDATE_PHC.length).toBe(133);
    expect(SYNTHETIC_INVALID_CANDIDATE_PHC).toMatch(
      /^\$scrypt\$n=16384,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/
    );

    // Over-limit KDF spec must NOT fast-fail in <1ms; it must run dummy scrypt work before returning null
    const overLimitSpec = '$scrypt$n=131072,r=8,p=1$Aei-hqJIh3ZOEjPLQt_ODw';
    const t0 = performance.now();
    const overLimitResult = await derivePasswordPhcFromKdfSpec('AgroBiotech#2026!', overLimitSpec);
    const elapsedMs = performance.now() - t0;
    expect(overLimitResult).toBeNull();
    expect(elapsedMs).toBeGreaterThan(5);

    // Overlong KDF spec (> maxKdfSpecLength) is also rejected after dummy work
    const overlongSpec = `$scrypt$n=16384,r=8,p=1$${'A'.repeat(SCRYPT_LIMITS.maxKdfSpecLength)}`;
    expect(await derivePasswordPhcFromKdfSpec('AgroBiotech#2026!', overlongSpec)).toBeNull();
  });
});

describe('CSPRNG Token Generation & SHA-256 Digest Verification', () => {
  it('generates URL-safe high-entropy tokens and stores only 64-char SHA-256 hex digest', () => {
    const rawToken = generateSecureToken(32);
    expect(rawToken.length).toBeGreaterThanOrEqual(42);

    const digest = hashTokenSha256(rawToken);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toBe(rawToken);

    expect(verifyTokenAgainstHash(rawToken, digest)).toBe(true);
    expect(verifyTokenAgainstHash(`${rawToken}x`, digest)).toBe(false);
  });

  it('blocks test database helper from targeting non-_test database URLs', () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        'postgres://lims_app:pw@127.0.0.1:54329/agro_lims_dev',
        'DATABASE_APP_URL'
      )
    ).toThrow(/SECURITY SAFETY BLOCK/);

    expect(() =>
      assertSafeTestDatabaseUrl(
        'postgres://lims_app:pw@127.0.0.1:54329/agro_lims_prod',
        'DATABASE_APP_URL'
      )
    ).toThrow(/SECURITY SAFETY BLOCK/);

    // Y4: a *_test name on the development port is NOT safe (used to be accepted).
    expect(() =>
      assertSafeTestDatabaseUrl(
        'postgres://lims_app:pw@127.0.0.1:54329/agro_lims_test',
        'DATABASE_APP_URL'
      )
    ).toThrow(/SECURITY SAFETY BLOCK.*54329/);

    expect(() =>
      assertSafeTestDatabaseUrl(
        'postgres://lims_app:pw@127.0.0.1:55871/agro_lims_test',
        'DATABASE_APP_URL'
      )
    ).not.toThrow();
  });
});

describe('Database Transaction & Pool Hygiene Policy (Y2 context.ts)', () => {
  it('classifies recoverable 57014 query cancellations separately from fatal connection/session errors', () => {
    expect(isFatalConnectionError({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(false);
    expect(isFatalConnectionError({ code: '23505', message: 'duplicate key value' })).toBe(false);
    expect(isFatalConnectionError({ code: '42501', message: 'permission denied' })).toBe(false);

    expect(isFatalConnectionError({ code: '25P03', message: 'terminating connection due to idle-in-transaction timeout' })).toBe(true);
    expect(isFatalConnectionError({ code: '08006', message: 'connection failure' })).toBe(true);
    expect(isFatalConnectionError({ code: '08003', message: 'connection does not exist' })).toBe(true);
    expect(isFatalConnectionError({ code: '57P01', message: 'terminating connection due to administrator command' })).toBe(true);
    expect(isFatalConnectionError({ code: '57P02', message: 'crash shutdown' })).toBe(true);
    expect(isFatalConnectionError({ code: '57P03', message: 'cannot connect now' })).toBe(true);
    expect(isFatalConnectionError({ syscall: 'write', message: 'write EPIPE' })).toBe(true);
  });

  it('releases client normally (release(undefined)) after 57014 statement_timeout when ROLLBACK succeeds', async () => {
    const releaseSpy = vi.fn();
    const querySpy = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const mockClient = {
      query: querySpy,
      release: releaseSpy,
    } as unknown as DbClient;
    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    } as unknown as DbPool;

    const timeoutErr = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    });

    await expect(
      withTransaction(mockPool, async () => {
        throw timeoutErr;
      })
    ).rejects.toThrow(timeoutErr);

    expect(querySpy).toHaveBeenCalledWith('ROLLBACK');
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledWith(undefined);
  });

  it('evicts client (release(error)) on 25P03 idle_in_transaction_session_timeout or ROLLBACK failure or COMMIT failure', async () => {
    // 1. 25P03 fatal idle-in-transaction timeout
    const release25P03 = vi.fn();
    const client25P03 = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      release: release25P03,
    } as unknown as DbClient;
    const pool25P03 = { connect: vi.fn().mockResolvedValue(client25P03) } as unknown as DbPool;
    const idleErr = Object.assign(new Error('terminating connection due to idle-in-transaction timeout'), {
      code: '25P03',
    });

    await expect(
      withTransaction(pool25P03, async () => {
        throw idleErr;
      })
    ).rejects.toThrow(idleErr);
    expect(release25P03).toHaveBeenCalledWith(idleErr);

    // 2. ROLLBACK failure on otherwise non-fatal error must evict client with rollbackErr
    const releaseRollbackFail = vi.fn();
    const rollbackErr = new Error('socket closed during rollback');
    const clientRollbackFail = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql === 'ROLLBACK') {
          throw rollbackErr;
        }
        return { rows: [], rowCount: 0 };
      }),
      release: releaseRollbackFail,
    } as unknown as DbClient;
    const poolRollbackFail = {
      connect: vi.fn().mockResolvedValue(clientRollbackFail),
    } as unknown as DbPool;

    await expect(
      withTransaction(poolRollbackFail, async () => {
        throw new Error('application validation error');
      })
    ).rejects.toThrow('application validation error');
    expect(releaseRollbackFail).toHaveBeenCalledWith(rollbackErr);

    // 3. Ambiguous COMMIT failure must evict client even if subsequent ROLLBACK does not throw
    const releaseCommitFail = vi.fn();
    const commitErr = new Error('connection reset during COMMIT');
    const clientCommitFail = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql === 'COMMIT') {
          throw commitErr;
        }
        return { rows: [], rowCount: 0 };
      }),
      release: releaseCommitFail,
    } as unknown as DbClient;
    const poolCommitFail = {
      connect: vi.fn().mockResolvedValue(clientCommitFail),
    } as unknown as DbPool;

    await expect(
      withTransaction(poolCommitFail, async () => 'ok')
    ).rejects.toThrow(commitErr);
    expect(releaseCommitFail).toHaveBeenCalledWith(commitErr);
  });

  it('validates sessionTokenHash format in withAuthenticatedDbContext before checking out a DB client', async () => {
    const connectSpy = vi.fn();
    const mockPool = { connect: connectSpy } as unknown as DbPool;

    await expect(
      withAuthenticatedDbContext(mockPool, { sessionTokenHash: 'not-a-sha256-hex' }, async () => 'ok')
    ).rejects.toThrow(/Invalid sessionTokenHash format/i);

    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('rejects cross-session identity mismatch in withAuthenticatedDbContext and listAuthorizedProjects when sessionTokenHash resolves to a different user or lab', async () => {
    const validTokenHash = hashTokenSha256('pi-session-raw-token');
    const piUserId = '11111111-1111-4111-8111-111111111111';
    const researcherUserId = '22222222-2222-4222-8222-222222222222';
    const genomicsLabId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const pathologyLabId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const releaseSpy = vi.fn();
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('public.app_current_user_id()')) {
        return {
          rows: [{ user_id: piUserId, lab_id: genomicsLabId }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const mockClient = {
      query: querySpy,
      release: releaseSpy,
    } as unknown as DbClient;
    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    } as unknown as DbPool;

    // 1. Mismatched userId (passing PI's sessionTokenHash while claiming researcherUserId)
    await expect(
      listAuthorizedProjects(mockPool, {
        sessionTokenHash: validTokenHash,
        userId: researcherUserId,
        labId: genomicsLabId,
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SESSION_IDENTITY_MISMATCH',
    });

    expect(querySpy).toHaveBeenCalledWith('ROLLBACK');

    // 2. Mismatched labId (passing PI's Genomics sessionTokenHash while claiming pathologyLabId)
    await expect(
      withAuthenticatedDbContext(
        mockPool,
        {
          sessionTokenHash: validTokenHash,
          userId: piUserId,
          labId: pathologyLabId,
        },
        async () => 'should-not-run'
      )
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SESSION_IDENTITY_MISMATCH',
    });

    // 3. Matching userId and labId succeeds
    const okResult = await withAuthenticatedDbContext(
      mockPool,
      {
        sessionTokenHash: validTokenHash,
        userId: piUserId,
        labId: genomicsLabId,
      },
      async () => 'authorized-ok'
    );
    expect(okResult).toBe('authorized-ok');
  });

  it('prevents using a leaked/known sessionTokenHash as a raw session token in verifySessionByRawToken and enforces password-verified 8-arg auth_create_session in loginWithPassword', async () => {
    const rawToken = generateSecureToken(32);
    const storedTokenHash = hashTokenSha256(rawToken);
    const doubleHashed = hashTokenSha256(storedTokenHash);

    // 1. Passing storedTokenHash to verifySessionByRawToken hashes it again (doubleHashed !== storedTokenHash)
    const verifyQueries: Array<{ sql: string; params: unknown[] }> = [];
    const verifyPool = {
      query: vi.fn().mockImplementation(async (sql: string, params: unknown[] = []) => {
        verifyQueries.push({ sql, params });
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as DbPool;

    await expect(
      verifySessionByRawToken(verifyPool, storedTokenHash)
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    });

    expect(verifyQueries[0]?.params[0]).toBe(doubleHashed);
    expect(verifyQueries[0]?.params[0]).not.toBe(storedTokenHash);

    // 2. loginWithPassword calls the 8-argument password-verified public.auth_create_session
    const fullPhc = await hashPassword('AgroBiotech#2026!');
    const parts = fullPhc.split('$');
    const kdfSpec = `$scrypt$${parts[2]}$${parts[3]}`;

    const clientCalls: Array<{ sql: string; params: unknown[] }> = [];
    const mockTxClient = {
      query: vi.fn().mockImplementation(async (sql: string, params: unknown[] = []) => {
        clientCalls.push({ sql, params });
        if (sql.includes('FROM public.auth_create_session')) {
          return {
            rows: [
              {
                outcome: 'INVALID_CREDENTIALS',
                session_id: null,
                user_id: null,
                email: null,
                full_name: null,
                title: null,
                active_lab_id: null,
                expires_at: null,
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    } as unknown as DbClient;

    const loginPool = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('auth_lookup_user_for_login')) {
          return { rows: [{ kdf_spec: kdfSpec }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
      connect: vi.fn().mockResolvedValue(mockTxClient),
    } as unknown as DbPool;

    await expect(
      loginWithPassword(loginPool, {
        email: 'aylin.kaya@agrobiotech.local',
        password: 'WrongPassword!2026',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest-unit',
        sessionTtlHours: 8,
      })
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    });

    const createSessionCall = clientCalls.find((c) =>
      c.sql.includes('FROM public.auth_create_session($1, $2, $3, $4, $5, $6, $7, $8)')
    );
    expect(createSessionCall).toBeDefined();
    expect(createSessionCall?.params).toHaveLength(8);
    expect(createSessionCall?.params[0]).toBe('aylin.kaya@agrobiotech.local');
    expect(String(createSessionCall?.params[1])).toMatch(/^\$scrypt\$n=16384,r=8,p=1\$/);
  });
});

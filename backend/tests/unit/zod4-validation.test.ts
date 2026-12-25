import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../../src/app.js';
import { loadConfig, type AppConfig } from '../../src/config/env.js';
import type { DbPool } from '../../src/db/pool.js';

function createTestConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    PORT: '4000',
    HOST: '127.0.0.1',
    DATABASE_APP_URL: 'postgres://lims_app:test@127.0.0.1:65432/agro_lims_test',
    DATABASE_MIGRATE_URL: 'postgres://lims_owner:test@127.0.0.1:65432/agro_lims_test',
    SESSION_PEPPER: 'a'.repeat(32),
    CSRF_SECRET: 'b'.repeat(32),
    ALLOWED_ORIGINS: 'http://localhost:5173',
    STORAGE_DIR: '/tmp/agro-lims-zod4-test-storage',
    LOG_LEVEL: 'silent',
    TRUST_PROXY: 'false',
    COOKIE_SECURE: 'false',
  });
}

function createDummyPool(): DbPool {
  return {
    query: async () => ({ rows: [], rowCount: 0 }),
    connect: async () => {
      throw new Error('DB not expected in validation unit test');
    },
    end: async () => {},
  } as unknown as DbPool;
}

describe('Y18.2 Zod 4 Migration, Security & Validation Tests', () => {
  it('accepts valid request payloads and rejects invalid/missing required fields with 400 VALIDATION_ERROR', async () => {
    const app = await buildApp({ config: createTestConfig(), pool: createDummyPool() });
    try {
      // Valid payload passes Zod validation (reaches DB/auth service, not 400 VALIDATION_ERROR)
      const validRes = await app.inject({
        method: 'POST',
        url: '/auth/login',
        headers: { origin: 'http://localhost:5173' },
        payload: {
          email: 'researcher@example.com',
          password: 'ValidPassword123!',
          labId: '550e8400-e29b-41d4-a716-446655440000',
        },
      });
      expect(validRes.statusCode).not.toBe(400);

      // Missing password (required)
      const missingRes = await app.inject({
        method: 'POST',
        url: '/auth/login',
        headers: { origin: 'http://localhost:5173' },
        payload: { email: 'researcher@example.com' },
      });
      expect(missingRes.statusCode).toBe(400);
      const missingBody = missingRes.json();
      expect(missingBody.error?.code).toBe('VALIDATION_ERROR');
      expect(typeof missingBody.error?.message).toBe('string');

      // Invalid email
      const badEmailRes = await app.inject({
        method: 'POST',
        url: '/auth/login',
        headers: { origin: 'http://localhost:5173' },
        payload: { email: 'not-an-email', password: 'ValidPassword123!' },
      });
      expect(badEmailRes.statusCode).toBe(400);
      expect(badEmailRes.json().error?.code).toBe('VALIDATION_ERROR');

      // Invalid UUID for optional labId
      const badUuidRes = await app.inject({
        method: 'POST',
        url: '/auth/login',
        headers: { origin: 'http://localhost:5173' },
        payload: {
          email: 'researcher@example.com',
          password: 'ValidPassword123!',
          labId: 'not-a-uuid',
        },
      });
      expect(badUuidRes.statusCode).toBe(400);
      expect(badUuidRes.json().error?.code).toBe('VALIDATION_ERROR');
    } finally {
      await app.close();
    }
  });

  it('distinguishes null, undefined, empty string, and 0 accurately in Zod 4 schemas', () => {
    const Schema = z.object({
      requiredStr: z.string().trim().min(1).max(100),
      nullableStr: z.string().trim().max(100).nullable().optional(),
      strictNumber: z.number().int().min(0).max(100),
      coercedNumber: z.coerce.number().int().min(0).max(100),
      optionalFlag: z.boolean().default(true),
    });

    // 0 is valid (>= 0), undefined triggers default(true), null allowed on nullableStr
    const valid = Schema.parse({
      requiredStr: '  hello  ',
      nullableStr: null,
      strictNumber: 0,
      coercedNumber: '0',
    });
    expect(valid).toEqual({
      requiredStr: 'hello',
      nullableStr: null,
      strictNumber: 0,
      coercedNumber: 0,
      optionalFlag: true,
    });

    // Empty string fails min(1) after trim
    expect(Schema.safeParse({ requiredStr: '   ', strictNumber: 0, coercedNumber: 0 }).success).toBe(false);
    // null fails non-nullable requiredStr
    expect(Schema.safeParse({ requiredStr: null, strictNumber: 0, coercedNumber: 0 }).success).toBe(false);
    // undefined fails required strictNumber and coercedNumber
    expect(Schema.safeParse({ requiredStr: 'ok', coercedNumber: 0 }).success).toBe(false);
    expect(Schema.safeParse({ requiredStr: 'ok', strictNumber: 0 }).success).toBe(false);
    // null fails non-nullable strictNumber
    expect(Schema.safeParse({ requiredStr: 'ok', strictNumber: null, coercedNumber: 0 }).success).toBe(false);
  });

  it('preserves numeric bounds, array length limits, nested objects, and 2-arg z.record validation', () => {
    const NestedSchema = z.object({
      exclusionReasons: z.record(z.string(), z.string().trim().max(500)).optional(),
      transformations: z
        .record(z.string(), z.enum(['none', 'log10', 'ln', 'sqrt', 'scale']))
        .optional(),
      filters: z
        .array(
          z.object({
            variableCode: z.string().trim().min(1).max(64),
            operator: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'not_missing']),
            value: z.union([z.string(), z.number(), z.null()]).optional(),
          })
        )
        .max(20)
        .optional(),
      confidenceLevel: z.number().min(0.51).max(0.999).optional(),
    });

    const ok = NestedSchema.safeParse({
      exclusionReasons: { obs1: 'Outlier' },
      transformations: { height: 'log10' },
      filters: [{ variableCode: 'ph', operator: 'gte', value: 5.5 }],
      confidenceLevel: 0.95,
    });
    expect(ok.success).toBe(true);

    // Invalid enum in record value
    expect(
      NestedSchema.safeParse({ transformations: { height: 'cube_root' } }).success
    ).toBe(false);

    // Out-of-bounds numeric confidenceLevel
    expect(NestedSchema.safeParse({ confidenceLevel: 0.5 }).success).toBe(false);
    expect(NestedSchema.safeParse({ confidenceLevel: 1.0 }).success).toBe(false);

    // Array exceeding max(20)
    const tooManyFilters = Array.from({ length: 21 }, (_, i) => ({
      variableCode: `v${i}`,
      operator: 'eq' as const,
      value: i,
    }));
    expect(NestedSchema.safeParse({ filters: tooManyFilters }).success).toBe(false);
  });

  it('rejects oversized collections quickly without memory exhaustion (GHSA-mrhx-c7xc-m3w5)', () => {
    const ConstrainedCollectionSchema = z.object({
      ids: z.array(z.string().uuid()).max(50),
      tags: z.array(z.string().trim().min(1).max(60)).max(30),
      metadata: z.record(z.string(), z.unknown()).refine(
        (obj) => Object.keys(obj).length <= 64,
        'En fazla 64 anahtar.'
      ),
    });

    const hugeInvalidArray = new Array(50_000).fill('not-a-uuid');
    const started = performance.now();
    const res = ConstrainedCollectionSchema.safeParse({
      ids: hugeInvalidArray,
      tags: new Array(10_000).fill('tag'),
      metadata: {},
    });
    const elapsedMs = performance.now() - started;

    expect(res.success).toBe(false);
    // Zod 4.6.7+ should reject constrained oversized collections promptly
    expect(elapsedMs).toBeLessThan(1000);
  });
});

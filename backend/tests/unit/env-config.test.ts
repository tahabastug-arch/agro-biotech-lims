import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { DbPool } from '../../src/db/pool.js';
import {
  assertSafeTestDatabaseUrl,
  ConfigError,
  loadConfig,
  parseDatabaseUrl,
} from '../../src/config/env.js';

describe('O11: Fail-Closed Configuration & Environment Validation', () => {
  const validDevEnv = {
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: '4000',
    DATABASE_APP_URL: 'postgres://lims_app:dev_app_pw_123456@127.0.0.1:54329/agro_lims_dev',
    DATABASE_MIGRATE_URL: 'postgres://lims_owner:dev_owner_pw_123456@127.0.0.1:54329/agro_lims_dev',
    ALLOWED_ORIGINS: 'http://localhost:5173',
  };

  const validProdEnv = {
    NODE_ENV: 'production',
    HOST: '0.0.0.0',
    PORT: '4000',
    DATABASE_APP_URL:
      'postgres://lims_app:Pr0d_Str0ng_App_Secret_987654!@db.internal.lims.org:5432/agro_lims_prod',
    DATABASE_MIGRATE_URL:
      'postgres://lims_owner:Pr0d_Str0ng_Owner_Secret_987654!@db.internal.lims.org:5432/agro_lims_prod',
    ALLOWED_ORIGINS: 'https://lims.agro-research.org,https://portal.agro-research.org',
  };

  it('rejects missing or invalid NODE_ENV instead of silently defaulting to development', () => {
    expect(() =>
      loadConfig({
        DATABASE_APP_URL: validDevEnv.DATABASE_APP_URL,
        DATABASE_MIGRATE_URL: validDevEnv.DATABASE_MIGRATE_URL,
      }),
    ).toThrow(/NODE_ENV açıkça tanımlanmalı/);

    expect(() =>
      loadConfig({
        ...validDevEnv,
        NODE_ENV: 'staging',
      }),
    ).toThrow(/NODE_ENV yalnızca development \| test \| production olabilir/);
  });

  it('never falls back to hardcoded database URLs or credentials when DATABASE_*_URL is missing', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'development',
        DATABASE_MIGRATE_URL: validDevEnv.DATABASE_MIGRATE_URL,
      }),
    ).toThrow(/DATABASE_APP_URL tanımlı değil/);

    expect(() =>
      loadConfig({
        NODE_ENV: 'development',
        DATABASE_APP_URL: validDevEnv.DATABASE_APP_URL,
      }),
    ).toThrow(/DATABASE_MIGRATE_URL tanımlı değil/);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: 'https://lims.agro-research.org',
      }),
    ).toThrow(ConfigError);
  });

  it('rejects identical database roles for DATABASE_APP_URL and DATABASE_MIGRATE_URL', () => {
    expect(() =>
      loadConfig({
        ...validDevEnv,
        DATABASE_MIGRATE_URL:
          'postgres://lims_app:dev_owner_pw_123456@127.0.0.1:54329/agro_lims_dev',
      }),
    ).toThrow(/must use distinct database roles/);
  });

  it('rejects database URLs with missing username, password, or database name', () => {
    expect(() =>
      parseDatabaseUrl('postgres://lims_app@127.0.0.1:54329/agro_lims_dev', 'DATABASE_APP_URL'),
    ).toThrow(/parola içermeli/);

    expect(() =>
      parseDatabaseUrl('postgres://:secret@127.0.0.1:54329/agro_lims_dev', 'DATABASE_APP_URL'),
    ).toThrow(/kullanıcı adı içermeli/);

    expect(() =>
      parseDatabaseUrl('postgres://lims_app:secret@127.0.0.1:54329/', 'DATABASE_APP_URL'),
    ).toThrow(/veritabanı adı içermeli/);
  });

  it('rejects libpq connection query parameters that could override host, port, or database', () => {
    expect(() =>
      parseDatabaseUrl(
        'postgres://lims_app:secret@127.0.0.1:55111/agro_lims_test?host=prod.internal&port=5432',
        'DATABASE_APP_URL',
      ),
    ).toThrow(/sorgu parametresi host\/port\/kimlik\/veritabanını geçersiz kılabileceği için reddedildi/);

    expect(() =>
      assertSafeTestDatabaseUrl(
        'postgres://lims_app:secret@127.0.0.1:55111/agro_lims_test?sslmode=disable',
        'DATABASE_APP_URL',
      ),
    ).toThrow(/test bağlantı URL'sinde sorgu parametresine izin verilmez/);
  });

  it('enforces strict production requirements on ALLOWED_ORIGINS', () => {
    // Missing ALLOWED_ORIGINS in production
    expect(() =>
      loadConfig({
        ...validProdEnv,
        ALLOWED_ORIGINS: undefined,
      }),
    ).toThrow(/ALLOWED_ORIGINS üretimde açıkça tanımlanmalı/);

    // HTTP (non-HTTPS) origin in production
    expect(() =>
      loadConfig({
        ...validProdEnv,
        ALLOWED_ORIGINS: 'http://lims.agro-research.org',
      }),
    ).toThrow(/HTTPS olmalı/);

    // Loopback origin in production
    expect(() =>
      loadConfig({
        ...validProdEnv,
        ALLOWED_ORIGINS: 'https://localhost:5173',
      }),
    ).toThrow(/loopback origin/);

    // Wildcard or null origin
    expect(() =>
      loadConfig({
        ...validProdEnv,
        ALLOWED_ORIGINS: '*',
      }),
    ).toThrow(/joker\/null origin/);

    // Path or query on origin
    expect(() =>
      loadConfig({
        ...validProdEnv,
        ALLOWED_ORIGINS: 'https://lims.agro-research.org/app',
      }),
    ).toThrow(/yalnızca şema\+host\+port içermeli/);
  });

  it('enforces strong non-default database passwords and non-dev/test database names in production', () => {
    // Known local dev password rejected in production
    expect(() =>
      loadConfig({
        ...validProdEnv,
        DATABASE_APP_URL:
          'postgres://lims_app:local_dev_app_pw@db.internal.lims.org:5432/agro_lims_prod',
      }),
    ).toThrow(/bilinen geliştirme\/örnek parolası üretimde kullanılamaz/);

    // Placeholder password pattern rejected in production even when >= 16 chars
    expect(() =>
      loadConfig({
        ...validProdEnv,
        DATABASE_APP_URL:
          'postgres://lims_app:CHANGE_ME_LOCAL_APP_DEV_ONLY@db.internal.lims.org:5432/agro_lims_prod',
      }),
    ).toThrow(/bilinen geliştirme\/örnek parolası üretimde kullanılamaz/);

    // Short password rejected in production
    expect(() =>
      loadConfig({
        ...validProdEnv,
        DATABASE_APP_URL:
          'postgres://lims_app:ShortPw123!@db.internal.lims.org:5432/agro_lims_prod',
      }),
    ).toThrow(/en az 16 karakter olmalı/);

    // Identical app and migration passwords rejected in production
    expect(() =>
      loadConfig({
        ...validProdEnv,
        DATABASE_MIGRATE_URL:
          'postgres://lims_owner:Pr0d_Str0ng_App_Secret_987654!@db.internal.lims.org:5432/agro_lims_prod',
      }),
    ).toThrow(/distinct passwords in production/);

    // _dev or _test database name rejected in production
    expect(() =>
      loadConfig({
        ...validProdEnv,
        DATABASE_APP_URL:
          'postgres://lims_app:Pr0d_Str0ng_App_Secret_987654!@db.internal.lims.org:5432/agro_lims_dev',
      }),
    ).toThrow(/üretimde "_dev"\/"_test" veritabanı hedeflenemez/);
  });

  it('does not leak raw secret values in ConfigError messages', () => {
    const sensitiveSecret = 'local_dev_owner_pw_super_sensitive_marker';
    try {
      loadConfig({
        ...validProdEnv,
        DATABASE_APP_URL: `postgres://lims_app:${sensitiveSecret}@db.internal.lims.org:5432/agro_lims_prod`,
      });
      expect.fail('Expected loadConfig to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).not.toContain(sensitiveSecret);
    }
  });

  it('accepts valid development and production configurations and defaults PORT to 4000', () => {
    const devCfg = loadConfig({
      NODE_ENV: 'development',
      DATABASE_APP_URL: validDevEnv.DATABASE_APP_URL,
      DATABASE_MIGRATE_URL: validDevEnv.DATABASE_MIGRATE_URL,
    });
    expect(devCfg.NODE_ENV).toBe('development');
    expect(devCfg.PORT).toBe(4000);
    expect(devCfg.SESSION_COOKIE_NAME).toBe('lims_session');
    expect(devCfg.ALLOWED_ORIGINS).toEqual([
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ]);

    const prodCfg = loadConfig(validProdEnv);
    expect(prodCfg.NODE_ENV).toBe('production');
    expect(prodCfg.DESKTOP_LOCAL_MODE).toBe(false);
    expect(prodCfg.PORT).toBe(4000);
    expect(prodCfg.ALLOWED_ORIGINS).toEqual([
      'https://lims.agro-research.org',
      'https://portal.agro-research.org',
    ]);
  });

  describe('Y23.1.1: Desktop Local Origin Security (DESKTOP_LOCAL_MODE)', () => {
    const validDesktopProdEnv = {
      ...validProdEnv,
      HOST: '127.0.0.1',
      DESKTOP_LOCAL_MODE: 'true',
      ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
    };

    it('defaults DESKTOP_LOCAL_MODE to false and preserves strict HTTPS production rules', () => {
      const prodCfg = loadConfig(validProdEnv);
      expect(prodCfg.DESKTOP_LOCAL_MODE).toBe(false);

      expect(() =>
        loadConfig({
          ...validProdEnv,
          ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
        }),
      ).toThrow(/HTTPS olmalı/);
    });

    it('accepts DESKTOP_LOCAL_MODE=true in production ONLY with HOST=127.0.0.1 and exact http://127.0.0.1:<port> origin', () => {
      const cfg = loadConfig(validDesktopProdEnv);
      expect(cfg.NODE_ENV).toBe('production');
      expect(cfg.DESKTOP_LOCAL_MODE).toBe(true);
      expect(cfg.HOST).toBe('127.0.0.1');
      expect(cfg.ALLOWED_ORIGINS).toEqual(['http://127.0.0.1:4173']);
    });

    it('rejects DESKTOP_LOCAL_MODE=true when HOST is not 127.0.0.1', () => {
      for (const badHost of ['0.0.0.0', '192.168.1.50', 'localhost', '::1']) {
        expect(() =>
          loadConfig({
            ...validDesktopProdEnv,
            HOST: badHost,
          }),
        ).toThrow(/DESKTOP_LOCAL_MODE=true olduğunda HOST yalnızca "127.0.0.1" olabilir/);
      }
    });

    it('rejects non-127.0.0.1 origins, wildcards, localhost, IPv6, and external HTTP in DESKTOP_LOCAL_MODE=true', () => {
      const badOrigins = [
        '*',
        'null',
        'http://localhost:4173',
        'http://[::1]:4173',
        'http://0.0.0.0:4173',
        'http://192.168.1.25:4173',
        'http://example.com',
        'https://lims.agro-research.org',
      ];
      for (const origin of badOrigins) {
        expect(() =>
          loadConfig({
            ...validDesktopProdEnv,
            ALLOWED_ORIGINS: origin,
          }),
        ).toThrow(ConfigError);
      }
    });

    it('rejects invalid DESKTOP_LOCAL_MODE values', () => {
      expect(() =>
        loadConfig({
          ...validDesktopProdEnv,
          DESKTOP_LOCAL_MODE: 'yes',
        }),
      ).toThrow(/DESKTOP_LOCAL_MODE yalnızca "true" veya "false" olabilir/);
    });

    it('allows configured 127.0.0.1 origin and blocks untrusted origins in Fastify CORS', async () => {
      const cfg = loadConfig(validDesktopProdEnv);
      const dummyPool = {} as DbPool;
      const app = await buildApp({ config: cfg, pool: dummyPool });
      try {
        const allowedPreflight = await app.inject({
          method: 'OPTIONS',
          url: '/health',
          headers: {
            origin: 'http://127.0.0.1:4173',
            'access-control-request-method': 'POST',
          },
        });
        expect(allowedPreflight.statusCode).toBe(204);
        expect(allowedPreflight.headers['access-control-allow-origin']).toBe('http://127.0.0.1:4173');

        const blockedPreflight = await app.inject({
          method: 'OPTIONS',
          url: '/health',
          headers: {
            origin: 'http://localhost:4173',
            'access-control-request-method': 'POST',
          },
        });
        expect(blockedPreflight.headers['access-control-allow-origin']).toBeUndefined();
      } finally {
        await app.close();
      }
    });
  });
});

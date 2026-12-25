import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData, type SeededDemoData } from '../../src/db/seed-dev.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

function parseCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]!.trim()).join('; ');
}

describe('Open-Source GNU AGPL-3.0 License Endpoints & Unrestricted Feature Access', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  let seeded: SeededDemoData;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({
      config: env.config,
      pool: env.appPool,
    });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (env) await env.teardown();
  });

  beforeEach(async () => {
    await env.resetData();
    seeded = await seedDevelopmentData(env.ownerPool);
    await env.ownerPool.query(
      `UPDATE public.users SET is_platform_admin = true WHERE email = $1`,
      [seeded.users.piEmail]
    );
  });

  async function loginAsPi() {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = parseCookies(loginRes.headers['set-cookie']);
    const body = loginRes.json() as { csrfToken: string };
    return { cookie, csrfToken: body.csrfToken };
  }

  it('serves AGPL-3.0 status and legal notices and removes commercial license activation endpoints', async () => {
    const { cookie, csrfToken } = await loginAsPi();

    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/v1/license/status',
      headers: { cookie },
    });
    expect(statusRes.statusCode).toBe(200);
    const statusBody = statusRes.json() as {
      license: string;
      licenseName: string;
      copyright: string;
      openSource: boolean;
      unrestricted: boolean;
      version: string;
    };
    expect(statusBody.license).toBe('AGPL-3.0-only');
    expect(statusBody.licenseName).toBe('GNU Affero General Public License v3.0');
    expect(statusBody.copyright).toBe('Copyright (C) 2026 Taha Baştuğ');
    expect(statusBody.openSource).toBe(true);
    expect(statusBody.unrestricted).toBe(true);
    expect(statusBody.version.length).toBeGreaterThan(0);

    const legalRes = await app.inject({
      method: 'GET',
      url: '/api/v1/license/legal',
      headers: { cookie },
    });
    expect(legalRes.statusCode).toBe(200);
    const legalBody = legalRes.json() as {
      licenseText: string;
      thirdPartyNoticesSummary: string;
      thirdPartyNoticesText: string;
      packageCount: number;
    };
    expect(legalBody.licenseText).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
    expect(legalBody.licenseText).toContain('Copyright (C) 2026 Taha Baştuğ');
    expect(legalBody.thirdPartyNoticesText).toContain('PostgreSQL License');
    expect(legalBody.thirdPartyNoticesText).toContain('@fontsource/inter@');
    expect(legalBody.thirdPartyNoticesText).toContain('@fontsource/jetbrains-mono@');
    expect(legalBody.packageCount).toBeGreaterThan(100);

    // Commercial activation/removal endpoints no longer exist
    const activateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/license/activate',
      headers: { cookie, 'x-csrf-token': csrfToken, origin: trustedOrigin },
      payload: { licenseContent: '{}' },
    });
    expect(activateRes.statusCode).toBe(404);

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/license',
      headers: { cookie, 'x-csrf-token': csrfToken, origin: trustedOrigin },
    });
    expect(deleteRes.statusCode).toBe(404);
  });

  it('allows unrestricted user creation, lab creation, QMS events, and discipline modules without any license file', async () => {
    const { cookie, csrfToken } = await loginAsPi();
    const mutHeaders = { cookie, 'x-csrf-token': csrfToken, origin: trustedOrigin };

    // 1. Create additional user without quota lock
    const userRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/users',
      headers: mutHeaders,
      payload: {
        email: 'oss.researcher@agrobiotech.local',
        fullName: 'Dr. Açık Kaynak Araştırmacı',
        password: 'StrongPassword2026!#',
      },
    });
    expect(userRes.statusCode).toBe(201);

    // 2. Create additional lab without quota lock
    const labRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/labs',
      headers: mutHeaders,
      payload: {
        code: 'OSS-LAB-09',
        name: 'Açık Kaynak Biyoteknoloji Laboratuvarı',
        department: 'Moleküler Biyoloji',
      },
    });
    expect(labRes.statusCode).toBe(201);

    // 3. Create QMS quality event unconditionally
    const qmsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/quality/events',
      headers: mutHeaders,
      payload: {
        eventCode: 'QE-OSS-UNRESTRICTED-01',
        eventType: 'deviation',
        title: 'Sınırsız QMS Olayı',
        description: 'Açık kaynak AGPL-3.0 sürümünde tüm QMS modülleri açıktır.',
        severity: 'low',
      },
    });
    expect(qmsRes.statusCode).toBe(201);

    // 4. Enable analytical_chemistry discipline & module unconditionally
    const discRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/platform/lab-disciplines/analytical_chemistry',
      headers: mutHeaders,
      payload: { isActive: true },
    });
    expect(discRes.statusCode).toBe(200);

    const modRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/platform/lab-modules/analytical_chemistry/lifecycle',
      headers: mutHeaders,
      payload: { lifecycleStatus: 'enabled' },
    });
    expect(modRes.statusCode).toBe(200);

    // 5. Create plant material unconditionally
    const plantRes = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials',
      headers: mutHeaders,
      payload: {
        materialCode: 'PM-OSS-001',
        name: 'Açık Kaynak Buğday Hattı',
        materialType: 'seed_lot',
        species: 'Triticum aestivum',
      },
    });
    expect(plantRes.statusCode).toBe(201);
  });
});

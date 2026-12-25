import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData, type SeededDemoData } from '../../src/db/seed-dev.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

function parseCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!setCookieHeader) return cookies;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const item of list) {
    const firstPair = item.split(';')[0];
    if (!firstPair) continue;
    const eqIdx = firstPair.indexOf('=');
    if (eqIdx > 0) {
      cookies[firstPair.slice(0, eqIdx).trim()] = firstPair.slice(eqIdx + 1).trim();
    }
  }
  return cookies;
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

describe('Project Creation & Update API (POST /api/v1/projects, PATCH /api/v1/projects/:id)', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({ config: env.config, pool: env.appPool });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (env) await env.teardown();
  });

  beforeEach(async () => {
    await env.resetData();
  });

  it('allows first-run lab_admin on an empty lab to create public & restricted projects and immediately read them under FORCE RLS', async () => {
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/setup/initialize',
      headers: { origin: trustedOrigin },
      payload: {
        labName: 'İlk Kurulum Test Laboratuvarı',
        labCode: 'SETUP-PRJ-01',
        labDepartment: 'Bitki Biyoteknolojisi',
        disciplineKeys: ['plant_biotech'],
        adminFullName: 'Dr. Kurucu Yönetici',
        adminEmail: 'founder.admin@testlab.local',
        adminTitle: 'Laboratuvar Yöneticisi',
        adminPassword: 'FounderStrong!2026#Pass',
      },
    });
    expect(setupRes.statusCode).toBe(201);
    const cookies = parseCookies(setupRes.headers['set-cookie']);
    const csrfToken = setupRes.json().session.csrfToken as string;
    expect(csrfToken).toBeTruthy();

    // Initially 0 projects
    const emptyList = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(emptyList.statusCode).toBe(200);
    expect(emptyList.json().count).toBe(0);

    // Create restricted project
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        code: 'prj-2026-wheat-01',
        title: 'Kuraklığa Dayanıklı Buğday Hattı',
        researchArea: 'Bitki Biyoteknolojisi',
        cropSpecies: 'Triticum aestivum',
        status: 'active',
        accessLevel: 'restricted',
        startDate: '2026-01-15',
        targetEndDate: '2026-12-31',
        summary: 'Sıfır kayıtlı laboratuvarda oluşturulan kısıtlı proje.',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json().project;
    expect(created.code).toBe('PRJ-2026-WHEAT-01');
    expect(created.title).toBe('Kuraklığa Dayanıklı Buğday Hattı');
    expect(created.accessLevel).toBe('restricted');
    expect(created.myProjectRole).toBe('project_lead');

    // Immediately visible in GET /api/v1/projects under FORCE RLS
    const listAfterCreate = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(listAfterCreate.statusCode).toBe(200);
    expect(listAfterCreate.json().count).toBe(1);
    expect(listAfterCreate.json().projects[0].id).toBe(created.id);
    expect(listAfterCreate.json().projects[0].myProjectRole).toBe('project_lead');

    // Verify automatic project_memberships row exists in DB
    const pmRes = await env.ownerPool.query<{ project_role: string }>(
      `SELECT project_role FROM public.project_memberships WHERE project_id = $1`,
      [created.id]
    );
    expect(pmRes.rowCount).toBe(1);
    expect(pmRes.rows[0]?.project_role).toBe('project_lead');

    // Duplicate code in same lab returns 409
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        code: 'PRJ-2026-WHEAT-01',
        title: 'Çakışan Kodlu Proje',
        researchArea: 'Genetik',
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe('PROJECT_CODE_CONFLICT');

    // Update project via PATCH
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${created.id}`,
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        title: 'Kuraklığa Dayanıklı Buğday Hattı — Faz 2',
        status: 'on_hold',
        accessLevel: 'lab_members',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().project.title).toBe('Kuraklığa Dayanıklı Buğday Hattı — Faz 2');
    expect(patchRes.json().project.status).toBe('on_hold');
    expect(patchRes.json().project.accessLevel).toBe('lab_members');

    // Reject inverted date range
    const badDateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${created.id}`,
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        startDate: '2026-06-01',
        targetEndDate: '2026-05-01',
      },
    });
    expect(badDateRes.statusCode).toBe(400);
  });

  it('allows principal_investigator to create projects and blocks researcher role with 403', async () => {
    const seeded: SeededDemoData = await seedDevelopmentData(env.ownerPool);

    // Researcher login -> blocked from POST /api/v1/projects
    const resLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.researcherEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(resLogin.statusCode).toBe(200);
    const resCookies = parseCookies(resLogin.headers['set-cookie']);
    const resCsrf = resLogin.json().csrfToken as string;

    const deniedCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        code: 'PRJ-DENIED-01',
        title: 'Yetkisiz Proje Denemesi',
        researchArea: 'Genomik',
      },
    });
    expect(deniedCreate.statusCode).toBe(403);

    // PI login -> allowed to create project
    const piLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(piLogin.statusCode).toBe(200);
    const piCookies = parseCookies(piLogin.headers['set-cookie']);
    const piCsrf = piLogin.json().csrfToken as string;

    const piCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        code: 'PRJ-PI-2026',
        title: 'PI Tarafından Oluşturulan Proje',
        researchArea: 'Moleküler Islah',
      },
    });
    expect(piCreate.statusCode).toBe(201);
    expect(piCreate.json().project.code).toBe('PRJ-PI-2026');
    expect(piCreate.json().project.myProjectRole).toBe('project_lead');
  });
});

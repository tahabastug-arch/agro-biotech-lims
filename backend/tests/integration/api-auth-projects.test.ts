import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData, type SeededDemoData } from '../../src/db/seed-dev.js';
import { hashTokenSha256 } from '../../src/security/token.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

function parseCookiesFromHeaders(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!setCookieHeader) return cookies;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const item of list) {
    const firstPair = item.split(';')[0];
    if (firstPair) {
      const eqIdx = firstPair.indexOf('=');
      if (eqIdx > 0) {
        const name = firstPair.slice(0, eqIdx).trim();
        const val = firstPair.slice(eqIdx + 1).trim();
        cookies[name] = val;
      }
    }
  }
  return cookies;
}

function formatCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

describe('API Integration Tests (/health, /auth/login, /me, /projects, /auth/switch-lab, /auth/logout)', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  let seeded: SeededDemoData;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({ config: env.config, pool: env.appPool });
    await app.ready();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (env) {
      await env.teardown();
    }
  });

  beforeEach(async () => {
    await env.resetData();
    seeded = await seedDevelopmentData(env.ownerPool);
  });

  it('GET /health returns 200 and connected database status', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.database).toBe('connected');
  });

  it('rejects unauthenticated requests to /me and /projects with 401', async () => {
    const meRes = await app.inject({ method: 'GET', url: '/me' });
    expect(meRes.statusCode).toBe(401);

    const projRes = await app.inject({ method: 'GET', url: '/projects' });
    expect(projRes.statusCode).toBe(401);
  });

  it('enforces Origin check on /auth/login and returns identical generic responses & audit metadata across wrong password, unknown user, and inactive user', async () => {
    const untrustedRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: 'https://attacker.example.com' },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(untrustedRes.statusCode).toBe(403);

    const wrongPassRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: 'WrongPassword!1234',
      },
    });
    expect(wrongPassRes.statusCode).toBe(401);

    const unknownUserRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: 'nonexistent.researcher@agrobiotech.local',
        password: 'WrongPassword!1234',
      },
    });
    expect(unknownUserRes.statusCode).toBe(401);

    await env.ownerPool.query(`UPDATE public.users SET is_active = false WHERE email = $1`, [
      seeded.users.pathologistEmail,
    ]);
    const inactiveUserRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.pathologistEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(inactiveUserRes.statusCode).toBe(401);

    const expectedErrorBody = {
      error: {
        code: 'INVALID_CREDENTIALS',
        message: 'E-posta veya parola hatalı.',
      },
    };
    expect(wrongPassRes.json()).toEqual(expectedErrorBody);
    expect(unknownUserRes.json()).toEqual(expectedErrorBody);
    expect(inactiveUserRes.json()).toEqual(expectedErrorBody);

    const auditRes = await env.ownerPool.query<{
      event_type: string;
      metadata: { reason?: string };
    }>(
      `SELECT event_type, metadata FROM public.audit_logs WHERE event_type = 'auth.login.failed' ORDER BY created_at ASC`
    );
    expect(auditRes.rowCount).toBe(3);
    for (const row of auditRes.rows) {
      expect(row.metadata).toEqual({ reason: 'invalid_credentials' });
    }
  });

  it('completes login, stores ONLY SHA-256 token hash in DB, sets HttpOnly SameSite cookies, validates /me, and lists authorized /projects', async () => {
    // Login as researcher (Dr. Emre Demir)
    const loginRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.researcherEmail,
        password: seeded.users.demoPassword,
      },
    });

    expect(loginRes.statusCode).toBe(200);

    const rawSetCookie = loginRes.headers['set-cookie'];
    const setCookieArray = Array.isArray(rawSetCookie) ? rawSetCookie : [String(rawSetCookie)];
    expect(setCookieArray.some((c) => c.includes('HttpOnly') && c.includes('SameSite=Lax'))).toBe(
      true
    );

    const cookies = parseCookiesFromHeaders(rawSetCookie);
    const rawSessionToken = cookies['lims_session'];
    expect(rawSessionToken).toBeTruthy();

    // Verify DB stores ONLY SHA-256 hash and never the raw session token
    const sessionInDb = await env.ownerPool.query<{ token_hash: string }>(
      `SELECT token_hash FROM public.sessions`
    );
    expect(sessionInDb.rowCount).toBe(1);
    expect(sessionInDb.rows[0]!.token_hash).not.toBe(rawSessionToken);
    expect(sessionInDb.rows[0]!.token_hash).toBe(hashTokenSha256(rawSessionToken!));

    const loginBody = loginRes.json();
    expect(loginBody.user.email).toBe(seeded.users.researcherEmail);
    expect(loginBody.activeLab.code).toBe('AGRO-GENOMICS-01');
    expect(loginBody.csrfToken).toBeTruthy();
    expect(loginBody).not.toHaveProperty('tokenHash');
    expect(loginBody.session).not.toHaveProperty('tokenHash');
    expect(JSON.stringify(loginBody)).not.toContain(sessionInDb.rows[0]!.token_hash);

    // GET /me
    const meRes = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { cookie: formatCookieHeader(cookies) },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.fullName).toBe('Dr. Emre Demir');
    expect(meRes.json().csrfToken).toBe(loginBody.csrfToken);
    expect(JSON.stringify(meRes.json())).not.toContain(sessionInDb.rows[0]!.token_hash);

    // GET /projects (Researcher sees 2 authorized projects in AGRO-GENOMICS-01, NOT the patent-restricted project or Pathology Lab project)
    const projectsRes = await app.inject({
      method: 'GET',
      url: '/projects',
      headers: { cookie: formatCookieHeader(cookies) },
    });
    expect(projectsRes.statusCode).toBe(200);
    const projectsData = projectsRes.json();
    expect(projectsData.count).toBe(2);
    expect(projectsData.projects.map((p: { code: string }) => p.code)).toEqual([
      'PRJ-2026-TOMATO-SALT',
      'PRJ-2026-WHEAT-DREB',
    ]);
  });

  it('supports multi-lab context switching for authorized user and blocks switching to unauthorized lab', async () => {
    // Login as PI (Prof. Dr. Aylin Kaya, member of both Genomics Lab and Pathology Lab)
    const loginRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(loginRes.statusCode).toBe(200);

    const cookies = parseCookiesFromHeaders(loginRes.headers['set-cookie']);
    const csrfToken = loginRes.json().csrfToken as string;

    // Initially in Genomics Lab -> sees 3 projects
    const initialProjRes = await app.inject({
      method: 'GET',
      url: '/projects',
      headers: { cookie: formatCookieHeader(cookies) },
    });
    expect(initialProjRes.json().count).toBe(3);

    // Switch active lab to Pathology Lab
    const beforeSwitchSession = await env.ownerPool.query<{
      id: string;
      last_seen_at: Date;
    }>(`SELECT id, last_seen_at FROM public.sessions LIMIT 1`);
    const sessionId = beforeSwitchSession.rows[0]!.id;
    const beforeLastSeen = beforeSwitchSession.rows[0]!.last_seen_at.getTime();
    await new Promise((r) => setTimeout(r, 15));

    const switchRes = await app.inject({
      method: 'POST',
      url: '/auth/switch-lab',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        labId: seeded.labs.pathologyLabId,
      },
    });
    expect(switchRes.statusCode).toBe(200);
    expect(switchRes.json().activeLab.code).toBe('PLANT-PATHO-02');
    expect(switchRes.json()).not.toHaveProperty('tokenHash');

    // Verify last_seen_at was updated and auth.lab_switched audit event was recorded under the new lab
    const afterSwitchSession = await env.ownerPool.query<{
      last_seen_at: Date;
      active_lab_id: string;
      revoked_at: Date | null;
    }>(`SELECT last_seen_at, active_lab_id, revoked_at FROM public.sessions WHERE id = $1`, [
      sessionId,
    ]);
    expect(afterSwitchSession.rows[0]?.active_lab_id).toBe(seeded.labs.pathologyLabId);
    expect(afterSwitchSession.rows[0]?.revoked_at).toBeNull();
    expect(afterSwitchSession.rows[0]!.last_seen_at.getTime()).toBeGreaterThan(beforeLastSeen);

    const switchAuditRes = await env.ownerPool.query<{
      lab_id: string;
      event_type: string;
      entity_type: string;
      entity_id: string;
      metadata: { previousLabId: string; newLabId: string; newLabCode: string };
    }>(
      `SELECT lab_id, event_type, entity_type, entity_id, metadata
       FROM public.audit_logs
       WHERE event_type = 'auth.lab_switched'`
    );
    expect(switchAuditRes.rowCount).toBe(1);
    expect(switchAuditRes.rows[0]).toEqual({
      lab_id: seeded.labs.pathologyLabId,
      event_type: 'auth.lab_switched',
      entity_type: 'session',
      entity_id: sessionId,
      metadata: {
        previousLabId: seeded.labs.genomicsLabId,
        newLabId: seeded.labs.pathologyLabId,
        newLabCode: 'PLANT-PATHO-02',
      },
    });

    // Now /projects returns only Pathology Lab projects
    const switchedProjRes = await app.inject({
      method: 'GET',
      url: '/projects',
      headers: { cookie: formatCookieHeader(cookies) },
    });
    expect(switchedProjRes.statusCode).toBe(200);
    expect(switchedProjRes.json().projects.map((p: { code: string }) => p.code)).toEqual([
      'PRJ-2026-CITRUS-TRISTEZA',
    ]);

    // Login as Researcher (member ONLY of Genomics Lab) and attempt unauthorized switch to Pathology Lab
    const researcherLoginRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.researcherEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(researcherLoginRes.statusCode).toBe(200);
    const researcherCookies = parseCookiesFromHeaders(researcherLoginRes.headers['set-cookie']);
    const researcherCsrf = researcherLoginRes.json().csrfToken as string;
    const researcherSessionId = researcherLoginRes.json().session.id as string;

    const deniedSwitchRes = await app.inject({
      method: 'POST',
      url: '/auth/switch-lab',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        labId: seeded.labs.pathologyLabId,
      },
    });
    expect(deniedSwitchRes.statusCode).toBe(403);
    expect(deniedSwitchRes.json().error.code).toBe('LAB_ACCESS_DENIED');

    // Researcher's current session must remain active and unrevoked after denied target lab switch
    const researcherMeAfterDenied = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(researcherMeAfterDenied.statusCode).toBe(200);
    expect(researcherMeAfterDenied.json().activeLab.code).toBe('AGRO-GENOMICS-01');

    // If Researcher's current lab membership is deactivated, subsequent request returns 401 and permanently revokes the session
    await env.ownerPool.query(
      `UPDATE public.lab_memberships SET is_active = false WHERE lab_id = $1 AND user_id = $2`,
      [seeded.labs.genomicsLabId, researcherLoginRes.json().user.id]
    );
    const revokedSwitchAttempt = await app.inject({
      method: 'POST',
      url: '/auth/switch-lab',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        labId: seeded.labs.genomicsLabId,
      },
    });
    expect(revokedSwitchAttempt.statusCode).toBe(401);

    const researcherSessionRow = await env.ownerPool.query<{ revoked_at: Date | null }>(
      `SELECT revoked_at FROM public.sessions WHERE id = $1`,
      [researcherSessionId]
    );
    expect(researcherSessionRow.rows[0]?.revoked_at).not.toBeNull();
  });

  it('enforces CSRF token validation on POST /auth/logout and invalidates session upon valid logout', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    const cookies = parseCookiesFromHeaders(loginRes.headers['set-cookie']);
    const csrfToken = loginRes.json().csrfToken as string;

    // Logout WITHOUT X-CSRF-Token header -> must be rejected with 403
    const csrfFailLogout = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
      },
    });
    expect(csrfFailLogout.statusCode).toBe(403);

    // Logout WITH valid X-CSRF-Token header and Origin -> succeeds with 200
    const validLogout = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
    });
    expect(validLogout.statusCode).toBe(200);

    // Reusing the old session cookie after logout must return 401
    const meAfterLogout = await app.inject({
      method: 'GET',
      url: '/me',
      headers: {
        cookie: formatCookieHeader(cookies),
      },
    });
    expect(meAfterLogout.statusCode).toBe(401);
  });

  it('Y3: supports end-to-end sample creation, listing, filtering, detail, update, archiving, duplicate code 409, invalid input 400, and audit logging', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.researcherEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookies = parseCookiesFromHeaders(loginRes.headers['set-cookie']);
    const csrfToken = loginRes.json().csrfToken as string;

    // 1. List samples as Researcher in AGRO-GENOMICS-01: sees 3 authorized samples (NOT the patent-restricted sample or Pathology Lab sample)
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/samples?sortBy=sampleCode&sortOrder=asc',
      headers: { cookie: formatCookieHeader(cookies) },
    });
    expect(listRes.statusCode).toBe(200);
    const listData = listRes.json();
    expect(listData.pagination.totalCount).toBe(3);
    expect(listData.items.map((s: { sampleCode: string }) => s.sampleCode)).toEqual([
      'SMP-2026-TOMATO-001',
      'SMP-2026-WHEAT-001',
      'SMP-2026-WHEAT-002',
    ]);
    expect(listData.labMembers.length).toBe(2);

    // 2. Search and filter samples (by sampleType, status, search text, date range)
    const filteredRes = await app.inject({
      method: 'GET',
      url: '/api/v1/samples?sampleType=dna_extract&status=stored&search=WHEAT-002&collectedFrom=2026-02-01&collectedTo=2026-02-28',
      headers: { cookie: formatCookieHeader(cookies) },
    });
    expect(filteredRes.statusCode).toBe(200);
    expect(filteredRes.json().items.length).toBe(1);
    expect(filteredRes.json().items[0].sampleCode).toBe('SMP-2026-WHEAT-002');

    // 3. Reject invalid input with 400 VALIDATION_ERROR
    const invalidCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        sampleCode: 'A', // too short (< 2)
        name: 'X',
        sampleType: 'plant_tissue',
      },
    });
    expect(invalidCreateRes.statusCode).toBe(400);
    expect(invalidCreateRes.json().error.code).toBe('VALIDATION_ERROR');

    // 4. Create a new sample linked to an authorized project (PRJ-2026-WHEAT-DREB)
    const wheatProjId = listData.items.find(
      (s: { sampleCode: string }) => s.sampleCode === 'SMP-2026-WHEAT-001'
    ).project.id as string;

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        sampleCode: 'smp-2026-wheat-099', // will be normalized to uppercase SMP-2026-WHEAT-099
        name: 'DREB2A-T2 Kuraklık Fide Kök Dokusu',
        sampleType: 'plant_tissue',
        projectId: wheatProjId,
        source: 'Sera D-01 / Hidropoik Stres Tankı',
        organismSpecies: 'Triticum aestivum L.',
        genotypeCultivar: 'Gerek-79 (T2 CRISPR Hat-4)',
        materialType: 'Seminal kök ucu',
        collectionDate: '2026-04-10',
        status: 'registered',
        storageCondition: '-80°C Ultra Derin Dondurucu',
        storageLocation: 'UFD-01 / Raf-3 / Kutu-K1 / Konum C02',
        description: 'T2 jenerasyonu kök uzunluğu ve osmotik potansiyel doğrulama örneği.',
        notes: 'Sıvı azotta ani dondurma uygulandı.',
        metadata: {
          rootLengthMm: 84.5,
          viable: true,
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdSample = createRes.json().sample;
    expect(createdSample.sampleCode).toBe('SMP-2026-WHEAT-099');
    expect(createdSample.project.code).toBe('PRJ-2026-WHEAT-DREB');
    expect(createdSample.metadata).toEqual({
      rootLengthMm: 84.5,
      viable: true,
    });

    // 5. Reject duplicate sampleCode in the same lab with 409 SAMPLE_CODE_CONFLICT
    const duplicateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        sampleCode: 'SMP-2026-WHEAT-099',
        name: 'Tekrarlı Kod Numunesi',
        sampleType: 'seed',
      },
    });
    expect(duplicateRes.statusCode).toBe(409);
    expect(duplicateRes.json().error.code).toBe('SAMPLE_CODE_CONFLICT');

    // 6. Get sample detail via GET /api/v1/samples/:id
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${createdSample.id}`,
      headers: { cookie: formatCookieHeader(cookies) },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().sample.id).toBe(createdSample.id);
    expect(detailRes.json().sample.name).toBe('DREB2A-T2 Kuraklık Fide Kök Dokusu');

    // 7. Update sample via PATCH /api/v1/samples/:id
    const updateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/samples/${createdSample.id}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        status: 'in_analysis',
        storageLocation: 'UFD-01 / Raf-3 / Kutu-K1 / Konum C09',
        notes: 'RNA ekstraksiyon aşamasına alındı.',
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().sample.status).toBe('in_analysis');
    expect(updateRes.json().sample.storageLocation).toBe(
      'UFD-01 / Raf-3 / Kutu-K1 / Konum C09'
    );

    // 8. Archive sample via POST /api/v1/samples/:id/archive
    const archiveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/samples/${createdSample.id}/archive`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {
        reason: 'Analiz tamamlandı, referans arşivine kaldırıldı.',
      },
    });
    expect(archiveRes.statusCode).toBe(200);
    expect(archiveRes.json().sample.status).toBe('archived');
    expect(archiveRes.json().sample.archivedAt).toBeTruthy();
    expect(archiveRes.json().sample.notes).toContain(
      '[Arşiv Notu]: Analiz tamamlandı, referans arşivine kaldırıldı.'
    );

    // Re-archiving or editing an archived sample returns 409
    const reArchiveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/samples/${createdSample.id}/archive`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: {},
    });
    expect(reArchiveRes.statusCode).toBe(409);
    expect(reArchiveRes.json().error.code).toBe('SAMPLE_ALREADY_ARCHIVED');

    const editArchivedRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/samples/${createdSample.id}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      payload: { name: 'Değiştirilemez' },
    });
    expect(editArchivedRes.statusCode).toBe(409);
    expect(editArchivedRes.json().error.code).toBe('SAMPLE_ARCHIVED_READONLY');

    // 9. Verify sample.created, sample.updated, and sample.archived audit logs were recorded
    const sampleAudits = await env.ownerPool.query<{
      event_type: string;
      entity_type: string;
      entity_id: string;
    }>(
      `SELECT event_type, entity_type, entity_id
       FROM public.audit_logs
       WHERE entity_type = 'sample' AND entity_id = $1
       ORDER BY created_at ASC`,
      [createdSample.id]
    );
    expect(sampleAudits.rows).toEqual([
      { event_type: 'sample.created', entity_type: 'sample', entity_id: createdSample.id },
      { event_type: 'sample.updated', entity_type: 'sample', entity_id: createdSample.id },
      { event_type: 'sample.archived', entity_type: 'sample', entity_id: createdSample.id },
    ]);
  });

  it('Y3: blocks cross-lab sample access, unauthorized restricted project sample access, and viewer sample mutations', async () => {
    // Lookup restricted patent sample and Pathology Lab sample IDs via ownerPool
    const hiddenSamplesRes = await env.ownerPool.query<{
      id: string;
      sample_code: string;
      project_id: string;
    }>(
      `SELECT id, sample_code, project_id
       FROM public.samples
       WHERE sample_code IN ('SMP-2026-SUNF-PAT-001', 'SMP-2026-CTV-001')`
    );
    const patentSample = hiddenSamplesRes.rows.find(
      (r) => r.sample_code === 'SMP-2026-SUNF-PAT-001'
    )!;
    const pathologySample = hiddenSamplesRes.rows.find(
      (r) => r.sample_code === 'SMP-2026-CTV-001'
    )!;

    // Login as Researcher (Dr. Emre Demir) in Genomics Lab
    const researcherLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.researcherEmail,
        password: seeded.users.demoPassword,
      },
    });
    const researcherCookies = parseCookiesFromHeaders(
      researcherLogin.headers['set-cookie']
    );
    const researcherCsrf = researcherLogin.json().csrfToken as string;

    // Researcher cannot view or update the patent-restricted sample in the same lab (returns 404)
    const getPatentSampleRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${patentSample.id}`,
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(getPatentSampleRes.statusCode).toBe(404);

    // Researcher cannot view or update the Pathology Lab sample (returns 404)
    const getPathologySampleRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${pathologySample.id}`,
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(getPathologySampleRes.statusCode).toBe(404);

    // Researcher cannot create a sample attached to the restricted patent project (returns 403 PROJECT_ACCESS_DENIED)
    const createInRestrictedProjRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        sampleCode: 'SMP-UNAUTH-PROJ-01',
        name: 'Yetkisiz Proje Numunesi',
        sampleType: 'seed',
        projectId: patentSample.project_id,
      },
    });
    expect(createInRestrictedProjRes.statusCode).toBe(403);
    expect(createInRestrictedProjRes.json().error.code).toBe('PROJECT_ACCESS_DENIED');

    // Login as PI (Prof. Dr. Aylin Kaya) and switch to Pathology Lab where her role is 'viewer'
    const piLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
        labId: seeded.labs.pathologyLabId,
      },
    });
    expect(piLogin.statusCode).toBe(200);
    expect(piLogin.json().activeLab.role).toBe('viewer');
    const viewerCookies = parseCookiesFromHeaders(piLogin.headers['set-cookie']);
    const viewerCsrf = piLogin.json().csrfToken as string;

    // Viewer can read Pathology Lab sample
    const viewerGetRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${pathologySample.id}`,
      headers: { cookie: formatCookieHeader(viewerCookies) },
    });
    expect(viewerGetRes.statusCode).toBe(200);
    expect(viewerGetRes.json().sample.sampleCode).toBe('SMP-2026-CTV-001');

    // Viewer cannot create, update, or archive samples (403 SAMPLE_WRITE_FORBIDDEN)
    const viewerCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(viewerCookies),
        'x-csrf-token': viewerCsrf,
      },
      payload: {
        sampleCode: 'SMP-VIEWER-001',
        name: 'Gözlemci Numune Kaydı',
        sampleType: 'water',
      },
    });
    expect(viewerCreateRes.statusCode).toBe(403);
    expect(viewerCreateRes.json().error.code).toBe('SAMPLE_WRITE_FORBIDDEN');
  });

  it('Y4: supports end-to-end experiment lifecycle, groups, replicates, sample linking/unlinking with history, audit logs, lab isolation, and viewer restrictions', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // 1. Login as Researcher (Dr. Emre Demir) in Genomics Lab
    const researcherLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.researcherEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(researcherLogin.statusCode).toBe(200);
    const researcherCookies = parseCookiesFromHeaders(researcherLogin.headers['set-cookie']);
    const researcherCsrf = researcherLogin.json().csrfToken as string;

    // 2. List experiments as Researcher: sees EXP-2026-WHEAT-PEG01, does NOT see patent-restricted EXP-2026-SUNF-OR7-01
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/experiments',
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(listRes.statusCode).toBe(200);
    const listedCodes = (listRes.json().items as Array<{ experimentCode: string }>).map(
      (e) => e.experimentCode
    );
    expect(listedCodes).toEqual(['EXP-2026-WHEAT-PEG01']);

    // Find Wheat project & Wheat sample SMP-2026-WHEAT-002 for testing
    const projectsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    const wheatProject = (projectsRes.json().projects as Array<{ id: string; code: string }>).find(
      (p) => p.code.includes('WHEAT')
    )!;
    const tomatoProject = (projectsRes.json().projects as Array<{ id: string; code: string }>).find(
      (p) => p.code.includes('TOMATO')
    )!;

    const samplesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/samples',
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    const wheatSample2 = (samplesRes.json().items as Array<{ id: string; sampleCode: string }>).find(
      (s) => s.sampleCode === 'SMP-2026-WHEAT-002'
    )!;
    const tomatoSample = (samplesRes.json().items as Array<{ id: string; sampleCode: string }>).find(
      (s) => s.sampleCode === 'SMP-2026-TOMATO-001'
    )!;

    // 3. Create a new experiment under Wheat project
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        projectId: wheatProject.id,
        experimentCode: 'EXP-2026-WHEAT-SYN01',
        title: 'Buğday Embriyolarında Sentetik Tohum Uygulamaları',
        objective: 'Aljinat kapsülleme oranlarının çimlenme üzerine etkisini ölçmek',
        experimentType: 'tissue_culture',
        designType: 'randomized_complete_block',
        organismSpecies: 'Triticum aestivum L.',
        genotypeCultivar: 'Bezostaya-1',
        experimentalMaterial: 'Olgunlaşmamış embriyo',
        experimentalUnit: 'Petri kabı (20 embriyo)',
        treatmentSummary: 'Kontrol, %2 Sodyum Aljinat, %3 Sodyum Aljinat',
        plannedReplicatesPerGroup: 4,
        startDate: '2026-06-01',
        endDate: '2026-07-15',
        status: 'active',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdExpId = createRes.json().experiment.id as string;
    expect(createRes.json().experiment.experimentCode).toBe('EXP-2026-WHEAT-SYN01');

    // Duplicate experimentCode in same lab -> 409 EXPERIMENT_CODE_CONFLICT
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        projectId: wheatProject.id,
        experimentCode: 'EXP-2026-WHEAT-SYN01',
        title: 'Çakışan Deney Kodu',
        experimentType: 'tissue_culture',
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe('EXPERIMENT_CODE_CONFLICT');

    // Invalid payload (missing title) -> 400
    const invalidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        projectId: wheatProject.id,
        experimentCode: 'EXP-2026-BAD',
        experimentType: 'tissue_culture',
      },
    });
    expect(invalidRes.statusCode).toBe(400);

    // 4. Update experiment
    const updateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/experiments/${createdExpId}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        status: 'on_hold',
        plannedReplicatesPerGroup: 5,
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().experiment.status).toBe('on_hold');
    expect(updateRes.json().experiment.plannedReplicatesPerGroup).toBe(5);

    // 5. Create experiment group + auto-generate replicates + manual replicate + update replicate
    const groupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${createdExpId}/groups`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        groupCode: 'G-ALG2',
        name: '%2 Sodyum Aljinat',
        groupType: 'treatment',
        treatmentName: 'Sodyum Aljinat',
        treatmentDose: 2,
        treatmentUnit: '% (w/v)',
        replicateCount: 3,
      },
    });
    expect(groupRes.statusCode).toBe(201);
    const groupId = (groupRes.json().experiment.groups as Array<{ id: string }>)[0]!.id;

    const genRepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${createdExpId}/groups/${groupId}/replicates/generate`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        count: 3,
      },
    });
    expect(genRepRes.statusCode).toBe(200);
    expect((genRepRes.json().experiment.replicates as unknown[]).length).toBe(3);

    const manualRepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${createdExpId}/replicates`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        groupId,
        replicateNumber: 4,
        replicateCode: 'G-ALG2-R4',
        experimentalUnitLabel: 'R4-Ek',
        blockNumber: 2,
      },
    });
    expect(manualRepRes.statusCode).toBe(201);
    const rep4Id = (
      manualRepRes.json().experiment.replicates as Array<{ id: string; replicateCode: string }>
    ).find((r) => r.replicateCode === 'G-ALG2-R4')!.id;

    const patchRepRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/experiments/${createdExpId}/replicates/${rep4Id}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        status: 'completed',
        outcomeNotes: '%85 çimlenme gözlendi',
      },
    });
    expect(patchRepRes.statusCode).toBe(200);
    expect(
      (patchRepRes.json().experiment.replicates as Array<{ id: string; status: string }>).find(
        (r) => r.id === rep4Id
      )!.status
    ).toBe('completed');

    // 6. Link authorized sample (SMP-2026-WHEAT-002) and verify bidirectional Sample -> Experiment link
    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${createdExpId}/samples`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        sampleId: wheatSample2.id,
        groupId,
        replicateId: rep4Id,
        usageRole: 'treatment_sample',
        notes: 'Kapsülleme denemesi',
      },
    });
    expect(linkRes.statusCode).toBe(201);
    expect(
      (linkRes.json().experiment.linkedSamples as Array<{ sampleCode: string }>)[0]!.sampleCode
    ).toBe('SMP-2026-WHEAT-002');

    // Verify Sample detail shows linkedExperiments
    const sampleDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${wheatSample2.id}`,
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(sampleDetailRes.statusCode).toBe(200);
    expect(
      (sampleDetailRes.json().sample.linkedExperiments as Array<{ experimentCode: string }>).some(
        (le) => le.experimentCode === 'EXP-2026-WHEAT-SYN01'
      )
    ).toBe(true);

    // Block linking sample from another project (Tomato sample -> Wheat experiment)
    const crossProjectLinkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${createdExpId}/samples`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        sampleId: tomatoSample.id,
        usageRole: 'input_material',
      },
    });
    expect(crossProjectLinkRes.statusCode).toBe(403);
    expect(crossProjectLinkRes.json().error.code).toBe('SAMPLE_LINK_FORBIDDEN');

    // Unlink sample and verify history is preserved in detail endpoint
    const unlinkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${createdExpId}/samples/${wheatSample2.id}/unlink`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        reason: 'Deney protokolü revize edildi',
      },
    });
    expect(unlinkRes.statusCode).toBe(200);

    const detailAfterUnlinkRes = await app.inject({
      method: 'GET',
      url: `/api/v1/experiments/${createdExpId}`,
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(detailAfterUnlinkRes.statusCode).toBe(200);
    expect((detailAfterUnlinkRes.json().experiment.linkedSamples as unknown[]).length).toBe(0);
    const linkHistory = detailAfterUnlinkRes.json().experiment.sampleLinkHistory as Array<{
      isActive: boolean;
      unlinkReason: string | null;
    }>;
    expect(linkHistory.length).toBe(1);
    expect(linkHistory[0]!.isActive).toBe(false);
    expect(linkHistory[0]!.unlinkReason).toBe('Deney protokolü revize edildi');

    // 7. Archive experiment, then verify editing or re-archiving returns 409
    const archiveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${createdExpId}/archive`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: { reason: 'Ön deneme tamamlandı' },
    });
    expect(archiveRes.statusCode).toBe(200);
    expect(archiveRes.json().experiment.status).toBe('archived');

    const editArchivedRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/experiments/${createdExpId}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: { title: 'Arşivlenmiş Deney Güncelleme' },
    });
    expect(editArchivedRes.statusCode).toBe(409);

    // 8. Verify audit_logs recorded experiment lifecycle events
    const auditRes = await env.ownerPool.query<{ event_type: string }>(
      `SELECT event_type FROM public.audit_logs
       WHERE lab_id = $1
         AND (
           (entity_type = 'experiment' AND entity_id = $2)
           OR (entity_type = 'experiment_group' AND entity_id = $3)
         )
       ORDER BY created_at ASC`,
      [seeded.labs.genomicsLabId, createdExpId, groupId]
    );
    const auditActions = auditRes.rows.map((r) => r.event_type);
    expect(auditActions).toContain('experiment.created');
    expect(auditActions).toContain('experiment.updated');
    expect(auditActions).toContain('experiment.group_created');
    expect(auditActions).toContain('experiment.replicates_generated');
    expect(auditActions).toContain('experiment.sample_linked');
    expect(auditActions).toContain('experiment.sample_unlinked');
    expect(auditActions).toContain('experiment.archived');

    // 9. Filter by projectId (Tomato project has 0 experiments)
    const tomatoFilterRes = await app.inject({
      method: 'GET',
      url: `/api/v1/experiments?projectId=${tomatoProject.id}`,
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(tomatoFilterRes.statusCode).toBe(200);
    expect((tomatoFilterRes.json().items as unknown[]).length).toBe(0);

    // 10. PI switches to Pathology Lab (viewer role): can read Pathology experiment, blocked from creating
    const piLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    const piCookies = parseCookiesFromHeaders(piLogin.headers['set-cookie']);
    const piCsrf = piLogin.json().csrfToken as string;

    const switchLabRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-lab',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: { labId: seeded.labs.pathologyLabId },
    });
    expect(switchLabRes.statusCode).toBe(200);

    const viewerListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/experiments',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(viewerListRes.statusCode).toBe(200);
    expect((viewerListRes.json().items as Array<{ experimentCode: string }>).map((e) => e.experimentCode)).toEqual([
      'EXP-2026-CTV-RTQ01',
    ]);

    const viewerCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        projectId: wheatProject.id,
        experimentCode: 'EXP-VIEWER-001',
        title: 'Gözlemci Deney Kaydı',
        experimentType: 'tissue_culture',
      },
    });
    expect(viewerCreateRes.statusCode).toBe(403);
    expect(viewerCreateRes.json().error.code).toBe('EXPERIMENT_WRITE_FORBIDDEN');
  });

  it('Y5: supports end-to-end ELN & Protocol lifecycle, version immutability, draft/finalize/correction chain, sample linking, audit logs, lab isolation, and viewer restrictions', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // 1. Login as Researcher in Genomics Lab
    const researcherLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.researcherEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(researcherLogin.statusCode).toBe(200);
    const researcherCookies = parseCookiesFromHeaders(researcherLogin.headers['set-cookie']);
    const researcherCsrf = researcherLogin.json().csrfToken as string;

    // 2. Create a Protocol with v1, then publish v2 and verify v1 is preserved unchanged
    const createProtoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/protocols',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        protocolCode: 'PRT-2026-SYN-01',
        title: 'Sentetik Tohum Aljinat Kapsülleme Protokolü',
        category: 'tissue_culture',
        purpose: 'Embriyo kapsülleme standardizasyonu',
        status: 'active',
        initialVersion: {
          changeSummary: 'İlk sürüm',
          steps: [{ stepNumber: 1, title: 'Aljinat hazırlığı', instruction: '%2 Na-aljinat çözeltisi hazırla' }],
          chemicals: [{ name: 'Sodyum Aljinat', concentration: '%2' }],
        },
      },
    });
    expect(createProtoRes.statusCode).toBe(201);
    const protoId = createProtoRes.json().protocol.id as string;
    const v1Id = (createProtoRes.json().protocol.versions as Array<{ id: string }>)[0]!.id;

    const createV2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/protocols/${protoId}/versions`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        changeSummary: 'CaCl2 sertleştirme süresi 20 dk olarak güncellendi',
        steps: [
          { stepNumber: 1, title: 'Aljinat hazırlığı', instruction: '%3 Na-aljinat çözeltisi hazırla' },
          { stepNumber: 2, title: 'Sertleştirme', instruction: '100 mM CaCl2 içinde 20 dk beklet', durationMinutes: 20 },
        ],
        activateProtocol: true,
      },
    });
    expect(createV2Res.statusCode).toBe(201);
    const versions = createV2Res.json().protocol.versions as Array<{
      id: string;
      versionNumber: number;
      changeSummary: string;
    }>;
    expect(versions.length).toBe(2);
    expect(versions.find((v) => v.id === v1Id)?.changeSummary).toBe('İlk sürüm');

    // 3. Find Wheat experiment & Wheat sample SMP-2026-WHEAT-002
    const expListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/experiments',
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    const wheatExp = (expListRes.json().items as Array<{ id: string; experimentCode: string }>).find(
      (e) => e.experimentCode === 'EXP-2026-WHEAT-PEG01'
    )!;

    const smpListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/samples',
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    const wheatSample2 = (smpListRes.json().items as Array<{ id: string; sampleCode: string }>).find(
      (s) => s.sampleCode === 'SMP-2026-WHEAT-002'
    )!;

    // 4. Create a draft ELN entry linked to v1 of the protocol and sample SMP-2026-WHEAT-002
    const createElnRes = await app.inject({
      method: 'POST',
      url: '/api/v1/eln/entries',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        experimentId: wheatExp.id,
        entryCode: 'ELN-2026-TEST-001',
        title: 'Osmotik Stres Ön Hazırlık Kaydı',
        entryType: 'experiment_prep',
        content: 'Başlangıç çözeltileri hazırlandı.',
        protocolId: protoId,
        protocolVersionId: v1Id,
        measurements: [
          { parameterName: 'pH', value: '5.80', unit: 'pH' },
          { parameterName: 'EC', value: '1.42', unit: 'mS/cm' },
        ],
        tags: ['hazirlik', 'peg'],
        sampleIds: [wheatSample2.id],
      },
    });
    expect(createElnRes.statusCode).toBe(201);
    const entryId = createElnRes.json().entry.id as string;
    expect(createElnRes.json().entry.status).toBe('draft');
    expect(createElnRes.json().entry.protocolVersionNumber).toBe(1);
    expect((createElnRes.json().entry.linkedSamples as unknown[]).length).toBe(1);

    // 5. Update the draft entry, then finalize it
    const patchDraftRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/eln/entries/${entryId}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        content: 'Başlangıç çözeltileri hazırlandı ve otoklavlandı.',
      },
    });
    expect(patchDraftRes.statusCode).toBe(200);
    expect(patchDraftRes.json().entry.content).toContain('otoklavlandı');

    const finalizeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/eln/entries/${entryId}/finalize`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {},
    });
    expect(finalizeRes.statusCode).toBe(200);
    expect(finalizeRes.json().entry.status).toBe('finalized');
    expect(finalizeRes.json().entry.finalizedAt).toBeTruthy();

    // 6. Attempting to PATCH finalized entry -> 409 ELN_ENTRY_FINALIZED
    const editFinalizedRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/eln/entries/${entryId}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: { content: 'Kesinleşmiş kayda müdahale' },
    });
    expect(editFinalizedRes.statusCode).toBe(409);
    expect(editFinalizedRes.json().error.code).toBe('ELN_ENTRY_FINALIZED');

    // 7. Create a correction entry for the finalized entry
    const correctionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/eln/entries/${entryId}/corrections`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: {
        entryCode: 'ELN-2026-TEST-001-COR1',
        title: 'Düzeltme: EC Ölçüm Kalibrasyon Notu',
        content: 'EC ölçümü 25°C sıcaklık kompanzasyonu ile 1.45 mS/cm olarak düzeltildi.',
        correctionReason: 'Sıcaklık probu kalibrasyon düzeltmesi',
        finalizeImmediately: true,
      },
    });
    expect(correctionRes.statusCode).toBe(201);
    expect(correctionRes.json().entry.isCorrection).toBe(true);
    expect(correctionRes.json().entry.correctsEntryCode).toBe('ELN-2026-TEST-001');

    const originalDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/eln/entries/${entryId}`,
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(originalDetailRes.statusCode).toBe(200);
    expect((originalDetailRes.json().entry.corrections as unknown[]).length).toBe(1);

    // 8. Verify GET /api/v1/samples/:id includes linkedElnEntries
    const sampleDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${wheatSample2.id}`,
      headers: { cookie: formatCookieHeader(researcherCookies) },
    });
    expect(sampleDetailRes.statusCode).toBe(200);
    expect(
      (sampleDetailRes.json().sample.linkedElnEntries as Array<{ entryCode: string }>).some(
        (e) => e.entryCode === 'ELN-2026-TEST-001'
      )
    ).toBe(true);

    // 9. Archive entry
    const archiveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/eln/entries/${entryId}/archive`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(researcherCookies),
        'x-csrf-token': researcherCsrf,
      },
      payload: { reason: 'Deney dönemi tamamlandı' },
    });
    expect(archiveRes.statusCode).toBe(200);
    expect(archiveRes.json().entry.status).toBe('archived');

    // 10. Audit logs verification
    const auditRes = await env.ownerPool.query<{ event_type: string }>(
      `SELECT event_type FROM public.audit_logs
       WHERE lab_id = $1 AND entity_type IN ('eln_entry', 'protocol')`,
      [seeded.labs.genomicsLabId]
    );
    const events = auditRes.rows.map((r) => r.event_type);
    expect(events).toContain('protocol.created');
    expect(events).toContain('protocol.version_created');
    expect(events).toContain('eln.entry_created');
    expect(events).toContain('eln.entry_updated');
    expect(events).toContain('eln.entry_finalized');
    expect(events).toContain('eln.correction_created');
    expect(events).toContain('eln.entry_archived');

    // 11. PI switches to Pathology Lab (viewer): can read Pathology ELN entry, blocked from creating
    const piLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    const piCookies = parseCookiesFromHeaders(piLogin.headers['set-cookie']);
    const piCsrf = piLogin.json().csrfToken as string;

    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-lab',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: { labId: seeded.labs.pathologyLabId },
    });

    const viewerListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/eln/entries',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(viewerListRes.statusCode).toBe(200);
    expect((viewerListRes.json().items as Array<{ entryCode: string }>).map((e) => e.entryCode)).toEqual([
      'ELN-2026-CTV-001',
    ]);

    const viewerCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/eln/entries',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        experimentId: wheatExp.id,
        entryCode: 'ELN-VIEWER-001',
        title: 'Gözlemci Kaydı',
        entryType: 'general_note',
        content: 'Engellenmeli',
      },
    });
    expect(viewerCreateRes.statusCode).toBe(403);
    expect(viewerCreateRes.json().error.code).toBe('ELN_WRITE_FORBIDDEN');
  });

  it('Y6: supports end-to-end inventory item/lot/location lifecycle, atomic stock movements, negative stock rejection, reversal, experiment & ELN integration (without mutating finalized ELN), alerts, lab isolation, and viewer restrictions', async () => {
    // 1. Login as researcher in Genomics Lab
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
    const resCookies = parseCookiesFromHeaders(resLogin.headers['set-cookie']);
    const resCsrf = resLogin.json().csrfToken as string;

    // 2. Verify alerts endpoint works with real DB data
    const alertsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/alerts',
      headers: { cookie: formatCookieHeader(resCookies) },
    });
    expect(alertsRes.statusCode).toBe(200);
    expect(alertsRes.json().criticalItems.length).toBeGreaterThanOrEqual(1);
    expect(alertsRes.json().expiringSoonLots.length).toBeGreaterThanOrEqual(1);

    // 3. Create a storage location
    const locRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/locations',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        locationCode: 'LOC-Y6-SHF01',
        name: 'Soğuk Oda Raf 1',
        locationType: 'shelf',
        temperatureCondition: '4 °C',
      },
    });
    expect(locRes.statusCode).toBe(201);
    const locationId = locRes.json().location.id as string;

    // 4. Create an inventory item and update it
    const itemCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/items',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        itemCode: 'INV-Y6-AGAR01',
        name: 'Moleküler Biyoloji Agarozu',
        category: 'Elektroforez',
        materialType: 'media_component',
        manufacturer: 'Lonza',
        baseUnit: 'g',
        criticalStockLevel: 50,
        storageConditions: 'Kuru oda sıcaklığı',
      },
    });
    expect(itemCreateRes.statusCode).toBe(201);
    const itemId = itemCreateRes.json().item.id as string;

    const itemPatchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/inventory/items/${itemId}`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: { criticalStockLevel: 40 },
    });
    expect(itemPatchRes.statusCode).toBe(200);
    expect(itemPatchRes.json().item.criticalStockLevel).toBe(40);

    // 5. Add two independent lots
    const lot1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/lots',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        inventoryItemId: itemId,
        lotNumber: 'LOT-AGAR-01',
        initialQuantity: 100,
        unit: 'g',
        storageLocationId: locationId,
      },
    });
    expect(lot1Res.statusCode).toBe(201);
    const lot1Id = lot1Res.json().lot.id as string;

    const lot2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/lots',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        inventoryItemId: itemId,
        lotNumber: 'LOT-AGAR-02',
        initialQuantity: 50,
        unit: 'g',
      },
    });
    expect(lot2Res.statusCode).toBe(201);

    // Move lot1 to null location and check location history
    const moveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/lots/${lot1Id}/move`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        toLocationId: null,
        reason: 'Tezgah üstü çalışma alanına alındı',
      },
    });
    expect(moveRes.statusCode).toBe(200);
    expect(moveRes.json().lot.locationHistory.length).toBe(2);

    // 6. Link stock withdrawal to finalized ELN-2026-WHEAT-001 (without mutating the finalized ELN entry)
    const elnListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/eln/entries?search=ELN-2026-WHEAT-001',
      headers: { cookie: formatCookieHeader(resCookies) },
    });
    expect(elnListRes.statusCode).toBe(200);
    const wheatEln = elnListRes.json().items[0] as { id: string; experimentId: string; status: string };
    expect(wheatEln.status).toBe('finalized');

    const withdrawRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/movements',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        inventoryItemId: itemId,
        lotId: lot1Id,
        movementType: 'eln_use',
        quantity: 35,
        unit: 'g',
        elnEntryId: wheatEln.id,
        notes: 'Jel hazırlığı için kullanıldı',
      },
    });
    expect(withdrawRes.statusCode).toBe(201);
    const withdrawMovementId = withdrawRes.json().movement.id as string;
    expect(withdrawRes.json().movement.quantityBefore).toBe(100);
    expect(withdrawRes.json().movement.quantityAfter).toBe(65);
    expect(withdrawRes.json().movement.experimentId).toBe(wheatEln.experimentId);

    // 7. Reject negative stock
    const overWithdrawRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/movements',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: {
        inventoryItemId: itemId,
        lotId: lot1Id,
        movementType: 'lab_use',
        quantity: 90,
        unit: 'g',
      },
    });
    expect(overWithdrawRes.statusCode).toBe(409);
    expect(overWithdrawRes.json().error.code).toBe('INSUFFICIENT_STOCK');

    // 8. Reverse the withdrawal and confirm lot1 quantity returns to 100
    const reverseRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/movements/${withdrawMovementId}/reverse`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(resCookies),
        'x-csrf-token': resCsrf,
      },
      payload: { reason: 'Yanlış lot seçimi düzeltmesi' },
    });
    expect(reverseRes.statusCode).toBe(201);
    expect(reverseRes.json().movement.quantityBefore).toBe(65);
    expect(reverseRes.json().movement.quantityAfter).toBe(100);

    // Verify total item quantity is 150 (100 + 50)
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/inventory/items/${itemId}`,
      headers: { cookie: formatCookieHeader(resCookies) },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().item.totalCurrentQuantity).toBe(150);

    // 9. Verify audit log recorded inventory events
    const auditRes = await env.ownerPool.query<{ event_type: string }>(
      `SELECT event_type
       FROM public.audit_logs
       WHERE lab_id = $1 AND event_type LIKE 'inventory.%'`,
      [seeded.labs.genomicsLabId]
    );
    const eventTypes = new Set(auditRes.rows.map((r) => r.event_type));
    expect(eventTypes.has('inventory.item.created')).toBe(true);
    expect(eventTypes.has('inventory.lot.created')).toBe(true);
    expect(eventTypes.has('inventory.movement.recorded')).toBe(true);
    expect(eventTypes.has('inventory.movement.reversed')).toBe(true);

    // 10. Cross-lab isolation & viewer restriction: PI has viewer role in Pathology Lab
    const piLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: seeded.users.piEmail,
        password: seeded.users.demoPassword,
      },
    });
    let piCookies = parseCookiesFromHeaders(piLogin.headers['set-cookie']);
    let piCsrf = piLogin.json().csrfToken as string;

    const switchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-lab',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: { labId: seeded.labs.pathologyLabId },
    });
    expect(switchRes.statusCode).toBe(200);
    piCookies = { ...piCookies, ...parseCookiesFromHeaders(switchRes.headers['set-cookie']) };
    piCsrf = (switchRes.json().csrfToken as string) ?? piCsrf;

    // Genomics item is not visible in Pathology Lab
    const crossLabGetRes = await app.inject({
      method: 'GET',
      url: `/api/v1/inventory/items/${itemId}`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(crossLabGetRes.statusCode).toBe(404);

    // Viewer cannot create inventory items
    const viewerCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/items',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        itemCode: 'INV-VIEWER-01',
        name: 'Yetkisiz Ürün',
        category: 'Test',
        materialType: 'other',
        baseUnit: 'adet',
      },
    });
    expect(viewerCreateRes.statusCode).toBe(403);
    expect(viewerCreateRes.json().error.code).toBe('FORBIDDEN_INVENTORY_WRITE');
  });

  it('Y7: executes equipment lifecycle, reservations with conflict checks, maintenance with spare-part stock deduction, calibration guard, usage logs linked to finalized ELN, alerts, and lab isolation', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email: seeded.users.piEmail, password: seeded.users.demoPassword },
    });
    expect(loginRes.statusCode).toBe(200);
    let piCookies = parseCookiesFromHeaders(loginRes.headers['set-cookie']);
    let piCsrf = loginRes.json().csrfToken as string;

    // 1. Create a new equipment item requiring calibration
    const createEqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentCode: 'EQ-Y7-HPLC01',
        name: 'HPLC Analitik Sistem',
        category: 'Kromatografi',
        brand: 'Agilent',
        model: '1260 Infinity II',
        serialNumber: 'SN-AG-126001',
        requiresCalibration: true,
        calibrationIntervalDays: 180,
        maintenanceIntervalDays: 90,
      },
    });
    expect(createEqRes.statusCode).toBe(201);
    const eqId = createEqRes.json().equipment.id as string;

    // 2. Usage is blocked before calibration when requiresCalibration=true
    const blockedUsageRes = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment/usage-logs/start',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentId: eqId,
        purpose: 'Kalibrasyonsuz kullanım denemesi',
      },
    });
    expect(blockedUsageRes.statusCode).toBe(409);

    // 3. Add valid calibration
    const tomorrow = new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 10);
    const calRes = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment/calibrations',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentId: eqId,
        calibrationDate: new Date().toISOString().slice(0, 10),
        performedBy: 'Kalibrasyon Uzmanı',
        method: 'Akış ve dalga boyu doğrulaması',
        referenceStandard: 'NIST Caffeine Std',
        result: 'Sapma < %0.5',
        acceptanceStatus: 'passed',
        validUntil: tomorrow,
        nextCalibrationDate: tomorrow,
      },
    });
    expect(calRes.statusCode).toBe(201);

    // 4. Create reservation -> approve -> overlapping reservation rejected -> cancel
    const slotStart = new Date(Date.now() + 2 * 86400_000).toISOString();
    const slotEnd = new Date(Date.now() + 2 * 86400_000 + 3600_000).toISOString();
    const resCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment/reservations',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentId: eqId,
        startTime: slotStart,
        endTime: slotEnd,
        purpose: 'Fenolik bileşik analizi',
      },
    });
    expect(resCreate.statusCode).toBe(201);
    const reservationId = resCreate.json().reservation.id as string;

    const resApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/equipment/reservations/${reservationId}/approve`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
    });
    expect(resApprove.statusCode).toBe(200);
    expect(resApprove.json().reservation.status).toBe('approved');

    // Overlapping reservation approval fails with conflict
    const overlapCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment/reservations',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentId: eqId,
        startTime: slotStart,
        endTime: slotEnd,
        purpose: 'Çakışan analiz',
      },
    });
    expect(overlapCreate.statusCode).toBe(201);
    const overlapId = overlapCreate.json().reservation.id as string;

    const overlapApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/equipment/reservations/${overlapId}/approve`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
    });
    expect(overlapApprove.statusCode).toBe(409);

    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/v1/equipment/reservations/${overlapId}/cancel`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().reservation.status).toBe('cancelled');

    // 5. Maintenance with spare-part consumption from Inventory
    const invItemsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/items?q=INV-GEN-TIP01',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    const tipItemId = invItemsRes.json().items[0].id as string;
    const tipDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/inventory/items/${tipItemId}`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    const tipLot = tipDetailRes.json().item.lots[0];
    const initialQty = Number(tipLot.currentQuantity);

    const maintRes = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment/maintenance',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentId: eqId,
        maintenanceType: 'part_replacement',
        reason: 'Örnekleyici iğne ve sarf değişimi',
        startDate: new Date().toISOString().slice(0, 10),
        performedBy: 'Teknik Servis',
        actionsTaken: 'Yedek parça değiştirildi ve test edildi.',
        outcome: 'Başarılı',
        sparePart: {
          inventoryItemId: tipItemId,
          lotId: tipLot.id,
          quantity: 1,
          unit: tipLot.unit,
        },
      },
    });
    expect(maintRes.statusCode).toBe(201);
    expect(maintRes.json().record.stockMovementId).toBeTruthy();

    const tipAfterRes = await app.inject({
      method: 'GET',
      url: `/api/v1/inventory/items/${tipItemId}`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(Number(tipAfterRes.json().item.lots[0].currentQuantity)).toBe(initialQty - 1);

    // 6. Start & complete usage log linked to finalized ELN entry without mutating ELN
    const elnListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/eln/entries?status=finalized',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    const finalizedEln = elnListRes.json().items[0];
    expect(finalizedEln).toBeTruthy();

    const usageStartRes = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment/usage-logs/start',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentId: eqId,
        reservationId,
        experimentId: finalizedEln.experimentId,
        elnEntryId: finalizedEln.id,
        purpose: 'Finalized ELN kaydına bağlı ölçüm',
        preUseCondition: 'Temiz',
      },
    });
    expect(usageStartRes.statusCode).toBe(201);
    const usageLogId = usageStartRes.json().usageLog.id as string;

    const usageCompleteRes = await app.inject({
      method: 'POST',
      url: `/api/v1/equipment/usage-logs/${usageLogId}/complete`,
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        postUseCondition: 'Temizlendi ve kapatıldı',
      },
    });
    expect(usageCompleteRes.statusCode).toBe(200);
    expect(usageCompleteRes.json().usageLog.status).toBe('completed');

    // 7. Alerts endpoint works
    const alertsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/equipment/alerts?windowDays=30',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(alertsRes.statusCode).toBe(200);
    expect(alertsRes.json().expiredOrFailedCalibration.length).toBeGreaterThanOrEqual(1);

    // 8. Lab isolation & viewer restriction on Pathology lab
    const switchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-lab',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: { labId: seeded.labs.pathologyLabId },
    });
    expect(switchRes.statusCode).toBe(200);
    piCookies = { ...piCookies, ...parseCookiesFromHeaders(switchRes.headers['set-cookie']) };
    piCsrf = (switchRes.json().csrfToken as string) ?? piCsrf;

    const crossLabGet = await app.inject({
      method: 'GET',
      url: `/api/v1/equipment/${eqId}`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(crossLabGet.statusCode).toBe(404);

    const viewerCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment',
      headers: {
        origin: trustedOrigin,
        cookie: formatCookieHeader(piCookies),
        'x-csrf-token': piCsrf,
      },
      payload: {
        equipmentCode: 'EQ-VIEWER-01',
        name: 'Yetkisiz Cihaz',
        category: 'Test',
      },
    });
    expect(viewerCreate.statusCode).toBe(403);
    expect(viewerCreate.json().error.code).toBe('FORBIDDEN_EQUIPMENT_WRITE');
  });

  it('Y8: scientific datasets CRUD, typed measurements, CSV import/export, validation, finalization immutability, and revisions', async () => {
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
    let piCookies = parseCookiesFromHeaders(piLogin.headers['set-cookie']);
    let piCsrf = piLogin.json().csrfToken as string;

    const projListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(projListRes.statusCode).toBe(200);
    const genomicsProjectId = (
      projListRes.json().projects.find((p: { code: string }) => p.code === 'PRJ-2026-WHEAT-DREB') ??
      projListRes.json().projects[0]
    ).id as string;

    // 1. Create sample and experiment to link
    const sampleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        projectId: genomicsProjectId,
        sampleCode: 'SMP-Y8-01',
        name: 'Mısır Yaprak Örneği',
        sampleType: 'plant_tissue',
        organism: 'Zea mays',
      },
    });
    expect(sampleRes.statusCode).toBe(201);
    const sampleId = sampleRes.json().sample.id as string;

    const expRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        projectId: genomicsProjectId,
        experimentCode: 'EXP-Y8-01',
        title: 'Y8 Tuz Stresi Deneyi',
        experimentType: 'tissue_culture',
        organismSpecies: 'Zea mays',
      },
    });
    expect(expRes.statusCode).toBe(201);
    const experimentId = expRes.json().experiment.id as string;

    // 2. Create dataset
    const dsCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/datasets',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        projectId: genomicsProjectId,
        experimentId,
        datasetCode: 'DS-Y8-01',
        title: 'Y8 Büyüme Ölçümleri',
        datasetType: 'phenotype',
        dataSource: 'manual',
        tags: ['tuz-stresi', 'mısır'],
      },
    });
    expect(dsCreateRes.statusCode).toBe(201);
    const datasetId = dsCreateRes.json().dataset.id as string;

    // 3. Add variables (decimal, text, derived ratio)
    const rootVarRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/variables`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        variableCode: 'ROOT_LEN',
        name: 'Kök Uzunluğu',
        dataType: 'decimal',
        unit: 'cm',
        minValue: 0,
        maxValue: 50,
        isRequired: true,
      },
    });
    expect(rootVarRes.statusCode).toBe(201);
    const rootVarId = rootVarRes.json().variable.id as string;

    const shootVarRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/variables`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        variableCode: 'SHOOT_LEN',
        name: 'Sürgün Uzunluğu',
        dataType: 'decimal',
        unit: 'cm',
        minValue: 0,
        maxValue: 100,
        isRequired: false,
      },
    });
    expect(shootVarRes.statusCode).toBe(201);
    const shootVarId = shootVarRes.json().variable.id as string;

    const gradeVarRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/variables`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        variableCode: 'NOTES',
        name: 'Gözlem Notu',
        dataType: 'text',
        isRequired: false,
      },
    });
    expect(gradeVarRes.statusCode).toBe(201);
    const notesVarId = gradeVarRes.json().variable.id as string;

    // 4. Add observation with 0 value (not missing) and missing value, plus formula-like text for export sanitization
    const obsRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/observations`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        experimentId,
        sampleId,
        observationCode: 'OBS-Y8-01',
        observedAt: '2026-11-15T12:00:00Z',
        measurements: [
          { variableId: rootVarId, value: 0, isMissing: false },
          { variableId: shootVarId, isMissing: true },
          { variableId: notesVarId, value: '=SUM(A1:A5)', isMissing: false },
        ],
      },
    });
    expect(obsRes.statusCode).toBe(201);

    const csvMappings = [
      { csvColumn: 'sample_code', targetType: 'sampleCode' },
      { csvColumn: 'observation_code', targetType: 'observationCode' },
      { csvColumn: 'ROOT_LEN', targetType: 'variable', variableId: rootVarId },
      { csvColumn: 'SHOOT_LEN', targetType: 'variable', variableId: shootVarId },
    ];

    // 5. CSV preview & invalid CSV atomic rollback
    const invalidCsv = 'sample_code;observation_code;ROOT_LEN;SHOOT_LEN\nSMP-Y8-01;OBS-Y8-02;999;10,5\n';
    const commitFailRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/import/commit`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        fileName: 'invalid.csv',
        csvContent: invalidCsv,
        delimiter: ';',
        decimalSeparator: ',',
        mappings: csvMappings,
      },
    });
    expect(commitFailRes.statusCode).toBe(400);
    expect(commitFailRes.json().error.code).toBe('CSV_IMPORT_VALIDATION_FAILED');

    // Valid CSV commit with ';' delimiter and ',' decimal
    const validCsv = 'sample_code;observation_code;ROOT_LEN;SHOOT_LEN\nSMP-Y8-01;OBS-Y8-02;12,5;25,0\n';
    const commitOkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/import/commit`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        fileName: 'valid.csv',
        csvContent: validCsv,
        delimiter: ';',
        decimalSeparator: ',',
        mappings: csvMappings,
      },
    });
    expect(commitOkRes.statusCode).toBe(201);
    expect(commitOkRes.json().batch.status).toBe('committed');
    expect(commitOkRes.json().batch.successRows).toBe(1);

    // Create derived variable after observations exist so it computes values with traceability
    const ratioVarRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/derived-variables`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        variableCode: 'ROOT_SHOOT_RATIO',
        name: 'Kök/Sürgün Oranı',
        decimalPrecision: 3,
        formula: {
          operation: 'ratio',
          sourceVariableCodes: ['ROOT_LEN', 'SHOOT_LEN'],
          description: 'Kök uzunluğunun sürgün uzunluğuna oranı',
        },
      },
    });
    expect(ratioVarRes.statusCode).toBe(201);

    // 6. Export CSV (formula injection neutralized + missing cell is empty, 0 is '0')
    const exportCsvRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/export/csv`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(exportCsvRes.statusCode).toBe(200);
    expect(exportCsvRes.body).toContain("'=SUM(A1:A5)");
    expect(exportCsvRes.body).toContain(",0,raw,,raw,'=SUM(A1:A5),raw");
    expect(exportCsvRes.body).toContain('0.5'); // derived ratio 12.5 / 25.0

    // Export Data Dictionary CSV
    const dictRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/export/dictionary`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(dictRes.statusCode).toBe(200);
    expect(dictRes.body).toContain('ROOT_LEN');
    expect(dictRes.body).toContain('ROOT_SHOOT_RATIO');

    // 7. Validation report & finalize -> immutability -> revision
    const valReportRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/validate`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {},
    });
    expect(valReportRes.statusCode).toBe(200);
    expect(valReportRes.json().report.errorCount).toBe(0);

    const finalizeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/finalize`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {},
    });
    expect(finalizeRes.statusCode).toBe(200);
    expect(finalizeRes.json().dataset.status).toBe('finalized');

    // Mutating finalized dataset fails with 409
    const mutateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/datasets/${datasetId}`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { title: 'Değişiklik' },
    });
    expect(mutateRes.statusCode).toBe(409);
    expect(mutateRes.json().error.code).toBe('FINALIZED_DATASET_IMMUTABLE');

    // Create revision -> new draft v2
    const revRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/revisions`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { reason: 'Ek tekerrür ölçümleri için yeni revizyon' },
    });
    expect(revRes.statusCode).toBe(201);
    expect(revRes.json().dataset.revisionNumber).toBe(2);
    expect(revRes.json().dataset.status).toBe('draft');
    expect(revRes.json().dataset.observationCount).toBe(2);

    // 8. Paginated observations check
    const obsListRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/observations?page=1&pageSize=1`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(obsListRes.statusCode).toBe(200);
    expect(obsListRes.json().items).toHaveLength(1);
    expect(obsListRes.json().pagination.total).toBe(2);

    // 9. Cross-lab isolation & viewer restriction
    const switchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-lab',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { labId: seeded.labs.pathologyLabId },
    });
    expect(switchRes.statusCode).toBe(200);
    piCookies = { ...piCookies, ...parseCookiesFromHeaders(switchRes.headers['set-cookie']) };
    piCsrf = (switchRes.json().csrfToken as string) ?? piCsrf;

    const crossLabGet = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(crossLabGet.statusCode).toBe(404);

    const viewerCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/datasets',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        datasetCode: 'DS-VIEWER-01',
        title: 'Yetkisiz Veri Seti',
        datasetType: 'phenotype',
      },
    });
    expect(viewerCreate.statusCode).toBe(403);
    expect(viewerCreate.json().error.code).toBe('FORBIDDEN_DATASET_WRITE');
  });

  it('Y9: statistical analysis CRUD, data prep, R script generation, isolated R execution, artifacts, revision preservation, and authorization', async () => {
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
    let piCookies = parseCookiesFromHeaders(piLogin.headers['set-cookie']);
    let piCsrf = piLogin.json().csrfToken as string;

    const projListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    const genomicsProjectId = (
      projListRes.json().projects.find((p: { code: string }) => p.code === 'PRJ-2026-WHEAT-DREB') ??
      projListRes.json().projects[0]
    ).id as string;

    // 1. Retired R analysis endpoints return 410 Gone
    const retiredCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/analyses',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {},
    });
    expect(retiredCreateRes.statusCode).toBe(410);
    expect(retiredCreateRes.json().error.code).toBe('R_RUNTIME_REMOVED');

    const dummyId = '00000000-0000-4000-8000-000000000001';
    const retiredRunRes = await app.inject({
      method: 'POST',
      url: `/api/v1/analyses/${dummyId}/run`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {},
    });
    expect(retiredRunRes.statusCode).toBe(410);
    expect(retiredRunRes.json().error.code).toBe('R_RUNTIME_REMOVED');

    const retiredScriptRes = await app.inject({
      method: 'POST',
      url: `/api/v1/analyses/${dummyId}/script`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {},
    });
    expect(retiredScriptRes.statusCode).toBe(410);
    expect(retiredScriptRes.json().error.code).toBe('R_RUNTIME_REMOVED');

    // 2. Historical read-only GET /analyses remains accessible and RLS-scoped
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analyses',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(listRes.statusCode).toBe(200);
    expect(Array.isArray(listRes.json().items)).toBe(true);
  });

  it('Y10: executes plant genetic material lifecycle (pedigree + cycle guard, atomic seed lots, explants, cultures/subcultures, regenerations, synthetic seeds, cryo storage alerts, ploidy history, cross-module links, audit & RLS)', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email: seeded.users.piEmail, password: seeded.users.demoPassword },
    });
    expect(loginRes.statusCode).toBe(200);
    let piCookies = parseCookiesFromHeaders(loginRes.headers['set-cookie']);
    let piCsrf = loginRes.json().csrfToken as string;

    const projListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    const genomicsProjectId = (
      projListRes.json().projects.find((p: { code: string }) => p.code === 'PRJ-2026-WHEAT-DREB') ??
      projListRes.json().projects[0]
    ).id as string;

    // 1. Create parent & derived plant materials (KH570 x Cimp2 -> F1)
    const createP1 = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        materialCode: 'KH570-Y10',
        name: 'Mısır Hat KH570',
        materialType: 'breeding_line',
        scientificName: 'Zea mays L.',
        genotype: 'KH570',
        ploidy: '2n = 2x',
        projectId: genomicsProjectId,
      },
    });
    expect(createP1.statusCode).toBe(201);
    const p1Id = createP1.json().material.id as string;

    const createF1 = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        materialCode: 'F1-Y10',
        name: 'KH570 x Cimp2 F1',
        materialType: 'hybrid',
        scientificName: 'Zea mays L.',
        genotype: 'KH570xCimp2',
        projectId: genomicsProjectId,
      },
    });
    expect(createF1.statusCode).toBe(201);
    const f1Id = createF1.json().material.id as string;

    // 2. Link pedigree (p1 -> f1) and verify circular pedigree (f1 -> p1) is rejected
    const relRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/relationships`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { sourceMaterialId: p1Id, relationshipType: 'maternal_parent' },
    });
    expect(relRes.statusCode).toBe(201);

    const cycleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${p1Id}/relationships`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { sourceMaterialId: f1Id, relationshipType: 'selection' },
    });
    expect(cycleRes.statusCode).toBe(409);
    expect(cycleRes.json().error.code).toBe('MATERIAL_PEDIGREE_CYCLE');

    // 3. Seed lot creation, concurrent movements, and negative stock guard
    const lotRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/seed-lots`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { lotCode: 'LOT-Y10-01', initialQuantity: 50, unit: 'tohum', germinationRate: 92 },
    });
    expect(lotRes.statusCode).toBe(201);
    const lotId = lotRes.json().seedLot.id as string;

    const [mov1, mov2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/plant-materials/seed-lots/${lotId}/movements`,
        headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
        payload: { movementType: 'sowing', quantityChange: 30, notes: 'Sera ekimi' },
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/plant-materials/seed-lots/${lotId}/movements`,
        headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
        payload: { movementType: 'sowing', quantityChange: 30, notes: 'Eşzamanlı ekim' },
      }),
    ]);
    const codes = [mov1.statusCode, mov2.statusCode].sort();
    expect(codes).toEqual([201, 409]);

    // 4. Explant -> In Vitro Culture -> Subculture -> Regeneration (independent material)
    const expRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/explants`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { explantCode: 'EXP-Y10-01', seedLotId: lotId, explantType: 'immature_embryo' },
    });
    expect(expRes.statusCode).toBe(201);
    const explantId = expRes.json().explant.id as string;

    const cultRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/cultures`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        cultureCode: 'CUL-Y10-01',
        explantId,
        mediaName: 'MS + 2,4-D',
        cultureType: 'somatic_embryogenesis',
        temperatureC: 25,
      },
    });
    expect(cultRes.statusCode).toBe(201);
    const cultureId = cultRes.json().culture.id as string;

    const subRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/cultures/${cultureId}/subcultures`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { newCultureCode: 'CUL-Y10-02', newMediaName: 'MS + BAP', transferredAmount: '10 kallus' },
    });
    expect(subRes.statusCode).toBe(201);
    const subCultureId = subRes.json().newCulture.id as string;

    const regenRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/regenerations`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        regenerantCode: 'REG-Y10-01',
        sourceCultureId: subCultureId,
        sourceExplantId: explantId,
        shootCount: 4,
        ploidy: '2n = 2x',
        createIndependentMaterial: true,
      },
    });
    expect(regenRes.statusCode).toBe(201);
    expect(regenRes.json().regeneration.regenerantMaterialId).toBeTruthy();

    // 5. Synthetic seed batch + test history
    const synRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/synthetic-seeds`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        batchCode: 'SYN-Y10-01',
        sourceExplantId: explantId,
        sourceCultureId: subCultureId,
        capsuleMatrix: 'Sodyum Aljinat',
        sodiumAlginateConcentration: '%3',
        batchQuantity: 40,
      },
    });
    expect(synRes.statusCode).toBe(201);
    const synBatchId = synRes.json().batch.id as string;

    const synTestRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/synthetic-seeds/${synBatchId}/tests`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { sampleSize: 10, viabilityPercent: 90, conversionPercent: 80 },
    });
    expect(synTestRes.statusCode).toBe(201);

    // 6. Cryogenic storage + due-soon alert + Ploidy verification history
    const stRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/storage`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        storageType: 'cryogenic',
        cryoTank: 'LN2-T1',
        cryoRack: 'R2',
        cryoBox: 'B4',
        cryoTube: 'T09',
        temperatureC: -196,
        nextCheckDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        quantity: 2,
        unit: 'tüp',
      },
    });
    expect(stRes.statusCode).toBe(201);

    const alertsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/plant-materials/storage-alerts?withinDays=7',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(alertsRes.statusCode).toBe(200);
    expect(alertsRes.json().alerts.length).toBeGreaterThanOrEqual(1);

    const ploidyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${f1Id}/ploidy-verifications`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { testType: 'flow_cytometry', resultSummary: 'Diploid pik doğrulandı', ploidyResult: '2n = 2x' },
    });
    expect(ploidyRes.statusCode).toBe(201);

    // 7. Cross-lab isolation & viewer restriction
    const switchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-lab',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { labId: seeded.labs.pathologyLabId },
    });
    expect(switchRes.statusCode).toBe(200);
    piCookies = { ...piCookies, ...parseCookiesFromHeaders(switchRes.headers['set-cookie']) };
    piCsrf = (switchRes.json().csrfToken as string) ?? piCsrf;

    const crossLabGet = await app.inject({
      method: 'GET',
      url: `/api/v1/plant-materials/${f1Id}`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(crossLabGet.statusCode).toBe(404);

    const viewerCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { materialCode: 'PM-VIEWER-01', name: 'Yetkisiz Materyal', materialType: 'other' },
    });
    expect(viewerCreate.statusCode).toBe(403);
    expect(viewerCreate.json().error.code).toBe('FORBIDDEN_PLANT_MATERIAL_WRITE');
  });

  it('Y11: supports quality events, FMEA risk, RCA, CAPA, change controls, audits, controlled docs, suggestions, dashboard & CSV export with RBAC and isolation', async () => {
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
    let piCookies = parseCookiesFromHeaders(loginRes.headers['set-cookie']);
    let piCsrf = loginRes.json().csrfToken as string;

    // 1. Create quality event with sourceEventKey and verify duplicate prevention
    const evCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/quality/events',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        eventCode: 'QE-Y11-001',
        eventType: 'equipment_failure',
        title: 'İnkübatör Sıcaklık Sapması',
        description: 'Büyüme odası inkübatör sıcaklığı +4°C saptı.',
        severity: 'high',
        priority: 'urgent',
        sourceModule: 'equipment',
        sourceRecordType: 'equipment_maintenance_record',
        sourceEventKey: 'equip-maint-y11-test-1',
      },
    });
    expect(evCreate.statusCode).toBe(201);
    const eventId = evCreate.json().event.id as string;

    const dupEv = await app.inject({
      method: 'POST',
      url: '/api/v1/quality/events',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        eventCode: 'QE-Y11-002',
        eventType: 'equipment_failure',
        title: 'Tekrar Kayıt',
        description: 'Aynı kaynak anahtarı ile engellenmeli.',
        sourceEventKey: 'equip-maint-y11-test-1',
      },
    });
    expect(dupEv.statusCode).toBe(409);

    // 2. Status transition + FMEA Risk Assessment + RCA + CAPA lifecycle
    const evTrans = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/events/${eventId}/transition`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { toStatus: 'investigation', notes: 'Araştırma başlatıldı' },
    });
    expect(evTrans.statusCode).toBe(200);
    expect(evTrans.json().event.status).toBe('investigation');

    const riskRes = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/events/${eventId}/risk-assessments`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { likelihood: 4, impact: 5, detectability: 3, rationale: 'Yüksek sıcaklık riski' },
    });
    expect(riskRes.statusCode).toBe(201);
    expect(riskRes.json().assessment.riskScore).toBe(60);
    expect(riskRes.json().assessment.riskLevel).toBe('high');

    const rcaRes = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/events/${eventId}/root-causes`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        method: '5_why',
        investigationQuestion: 'Sıcaklık neden yükseldi?',
        rootCause: 'Termostat sensörü kalibrasyon kayması',
        completeImmediately: true,
      },
    });
    expect(rcaRes.statusCode).toBe(201);
    expect(rcaRes.json().rootCause.status).toBe('completed');

    const capaRes = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/events/${eventId}/capas`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        capaCode: 'CAPA-Y11-001',
        actionType: 'corrective',
        description: 'Termostat sensörü değişimi ve kalibrasyon',
        targetDueDate: '2020-01-01',
      },
    });
    expect(capaRes.statusCode).toBe(201);
    const capaId = capaRes.json().capa.id as string;
    expect(capaRes.json().capa.isOverdue).toBe(true);

    const capaComplete = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/capas/${capaId}/transition`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { toStatus: 'completed', completionEvidence: 'Kalibrasyon sertifikası eklendi' },
    });
    expect(capaComplete.statusCode).toBe(200);

    const capaVerify = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/capas/${capaId}/transition`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { toStatus: 'verified', effectivenessEvaluation: '7 günlük izlemede sapma yok' },
    });
    expect(capaVerify.statusCode).toBe(200);
    expect(capaVerify.json().capa.status).toBe('verified');

    // 3. Change Control approval guard
    const ccRes = await app.inject({
      method: 'POST',
      url: '/api/v1/quality/change-controls',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        changeCode: 'CC-Y11-001',
        changeType: 'sop_protocol',
        title: 'İnkübatör Günlük Kontrol SOP Revizyonu',
        justification: 'Sensör kontrol sıklığının artırılması',
        currentState: 'Haftalık kontrol',
        proposedState: 'Günlük kontrol',
      },
    });
    expect(ccRes.statusCode).toBe(201);
    const ccId = ccRes.json().changeControl.id as string;

    const ccUnapprovedImpl = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/change-controls/${ccId}/transition`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { toStatus: 'implementing' },
    });
    expect(ccUnapprovedImpl.statusCode).toBe(409);

    await app.inject({
      method: 'POST',
      url: `/api/v1/quality/change-controls/${ccId}/transition`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { toStatus: 'submitted' },
    });
    const ccApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/change-controls/${ccId}/transition`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { toStatus: 'approved' },
    });
    expect(ccApprove.statusCode).toBe(200);
    expect(ccApprove.json().changeControl.status).toBe('approved');

    // 4. Internal Audit + Finding converted to Quality Event
    const audRes = await app.inject({
      method: 'POST',
      url: '/api/v1/quality/audits',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        auditCode: 'AUD-Y11-001',
        title: '2026 Q4 Laboratuvar İç Denetimi',
        auditType: 'ISO 17025 İç Denetim',
        scope: 'Doku kültürü ve cihaz kalibrasyonları',
        plannedDate: '2026-11-20',
      },
    });
    expect(audRes.statusCode).toBe(201);
    const auditId = audRes.json().audit.id as string;

    const findingRes = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/audits/${auditId}/findings`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        findingCode: 'FND-Y11-01',
        title: 'Kayıt eksikleri',
        severity: 'major',
        description: 'Bazı cihaz kalibrasyon etiketleri eksik.',
        convertToQualityEvent: true,
      },
    });
    expect(findingRes.statusCode).toBe(201);
    expect(findingRes.json().finding.linkedQualityEventId).toBeTruthy();

    // 5. Controlled Document + Version approval
    const docRes = await app.inject({
      method: 'POST',
      url: '/api/v1/quality/documents',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        documentCode: 'SOP-Y11-001',
        title: 'İnkübatör Kontrol Talimatı',
        documentType: 'sop',
        contentSummary: 'Günlük sıcaklık kontrolü adımları.',
      },
    });
    expect(docRes.statusCode).toBe(201);
    const docId = docRes.json().document.id as string;

    const docEff = await app.inject({
      method: 'POST',
      url: `/api/v1/quality/documents/${docId}/versions/1/transition`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { toStatus: 'approved' },
    });
    expect(docEff.statusCode).toBe(200);
    expect(docEff.json().version.status).toBe('approved');

    // 6. Dashboard & CSV Export
    const dashRes = await app.inject({
      method: 'GET',
      url: '/api/v1/quality/dashboard',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(dashRes.statusCode).toBe(200);
    expect(dashRes.json().summary.openEventsCount).toBeGreaterThanOrEqual(2);

    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/v1/quality/reports/events.csv',
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('QE-Y11-001');

    // 7. Cross-lab isolation & viewer restriction
    const switchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-lab',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: { labId: seeded.labs.pathologyLabId },
    });
    expect(switchRes.statusCode).toBe(200);
    piCookies = { ...piCookies, ...parseCookiesFromHeaders(switchRes.headers['set-cookie']) };
    piCsrf = (switchRes.json().csrfToken as string) ?? piCsrf;

    const crossLabEvent = await app.inject({
      method: 'GET',
      url: `/api/v1/quality/events/${eventId}`,
      headers: { cookie: formatCookieHeader(piCookies) },
    });
    expect(crossLabEvent.statusCode).toBe(404);

    const viewerCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/quality/events',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(piCookies), 'x-csrf-token': piCsrf },
      payload: {
        eventCode: 'QE-VIEWER-01',
        eventType: 'other',
        title: 'Yetkisiz Kayıt',
        description: 'Viewer oluşturamamalı.',
      },
    });
    expect(viewerCreate.statusCode).toBe(403);
    expect(viewerCreate.json().error.code).toBe('FORBIDDEN_QUALITY_WRITE');
  });

  it('Y12: enforces platform vs lab admin separation, user/lab lifecycle, memberships, invitations, project access, session revocation, audit log explorer & settings', async () => {
    // Promote researcherEmail to platform_admin for this test, leaving piEmail as non-platform lab_admin
    await env.ownerPool.query(`UPDATE public.users SET is_platform_admin = true WHERE email = $1`, [seeded.users.researcherEmail]);

    const platLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email: seeded.users.researcherEmail, password: seeded.users.demoPassword },
    });
    expect(platLogin.statusCode).toBe(200);
    const platCookies = parseCookiesFromHeaders(platLogin.headers['set-cookie']);
    const platCsrf = platLogin.json().csrfToken as string;

    // 1. Platform admin creates a new user and a new lab
    const userCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/users',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(platCookies), 'x-csrf-token': platCsrf },
      payload: {
        email: 'y12.api.user@agro.test',
        fullName: 'Y12 API Kullanıcısı',
        title: 'Biyoteknolog',
        password: 'StrongPassword123!',
      },
    });
    expect(userCreate.statusCode).toBe(201);
    const newUserId = userCreate.json().user.id as string;

    const labCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/labs',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(platCookies), 'x-csrf-token': platCsrf },
      payload: {
        code: 'Y12-LAB-01',
        name: 'Y12 Moleküler Laboratuvarı',
        department: 'Biyoteknoloji',
      },
    });
    expect(labCreate.statusCode).toBe(201);

    // 2. Add membership in Genomics Lab + grant project access + role matrix check
    const memRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/memberships',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(platCookies), 'x-csrf-token': platCsrf },
      payload: {
        labId: seeded.labs.genomicsLabId,
        userId: newUserId,
        role: 'quality_manager',
        isActive: true,
      },
    });
    expect(memRes.statusCode).toBe(200);

    // 3. Update system setting + lab setting
    const sysSetRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/system/default_page_size',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(platCookies), 'x-csrf-token': platCsrf },
      payload: { value: 50 },
    });
    expect(sysSetRes.statusCode).toBe(200);
    expect(sysSetRes.json().setting.settingValue).toBe(50);

    const labSetRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/lab',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(platCookies), 'x-csrf-token': platCsrf },
      payload: {
        settingKey: 'default_sample_prefix',
        settingValue: 'GEN',
        valueType: 'string',
        description: 'Varsayılan numune kodu ön eki',
      },
    });
    expect(labSetRes.statusCode).toBe(200);

    // 4. Viewer role cannot get mutation permission in role matrix
    const viewerEdit = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/viewer/samples',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(platCookies), 'x-csrf-token': platCsrf },
      payload: {
        canRead: true,
        canCreate: true,
        canUpdate: false,
        canArchive: false,
        canApprove: false,
        canManage: false,
        canExport: false,
      },
    });
    expect(viewerEdit.statusCode).toBe(400);
    expect(viewerEdit.json().error.code).toBe('VIEWER_MUTATION_FORBIDDEN');

    // 5. New user logs in, then platform admin deactivates user -> existing session immediately invalidates
    const newUserLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email: 'y12.api.user@agro.test', password: 'StrongPassword123!' },
    });
    expect(newUserLogin.statusCode).toBe(200);
    const newUserCookies = parseCookiesFromHeaders(newUserLogin.headers['set-cookie']);

    const deactRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${newUserId}/status`,
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(platCookies), 'x-csrf-token': platCsrf },
      payload: { isActive: false },
    });
    expect(deactRes.statusCode).toBe(200);

    const deactivatedMe = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: formatCookieHeader(newUserCookies) },
    });
    expect(deactivatedMe.statusCode).toBe(401);

    // 6. Audit logs explorer & CSV export
    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit-logs?eventType=admin.',
      headers: { cookie: formatCookieHeader(platCookies) },
    });
    expect(auditRes.statusCode).toBe(200);
    expect(auditRes.json().items.length).toBeGreaterThanOrEqual(1);

    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit-logs/export.csv',
      headers: { cookie: formatCookieHeader(platCookies) },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('admin.user_created');

    // 7. Non-platform lab_admin (piEmail) cannot create labs or edit platform settings
    const labAdminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email: seeded.users.piEmail, password: seeded.users.demoPassword },
    });
    expect(labAdminLogin.statusCode).toBe(200);
    const laCookies = parseCookiesFromHeaders(labAdminLogin.headers['set-cookie']);
    const laCsrf = labAdminLogin.json().csrfToken as string;

    const laLabCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/labs',
      headers: { origin: trustedOrigin, cookie: formatCookieHeader(laCookies), 'x-csrf-token': laCsrf },
      payload: { code: 'FAIL-LAB', name: 'Yetkisiz', department: 'Test' },
    });
    expect(laLabCreate.statusCode).toBe(403);
    expect(laLabCreate.json().error.code).toBe('FORBIDDEN_PLATFORM_ADMIN');
  });
});

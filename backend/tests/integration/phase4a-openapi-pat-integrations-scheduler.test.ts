import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import {
  computeWebhookHmacSignature,
  setWebhookDispatcherForTests,
  type WebhookDispatchRequest,
} from '../../src/modules/integrations/integrations.service.js';
import { setSmtpTransportForTests } from '../../src/modules/integrations/smtp-client.js';
import type {
  SmtpConnectionConfig,
  SmtpMessagePayload,
} from '../../src/modules/integrations/integrations.types.js';
import { processDueScheduledJobs } from '../../src/modules/scheduler/scheduler.service.js';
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

describe('Phase 4A — OpenAPI 3.1, Scoped PATs, Outgoing Webhooks/SMTP & Scheduled Jobs (039)', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({ config: env.config, pool: env.appPool });
    await app.ready();
  });

  afterAll(async () => {
    setWebhookDispatcherForTests(null);
    setSmtpTransportForTests(null);
    if (app) await app.close();
    if (env) await env.teardown();
  });

  beforeEach(async () => {
    setWebhookDispatcherForTests(null);
    setSmtpTransportForTests(null);
    await env.resetData();
  });

  afterEach(() => {
    setWebhookDispatcherForTests(null);
    setSmtpTransportForTests(null);
  });

  async function loginAs(email: string, password: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    const cookies = parseCookies(res.headers['set-cookie']);
    const body = res.json() as {
      csrfToken?: string;
      user?: { id: string };
      activeLab?: { id: string };
    };
    const csrfToken = body.csrfToken ?? '';
    return {
      userId: body.user?.id ?? '',
      labId: body.activeLab?.id ?? '',
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      readHeaders: {
        cookie: cookieHeader(cookies),
      },
    };
  }

  async function promoteToLabAdmin(email: string, labId: string) {
    await env.ownerPool.query(
      `UPDATE public.lab_memberships lm
       SET role = 'lab_admin'
       FROM public.users u
       WHERE u.id = lm.user_id AND u.email = $1 AND lm.lab_id = $2`,
      [email, labId]
    );
  }

  it('1. serves dynamic OpenAPI 3.1 JSON schema and offline zero-CDN /api/v1/docs explorer', async () => {
    const specRes = await app.inject({
      method: 'GET',
      url: '/api/v1/openapi.json',
    });
    expect(specRes.statusCode).toBe(200);
    const spec = specRes.json() as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, Record<string, unknown>>;
      components: {
        securitySchemes: Record<string, unknown>;
        schemas: Record<string, unknown>;
      };
    };

    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toContain('Agro-Biotech LIMS');
    expect(spec.components.securitySchemes).toHaveProperty('cookieAuth');
    expect(spec.components.securitySchemes).toHaveProperty('bearerPat');
    expect(spec.components.schemas).toHaveProperty('ApiToken');
    expect(spec.components.schemas).toHaveProperty('WebhookSubscription');
    expect(spec.components.schemas).toHaveProperty('SmtpSettings');
    expect(spec.components.schemas).toHaveProperty('ScheduledJob');

    expect(spec.paths['/api-tokens']).toBeDefined();
    expect(spec.paths['/integrations/webhooks']).toBeDefined();
    expect(spec.paths['/integrations/smtp']).toBeDefined();
    expect(spec.paths['/scheduler/jobs']).toBeDefined();
    expect(spec.paths['/projects']).toBeDefined();
    expect(spec.paths['/samples']).toBeDefined();

    const docsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/docs',
    });
    expect(docsRes.statusCode).toBe(200);
    expect(docsRes.headers['content-type']).toContain('text/html');
    const html = docsRes.body;
    expect(html).toContain('OpenAPI 3.1');
    expect(html).toContain('/api/v1/openapi.json');
    expect(html).toContain('data-theme');
    // Must be 100% offline with zero external CDN scripts or stylesheets
    expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:\/\//i);
  });

  it('2. supports PAT lifecycle: one-time raw token, Bearer auth without CSRF, FORCE RLS isolation, scope intersection (403), and revocation (401)', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    await promoteToLabAdmin(seeded.users.piEmail, seeded.labs.genomicsLabId);

    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const researcher = await loginAs(seeded.users.researcherEmail, seeded.users.demoPassword);
    const lab2User = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // Column privilege check: lims_app cannot read api_tokens.token_hash directly
    await expect(
      env.appPool.query(`SELECT id, token_hash FROM public.api_tokens`)
    ).rejects.toThrow(/permission denied/i);

    // 1. Create read-only PAT (analysis.view only)
    const createReadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      headers: admin.headers,
      payload: {
        name: 'Python Read-Only Pipeline',
        scopes: ['analysis.view'],
        expiresInDays: 30,
      },
    });
    expect(createReadRes.statusCode).toBe(201);
    const createdRead = createReadRes.json() as {
      token: { id: string; tokenPrefix: string; scopes: string[] };
      rawToken: string;
    };
    expect(createdRead.rawToken.startsWith('agrolims_')).toBe(true);
    expect(createdRead.token.tokenPrefix).toBe(createdRead.rawToken.slice(0, 12));
    expect(createdRead.token.scopes).toEqual(['analysis.view']);

    // Listing tokens never returns rawToken or token_hash
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      headers: admin.readHeaders,
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body).not.toContain(createdRead.rawToken);

    // 2. Bearer PAT succeeds on GET /api/v1/projects without cookies or CSRF & respects FORCE RLS
    const patProjectsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: {
        authorization: `Bearer ${createdRead.rawToken}`,
      },
    });
    expect(patProjectsRes.statusCode).toBe(200);
    const patProjectsBody = patProjectsRes.json() as {
      projects?: Array<{ labId: string }>;
      items?: Array<{ labId: string }>;
    };
    const patProjects = patProjectsBody.projects ?? patProjectsBody.items ?? [];
    expect(patProjects.length).toBeGreaterThan(0);
    for (const p of patProjects) {
      expect(p.labId).toBe(seeded.labs.genomicsLabId);
    }

    // 3. Out-of-scope write returns 403 FORBIDDEN_TOKEN_SCOPE (even though user is lab_admin!)
    const forbiddenWriteRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: {
        authorization: `Bearer ${createdRead.rawToken}`,
      },
      payload: {
        sampleCode: 'PAT-DENY-01',
        name: 'Reddedilmeli Numune',
        sampleType: 'leaf',
      },
    });
    expect(forbiddenWriteRes.statusCode).toBe(403);
    expect((forbiddenWriteRes.json() as { error: { code: string } }).error.code).toBe(
      'FORBIDDEN_TOKEN_SCOPE'
    );

    // 4. Create write-scoped PAT and execute POST without CSRF cookie
    const createWriteRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      headers: admin.headers,
      payload: {
        name: 'Automation Sample Ingest',
        scopes: ['analysis.view', 'data.create'],
      },
    });
    expect(createWriteRes.statusCode).toBe(201);
    const writePat = (createWriteRes.json() as { rawToken: string }).rawToken;

    const createSampleViaPatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: {
        authorization: `Bearer ${writePat}`,
      },
      payload: {
        sampleCode: 'PAT-SMP-001',
        name: 'PAT ile Oluşturulan Numune',
        sampleType: 'leaf',
      },
    });
    expect(createSampleViaPatRes.statusCode).toBe(201);

    // Lab 2 user cannot see Lab 1's sample created via PAT (FORCE RLS)
    const lab2SamplesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/samples',
      headers: lab2User.readHeaders,
    });
    expect(lab2SamplesRes.statusCode).toBe(200);
    expect(lab2SamplesRes.body).not.toContain('PAT-SMP-001');

    // 5. Researcher creates own PAT; cannot see admin's PAT, while lab_admin sees researcher's PAT
    const resPatCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      headers: researcher.headers,
      payload: {
        name: 'Researcher R Script',
        scopes: ['analysis.view'],
      },
    });
    expect(resPatCreate.statusCode).toBe(201);
    const resPatId = (resPatCreate.json() as { token: { id: string } }).token.id;

    const researcherList = await app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      headers: researcher.readHeaders,
    });
    expect((researcherList.json() as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual([
      resPatId,
    ]);

    const adminList = await app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      headers: admin.readHeaders,
    });
    const adminTokenIds = (adminList.json() as { items: Array<{ id: string }> }).items.map((i) => i.id);
    expect(adminTokenIds).toContain(resPatId);
    expect(adminTokenIds).toContain(createdRead.token.id);

    // 6. Revoke PAT -> subsequent Bearer call returns 401
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/api-tokens/${createdRead.token.id}/revoke`,
      headers: admin.headers,
      payload: {},
    });
    expect(revokeRes.statusCode).toBe(200);
    expect((revokeRes.json() as { token: { revokedAt: string | null } }).token.revokedAt).toBeTruthy();

    const afterRevokeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: {
        authorization: `Bearer ${createdRead.rawToken}`,
      },
    });
    expect(afterRevokeRes.statusCode).toBe(401);
  });

  it('3. enforces webhook SSRF guard, HMAC-SHA256 signing & delivery logs, and SMTP password masking + mock transport', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    await promoteToLabAdmin(seeded.users.piEmail, seeded.labs.genomicsLabId);

    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const researcher = await loginAs(seeded.users.researcherEmail, seeded.users.demoPassword);
    const lab2User = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // Non-admin blocked (403)
    const nonAdminWh = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations/webhooks',
      headers: researcher.readHeaders,
    });
    expect(nonAdminWh.statusCode).toBe(403);

    // SSRF protection blocks metadata IP, link-local, and non-HTTPS remote URLs
    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://example.com/unencrypted-hook',
    ]) {
      const ssrfRes = await app.inject({
        method: 'POST',
        url: '/api/v1/integrations/webhooks',
        headers: admin.headers,
        payload: {
          name: 'Blocked SSRF Hook',
          targetUrl: badUrl,
          eventTypes: ['inventory.low_stock'],
        },
      });
      expect(ssrfRes.statusCode).toBe(400);
    }

    // Valid HTTPS webhook creation (default isActive: false)
    const createWhRes = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/webhooks',
      headers: admin.headers,
      payload: {
        name: 'ERP Stok Bildirimi',
        targetUrl: 'https://hooks.agrolims.example/events',
        eventTypes: ['inventory.low_stock', 'report.scheduled'],
      },
    });
    expect(createWhRes.statusCode).toBe(201);
    const createdWh = createWhRes.json() as {
      webhook: { id: string; isActive: boolean; hasSecret: boolean };
      secretHmac: string;
    };
    expect(createdWh.webhook.isActive).toBe(false);
    expect(createdWh.webhook.hasSecret).toBe(true);
    expect(createdWh.secretHmac.length).toBeGreaterThanOrEqual(16);

    // List webhooks never leaks secretHmac
    const listWhRes = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations/webhooks',
      headers: admin.readHeaders,
    });
    expect(listWhRes.statusCode).toBe(200);
    expect(listWhRes.body).not.toContain(createdWh.secretHmac);

    // Trigger test delivery with mock HTTP dispatcher and verify HMAC-SHA256 signature
    const capturedRequests: WebhookDispatchRequest[] = [];
    setWebhookDispatcherForTests(async (req) => {
      capturedRequests.push(req);
      return { status: 200, bodyExcerpt: '{"ok":true}' };
    });

    const testWhRes = await app.inject({
      method: 'POST',
      url: `/api/v1/integrations/webhooks/${createdWh.webhook.id}/test`,
      headers: admin.headers,
      payload: {},
    });
    expect(testWhRes.statusCode).toBe(200);
    const testBody = testWhRes.json() as {
      delivery: { id: string; status: string; httpStatus: number; attemptCount: number };
    };
    expect(testBody.delivery.status).toBe('delivered');
    expect(testBody.delivery.httpStatus).toBe(200);
    expect(testBody.delivery.attemptCount).toBe(1);

    expect(capturedRequests).toHaveLength(1);
    const sentReq = capturedRequests[0]!;
    expect(sentReq.headers['X-AgroLIMS-Event']).toBe('webhook.test');
    const expectedSig = computeWebhookHmacSignature(createdWh.secretHmac, sentReq.body);
    expect(sentReq.headers['X-AgroLIMS-Signature']).toBe(expectedSig);

    const deliveriesRes = await app.inject({
      method: 'GET',
      url: `/api/v1/integrations/webhooks/${createdWh.webhook.id}/deliveries`,
      headers: admin.readHeaders,
    });
    expect(deliveriesRes.statusCode).toBe(200);
    expect((deliveriesRes.json() as { items: unknown[] }).items).toHaveLength(1);

    // SMTP defaults to enabled=false and refuses outbound test connections
    const smtpGetDefault = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations/smtp',
      headers: admin.readHeaders,
    });
    expect(smtpGetDefault.statusCode).toBe(200);
    expect((smtpGetDefault.json() as { settings: { enabled: boolean; hasPassword: boolean } }).settings).toMatchObject({
      enabled: false,
      hasPassword: false,
    });

    const sentEmails: Array<{ config: SmtpConnectionConfig; message: SmtpMessagePayload }> = [];
    setSmtpTransportForTests({
      async sendMail(config, message) {
        sentEmails.push({ config, message });
        return { accepted: message.to, messageId: '<test-1@agrolims.local>', serverResponse: '250 OK' };
      },
    });

    const disabledTestRes = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/smtp/test',
      headers: admin.headers,
      payload: {},
    });
    expect(disabledTestRes.statusCode).toBe(400);
    expect(sentEmails).toHaveLength(0);

    // Configure & enable SMTP; verify password never leaks in API responses
    const secretPw = 'TopSecretSmtpPass!2026';
    const patchSmtpRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/integrations/smtp',
      headers: admin.headers,
      payload: {
        enabled: true,
        host: 'smtp.university.local',
        port: 587,
        secure: false,
        username: 'lims-bot@university.local',
        password: secretPw,
        fromEmail: 'lims@university.local',
        fromName: 'Agro LIMS',
        recipientEmails: ['kalite@university.local'],
      },
    });
    expect(patchSmtpRes.statusCode).toBe(200);
    expect(patchSmtpRes.body).not.toContain(secretPw);
    expect((patchSmtpRes.json() as { settings: { hasPassword: boolean } }).settings.hasPassword).toBe(true);

    const smtpGetAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations/smtp',
      headers: admin.readHeaders,
    });
    expect(smtpGetAfter.body).not.toContain(secretPw);

    const testSmtpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/smtp/test',
      headers: admin.headers,
      payload: {},
    });
    expect(testSmtpRes.statusCode).toBe(200);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.config.password).toBe(secretPw);
    expect(sentEmails[0]!.message.to).toEqual(['kalite@university.local']);

    // Cross-lab admin isolation
    await promoteToLabAdmin(seeded.users.pathologistEmail, seeded.labs.pathologyLabId);
    const lab2Admin = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);
    const lab2WhList = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations/webhooks',
      headers: lab2Admin.readHeaders,
    });
    expect((lab2WhList.json() as { items: unknown[] }).items).toHaveLength(0);
    expect(lab2User.labId).toBe(seeded.labs.pathologyLabId);
  });

  it('4. supports scheduled jobs CRUD, run-now alert_digest & Turkish PDF report stored_files archival, and worker tick', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    await promoteToLabAdmin(seeded.users.piEmail, seeded.labs.genomicsLabId);

    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const lab2User = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // 1. Create alert_digest scheduled job
    const createDigestRes = await app.inject({
      method: 'POST',
      url: '/api/v1/scheduler/jobs',
      headers: admin.headers,
      payload: {
        code: 'DIGEST-DAILY-01',
        name: 'Günlük Uyarı Özeti',
        jobType: 'alert_digest',
        intervalUnit: 'daily',
        intervalValue: 1,
        runHourUtc: 7,
        isActive: false,
      },
    });
    expect(createDigestRes.statusCode).toBe(201);
    const digestJobId = (createDigestRes.json() as { job: { id: string } }).job.id;

    // Run alert_digest immediately
    const runDigestRes = await app.inject({
      method: 'POST',
      url: `/api/v1/scheduler/jobs/${digestJobId}/run-now`,
      headers: admin.headers,
      payload: {},
    });
    expect(runDigestRes.statusCode).toBe(200);
    const digestRun = (
      runDigestRes.json() as {
        run: { id: string; status: string; summary: { notifiedUsersCount: number } };
      }
    ).run;
    expect(digestRun.status).toBe('success');
    expect(digestRun.summary.notifiedUsersCount).toBeGreaterThanOrEqual(1);

    // Verify user_notifications received the digest
    const notifRes = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/center',
      headers: admin.readHeaders,
    });
    expect(notifRes.statusCode).toBe(200);
    expect(notifRes.body).toContain('Periyodik Uyarı Özeti');

    // 2. Create qms_summary_report scheduled job & run-now -> generates Turkish UTF-8 PDF in stored_files
    const createPdfJobRes = await app.inject({
      method: 'POST',
      url: '/api/v1/scheduler/jobs',
      headers: admin.headers,
      payload: {
        code: 'QMS-PDF-WEEKLY-01',
        name: 'Haftalık QMS Türkçe PDF Özeti',
        jobType: 'qms_summary_report',
        intervalUnit: 'weekly',
        intervalValue: 1,
        runHourUtc: 8,
        runDayOfWeek: 1,
        isActive: true,
      },
    });
    expect(createPdfJobRes.statusCode).toBe(201);
    const pdfJobId = (createPdfJobRes.json() as { job: { id: string } }).job.id;

    const runPdfRes = await app.inject({
      method: 'POST',
      url: `/api/v1/scheduler/jobs/${pdfJobId}/run-now`,
      headers: admin.headers,
      payload: {},
    });
    expect(runPdfRes.statusCode).toBe(200);
    const pdfRun = (
      runPdfRes.json() as {
        run: {
          id: string;
          status: string;
          generatedFileId: string | null;
          generatedFilename: string | null;
        };
      }
    ).run;
    expect(pdfRun.status).toBe('success');
    expect(pdfRun.generatedFileId).toBeTruthy();
    expect(pdfRun.generatedFilename).toMatch(/\.pdf$/);

    // Download generated PDF via /api/v1/ops/files/:fileId/download
    const downloadRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ops/files/${pdfRun.generatedFileId}/download`,
      headers: admin.readHeaders,
    });
    expect(downloadRes.statusCode).toBe(200);
    expect(downloadRes.headers['content-type']).toContain('application/pdf');
    expect(downloadRes.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Cross-lab user cannot see Lab 1 scheduled jobs or download the PDF
    const lab2JobsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/scheduler/jobs',
      headers: lab2User.readHeaders,
    });
    expect((lab2JobsRes.json() as { items: unknown[] }).items).toHaveLength(0);

    const lab2DownloadRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ops/files/${pdfRun.generatedFileId}/download`,
      headers: lab2User.readHeaders,
    });
    expect(lab2DownloadRes.statusCode).toBe(404);

    // 3. Test worker tick (FOR UPDATE SKIP LOCKED) by setting next_run_at to the past
    await env.ownerPool.query(
      `UPDATE public.scheduled_jobs
       SET is_active = true, next_run_at = now() - interval '5 minutes'
       WHERE id = $1`,
      [pdfJobId]
    );

    const tickResult = await processDueScheduledJobs(env.appPool, 5);
    expect(tickResult.claimedCount).toBe(1);
    expect(tickResult.completedCount).toBe(1);
    expect(tickResult.failedCount).toBe(0);

    const runsListRes = await app.inject({
      method: 'GET',
      url: `/api/v1/scheduler/jobs/${pdfJobId}/runs`,
      headers: admin.readHeaders,
    });
    expect(runsListRes.statusCode).toBe(200);
    expect((runsListRes.json() as { items: unknown[] }).items.length).toBe(2);
  });
});

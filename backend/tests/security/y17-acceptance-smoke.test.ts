import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { bootstrapPlatformAdmin } from '../../src/db/bootstrap-admin.js';
import { runMigrations } from '../../src/db/migrate.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { enqueueBackgroundJob, processNextBackgroundJob } from '../../src/modules/ops/jobs.service.js';
import { LocalFileStorageAdapter, setStorageAdapterForTests } from '../../src/modules/ops/storage.adapter.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

describe('Y17 Deployment Acceptance & Smoke Tests (Migrations, Bootstrap, API, Storage, Worker & R)', () => {
  let env: TestDbEnvironment;
  let storageDir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);

    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lims-y17-storage-'));
    setStorageAdapterForTests(new LocalFileStorageAdapter(storageDir));

    app = await buildApp({
      config: env.config,
      pool: env.appPool,
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await env?.teardown();
    if (storageDir) {
      await fs.rm(storageDir, { recursive: true, force: true });
    }
  });

  it('verifies 001..018 sequential migrations, idempotent re-run, and idempotent bootstrap-admin without password leakage', async () => {
    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    expect(files.length).toBeGreaterThanOrEqual(18);
    for (let i = 1; i <= 18; i++) {
      const prefix = String(i).padStart(3, '0') + '_';
      expect(files.some((f) => f.startsWith(prefix))).toBe(true);
    }

    const reRunApplied = await runMigrations(env.ownerPool);
    expect(reRunApplied).toEqual([]);

    const secretPw = 'Y17!SecretNeverLeaked#2026';
    await expect(
      bootstrapPlatformAdmin(env.ownerPool, {
        email: 'bad-email',
        fullName: 'Admin',
        password: secretPw,
      })
    ).rejects.toThrow();

    try {
      await bootstrapPlatformAdmin(env.ownerPool, {
        email: 'bad-email',
        fullName: 'Admin',
        password: secretPw,
      });
    } catch (err) {
      expect((err as Error).message).not.toContain(secretPw);
    }

    const first = await bootstrapPlatformAdmin(env.ownerPool, {
      email: 'y17.admin@agrobiotech.org',
      fullName: 'Y17 Admin',
      password: secretPw,
      labCode: 'Y17-LAB-01',
      labName: 'Y17 Kabul Laboratuvarı',
    });
    expect(first.createdUser).toBe(true);

    const second = await bootstrapPlatformAdmin(env.ownerPool, {
      email: 'y17.admin@agrobiotech.org',
      fullName: 'Y17 Admin Updated',
      password: secretPw,
      labCode: 'Y17-LAB-01',
      labName: 'Y17 Kabul Laboratuvarı',
    });
    expect(second.createdUser).toBe(false);
    expect(second.userId).toBe(first.userId);
  });

  it('runs API smoke tests: health, login, CSRF enforcement, file upload/version/download/archive, and diagnostics metrics', async () => {
    const pkgJson = JSON.parse(
      await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8')
    ) as { version: string };
    const verEndpointRes = await app.inject({ method: 'GET', url: '/api/v1/version' });
    expect(verEndpointRes.statusCode).toBe(200);
    expect(verEndpointRes.json().version).toBe(pkgJson.version);
    expect(verEndpointRes.json().gitCommit).toBeNull();

    const liveRes = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(liveRes.statusCode).toBe(200);
    expect(liveRes.json().version).toBe(pkgJson.version);

    const readyRes = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json().migrationsAppliedCount).toBeGreaterThanOrEqual(18);
    expect(readyRes.json().storageWritable).toBe(true);

    // Login as bootstrapped platform_admin
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost:5173' },
      payload: {
        email: 'y17.admin@agrobiotech.org',
        password: 'Y17!SecretNeverLeaked#2026',
      },
    });
    expect(loginRes.statusCode).toBe(200);
    const csrfToken = loginRes.json().csrfToken as string;
    const setCookie = loginRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(';')[0]!).join('; ')
      : String(setCookie).split(';')[0]!;

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: cookieHeader },
    });
    expect(meRes.statusCode).toBe(200);

    // Missing CSRF token must be rejected
    const noCsrfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ops/files',
      headers: { origin: 'http://localhost:5173', cookie: cookieHeader },
      payload: {
        filename: 'smoke.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('hello').toString('base64'),
      },
    });
    expect(noCsrfRes.statusCode).toBe(403);

    // Upload v1 -> Upload v2 -> Download -> Verify SHA-256 -> Archive
    const v1Bytes = Buffer.from('y17-smoke-v1\n', 'utf8');
    const v2Bytes = Buffer.from('y17-smoke-v2-updated\n', 'utf8');
    const authHeaders = {
      origin: 'http://localhost:5173',
      cookie: cookieHeader,
      'x-csrf-token': csrfToken,
    };

    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ops/files',
      headers: authHeaders,
      payload: {
        filename: 'y17-smoke.txt',
        mimeType: 'text/plain',
        contentBase64: v1Bytes.toString('base64'),
      },
    });
    expect(uploadRes.statusCode).toBe(201);
    const fileId = uploadRes.json().file.id as string;

    const verRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ops/files/${fileId}/versions`,
      headers: authHeaders,
      payload: {
        filename: 'y17-smoke-v2.txt',
        mimeType: 'text/plain',
        contentBase64: v2Bytes.toString('base64'),
      },
    });
    expect(verRes.statusCode).toBe(201);

    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ops/files/${fileId}/download`,
      headers: { cookie: cookieHeader },
    });
    expect(dlRes.statusCode).toBe(200);
    const expectedV2Sha = createHash('sha256').update(v2Bytes).digest('hex');
    expect(dlRes.headers['x-file-sha256']).toBe(expectedV2Sha);
    expect(dlRes.rawPayload.equals(v2Bytes)).toBe(true);

    // Cross-lab unauthorized download must fail
    const pathoLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost:5173' },
      payload: {
        email: seeded.users.pathologistEmail,
        password: seeded.users.demoPassword,
      },
    });
    expect(pathoLogin.statusCode).toBe(200);
    const pathoCookie = String(pathoLogin.headers['set-cookie']).split(';')[0]!;
    const crossLabDl = await app.inject({
      method: 'GET',
      url: `/api/v1/ops/files/${fileId}/download`,
      headers: { cookie: pathoCookie },
    });
    expect([403, 404]).toContain(crossLabDl.statusCode);

    const archiveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ops/files/${fileId}/archive`,
      headers: authHeaders,
      payload: {},
    });
    expect(archiveRes.statusCode).toBe(200);

    // Diagnostics includes HTTP metrics & DB pool stats
    const diagRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/diagnostics',
      headers: { cookie: cookieHeader },
    });
    expect(diagRes.statusCode).toBe(200);
    const diag = diagRes.json();
    expect(diag.httpMetrics.totalRequests).toBeGreaterThan(0);
    expect(diag.dbPool.totalCount).toBeGreaterThanOrEqual(0);
  });

  it('verifies worker job locking (SKIP LOCKED)', async () => {
    const labId = seeded.labs.genomicsLabId;
    const piRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [seeded.users.piEmail]
    );
    const piId = piRes.rows[0]!.id;

    const sessRes = await env.ownerPool.query<{ token_hash: string }>(
      `SELECT token_hash FROM public.sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [piId]
    );
    const tokenHash =
      sessRes.rows[0]?.token_hash ??
      createHash('sha256').update(`y17-worker-sess-${Date.now()}`).digest('hex');
    if (!sessRes.rows[0]) {
      await env.ownerPool.query(
        `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
        [piId, labId, tokenHash, tokenHash]
      );
    }

    const enqueued = await enqueueBackgroundJob(
      env.appPool,
      {
        userId: piId,
        labId,
        role: 'principal_investigator',
        sessionTokenHash: tokenHash,
      },
      {
        labId,
        jobType: 'file_integrity_check',
        payload: { scope: 'y17-smoke' },
        idempotencyKey: `y17-worker-lock-${Date.now()}`,
      }
    );
    expect(enqueued.job.id).toBeTruthy();

    // Two concurrent workers attempt to claim the same pending job; only one may process it
    const [r1, r2] = await Promise.all([
      processNextBackgroundJob(env.appPool),
      processNextBackgroundJob(env.appPool),
    ]);
    const processedCount = [r1, r2].filter((r) => r.processed).length;
    expect(processedCount).toBe(1);
  });
});

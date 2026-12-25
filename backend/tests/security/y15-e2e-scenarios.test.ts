import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { bootstrapPlatformAdmin } from '../../src/db/bootstrap-admin.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { LocalFileStorageAdapter, setStorageAdapterForTests } from '../../src/modules/ops/storage.adapter.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

async function createSession(
  env: TestDbEnvironment,
  email: string,
  activeLabId: string
): Promise<{ userId: string; rawToken: string; csrfToken: string }> {
  const userRes = await env.ownerPool.query<{ id: string }>(
    `SELECT id FROM public.users WHERE lower(email) = lower($1)`,
    [email]
  );
  const userId = userRes.rows[0]!.id;
  const rawToken = generateSecureToken(32);
  const csrfToken = generateSecureToken(24);
  await env.ownerPool.query(
    `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
    [userId, activeLabId, hashTokenSha256(rawToken), hashTokenSha256(csrfToken)]
  );
  return { userId, rawToken, csrfToken };
}

describe('Y15 Production Readiness & End-to-End Scenarios (A-E)', () => {
  let env: TestDbEnvironment;
  let storageDir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);

    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lims-y15-storage-'));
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

  it('validates bootstrap-admin rules, creates initial platform_admin + lab, and allows authenticated login', async () => {
    await expect(
      bootstrapPlatformAdmin(env.ownerPool, {
        email: 'not-an-email',
        fullName: 'Admin',
        password: 'StrongPassword!2026',
      })
    ).rejects.toThrow();

    await expect(
      bootstrapPlatformAdmin(env.ownerPool, {
        email: 'admin@agrobiotech.org',
        fullName: 'Admin',
        password: 'short',
      })
    ).rejects.toThrow();

    await expect(
      bootstrapPlatformAdmin(env.ownerPool, {
        email: 'admin@agrobiotech.org',
        fullName: 'Admin',
        password: 'BiotechLab!2026',
      })
    ).rejects.toThrow();

    const adminPassword = 'Y15!ProductionAdmin#2026';
    const bootstrapped = await bootstrapPlatformAdmin(env.ownerPool, {
      email: 'y15.platform.admin@agrobiotech.org',
      fullName: 'Y15 Platform Admin',
      password: adminPassword,
      labCode: 'Y15-PROD-LAB',
      labName: 'Y15 Üretim Doğrulama Laboratuvarı',
      labDepartment: 'Biyoteknoloji',
    });

    expect(bootstrapped.createdUser).toBe(true);
    expect(bootstrapped.labCode).toBe('Y15-PROD-LAB');

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost:5173' },
      payload: {
        email: 'y15.platform.admin@agrobiotech.org',
        password: adminPassword,
      },
    });
    expect(loginRes.statusCode).toBe(200);
    const loginBody = loginRes.json();
    expect(loginBody.user.email).toBe('y15.platform.admin@agrobiotech.org');
    expect(loginBody.activeLab.code).toBe('Y15-PROD-LAB');
  });

  it('verifies health endpoints (/health/live, /health/ready) and end-to-end research workflow + zero-value observation + security isolation', async () => {
    const liveRes = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(liveRes.statusCode).toBe(200);

    const readyRes = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json().status).toBe('ready');

    const labAId = seeded.labs.genomicsLabId;
    const labBId = seeded.labs.pathologyLabId;

    const piSession = await createSession(env, seeded.users.piEmail, labAId);
    const labBSession = await createSession(env, seeded.users.pathologistEmail, labBId);

    const piHeaders = {
      origin: 'http://localhost:5173',
      cookie: `lims_session=${piSession.rawToken}`,
      'x-csrf-token': piSession.csrfToken,
    };
    const labBHeaders = {
      origin: 'http://localhost:5173',
      cookie: `lims_session=${labBSession.rawToken}`,
      'x-csrf-token': labBSession.csrfToken,
    };

    // Scenario A: List accessible project in Lab A
    const projRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: piHeaders,
    });
    expect(projRes.statusCode).toBe(200);
    const projectId = projRes.json().projects[0].id as string;

    // Scenario B: Create Plant Material + Sample + Experiment + 19-Stage Workflow
    const matRes = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials',
      headers: piHeaders,
      payload: {
        materialCode: 'Y15-MAT-001',
        name: 'Mısır B73 Y15',
        species: 'Zea mays',
        cultivarOrLine: 'B73',
        materialType: 'seed',
        originSource: 'Sera A',
        projectId,
      },
    });
    expect(matRes.statusCode).toBe(201);
    const materialId = matRes.json().material.id as string;

    const smpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: piHeaders,
      payload: {
        projectId,
        sampleCode: 'Y15-SMP-001',
        name: 'Y15 Mısır Yaprak Numunesi',
        sampleType: 'leaf_tissue',
        organismSpecies: 'Zea mays',
        collectionDate: '2026-11-15',
      },
    });
    expect(smpRes.statusCode).toBe(201);
    const sampleId = smpRes.json().sample.id as string;

    const expRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: piHeaders,
      payload: {
        projectId,
        experimentCode: 'Y15-EXP-001',
        title: 'Y15 Kallus İndüksiyon Deneyi',
        experimentType: 'tissue_culture',
      },
    });
    expect(expRes.statusCode).toBe(201);
    const experimentId = expRes.json().experiment.id as string;

    const wfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows',
      headers: piHeaders,
      payload: {
        projectId,
        workflowCode: 'Y15-WF-001',
        title: 'Y15 Mısır Sentetik Tohum Akışı',
        templateKey: 'maize_in_vitro_synthetic_seed',
      },
    });
    expect(wfRes.statusCode).toBe(201);
    const workflowId = wfRes.json().workflow.id as string;
    expect(wfRes.json().stages).toHaveLength(19);

    // Link plant_material, sample, and experiment to workflow
    for (const [entityType, entityId] of [
      ['plant_material', materialId],
      ['sample', sampleId],
      ['experiment', experimentId],
    ] as const) {
      const linkRes = await app.inject({
        method: 'POST',
        url: `/api/v1/workflows/${workflowId}/links`,
        headers: piHeaders,
        payload: { entityType, entityId },
      });
      expect(linkRes.statusCode).toBe(201);
    }

    // Scenario C: Record 0 value (valid) and isMissing = true (NA)
    const zeroObsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/observations',
      headers: piHeaders,
      payload: {
        experimentId,
        workflowId,
        plantMaterialId: materialId,
        sampleId,
        variableKey: 'callus_score',
        variableName: 'Kallus Skoru',
        unit: 'score',
        dataType: 'numeric',
        valueNumeric: 0,
        isMissing: false,
      },
    });
    expect(zeroObsRes.statusCode).toBe(201);
    expect(zeroObsRes.json().observation.valueNumeric).toBe(0);
    expect(zeroObsRes.json().observation.isMissing).toBe(false);

    const missingObsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/workflows/observations',
      headers: piHeaders,
      payload: {
        experimentId,
        workflowId,
        plantMaterialId: materialId,
        sampleId,
        variableKey: 'callus_score',
        variableName: 'Kallus Skoru',
        unit: 'score',
        dataType: 'numeric',
        isMissing: true,
      },
    });
    expect(missingObsRes.statusCode).toBe(201);
    expect(missingObsRes.json().observation.isMissing).toBe(true);

    // Scenario E: Cross-lab isolation (Lab B cannot read Lab A workflow)
    const crossLabRes = await app.inject({
      method: 'GET',
      url: `/api/v1/workflows/${workflowId}`,
      headers: labBHeaders,
    });
    expect([403, 404]).toContain(crossLabRes.statusCode);
  });
});

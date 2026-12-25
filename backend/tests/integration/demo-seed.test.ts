import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEMO_ANALYSIS_CODES,
  DEMO_DATASET_CODES,
  DEMO_LAB_CODES,
  DEMO_PROJECT_CODES,
  DEMO_USER_EMAILS,
  DemoSeedGuardError,
  seedDemoEnvironment,
  type SeedDemoResult,
} from '../../scripts/seed-demo.js';
import { buildApp } from '../../src/app.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

function parseCookiesFromHeaders(setCookieHeader: string | string[] | undefined): Record<string, string> {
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

function formatCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

interface TableCountSnapshot {
  labs: number;
  users: number;
  projects: number;
  activities: number;
  samples: number;
  experiments: number;
  datasets: number;
  observations: number;
  analyses: number;
  analysisRuns: number;
  analysisArtifacts: number;
}

async function getTableCounts(env: TestDbEnvironment): Promise<TableCountSnapshot> {
  const res = await env.ownerPool.query<TableCountSnapshot>(`
    SELECT
      (SELECT count(*)::int FROM public.labs) AS labs,
      (SELECT count(*)::int FROM public.users) AS users,
      (SELECT count(*)::int FROM public.projects) AS projects,
      (SELECT count(*)::int FROM public.laboratory_activities) AS activities,
      (SELECT count(*)::int FROM public.samples) AS samples,
      (SELECT count(*)::int FROM public.experiments) AS experiments,
      (SELECT count(*)::int FROM public.scientific_datasets) AS datasets,
      (SELECT count(*)::int FROM public.dataset_observations) AS observations,
      (SELECT count(*)::int FROM public.statistical_analyses) AS analyses,
      (SELECT count(*)::int FROM public.analysis_runs) AS "analysisRuns",
      (SELECT count(*)::int FROM public.analysis_artifacts) AS "analysisArtifacts"
  `);
  return res.rows[0]!;
}

describe('Enterprise Pilot / Demo Seed Integration (seed:demo)', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  let firstSeed: SeedDemoResult;
  let countsAfterFirst: TableCountSnapshot;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({ config: env.config, pool: env.appPool });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (env) {
      await env.teardown();
    }
  });

  it('rejects fail-closed when NODE_ENV=production without --allow-demo-seed', async () => {
    await expect(
      seedDemoEnvironment(
        { ownerPool: env.ownerPool, appPool: env.appPool },
        { nodeEnv: 'production', allowDemoSeed: false }
      )
    ).rejects.toThrowError(DemoSeedGuardError);

    try {
      await seedDemoEnvironment(
        { ownerPool: env.ownerPool, appPool: env.appPool },
        { nodeEnv: 'production', allowDemoSeed: false }
      );
    } catch (err) {
      expect(err).toBeInstanceOf(DemoSeedGuardError);
      expect((err as DemoSeedGuardError).code).toBe('DEMO_SEED_BLOCKED_IN_PRODUCTION');
    }
  });

  it('seeds two labs, projects, 24 samples, experiments, and 2 finalized datasets without R dependency', async () => {
    firstSeed = await seedDemoEnvironment(
      { ownerPool: env.ownerPool, appPool: env.appPool },
      { nodeEnv: 'test' }
    );

    countsAfterFirst = await getTableCounts(env);

    expect(countsAfterFirst.labs).toBe(2);
    expect(countsAfterFirst.users).toBe(4);
    expect(countsAfterFirst.projects).toBe(3);
    expect(countsAfterFirst.activities).toBe(3);
    expect(countsAfterFirst.samples).toBe(24);
    expect(countsAfterFirst.experiments).toBe(4);
    expect(countsAfterFirst.datasets).toBe(2);
    expect(countsAfterFirst.observations).toBe(36 + 45);
    expect(countsAfterFirst.analyses).toBe(0);
    expect(countsAfterFirst.analysisRuns).toBe(0);
  }, 60_000);

  it('is completely idempotent when executed a second time on the same database', async () => {
    const secondSeed = await seedDemoEnvironment(
      { ownerPool: env.ownerPool, appPool: env.appPool },
      { nodeEnv: 'test' }
    );

    const countsAfterSecond = await getTableCounts(env);
    expect(countsAfterSecond).toEqual(countsAfterFirst);

    expect(secondSeed.labs).toEqual(firstSeed.labs);
    expect(secondSeed.projects).toEqual(firstSeed.projects);
  }, 30_000);

  it('enforces RLS isolation for demo researcher (reads Lab 1 + R results, zero leakage of Lab 2 or restricted project)', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: trustedOrigin },
      payload: {
        email: DEMO_USER_EMAILS.researcher,
        password: firstSeed.users.demoPassword,
      },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookies = parseCookiesFromHeaders(loginRes.headers['set-cookie']);
    const cookieHeader = formatCookieHeader(cookies);

    // 1. Projects: sees Lab 1 lab_members project; zero Lab 2 or restricted project
    const projRes = await app.inject({
      method: 'GET',
      url: '/projects',
      headers: { cookie: cookieHeader },
    });
    expect(projRes.statusCode).toBe(200);
    const projects = projRes.json().projects as Array<{ code: string; labCode: string }>;
    const projectCodes = projects.map((p) => p.code);
    expect(projectCodes).toContain(DEMO_PROJECT_CODES.cornDrought);
    expect(projectCodes).not.toContain(DEMO_PROJECT_CODES.haploidRestricted);
    expect(projectCodes).not.toContain(DEMO_PROJECT_CODES.marmaraBreeding);
    expect(projects.every((p) => p.labCode === DEMO_LAB_CODES.biotech)).toBe(true);

    // 2. Samples: sees only Lab 1 non-restricted samples (16); zero restricted or Lab 2 samples
    const smpRes = await app.inject({
      method: 'GET',
      url: '/api/v1/samples?pageSize=50',
      headers: { cookie: cookieHeader },
    });
    expect(smpRes.statusCode).toBe(200);
    const samples = smpRes.json().items as Array<{ sampleCode: string; labCode: string }>;
    expect(samples.length).toBe(16);
    expect(samples.every((s) => s.sampleCode.startsWith('DEMO-SMP-MZ-'))).toBe(true);
    expect(samples.some((s) => s.sampleCode.startsWith('DEMO-SMP-HAP-'))).toBe(false);
    expect(samples.some((s) => s.sampleCode.startsWith('DEMO-SMP-MRM-'))).toBe(false);

    // 3. Experiments: sees ANOVA + PCA experiments; zero restricted or Lab 2 experiments
    const expRes = await app.inject({
      method: 'GET',
      url: '/api/v1/experiments?pageSize=50',
      headers: { cookie: cookieHeader },
    });
    expect(expRes.statusCode).toBe(200);
    const expCodes = (expRes.json().items as Array<{ experimentCode: string }>).map(
      (e) => e.experimentCode
    );
    expect(expCodes).toContain('DEMO-EXP-CORN-ANOVA-01');
    expect(expCodes).toContain('DEMO-EXP-CORN-PCA-02');
    expect(expCodes).not.toContain('DEMO-EXP-HAP-03');
    expect(expCodes).not.toContain('DEMO-EXP-BREED-01');

    // 4. Datasets: sees both finalized datasets
    const dsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/datasets?pageSize=50',
      headers: { cookie: cookieHeader },
    });
    expect(dsRes.statusCode).toBe(200);
    const dsCodes = (dsRes.json().items as Array<{ datasetCode: string; status: string }>).map(
      (d) => d.datasetCode
    );
    expect(dsCodes).toContain(DEMO_DATASET_CODES.anova);
    expect(dsCodes).toContain(DEMO_DATASET_CODES.pca);

    // 5. Historical analyses list remains read-only accessible via API
    const anlListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analyses?pageSize=50',
      headers: { cookie: cookieHeader },
    });
    expect(anlListRes.statusCode).toBe(200);
    expect(Array.isArray(anlListRes.json().items)).toBe(true);
  });

  it('refuses to overwrite when non-demo lab data exists unless --append-to-existing is passed', async () => {
    await env.ownerPool.query(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('PROD-EXISTING-99', 'Mevcut Kurumsal Laboratuvar', 'Ar-Ge', true)`
    );

    try {
      await seedDemoEnvironment(
        { ownerPool: env.ownerPool, appPool: env.appPool },
        { nodeEnv: 'test', appendToExisting: false }
      );
      expect.unreachable('Expected EXISTING_NON_DEMO_DATA_DETECTED error');
    } catch (err) {
      expect(err).toBeInstanceOf(DemoSeedGuardError);
      expect((err as DemoSeedGuardError).code).toBe('EXISTING_NON_DEMO_DATA_DETECTED');
    }

    // Verify existing non-demo lab was NOT deleted or altered
    const check = await env.ownerPool.query<{ code: string }>(
      `SELECT code FROM public.labs WHERE code = 'PROD-EXISTING-99'`
    );
    expect(check.rowCount).toBe(1);
  });
});

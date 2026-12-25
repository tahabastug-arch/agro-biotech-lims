import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext } from '../../src/db/context.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import {
  approveAnalyticalResult,
  archiveAnalyticalMethod,
  createAnalyticalMethod,
  createAnalyticalRun,
  createCalibration,
  createQcRecord,
  createSamplePreparation,
  getAnalyticalResultProvenance,
  listAnalyticalMethods,
  listAnalyticalResults,
  recordAnalyticalResult,
  updateDraftAnalyticalResult,
  verifyCalibration,
} from '../../src/modules/analytical-chemistry/analytical-chemistry.service.js';
import {
  calculateCalibrationRegression,
  calculateInternalStandardCalibration,
  calculateStandardAddition,
} from '../../src/modules/analytical-chemistry/analytical-calculations.js';
import '../../src/modules/analytical-chemistry/analytical-chemistry.integration.js';
import { buildApp } from '../../src/app.js';
import { AppError } from '../../src/security/errors.js';
import { derivePasswordPhcFromKdfSpec, hashPassword } from '../../src/security/password.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

interface TestSessionHandle {
  sessionId: string;
  userId: string;
  tokenHash: string;
  activeLabId: string;
}

async function createTestSession(
  pool: DbPool,
  email: string,
  password: string,
  activeLabId?: string
): Promise<TestSessionHandle> {
  const normalizedEmail = email.trim().toLowerCase();
  const lookupRes = await pool.query<{ kdf_spec: string }>(
    `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
    [normalizedEmail]
  );
  const candidatePhc = await derivePasswordPhcFromKdfSpec(password, lookupRes.rows[0]?.kdf_spec);
  if (!candidatePhc) throw new Error(`Failed to derive PHC for ${normalizedEmail}`);

  const tokenHash = hashTokenSha256(generateSecureToken(32));
  const csrfTokenHash = hashTokenSha256(generateSecureToken(32));
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();

  const res = await pool.query<{
    outcome: string;
    session_id: string;
    user_id: string;
    active_lab_id: string;
  }>(
    `SELECT outcome, session_id, user_id, active_lab_id
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-y21-6', $6)`,
    [normalizedEmail, candidatePhc, activeLabId ?? null, tokenHash, csrfTokenHash, expiresAt]
  );
  const row = res.rows[0];
  if (!row || row.outcome !== 'OK') {
    throw new Error(`createTestSession failed for ${normalizedEmail}: ${row?.outcome}`);
  }
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    tokenHash,
    activeLabId: row.active_lab_id,
  };
}

async function expectAppError(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected AppError(${status}, ${code}), but resolved`);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.statusCode).toBe(status);
    expect(appErr.code).toBe(code);
  }
}

describe('Y21.6 — Analytical Chemistry Module, RLS, Lifecycle, Provenance & R Integration (PostgreSQL)', () => {
  let env: TestDbEnvironment;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    await runMigrations(env.ownerPool, migrationsDir);
    seeded = await seedDevelopmentData(env.ownerPool);
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('1. enforces module lifecycle (non-auto-enable, uninitialized/disabled_readonly write block, read preservation), cross-lab isolation & unauthorized access', async () => {
    const labARes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y216-A', 'Chem Lab A', 'Chemistry', true) RETURNING id`
    );
    const labBRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y216-B', 'Chem Lab B', 'Chemistry', true) RETURNING id`
    );
    const labA = labARes.rows[0]!.id;
    const labB = labBRes.rows[0]!.id;

    const piBase = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword);
    const pathBase = await createTestSession(env.appPool, seeded.users.pathologistEmail, seeded.users.demoPassword);
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true), ($1, $3, 'viewer', false, true),
              ($4, $2, 'lab_admin', false, true)`,
      [labA, piBase.userId, pathBase.userId, labB]
    );

    const adminASess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, labA);
    const viewerASess = await createTestSession(env.appPool, seeded.users.pathologistEmail, seeded.users.demoPassword, labA);
    const adminBSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, labB);

    const adminAActor = { sessionTokenHash: adminASess.tokenHash, userId: adminASess.userId, labId: labA, role: 'lab_admin' as const };
    const viewerAActor = { sessionTokenHash: viewerASess.tokenHash, userId: viewerASess.userId, labId: labA, role: 'viewer' as const };
    const adminBActor = { sessionTokenHash: adminBSess.tokenHash, userId: adminBSess.userId, labId: labB, role: 'lab_admin' as const };

    // Enabling analytical_chemistry discipline does NOT auto-enable analytical_chemistry module
    await env.ownerPool.query(
      `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active) VALUES ($1, 'analytical_chemistry', true)`,
      [labA]
    );
    const modCheck = await env.ownerPool.query(
      `SELECT lifecycle_status FROM public.lab_enabled_modules WHERE lab_id = $1 AND module_key = 'analytical_chemistry'`,
      [labA]
    );
    expect(modCheck.rows).toHaveLength(0);

    // Writing while module is uninitialized is blocked (403 MODULE_NOT_ENABLED)
    await expectAppError(
      createAnalyticalMethod(env.appPool, adminAActor, {
        methodCode: 'HPLC-UNINIT',
        name: 'Blocked Method',
        technique: 'hplc',
        analyteName: 'Caffeine',
      }),
      403,
      'MODULE_NOT_ENABLED'
    );

    // Enable module for Lab A & Lab B
    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_by_user_id)
       VALUES ($1, 'analytical_chemistry', 'enabled', '1.0.0', $2),
              ($3, 'analytical_chemistry', 'enabled', '1.0.0', $2)`,
      [labA, piBase.userId, labB]
    );

    // Viewer cannot write
    await expectAppError(
      createAnalyticalMethod(env.appPool, viewerAActor, {
        methodCode: 'HPLC-VIEW',
        name: 'Viewer Blocked',
        technique: 'hplc',
        analyteName: 'Caffeine',
      }),
      403,
      'FORBIDDEN_VIEWER_WRITE'
    );

    // Lab A creates method
    const methodA = await createAnalyticalMethod(env.appPool, adminAActor, {
      methodCode: 'HPLC-CAF-01',
      name: 'Kafein HPLC-UV Analizi',
      technique: 'hplc',
      analyteName: 'Caffeine',
      lodValue: 0.05,
      loqValue: 0.15,
      registryMethodKey: 'analytical_calibration_regression',
    });
    expect(methodA.methodCode).toBe('HPLC-CAF-01');

    // Cross-lab isolation: Lab B cannot see Lab A's method
    const methodsB = await listAnalyticalMethods(env.appPool, adminBActor);
    expect(methodsB.some((m) => m.id === methodA.id)).toBe(false);

    // Set Lab A module to disabled_readonly -> reading works, writing blocked at service + RLS level
    await env.ownerPool.query(
      `UPDATE public.lab_enabled_modules SET lifecycle_status = 'disabled_readonly' WHERE lab_id = $1 AND module_key = 'analytical_chemistry'`,
      [labA]
    );
    const methodsAfterDisable = await listAnalyticalMethods(env.appPool, adminAActor);
    expect(methodsAfterDisable.some((m) => m.id === methodA.id)).toBe(true);

    await expectAppError(
      createAnalyticalMethod(env.appPool, adminAActor, {
        methodCode: 'HPLC-RO',
        name: 'Blocked RO',
        technique: 'hplc',
        analyteName: 'Caffeine',
      }),
      403,
      'MODULE_DISABLED'
    );

    // Direct SQL insert as lims_app is also blocked by RESTRICTIVE module_insert_guard_policy (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminASess.tokenHash, userId: adminASess.userId, labId: labA },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.analytical_methods (lab_id, method_code, name, technique, analyte_name, created_by_user_id)
             VALUES ($1, 'HPLC-RLS-BLK', 'RLS Blocked', 'hplc', 'Caffeine', $2)`,
            [labA, adminASess.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );
  });

  it('2. enforces sample/prep/calibration/run/result workflow, unit normalization, approved-result immutability, archived method block, and cross-lab raw file guard', async () => {
    const labId = (
      await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y216-WF', 'Chem Workflow Lab', 'Chemistry', true) RETURNING id`
      )
    ).rows[0]!.id;
    const otherLabId = (
      await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y216-OTH', 'Other Chem Lab', 'Chemistry', true) RETURNING id`
      )
    ).rows[0]!.id;

    const piBase = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword);
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true), ($3, $2, 'lab_admin', false, true)`,
      [labId, piBase.userId, otherLabId]
    );
    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_by_user_id)
       VALUES ($1, 'analytical_chemistry', 'enabled', '1.0.0', $2)`,
      [labId, piBase.userId]
    );

    const adminSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, labId);
    const actor = { sessionTokenHash: adminSess.tokenHash, userId: adminSess.userId, labId, role: 'lab_admin' as const };

    const projId = (await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
       VALUES ($1, 'PRJ-CHEM', 'Chem Project', 'Analytical Chemistry', 'active', $2) RETURNING id`,
      [labId, piBase.userId]
    )).rows[0]!.id;
    const sampleId = (await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id, status)
       VALUES ($1, $2, 'project', 'SMP-CHEM-01', 'Tea Extract', 'extract', $3, $3, 'registered') RETURNING id`,
      [labId, projId, piBase.userId]
    )).rows[0]!.id;
    const otherProjId = (await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
       VALUES ($1, 'PRJ-OTH', 'Other Chem Project', 'Analytical Chemistry', 'active', $2) RETURNING id`,
      [otherLabId, piBase.userId]
    )).rows[0]!.id;
    const otherSampleId = (await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id, status)
       VALUES ($1, $2, 'project', 'SMP-OTH-01', 'Other Lab Sample', 'extract', $3, $3, 'registered') RETURNING id`,
      [otherLabId, otherProjId, piBase.userId]
    )).rows[0]!.id;
    const mgLUnitId = (await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'mg_per_L' LIMIT 1`
    )).rows[0]!.id;

    // Cross-lab sample rejected in preparation
    await expectAppError(
      createSamplePreparation(env.appPool, actor, {
        prepCode: 'PREP-BAD',
        sampleId: otherSampleId,
        prepType: 'extraction',
      }),
      404,
      'SAMPLE_NOT_FOUND'
    );

    const prep = await createSamplePreparation(env.appPool, actor, {
      prepCode: 'PREP-01',
      sampleId,
      prepType: 'dilution',
      sampleRole: 'unknown',
      dilutionFactor: 5,
    });
    expect(prep.dilutionFactor).toBe(5);

    const method = await createAnalyticalMethod(env.appPool, actor, {
      methodCode: 'LCMS-01',
      name: 'LC-MS/MS Polifenol',
      technique: 'lc_ms_ms',
      analyteName: 'Catechin',
      defaultUnitId: mgLUnitId,
      lodValue: 0.2,
      loqValue: 0.6,
    });

    const cal = await createCalibration(env.appPool, actor, {
      calibrationCode: 'CAL-01',
      analyticalMethodId: method.id,
      unitId: mgLUnitId,
      regressionType: 'linear_ols',
      standardsPoints: [
        { level: 'S1', concentration: 1, response: 100 },
        { level: 'S2', concentration: 5, response: 500 },
        { level: 'S3', concentration: 10, response: 1000 },
      ],
    });
    expect(cal.slope).toBeCloseTo(100, 6);
    expect(cal.rSquared).toBeCloseTo(1, 6);
    await verifyCalibration(env.appPool, actor, cal.id, 'verified');

    const run = await createAnalyticalRun(env.appPool, actor, {
      runCode: 'RUN-01',
      sampleId,
      preparationId: prep.id,
      analyticalMethodId: method.id,
      calibrationId: cal.id,
      rawSignalValue: 400, // 400 / 100 = 4.0 * dilution 5 = 20.0 mg/L
    });
    expect(run.methodVersion).toBe(1);

    const res1 = await recordAnalyticalResult(env.appPool, actor, {
      runId: run.id,
      unitId: mgLUnitId,
      qcStatus: 'passed',
    });
    expect(res1.measuredConcentration).toBeCloseTo(4.0, 6);
    expect(res1.dilutionCorrectedConcentration).toBeCloseTo(20.0, 6);
    expect(res1.normalizedBaseValue).not.toBeNull();
    expect(res1.resultVersion).toBe(1);

    // Approve result v1 -> subsequent direct edit is blocked at service AND PostgreSQL trigger levels!
    await approveAnalyticalResult(env.appPool, actor, res1.id);
    await expectAppError(
      updateDraftAnalyticalResult(env.appPool, actor, res1.id, { measuredConcentration: 99 }),
      409,
      'APPROVED_RESULT_IMMUTABLE'
    );
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminSess.tokenHash, userId: adminSess.userId, labId },
      async (client) => {
        await expect(
          client.query(`UPDATE public.analytical_results SET measured_concentration = 999 WHERE id = $1`, [res1.id])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // Issuing result v2 supersedes v1 without mutating v1's measured concentration
    const res2 = await recordAnalyticalResult(env.appPool, actor, {
      runId: run.id,
      unitId: mgLUnitId,
      measuredConcentration: 4.1,
      qcStatus: 'passed',
    });
    expect(res2.resultVersion).toBe(2);
    const allResults = await listAnalyticalResults(env.appPool, actor);
    expect(allResults.find((r) => r.id === res1.id)?.approvalStatus).toBe('superseded');

    // QC record out-of-control auto-flags 'failed'
    const qcFail = await createQcRecord(env.appPool, actor, {
      qcCode: 'QC-OOC-01',
      analyticalMethodId: method.id,
      calibrationId: cal.id,
      runId: run.id,
      qcType: 'control_chart',
      targetValue: 10,
      measuredValue: 15,
      lowerControlLimit: 8,
      upperControlLimit: 12,
    });
    expect(qcFail.status).toBe('failed');

    // Archiving method blocks new runs with that method
    await archiveAnalyticalMethod(env.appPool, actor, method.id);
    await expectAppError(
      createAnalyticalRun(env.appPool, actor, {
        runCode: 'RUN-ARCH',
        sampleId,
        analyticalMethodId: method.id,
      }),
      409,
      'ANALYTICAL_METHOD_ARCHIVED'
    );
  });

  it('4. Y21.6.1: executes 12-step end-to-end HTTP API workflow, provenance reload, concurrent approval guard, and 6-table RLS + upgrade_required boundaries', async () => {
    const app = await buildApp({ config: env.config, pool: env.appPool });
    const origin = env.config.ALLOWED_ORIGINS[0]!;
    try {
      const labRes = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active)
         VALUES ('CHEM-E2E', 'Chem E2E Lab', 'Analytical Chemistry', true)
         RETURNING id`
      );
      const labId = labRes.rows[0]!.id;

      const otherLabRes = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active)
         VALUES ('CHEM-OTH', 'Chem Other Lab', 'Analytical Chemistry', true)
         RETURNING id`
      );
      const otherLabId = otherLabRes.rows[0]!.id;

      await env.ownerPool.query(
        `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active)
         VALUES ($1, 'analytical_chemistry', true), ($2, 'analytical_chemistry', true)`,
        [labId, otherLabId]
      );
      await env.ownerPool.query(
        `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
         VALUES
           ($1, 'core_samples', 'enabled', '1.0.0'),
           ($1, 'analytical_chemistry', 'enabled', '1.0.0'),
           ($2, 'core_samples', 'enabled', '1.0.0'),
           ($2, 'analytical_chemistry', 'enabled', '1.0.0')
         ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled'`,
        [labId, otherLabId]
      );

      const pwHash = await hashPassword('ChemPass!2026');
      const piUser = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('chem-e2e-pi@lims.local', 'Chem E2E PI', $1, true) RETURNING id`,
        [pwHash]
      );
      const piId = piUser.rows[0]!.id;
      const viewerUser = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('chem-e2e-vw@lims.local', 'Chem E2E Viewer', $1, true) RETURNING id`,
        [pwHash]
      );
      const viewerId = viewerUser.rows[0]!.id;
      const otherUser = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('chem-e2e-oth@lims.local', 'Chem Other User', $1, true) RETURNING id`,
        [pwHash]
      );
      const otherUserId = otherUser.rows[0]!.id;

      await env.ownerPool.query(
        `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_active)
         VALUES ($1, $2, 'lab_admin', true), ($1, $3, 'viewer', true), ($4, $5, 'lab_admin', true)`,
        [labId, piId, viewerId, otherLabId, otherUserId]
      );

      const loginPi = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: 'chem-e2e-pi@lims.local', password: 'ChemPass!2026', labId },
      });
      expect(loginPi.statusCode).toBe(200);
      const piCookie = loginPi.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const piCsrf = (loginPi.json() as { csrfToken?: string }).csrfToken ?? '';
      const piHeaders = { origin, cookie: piCookie, 'x-csrf-token': piCsrf };

      const loginViewer = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: 'chem-e2e-vw@lims.local', password: 'ChemPass!2026', labId },
      });
      expect(loginViewer.statusCode).toBe(200);
      const vwCookie = loginViewer.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const vwCsrf = (loginViewer.json() as { csrfToken?: string }).csrfToken ?? '';
      const vwHeaders = { origin, cookie: vwCookie, 'x-csrf-token': vwCsrf };

      const loginOther = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: 'chem-e2e-oth@lims.local', password: 'ChemPass!2026', labId: otherLabId },
      });
      expect(loginOther.statusCode).toBe(200);
      const othCookie = loginOther.cookies.map((c) => `${c.name}=${c.value}`).join('; ');

      const projId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
         VALUES ($1, 'PRJ-E2E', 'E2E Chem Project', 'Analytical Chemistry', 'active', $2) RETURNING id`,
        [labId, piId]
      )).rows[0]!.id;

      const mgLUnitId = (await env.ownerPool.query<{ id: string }>(
        `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'mg_per_L' LIMIT 1`
      )).rows[0]!.id;

      // 1-2. Create Sample via HTTP API
      const sampleRes = await app.inject({
        method: 'POST',
        url: '/samples',
        headers: piHeaders,
        payload: {
          scopeType: 'project',
          projectId: projId,
          sampleCode: 'SMP-E2E-01',
          name: 'Elma Suyu Numunesi',
          sampleType: 'extract',
        },
      });
      expect(sampleRes.statusCode, JSON.stringify(sampleRes.json())).toBe(201);
      const sampleId = sampleRes.json().sample.id as string;

      // 3. Create Sample Preparation (dilutionFactor = 5)
      const prepRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/preparations',
        headers: piHeaders,
        payload: {
          prepCode: 'PREP-E2E-01',
          sampleId,
          prepType: 'dilution',
          sampleRole: 'unknown',
          dilutionFactor: 5,
        },
      });
      expect(prepRes.statusCode).toBe(201);
      const preparationId = prepRes.json().preparation.id as string;

      // 4. Create Analytical Method
      const methodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/methods',
        headers: piHeaders,
        payload: {
          methodCode: 'HPLC-E2E-01',
          name: 'HPLC Askorbik Asit',
          technique: 'hplc',
          analyteName: 'Ascorbic Acid',
          matrixType: 'fruit_juice',
          defaultUnitId: mgLUnitId,
          registryMethodKey: 'analytical_calibration_regression',
        },
      });
      expect(methodRes.statusCode).toBe(201);
      const analyticalMethodId = methodRes.json().method.id as string;

      // 5-6. Create & Verify Calibration (weighted 1/x)
      const calRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/calibrations',
        headers: piHeaders,
        payload: {
          calibrationCode: 'CAL-E2E-01',
          analyticalMethodId,
          unitId: mgLUnitId,
          regressionType: 'weighted_1_x',
          referenceMaterialName: 'NIST SRM Ascorbic Acid',
          referenceMaterialLot: 'LOT-2026-A',
          standardsPoints: [
            { level: 'S1', concentration: 1, response: 100 },
            { level: 'S2', concentration: 5, response: 500 },
            { level: 'S3', concentration: 10, response: 1000 },
            { level: 'S4', concentration: 20, response: 2000 },
          ],
        },
      });
      expect(calRes.statusCode).toBe(201);
      const calibrationId = calRes.json().calibration.id as string;
      expect(calRes.json().calibration.slope).toBeCloseTo(100, 6);

      const verRes = await app.inject({
        method: 'POST',
        url: `/api/v1/analytical-chemistry/calibrations/${calibrationId}/verify`,
        headers: piHeaders,
        payload: { status: 'verified' },
      });
      expect(verRes.statusCode).toBe(200);
      expect(verRes.json().calibration.verificationStatus).toBe('verified');

      // 7. Create Analytical Run
      const runRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/runs',
        headers: piHeaders,
        payload: {
          runCode: 'RUN-E2E-01',
          sampleId,
          preparationId,
          analyticalMethodId,
          calibrationId,
          rawSignalValue: 800,
        },
      });
      expect(runRes.statusCode).toBe(201);
      const runId = runRes.json().run.id as string;

      // 8. Record Result (quantified from signal 800 -> measured 8 mg/L * DF 5 = 40 mg/L)
      const resCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/results',
        headers: piHeaders,
        payload: {
          runId,
          unitId: mgLUnitId,
          qcStatus: 'failed',
        },
      });
      expect(resCreate.statusCode).toBe(201);
      const resultId = resCreate.json().result.id as string;
      expect(resCreate.json().result.measuredConcentration).toBeCloseTo(8, 6);
      expect(resCreate.json().result.dilutionCorrectedConcentration).toBeCloseTo(40, 6);

      // Draft update preserves dilution factor (measured 10 * DF 5 = 50) and blocks failed QC approval
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/analytical-chemistry/results/${resultId}`,
        headers: piHeaders,
        payload: { measuredConcentration: 10 },
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json().result.dilutionCorrectedConcentration).toBeCloseTo(50, 6);

      const failedApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/analytical-chemistry/results/${resultId}/approve`,
        headers: piHeaders,
      });
      expect(failedApprove.statusCode).toBe(409);
      expect(failedApprove.json().error.code).toBe('QC_FAILED_APPROVAL_BLOCKED');

      // Update QC status to passed
      const passPatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/analytical-chemistry/results/${resultId}`,
        headers: piHeaders,
        payload: { qcStatus: 'passed' },
      });
      expect(passPatch.statusCode).toBe(200);

      // 9. Create QC Record
      const qcRecRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/qc',
        headers: piHeaders,
        payload: {
          qcCode: 'QC-E2E-01',
          analyticalMethodId,
          calibrationId,
          runId,
          qcType: 'control_chart',
          targetValue: 50,
          measuredValue: 50.2,
          lowerControlLimit: 45,
          upperControlLimit: 55,
        },
      });
      expect(qcRecRes.statusCode).toBe(201);
      expect(qcRecRes.json().qcRecord.status).toBe('passed');

      // Unauthorized viewer approval blocked (403)
      const vwApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/analytical-chemistry/results/${resultId}/approve`,
        headers: vwHeaders,
      });
      expect(vwApprove.statusCode).toBe(403);

      // 10. Concurrent approval: exactly one succeeds (200), the other is rejected (409)
      const [appA, appB] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/v1/analytical-chemistry/results/${resultId}/approve`,
          headers: piHeaders,
        }),
        app.inject({
          method: 'POST',
          url: `/api/v1/analytical-chemistry/results/${resultId}/approve`,
          headers: piHeaders,
        }),
      ]);
      const statuses = [appA.statusCode, appB.statusCode].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      // Approved result cannot be modified
      const postApprovePatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/analytical-chemistry/results/${resultId}`,
        headers: piHeaders,
        payload: { qcStatus: 'warning' },
      });
      expect(postApprovePatch.statusCode).toBe(409);

      // 11-12. Reload historical provenance via HTTP API
      const provRes = await app.inject({
        method: 'GET',
        url: `/api/v1/analytical-chemistry/results/${resultId}/provenance`,
        headers: { cookie: piCookie },
      });
      expect(provRes.statusCode).toBe(200);
      const prov = provRes.json().provenance;
      expect(prov.sampleId).toBe(sampleId);
      expect(prov.preparationId).toBe(preparationId);
      expect(prov.methodId).toBe(analyticalMethodId);
      expect(prov.calibrationId).toBe(calibrationId);
      expect(prov.runId).toBe(runId);
      expect(prov.approvalStatus).toBe('approved');
      expect(prov.qcRecords).toHaveLength(1);

      // Cross-lab read isolation across all 6 tables
      const othMethods = await app.inject({ method: 'GET', url: '/api/v1/analytical-chemistry/methods', headers: { cookie: othCookie } });
      expect(othMethods.json().methods.some((m: { id: string }) => m.id === analyticalMethodId)).toBe(false);
      const othPreps = await app.inject({ method: 'GET', url: '/api/v1/analytical-chemistry/preparations', headers: { cookie: othCookie } });
      expect(othPreps.json().preparations.some((p: { id: string }) => p.id === preparationId)).toBe(false);
      const othCals = await app.inject({ method: 'GET', url: '/api/v1/analytical-chemistry/calibrations', headers: { cookie: othCookie } });
      expect(othCals.json().calibrations.some((c: { id: string }) => c.id === calibrationId)).toBe(false);
      const othRuns = await app.inject({ method: 'GET', url: '/api/v1/analytical-chemistry/runs', headers: { cookie: othCookie } });
      expect(othRuns.json().runs.some((r: { id: string }) => r.id === runId)).toBe(false);
      const othResults = await app.inject({ method: 'GET', url: '/api/v1/analytical-chemistry/results', headers: { cookie: othCookie } });
      expect(othResults.json().results.some((r: { id: string }) => r.id === resultId)).toBe(false);
      const othQc = await app.inject({ method: 'GET', url: '/api/v1/analytical-chemistry/qc', headers: { cookie: othCookie } });
      expect(othQc.json().qcRecords).toHaveLength(0);
      const othProv = await app.inject({ method: 'GET', url: `/api/v1/analytical-chemistry/results/${resultId}/provenance`, headers: { cookie: othCookie } });
      expect(othProv.statusCode).toBe(404);

      // Module lifecycle: upgrade_required blocks writes while preserving reads
      await env.ownerPool.query(
        `UPDATE public.lab_enabled_modules SET lifecycle_status = 'upgrade_required'
         WHERE lab_id = $1 AND module_key = 'analytical_chemistry'`,
        [labId]
      );
      const upgradeBlocked = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/methods',
        headers: piHeaders,
        payload: {
          methodCode: 'HPLC-UPG-BLOCK',
          name: 'Blocked Upgrade Method',
          technique: 'hplc',
          analyteName: 'Caffeine',
        },
      });
      expect(upgradeBlocked.statusCode).toBe(409);
      expect(upgradeBlocked.json().error.code).toBe('MODULE_UPGRADE_REQUIRED');

      const readWhileUpgrade = await app.inject({
        method: 'GET',
        url: `/api/v1/analytical-chemistry/results/${resultId}/provenance`,
        headers: { cookie: piCookie },
      });
      expect(readWhileUpgrade.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('5. Y21.6.1: verifies pure TypeScript analytical calibration calculations (OLS and weighted 1/x^2)', () => {
    const points = [
      { concentration: 1, response: 102 },
      { concentration: 5, response: 498 },
      { concentration: 10, response: 1005 },
      { concentration: 20, response: 1995 },
    ];
    for (const regressionType of ['linear_ols', 'weighted_1_x2'] as const) {
      const tsRes = calculateCalibrationRegression(points, regressionType);
      expect(tsRes.slope).toBeGreaterThan(95);
      expect(tsRes.rSquared).toBeGreaterThan(0.999);
      expect(tsRes.calculatedLod).not.toBeNull();
      expect(tsRes.calculatedLoq).not.toBeNull();
    }
  });

  it('6. Y21.6.2: verifies standard_addition & internal_standard HTTP API workflow, provenance immutability across calibration versions, and unit mismatch guard', async () => {
    const app = await buildApp({ config: env.config, pool: env.appPool });
    const origin = env.config.ALLOWED_ORIGINS[0]!;
    try {
      const labRes = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active)
         VALUES ('CHEM-62', 'Chem Y21.6.2 Lab', 'Analytical Chemistry', true) RETURNING id`
      );
      const labId = labRes.rows[0]!.id;
      await env.ownerPool.query(
        `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active)
         VALUES ($1, 'analytical_chemistry', true)`,
        [labId]
      );
      await env.ownerPool.query(
        `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
         VALUES ($1, 'core_samples', 'enabled', '1.0.0'), ($1, 'analytical_chemistry', 'enabled', '1.0.0')
         ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled'`,
        [labId]
      );

      const pwHash = await hashPassword('Chem62Pass!2026');
      const piId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('chem62-pi@lims.local', 'Chem62 PI', $1, true) RETURNING id`,
        [pwHash]
      )).rows[0]!.id;
      await env.ownerPool.query(
        `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_active) VALUES ($1, $2, 'lab_admin', true)`,
        [labId, piId]
      );

      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: 'chem62-pi@lims.local', password: 'Chem62Pass!2026', labId },
      });
      expect(login.statusCode).toBe(200);
      const cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const csrf = (login.json() as { csrfToken?: string }).csrfToken ?? '';
      const headers = { origin, cookie, 'x-csrf-token': csrf };

      const projId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
         VALUES ($1, 'PRJ-62', 'Y21.6.2 Project', 'Analytical Chemistry', 'active', $2) RETURNING id`,
        [labId, piId]
      )).rows[0]!.id;
      const mgLUnitId = (await env.ownerPool.query<{ id: string }>(
        `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'mg_per_L' LIMIT 1`
      )).rows[0]!.id;
      const gLUnitId = (await env.ownerPool.query<{ id: string }>(
        `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'g_per_L' LIMIT 1`
      )).rows[0]!.id;
      const molLUnitId = (await env.ownerPool.query<{ id: string }>(
        `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'mol_per_L' LIMIT 1`
      )).rows[0]!.id;

      const sampleRes = await app.inject({
        method: 'POST',
        url: '/samples',
        headers,
        payload: { scopeType: 'project', projectId: projId, sampleCode: 'SMP-62-01', name: 'Toprak Ekstraktı', sampleType: 'extract' },
      });
      expect(sampleRes.statusCode).toBe(201);
      const sampleId = sampleRes.json().sample.id as string;

      const prepRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/preparations',
        headers,
        payload: { prepCode: 'PREP-62-01', sampleId, prepType: 'dilution', dilutionFactor: 2 },
      });
      expect(prepRes.statusCode).toBe(201);
      const prepId = prepRes.json().preparation.id as string;

      const methodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/methods',
        headers,
        payload: {
          methodCode: 'ICP-62',
          name: 'ICP-OES Cu Analizi',
          technique: 'icp_oes',
          analyteName: 'Copper',
          defaultUnitId: mgLUnitId,
          registryMethodKey: 'analytical_calibration_regression',
        },
      });
      expect(methodRes.statusCode).toBe(201);
      const methodId = methodRes.json().method.id as string;

      // 1) Standard Addition (constant volume: V0=10 mL -> Vf=50 mL, DF=2 -> C_sample = 5 * 5 * 2 = 50 mg/L)
      const saCalRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/calibrations',
        headers,
        payload: {
          calibrationCode: 'CAL-SA-V1',
          analyticalMethodId: methodId,
          unitId: mgLUnitId,
          regressionType: 'standard_addition',
          standardAdditionMode: 'constant_volume',
          sampleVolumeMl: 10,
          finalVolumeMl: 50,
          standardsPoints: [
            { level: 'SA0', concentration: 0, response: 100 },
            { level: 'SA1', concentration: 5, response: 200 },
            { level: 'SA2', concentration: 10, response: 300 },
            { level: 'SA3', concentration: 15, response: 400 },
          ],
        },
      });
      expect(saCalRes.statusCode).toBe(201);
      const saCal = saCalRes.json().calibration;
      expect(saCal.calibrationVersion).toBe(1);
      expect(saCal.calculationParameters.measuredConcentration).toBeCloseTo(5, 6);
      expect(saCal.calculationParameters.volumeCorrectionFactor).toBeCloseTo(5, 6);

      const saRunRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/runs',
        headers,
        payload: { runCode: 'RUN-SA-01', sampleId, preparationId: prepId, analyticalMethodId: methodId, calibrationId: saCal.id },
      });
      expect(saRunRes.statusCode).toBe(201);
      const saRunId = saRunRes.json().run.id as string;
      expect(saRunRes.json().run.calibrationVersion).toBe(1);

      // Incompatible dimension unit mismatch rejected (mg/L vs mol/L)
      const mismatchRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/results',
        headers,
        payload: { runId: saRunId, unitId: molLUnitId },
      });
      expect(mismatchRes.statusCode).toBe(400);
      expect(mismatchRes.json().error.code).toBe('UNIT_MISMATCH');

      // Compatible dimension unit conversion succeeds (50 mg/L -> 0.05 g/L)
      const convertedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/results',
        headers,
        payload: { runId: saRunId, unitId: gLUnitId, qcStatus: 'passed' },
      });
      expect(convertedRes.statusCode).toBe(201);
      expect(convertedRes.json().result.measuredConcentration).toBeCloseTo(0.005, 6);
      expect(convertedRes.json().result.dilutionCorrectedConcentration).toBeCloseTo(0.05, 6);
      expect(convertedRes.json().result.calculationParameters.unitConverted).toBe(true);

      const saResultRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/results',
        headers,
        payload: { runId: saRunId, unitId: mgLUnitId, qcStatus: 'passed' },
      });
      expect(saResultRes.statusCode).toBe(201);
      const saResultId = saResultRes.json().result.id as string;
      expect(saResultRes.json().result.measuredConcentration).toBeCloseTo(5, 6);
      expect(saResultRes.json().result.dilutionCorrectedConcentration).toBeCloseTo(50, 6);
      expect(saResultRes.json().result.calculationParameters.calibrationVersion).toBe(1);

      // Creating a v2 standard_addition calibration does NOT alter v1 result provenance
      const saCalV2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/calibrations',
        headers,
        payload: {
          calibrationCode: 'CAL-SA-V2',
          analyticalMethodId: methodId,
          unitId: mgLUnitId,
          regressionType: 'standard_addition',
          standardAdditionMode: 'constant_volume',
          sampleVolumeMl: 10,
          finalVolumeMl: 20,
          standardsPoints: [
            { concentration: 0, response: 200 },
            { concentration: 5, response: 300 },
            { concentration: 10, response: 400 },
          ],
        },
      });
      expect(saCalV2Res.statusCode).toBe(201);
      expect(saCalV2Res.json().calibration.calibrationVersion).toBe(2);

      const saProvAfterV2 = await app.inject({
        method: 'GET',
        url: `/api/v1/analytical-chemistry/results/${saResultId}/provenance`,
        headers: { cookie },
      });
      expect(saProvAfterV2.statusCode).toBe(200);
      expect(saProvAfterV2.json().provenance.dilutionCorrectedConcentration).toBeCloseTo(50, 6);
      expect(saProvAfterV2.json().provenance.calculationParameters.calibrationVersion).toBe(1);

      // 2) Internal Standard workflow
      const isCalRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/calibrations',
        headers,
        payload: {
          calibrationCode: 'CAL-IS-V1',
          analyticalMethodId: methodId,
          unitId: mgLUnitId,
          regressionType: 'internal_standard',
          internalStandardName: 'Yttrium-IS',
          internalStandardConcentration: 10,
          standardsPoints: [
            { concentration: 5, response: 100, internalStandardSignal: 100 },
            { concentration: 10, response: 200, internalStandardSignal: 100 },
            { concentration: 20, response: 400, internalStandardSignal: 100 },
          ],
        },
      });
      expect(isCalRes.statusCode).toBe(201);
      const isCalId = isCalRes.json().calibration.id as string;

      // Missing IS signal on run rejected
      const badIsRun = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/runs',
        headers,
        payload: { runCode: 'RUN-IS-BAD', sampleId, analyticalMethodId: methodId, calibrationId: isCalId, rawSignalValue: 300 },
      });
      expect(badIsRun.statusCode).toBe(400);
      expect(badIsRun.json().error.code).toBe('INVALID_INTERNAL_STANDARD_SIGNAL');

      const isRunRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/runs',
        headers,
        payload: {
          runCode: 'RUN-IS-01',
          sampleId,
          preparationId: prepId,
          analyticalMethodId: methodId,
          calibrationId: isCalId,
          rawSignalValue: 300,
          internalStandardSignal: 150,
          internalStandardConcentration: 10,
        },
      });
      expect(isRunRes.statusCode).toBe(201);
      expect(isRunRes.json().run.signalRatio).toBeCloseTo(2.0, 6);
      const isRunId = isRunRes.json().run.id as string;

      const isResultRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/results',
        headers,
        payload: { runId: isRunId, unitId: mgLUnitId, qcStatus: 'passed' },
      });
      expect(isResultRes.statusCode).toBe(201);
      // R = 2.0, F = 2.0 -> Q = 1.0 -> C_meas = 10 -> DF 2 -> C_sample = 20
      expect(isResultRes.json().result.measuredConcentration).toBeCloseTo(10, 6);
      expect(isResultRes.json().result.dilutionCorrectedConcentration).toBeCloseTo(20, 6);
      expect(isResultRes.json().result.calculationParameters.signalRatio).toBeCloseTo(2.0, 6);

      // 3) Pure TypeScript calculation verification for standard_addition & internal_standard
      const saPoints = [
        { concentration: 0, response: 100 },
        { concentration: 5, response: 205 },
        { concentration: 10, response: 298 },
        { concentration: 15, response: 402 },
      ];
      const tsSa = calculateStandardAddition({ points: saPoints, mode: 'constant_volume' });
      expect(tsSa.slope).toBeGreaterThan(19);
      expect(tsSa.measuredConcentration).toBeGreaterThan(4.5);

      const isPoints = [
        { concentration: 5, response: 102, internalStandardSignal: 100 },
        { concentration: 10, response: 198, internalStandardSignal: 99 },
        { concentration: 20, response: 410, internalStandardSignal: 102 },
        { concentration: 40, response: 790, internalStandardSignal: 98 },
      ];
      const tsIs = calculateInternalStandardCalibration(isPoints, 10);
      expect(tsIs.rSquared).toBeGreaterThan(0.998);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('7. Y21.6.3: verifies concurrent calibration versioning without collisions', async () => {
    const app = await buildApp({ config: env.config, pool: env.appPool });
    const origin = env.config.ALLOWED_ORIGINS[0]!;
    try {
      const labId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active)
         VALUES ('CHEM-63', 'Chem Y21.6.3 Lab', 'Analytical Chemistry', true) RETURNING id`
      )).rows[0]!.id;
      await env.ownerPool.query(
        `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active)
         VALUES ($1, 'analytical_chemistry', true)`,
        [labId]
      );
      await env.ownerPool.query(
        `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
         VALUES
           ($1, 'core_samples', 'enabled', '1.0.0'),
           ($1, 'core_datasets', 'enabled', '1.0.0'),
           ($1, 'core_analyses', 'enabled', '1.0.0'),
           ($1, 'core_quality', 'enabled', '1.0.0'),
           ($1, 'analytical_chemistry', 'enabled', '1.0.0')
         ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled'`,
        [labId]
      );

      const pwHash = await hashPassword('Chem63Pass!2026');
      const piId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('chem63-pi@lims.local', 'Chem63 PI', $1, true) RETURNING id`,
        [pwHash]
      )).rows[0]!.id;
      await env.ownerPool.query(
        `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_active) VALUES ($1, $2, 'lab_admin', true)`,
        [labId, piId]
      );

      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: 'chem63-pi@lims.local', password: 'Chem63Pass!2026', labId },
      });
      expect(login.statusCode).toBe(200);
      const cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const csrf = (login.json() as { csrfToken?: string }).csrfToken ?? '';
      const headers = { origin, cookie, 'x-csrf-token': csrf };

      const projId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
         VALUES ($1, 'PRJ-63', 'Y21.6.3 E2E Project', 'Analytical Chemistry', 'active', $2) RETURNING id`,
        [labId, piId]
      )).rows[0]!.id;

      // 1) Concurrent calibration creation -> deterministic v1 & v2, zero version collisions
      const mRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/methods',
        headers,
        payload: { methodCode: 'LC-63', name: 'LC-MS/MS Metot', technique: 'lc_ms_ms', analyteName: 'Atrazine' },
      });
      expect(mRes.statusCode).toBe(201);
      const methodId = mRes.json().method.id as string;

      const [c1, c2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/analytical-chemistry/calibrations',
          headers,
          payload: {
            calibrationCode: 'CAL-CONC-1',
            analyticalMethodId: methodId,
            regressionType: 'standard_addition',
            standardsPoints: [
              { concentration: 0, response: 100 },
              { concentration: 5, response: 200 },
              { concentration: 10, response: 300 },
            ],
          },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/analytical-chemistry/calibrations',
          headers,
          payload: {
            calibrationCode: 'CAL-CONC-2',
            analyticalMethodId: methodId,
            regressionType: 'standard_addition',
            standardsPoints: [
              { concentration: 0, response: 120 },
              { concentration: 5, response: 220 },
              { concentration: 10, response: 320 },
            ],
          },
        }),
      ]);
      expect(c1.statusCode).toBe(201);
      expect(c2.statusCode).toBe(201);
      const versions = [c1.json().calibration.calibrationVersion, c2.json().calibration.calibrationVersion].sort((a, b) => a - b);
      expect(versions).toEqual([1, 2]);
    } finally {
      await app.close();
    }
  }, 60_000);
});

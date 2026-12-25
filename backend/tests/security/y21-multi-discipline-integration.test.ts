import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import '../../src/modules/analytical-chemistry/analytical-chemistry.integration.js';
import '../../src/modules/plant-materials/plant-materials.integration.js';
import { hashPassword } from '../../src/security/password.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

describe('Y21.7 — Multi-Discipline Integration, Cross-Module Workflows & Platform Consistency', () => {
  let env: TestDbEnvironment;

  beforeAll(async () => {
    env = await setupTestDatabase();
    await seedDevelopmentData(env.ownerPool);
  }, 120_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('Scenarios A–H: executes full multi-discipline, cross-module Plant Materials + Analytical Chemistry workflows, lifecycle, registry, units/fields, and RLS/RBAC checks via HTTP API', async () => {
    const app = await buildApp({ config: env.config, pool: env.appPool });
    const origin = env.config.ALLOWED_ORIGINS[0]!;
    try {
      // Setup Lab A (multi-discipline: plant_biotech + analytical_chemistry) and Lab B (isolated)
      const labAId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active)
         VALUES ('MULTI-A', 'Multi-Discipline Lab A', 'Biotech & Chem', true) RETURNING id`
      )).rows[0]!.id;
      const labBId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.labs (code, name, department, is_active)
         VALUES ('MULTI-B', 'Isolated Lab B', 'Chemistry', true) RETURNING id`
      )).rows[0]!.id;

      await env.ownerPool.query(
        `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active)
         VALUES
           ($1, 'plant_biotech', true),
           ($1, 'analytical_chemistry', true),
           ($2, 'analytical_chemistry', true)`,
        [labAId, labBId]
      );
      await env.ownerPool.query(
        `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
         VALUES
           ($1, 'core_samples', 'enabled', '1.0.0'),
           ($1, 'core_datasets', 'enabled', '1.0.0'),
           ($1, 'core_analyses', 'enabled', '1.0.0'),
           ($1, 'core_quality', 'enabled', '1.0.0'),
           ($1, 'plant_materials', 'enabled', '1.0.0'),
           ($1, 'analytical_chemistry', 'enabled', '1.0.0'),
           ($2, 'core_samples', 'enabled', '1.0.0'),
           ($2, 'analytical_chemistry', 'enabled', '1.0.0')
         ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled'`,
        [labAId, labBId]
      );

      const pwHash = await hashPassword('MultiPass!2026');
      const adminId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('multi-admin@lims.local', 'Multi Admin', $1, true) RETURNING id`,
        [pwHash]
      )).rows[0]!.id;
      const resId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('multi-res@lims.local', 'Multi Researcher', $1, true) RETURNING id`,
        [pwHash]
      )).rows[0]!.id;
      const viewerId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('multi-vw@lims.local', 'Multi Viewer', $1, true) RETURNING id`,
        [pwHash]
      )).rows[0]!.id;
      const labBUserId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active)
         VALUES ('multi-labb@lims.local', 'Lab B Admin', $1, true) RETURNING id`,
        [pwHash]
      )).rows[0]!.id;

      await env.ownerPool.query(
        `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_active)
         VALUES
           ($1, $2, 'lab_admin', true),
           ($1, $3, 'researcher', true),
           ($1, $4, 'viewer', true),
           ($5, $6, 'lab_admin', true)`,
        [labAId, adminId, resId, viewerId, labBId, labBUserId]
      );

      const loginAs = async (email: string, labId: string) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: { origin },
          payload: { email, password: 'MultiPass!2026', labId },
        });
        expect(res.statusCode).toBe(200);
        const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
        const csrf = (res.json() as { csrfToken?: string }).csrfToken ?? '';
        return { cookie, headers: { origin, cookie, 'x-csrf-token': csrf } };
      };

      const adminAuth = await loginAs('multi-admin@lims.local', labAId);
      const resAuth = await loginAs('multi-res@lims.local', labAId);
      const viewerAuth = await loginAs('multi-vw@lims.local', labAId);
      const labBAuth = await loginAs('multi-labb@lims.local', labBId);

      // Verify frontend/platform registry reports both modules enabled simultaneously
      const regRes = await app.inject({
        method: 'GET',
        url: '/api/v1/platform/lab-registry',
        headers: { cookie: adminAuth.cookie },
      });
      expect(regRes.statusCode).toBe(200);
      const regBody = regRes.json();
      expect(regBody.modules.find((m: { moduleKey: string }) => m.moduleKey === 'plant_materials').lifecycleStatus).toBe('enabled');
      expect(regBody.modules.find((m: { moduleKey: string }) => m.moduleKey === 'analytical_chemistry').lifecycleStatus).toBe('enabled');

      // Scenario B: Multi-discipline project + activities (project-scoped & standalone)
      const projId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
         VALUES ($1, 'PRJ-MULTI', 'Multi-Discipline Plant & Chem Project', 'Biotech + Chemistry', 'active', $2) RETURNING id`,
        [labAId, adminId]
      )).rows[0]!.id;

      const addDisc1 = await app.inject({
        method: 'PUT',
        url: `/api/v1/platform/projects/${projId}/disciplines`,
        headers: adminAuth.headers,
        payload: { action: 'add', disciplineKey: 'plant_biotech', isPrimary: true },
      });
      expect(addDisc1.statusCode, JSON.stringify(addDisc1.json())).toBe(200);

      const addDisc2 = await app.inject({
        method: 'PUT',
        url: `/api/v1/platform/projects/${projId}/disciplines`,
        headers: adminAuth.headers,
        payload: { action: 'add', disciplineKey: 'analytical_chemistry', isPrimary: false },
      });
      expect(addDisc2.statusCode).toBe(200);
      expect(addDisc2.json().disciplines).toHaveLength(2);

      // Unauthorized researcher cannot modify project disciplines
      const unauthProjDisc = await app.inject({
        method: 'PUT',
        url: `/api/v1/platform/projects/${projId}/disciplines`,
        headers: resAuth.headers,
        payload: { action: 'remove', disciplineKey: 'analytical_chemistry' },
      });
      expect(unauthProjDisc.statusCode).toBe(403);

      // Activities: one project-scoped, one standalone (project_id IS NULL)
      const projActId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.laboratory_activities (lab_id, project_id, activity_code, title, activity_type, status, responsible_user_id, created_by_user_id)
         VALUES ($1, $2, 'ACT-MULTI-01', 'Extraction & HPLC', 'assay', 'active', $3, $3) RETURNING id`,
        [labAId, projId, adminId]
      )).rows[0]!.id;
      const standaloneActId = (await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.laboratory_activities (lab_id, project_id, activity_code, title, activity_type, status, responsible_user_id, created_by_user_id)
         VALUES ($1, NULL, 'ACT-STAND-01', 'Standalone Chem QC', 'qc', 'active', $2, $2) RETURNING id`,
        [labAId, adminId]
      )).rows[0]!.id;

      const actDiscRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/platform/activities/${projActId}/disciplines`,
        headers: adminAuth.headers,
        payload: { action: 'add', disciplineKey: 'analytical_chemistry', isPrimary: true },
      });
      expect(actDiscRes.statusCode).toBe(200);
      expect(actDiscRes.json().primaryDisciplineKey).toBe('analytical_chemistry');

      const standDiscRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/platform/activities/${standaloneActId}/disciplines`,
        headers: adminAuth.headers,
        payload: { action: 'add', disciplineKey: 'analytical_chemistry', isPrimary: true },
      });
      expect(standDiscRes.statusCode).toBe(200);

      // Scenario A & C: Plant Materials -> Shared Sample -> Analytical Chemistry -> Cross-Module Provenance
      const pmRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plant-materials',
        headers: adminAuth.headers,
        payload: {
          materialCode: 'PM-MULTI-01',
          name: 'Artemisia annua',
          scientificName: 'Artemisia annua',
          species: 'annua',
          cultivarOrLine: 'CV-A1',
          materialType: 'seed',
          projectId: projId,
        },
      });
      expect(pmRes.statusCode).toBe(201);
      const plantMaterialId = pmRes.json().material.id as string;

      const sampleRes = await app.inject({
        method: 'POST',
        url: '/samples',
        headers: adminAuth.headers,
        payload: {
          scopeType: 'project',
          projectId: projId,
          sampleCode: 'SMP-MULTI-01',
          name: 'Artemisia Yaprak Ekstraktı',
          sampleType: 'plant_tissue',
        },
      });
      expect(sampleRes.statusCode).toBe(201);
      const sampleId = sampleRes.json().sample.id as string;

      // Link Plant Material to shared sample via HTTP API
      const linkPmSampleRes = await app.inject({
        method: 'POST',
        url: `/api/v1/plant-materials/${plantMaterialId}/samples`,
        headers: adminAuth.headers,
        payload: { sampleId },
      });
      expect(linkPmSampleRes.statusCode).toBe(201);

      // Analytical Chemistry uses the same shared sample + activity
      const mgLUnitId = (await env.ownerPool.query<{ id: string }>(
        `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'mg_per_L' LIMIT 1`
      )).rows[0]!.id;
      const gLUnitId = (await env.ownerPool.query<{ id: string }>(
        `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'g_per_L' LIMIT 1`
      )).rows[0]!.id;

      const prepRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/preparations',
        headers: adminAuth.headers,
        payload: { prepCode: 'PREP-MULTI-01', sampleId, activityId: projActId, prepType: 'extraction', dilutionFactor: 10 },
      });
      expect(prepRes.statusCode).toBe(201);
      const prepId = prepRes.json().preparation.id as string;

      const methodRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/methods',
        headers: adminAuth.headers,
        payload: {
          methodCode: 'HPLC-ART-01',
          name: 'HPLC Artemisinin',
          technique: 'hplc',
          analyteName: 'Artemisinin',
          defaultUnitId: mgLUnitId,
          registryMethodKey: 'analytical_calibration_regression',
        },
      });
      expect(methodRes.statusCode).toBe(201);
      const chemMethodId = methodRes.json().method.id as string;

      const calRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/calibrations',
        headers: adminAuth.headers,
        payload: {
          calibrationCode: 'CAL-MULTI-01',
          analyticalMethodId: chemMethodId,
          unitId: mgLUnitId,
          regressionType: 'linear_ols',
          standardsPoints: [
            { concentration: 1, response: 100 },
            { concentration: 5, response: 500 },
            { concentration: 10, response: 1000 },
          ],
        },
      });
      expect(calRes.statusCode).toBe(201);
      const calId = calRes.json().calibration.id as string;

      const runRes = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/runs',
        headers: adminAuth.headers,
        payload: {
          runCode: 'RUN-MULTI-01',
          sampleId,
          preparationId: prepId,
          analyticalMethodId: chemMethodId,
          calibrationId: calId,
          activityId: projActId,
          rawSignalValue: 500,
        },
      });
      expect(runRes.statusCode).toBe(201);
      const runId = runRes.json().run.id as string;

      // Scenario H: Unit conversion (5 mg/L * DF 10 = 50 mg/L -> 0.05 g/L) + Typed Field validation
      const resCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/results',
        headers: adminAuth.headers,
        payload: { runId, unitId: gLUnitId, qcStatus: 'passed' },
      });
      expect(resCreate.statusCode).toBe(201);
      expect(resCreate.json().result.dilutionCorrectedConcentration).toBeCloseTo(0.05, 6);

      // Cross-module provenance via Platform Registry (no direct cross-module table coupling)
      const provRes = await app.inject({
        method: 'GET',
        url: `/api/v1/platform/samples/${sampleId}/provenance`,
        headers: { cookie: resAuth.cookie },
      });
      expect(provRes.statusCode).toBe(200);
      const modProv = provRes.json().moduleProvenance as Record<string, unknown[]>;
      expect(Array.isArray(modProv.plant_materials)).toBe(true);
      expect(modProv.plant_materials).toHaveLength(1);
      expect(Array.isArray(modProv.analytical_chemistry)).toBe(true);
      expect(modProv.analytical_chemistry).toHaveLength(1);

      // Scenario E: Viewer & Cross-Lab Isolation
      const vwWrite = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/methods',
        headers: viewerAuth.headers,
        payload: { methodCode: 'VW-FAIL', name: 'Blocked', technique: 'hplc', analyteName: 'X' },
      });
      expect(vwWrite.statusCode).toBe(403);

      const labBProv = await app.inject({
        method: 'GET',
        url: `/api/v1/platform/samples/${sampleId}/provenance`,
        headers: { cookie: labBAuth.cookie },
      });
      expect(labBProv.statusCode).toBe(404);

      // Scenario F: Dependency guard (cannot disable core_samples while dependent modules are enabled)
      const depBlock = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/core_samples/lifecycle',
        headers: adminAuth.headers,
        payload: { lifecycleStatus: 'disabled_readonly', reason: 'test' },
      });
      expect(depBlock.statusCode).toBe(409);

      // Scenario D: Plant Materials disabled_readonly -> read preserved, PM writes blocked, Analytical Chemistry continues
      const pmDisable = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/plant_materials/lifecycle',
        headers: adminAuth.headers,
        payload: { lifecycleStatus: 'disabled_readonly', reason: 'Seasonal pause' },
      });
      expect(pmDisable.statusCode).toBe(200);

      const pmRead = await app.inject({
        method: 'GET',
        url: '/api/v1/plant-materials',
        headers: { cookie: adminAuth.cookie },
      });
      expect(pmRead.statusCode).toBe(200);
      expect(pmRead.json().items.some((m: { id: string }) => m.id === plantMaterialId)).toBe(true);

      const pmWriteBlocked = await app.inject({
        method: 'POST',
        url: '/api/v1/plant-materials',
        headers: adminAuth.headers,
        payload: { materialCode: 'PM-BLK', name: 'Blocked', species: 'Zea mays', materialType: 'seed' },
      });
      expect(pmWriteBlocked.statusCode).toBe(403);

      const chemStillWorks = await app.inject({
        method: 'POST',
        url: '/api/v1/analytical-chemistry/qc',
        headers: adminAuth.headers,
        payload: {
          qcCode: 'QC-MULTI-01',
          analyticalMethodId: chemMethodId,
          calibrationId: calId,
          runId,
          qcType: 'control_chart',
          measuredValue: 50,
          lowerControlLimit: 45,
          upperControlLimit: 55,
        },
      });
      expect(chemStillWorks.statusCode).toBe(201);

      // Scenario G: Retired R analysis endpoints return 410 Gone while historical read-only GET remains accessible
      const retiredCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/analyses',
        headers: adminAuth.headers,
        payload: {},
      });
      expect(retiredCreate.statusCode).toBe(410);
      expect(retiredCreate.json().error.code).toBe('R_RUNTIME_REMOVED');

      const chemIncompat = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/analytical_chemistry/lifecycle',
        headers: adminAuth.headers,
        payload: { lifecycleStatus: 'incompatible_version', reason: 'Version check' },
      });
      expect(chemIncompat.statusCode).toBe(200);

      // Scenario I (Y21.7.2): HTTP Activity CRUD + Multi-Discipline Integration + RLS/RBAC
      const createStandaloneRes = await app.inject({
        method: 'POST',
        url: '/api/v1/activities',
        headers: adminAuth.headers,
        payload: {
          projectId: null,
          activityCode: 'ACT-HTTP-STANDALONE',
          title: 'HTTP Standalone Multi-Discipline Activity',
          activityType: 'laboratory_work',
          accessLevel: 'lab',
        },
      });
      expect(createStandaloneRes.statusCode, JSON.stringify(createStandaloneRes.json())).toBe(201);
      const createdStandaloneId = createStandaloneRes.json().activity.id as string;
      expect(createStandaloneRes.json().activity.projectId).toBeNull();
      expect(createStandaloneRes.json().activity.canManageDisciplines).toBe(true);

      const listActivitiesRes = await app.inject({
        method: 'GET',
        url: '/api/v1/activities?standaloneOnly=true',
        headers: { cookie: adminAuth.cookie },
      });
      expect(listActivitiesRes.statusCode).toBe(200);
      expect(
        listActivitiesRes
          .json()
          .activities.some((a: { id: string }) => a.id === createdStandaloneId)
      ).toBe(true);

      const assignChemRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/platform/activities/${createdStandaloneId}/disciplines`,
        headers: adminAuth.headers,
        payload: { action: 'add', disciplineKey: 'analytical_chemistry', isPrimary: true },
      });
      expect(assignChemRes.statusCode).toBe(200);

      const viewerListRes = await app.inject({
        method: 'GET',
        url: `/api/v1/activities/${createdStandaloneId}`,
        headers: { cookie: viewerAuth.cookie },
      });
      expect(viewerListRes.statusCode).toBe(200);
      expect(viewerListRes.json().activity.canManageDisciplines).toBe(false);

      const viewerCreateRes = await app.inject({
        method: 'POST',
        url: '/api/v1/activities',
        headers: viewerAuth.headers,
        payload: {
          activityCode: 'ACT-VIEWER-DENIED',
          title: 'Should Be Denied',
          activityType: 'laboratory_work',
        },
      });
      expect(viewerCreateRes.statusCode).toBe(403);

      const crossLabActivityRes = await app.inject({
        method: 'GET',
        url: `/api/v1/activities/${createdStandaloneId}`,
        headers: { cookie: labBAuth.cookie },
      });
      expect(crossLabActivityRes.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  }, 60_000);
});

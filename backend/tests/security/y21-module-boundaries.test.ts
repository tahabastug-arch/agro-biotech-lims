import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { withAuthenticatedDbContext } from '../../src/db/context.js';
import type { DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import {
  isModuleEnabledForLab,
  registerProvenanceContributor,
  registerWorkflowTemplate,
  unregisterProvenanceContributor,
} from '../../src/modules/platform/discipline-integration.js';
import {
  getAuthorizedLabRegistry,
  setAuthorizedLabDiscipline,
  setAuthorizedLabModuleLifecycle,
} from '../../src/modules/platform/platform-registry.service.js';
import {
  createAuthorizedPlantMaterial,
  getAuthorizedPlantMaterialById,
  listAuthorizedPlantMaterials,
  updateAuthorizedPlantMaterial,
} from '../../src/modules/plant-materials/plant-materials.service.js';
import {
  createWorkflow,
  getAnalysisProvenance,
  linkWorkflowRecord,
} from '../../src/modules/workflows/workflows.service.js';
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
  if (!candidatePhc) {
    throw new Error(`Failed to derive PHC for ${normalizedEmail}`);
  }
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
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-y21-2', $6)`,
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

async function expectAppError(promise: Promise<unknown>, statusCode: number, code: string): Promise<void> {
  try {
    await promise;
    expect.unreachable(`Expected AppError(${statusCode}, ${code}) but resolved`);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.statusCode).toBe(statusCode);
    expect(appErr.code).toBe(code);
  }
}

describe('Y21.2 — Backend Discipline Boundaries & Workflow Decoupling', () => {
  let env: TestDbEnvironment;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);
  }, 60_000);

  afterAll(async () => {
    unregisterProvenanceContributor('mock_analytical_chemistry');
    await env?.teardown();
  });

  it('1. verifies workflows.service.ts and workflows.types.ts have no direct plant_materials or MAIZE_IN_VITRO coupling', async () => {
    const wfServiceSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/modules/workflows/workflows.service.ts'),
      'utf8'
    );
    const wfTypesSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/modules/workflows/workflows.types.ts'),
      'utf8'
    );
    expect(wfServiceSrc).not.toContain('MAIZE_IN_VITRO_TEMPLATE_STAGES');
    expect(wfServiceSrc).not.toContain('public.plant_materials');
    expect(wfServiceSrc).not.toContain('public.seed_lots');
    expect(wfServiceSrc).not.toContain('public.in_vitro_cultures');
    expect(wfTypesSrc).not.toContain('MAIZE_IN_VITRO_TEMPLATE_STAGES');
  });

  it('2-5. enforces module boundaries for uninitialized lab, core workflows, and custom second discipline module', async () => {
    const biotechLabId = seeded.labs.genomicsLabId;
    const piSession = await createTestSession(
      env.appPool,
      seeded.users.piEmail,
      seeded.users.demoPassword,
      biotechLabId
    );
    const biotechActor = {
      userId: piSession.userId,
      labId: biotechLabId,
      role: 'lab_admin' as const,
      sessionTokenHash: piSession.tokenHash,
    };

    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_by_user_id)
       VALUES ($1, 'plant_materials', 'enabled', '1.0.0', $2)
       ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled', disabled_at = NULL`,
      [biotechLabId, piSession.userId]
    );

    const createdMat = await createAuthorizedPlantMaterial(env.appPool, biotechActor, {
      materialCode: 'PM-Y21-2-SEED',
      name: 'Zea mays B73 Reference',
      materialType: 'germplasm_accession',
    });
    const existingMaterialId = createdMat.id;

    // Create a brand new non-agro lab (Analytical Chemistry) -> plant_materials is uninitialized
    const labRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('CHEM-Y21-2', 'Analytical Chemistry Core Lab', 'Chemistry', true)
       RETURNING id`
    );
    const chemLabId = labRes.rows[0]!.id;

    // Add seeded PI user as lab_admin in chemLabId
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true)`,
      [chemLabId, piSession.userId]
    );

    // Create a project in chemLabId
    const projRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
       VALUES ($1, 'PRJ-CHEM-01', 'LC-MS Method Validation', 'Analytical Chemistry', 'active', $2)
       RETURNING id`,
      [chemLabId, piSession.userId]
    );
    const chemProjectId = projRes.rows[0]!.id;

    const chemSession = await createTestSession(
      env.appPool,
      seeded.users.piEmail,
      seeded.users.demoPassword,
      chemLabId
    );
    const chemActor = {
      userId: chemSession.userId,
      labId: chemLabId,
      role: 'lab_admin' as const,
      sessionTokenHash: chemSession.tokenHash,
    };

    // Core generic workflow succeeds without plant_materials
    const coreWf = await createWorkflow(env.appPool, chemActor, {
      projectId: chemProjectId,
      workflowCode: 'WF-CHEM-CORE-01',
      title: 'Generic Core Workflow',
      templateKey: 'custom',
    });
    expect(coreWf.stages.length).toBe(3);

    // Unknown templateKey is rejected cleanly
    await expectAppError(
      createWorkflow(env.appPool, chemActor, {
        projectId: chemProjectId,
        workflowCode: 'WF-CHEM-UNKNOWN',
        title: 'Unknown Template',
        templateKey: 'non_existent_template_key',
      }),
      400,
      'UNKNOWN_WORKFLOW_TEMPLATE'
    );

    // Uninitialized plant_materials blocks maize_in_vitro_synthetic_seed workflow template
    await expectAppError(
      createWorkflow(env.appPool, chemActor, {
        projectId: chemProjectId,
        workflowCode: 'WF-CHEM-MAIZE-BLOCKED',
        title: 'Blocked Maize Workflow',
        templateKey: 'maize_in_vitro_synthetic_seed',
      }),
      403,
      'MODULE_NOT_ENABLED'
    );

    // Uninitialized plant_materials blocks plant material creation
    await expectAppError(
      createAuthorizedPlantMaterial(env.appPool, chemActor, {
        materialCode: 'PM-CHEM-BLOCKED',
        name: 'Blocked Plant Material',
        materialType: 'germplasm_accession',
      }),
      403,
      'MODULE_NOT_ENABLED'
    );

    // Uninitialized plant_materials blocks linking plant_material to core workflow
    await expectAppError(
      linkWorkflowRecord(env.appPool, chemActor, coreWf.workflow.id, {
        entityType: 'plant_material',
        entityId: existingMaterialId,
        linkRole: 'input',
      }),
      403,
      'MODULE_NOT_ENABLED'
    );

    // Register a mock second discipline module ('analytical_chemistry') and verify extensibility
    await env.ownerPool.query(
      `INSERT INTO public.module_definitions (module_key, display_name, description, current_version, minimum_platform_version, is_core)
       VALUES ('analytical_chemistry', 'Analytical Chemistry Module', 'LC-MS workflows', '1.0.0', '1.0.0', false)
       ON CONFLICT DO NOTHING`
    );
    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_by_user_id)
       VALUES ($1, 'analytical_chemistry', 'enabled', '1.0.0', $2)`,
      [chemLabId, piSession.userId]
    );

    registerWorkflowTemplate({
      templateKey: 'lcms_method_validation',
      moduleKey: 'analytical_chemistry',
      moduleVersion: '2.1.0',
      displayName: 'LC-MS Method Validation',
      stages: [
        {
          stageOrder: 1,
          stageKey: 'calibration_curve',
          title: '1. Calibration Curve',
          description: 'Prepare calibration standards.',
          requiredRecordTypes: ['sample'],
          completionCriteria: 'R2 >= 0.999',
        },
        {
          stageOrder: 2,
          stageKey: 'statistical_qc',
          title: '2. Statistical QC',
          description: 'Run statistical QC.',
          requiredRecordTypes: ['analysis'],
          completionCriteria: 'RSD < 5%',
        },
      ],
    });

    registerProvenanceContributor({
      contributorKey: 'mock_analytical_chemistry',
      moduleKey: 'analytical_chemistry',
      collect: async ({ labId }) => {
        if (labId !== chemLabId) return null;
        return {
          moduleKey: 'analytical_chemistry',
          key: 'analyticalInstruments',
          data: [{ instrument: 'LC-MS/MS QTOF', method: 'HILIC-POS' }],
        };
      },
    });

    const chemModuleWf = await createWorkflow(env.appPool, chemActor, {
      projectId: chemProjectId,
      workflowCode: 'WF-CHEM-LCMS-01',
      title: 'LC-MS Validation Workflow',
      templateKey: 'lcms_method_validation',
    });
    expect(chemModuleWf.stages.length).toBe(2);
    expect(chemModuleWf.stages[0]?.stageKey).toBe('calibration_curve');

    const histMetaRes = await env.ownerPool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM public.research_workflow_history
       WHERE workflow_id = $1 AND event_type = 'workflow_created'`,
      [chemModuleWf.workflow.id]
    );
    expect(histMetaRes.rows[0]?.metadata).toMatchObject({
      templateKey: 'lcms_method_validation',
      moduleKey: 'analytical_chemistry',
      moduleVersion: '2.1.0',
    });
  });

  it('6-10. preserves disabled_readonly reads & provenance while blocking writes, guards quality suggestions, and handles upgrade_required', async () => {
    const biotechLabId = seeded.labs.genomicsLabId;
    const biotechSession = await createTestSession(
      env.appPool,
      seeded.users.piEmail,
      seeded.users.demoPassword,
      biotechLabId
    );
    const biotechActor = {
      userId: biotechSession.userId,
      labId: biotechLabId,
      role: 'lab_admin' as const,
      sessionTokenHash: biotechSession.tokenHash,
    };

    const projRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 LIMIT 1`,
      [biotechLabId]
    );
    const biotechProjectId = projRes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_by_user_id)
       VALUES ($1, 'plant_materials', 'enabled', '1.0.0', $2)
       ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled', disabled_at = NULL`,
      [biotechLabId, biotechSession.userId]
    );

    const matRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.plant_materials WHERE lab_id = $1 LIMIT 1`,
      [biotechLabId]
    );
    const existingMaterialId =
      matRes.rows[0]?.id ??
      (
        await createAuthorizedPlantMaterial(env.appPool, biotechActor, {
          materialCode: 'PM-Y21-2-READONLY',
          name: 'Zea mays Readonly Test',
          materialType: 'germplasm_accession',
        })
      ).id;

    // Enabled lab can create maize_in_vitro_synthetic_seed workflow and records metadata
    const maizeWf = await createWorkflow(env.appPool, biotechActor, {
      projectId: biotechProjectId,
      workflowCode: 'WF-MAIZE-Y21-2',
      title: 'Maize Workflow While Enabled',
      templateKey: 'maize_in_vitro_synthetic_seed',
    });
    expect(maizeWf.stages.length).toBe(19);

    const analysisRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.statistical_analyses WHERE lab_id = $1 LIMIT 1`,
      [biotechLabId]
    );
    const existingAnalysisId = analysisRes.rows[0]?.id;

    // Transition plant_materials to disabled_readonly in seeded lab
    await env.ownerPool.query(
      `UPDATE public.lab_enabled_modules
       SET lifecycle_status = 'disabled_readonly', disabled_at = now()
       WHERE lab_id = $1 AND module_key = 'plant_materials'`,
      [biotechLabId]
    );

    try {
      // Reads still succeed in disabled_readonly
      const list = await listAuthorizedPlantMaterials(env.appPool, biotechActor, {});
      expect(list.items.length).toBeGreaterThan(0);

      const detail = await getAuthorizedPlantMaterialById(
        env.appPool,
        biotechActor,
        existingMaterialId
      );
      expect(detail.id).toBe(existingMaterialId);

      // Writes are blocked with 403 MODULE_DISABLED
      await expectAppError(
        createAuthorizedPlantMaterial(env.appPool, biotechActor, {
          materialCode: 'PM-DISABLED-FAIL',
          name: 'Should Fail',
          materialType: 'germplasm_accession',
        }),
        403,
        'MODULE_DISABLED'
      );

      await expectAppError(
        updateAuthorizedPlantMaterial(env.appPool, biotechActor, existingMaterialId, {
          description: 'Should fail in disabled_readonly',
        }),
        403,
        'MODULE_DISABLED'
      );

      await expectAppError(
        createWorkflow(env.appPool, biotechActor, {
          projectId: biotechProjectId,
          workflowCode: 'WF-MAIZE-DISABLED',
          title: 'Should Fail',
          templateKey: 'maize_in_vitro_synthetic_seed',
        }),
        403,
        'MODULE_DISABLED'
      );

      await expectAppError(
        linkWorkflowRecord(env.appPool, biotechActor, maizeWf.workflow.id, {
          entityType: 'plant_material',
          entityId: existingMaterialId,
          linkRole: 'input',
        }),
        403,
        'MODULE_DISABLED'
      );

      // Historical provenance still works in disabled_readonly
      if (existingAnalysisId) {
        const prov = await getAnalysisProvenance(env.appPool, biotechActor, existingAnalysisId);
        expect(prov.analysis.id).toBe(existingAnalysisId);
        expect(Array.isArray(prov.plantMaterials)).toBe(true);
      }

      // isModuleEnabledForLab returns false when plant_materials is disabled_readonly (used by quality suggestions guard)
      await withAuthenticatedDbContext(
        env.appPool,
        { userId: biotechActor.userId, labId: biotechLabId, sessionTokenHash: biotechActor.sessionTokenHash },
        async (client) => {
          expect(await isModuleEnabledForLab(client, biotechLabId, 'plant_materials')).toBe(false);
        }
      );

      // Transition to upgrade_required -> 409 MODULE_UPGRADE_REQUIRED
      await env.ownerPool.query(
        `UPDATE public.lab_enabled_modules
         SET lifecycle_status = 'upgrade_required'
         WHERE lab_id = $1 AND module_key = 'plant_materials'`,
        [biotechLabId]
      );

      await expectAppError(
        createAuthorizedPlantMaterial(env.appPool, biotechActor, {
          materialCode: 'PM-UPGRADE-FAIL',
          name: 'Should Fail Upgrade Required',
          materialType: 'germplasm_accession',
        }),
        409,
        'MODULE_UPGRADE_REQUIRED'
      );

      // Transition to incompatible_version -> 409 MODULE_INCOMPATIBLE_VERSION
      await env.ownerPool.query(
        `UPDATE public.lab_enabled_modules
         SET lifecycle_status = 'incompatible_version'
         WHERE lab_id = $1 AND module_key = 'plant_materials'`,
        [biotechLabId]
      );

      await expectAppError(
        createAuthorizedPlantMaterial(env.appPool, biotechActor, {
          materialCode: 'PM-INCOMPAT-FAIL',
          name: 'Should Fail Incompatible Version',
          materialType: 'germplasm_accession',
        }),
        409,
        'MODULE_INCOMPATIBLE_VERSION'
      );

      // Cross-module templateKey overwrite is rejected
      expect(() =>
        registerWorkflowTemplate({
          templateKey: 'maize_in_vitro_synthetic_seed',
          moduleKey: 'other_module',
          moduleVersion: '1.0.0',
          displayName: 'Hijack Attempt',
          stages: [],
        })
      ).toThrow(/already registered by module "plant_materials"/);
    } finally {
      // Restore plant_materials to enabled
      await env.ownerPool.query(
        `UPDATE public.lab_enabled_modules
         SET lifecycle_status = 'enabled', disabled_at = NULL
         WHERE lab_id = $1 AND module_key = 'plant_materials'`,
        [biotechLabId]
      );
    }

    // Viewer role is still blocked even when module is enabled
    await expectAppError(
      createAuthorizedPlantMaterial(
        env.appPool,
        {
          userId: biotechSession.userId,
          labId: biotechLabId,
          role: 'viewer',
          sessionTokenHash: biotechSession.tokenHash,
        },
        {
          materialCode: 'PM-VIEWER-FAIL',
          name: 'Viewer Should Fail',
          materialType: 'germplasm_accession',
        }
      ),
      403,
      'FORBIDDEN_PLANT_MATERIAL_WRITE'
    );
  });

  it('11. enforces Y21.3 platform registry API security: unauthorized roles, core module disable guard, and discipline-before-module rules', async () => {
    const app = await buildApp({ config: env.config, pool: env.appPool });
    try {
      const unauthRes = await app.inject({ method: 'GET', url: '/platform/lab-registry' });
      expect(unauthRes.statusCode).toBe(401);

      const origin = env.config.ALLOWED_ORIGINS[0]!;
      const resLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: seeded.users.researcherEmail, password: seeded.users.demoPassword },
      });
      expect(resLogin.statusCode).toBe(200);
      const resCookies = (resLogin.headers['set-cookie'] as string[]).map((c) => c.split(';')[0]!).join('; ');
      const resCsrf = (resLogin.json() as { csrfToken?: string }).csrfToken ?? '';

      const resGetReg = await app.inject({
        method: 'GET',
        url: '/platform/lab-registry',
        headers: { origin, cookie: resCookies },
      });
      expect(resGetReg.statusCode).toBe(200);
      expect((resGetReg.json() as { labId: string; canManageModules: boolean }).labId).toBe(
        seeded.labs.genomicsLabId
      );
      expect((resGetReg.json() as { canManageModules: boolean }).canManageModules).toBe(false);

      const resPutDisc = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-disciplines/plant_biotech',
        headers: { origin, cookie: resCookies, 'x-csrf-token': resCsrf },
        payload: { isActive: true },
      });
      expect(resPutDisc.statusCode).toBe(403);

      const resPutMod = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/plant_materials/lifecycle',
        headers: { origin, cookie: resCookies, 'x-csrf-token': resCsrf },
        payload: { lifecycleStatus: 'disabled_readonly' },
      });
      expect(resPutMod.statusCode).toBe(403);

      const piLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: seeded.users.piEmail, password: seeded.users.demoPassword },
      });
      expect(piLogin.statusCode).toBe(200);
      const piCookies = (piLogin.headers['set-cookie'] as string[]).map((c) => c.split(';')[0]!).join('; ');
      const piCsrf = (piLogin.json() as { csrfToken?: string }).csrfToken ?? '';

      const badKeyRes = await app.inject({
        method: 'PUT',
        url: '/platform/lab-disciplines/INVALID!',
        headers: { origin, cookie: piCookies, 'x-csrf-token': piCsrf },
        payload: { isActive: true },
      });
      expect(badKeyRes.statusCode).toBe(400);

      const piDisableRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/core_samples/lifecycle',
        headers: { origin, cookie: piCookies, 'x-csrf-token': piCsrf },
        payload: { lifecycleStatus: 'disabled_readonly' },
      });
      expect(piDisableRes.statusCode).toBe(403);
      expect((piDisableRes.json() as { error: { code: string } }).error.code).toBe('FORBIDDEN_LAB_ADMIN');
    } finally {
      await app.close();
    }

    // Create a fresh lab with no plant_biotech discipline
    const newLabRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('Y21-3-REG', 'Registry Test Lab', 'Chemistry', true)
       RETURNING id`
    );
    const newLabId = newLabRes.rows[0]!.id;

    const piSession = await createTestSession(
      env.appPool,
      seeded.users.piEmail,
      seeded.users.demoPassword,
      seeded.labs.genomicsLabId
    );
    const resSession = await createTestSession(
      env.appPool,
      seeded.users.researcherEmail,
      seeded.users.demoPassword,
      seeded.labs.genomicsLabId
    );

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true), ($1, $3, 'researcher', false, true)`,
      [newLabId, piSession.userId, resSession.userId]
    );

    const adminNewLabSession = await createTestSession(
      env.appPool,
      seeded.users.piEmail,
      seeded.users.demoPassword,
      newLabId
    );
    const researcherNewLabSession = await createTestSession(
      env.appPool,
      seeded.users.researcherEmail,
      seeded.users.demoPassword,
      newLabId
    );

    const labAdminActor = {
      userId: adminNewLabSession.userId,
      labId: newLabId,
      role: 'lab_admin' as const,
      sessionTokenHash: adminNewLabSession.tokenHash,
    };
    const researcherActor = {
      userId: researcherNewLabSession.userId,
      labId: newLabId,
      role: 'researcher' as const,
      sessionTokenHash: researcherNewLabSession.tokenHash,
    };

    // Researcher cannot manage disciplines or modules
    const resReg = await getAuthorizedLabRegistry(env.appPool, researcherActor);
    expect(resReg.canManageModules).toBe(false);
    expect(resReg.modules.find((m) => m.moduleKey === 'plant_materials')?.lifecycleStatus).toBe('uninitialized');

    await expectAppError(
      setAuthorizedLabDiscipline(env.appPool, researcherActor, 'plant_biotech', true),
      403,
      'FORBIDDEN_LAB_ADMIN'
    );
    await expectAppError(
      setAuthorizedLabModuleLifecycle(env.appPool, researcherActor, 'plant_materials', 'enabled'),
      403,
      'FORBIDDEN_LAB_ADMIN'
    );

    // Core modules cannot be disabled even by lab_admin (both via HTTP route and service)
    const app2 = await buildApp({ config: env.config, pool: env.appPool });
    try {
      const origin = env.config.ALLOWED_ORIGINS[0]!;
      const loginRes = await app2.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: seeded.users.piEmail, password: seeded.users.demoPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      let cookies = (loginRes.headers['set-cookie'] as string[]).map((c) => c.split(';')[0]!).join('; ');
      let csrf = (loginRes.json() as { csrfToken?: string }).csrfToken ?? '';

      const switchRes = await app2.inject({
        method: 'POST',
        url: '/api/v1/auth/switch-lab',
        headers: { origin, cookie: cookies, 'x-csrf-token': csrf },
        payload: { labId: newLabId },
      });
      expect(switchRes.statusCode).toBe(200);
      if (Array.isArray(switchRes.headers['set-cookie'])) {
        cookies = switchRes.headers['set-cookie'].map((c) => c.split(';')[0]!).join('; ');
      }
      csrf = (switchRes.json() as { csrfToken?: string }).csrfToken ?? csrf;

      const coreDisableHttpRes = await app2.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/core_samples/lifecycle',
        headers: { origin, cookie: cookies, 'x-csrf-token': csrf },
        payload: { lifecycleStatus: 'disabled_readonly' },
      });
      expect(coreDisableHttpRes.statusCode).toBe(409);
      expect((coreDisableHttpRes.json() as { error: { code: string } }).error.code).toBe(
        'CORE_MODULE_CANNOT_BE_DISABLED'
      );
    } finally {
      await app2.close();
    }

    await expectAppError(
      setAuthorizedLabModuleLifecycle(env.appPool, labAdminActor, 'core_samples', 'disabled_readonly'),
      409,
      'CORE_MODULE_CANNOT_BE_DISABLED'
    );

    // Cannot enable plant_materials before compatible discipline is active
    await expectAppError(
      setAuthorizedLabModuleLifecycle(env.appPool, labAdminActor, 'plant_materials', 'enabled'),
      409,
      'MODULE_DISCIPLINE_INCOMPATIBLE'
    );

    // Enabling plant_biotech discipline does NOT auto-enable plant_materials
    const afterDisc = await setAuthorizedLabDiscipline(env.appPool, labAdminActor, 'plant_biotech', true);
    expect(afterDisc.disciplines.find((d) => d.disciplineKey === 'plant_biotech')?.isActiveInLab).toBe(true);
    expect(afterDisc.modules.find((m) => m.moduleKey === 'plant_materials')?.lifecycleStatus).toBe('uninitialized');

    // Now lab_admin can enable plant_materials and later disable it to disabled_readonly
    const afterEnable = await setAuthorizedLabModuleLifecycle(env.appPool, labAdminActor, 'plant_materials', 'enabled');
    expect(afterEnable.modules.find((m) => m.moduleKey === 'plant_materials')?.lifecycleStatus).toBe('enabled');

    const afterDisable = await setAuthorizedLabModuleLifecycle(
      env.appPool,
      labAdminActor,
      'plant_materials',
      'disabled_readonly',
      'Testing readonly transition'
    );
    expect(afterDisable.modules.find((m) => m.moduleKey === 'plant_materials')?.lifecycleStatus).toBe(
      'disabled_readonly'
    );
  });

  it('12. enforces HTTP-level cross-lab isolation for platform registry endpoints and lab-switch manipulation', async () => {
    // Create two isolated labs: Lab A (plant_biotech + plant_materials enabled) and Lab B (uninitialized)
    const labARes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('Y21-3-2-A', 'Isolated Lab A', 'Biotech', true)
       RETURNING id`
    );
    const labAId = labARes.rows[0]!.id;

    const labBRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('Y21-3-2-B', 'Isolated Lab B', 'Chemistry', true)
       RETURNING id`
    );
    const labBId = labBRes.rows[0]!.id;

    // Create dedicated User A who is lab_admin ONLY in Lab A (NOT a member of Lab B)
    const passwordHash = await hashPassword('BiotechLab!2026');
    const userARes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
       VALUES ('laba.admin.y2132@agrobiotech.local', 'Lab A Admin', $1, true, false)
       RETURNING id`,
      [passwordHash]
    );
    const userAId = userARes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', true, true)`,
      [labAId, userAId]
    );

    await env.ownerPool.query(
      `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active)
       VALUES ($1, 'plant_biotech', true)`,
      [labAId]
    );
    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
       VALUES ($1, 'plant_materials', 'enabled', '1.0.0')`,
      [labAId]
    );

    const app = await buildApp({ config: env.config, pool: env.appPool });
    try {
      const origin = env.config.ALLOWED_ORIGINS[0]!;
      const loginA = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: 'laba.admin.y2132@agrobiotech.local', password: 'BiotechLab!2026' },
      });
      expect(loginA.statusCode).toBe(200);
      const cookiesA = (loginA.headers['set-cookie'] as string[]).map((c) => c.split(';')[0]!).join('; ');
      const csrfA = (loginA.json() as { csrfToken?: string }).csrfToken ?? '';

      // 1. User A reads Lab A registry
      const getOwn = await app.inject({
        method: 'GET',
        url: '/platform/lab-registry',
        headers: { origin, cookie: cookiesA },
      });
      expect(getOwn.statusCode).toBe(200);
      const ownBody = getOwn.json() as {
        labId: string;
        modules: Array<{ moduleKey: string; lifecycleStatus: string }>;
      };
      expect(ownBody.labId).toBe(labAId);
      expect(ownBody.modules.find((m) => m.moduleKey === 'plant_materials')?.lifecycleStatus).toBe('enabled');

      // 2. Attempting to pass Lab B ID via query or header never leaks Lab B registry
      const getWithQueryAndHeader = await app.inject({
        method: 'GET',
        url: `/api/v1/platform/lab-registry?labId=${labBId}`,
        headers: { origin, cookie: cookiesA, 'x-lab-id': labBId },
      });
      expect(getWithQueryAndHeader.statusCode).toBe(200);
      expect((getWithQueryAndHeader.json() as { labId: string }).labId).toBe(labAId);

      // 3. Attempting to include Lab B ID in PUT body only affects active Lab A, never Lab B
      const putDiscWithLabB = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-disciplines/plant_biotech',
        headers: { origin, cookie: cookiesA, 'x-csrf-token': csrfA },
        payload: { isActive: true, labId: labBId },
      });
      expect(putDiscWithLabB.statusCode).toBe(200);
      expect((putDiscWithLabB.json() as { labId: string }).labId).toBe(labAId);

      const labBDisc = await env.ownerPool.query(
        `SELECT 1 FROM public.lab_disciplines WHERE lab_id = $1 AND discipline_key = 'plant_biotech'`,
        [labBId]
      );
      expect(labBDisc.rowCount).toBe(0);

      const putModWithLabB = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/plant_materials/lifecycle',
        headers: { origin, cookie: cookiesA, 'x-csrf-token': csrfA },
        payload: { lifecycleStatus: 'disabled_readonly', labId: labBId },
      });
      expect(putModWithLabB.statusCode).toBe(200);
      expect((putModWithLabB.json() as { labId: string }).labId).toBe(labAId);

      const labBMod = await env.ownerPool.query(
        `SELECT 1 FROM public.lab_enabled_modules WHERE lab_id = $1 AND module_key = 'plant_materials'`,
        [labBId]
      );
      expect(labBMod.rowCount).toBe(0);

      // 4. Attempting to switch-lab to Lab B without membership is rejected (403) and session stays on Lab A
      const switchToLabB = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/switch-lab',
        headers: { origin, cookie: cookiesA, 'x-csrf-token': csrfA },
        payload: { labId: labBId },
      });
      expect(switchToLabB.statusCode).toBe(403);

      const getAfterFailedSwitch = await app.inject({
        method: 'GET',
        url: '/platform/lab-registry',
        headers: { origin, cookie: cookiesA },
      });
      expect(getAfterFailedSwitch.statusCode).toBe(200);
      expect((getAfterFailedSwitch.json() as { labId: string }).labId).toBe(labAId);
    } finally {
      await app.close();
    }
  });
});

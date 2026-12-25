import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import '../../src/modules/plant-materials/plant-materials.integration.js';
import {
  clearQualityRecordLabelContributorsForTest,
  clearQualitySuggestionContributorsForTest,
  registerQualitySuggestionContributor,
} from '../../src/modules/platform/discipline-integration.js';
import { registerPlantMaterialsIntegration } from '../../src/modules/plant-materials/plant-materials.integration.js';
import { listAuthorizedQualitySuggestions } from '../../src/modules/quality/quality.service.js';
import { hashPassword } from '../../src/security/password.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

describe('Y22.1 — Domain-Agnostic Quality Integration & Contributor Security (PostgreSQL)', () => {
  let env: TestDbEnvironment;

  beforeAll(async () => {
    env = await setupTestDatabase();
    await seedDevelopmentData(env.ownerPool);
  }, 120_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('verifies quality suggestions via contributor across enabled/disabled_readonly/uninitialized/unregistered states, cross-lab isolation, collision guard, and quality.create/review/close permissions', async () => {
    const app = await buildApp({ config: env.config, pool: env.appPool });
    const origin = env.config.ALLOWED_ORIGINS[0]!;

    try {
      const labAId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.labs (code, name, department, is_active)
           VALUES ('Y221-QA', 'Y22.1 Quality Lab A', 'Biotech', true) RETURNING id`
        )
      ).rows[0]!.id;

      const labBId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.labs (code, name, department, is_active)
           VALUES ('Y221-QB', 'Y22.1 Quality Lab B', 'Chemistry', true) RETURNING id`
        )
      ).rows[0]!.id;

      const pwHash = await hashPassword('Y221-QualPass!123');
      const createUser = async (email: string, fullName: string, labId: string, role: string) => {
        const uid = (
          await env.ownerPool.query<{ id: string }>(
            `INSERT INTO public.users (email, full_name, password_hash, is_active)
             VALUES ($1, $2, $3, true) RETURNING id`,
            [email, fullName, pwHash]
          )
        ).rows[0]!.id;
        await env.ownerPool.query(
          `INSERT INTO public.lab_memberships (user_id, lab_id, role, is_active)
           VALUES ($1, $2, $3, true)`,
          [uid, labId, role]
        );
        return uid;
      };

      const adminAId = await createUser('y221-qadmin@lims.local', 'Q Admin A', labAId, 'lab_admin');
      await createUser('y221-qres@lims.local', 'Q Researcher A', labAId, 'researcher');
      const adminBId = await createUser('y221-qadminb@lims.local', 'Q Admin B', labBId, 'lab_admin');

      const loginAs = async (email: string, labId: string) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: { origin },
          payload: { email, password: 'Y221-QualPass!123', labId },
        });
        expect(res.statusCode).toBe(200);
        const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
        const csrf = (res.json() as { csrfToken?: string }).csrfToken ?? '';
        return { cookie, headers: { origin, cookie, 'x-csrf-token': csrf } };
      };

      const adminAuth = await loginAs('y221-qadmin@lims.local', labAId);
      const resAuth = await loginAs('y221-qres@lims.local', labAId);
      const labBAuth = await loginAs('y221-qadminb@lims.local', labBId);

      // Enable plant_biotech + plant_materials in Lab A only (Lab B stays uninitialized)
      await env.ownerPool.query(
        `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active, activated_by_user_id)
         VALUES ($1, 'plant_biotech', true, $2)`,
        [labAId, adminAId]
      );
      await env.ownerPool.query(
        `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, enabled_by_user_id)
         VALUES ($1, 'plant_materials', 'enabled', $2)`,
        [labAId, adminAId]
      );

      // Seed contaminated culture in Lab A and Lab B
      const pmAId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.plant_materials (
             lab_id, scope_type, material_code, name, species, material_type, responsible_researcher_id, created_by_user_id
           ) VALUES ($1, 'lab_unassigned', 'PM-QA-01', 'Wheat A', 'Triticum aestivum', 'germplasm_accession', $2, $2)
           RETURNING id`,
          [labAId, adminAId]
        )
      ).rows[0]!.id;
      const culAId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (
             lab_id, material_id, culture_code, media_name, culture_type, status, created_by_user_id
           ) VALUES ($1, $2, 'CUL-QA-CONTAM', 'MS0', 'callus', 'contaminated', $3)
           RETURNING id`,
          [labAId, pmAId, adminAId]
        )
      ).rows[0]!.id;

      const pmBId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.plant_materials (
             lab_id, scope_type, material_code, name, species, material_type, responsible_researcher_id, created_by_user_id
           ) VALUES ($1, 'lab_unassigned', 'PM-QB-01', 'Wheat B', 'Triticum aestivum', 'germplasm_accession', $2, $2)
           RETURNING id`,
          [labBId, adminBId]
        )
      ).rows[0]!.id;
      const culBId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (
             lab_id, material_id, culture_code, media_name, culture_type, status, created_by_user_id
           ) VALUES ($1, $2, 'CUL-QB-CONTAM', 'MS0', 'callus', 'contaminated', $3)
           RETURNING id`,
          [labBId, pmBId, adminBId]
        )
      ).rows[0]!.id;

      // 1. Enabled Lab A receives plant_materials quality suggestion via contributor (no Lab B leakage)
      const sugAEnabled = await app.inject({
        method: 'GET',
        url: '/api/v1/quality/suggestions',
        headers: { cookie: adminAuth.cookie },
      });
      expect(sugAEnabled.statusCode, sugAEnabled.body).toBe(200);
      const listA1 = sugAEnabled.json().suggestions as Array<{ sourceRecordId: string; sourceModule: string }>;
      expect(listA1.some((s) => s.sourceRecordId === culAId && s.sourceModule === 'plant_materials')).toBe(true);
      expect(listA1.some((s) => s.sourceRecordId === culBId)).toBe(false);

      // 2. Uninitialized Lab B -> core Quality works without error, returns no plant_materials suggestions
      const sugBUninit = await app.inject({
        method: 'GET',
        url: '/api/v1/quality/suggestions',
        headers: { cookie: labBAuth.cookie },
      });
      expect(sugBUninit.statusCode).toBe(200);
      expect(
        (sugBUninit.json().suggestions as Array<{ sourceModule: string }>).some(
          (s) => s.sourceModule === 'plant_materials'
        )
      ).toBe(false);

      // 3. disabled_readonly Lab A -> read behavior preserved by design
      await env.ownerPool.query(
        `UPDATE public.lab_enabled_modules SET lifecycle_status = 'disabled_readonly'
         WHERE lab_id = $1 AND module_key = 'plant_materials'`,
        [labAId]
      );
      const sugADisabledRo = await app.inject({
        method: 'GET',
        url: '/api/v1/quality/suggestions',
        headers: { cookie: adminAuth.cookie },
      });
      expect(sugADisabledRo.statusCode).toBe(200);
      expect(
        (sugADisabledRo.json().suggestions as Array<{ sourceRecordId: string }>).some(
          (s) => s.sourceRecordId === culAId
        )
      ).toBe(true);

      // 4. Quality event create / review / close permissions + label enrichment
      const createQe = await app.inject({
        method: 'POST',
        url: '/api/v1/quality/events',
        headers: resAuth.headers,
        payload: {
          eventCode: 'QE-Y221-01',
          eventType: 'contamination',
          title: 'Contaminated Culture Event',
          description: 'Detected in culture CUL-QA-CONTAM',
          severity: 'high',
          priority: 'high',
          plantMaterialId: pmAId,
          cultureId: culAId,
        },
      });
      expect(createQe.statusCode).toBe(201);
      const qeId = createQe.json().event.id as string;
      expect(createQe.json().event.plantMaterialCode).toBe('PM-QA-01');
      expect(createQe.json().event.cultureCode).toBe('CUL-QA-CONTAM');

      // Researcher cannot review (quality.review) -> 403
      const resReview = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/events/${qeId}/transition`,
        headers: resAuth.headers,
        payload: { toStatus: 'under_review', notes: 'Unauthorized review' },
      });
      expect(resReview.statusCode).toBe(403);

      // Admin can review -> 200
      const adminReview = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/events/${qeId}/transition`,
        headers: adminAuth.headers,
        payload: { toStatus: 'under_review', notes: 'Reviewed by admin' },
      });
      expect(adminReview.statusCode).toBe(200);

      // Researcher cannot close (quality.close) -> 403
      const resClose = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/events/${qeId}/transition`,
        headers: resAuth.headers,
        payload: { toStatus: 'closed', notes: 'Unauthorized close' },
      });
      expect(resClose.statusCode).toBe(403);

      // Admin can close -> 200
      const adminClose = await app.inject({
        method: 'POST',
        url: `/api/v1/quality/events/${qeId}/transition`,
        headers: adminAuth.headers,
        payload: { toStatus: 'closed', notes: 'Verified closed by admin' },
      });
      expect(adminClose.statusCode).toBe(200);
      expect(adminClose.json().event.status).toBe('closed');

      // 5. Contributor collision guard
      expect(() =>
        registerQualitySuggestionContributor({
          contributorKey: 'plant_materials_contaminated_cultures',
          moduleKey: 'other_module',
          collect: async () => [],
        })
      ).toThrow(/already registered by module "plant_materials"/);

      // 6. Without registered contributors, core quality suggestions still works cleanly
      clearQualitySuggestionContributorsForTest();
      clearQualityRecordLabelContributorsForTest();
      try {
        const noContribSug = await app.inject({
          method: 'GET',
          url: '/api/v1/quality/suggestions',
          headers: { cookie: adminAuth.cookie },
        });
        expect(noContribSug.statusCode).toBe(200);
        expect(
          (noContribSug.json().suggestions as Array<{ sourceModule: string }>).some(
            (s) => s.sourceModule === 'plant_materials'
          )
        ).toBe(false);

        const qeNoLabel = await app.inject({
          method: 'GET',
          url: `/api/v1/quality/events/${qeId}`,
          headers: { cookie: adminAuth.cookie },
        });
        expect(qeNoLabel.statusCode).toBe(200);
        expect(qeNoLabel.json().event.plantMaterialCode).toBeNull();
      } finally {
        // Restore plant_materials integration
        registerPlantMaterialsIntegration();
      }
      expect(typeof listAuthorizedQualitySuggestions).toBe('function');
    } finally {
      await app.close();
    }
  }, 60_000);
});

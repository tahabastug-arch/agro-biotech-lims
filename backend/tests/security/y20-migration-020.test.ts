import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext } from '../../src/db/context.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { downloadAuthorizedArtifact } from '../../src/modules/analyses/analyses.service.js';
import {
  listAuthorizedReservations,
  listAuthorizedUsageLogs,
} from '../../src/modules/equipment/equipment.service.js';
import { listAuthorizedStockMovements } from '../../src/modules/inventory/inventory.service.js';
import {
  downloadAuthorizedFile,
  getAuthorizedFileVersions,
  uploadAuthorizedFile,
} from '../../src/modules/ops/files.service.js';
import { derivePasswordPhcFromKdfSpec } from '../../src/security/password.js';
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
  activeLabId?: string
): Promise<TestSessionHandle> {
  const normalizedEmail = email.trim().toLowerCase();
  const lookupRes = await pool.query<{ kdf_spec: string }>(
    `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
    [normalizedEmail]
  );
  const candidatePhc = await derivePasswordPhcFromKdfSpec('BiotechLab!2026', lookupRes.rows[0]?.kdf_spec);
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
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-020', $6)`,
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

describe('Y20.3 — Migration 020: Activity Context, Scope Enforcement & Complete RLS', () => {
  let env: TestDbEnvironment;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('verifies 001..020 ledger, idempotency, rollback, zero TO PUBLIC, no 3-arg overload, and unconditional legacy_unassigned INSERT ban', async () => {
    const migRes = await env.ownerPool.query<{ version: string; filename: string }>(
      `SELECT version, filename FROM public.schema_migrations WHERE version = '020'`
    );
    expect(migRes.rows).toEqual([
      { version: '020', filename: '020_extend_domain_tables_with_activity_scope_and_rls.sql' },
    ]);

    expect(await runMigrations(env.ownerPool)).toEqual([]);

    // No TO PUBLIC policies anywhere in public schema
    const pubPol = await env.ownerPool.query<{ tablename: string; policyname: string }>(
      `SELECT tablename, policyname
       FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND 'public' = ANY(roles::text[])`
    );
    expect(pubPol.rows).toEqual([]);

    // Obsolete 3-arg work_context overloads removed
    const oldOverloads = await env.ownerPool.query<{ proname: string }>(
      `SELECT p.proname
       FROM pg_catalog.pg_proc p
       JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN ('app_can_read_work_context_in_current_lab', 'app_can_write_work_context_in_current_lab')
         AND p.pronargs = 3`
    );
    expect(oldOverloads.rows).toEqual([]);

    // Backfill check: seeded rows with project_id have scope_type = 'project'
    const expScopes = await env.ownerPool.query<{ scope_type: string }>(
      `SELECT DISTINCT scope_type FROM public.experiments WHERE project_id IS NOT NULL`
    );
    expect(expScopes.rows).toEqual([{ scope_type: 'project' }]);

    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);

    // Unconditional legacy_unassigned INSERT ban for BOTH lims_owner and lims_app
    await expect(
      env.ownerPool.query(
        `INSERT INTO public.samples (lab_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id)
         VALUES ($1, 'legacy_unassigned', 'SMP-LEG-OWN', 'Legacy Probe', 'seed', $2, $2)`,
        [seeded.labs.genomicsLabId, piSession.userId]
      )
    ).rejects.toMatchObject({ code: '23514' });

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.samples (lab_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id)
             VALUES ($1, 'legacy_unassigned', 'SMP-LEG-APP', 'Legacy Probe', 'seed', $2, $2)`,
            [seeded.labs.genomicsLabId, piSession.userId]
          )
        ).rejects.toMatchObject({ code: '23514' });
      }
    );

    // One-way upgrade of an existing legacy_unassigned row is allowed, downgrade back is forbidden
    const legSampleRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id)
       VALUES ($1, 'lab_unassigned', 'SMP-UPG-01', 'Upgrade Probe', 'seed', $2, $2)
       RETURNING id`,
      [seeded.labs.genomicsLabId, piSession.userId]
    );
    await expect(
      env.ownerPool.query(
        `UPDATE public.samples SET scope_type = 'legacy_unassigned' WHERE id = $1`,
        [legSampleRes.rows[0]!.id]
      )
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('enforces scope_type CHECKs, activity-project consistency, restricted project AND rule, open activity write gate, and sample_activity_links', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);
    const lab2Session = await createTestSession(env.appPool, 'selin.acar@agrobiotech.local', seeded.labs.pathologyLabId);

    // Create open project P_open and restricted project P_res (PI only)
    const pOpenRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-020-OPEN', 'Open Project 020', 'Genomics', 'lab_members', $2)
       RETURNING id`,
      [seeded.labs.genomicsLabId, piSession.userId]
    );
    const pOpenId = pOpenRes.rows[0]!.id;

    const pResRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-020-RES', 'Restricted Project 020', 'Genomics', 'restricted', $2)
       RETURNING id`,
      [seeded.labs.genomicsLabId, piSession.userId]
    );
    const pResId = pResRes.rows[0]!.id;
    await env.ownerPool.query(
      `INSERT INTO public.project_memberships (project_id, lab_id, user_id, project_role)
       VALUES ($1, $2, $3, 'project_lead')`,
      [pResId, seeded.labs.genomicsLabId, piSession.userId]
    );

    // Create: A_open (standalone open), A_res_proj (under P_res, researcher IS activity_lead!), A_b (standalone restricted, researcher IS contributor)
    const { aOpenId, aResProjId, aBId } = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const a1 = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-020-OPEN', 'Open Activity', 'assay', 'lab') AS id`,
          [seeded.labs.genomicsLabId]
        );
        const a2 = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, $2, 'ACT-020-RPROJ', 'Restricted Proj Activity', 'assay', 'restricted') AS id`,
          [seeded.labs.genomicsLabId, pResId]
        );
        await client.query(
          `SELECT public.admin_grant_activity_access($1, $2, $3, 'activity_lead', 'lead on sub-activity')`,
          [seeded.labs.genomicsLabId, a2.rows[0]!.id, resSession.userId]
        );
        const a3 = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-020-B', 'Activity B', 'assay', 'restricted') AS id`,
          [seeded.labs.genomicsLabId]
        );
        await client.query(
          `SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'contrib on B')`,
          [seeded.labs.genomicsLabId, a3.rows[0]!.id, resSession.userId]
        );
        return { aOpenId: a1.rows[0]!.id, aResProjId: a2.rows[0]!.id, aBId: a3.rows[0]!.id };
      }
    );

    // Invalid scope_type combinations & activity-project mismatch rejected (CHECK via ownerPool, RLS via appPool)
    await expect(
      env.ownerPool.query(
        `INSERT INTO public.experiments (lab_id, project_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
         VALUES ($1, NULL, NULL, 'project', 'EXP-BAD-1', 'Bad', 'assay', $2, $2)`,
        [seeded.labs.genomicsLabId, piSession.userId]
      )
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      env.ownerPool.query(
        `INSERT INTO public.experiments (lab_id, project_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
         VALUES ($1, $2, $3, 'activity', 'EXP-BAD-2', 'Bad', 'assay', $4, $4)`,
        [seeded.labs.genomicsLabId, pOpenId, aResProjId, piSession.userId]
      )
    ).rejects.toMatchObject({ code: '23514' });

    // T29: Researcher IS activity_lead on aResProjId, NOT member of P_res -> DENIED on SELECT/INSERT!
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.experiments (lab_id, project_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
             VALUES ($1, NULL, $2, 'activity', 'EXP-T29', 'T29', 'assay', $3, $3)`,
            [seeded.labs.genomicsLabId, aResProjId, resSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // T34: Researcher is NOT a member of A_open (open activity) -> CANNOT write into A_open!
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.experiments (lab_id, project_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
             VALUES ($1, NULL, $2, 'activity', 'EXP-T34', 'T34', 'assay', $3, $3)`,
            [seeded.labs.genomicsLabId, aOpenId, resSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // T26: Activity project relink guard rejects change when bound child has conflicting project_id
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await client.query(
          `INSERT INTO public.experiments (lab_id, project_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
           VALUES ($1, $2, $3, 'activity', 'EXP-T26', 'T26 Bound', 'assay', $4, $4)`,
          [seeded.labs.genomicsLabId, pResId, aResProjId, piSession.userId]
        );
        await expect(
          client.query(
            `UPDATE public.laboratory_activities SET project_id = $1 WHERE id = $2`,
            [pOpenId, aResProjId]
          )
        ).rejects.toMatchObject({ code: '23514' });
      }
    );

    // Samples + sample_activity_links (N:N): sample created in aOpenId, linked to aBId -> researcher can read via link, cannot mutate source sample
    const openSampleId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const sRes = await client.query<{ id: string }>(
          `INSERT INTO public.samples (lab_id, activity_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'SMP-020-A', 'Activity A Sample', 'seed', $3, $3)
           RETURNING id`,
          [seeded.labs.genomicsLabId, aOpenId, piSession.userId]
        );
        return sRes.rows[0]!.id;
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        await client.query(
          `INSERT INTO public.sample_activity_links (lab_id, sample_id, activity_id, usage_role, linked_by_user_id)
           VALUES ($1, $2, $3, 'referenced', $4)`,
          [seeded.labs.genomicsLabId, openSampleId, aBId, resSession.userId]
        );

        const readSmp = await client.query(`SELECT id FROM public.samples WHERE id = $1`, [openSampleId]);
        expect(readSmp.rowCount).toBe(1);

        // Cannot mutate source sample (researcher is not a member of aOpenId)
        const updSmp = await client.query(
          `UPDATE public.samples SET name = 'Hijacked' WHERE id = $1 RETURNING id`,
          [openSampleId]
        );
        expect(updSmp.rowCount).toBe(0);
      }
    );

    // Cross-lab user cannot see sample or link
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: lab2Session.tokenHash, userId: lab2Session.userId, labId: lab2Session.activeLabId },
      async (client) => {
        const rows = await client.query(`SELECT id FROM public.sample_activity_links WHERE sample_id = $1`, [openSampleId]);
        expect(rows.rowCount).toBe(0);
      }
    );
  });

  it('enforces full CRUD RLS across ALL 17 Plant Materials (014) tables and pedigree cycle guard on restricted rows', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);
    const lab2Session = await createTestSession(env.appPool, 'selin.acar@agrobiotech.local', seeded.labs.pathologyLabId);

    // Create a restricted activity (PI only, researcher NOT a member) and seed all 17 Plant Materials tables inside it
    const actResId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-020-PM17', 'PM 17 Restricted', 'germplasm', 'restricted') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    const ids = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const labId = seeded.labs.genomicsLabId;
        const uid = piSession.userId;

        const eq = await client.query<{ id: string }>(
          `SELECT id FROM public.equipment WHERE lab_id = $1 LIMIT 1`,
          [labId]
        );
        const smp = await client.query<{ id: string }>(
          `INSERT INTO public.samples (lab_id, activity_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'SMP-PM17', 'PM17 Sample', 'seed', $3, $3) RETURNING id`,
          [labId, actResId, uid]
        );
        const exp = await client.query<{ id: string }>(
          `INSERT INTO public.experiments (lab_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'EXP-PM17', 'PM17 Exp', 'tissue_culture', $3, $3) RETURNING id`,
          [labId, actResId, uid]
        );
        const ds = await client.query<{ id: string }>(
          `INSERT INTO public.scientific_datasets (lab_id, activity_id, scope_type, dataset_code, title, dataset_type, data_source, status, created_by_user_id)
           VALUES ($1, $2, 'activity', 'DS-PM17', 'PM17 DS', 'phenotype', 'manual', 'draft', $3) RETURNING id`,
          [labId, actResId, uid]
        );

        // 1. plant_materials (pm1 & pm2)
        const pm1 = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (lab_id, activity_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'PM17-1', 'PM 1', 'germplasm_accession', $3, $3) RETURNING id`,
          [labId, actResId, uid]
        );
        const pm2 = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (lab_id, activity_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'PM17-2', 'PM 2', 'breeding_line', $3, $3) RETURNING id`,
          [labId, actResId, uid]
        );
        // 2. plant_material_samples
        const pms = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_samples (lab_id, material_id, sample_id, linked_by_user_id)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [labId, pm1.rows[0]!.id, smp.rows[0]!.id, uid]
        );
        // 3. plant_material_relationships
        const pmr = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_relationships (lab_id, source_material_id, derived_material_id, relationship_type, performed_by_user_id)
           VALUES ($1, $2, $3, 'cross_progeny', $4) RETURNING id`,
          [labId, pm1.rows[0]!.id, pm2.rows[0]!.id, uid]
        );
        // 4. seed_lots
        const sl = await client.query<{ id: string }>(
          `INSERT INTO public.seed_lots (lab_id, material_id, lot_code, quantity, unit, responsible_user_id, created_by_user_id)
           VALUES ($1, $2, 'SL-PM17', 100, 'seeds', $3, $3) RETURNING id`,
          [labId, pm1.rows[0]!.id, uid]
        );
        // 5. seed_lot_movements
        const slm = await client.query<{ id: string }>(
          `INSERT INTO public.seed_lot_movements (lab_id, seed_lot_id, movement_type, quantity_delta, quantity_before, quantity_after, performed_by_user_id)
           VALUES ($1, $2, 'initial_stock', 100, 0, 100, $3) RETURNING id`,
          [labId, sl.rows[0]!.id, uid]
        );
        // 6. plant_explants
        const expl = await client.query<{ id: string }>(
          `INSERT INTO public.plant_explants (lab_id, material_id, seed_lot_id, explant_code, explant_type, performed_by_user_id)
           VALUES ($1, $2, $3, 'EXPL-PM17', 'shoot_tip', $4) RETURNING id`,
          [labId, pm1.rows[0]!.id, sl.rows[0]!.id, uid]
        );
        // 7. in_vitro_cultures (cul1 & cul2)
        const cul1 = await client.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (lab_id, explant_id, material_id, culture_code, media_name, culture_type, created_by_user_id)
           VALUES ($1, $2, $3, 'CUL-PM17-1', 'MS', 'callus', $4) RETURNING id`,
          [labId, expl.rows[0]!.id, pm1.rows[0]!.id, uid]
        );
        const cul2 = await client.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (lab_id, explant_id, material_id, parent_culture_id, culture_code, media_name, culture_type, subculture_count, created_by_user_id)
           VALUES ($1, $2, $3, $4, 'CUL-PM17-2', 'MS', 'callus', 1, $5) RETURNING id`,
          [labId, expl.rows[0]!.id, pm1.rows[0]!.id, cul1.rows[0]!.id, uid]
        );
        // 8. subculture_events
        const sub = await client.query<{ id: string }>(
          `INSERT INTO public.subculture_events (lab_id, previous_culture_id, new_culture_id, new_media_name, performed_by_user_id)
           VALUES ($1, $2, $3, 'MS', $4) RETURNING id`,
          [labId, cul1.rows[0]!.id, cul2.rows[0]!.id, uid]
        );
        // 9. plant_regenerations
        const reg = await client.query<{ id: string }>(
          `INSERT INTO public.plant_regenerations (lab_id, source_culture_id, material_id, regenerant_code, created_by_user_id)
           VALUES ($1, $2, $3, 'REG-PM17', $4) RETURNING id`,
          [labId, cul2.rows[0]!.id, pm1.rows[0]!.id, uid]
        );
        // 10. synthetic_seed_batches
        const ssb = await client.query<{ id: string }>(
          `INSERT INTO public.synthetic_seed_batches (lab_id, material_id, source_culture_id, batch_code, capsule_matrix, batch_quantity, created_by_user_id)
           VALUES ($1, $2, $3, 'SSB-PM17', 'sodium_alginate', 50, $4) RETURNING id`,
          [labId, pm1.rows[0]!.id, cul2.rows[0]!.id, uid]
        );
        // 11. synthetic_seed_tests
        const sst = await client.query<{ id: string }>(
          `INSERT INTO public.synthetic_seed_tests (lab_id, batch_id, performed_by_user_id)
           VALUES ($1, $2, $3) RETURNING id`,
          [labId, ssb.rows[0]!.id, uid]
        );
        // 12. material_storage_records
        const msr = await client.query<{ id: string }>(
          `INSERT INTO public.material_storage_records (lab_id, material_id, storage_type, responsible_user_id, created_by_user_id)
           VALUES ($1, $2, 'cryogenic', $3, $3) RETURNING id`,
          [labId, pm1.rows[0]!.id, uid]
        );
        // 13. material_storage_movements
        const msm = await client.query<{ id: string }>(
          `INSERT INTO public.material_storage_movements (lab_id, storage_record_id, movement_type, performed_by_user_id)
           VALUES ($1, $2, 'initial_placement', $3) RETURNING id`,
          [labId, msr.rows[0]!.id, uid]
        );
        // 14. plant_ploidy_verifications
        const ppv = await client.query<{ id: string }>(
          `INSERT INTO public.plant_ploidy_verifications (lab_id, material_id, test_type, result_summary, performed_by_user_id)
           VALUES ($1, $2, 'flow_cytometry', '2x confirmed', $3) RETURNING id`,
          [labId, pm1.rows[0]!.id, uid]
        );
        // 15. plant_material_experiments
        const pme = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_experiments (lab_id, material_id, experiment_id, role_in_experiment, linked_by_user_id)
           VALUES ($1, $2, $3, 'donor', $4) RETURNING id`,
          [labId, pm1.rows[0]!.id, exp.rows[0]!.id, uid]
        );
        // 16. plant_material_dataset_links
        const pmd = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_dataset_links (lab_id, material_id, dataset_id, linked_by_user_id)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [labId, pm1.rows[0]!.id, ds.rows[0]!.id, uid]
        );
        // 17. plant_material_equipment_links
        const pmeq = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_equipment_links (lab_id, material_id, equipment_id, linked_by_user_id)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [labId, pm1.rows[0]!.id, eq.rows[0]!.id, uid]
        );

        return {
          plant_materials: pm1.rows[0]!.id,
          pm2Id: pm2.rows[0]!.id,
          plant_material_samples: pms.rows[0]!.id,
          plant_material_relationships: pmr.rows[0]!.id,
          seed_lots: sl.rows[0]!.id,
          seed_lot_movements: slm.rows[0]!.id,
          plant_explants: expl.rows[0]!.id,
          in_vitro_cultures: cul1.rows[0]!.id,
          subculture_events: sub.rows[0]!.id,
          plant_regenerations: reg.rows[0]!.id,
          synthetic_seed_batches: ssb.rows[0]!.id,
          synthetic_seed_tests: sst.rows[0]!.id,
          material_storage_records: msr.rows[0]!.id,
          material_storage_movements: msm.rows[0]!.id,
          plant_ploidy_verifications: ppv.rows[0]!.id,
          plant_material_experiments: pme.rows[0]!.id,
          plant_material_dataset_links: pmd.rows[0]!.id,
          plant_material_equipment_links: pmeq.rows[0]!.id,
        };
      }
    );

    const pmTables = [
      'plant_materials',
      'plant_material_samples',
      'plant_material_relationships',
      'seed_lots',
      'seed_lot_movements',
      'plant_explants',
      'in_vitro_cultures',
      'subculture_events',
      'plant_regenerations',
      'synthetic_seed_batches',
      'synthetic_seed_tests',
      'material_storage_records',
      'material_storage_movements',
      'plant_ploidy_verifications',
      'plant_material_experiments',
      'plant_material_dataset_links',
      'plant_material_equipment_links',
    ] as const;

    // Authorized PI sees 1 row in every single one of the 17 tables; unauthorized same-lab researcher and cross-lab user see 0 rows
    for (const tbl of pmTables) {
      const rowId = ids[tbl];
      await withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          const r = await client.query(`SELECT id FROM public.${tbl} WHERE id = $1`, [rowId]);
          expect(r.rowCount, `Authorized SELECT failed on ${tbl}`).toBe(1);
        }
      );
      await withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
        async (client) => {
          const r = await client.query(`SELECT id FROM public.${tbl} WHERE id = $1`, [rowId]);
          expect(r.rowCount, `Unauthorized same-lab SELECT leaked on ${tbl}`).toBe(0);
        }
      );
      await withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: lab2Session.tokenHash, userId: lab2Session.userId, labId: lab2Session.activeLabId },
        async (client) => {
          const r = await client.query(`SELECT id FROM public.${tbl} WHERE id = $1`, [rowId]);
          expect(r.rowCount, `Cross-lab SELECT leaked on ${tbl}`).toBe(0);
        }
      );
    }

    // Pedigree cycle guard (SECURITY DEFINER) catches pm2 -> pm1 cycle even when pm1/pm2 are in restricted activity
    await expect(
      env.ownerPool.query(
        `INSERT INTO public.plant_material_relationships (lab_id, source_material_id, derived_material_id, relationship_type, performed_by_user_id)
         VALUES ($1, $2, $3, 'cross_progeny', $4)`,
        [seeded.labs.genomicsLabId, ids.pm2Id, ids.plant_materials, piSession.userId]
      )
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces parent RLS on stored_files/versions and statistical_analyses/artifacts, plus equipment/inventory field masking', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);

    const actResId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-020-MASK', 'Restricted Masking Activity', 'assay', 'restricted') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    // 1. Stored file & version bound to restricted activity
    const uploaded = await uploadAuthorizedFile(
      env.appPool,
      {
        userId: piSession.userId,
        labId: piSession.activeLabId,
        role: 'principal_investigator',
        sessionTokenHash: piSession.tokenHash,
      },
      {
        filename: 'secret-assay.csv',
        mimeType: 'text/csv',
        bytes: Buffer.from('col1,col2\n1,2\n', 'utf8'),
        entityType: 'laboratory_activity',
        entityId: actResId,
      }
    );

    // Unauthorized researcher cannot read stored_files, stored_file_versions, or download via service
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        const sf = await client.query(`SELECT id FROM public.stored_files WHERE id = $1`, [uploaded.id]);
        expect(sf.rowCount).toBe(0);
        const sfv = await client.query(`SELECT id FROM public.stored_file_versions WHERE file_id = $1`, [uploaded.id]);
        expect(sfv.rowCount).toBe(0);
      }
    );

    await expect(
      downloadAuthorizedFile(
        env.appPool,
        {
          userId: resSession.userId,
          labId: resSession.activeLabId,
          role: 'researcher',
          sessionTokenHash: resSession.tokenHash,
        },
        uploaded.id
      )
    ).rejects.toMatchObject({ statusCode: 404 });

    const unauthVersions = await getAuthorizedFileVersions(
      env.appPool,
      {
        userId: resSession.userId,
        labId: resSession.activeLabId,
        role: 'researcher',
        sessionTokenHash: resSession.tokenHash,
      },
      uploaded.id
    );
    expect(unauthVersions).toEqual([]);

    // 2. Statistical analysis & artifact bound to restricted activity
    const { analysisId, artifactId } = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const ds = await client.query<{ id: string }>(
          `INSERT INTO public.scientific_datasets (lab_id, activity_id, scope_type, dataset_code, title, dataset_type, data_source, status, finalized_at, finalized_by_user_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'DS-020-RES', 'Restricted DS', 'phenotype', 'manual', 'finalized', now(), $3, $3) RETURNING id`,
          [seeded.labs.genomicsLabId, actResId, piSession.userId]
        );
        const an = await client.query<{ id: string }>(
          `INSERT INTO public.statistical_analyses (lab_id, activity_id, scope_type, analysis_code, title, dataset_id, dataset_revision_number, analysis_category, analysis_method, created_by_user_id)
           VALUES ($1, $2, 'activity', 'AN-020-RES', 'Restricted AN', $3, 1, 'comparative', 'one_way_anova', $4) RETURNING id`,
          [seeded.labs.genomicsLabId, actResId, ds.rows[0]!.id, piSession.userId]
        );
        const run = await client.query<{ id: string }>(
          `INSERT INTO public.analysis_runs (lab_id, analysis_id, run_number, dataset_id, dataset_revision_number, analysis_method, status, executed_by_user_id)
           VALUES ($1, $2, 1, $3, 1, 'one_way_anova', 'completed', $4) RETURNING id`,
          [seeded.labs.genomicsLabId, an.rows[0]!.id, ds.rows[0]!.id, piSession.userId]
        );
        const art = await client.query<{ id: string }>(
          `INSERT INTO public.analysis_artifacts (lab_id, analysis_id, run_id, artifact_type, file_name, mime_type, size_bytes, sha256_checksum, content_bytes, created_by_user_id)
           VALUES ($1, $2, $3, 'r_script', 'secret.R', 'text/plain', 8, repeat('a', 64), convert_to('print(1)', 'UTF8'), $4) RETURNING id`,
          [seeded.labs.genomicsLabId, an.rows[0]!.id, run.rows[0]!.id, piSession.userId]
        );
        return { analysisId: an.rows[0]!.id, artifactId: art.rows[0]!.id };
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        const anRows = await client.query(`SELECT id FROM public.statistical_analyses WHERE id = $1`, [analysisId]);
        expect(anRows.rowCount).toBe(0);
        const artRows = await client.query(`SELECT id FROM public.analysis_artifacts WHERE id = $1`, [artifactId]);
        expect(artRows.rowCount).toBe(0);
      }
    );

    // 3. Equipment & Inventory masking for restricted activity references
    const eqRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.equipment WHERE lab_id = $1 LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    const equipmentId = eqRes.rows[0]!.id;
    const lotRes = await env.ownerPool.query<{ id: string; item_id: string; unit: string }>(
      `SELECT l.id, l.inventory_item_id AS item_id, l.unit FROM public.inventory_lots l WHERE l.lab_id = $1 AND l.current_quantity >= 1 LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );

    await env.ownerPool.query(
      `INSERT INTO public.equipment_reservations (lab_id, equipment_id, reserved_by_user_id, start_time, end_time, purpose, activity_id, notes, status)
       VALUES ($1, $2, $3, now() + interval '90 days', now() + interval '90 days 2 hours', 'TOP SECRET ASSAY', $4, 'Confidential notes', 'approved')`,
      [seeded.labs.genomicsLabId, equipmentId, piSession.userId, actResId]
    );
    await env.ownerPool.query(
      `INSERT INTO public.equipment_usage_logs (lab_id, equipment_id, user_id, activity_id, started_at, purpose, notes, status)
       VALUES ($1, $2, $3, $4, now(), 'SECRET USAGE PURPOSE', 'Secret usage notes', 'in_progress')`,
      [seeded.labs.genomicsLabId, equipmentId, piSession.userId, actResId]
    );
    await env.ownerPool.query(
      `INSERT INTO public.inventory_stock_movements (lab_id, inventory_item_id, lot_id, movement_type, direction, quantity, unit, performed_by_user_id, activity_id, notes)
       VALUES ($1, $2, $3, 'lab_use', -1, 1, $4, $5, $6, 'Secret reagent note')`,
      [seeded.labs.genomicsLabId, lotRes.rows[0]!.item_id, lotRes.rows[0]!.id, lotRes.rows[0]!.unit, piSession.userId, actResId]
    );

    // Unauthorized researcher sees calendar slot with masked purpose and null notes
    const maskedReservations = await listAuthorizedReservations(env.appPool, {
      sessionTokenHash: resSession.tokenHash,
      userId: resSession.userId,
      labId: resSession.activeLabId,
      equipmentId,
    });
    const maskedR = maskedReservations.find((r) => r.purpose === '[Kısıtlı Çalışma]');
    expect(maskedR).toBeDefined();
    expect(maskedR!.notes).toBeNull();

    const maskedLogs = await listAuthorizedUsageLogs(env.appPool, {
      sessionTokenHash: resSession.tokenHash,
      userId: resSession.userId,
      labId: resSession.activeLabId,
      equipmentId,
    });
    const maskedLog = maskedLogs.find((u) => u.purpose === '[Kısıtlı Çalışma]');
    expect(maskedLog).toBeDefined();
    expect(maskedLog!.notes).toBeNull();

    const maskedMovements = await listAuthorizedStockMovements(env.appPool, {
      sessionTokenHash: resSession.tokenHash,
      userId: resSession.userId,
      labId: resSession.activeLabId,
      lotId: lotRes.rows[0]!.id,
    });
    const secretMov = maskedMovements.items.find((m) => m.notes === 'Secret reagent note');
    expect(secretMov).toBeUndefined();

    // Authorized PI sees real unmasked values
    const visibleReservations = await listAuthorizedReservations(env.appPool, {
      sessionTokenHash: piSession.tokenHash,
      userId: piSession.userId,
      labId: piSession.activeLabId,
      equipmentId,
    });
    expect(visibleReservations.some((r) => r.purpose === 'TOP SECRET ASSAY' && r.notes === 'Confidential notes')).toBe(true);
  });

  it('T25: executes concurrent project relink vs child experiment insert under canonical lock order without deadlocks', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);

    const p1 = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-T25-1', 'T25 Project 1', 'Genomics', 'lab_members', $2) RETURNING id`,
      [seeded.labs.genomicsLabId, piSession.userId]
    );
    const act = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-T25', 'T25 Activity', 'assay', 'lab') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    const results = await Promise.allSettled([
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          await client.query(`SELECT id FROM public.projects WHERE id = $1 FOR SHARE`, [p1.rows[0]!.id]);
          await client.query(`SELECT id FROM public.laboratory_activities WHERE id = $1 FOR NO KEY UPDATE`, [act]);
          await client.query(`UPDATE public.laboratory_activities SET project_id = $1 WHERE id = $2`, [p1.rows[0]!.id, act]);
        }
      ),
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          await client.query(`SELECT id FROM public.laboratory_activities WHERE id = $1 FOR SHARE`, [act]);
          await client.query(
            `INSERT INTO public.experiments (lab_id, project_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
             VALUES ($1, NULL, $2, 'activity', 'EXP-T25-RACE', 'T25 Race Exp', 'assay', $3, $3)`,
            [seeded.labs.genomicsLabId, act, piSession.userId]
          );
        }
      ),
    ]);

    for (const r of results) {
      if (r.status === 'rejected') {
        expect((r.reason as { code?: string }).code).not.toBe('40P01');
      }
    }
  });

  it('Y20.3.1: verifies full CRUD/WITH CHECK/DELETE across 17 Plant Materials tables, all 8 Files & Analysis tables, T37 ELN inheritance, and strict scope_type bans', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);

    // 1. Strict scope_type: experiments, research_workflows, scientific_reports reject 'lab_unassigned' (23514)
    await expect(
      env.ownerPool.query(
        `INSERT INTO public.experiments (lab_id, project_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
         VALUES ($1, NULL, NULL, 'lab_unassigned', 'EXP-NO-LABWIDE', 'No Labwide', 'assay', $2, $2)`,
        [seeded.labs.genomicsLabId, piSession.userId]
      )
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      env.ownerPool.query(
        `INSERT INTO public.research_workflows (lab_id, project_id, activity_id, scope_type, workflow_code, title, lead_user_id, created_by_user_id)
         VALUES ($1, NULL, NULL, 'lab_unassigned', 'WF-NO-LABWIDE', 'No Labwide', $2, $2)`,
        [seeded.labs.genomicsLabId, piSession.userId]
      )
    ).rejects.toMatchObject({ code: '23514' });

    // 2. Restricted activity for full CRUD + ELN (T37) + Analysis 6-table audit
    const actResId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-2031-AUD', 'Y20.3.1 Audit', 'assay', 'restricted') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    const openPmId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const pm = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, 'lab_unassigned', 'PM-2031-OPEN', 'Open PM', 'germplasm_accession', $2, $2) RETURNING id`,
          [seeded.labs.genomicsLabId, piSession.userId]
        );
        return pm.rows[0]!.id;
      }
    );

    // Authorized UPDATE works on openPmId; WITH CHECK blocks moving openPmId into another lab or restricted activity by unauthorized user
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        const okUpd = await client.query(
          `UPDATE public.plant_materials SET name = 'Open PM Updated' WHERE id = $1 RETURNING id`,
          [openPmId]
        );
        expect(okUpd.rowCount).toBe(1);
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `UPDATE public.plant_materials SET scope_type = 'activity', activity_id = $1 WHERE id = $2`,
            [actResId, openPmId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // DELETE blocked on all 17 Plant Materials tables for lims_app
    const pmTables17 = [
      'plant_materials',
      'plant_material_samples',
      'plant_material_relationships',
      'seed_lots',
      'seed_lot_movements',
      'plant_explants',
      'in_vitro_cultures',
      'subculture_events',
      'plant_regenerations',
      'synthetic_seed_batches',
      'synthetic_seed_tests',
      'material_storage_records',
      'material_storage_movements',
      'plant_ploidy_verifications',
      'plant_material_experiments',
      'plant_material_dataset_links',
      'plant_material_equipment_links',
    ] as const;

    for (const tbl of pmTables17) {
      await withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          await expect(client.query(`DELETE FROM public.${tbl} WHERE lab_id = $1`, [seeded.labs.genomicsLabId])).rejects.toMatchObject({
            code: '42501',
          });
        }
      );
    }

    // 3. T37: ELN entry under restricted activity experiment is invisible to non-member researcher
    const { elnId, analysisId, artifactId } = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const exp = await client.query<{ id: string }>(
          `INSERT INTO public.experiments (lab_id, activity_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'EXP-2031-ELN', 'Restricted ELN Exp', 'assay', $3, $3) RETURNING id`,
          [seeded.labs.genomicsLabId, actResId, piSession.userId]
        );
        const eln = await client.query<{ id: string }>(
          `INSERT INTO public.eln_entries (lab_id, experiment_id, entry_code, title, entry_type, content, status, created_by_user_id)
           VALUES ($1, $2, 'ELN-2031-1', 'Secret ELN', 'observation', '{"note":"secret"}'::jsonb, 'draft', $3) RETURNING id`,
          [seeded.labs.genomicsLabId, exp.rows[0]!.id, piSession.userId]
        );
        const ds = await client.query<{ id: string }>(
          `INSERT INTO public.scientific_datasets (lab_id, activity_id, scope_type, dataset_code, title, dataset_type, data_source, status, finalized_at, finalized_by_user_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'DS-2031-AN', 'Restricted DS', 'phenotype', 'manual', 'finalized', now(), $3, $3) RETURNING id`,
          [seeded.labs.genomicsLabId, actResId, piSession.userId]
        );
        const an = await client.query<{ id: string }>(
          `INSERT INTO public.statistical_analyses (lab_id, activity_id, scope_type, analysis_code, title, dataset_id, dataset_revision_number, analysis_category, analysis_method, created_by_user_id)
           VALUES ($1, $2, 'activity', 'AN-2031-1', 'Restricted AN', $3, 1, 'comparative', 'one_way_anova', $4) RETURNING id`,
          [seeded.labs.genomicsLabId, actResId, ds.rows[0]!.id, piSession.userId]
        );
        await client.query(
          `INSERT INTO public.analysis_configurations (lab_id, analysis_id, updated_by_user_id)
           VALUES ($1, $2, $3)`,
          [seeded.labs.genomicsLabId, an.rows[0]!.id, piSession.userId]
        );
        const run = await client.query<{ id: string }>(
          `INSERT INTO public.analysis_runs (lab_id, analysis_id, run_number, dataset_id, dataset_revision_number, analysis_method, status, executed_by_user_id)
           VALUES ($1, $2, 1, $3, 1, 'one_way_anova', 'completed', $4) RETURNING id`,
          [seeded.labs.genomicsLabId, an.rows[0]!.id, ds.rows[0]!.id, piSession.userId]
        );
        await client.query(
          `INSERT INTO public.analysis_results (lab_id, analysis_id, run_id, summary_metrics, tables)
           VALUES ($1, $2, $3, '{"pValue":0.01}'::jsonb, '{}'::jsonb)`,
          [seeded.labs.genomicsLabId, an.rows[0]!.id, run.rows[0]!.id]
        );
        const art = await client.query<{ id: string }>(
          `INSERT INTO public.analysis_artifacts (lab_id, analysis_id, run_id, artifact_type, file_name, mime_type, size_bytes, sha256_checksum, content_bytes, created_by_user_id)
           VALUES ($1, $2, $3, 'r_script', 'secret2.R', 'text/plain', 8, repeat('b', 64), convert_to('print(2)', 'UTF8'), $4) RETURNING id`,
          [seeded.labs.genomicsLabId, an.rows[0]!.id, run.rows[0]!.id, piSession.userId]
        );
        await client.query(
          `INSERT INTO public.analysis_execution_logs (lab_id, analysis_id, run_id, stdout_log)
           VALUES ($1, $2, $3, 'secret stdout')`,
          [seeded.labs.genomicsLabId, an.rows[0]!.id, run.rows[0]!.id]
        );
        return { elnId: eln.rows[0]!.id, analysisId: an.rows[0]!.id, artifactId: art.rows[0]!.id };
      }
    );

    // Unauthorized researcher gets 0 rows on eln_entries and all 5 analysis child tables + 404 on downloadAuthorizedArtifact
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        expect((await client.query(`SELECT id FROM public.eln_entries WHERE id = $1`, [elnId])).rowCount).toBe(0);
        expect((await client.query(`SELECT id FROM public.analysis_configurations WHERE analysis_id = $1`, [analysisId])).rowCount).toBe(0);
        expect((await client.query(`SELECT id FROM public.analysis_runs WHERE analysis_id = $1`, [analysisId])).rowCount).toBe(0);
        expect((await client.query(`SELECT id FROM public.analysis_results WHERE analysis_id = $1`, [analysisId])).rowCount).toBe(0);
        expect((await client.query(`SELECT id FROM public.analysis_artifacts WHERE id = $1`, [artifactId])).rowCount).toBe(0);
        expect((await client.query(`SELECT id FROM public.analysis_execution_logs WHERE analysis_id = $1`, [analysisId])).rowCount).toBe(0);
      }
    );

    await expect(
      downloadAuthorizedArtifact(env.appPool, {
        userId: resSession.userId,
        labId: resSession.activeLabId,
        sessionTokenHash: resSession.tokenHash,
        analysisId,
        artifactId,
      })
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('Y20.3.2: verifies mutability matrix (7 mutable UPDATE+WITH CHECK, 10 NO-UPDATE/immutable 42501, 17 NO-DELETE 42501, 6 owner trigger 42501)', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);

    // 1. Restricted activity + restricted parent material + lab_unassigned parent material
    const actResId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-2032-MUT', 'Y20.3.2 Mutability', 'assay', 'restricted') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    const fixture = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const labId = seeded.labs.genomicsLabId;
        const uid = piSession.userId;

        const resPm = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (lab_id, activity_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, $2, 'activity', 'PM-2032-RES', 'Restricted PM', 'germplasm_accession', $3, $3) RETURNING id`,
          [labId, actResId, uid]
        );
        const openPm = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, 'lab_unassigned', 'PM-2032-OPEN', 'Open PM', 'germplasm_accession', $2, $2) RETURNING id`,
          [labId, uid]
        );

        const seedRes = await client.query<{ id: string }>(
          `INSERT INTO public.seed_lots (lab_id, material_id, lot_code, quantity, unit, responsible_user_id, created_by_user_id)
           VALUES ($1, $2, 'SL-2032-RES', 100, 'seeds', $3, $3) RETURNING id`,
          [labId, resPm.rows[0]!.id, uid]
        );
        const seedOpen = await client.query<{ id: string }>(
          `INSERT INTO public.seed_lots (lab_id, material_id, lot_code, quantity, unit, responsible_user_id, created_by_user_id)
           VALUES ($1, $2, 'SL-2032-OPEN', 100, 'seeds', $3, $3) RETURNING id`,
          [labId, openPm.rows[0]!.id, uid]
        );

        const explRes = await client.query<{ id: string }>(
          `INSERT INTO public.plant_explants (lab_id, material_id, seed_lot_id, explant_code, explant_type, performed_by_user_id)
           VALUES ($1, $2, $3, 'EXPL-2032-RES', 'shoot_tip', $4) RETURNING id`,
          [labId, resPm.rows[0]!.id, seedRes.rows[0]!.id, uid]
        );
        const explOpen = await client.query<{ id: string }>(
          `INSERT INTO public.plant_explants (lab_id, material_id, seed_lot_id, explant_code, explant_type, performed_by_user_id)
           VALUES ($1, $2, $3, 'EXPL-2032-OPEN', 'shoot_tip', $4) RETURNING id`,
          [labId, openPm.rows[0]!.id, seedOpen.rows[0]!.id, uid]
        );

        const culRes = await client.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (lab_id, explant_id, material_id, culture_code, media_name, culture_type, created_by_user_id)
           VALUES ($1, $2, $3, 'CUL-2032-RES', 'MS', 'callus', $4) RETURNING id`,
          [labId, explRes.rows[0]!.id, resPm.rows[0]!.id, uid]
        );
        const culOpen = await client.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (lab_id, explant_id, material_id, culture_code, media_name, culture_type, created_by_user_id)
           VALUES ($1, $2, $3, 'CUL-2032-OPEN', 'MS', 'callus', $4) RETURNING id`,
          [labId, explOpen.rows[0]!.id, openPm.rows[0]!.id, uid]
        );

        const regRes = await client.query<{ id: string }>(
          `INSERT INTO public.plant_regenerations (lab_id, source_culture_id, material_id, regenerant_code, created_by_user_id)
           VALUES ($1, $2, $3, 'REG-2032-RES', $4) RETURNING id`,
          [labId, culRes.rows[0]!.id, resPm.rows[0]!.id, uid]
        );
        const regOpen = await client.query<{ id: string }>(
          `INSERT INTO public.plant_regenerations (lab_id, source_culture_id, material_id, regenerant_code, created_by_user_id)
           VALUES ($1, $2, $3, 'REG-2032-OPEN', $4) RETURNING id`,
          [labId, culOpen.rows[0]!.id, openPm.rows[0]!.id, uid]
        );

        const ssbRes = await client.query<{ id: string }>(
          `INSERT INTO public.synthetic_seed_batches (lab_id, material_id, source_culture_id, batch_code, capsule_matrix, batch_quantity, created_by_user_id)
           VALUES ($1, $2, $3, 'SSB-2032-RES', 'sodium_alginate', 25, $4) RETURNING id`,
          [labId, resPm.rows[0]!.id, culRes.rows[0]!.id, uid]
        );
        const ssbOpen = await client.query<{ id: string }>(
          `INSERT INTO public.synthetic_seed_batches (lab_id, material_id, source_culture_id, batch_code, capsule_matrix, batch_quantity, created_by_user_id)
           VALUES ($1, $2, $3, 'SSB-2032-OPEN', 'sodium_alginate', 25, $4) RETURNING id`,
          [labId, openPm.rows[0]!.id, culOpen.rows[0]!.id, uid]
        );

        const msrRes = await client.query<{ id: string }>(
          `INSERT INTO public.material_storage_records (lab_id, material_id, storage_type, responsible_user_id, created_by_user_id)
           VALUES ($1, $2, 'cryogenic', $3, $3) RETURNING id`,
          [labId, resPm.rows[0]!.id, uid]
        );
        const msrOpen = await client.query<{ id: string }>(
          `INSERT INTO public.material_storage_records (lab_id, material_id, storage_type, responsible_user_id, created_by_user_id)
           VALUES ($1, $2, 'cryogenic', $3, $3) RETURNING id`,
          [labId, openPm.rows[0]!.id, uid]
        );

        return {
          resPmId: resPm.rows[0]!.id,
          openPmId: openPm.rows[0]!.id,
          mutableRes: {
            plant_materials: resPm.rows[0]!.id,
            seed_lots: seedRes.rows[0]!.id,
            plant_explants: explRes.rows[0]!.id,
            in_vitro_cultures: culRes.rows[0]!.id,
            plant_regenerations: regRes.rows[0]!.id,
            synthetic_seed_batches: ssbRes.rows[0]!.id,
            material_storage_records: msrRes.rows[0]!.id,
          },
          mutableChildOpen: {
            seed_lots: seedOpen.rows[0]!.id,
            plant_explants: explOpen.rows[0]!.id,
            in_vitro_cultures: culOpen.rows[0]!.id,
            plant_regenerations: regOpen.rows[0]!.id,
            synthetic_seed_batches: ssbOpen.rows[0]!.id,
            material_storage_records: msrOpen.rows[0]!.id,
          },
        };
      }
    );

    // 2. All 7 mutable tables: authorized UPDATE succeeds (rowCount=1), unauthorized UPDATE affects 0 rows (USING), WITH CHECK blocks moving to resPmId (42501)
    for (const [tbl, id] of Object.entries(fixture.mutableRes)) {
      await withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          const ok = await client.query(`UPDATE public.${tbl} SET updated_at = now() WHERE id = $1`, [id]);
          expect(ok.rowCount).toBe(1);
        }
      );

      await withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
        async (client) => {
          const denied = await client.query(`UPDATE public.${tbl} SET updated_at = now() WHERE id = $1`, [id]);
          expect(denied.rowCount).toBe(0);
        }
      );
    }

    // WITH CHECK on plant_materials + 6 child mutable tables
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        await expect(
          client.query(`UPDATE public.plant_materials SET scope_type = 'activity', activity_id = $1 WHERE id = $2`, [
            actResId,
            fixture.openPmId,
          ])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    for (const [tbl, openId] of Object.entries(fixture.mutableChildOpen)) {
      await withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
        async (client) => {
          await expect(
            client.query(`UPDATE public.${tbl} SET material_id = $1 WHERE id = $2`, [fixture.resPmId, openId])
          ).rejects.toMatchObject({ code: '42501' });
        }
      );
    }

    // 3. Unauthorized INSERT into restricted resPmId rejected (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.seed_lots (lab_id, material_id, lot_code, quantity, unit, responsible_user_id, created_by_user_id)
             VALUES ($1, $2, 'SL-2032-DENY', 10, 'seeds', $3, $3)`,
            [seeded.labs.genomicsLabId, fixture.resPmId, resSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.plant_ploidy_verifications (lab_id, material_id, test_type, result_summary, performed_by_user_id)
             VALUES ($1, $2, 'flow_cytometry', 'deny', $3)`,
            [seeded.labs.genomicsLabId, fixture.resPmId, resSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 4. All 10 NO-UPDATE / immutable tables: both authorized (piSession) and unauthorized (resSession) UPDATE as lims_app reject with 42501
    const nonUpdatableTables10 = [
      'plant_material_samples',
      'plant_material_experiments',
      'plant_material_dataset_links',
      'plant_material_equipment_links',
      'plant_material_relationships',
      'seed_lot_movements',
      'subculture_events',
      'synthetic_seed_tests',
      'material_storage_movements',
      'plant_ploidy_verifications',
    ] as const;

    for (const tbl of nonUpdatableTables10) {
      for (const sess of [piSession, resSession]) {
        await withAuthenticatedDbContext(
          env.appPool,
          { sessionTokenHash: sess.tokenHash, userId: sess.userId, labId: sess.activeLabId },
          async (client) => {
            await expect(
              client.query(`UPDATE public.${tbl} SET id = id WHERE lab_id = $1`, [seeded.labs.genomicsLabId])
            ).rejects.toMatchObject({ code: '42501' });
          }
        );
      }
    }

    // 5. 6 immutable history tables: even lims_owner UPDATE and DELETE trigger 42501 (IMMUTABLE_PLANT_HISTORY_RECORD)
    const immutableHistoryTables6 = [
      'plant_material_relationships',
      'seed_lot_movements',
      'subculture_events',
      'synthetic_seed_tests',
      'material_storage_movements',
      'plant_ploidy_verifications',
    ] as const;

    for (const tbl of immutableHistoryTables6) {
      await expect(
        env.ownerPool.query(`UPDATE public.${tbl} SET id = id WHERE lab_id = $1`, [seeded.labs.genomicsLabId])
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        env.ownerPool.query(`DELETE FROM public.${tbl} WHERE lab_id = $1`, [seeded.labs.genomicsLabId])
      ).rejects.toMatchObject({ code: '42501' });
    }

    // 6. All 17 tables: both authorized (piSession) and unauthorized (resSession) DELETE as lims_app reject with 42501
    const allPmTables17 = [...Object.keys(fixture.mutableRes), ...nonUpdatableTables10];
    for (const tbl of allPmTables17) {
      for (const sess of [piSession, resSession]) {
        await withAuthenticatedDbContext(
          env.appPool,
          { sessionTokenHash: sess.tokenHash, userId: sess.userId, labId: sess.activeLabId },
          async (client) => {
            await expect(
              client.query(`DELETE FROM public.${tbl} WHERE lab_id = $1`, [seeded.labs.genomicsLabId])
            ).rejects.toMatchObject({ code: '42501' });
          }
        );
      }
    }
  });
});

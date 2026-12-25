import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext, withTransaction } from '../../src/db/context.js';
import { listAuthorizedJobEvents } from '../../src/modules/ops/jobs.service.js';
import { hashPassword } from '../../src/security/password.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

interface PgPlanNode {
  'Node Type'?: string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PgPlanNode[];
}

function collectPlanNodes(node: PgPlanNode): {
  seqScanRelations: string[];
  usedIndexes: string[];
} {
  const seqScanRelations: string[] = [];
  const usedIndexes: string[] = [];

  if (node['Node Type'] === 'Seq Scan' && node['Relation Name']) {
    seqScanRelations.push(node['Relation Name']);
  }
  if (node['Index Name']) {
    usedIndexes.push(node['Index Name']);
  }
  for (const child of node.Plans ?? []) {
    const sub = collectPlanNodes(child);
    seqScanRelations.push(...sub.seqScanRelations);
    usedIndexes.push(...sub.usedIndexes);
  }
  return { seqScanRelations, usedIndexes };
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

describe('Y24 migration 028 RLS equivalence & index plan verification', () => {
  let env: TestDbEnvironment;

  let labAId: string;
  let labBId: string;

  let labAAdminId: string;
  let labAPiId: string;
  let labAResearcherId: string;
  let labBResearcherId: string;
  let platformAdminId: string;

  const labAAdminToken = sha256Hex('m028-lab-a-admin-session');
  const labAPiToken = sha256Hex('m028-lab-a-pi-session');
  const labAResearcherToken = sha256Hex('m028-lab-a-researcher-session');
  const labARevokedToken = sha256Hex('m028-lab-a-revoked-session');
  const labBResearcherToken = sha256Hex('m028-lab-b-researcher-session');
  const platformAdminToken = sha256Hex('m028-platform-admin-session');

  let openProjectAId: string;
  let restrictedProjectAId: string;
  let openActivityAId: string;
  let restrictedActivityAId: string;
  let projectBId: string;

  let openSampleAId: string;
  let restrictedSampleAId: string;
  let restrictedLinkedSampleAId: string;
  let restrictedActivitySampleAId: string;
  let labUnassignedSampleAId: string;
  let sampleBId: string;

  let openExpAId: string;
  let restrictedExpAId: string;
  let restrictedActivityExpAId: string;
  let expBId: string;

  beforeAll(async () => {
    env = await setupTestDatabase();
    const pwHash = await hashPassword('Mig028Strong!2026');

    const labARes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('M028-A', 'Migration 028 Lab A', 'Biyoteknoloji', true) RETURNING id`
    );
    const labBRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('M028-B', 'Migration 028 Lab B', 'Biyoteknoloji', true) RETURNING id`
    );
    labAId = labARes.rows[0]!.id;
    labBId = labBRes.rows[0]!.id;

    const createUser = async (email: string, name: string, isPlatformAdmin = false) => {
      const res = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
         VALUES ($1, $2, $3, true, $4) RETURNING id`,
        [email, name, pwHash, isPlatformAdmin]
      );
      return res.rows[0]!.id;
    };

    labAAdminId = await createUser('admin.a@m028.test', 'Admin A');
    labAPiId = await createUser('pi.a@m028.test', 'PI A');
    labAResearcherId = await createUser('researcher.a@m028.test', 'Researcher A');
    labBResearcherId = await createUser('researcher.b@m028.test', 'Researcher B');
    platformAdminId = await createUser('plat@m028.test', 'Platform Admin', true);

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_active) VALUES
         ($1, $2, 'lab_admin', true),
         ($1, $3, 'principal_investigator', true),
         ($1, $4, 'researcher', true),
         ($1, $5, 'lab_admin', true),
         ($6, $7, 'researcher', true)`,
      [labAId, labAAdminId, labAPiId, labAResearcherId, platformAdminId, labBId, labBResearcherId]
    );

    const createSession = async (
      userId: string,
      labId: string,
      tokenHash: string,
      revoked = false
    ) => {
      await env.ownerPool.query(
        `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at, revoked_at)
         VALUES ($1, $2, $3, $4, now() + interval '2 hours', $5)`,
        [userId, labId, tokenHash, sha256Hex(`csrf-${tokenHash}`), revoked ? new Date() : null]
      );
    };

    await createSession(labAAdminId, labAId, labAAdminToken);
    await createSession(labAPiId, labAId, labAPiToken);
    await createSession(labAResearcherId, labAId, labAResearcherToken);
    await createSession(labAResearcherId, labAId, labARevokedToken, true);
    await createSession(labBResearcherId, labBId, labBResearcherToken);
    await createSession(platformAdminId, labAId, platformAdminToken);

    // Projects
    const openProjRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-028-OPEN', 'Open Project A', 'Genetik', 'active', 'lab_members', $2) RETURNING id`,
      [labAId, labAAdminId]
    );
    openProjectAId = openProjRes.rows[0]!.id;

    const restrictedProjRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-028-REST', 'Restricted Project A', 'Genetik', 'active', 'restricted', $2) RETURNING id`,
      [labAId, labAAdminId]
    );
    restrictedProjectAId = restrictedProjRes.rows[0]!.id;

    const projBRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-028-B', 'Open Project B', 'Genetik', 'active', 'lab_members', $2) RETURNING id`,
      [labBId, labBResearcherId]
    );
    projectBId = projBRes.rows[0]!.id;

    // Activities in Lab A
    const openActRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.laboratory_activities (
         lab_id, project_id, activity_code, title, activity_type, access_level, status, responsible_user_id, created_by_user_id
       ) VALUES ($1, NULL, 'ACT-028-OPEN', 'Open Activity A', 'routine_qc', 'lab', 'active', $2, $2) RETURNING id`,
      [labAId, labAAdminId]
    );
    openActivityAId = openActRes.rows[0]!.id;

    const restrictedActRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.laboratory_activities (
         lab_id, project_id, activity_code, title, activity_type, access_level, status, responsible_user_id, created_by_user_id
       ) VALUES ($1, NULL, 'ACT-028-REST', 'Restricted Activity A', 'routine_qc', 'restricted', 'active', $2, $2) RETURNING id`,
      [labAId, labAAdminId]
    );
    restrictedActivityAId = restrictedActRes.rows[0]!.id;

    // Key Samples for RLS equivalence
    const insertSample = async (
      labId: string,
      projectId: string | null,
      activityId: string | null,
      scopeType: string,
      code: string,
      ownerId: string
    ) => {
      const res = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.samples (
           lab_id, project_id, activity_id, scope_type, sample_code, name, sample_type,
           responsible_researcher_id, status, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $5, 'plant_tissue', $6, 'stored', $6) RETURNING id`,
        [labId, projectId, activityId, scopeType, code, ownerId]
      );
      return res.rows[0]!.id;
    };

    openSampleAId = await insertSample(labAId, openProjectAId, null, 'project', 'S028-OPEN', labAAdminId);
    restrictedSampleAId = await insertSample(labAId, restrictedProjectAId, null, 'project', 'S028-REST', labAAdminId);
    restrictedLinkedSampleAId = await insertSample(labAId, restrictedProjectAId, null, 'project', 'S028-REST-LINKED', labAAdminId);
    restrictedActivitySampleAId = await insertSample(labAId, null, restrictedActivityAId, 'activity', 'S028-ACT-REST', labAAdminId);
    labUnassignedSampleAId = await insertSample(labAId, null, null, 'lab_unassigned', 'S028-UNASSIGNED', labAAdminId);
    sampleBId = await insertSample(labBId, projectBId, null, 'project', 'S028-LAB-B', labBResearcherId);

    // Link restrictedLinkedSampleAId to openActivityAId so researcher can read it via sample_activity_links
    await env.ownerPool.query(
      `INSERT INTO public.sample_activity_links (lab_id, sample_id, activity_id, usage_role, linked_by_user_id)
       VALUES ($1, $2, $3, 'referenced', $4)`,
      [labAId, restrictedLinkedSampleAId, openActivityAId, labAAdminId]
    );

    // Key Experiments for RLS equivalence
    const insertExp = async (
      labId: string,
      projectId: string | null,
      activityId: string | null,
      scopeType: string,
      code: string,
      ownerId: string
    ) => {
      const res = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.experiments (
           lab_id, project_id, activity_id, scope_type, experiment_code, title, lead_researcher_id,
           experiment_type, design_type, status, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $5, $6, 'abiotic_stress', 'completely_randomized', 'active', $6) RETURNING id`,
        [labId, projectId, activityId, scopeType, code, ownerId]
      );
      return res.rows[0]!.id;
    };

    openExpAId = await insertExp(labAId, openProjectAId, null, 'project', 'E028-OPEN', labAAdminId);
    restrictedExpAId = await insertExp(labAId, restrictedProjectAId, null, 'project', 'E028-REST', labAAdminId);
    restrictedActivityExpAId = await insertExp(labAId, null, restrictedActivityAId, 'activity', 'E028-ACT-REST', labAAdminId);
    expBId = await insertExp(labBId, projectBId, null, 'project', 'E028-LAB-B', labBResearcherId);

    // Bulk rows (~1000 samples, ~500 experiments, ~1000 job events) so PostgreSQL chooses indexes over Seq Scan
    for (const [labId, projId, userId, prefix] of [
      [labAId, openProjectAId, labAResearcherId, 'BA'],
      [labBId, projectBId, labBResearcherId, 'BB'],
    ] as const) {
      await env.ownerPool.query(
        `INSERT INTO public.samples (
           lab_id, project_id, scope_type, sample_code, name, sample_type,
           responsible_researcher_id, status, created_by_user_id, created_at
         )
         SELECT $1::uuid, $2::uuid, 'project', $4 || '-S-' || lpad(g::text, 5, '0'),
                'Bulk ' || g, 'plant_tissue', $3::uuid, 'stored', $3::uuid,
                now() - (g || ' seconds')::interval
         FROM generate_series(1, 500) AS g`,
        [labId, projId, userId, prefix]
      );

      await env.ownerPool.query(
        `INSERT INTO public.experiments (
           lab_id, project_id, scope_type, experiment_code, title, lead_researcher_id,
           experiment_type, design_type, status, created_by_user_id, created_at
         )
         SELECT $1::uuid, $2::uuid, 'project', $4 || '-E-' || lpad(g::text, 5, '0'),
                'Bulk Exp ' || g, $3::uuid, 'abiotic_stress', 'completely_randomized', 'active', $3::uuid,
                now() - (g || ' minutes')::interval
         FROM generate_series(1, 250) AS g`,
        [labId, projId, userId, prefix]
      );

      const jobRes = await env.ownerPool.query<{ id: string }>(
        `INSERT INTO public.background_jobs (lab_id, created_by_user_id, job_type, status)
         VALUES ($1, $2, 'csv_export', 'completed') RETURNING id`,
        [labId, userId]
      );

      await env.ownerPool.query(
        `INSERT INTO public.background_job_events (
           job_id, lab_id, event_type, previous_status, new_status, attempt_number, message, actor_user_id, created_at
         )
         SELECT $1::uuid, $2::uuid, 'progress', 'running', 'running', 1, 'Evt ' || g, $3::uuid,
                now() - (g || ' seconds')::interval
         FROM generate_series(1, 1500) AS g`,
        [jobRes.rows[0]!.id, labId, userId]
      );
    }

    await env.ownerPool.query('ANALYZE');
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('enforces exact RLS security equivalence across roles, restricted scopes, activity links, and revoked sessions', async () => {
    const keySampleIds = [
      openSampleAId,
      restrictedSampleAId,
      restrictedLinkedSampleAId,
      restrictedActivitySampleAId,
      labUnassignedSampleAId,
      sampleBId,
    ];
    const keyExpIds = [openExpAId, restrictedExpAId, restrictedActivityExpAId, expBId];

    // 1. Lab A researcher: sees open project, lab_unassigned, and restricted sample linked via open activity;
    //    MUST NOT see restrictedSampleAId, restrictedActivitySampleAId, or Lab B sampleBId.
    const resSamples = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAResearcherToken, userId: labAResearcherId, labId: labAId },
      async (client) => {
        const s = await client.query<{ id: string }>(
          `SELECT id FROM public.samples WHERE id = ANY($1::uuid[])`,
          [keySampleIds]
        );
        const e = await client.query<{ id: string }>(
          `SELECT id FROM public.experiments WHERE id = ANY($1::uuid[])`,
          [keyExpIds]
        );
        return {
          sampleIds: new Set(s.rows.map((r) => r.id)),
          expIds: new Set(e.rows.map((r) => r.id)),
        };
      }
    );

    expect(resSamples.sampleIds.has(openSampleAId)).toBe(true);
    expect(resSamples.sampleIds.has(labUnassignedSampleAId)).toBe(true);
    expect(resSamples.sampleIds.has(restrictedLinkedSampleAId)).toBe(true);
    expect(resSamples.sampleIds.has(restrictedSampleAId)).toBe(false);
    expect(resSamples.sampleIds.has(restrictedActivitySampleAId)).toBe(false);
    expect(resSamples.sampleIds.has(sampleBId)).toBe(false);

    expect(resSamples.expIds.has(openExpAId)).toBe(true);
    expect(resSamples.expIds.has(restrictedExpAId)).toBe(false);
    expect(resSamples.expIds.has(restrictedActivityExpAId)).toBe(false);
    expect(resSamples.expIds.has(expBId)).toBe(false);

    // 2. Principal Investigator in Lab A: sees restricted projects, MUST NOT see restricted activities (non-member) or Lab B
    const piRes = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAPiToken, userId: labAPiId, labId: labAId },
      async (client) => {
        const s = await client.query<{ id: string }>(
          `SELECT id FROM public.samples WHERE id = ANY($1::uuid[])`,
          [keySampleIds]
        );
        const e = await client.query<{ id: string }>(
          `SELECT id FROM public.experiments WHERE id = ANY($1::uuid[])`,
          [keyExpIds]
        );
        return {
          sampleIds: new Set(s.rows.map((r) => r.id)),
          expIds: new Set(e.rows.map((r) => r.id)),
        };
      }
    );

    expect(piRes.sampleIds.has(openSampleAId)).toBe(true);
    expect(piRes.sampleIds.has(restrictedSampleAId)).toBe(true);
    expect(piRes.sampleIds.has(restrictedLinkedSampleAId)).toBe(true);
    expect(piRes.sampleIds.has(labUnassignedSampleAId)).toBe(true);
    expect(piRes.sampleIds.has(restrictedActivitySampleAId)).toBe(false);
    expect(piRes.sampleIds.has(sampleBId)).toBe(false);

    expect(piRes.expIds.has(openExpAId)).toBe(true);
    expect(piRes.expIds.has(restrictedExpAId)).toBe(true);
    expect(piRes.expIds.has(restrictedActivityExpAId)).toBe(false);
    expect(piRes.expIds.has(expBId)).toBe(false);

    // 3. Lab Admin in Lab A: sees all Lab A scopes, MUST NOT see Lab B
    const adminRes = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAAdminToken, userId: labAAdminId, labId: labAId },
      async (client) => {
        const s = await client.query<{ id: string }>(
          `SELECT id FROM public.samples WHERE id = ANY($1::uuid[])`,
          [keySampleIds]
        );
        const e = await client.query<{ id: string }>(
          `SELECT id FROM public.experiments WHERE id = ANY($1::uuid[])`,
          [keyExpIds]
        );
        return {
          sampleIds: new Set(s.rows.map((r) => r.id)),
          expIds: new Set(e.rows.map((r) => r.id)),
        };
      }
    );

    expect(adminRes.sampleIds.has(openSampleAId)).toBe(true);
    expect(adminRes.sampleIds.has(restrictedSampleAId)).toBe(true);
    expect(adminRes.sampleIds.has(restrictedLinkedSampleAId)).toBe(true);
    expect(adminRes.sampleIds.has(restrictedActivitySampleAId)).toBe(true);
    expect(adminRes.sampleIds.has(labUnassignedSampleAId)).toBe(true);
    expect(adminRes.sampleIds.has(sampleBId)).toBe(false);

    expect(adminRes.expIds.has(openExpAId)).toBe(true);
    expect(adminRes.expIds.has(restrictedExpAId)).toBe(true);
    expect(adminRes.expIds.has(restrictedActivityExpAId)).toBe(true);
    expect(adminRes.expIds.has(expBId)).toBe(false);

    // 4. Revoked session: fail-closed at both context guard and direct lims_app RLS (0 rows across all 3 tables)
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: labARevokedToken, userId: labAResearcherId, labId: labAId },
        async () => 'should-not-run'
      )
    ).rejects.toMatchObject({ code: 'SESSION_IDENTITY_MISMATCH' });

    const revokedRes = await withTransaction(env.appPool, async (client) => {
      await client.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [
        labARevokedToken,
      ]);
      const s = await client.query(`SELECT id FROM public.samples`);
      const e = await client.query(`SELECT id FROM public.experiments`);
      const je = await client.query(`SELECT id FROM public.background_job_events`);
      return { s: s.rowCount, e: e.rowCount, je: je.rowCount };
    });
    expect(revokedRes).toEqual({ s: 0, e: 0, je: 0 });
  });

  it('enforces background_job_events lab isolation for lab_admin and global visibility for platform_admin', async () => {
    const labAEvents = await listAuthorizedJobEvents(env.appPool, {
      sessionTokenHash: labAAdminToken,
      userId: labAAdminId,
      labId: labAId,
      role: 'lab_admin',
    });
    expect(labAEvents.length).toBeGreaterThan(0);
    expect(labAEvents.every((ev) => ev.labId === labAId)).toBe(true);

    const labBEvents = await listAuthorizedJobEvents(env.appPool, {
      sessionTokenHash: labBResearcherToken,
      userId: labBResearcherId,
      labId: labBId,
      role: 'researcher',
    });
    expect(labBEvents.length).toBeGreaterThan(0);
    expect(labBEvents.every((ev) => ev.labId === labBId)).toBe(true);

    const platformEvents = await listAuthorizedJobEvents(env.appPool, {
      sessionTokenHash: platformAdminToken,
      userId: platformAdminId,
      labId: labAId,
      role: 'lab_admin',
    });
    const seenLabs = new Set(platformEvents.map((ev) => ev.labId));
    expect(seenLabs.has(labAId)).toBe(true);
    expect(seenLabs.has(labBId)).toBe(true);
  });

  it('uses order-matching 028 indexes without Seq Scan in EXPLAIN (FORMAT JSON)', async () => {
    // 1. samples_page1 -> idx_samples_lab_created_nl_code
    const samplesPlan = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAResearcherToken, userId: labAResearcherId, labId: labAId },
      async (client) => {
        const res = await client.query<{ 'QUERY PLAN': Array<{ Plan: PgPlanNode }> }>(
          `EXPLAIN (FORMAT JSON)
           SELECT s.id, s.sample_code, s.created_at
           FROM public.samples s
           WHERE s.lab_id = $1 AND s.lab_id = public.app_current_lab_id()
           ORDER BY s.created_at DESC NULLS LAST, s.sample_code ASC
           LIMIT 20 OFFSET 0`,
          [labAId]
        );
        return collectPlanNodes(res.rows[0]!['QUERY PLAN'][0]!.Plan);
      }
    );
    expect(samplesPlan.usedIndexes).toContain('idx_samples_lab_created_nl_code');
    expect(samplesPlan.seqScanRelations).not.toContain('samples');

    // 2. experiments_default_sort -> idx_experiments_lab_created_nl_code
    const expPlan = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAResearcherToken, userId: labAResearcherId, labId: labAId },
      async (client) => {
        const res = await client.query<{ 'QUERY PLAN': Array<{ Plan: PgPlanNode }> }>(
          `EXPLAIN (FORMAT JSON)
           SELECT e.id, e.experiment_code, e.created_at
           FROM public.experiments e
           WHERE e.lab_id = $1 AND e.lab_id = public.app_current_lab_id()
           ORDER BY e.created_at DESC NULLS LAST, e.experiment_code ASC
           LIMIT 20 OFFSET 0`,
          [labAId]
        );
        return collectPlanNodes(res.rows[0]!['QUERY PLAN'][0]!.Plan);
      }
    );
    expect(expPlan.usedIndexes).toContain('idx_experiments_lab_created_nl_code');
    expect(expPlan.seqScanRelations).not.toContain('experiments');

    // 3. background_job_events_general -> idx_background_job_events_created_at (no Seq Scan)
    const generalEventsPlan = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAAdminToken, userId: labAAdminId, labId: labAId },
      async (client) => {
        const res = await client.query<{ 'QUERY PLAN': Array<{ Plan: PgPlanNode }> }>(
          `EXPLAIN (FORMAT JSON)
           SELECT e.id, e.job_id, e.created_at
           FROM public.background_job_events e
           ORDER BY e.created_at DESC
           LIMIT 200`
        );
        return collectPlanNodes(res.rows[0]!['QUERY PLAN'][0]!.Plan);
      }
    );
    expect(generalEventsPlan.usedIndexes).toContain('idx_background_job_events_created_at');
    expect(generalEventsPlan.seqScanRelations).not.toContain('background_job_events');

    // 4. background_job_events lab-scoped query (listAuthorizedJobEvents non-platform path) -> idx_background_job_events_lab_created
    const labEventsPlan = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAAdminToken, userId: labAAdminId, labId: labAId },
      async (client) => {
        const res = await client.query<{ 'QUERY PLAN': Array<{ Plan: PgPlanNode }> }>(
          `EXPLAIN (FORMAT JSON)
           SELECT e.id, e.job_id, e.created_at
           FROM public.background_job_events e
           WHERE e.lab_id = $1
           ORDER BY e.created_at DESC
           LIMIT 200`,
          [labAId]
        );
        return collectPlanNodes(res.rows[0]!['QUERY PLAN'][0]!.Plan);
      }
    );
    expect(labEventsPlan.usedIndexes).toContain('idx_background_job_events_lab_created');
    expect(labEventsPlan.seqScanRelations).not.toContain('background_job_events');
  });
});

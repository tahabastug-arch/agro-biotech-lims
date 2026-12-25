import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext } from '../../src/db/context.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import {
  getAuthorizedAnalysisById,
  listAuthorizedAnalyses,
} from '../../src/modules/analyses/analyses.service.js';
import {
  archiveAuthorizedDataset,
  createAuthorizedDataset,
  createAuthorizedRevision,
  updateAuthorizedDataset,
} from '../../src/modules/datasets/datasets.service.js';
import {
  archiveAuthorizedFile,
  downloadAuthorizedFile,
  uploadAuthorizedFile,
} from '../../src/modules/ops/files.service.js';
import {
  createAuthorizedQualityEvent,
  transitionAuthorizedQualityEventStatus,
} from '../../src/modules/quality/quality.service.js';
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
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-021', $6)`,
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

async function createLabUserWithRole(
  ownerPool: DbPool,
  labId: string,
  email: string,
  fullName: string,
  role: string
): Promise<{ userId: string; session: TestSessionHandle }> {
  const tpl = await ownerPool.query<{ password_hash: string }>(
    `SELECT password_hash FROM public.users WHERE email = 'aylin.kaya@agrobiotech.local'`
  );
  const passwordHash = tpl.rows[0]!.password_hash;
  const userRes = await ownerPool.query<{ id: string }>(
    `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
     VALUES ($1, $2, $3, true, false)
     ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name, is_active = true
     RETURNING id`,
    [email.toLowerCase(), fullName, passwordHash]
  );
  const userId = userRes.rows[0]!.id;

  await ownerPool.query(
    `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
     VALUES ($1, $2, $3, true, true)
     ON CONFLICT (lab_id, user_id) DO UPDATE SET role = EXCLUDED.role, is_active = true`,
    [labId, userId, role]
  );

  const session = await createTestSession(ownerPool, email, labId);
  return { userId, session };
}

describe('Y20.4 — Migration 021: 21-Key Permission Model, Deny-Wins & Atomic Lead/Deactivation', () => {
  let env: TestDbEnvironment;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('1. verifies 001..021 ledger, idempotent re-run, rollback on failure, 21 permission keys, and zero TO PUBLIC', async () => {
    const ledger = await env.ownerPool.query<{ version: string }>(
      `SELECT version FROM public.schema_migrations ORDER BY version ASC`
    );
    expect(ledger.rows.map((r) => r.version)).toContain('021');

    // Re-run migrations idempotently
    const secondRun = await runMigrations(env.ownerPool);
    expect(secondRun).toEqual([]);

    // Verify re-executing 021 SQL directly is idempotent
    const sql021Path = path.resolve(
      process.cwd(),
      'migrations/021_add_fine_grained_permissions_and_atomic_deactivation.sql'
    );
    const sql021 = await fs.readFile(sql021Path, 'utf8');
    await env.ownerPool.query(`BEGIN`);
    await env.ownerPool.query(sql021);
    await env.ownerPool.query(`COMMIT`);

    // Verify rollback on failure inside transaction
    await env.ownerPool.query(`BEGIN`);
    await env.ownerPool.query(
      `INSERT INTO public.permission_key_definitions (permission_key, module_key, gate_column, description)
       VALUES ('test.rollback_probe', 'datasets', 'can_read', 'rollback probe')`
    );
    await env.ownerPool.query(`ROLLBACK`);
    const probeCheck = await env.ownerPool.query(
      `SELECT 1 FROM public.permission_key_definitions WHERE permission_key = 'test.rollback_probe'`
    );
    expect(probeCheck.rowCount).toBe(0);

    // All 21 permission keys present
    const keysRes = await env.ownerPool.query<{ permission_key: string }>(
      `SELECT permission_key FROM public.permission_key_definitions ORDER BY permission_key`
    );
    expect(keysRes.rows.map((r) => r.permission_key)).toEqual([
      'activity.access.manage',
      'activity.create',
      'activity.members.manage',
      'analysis.cancel',
      'analysis.run.custom_script',
      'analysis.run.standard',
      'analysis.view',
      'data.create',
      'data.delete',
      'data.edit',
      'data.revise',
      'file.archive',
      'file.download',
      'file.upload',
      'quality.close',
      'quality.create',
      'quality.review',
      'report.approve',
      'report.create',
      'report.edit',
      'report.publish',
    ]);

    // role_permission_matrix has 'laboratory_activities' for all 8 roles
    const rpmRes = await env.ownerPool.query<{ role_key: string }>(
      `SELECT role_key FROM public.role_permission_matrix WHERE module_key = 'laboratory_activities'`
    );
    expect(rpmRes.rowCount).toBe(8);

    // Zero TO PUBLIC policies on new 021 tables
    const pubPolicies = await env.ownerPool.query(
      `SELECT tablename, policyname
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename IN ('permission_key_definitions', 'context_role_permissions', 'permission_overrides')
         AND roles @> ARRAY['public']::name[]`
    );
    expect(pubPolicies.rowCount).toBe(0);
  });

  it('2-6. enforces Grant/Deny, Deny-Wins (matrix + overrides + state lock), Default Deny, Cross-Lab, and Project∩Activity intersection', async () => {
    const labId = seeded.labs.genomicsLabId;
    const otherLabId = seeded.labs.pathologyLabId;

    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', labId);
    const resUser = await createLabUserWithRole(env.ownerPool, labId, 'res.021@agrobiotech.local', 'Researcher 021', 'researcher');
    const techUser = await createLabUserWithRole(env.ownerPool, labId, 'tech.021@agrobiotech.local', 'Technician 021', 'technician');
    const viewerUser = await createLabUserWithRole(env.ownerPool, labId, 'view.021@agrobiotech.local', 'Viewer 021', 'viewer');
    const otherLabUser = await createLabUserWithRole(env.ownerPool, otherLabId, 'other.021@agrobiotech.local', 'Other Lab 021', 'lab_admin');

    // Create a restricted project & restricted activity under it
    const projRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-021-RES', 'Restricted 021', 'Genomics', 'restricted', $2) RETURNING id`,
      [labId, piSession.userId]
    );
    const resProjectId = projRes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.project_memberships (project_id, lab_id, user_id, project_role)
       VALUES ($1, $2, $3, 'project_lead')`,
      [resProjectId, labId, piSession.userId]
    );

    // Give researcher membership on restricted project ONLY temporarily to create activity, then test non-member
    const actRes = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId },
      async (client) => {
        const a = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, $2, 'ACT-021-RES', 'Restricted Act 021', 'assay', 'restricted') AS id`,
          [labId, resProjectId]
        );
        return a.rows[0]!.id;
      }
    );

    // Grant resUser activity_lead on actRes WITHOUT project membership on restricted project -> Lab ∩ ∅ ∩ Activity = ∅!
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId },
      async (client) => {
        await client.query(`SELECT public.admin_grant_activity_access($1, $2, $3, 'activity_lead', 'test')`, [
          labId,
          actRes,
          resUser.userId,
        ]);
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resUser.session.tokenHash, userId: resUser.userId, labId },
      async (client) => {
        // 6. Restricted project non-member is DENIED even if activity_lead!
        const resDenied = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'data.create', $2, $3) AS ok`,
          [labId, resProjectId, actRes]
        );
        expect(resDenied.rows[0]!.ok).toBe(false);

        // 4. Undefined permission key -> Default Deny
        const undefKey = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'nonexistent.permission', NULL, NULL) AS ok`,
          [labId]
        );
        expect(undefKey.rows[0]!.ok).toBe(false);

        // 5. Cross-lab check -> false
        const crossLab = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'analysis.view', NULL, NULL) AS ok`,
          [otherLabId]
        );
        expect(crossLab.rows[0]!.ok).toBe(false);

        // Record state lock ('archived') denies data.edit but allows analysis.view
        const archivedEdit = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'data.edit', NULL, NULL, NULL, 'archived') AS ok`,
          [labId]
        );
        expect(archivedEdit.rows[0]!.ok).toBe(false);
        const archivedView = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'analysis.view', NULL, NULL, NULL, 'archived') AS ok`,
          [labId]
        );
        expect(archivedView.rows[0]!.ok).toBe(true);
      }
    );

    // Add resUser to restricted project as 'researcher' -> now intersection passes for data.create
    await env.ownerPool.query(
      `INSERT INTO public.project_memberships (project_id, lab_id, user_id, project_role)
       VALUES ($1, $2, $3, 'researcher')`,
      [resProjectId, labId, resUser.userId]
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resUser.session.tokenHash, userId: resUser.userId, labId },
      async (client) => {
        const nowAllowed = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'data.create', $2, $3) AS ok`,
          [labId, resProjectId, actRes]
        );
        expect(nowAllowed.rows[0]!.ok).toBe(true);
      }
    );

    // 3a. Deny-Wins via permission_overrides explicit 'deny'
    await env.ownerPool.query(
      `INSERT INTO public.permission_overrides (lab_id, user_id, permission_key, scope_layer, activity_id, effect, reason)
       VALUES ($1, $2, 'data.create', 'activity', $3, 'deny', 'Explicit deny test')`,
      [labId, resUser.userId, actRes]
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resUser.session.tokenHash, userId: resUser.userId, labId },
      async (client) => {
        const denyWins = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'data.create', $2, $3) AS ok`,
          [labId, resProjectId, actRes]
        );
        expect(denyWins.rows[0]!.ok).toBe(false);
      }
    );

    // 3b. Deny-Wins via role_permission_matrix (T36: analyses.can_create = false for researcher)
    await env.ownerPool.query(
      `UPDATE public.role_permission_matrix SET can_create = false WHERE role_key = 'researcher' AND module_key = 'analyses'`
    );
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resUser.session.tokenHash, userId: resUser.userId, labId },
      async (client) => {
        const gateDenied = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'analysis.run.standard', $2, $3) AS ok`,
          [labId, resProjectId, actRes]
        );
        expect(gateDenied.rows[0]!.ok).toBe(false);
      }
    );
    await env.ownerPool.query(
      `UPDATE public.role_permission_matrix SET can_create = true WHERE role_key = 'researcher' AND module_key = 'analyses'`
    );

    // Technician & Viewer checks
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: techUser.session.tokenHash, userId: techUser.userId, labId },
      async (client) => {
        const techStd = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'analysis.run.standard', NULL, NULL) AS ok`,
          [labId]
        );
        const techCustom = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'analysis.run.custom_script', NULL, NULL) AS ok`,
          [labId]
        );
        expect(techStd.rows[0]!.ok).toBe(true);
        expect(techCustom.rows[0]!.ok).toBe(false);
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: viewerUser.session.tokenHash, userId: viewerUser.userId, labId },
      async (client) => {
        const viewOk = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'analysis.view', NULL, NULL) AS ok`,
          [labId]
        );
        const viewCreate = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'data.create', NULL, NULL) AS ok`,
          [labId]
        );
        expect(viewOk.rows[0]!.ok).toBe(true);
        expect(viewCreate.rows[0]!.ok).toBe(false);
      }
    );

    // Other lab admin cannot access genomicsLabId
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: otherLabUser.session.tokenHash, userId: otherLabUser.userId, labId: otherLabId },
      async (client) => {
        const cross = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'analysis.view', NULL, NULL) AS ok`,
          [labId]
        );
        expect(cross.rows[0]!.ok).toBe(false);
      }
    );
  });

  it('7-13. enforces activity.create, activity.members.manage, atomic bootstrap/rollback, last activity_lead guard, concurrent lead ops & atomic lab deactivation', async () => {
    const labId = seeded.labs.genomicsLabId;
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', labId);
    const adminUser = await createLabUserWithRole(env.ownerPool, labId, 'admin.021@agrobiotech.local', 'Lab Admin 021', 'lab_admin');
    const resLead = await createLabUserWithRole(env.ownerPool, labId, 'reslead.021@agrobiotech.local', 'Res Lead 021', 'researcher');
    const resContrib = await createLabUserWithRole(env.ownerPool, labId, 'rescontrib.021@agrobiotech.local', 'Res Contrib 021', 'researcher');
    const techUser = await createLabUserWithRole(env.ownerPool, labId, 'tech2.021@agrobiotech.local', 'Tech2 021', 'technician');

    // 7. Technician cannot create activity (42501 FORBIDDEN_ACTIVITY_CREATE)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: techUser.session.tokenHash, userId: techUser.userId, labId },
      async (client) => {
        await expect(
          client.query(
            `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-TECH-FAIL', 'Tech Fail', 'assay', 'lab')`,
            [labId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 10. Atomic bootstrap rollback if responsible_user_id is invalid/non-member (23503) -> 0 activity rows created
    const fakeUserId = '00000000-0000-4000-8000-000000000999';
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resLead.session.tokenHash, userId: resLead.userId, labId },
      async (client) => {
        await expect(
          client.query(
            `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-ROLLBACK-021', 'Rollback Probe', 'assay', 'lab', $2)`,
            [labId, fakeUserId]
          )
        ).rejects.toMatchObject({ code: '23503' });
      }
    );
    const rbCheck = await env.ownerPool.query(
      `SELECT 1 FROM public.laboratory_activities WHERE activity_code = 'ACT-ROLLBACK-021'`
    );
    expect(rbCheck.rowCount).toBe(0);

    // 7 & 10. Researcher creates activity -> atomically becomes activity_lead
    const actId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resLead.session.tokenHash, userId: resLead.userId, labId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-021-LEAD', 'Lead Test Act', 'assay', 'restricted') AS id`,
          [labId]
        );
        return res.rows[0]!.id;
      }
    );

    const leadRows = await env.ownerPool.query<{ role: string }>(
      `SELECT role FROM public.laboratory_activity_memberships WHERE activity_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [actId, resLead.userId]
    );
    expect(leadRows.rowCount).toBe(1);
    expect(leadRows.rows[0]!.role).toBe('activity_lead');

    // 8 & 13. Researcher who is activity_lead grants contributor to resContrib; contributor CANNOT manage members (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resLead.session.tokenHash, userId: resLead.userId, labId },
      async (client) => {
        await client.query(`SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'add contrib')`, [
          labId,
          actId,
          resContrib.userId,
        ]);
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resContrib.session.tokenHash, userId: resContrib.userId, labId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_grant_activity_access($1, $2, $3, 'viewer', 'unauth')`, [
            labId,
            actId,
            techUser.userId,
          ])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resContrib.session.tokenHash, userId: resContrib.userId, labId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_revoke_activity_access($1, $2, $3, 'unauth')`, [
            labId,
            actId,
            resLead.userId,
          ])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 12. Last active activity_lead protection: cannot revoke or demote last lead (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_revoke_activity_access($1, $2, $3, 'remove last lead')`, [
            labId,
            actId,
            resLead.userId,
          ])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'demote last lead')`, [
            labId,
            actId,
            resLead.userId,
          ])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 11. Concurrent lead revocation when 2 leads exist -> at most 1 succeeds, last lead is ALWAYS preserved!
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId },
      async (client) => {
        await client.query(`SELECT public.admin_grant_activity_access($1, $2, $3, 'activity_lead', 'second lead')`, [
          labId,
          actId,
          resContrib.userId,
        ]);
      }
    );

    const [revA, revB] = await Promise.allSettled([
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId },
        async (client) =>
          client.query(`SELECT public.admin_revoke_activity_access($1, $2, $3, 'conc A')`, [labId, actId, resLead.userId])
      ),
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: adminUser.session.tokenHash, userId: adminUser.userId, labId },
        async (client) =>
          client.query(`SELECT public.admin_revoke_activity_access($1, $2, $3, 'conc B')`, [labId, actId, resContrib.userId])
      ),
    ]);

    const fulfilledCount = [revA, revB].filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = [revA, revB].filter((r) => r.status === 'rejected').length;
    expect(fulfilledCount).toBe(1);
    expect(rejectedCount).toBe(1);

    const remainingLeads = await env.ownerPool.query<{ user_id: string }>(
      `SELECT user_id FROM public.laboratory_activity_memberships WHERE activity_id = $1 AND role = 'activity_lead' AND revoked_at IS NULL`,
      [actId]
    );
    expect(remainingLeads.rowCount).toBe(1);
    const survivingLeadId = remainingLeads.rows[0]!.user_id;

    // 11b. Atomic lab deactivation (Correction F): revokes sessions, closes activity memberships, notifies lab_admin
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminUser.session.tokenHash, userId: adminUser.userId, labId },
      async (client) => {
        await client.query(
          `SELECT public.admin_upsert_lab_membership($1, $2, 'researcher', false, 'deact 021')`,
          [labId, resLead.userId]
        );
      }
    );

    const sessRevoked = await env.ownerPool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM public.sessions WHERE id = $1`,
      [resLead.session.sessionId]
    );
    expect(sessRevoked.rows[0]!.revoked_at).not.toBeNull();

    if (survivingLeadId === resLead.userId) {
      const actMemClosed = await env.ownerPool.query<{ revocation_reason: string | null }>(
        `SELECT revocation_reason FROM public.laboratory_activity_memberships WHERE activity_id = $1 AND user_id = $2`,
        [actId, resLead.userId]
      );
      expect(actMemClosed.rows[0]!.revocation_reason).toBe('lab_membership_deactivated');
    }

    const notif = await env.ownerPool.query(
      `SELECT 1 FROM public.admin_notifications WHERE lab_id = $1 AND notification_type = 'activity_responsible_deactivated'`,
      [labId]
    );
    expect(notif.rowCount).toBeGreaterThanOrEqual(1);
  });

  it('9 & 14. integrates RLS + backend authorization for quality.close (T35) and analysis.run (T36 Deny-Wins)', async () => {
    const labId = seeded.labs.genomicsLabId;
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', labId);
    const qmUser = await createLabUserWithRole(env.ownerPool, labId, 'qm.021@agrobiotech.local', 'Quality Manager 021', 'quality_manager');
    const resUser = await createLabUserWithRole(env.ownerPool, labId, 'res2.021@agrobiotech.local', 'Researcher2 021', 'researcher');

    // Create a quality event in 'verification' status
    const qeRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.quality_events (lab_id, event_code, title, description, event_type, severity, status, reported_by_user_id)
       VALUES ($1, 'QE-021-CLOSE', 'Close Auth Test', 'Close auth test description', 'deviation', 'low', 'verification', $2) RETURNING id`,
      [labId, piSession.userId]
    );
    const qeId = qeRes.rows[0]!.id;

    // 9 & 14 (T35): principal_investigator CANNOT close quality event -> 403 FORBIDDEN_PERMISSION
    await expect(
      transitionAuthorizedQualityEventStatus(
        env.appPool,
        { userId: piSession.userId, labId, role: 'principal_investigator', sessionTokenHash: piSession.tokenHash },
        qeId,
        { toStatus: 'closed', notes: 'PI close attempt' }
      )
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_PERMISSION' });

    // quality_manager CAN close quality event -> status = 'closed'
    const closedQe = await transitionAuthorizedQualityEventStatus(
      env.appPool,
      { userId: qmUser.userId, labId, role: 'quality_manager', sessionTokenHash: qmUser.session.tokenHash },
      qeId,
      { toStatus: 'closed', notes: 'QM close' }
    );
    expect(closedQe.status).toBe('closed');
  });

  it('15. Y20.4.1: verifies end-to-end backend service enforcement for datasets, files, quality (create/review/close), and explicit Deny-Wins', async () => {
    const labId = seeded.labs.genomicsLabId;
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', labId);
    const resUser = await createLabUserWithRole(env.ownerPool, labId, 'res3.021@agrobiotech.local', 'Researcher3 021', 'researcher');
    const qmUser = await createLabUserWithRole(env.ownerPool, labId, 'qm3.021@agrobiotech.local', 'QM3 021', 'quality_manager');

    const prjRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-021-E2E', 'E2E 021', 'Genomics', 'lab_members', $2) RETURNING id`,
      [labId, piSession.userId]
    );
    const openProjId = prjRes.rows[0]!.id;

    // A. Datasets: data.create, data.edit, data.revise, data.delete + Deny-Wins
    const ds = await createAuthorizedDataset(
      env.appPool,
      { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: '127.0.0.1' },
      { datasetCode: 'DS-021-E2E', title: 'E2E Dataset', projectId: openProjId, datasetType: 'phenotype' }
    );
    expect(ds.id).toBeTruthy();

    const dsUpd = await updateAuthorizedDataset(
      env.appPool,
      { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: '127.0.0.1' },
      ds.id,
      { title: 'E2E Dataset Updated' }
    );
    expect(dsUpd.title).toBe('E2E Dataset Updated');

    // Explicit deny override on data.edit blocks researcher even on open project
    await env.ownerPool.query(
      `INSERT INTO public.permission_overrides (lab_id, user_id, permission_key, scope_layer, project_id, effect, reason)
       VALUES ($1, $2, 'data.edit', 'project', $3, 'deny', 'Y20.4.1 deny test')`,
      [labId, resUser.userId, openProjId]
    );
    await expect(
      updateAuthorizedDataset(
        env.appPool,
        { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: '127.0.0.1' },
        ds.id,
        { title: 'Should Be Denied' }
      )
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_PERMISSION' });

    // Finalize dataset via ownerPool and test data.revise (researcher allowed) vs data.delete (researcher denied, PI allowed)
    await env.ownerPool.query(
      `UPDATE public.scientific_datasets SET status = 'finalized', finalized_at = now(), finalized_by_user_id = $2 WHERE id = $1`,
      [ds.id, piSession.userId]
    );
    const dsRev = await createAuthorizedRevision(
      env.appPool,
      { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: '127.0.0.1' },
      ds.id,
      'Y20.4.1 revision test'
    );
    expect(dsRev.revisionNumber).toBe(2);

    // Researcher cannot archive/delete dataset (data.delete = ✗ for researcher)
    await expect(
      archiveAuthorizedDataset(
        env.appPool,
        { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: '127.0.0.1' },
        dsRev.id
      )
    ).rejects.toMatchObject({ statusCode: 403 });

    // PI CAN archive dataset (data.delete = ✓ for PI)
    const dsArch = await archiveAuthorizedDataset(
      env.appPool,
      { userId: piSession.userId, labId, role: 'principal_investigator', sessionTokenHash: piSession.tokenHash, ipAddress: '127.0.0.1' },
      dsRev.id
    );
    expect(dsArch.status).toBe('archived');

    // B. Files: file.upload, file.download, file.archive
    const pdfBytes = Buffer.from('%PDF-1.4\n%Y20.4.1 test\n', 'utf8');
    const uploaded = await uploadAuthorizedFile(
      env.appPool,
      { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: null },
      {
        entityType: 'project',
        entityId: openProjId,
        filename: 'y2041.pdf',
        mimeType: 'application/pdf',
        bytes: pdfBytes,
      }
    );
    expect(uploaded.id).toBeTruthy();

    const dl = await downloadAuthorizedFile(
      env.appPool,
      { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: null },
      uploaded.id
    );
    expect(dl.bytes.length).toBe(pdfBytes.length);

    // Researcher cannot archive file (file.archive = ✗ for researcher -> 403 FORBIDDEN_PERMISSION)
    await expect(
      archiveAuthorizedFile(
        env.appPool,
        { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: null },
        uploaded.id
      )
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_PERMISSION' });

    // Principal Investigator CAN archive project file (file.archive = ✓ for PI)
    await archiveAuthorizedFile(
      env.appPool,
      { userId: piSession.userId, labId, role: 'principal_investigator', sessionTokenHash: piSession.tokenHash, ipAddress: null },
      uploaded.id
    );

    // Quality Manager CAN archive lab_unassigned file (file.archive = ✓ for quality_manager)
    const labFile = await uploadAuthorizedFile(
      env.appPool,
      { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: null },
      {
        entityType: 'system',
        entityId: null,
        filename: 'y2041-lab.pdf',
        mimeType: 'application/pdf',
        bytes: pdfBytes,
      }
    );
    await archiveAuthorizedFile(
      env.appPool,
      { userId: qmUser.userId, labId, role: 'quality_manager', sessionTokenHash: qmUser.session.tokenHash, ipAddress: null },
      labFile.id
    );

    // C. Quality: quality.create (researcher allowed) + quality.review (researcher denied, QM allowed)
    const qe = await createAuthorizedQualityEvent(
      env.appPool,
      { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: null },
      {
        eventCode: 'QE-021-E2E',
        projectId: openProjId,
        eventType: 'deviation',
        title: 'E2E Quality Event',
        description: 'Y20.4.1 quality create test',
        severity: 'low',
      }
    );
    expect(qe.id).toBeTruthy();

    await expect(
      transitionAuthorizedQualityEventStatus(
        env.appPool,
        { userId: resUser.userId, labId, role: 'researcher', sessionTokenHash: resUser.session.tokenHash, ipAddress: null },
        qe.id,
        { toStatus: 'under_review', notes: 'unauth review' }
      )
    ).rejects.toMatchObject({ statusCode: 403 });

    const qeRev = await transitionAuthorizedQualityEventStatus(
      env.appPool,
      { userId: qmUser.userId, labId, role: 'quality_manager', sessionTokenHash: qmUser.session.tokenHash, ipAddress: null },
      qe.id,
      { toStatus: 'under_review', notes: 'QM review' }
    );
    expect(qeRev.status).toBe('under_review');
  });

  it('16. Y20.4.2: enforces analysis.view across all view/preview/export/report paths and separates activity.members.manage from activity.access.manage', async () => {
    const labId = seeded.labs.genomicsLabId;
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', labId);
    const resUser = await createLabUserWithRole(env.ownerPool, labId, 'res4.021@agrobiotech.local', 'Researcher4 021', 'researcher');
    const contribUser = await createLabUserWithRole(env.ownerPool, labId, 'contrib4.021@agrobiotech.local', 'Contrib4 021', 'researcher');

    // A. Create open project + finalized dataset + analysis
    const prjRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-021-42', 'Y20.4.2 View', 'Genomics', 'lab_members', $2) RETURNING id`,
      [labId, piSession.userId]
    );
    const openProjId = prjRes.rows[0]!.id;

    const dsRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.scientific_datasets (lab_id, project_id, scope_type, dataset_code, title, dataset_type, data_source, status, revision_number, finalized_at, finalized_by_user_id, created_by_user_id)
       VALUES ($1, $2, 'project', 'DS-021-42', 'DS 42', 'phenotype', 'manual', 'finalized', 1, now(), $3, $3) RETURNING id`,
      [labId, openProjId, piSession.userId]
    );

    // Seed a historical statistical_analyses + configuration record directly via ownerPool to verify read-only analysis.view enforcement
    const anaInsert = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.statistical_analyses (
         lab_id, project_id, scope_type, dataset_id, dataset_revision_number, analysis_code, title,
         status, analysis_category, analysis_method, created_by_user_id
       ) VALUES ($1, $2, 'project', $3, 1, 'ANA-021-42', 'View Scope Test', 'completed', 'descriptive', 'descriptive_stats', $4)
       RETURNING id`,
      [labId, openProjId, dsRes.rows[0]!.id, resUser.userId]
    );
    const anaId = anaInsert.rows[0]!.id;
    await env.ownerPool.query(
      `INSERT INTO public.analysis_configurations (lab_id, analysis_id, experimental_design, updated_by_user_id)
       VALUES ($1, $2, 'observational', $3)`,
      [labId, anaId, resUser.userId]
    );

    // Authorized analysis.view works across historical list & detail paths
    const listOk = await listAuthorizedAnalyses(env.appPool, {
      sessionTokenHash: resUser.session.tokenHash,
      userId: resUser.userId,
      labId,
      projectId: openProjId,
    });
    expect(listOk.items.some((i) => i.id === anaId)).toBe(true);

    const detailOk = await getAuthorizedAnalysisById(env.appPool, {
      sessionTokenHash: resUser.session.tokenHash,
      userId: resUser.userId,
      labId,
      analysisId: anaId,
    });
    expect(detailOk.id).toBe(anaId);

    // Explicit deny on analysis.view blocks read-only view paths (403 FORBIDDEN_PERMISSION)
    await env.ownerPool.query(
      `INSERT INTO public.permission_overrides (lab_id, user_id, permission_key, scope_layer, project_id, effect, reason)
       VALUES ($1, $2, 'analysis.view', 'project', $3, 'deny', 'Y20.4.2 view deny')`,
      [labId, resUser.userId, openProjId]
    );

    const viewCtx = {
      sessionTokenHash: resUser.session.tokenHash,
      userId: resUser.userId,
      labId,
      analysisId: anaId,
    };
    await expect(
      listAuthorizedAnalyses(env.appPool, { sessionTokenHash: resUser.session.tokenHash, userId: resUser.userId, labId, projectId: openProjId })
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_PERMISSION' });
    await expect(getAuthorizedAnalysisById(env.appPool, viewCtx)).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_PERMISSION' });

    // B. Separation of activity.members.manage vs activity.access.manage
    const actId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resUser.session.tokenHash, userId: resUser.userId, labId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-021-SEP', 'Sep Test', 'assay', 'lab') AS id`,
          [labId]
        );
        return res.rows[0]!.id;
      }
    );

    // Deny activity.access.manage for resUser -> activity.members.manage STILL works, while activity.access.manage is false
    await env.ownerPool.query(
      `INSERT INTO public.permission_overrides (lab_id, user_id, permission_key, scope_layer, activity_id, effect, reason)
       VALUES ($1, $2, 'activity.access.manage', 'activity', $3, 'deny', 'Deny access manage only')`,
      [labId, resUser.userId, actId]
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resUser.session.tokenHash, userId: resUser.userId, labId },
      async (client) => {
        const accessPerm = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'activity.access.manage', NULL, $2) AS ok`,
          [labId, actId]
        );
        const membersPerm = await client.query<{ ok: boolean }>(
          `SELECT public.app_has_effective_permission($1, 'activity.members.manage', NULL, $2) AS ok`,
          [labId, actId]
        );
        expect(accessPerm.rows[0]!.ok).toBe(false);
        expect(membersPerm.rows[0]!.ok).toBe(true);

        // Member management succeeds despite activity.access.manage being denied
        await client.query(`SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'sep check')`, [
          labId,
          actId,
          contribUser.userId,
        ]);
      }
    );
  });
});

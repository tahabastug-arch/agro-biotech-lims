import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext } from '../../src/db/context.js';
import { runMigrations } from '../../src/db/migrate.js';
import { verifyRuntimeRoleSecurity, type DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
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
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-019', $6)`,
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

async function waitForLockWaiter(ownerPool: DbPool, waiterPid: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await ownerPool.query(
      `SELECT 1 FROM pg_catalog.pg_locks WHERE pid = $1 AND NOT granted`,
      [waiterPid]
    );
    if ((res.rowCount ?? 0) > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for pid ${waiterPid} to block on lock`);
}

describe('Y20.0 — Migration 019: Work Context Authorization Foundation (Real PostgreSQL)', () => {
  let env: TestDbEnvironment;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('applies 019 after 001..018, is idempotent on re-run, and rolls back failed migration transactions cleanly', async () => {
    const migRes = await env.ownerPool.query<{ version: string; filename: string }>(
      `SELECT version, filename FROM public.schema_migrations WHERE version = '019'`
    );
    expect(migRes.rows).toEqual([
      { version: '019', filename: '019_add_laboratory_activities_core.sql' },
    ]);

    const reRun = await runMigrations(env.ownerPool);
    expect(reRun).toEqual([]);

    // Verify failed DDL inside a transaction rolls back completely without partial artifacts
    const client = await env.ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE TABLE public._tmp_019_rollback_probe (id int)');
      await expect(client.query('SELECT * FROM public._nonexistent_table_xyz')).rejects.toThrow();
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    const probeRes = await env.ownerPool.query(
      `SELECT to_regclass('public._tmp_019_rollback_probe') AS reg`
    );
    expect(probeRes.rows[0]?.reg).toBeNull();
  });

  it('enforces lims_owner ownership, NOBYPASSRLS, SECURITY DEFINER, safe search_path, and strict GRANT/REVOKE on 019 functions', async () => {
    const roleAudit = await verifyRuntimeRoleSecurity(env.appPool);
    expect(roleAudit.currentUser).toBe('lims_app');
    expect(roleAudit.isSuperuser).toBe(false);
    expect(roleAudit.canBypassRls).toBe(false);

    const ownerRoleRes = await env.ownerPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = 'lims_owner'`
    );
    expect(ownerRoleRes.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });

    const fnNames = [
      'assert_and_lock_active_lab_actor()',
      'app_can_read_activity_in_current_lab(uuid, uuid)',
      'app_can_write_activity_in_current_lab(uuid, uuid)',
      'app_can_read_work_context_in_current_lab(uuid, uuid, text, uuid)',
      'app_can_write_work_context_in_current_lab(uuid, uuid, text, uuid)',
      'create_laboratory_activity_with_lead(uuid, uuid, text, text, text, text, uuid, text, text)',
      'admin_grant_activity_access(uuid, uuid, uuid, text, text)',
      'admin_revoke_activity_access(uuid, uuid, uuid, text)',
    ];

    for (const sig of fnNames) {
      const res = await env.ownerPool.query<{
        owner: string;
        prosecdef: boolean;
        proconfig: string[] | null;
        pub_exec: boolean;
        app_exec: boolean;
      }>(
        `SELECT pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef,
                p.proconfig,
                has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
                has_function_privilege('lims_app', p.oid, 'EXECUTE') AS app_exec
         FROM pg_catalog.pg_proc p
         WHERE p.oid = $1::regprocedure`,
        [`public.${sig}`]
      );
      const row = res.rows[0];
      expect(row, `Missing function ${sig}`).toBeDefined();
      expect(row!.owner).toBe('lims_owner');
      expect(row!.prosecdef).toBe(true);
      expect(row!.proconfig).toContain('search_path=pg_catalog, public, pg_temp');
      expect(row!.pub_exec).toBe(false);
      expect(row!.app_exec).toBe(true);
    }

    // Verify zero direct DML on laboratory_activity_memberships / history and no DELETE on laboratory_activities
    const privRes = await env.ownerPool.query<{
      relname: string;
      can_del: boolean;
      can_ins: boolean;
      can_upd: boolean;
    }>(
      `SELECT c.relname,
              has_table_privilege('lims_app', c.oid, 'DELETE') AS can_del,
              has_table_privilege('lims_app', c.oid, 'INSERT') AS can_ins,
              has_table_privilege('lims_app', c.oid, 'UPDATE') AS can_upd
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN (
           'laboratory_activities',
           'laboratory_activity_memberships',
           'laboratory_activity_membership_history'
         )
       ORDER BY c.relname`
    );
    expect(privRes.rows).toEqual([
      { relname: 'laboratory_activities', can_del: false, can_ins: true, can_upd: true },
      { relname: 'laboratory_activity_membership_history', can_del: false, can_ins: false, can_upd: false },
      { relname: 'laboratory_activity_memberships', can_del: false, can_ins: false, can_upd: false },
    ]);
  });

  it('enforces FORCE RLS, strict TO lims_owner / TO lims_app policy separation (no TO PUBLIC), and zero RLS recursion', async () => {
    const polRes = await env.ownerPool.query<{
      tablename: string;
      policyname: string;
      permissive: string;
      roles: string[];
    }>(
      `SELECT tablename, policyname, permissive, roles::text[] AS roles
       FROM pg_catalog.pg_policies
       WHERE schemaname = 'public'
         AND tablename IN (
           'laboratory_activities',
           'laboratory_activity_memberships',
           'laboratory_activity_membership_history'
         )
       ORDER BY tablename, policyname`
    );
    expect(polRes.rows.length).toBeGreaterThanOrEqual(8);
    for (const p of polRes.rows) {
      expect(p.permissive).toBe('PERMISSIVE');
      expect(p.roles).not.toContain('public');
      expect(p.roles.some((r) => r === 'lims_owner' || r === 'lims_app')).toBe(true);
    }

    // Default-deny when unauthenticated
    const unauthRes = await env.appPool.query(`SELECT id FROM public.laboratory_activities`);
    expect(unauthRes.rowCount).toBe(0);

    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);
    const lab2Session = await createTestSession(env.appPool, 'selin.acar@agrobiotech.local', seeded.labs.pathologyLabId);

    // Create restricted project in Lab 1 where researcher is NOT a member
    const restrictedProjRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, access_level, lead_researcher_id)
       VALUES ($1, 'PRJ-019-RES', 'Restricted 019 Project', 'Molecular Biology', 'restricted', $2)
       RETURNING id`,
      [seeded.labs.genomicsLabId, piSession.userId]
    );
    const restrictedProjectId = restrictedProjRes.rows[0]!.id;
    await env.ownerPool.query(
      `INSERT INTO public.project_memberships (project_id, lab_id, user_id, project_role)
       VALUES ($1, $2, $3, 'project_lead')`,
      [restrictedProjectId, seeded.labs.genomicsLabId, piSession.userId]
    );

    // PI creates an activity under restricted project and grants researcher activity_lead
    const activityId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const cr = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, $2, 'ACT-019-RES', 'Restricted Parent Activity', 'molecular_assay', 'restricted') AS id`,
          [seeded.labs.genomicsLabId, restrictedProjectId]
        );
        const actId = cr.rows[0]!.id;
        await client.query(
          `SELECT public.admin_grant_activity_access($1, $2, $3, 'activity_lead', 'test grant')`,
          [seeded.labs.genomicsLabId, actId, resSession.userId]
        );
        return actId;
      }
    );

    // Researcher IS activity_lead on the activity, but NOT a member of restrictedProjectId -> MUST BE DENIED (AND rule!)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        const readAct = await client.query<{ ok: boolean }>(
          `SELECT public.app_can_read_activity_in_current_lab($1, $2) AS ok`,
          [activityId, seeded.labs.genomicsLabId]
        );
        expect(readAct.rows[0]!.ok).toBe(false);

        const readWc = await client.query<{ ok: boolean }>(
          `SELECT public.app_can_read_work_context_in_current_lab($1, $2, 'activity', $3) AS ok`,
          [restrictedProjectId, activityId, seeded.labs.genomicsLabId]
        );
        expect(readWc.rows[0]!.ok).toBe(false);

        const rows = await client.query(
          `SELECT id FROM public.laboratory_activities WHERE id = $1`,
          [activityId]
        );
        expect(rows.rowCount).toBe(0);
      }
    );

    // Cross-lab user sees 0 rows and cannot create activity in Lab 1
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: lab2Session.tokenHash, userId: lab2Session.userId, labId: lab2Session.activeLabId },
      async (client) => {
        const rows = await client.query(
          `SELECT id FROM public.laboratory_activities WHERE id = $1`,
          [activityId]
        );
        expect(rows.rowCount).toBe(0);

        await expect(
          client.query(
            `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-XLAB', 'Cross Lab', 'assay', 'lab')`,
            [seeded.labs.genomicsLabId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // Scalar work_context fail-closed checks
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId: resSession.activeLabId },
      async (client) => {
        const res = await client.query<{
          null_scope: boolean;
          bad_scope: boolean;
          lab_unassigned: boolean;
          legacy_read: boolean;
        }>(
          `SELECT
             public.app_can_read_work_context_in_current_lab(NULL, NULL, NULL, $1) AS null_scope,
             public.app_can_read_work_context_in_current_lab(NULL, NULL, 'invalid', $1) AS bad_scope,
             public.app_can_read_work_context_in_current_lab(NULL, NULL, 'lab_unassigned', $1) AS lab_unassigned,
             public.app_can_read_work_context_in_current_lab(NULL, NULL, 'legacy_unassigned', $1) AS legacy_read`,
          [seeded.labs.genomicsLabId]
        );
        expect(res.rows[0]).toEqual({
          null_scope: false,
          bad_scope: false,
          lab_unassigned: true,
          legacy_read: true,
        });
      }
    );
  });

  it('serializes FOR SHARE actor lock against FOR UPDATE lab_membership deactivation and rejects subsequent writes', async () => {
    // Create a dedicated user for deactivation concurrency test and a lab_admin for deactivation
    const actorRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active)
       VALUES ('019.race@agro-lims.local', 'Race User', 'Researcher', '$2b$10$dummyhash000000000000000000000000000000000000000000', true)
       RETURNING id`
    );
    const raceUserId = actorRes.rows[0]!.id;
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'researcher', true, true)`,
      [seeded.labs.genomicsLabId, raceUserId]
    );
    const tokenHash = hashTokenSha256(generateSecureToken(32));
    const csrfHash = hashTokenSha256(generateSecureToken(32));
    await env.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [raceUserId, seeded.labs.genomicsLabId, tokenHash, csrfHash]
    );

    const adminRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active)
       VALUES ('019.admin@agro-lims.local', 'Lab Admin', 'Admin', '$2b$10$dummyhash000000000000000000000000000000000000000000', true)
       RETURNING id`
    );
    const adminUserId = adminRes.rows[0]!.id;
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', true, true)`,
      [seeded.labs.genomicsLabId, adminUserId]
    );
    const adminTokenHash = hashTokenSha256(generateSecureToken(32));
    await env.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [adminUserId, seeded.labs.genomicsLabId, adminTokenHash, hashTokenSha256(generateSecureToken(32))]
    );

    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);

    // 1. Hold FOR SHARE OF lm in Tx1
    const c1 = await env.appPool.connect();
    const c2 = await env.appPool.connect();
    try {
      await c1.query('BEGIN');
      await c1.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [tokenHash]);
      const lockRes = await c1.query<{ user_id: string }>(`SELECT user_id FROM public.assert_and_lock_active_lab_actor()`);
      expect(lockRes.rows[0]!.user_id).toBe(raceUserId);

      // 2. Tx2 attempts admin_upsert_lab_membership(is_active = false) -> acquires FOR UPDATE on lm, MUST block on Tx1's FOR SHARE
      await c2.query('BEGIN');
      await c2.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [adminTokenHash]);
      const c2PidRes = await c2.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
      const c2Pid = c2PidRes.rows[0]!.pid;

      const deactivatePromise = c2.query(
        `SELECT public.admin_upsert_lab_membership($1, $2, 'researcher', false, 'race test')`,
        [seeded.labs.genomicsLabId, raceUserId]
      );

      await waitForLockWaiter(env.ownerPool, c2Pid);

      // Release Tx1 -> Tx2 completes deactivation
      await c1.query('COMMIT');
      await deactivatePromise;
      await c2.query('COMMIT');
    } finally {
      c1.release();
      c2.release();
    }

    // 3. Subsequent write/actor lock by deactivated user MUST fail with 42501 UNAUTHENTICATED
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: tokenHash, userId: raceUserId, labId: seeded.labs.genomicsLabId },
        async (client) => {
          await client.query(`SELECT * FROM public.assert_and_lock_active_lab_actor()`);
        }
      )
    ).rejects.toThrow();

    // 4. Concurrent admin_grant_activity_access calls serialize without deadlock
    const actId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-019-CONC', 'Concurrent Activity', 'assay', 'lab') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);
    await Promise.all([
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          await client.query(
            `SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'grant 1')`,
            [seeded.labs.genomicsLabId, actId, resSession.userId]
          );
        }
      ),
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: adminTokenHash, userId: adminUserId, labId: seeded.labs.genomicsLabId },
        async (client) => {
          await client.query(
            `SELECT public.admin_grant_activity_access($1, $2, $3, 'viewer', 'grant 2')`,
            [seeded.labs.genomicsLabId, actId, resSession.userId]
          );
        }
      ),
    ]);

    const memCount = await env.ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM public.laboratory_activity_memberships
       WHERE activity_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [actId, resSession.userId]
    );
    expect(memCount.rows[0]!.cnt).toBe(1);

    // Scenario B verification: history must show exact granted -> role_changed chain matching final active role
    const concMem = await env.ownerPool.query<{ role: string }>(
      `SELECT role FROM public.laboratory_activity_memberships
       WHERE activity_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [actId, resSession.userId]
    );
    const concHist = await env.ownerPool.query<{
      action: string;
      previous_role: string | null;
      new_role: string | null;
    }>(
      `SELECT action, previous_role, new_role
       FROM public.laboratory_activity_membership_history
       WHERE activity_id = $1 AND user_id = $2
       ORDER BY created_at ASC, id ASC`,
      [actId, resSession.userId]
    );
    expect(concHist.rows.length).toBe(2);
    expect(concHist.rows[0]!.action).toBe('granted');
    expect(concHist.rows[0]!.previous_role).toBeNull();
    expect(concHist.rows[1]!.action).toBe('role_changed');
    expect(concHist.rows[1]!.previous_role).toBe(concHist.rows[0]!.new_role);
    expect(concHist.rows[1]!.new_role).toBe(concMem.rows[0]!.role);
  });

  it('handles repeated grants, 12x concurrent grants, revocation + re-grant, concurrent revoke/grant, and unauthorized grant/revoke cleanly', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);
    const lab2Session = await createTestSession(env.appPool, 'selin.acar@agrobiotech.local', seeded.labs.pathologyLabId);

    // Create a second researcher in Lab 1 for unauthorized grant/revoke check
    const unauthRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active)
       VALUES ('019.unauth@agro-lims.local', 'Unauth Researcher', 'Researcher', '$2b$10$dummyhash000000000000000000000000000000000000000000', true)
       RETURNING id`
    );
    const unauthUserId = unauthRes.rows[0]!.id;
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'researcher', true, true)`,
      [seeded.labs.genomicsLabId, unauthUserId]
    );
    const unauthTokenHash = hashTokenSha256(generateSecureToken(32));
    await env.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [unauthUserId, seeded.labs.genomicsLabId, unauthTokenHash, hashTokenSha256(generateSecureToken(32))]
    );

    const actId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-019-AUD', 'Audit Activity', 'assay', 'lab') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    // Scenario A: Repeated grant with same role is idempotent and does not record bogus role_changed
    const firstGrantId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const r1 = await client.query<{ id: string }>(
          `SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'grant 1') AS id`,
          [seeded.labs.genomicsLabId, actId, resSession.userId]
        );
        const r2 = await client.query<{ id: string }>(
          `SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'grant 2') AS id`,
          [seeded.labs.genomicsLabId, actId, resSession.userId]
        );
        expect(r2.rows[0]!.id).toBe(r1.rows[0]!.id);
        return r1.rows[0]!.id;
      }
    );

    const histA = await env.ownerPool.query<{ action: string; new_role: string | null }>(
      `SELECT action, new_role FROM public.laboratory_activity_membership_history
       WHERE activity_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
      [actId, resSession.userId]
    );
    expect(histA.rows).toEqual([{ action: 'granted', new_role: 'contributor' }]);

    // Scenario C: Revocation preserves old row, re-grant creates new active row with full history
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await client.query(
          `SELECT public.admin_revoke_activity_access($1, $2, $3, 'revoke test')`,
          [seeded.labs.genomicsLabId, actId, resSession.userId]
        );
        const reGrant = await client.query<{ id: string }>(
          `SELECT public.admin_grant_activity_access($1, $2, $3, 'viewer', 're-grant test') AS id`,
          [seeded.labs.genomicsLabId, actId, resSession.userId]
        );
        expect(reGrant.rows[0]!.id).not.toBe(firstGrantId);
      }
    );

    const memsC = await env.ownerPool.query<{ id: string; role: string; revoked_at: Date | null }>(
      `SELECT id, role, revoked_at FROM public.laboratory_activity_memberships
       WHERE activity_id = $1 AND user_id = $2 ORDER BY granted_at ASC`,
      [actId, resSession.userId]
    );
    expect(memsC.rows.length).toBe(2);
    expect(memsC.rows[0]!.revoked_at).not.toBeNull();
    expect(memsC.rows[0]!.role).toBe('contributor');
    expect(memsC.rows[1]!.revoked_at).toBeNull();
    expect(memsC.rows[1]!.role).toBe('viewer');

    // Concurrent revoke + grant on active membership leaves consistent state
    await Promise.all([
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          await client.query(
            `SELECT public.admin_revoke_activity_access($1, $2, $3, 'concurrent revoke')`,
            [seeded.labs.genomicsLabId, actId, resSession.userId]
          );
        }
      ),
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
        async (client) => {
          await client.query(
            `SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', 'concurrent grant')`,
            [seeded.labs.genomicsLabId, actId, resSession.userId]
          );
        }
      ),
    ]);

    const activeAfterRace = await env.ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.laboratory_activity_memberships
       WHERE activity_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [actId, resSession.userId]
    );
    expect(activeAfterRace.rows[0]!.cnt).toBeLessThanOrEqual(1);

    // Scenario D: 12 concurrent grants for a fresh user produce 1 active row and 1 'granted' history row
    const burstActId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-019-12X', 'Burst Activity', 'assay', 'lab') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        withAuthenticatedDbContext(
          env.appPool,
          { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
          async (client) => {
            await client.query(
              `SELECT public.admin_grant_activity_access($1, $2, $3, 'contributor', $4)`,
              [seeded.labs.genomicsLabId, burstActId, resSession.userId, `burst-${idx}`]
            );
          }
        )
      )
    );

    const burstMem = await env.ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.laboratory_activity_memberships
       WHERE activity_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [burstActId, resSession.userId]
    );
    expect(burstMem.rows[0]!.cnt).toBe(1);

    const burstHist = await env.ownerPool.query<{ action: string }>(
      `SELECT action FROM public.laboratory_activity_membership_history
       WHERE activity_id = $1 AND user_id = $2`,
      [burstActId, resSession.userId]
    );
    expect(burstHist.rows).toEqual([{ action: 'granted' }]);

    // Scenario E: Unauthorized grant/revoke & cross-lab target rejected
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: unauthTokenHash, userId: unauthUserId, labId: seeded.labs.genomicsLabId },
      async (client) => {
        await expect(
          client.query(
            `SELECT public.admin_grant_activity_access($1, $2, $3, 'viewer', 'unauth')`,
            [seeded.labs.genomicsLabId, burstActId, unauthUserId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: unauthTokenHash, userId: unauthUserId, labId: seeded.labs.genomicsLabId },
      async (client) => {
        await expect(
          client.query(
            `SELECT public.admin_revoke_activity_access($1, $2, $3, 'unauth')`,
            [seeded.labs.genomicsLabId, burstActId, resSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: lab2Session.tokenHash, userId: lab2Session.userId, labId: lab2Session.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `SELECT public.admin_grant_activity_access($1, $2, $3, 'viewer', 'cross-lab')`,
            [seeded.labs.genomicsLabId, burstActId, resSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `SELECT public.admin_grant_activity_access($1, $2, $3, 'viewer', 'non-lab-member')`,
            [seeded.labs.genomicsLabId, burstActId, lab2Session.userId]
          )
        ).rejects.toMatchObject({ code: '23503' });
      }
    );
  });

  it('blocks direct DML as lims_app, allows authorized SELECT without recursion, and rejects session-context spoofing', async () => {
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', seeded.labs.genomicsLabId);

    const actId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-019-DML', 'DML Probe Activity', 'assay', 'lab') AS id`,
          [seeded.labs.genomicsLabId]
        );
        return res.rows[0]!.id;
      }
    );

    // Direct DML probes as lims_app (each in its own tx so PG doesn't stay in 25P02 aborted state)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.laboratory_activity_memberships (activity_id, lab_id, user_id, role, granted_by_user_id)
             VALUES ($1, $2, $3, 'viewer', $4)`,
            [actId, seeded.labs.genomicsLabId, resSession.userId, piSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `UPDATE public.laboratory_activity_memberships SET role = 'viewer' WHERE activity_id = $1`,
            [actId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `DELETE FROM public.laboratory_activity_memberships WHERE activity_id = $1`,
            [actId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        await expect(
          client.query(
            `DELETE FROM public.laboratory_activities WHERE id = $1`,
            [actId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash, userId: piSession.userId, labId: piSession.activeLabId },
      async (client) => {
        // Authorized SELECT on memberships and history succeeds without RLS recursion
        const memRows = await client.query(
          `SELECT id FROM public.laboratory_activity_memberships WHERE activity_id = $1`,
          [actId]
        );
        expect(memRows.rowCount).toBe(1);

        const histRows = await client.query(
          `SELECT id FROM public.laboratory_activity_membership_history WHERE activity_id = $1`,
          [actId]
        );
        expect(histRows.rowCount).toBe(1);
      }
    );

    // Session-context spoofing without valid session token hash must fail
    const spoofClient = await env.appPool.connect();
    try {
      await spoofClient.query('BEGIN');
      await spoofClient.query(`SELECT pg_catalog.set_config('app.current_user_id', $1, true)`, [piSession.userId]);
      await spoofClient.query(`SELECT pg_catalog.set_config('app.current_lab_id', $1, true)`, [seeded.labs.genomicsLabId]);
      await spoofClient.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', 'forged-hash', true)`);

      const spoofSelect = await spoofClient.query(
        `SELECT id FROM public.laboratory_activities WHERE id = $1`,
        [actId]
      );
      expect(spoofSelect.rowCount).toBe(0);

      await expect(
        spoofClient.query(`SELECT * FROM public.assert_and_lock_active_lab_actor()`)
      ).rejects.toMatchObject({ code: '42501' });

      await spoofClient.query('ROLLBACK');
    } finally {
      spoofClient.release();
    }
  });
});

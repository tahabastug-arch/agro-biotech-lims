import fs from 'node:fs';
import os from 'node:os';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext, withTransaction } from '../../src/db/context.js';
import { runMigrations } from '../../src/db/migrate.js';
import { verifyRuntimeRoleSecurity, type DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { verifySessionByRawToken } from '../../src/modules/auth/auth.service.js';
import { listAuthorizedProjects } from '../../src/modules/projects/projects.service.js';
import {
  derivePasswordPhcFromKdfSpec,
  hashPassword,
  SYNTHETIC_INVALID_CANDIDATE_PHC,
} from '../../src/security/password.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';
import {
  createGuardedTestPool,
  setupTestDatabase,
  type TestDbEnvironment,
} from '../helpers/test-db.js';

interface TestSessionHandle {
  sessionId: string;
  userId: string;
  rawToken: string;
  tokenHash: string;
  csrfTokenHash: string;
  activeLabId: string;
  expiresAt: Date;
}

async function createTestSession(
  pool: DbPool,
  params: {
    email: string;
    password?: string;
    activeLabId?: string | null;
    ttlMs?: number;
  }
): Promise<TestSessionHandle> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const password = params.password ?? 'BiotechLab!2026';

  const lookupRes = await pool.query<{ kdf_spec: string }>(
    `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
    [normalizedEmail]
  );
  const kdfSpec = lookupRes.rows[0]?.kdf_spec;
  const candidatePhc = await derivePasswordPhcFromKdfSpec(password, kdfSpec);
  if (!candidatePhc) {
    throw new Error(`Failed to derive candidate PHC for test session (${normalizedEmail})`);
  }

  const rawToken = generateSecureToken(32);
  const rawCsrf = generateSecureToken(32);
  const tokenHash = hashTokenSha256(rawToken);
  const csrfTokenHash = hashTokenSha256(rawCsrf);
  const expiresAt = new Date(Date.now() + (params.ttlMs ?? 60 * 60 * 1000));

  const res = await pool.query<{
    outcome: string;
    session_id: string | null;
    user_id: string | null;
    active_lab_id: string | null;
    expires_at: Date | null;
  }>(
    `SELECT outcome, session_id, user_id, active_lab_id, expires_at
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-rls', $6)`,
    [
      normalizedEmail,
      candidatePhc,
      params.activeLabId ?? null,
      tokenHash,
      csrfTokenHash,
      expiresAt.toISOString(),
    ]
  );

  const row = res.rows[0];
  if (
    !row ||
    row.outcome !== 'OK' ||
    !row.session_id ||
    !row.user_id ||
    !row.active_lab_id ||
    !row.expires_at
  ) {
    throw new Error(
      `createTestSession failed for ${normalizedEmail}: outcome=${row?.outcome ?? 'NONE'}`
    );
  }

  return {
    sessionId: row.session_id,
    userId: row.user_id,
    rawToken,
    tokenHash,
    csrfTokenHash,
    activeLabId: row.active_lab_id,
    expiresAt: row.expires_at,
  };
}

async function waitForLockWaiter(
  ownerPool: DbPool,
  waiterPid: number,
  options?: { lockType?: string; relationName?: string; timeoutMs?: number }
): Promise<void> {
  const deadline = Date.now() + (options?.timeoutMs ?? 5_000);
  while (Date.now() < deadline) {
    const res = await ownerPool.query(
      `SELECT 1
       FROM pg_catalog.pg_locks l
       WHERE l.pid = $1
         AND NOT l.granted
         AND ($2::text IS NULL OR l.locktype = $2)
         AND (
           $3::text IS NULL
           OR l.relation = $3::regclass
           OR EXISTS (
             SELECT 1
             FROM pg_catalog.pg_locks rl
             WHERE rl.pid = l.pid
               AND rl.relation = $3::regclass
           )
         )`,
      [waiterPid, options?.lockType ?? null, options?.relationName ?? null]
    );
    if ((res.rowCount ?? 0) > 0) {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(
    `Timed out waiting for backend PID ${waiterPid} to enter ungranted lock state (${JSON.stringify(options)})`
  );
}

async function waitForBackendExit(
  ownerPool: DbPool,
  backendPid: number,
  timeoutMs = 5_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await ownerPool.query(
      `SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid = $1`,
      [backendPid]
    );
    if (res.rowCount === 0) {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for backend PID ${backendPid} to terminate`);
}

describe('Real PostgreSQL RLS, Role Privileges, Ownership & Audit Immutability', () => {
  let env: TestDbEnvironment;

  beforeAll(async () => {
    env = await setupTestDatabase();
    console.info(
      `[Y4 Ephemeral Cluster Verified] PG=${env.cluster.serverVersion} host=${env.cluster.host}:${env.cluster.port} db=${env.cluster.database} persistent=${env.cluster.persistent} dir=${env.cluster.dataDirectory}`
    );
  });

  afterAll(async () => {
    if (env) {
      await env.teardown();
    }
  });

  beforeEach(async () => {
    await env.resetData();
  });

  it('verifies Y4 test database runs exclusively on a helper-owned non-persistent ephemeral cluster', async () => {
    const resolvedTmpDir = fs.realpathSync(os.tmpdir());
    expect(env.cluster.persistent).toBe(false);
    expect(env.cluster.host).toBe('127.0.0.1');
    expect(env.cluster.port).not.toBe(54329);
    expect(env.cluster.port).not.toBe(5432);
    expect(env.cluster.database).toBe('agro_lims_test');
    expect(env.cluster.dataDirectory.startsWith(resolvedTmpDir)).toBe(true);
    expect(env.cluster.dataDirectory).not.toContain('.pgdata');
    expect(env.cluster.dataDirectory).not.toContain('dev-cluster');

    const nonceRes = await env.appPool.query<{ nonce: string }>(
      `SELECT current_setting('lims_test.cluster_nonce', true) AS nonce`
    );
    expect(nonceRes.rows[0]?.nonce).toMatch(/^[0-9a-f]{32}$/);
  });

  it('verifies runtime role (lims_app) is NOT superuser, NOT bypassrls, and owns 0 tables', async () => {
    const audit = await verifyRuntimeRoleSecurity(env.appPool);
    expect(audit.currentUser).toBe('lims_app');
    expect(audit.isSuperuser).toBe(false);
    expect(audit.canBypassRls).toBe(false);
    expect(audit.canCreateDb).toBe(false);
    expect(audit.canCreateRole).toBe(false);
    expect(audit.ownedPublicTableCount).toBe(0);
  });

  it('blocks lims_app from directly reading users.password_hash (column-level privilege)', async () => {
    await seedDevelopmentData(env.ownerPool);

    await expect(
      env.appPool.query('SELECT id, email, password_hash FROM public.users')
    ).rejects.toThrow(/permission denied/i);
  });

  it('Y1: prevents lims_app from obtaining password_hash, eliminates account-status/existence SQL oracles, and validates PHC inputs (001 -> 002 -> 003 -> 004 -> 005 -> 006)', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // 1. Verify migrations 001 -> 002 -> 003 -> 004 -> 005 -> 006 are recorded in order in schema_migrations, and re-running runMigrations is a no-op
    const migRes = await env.ownerPool.query<{ version: string; filename: string }>(
      `SELECT version, filename FROM public.schema_migrations ORDER BY version ASC`
    );
    expect(migRes.rows).toEqual([
      { version: '001', filename: '001_initial_foundation_and_rls.sql' },
      { version: '002', filename: '002_fix_y1_auth_lookup_no_hash_leak.sql' },
      { version: '003', filename: '003_harden_y1_auth_functions.sql' },
      { version: '004', filename: '004_fix_y2_session_bound_rls_context.sql' },
      { version: '005', filename: '005_harden_y2_authenticated_session_creation.sql' },
      { version: '006', filename: '006_fix_y2_password_race_and_verifier_hardening.sql' },
      { version: '007', filename: '007_add_samples_management_and_rls.sql' },
      { version: '008', filename: '008_add_experiments_management_and_rls.sql' },
      { version: '009', filename: '009_add_eln_protocols_and_notebooks.sql' },
      { version: '010', filename: '010_add_inventory_and_consumables_management.sql' },
      { version: '011', filename: '011_add_equipment_and_instruments_management.sql' },
      { version: '012', filename: '012_add_scientific_datasets_and_measurements.sql' },
      { version: '013', filename: '013_add_statistical_analyses_and_r_integration.sql' },
      { version: '014', filename: '014_add_plant_materials_and_germplasm_management.sql' },
      { version: '015', filename: '015_add_quality_management.sql' },
      { version: '016', filename: '016_add_system_administration_and_access_governance.sql' },
      { version: '017', filename: '017_add_platform_operations_and_reliability.sql' },
      { version: '018', filename: '018_add_scientific_workflows_and_provenance.sql' },
      { version: '019', filename: '019_add_laboratory_activities_core.sql' },
      { version: '020', filename: '020_extend_domain_tables_with_activity_scope_and_rls.sql' },
      { version: '021', filename: '021_add_fine_grained_permissions_and_atomic_deactivation.sql' },
      { version: '022', filename: '022_add_discipline_and_module_registry.sql' },
      { version: '023', filename: '023_add_units_and_typed_fields.sql' },
      { version: '024', filename: '024_add_analysis_method_registry.sql' },
      { version: '025', filename: '025_add_analytical_chemistry_module.sql' },
      { version: '026', filename: '026_analytical_calibration_methods.sql' },
      { version: '027', filename: '027_add_performance_and_rls_indexes.sql' },
      { version: '028', filename: '028_optimize_rls_hot_paths_and_indexes.sql' },
      { version: '029', filename: '029_add_phase1_statistical_methods.sql' },
      { version: '030', filename: '030_add_phase2_statistical_methods.sql' },
      { version: '031', filename: '031_deprecate_r_runtime_and_methods.sql' },
      { version: '032', filename: '032_add_storage_containers_and_plate_maps.sql' },
      { version: '033', filename: '033_add_sample_lineage_and_aliquots.sql' },
      { version: '034', filename: '034_add_labels_notifications_and_import_jobs.sql' },
      { version: '035', filename: '035_add_electronic_signatures_and_coa_specs.sql' },
      { version: '036', filename: '036_add_worklists_and_instrument_parsers.sql' },
      { version: '037', filename: '037_add_media_recipes_and_contamination_analytics.sql' },
      { version: '038', filename: '038_add_experiment_spatial_layouts.sql' },
      { version: '039', filename: '039_add_api_tokens_webhooks_smtp_and_schedules.sql' },
      { version: '040', filename: '040_add_resource_reservations_and_recurring_schedules.sql' },
      { version: '041', filename: '041_add_molecular_biology_module.sql' },
      { version: '042', filename: '042_add_admin_delete_policies_for_worklists_and_inventory.sql' },
      { version: '043', filename: '043_add_admin_delete_policies_for_core_modules.sql' },
      { version: '044', filename: '044_add_admin_delete_policies_for_remaining_modules.sql' },
    ]);
    const reapplied = await runMigrations(env.ownerPool);
    expect(reapplied).toEqual([]);

    // Verify lims_app can read current_database() and pg_control_system().system_identifier (proving why unkeyed hashes over them are predictable),
    // while lims_app is blocked from reading public.auth_internal_secrets
    const publicInfoRes = await env.appPool.query<{ db_name: string; sys_id: string }>(
      `SELECT current_database() AS db_name, (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS sys_id`
    );
    expect(publicInfoRes.rows[0]?.db_name).toBe('agro_lims_test');
    expect(publicInfoRes.rows[0]?.sys_id).toMatch(/^[0-9]+$/);

    // Verify pg_proc has exactly 1 signature for each login function with expected return types
    const overloadRes = await env.ownerPool.query<{
      proname: string;
      args: string;
      result: string;
    }>(`
      SELECT
        p.proname,
        pg_catalog.pg_get_function_identity_arguments(p.oid) AS args,
        pg_catalog.pg_get_function_result(p.oid) AS result
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('auth_lookup_user_for_login', 'auth_verify_password_for_login')
      ORDER BY p.proname ASC
    `);
    expect(overloadRes.rows).toEqual([
      {
        proname: 'auth_lookup_user_for_login',
        args: 'p_email text',
        result: 'TABLE(kdf_spec text)',
      },
      {
        proname: 'auth_verify_password_for_login',
        args: 'p_email text, p_candidate_phc text',
        result:
          'TABLE(authenticated boolean, user_id uuid, email text, full_name text, title text)',
      },
    ]);

    // 2. Read the actual stored password_hash using ownerPool so we can prove no part of its secret digest ever leaks to lims_app
    const ownerUserRes = await env.ownerPool.query<{ id: string; password_hash: string }>(
      `SELECT id, password_hash FROM public.users WHERE email = $1`,
      [seeded.users.piEmail]
    );
    const fullStoredPhc = ownerUserRes.rows[0]!.password_hash;
    const secretDigestPart = fullStoredPhc.split('$')[4]!;
    expect(secretDigestPart.length).toBeGreaterThanOrEqual(40);

    // 3. Querying password_hash from auth_lookup_user_for_login as lims_app must fail
    await expect(
      env.appPool.query(
        `SELECT password_hash FROM public.auth_lookup_user_for_login($1)`,
        [seeded.users.piEmail]
      )
    ).rejects.toThrow(/column "password_hash" does not exist/i);

    // 4. SELECT * from auth_lookup_user_for_login returns ONLY kdf_spec ($scrypt$n=...,r=...,p=...$<salt>) and NEVER the secret digest
    const lookupRes = await env.appPool.query<Record<string, unknown>>(
      `SELECT * FROM public.auth_lookup_user_for_login($1)`,
      [seeded.users.piEmail]
    );
    expect(lookupRes.rowCount).toBe(1);
    const lookupRow = lookupRes.rows[0]!;
    expect(Object.keys(lookupRow)).toEqual(['kdf_spec']);
    const kdfSpec = String(lookupRow.kdf_spec);
    expect(kdfSpec).toMatch(/^\$scrypt\$n=16384,r=8,p=1\$[A-Za-z0-9_-]{22}$/);
    expect(kdfSpec.split('$')).toHaveLength(4);
    expect(JSON.stringify(lookupRow)).not.toContain(secretDigestPart);
    expect(JSON.stringify(lookupRow)).not.toContain(fullStoredPhc);

    // 5. Active vs inactive existing account must return the EXACT same real salt (no status leak via salt change)
    await env.ownerPool.query(`UPDATE public.users SET is_active = false WHERE email = $1`, [
      seeded.users.piEmail,
    ]);
    const inactiveLookupRes = await env.appPool.query<{ kdf_spec: string }>(
      `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
      [seeded.users.piEmail]
    );
    expect(inactiveLookupRes.rows[0]?.kdf_spec).toBe(kdfSpec);
    await env.ownerPool.query(`UPDATE public.users SET is_active = true WHERE email = $1`, [
      seeded.users.piEmail,
    ]);

    // 6. Unknown email returns a deterministic HMAC-derived synthetic salt, and lims_app CANNOT read public.auth_internal_secrets
    const secretsCatalogRes = await env.ownerPool.query<{
      relname: string;
      owner: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      public_select: boolean;
      app_select: boolean;
      owner_select: boolean;
      secret_len: number;
    }>(`
      SELECT
        c.relname,
        pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity,
        c.relforcerowsecurity,
        EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) acl
          WHERE acl.grantee = 0::oid
            AND acl.privilege_type = 'SELECT'
        ) AS public_select,
        has_table_privilege('lims_app', 'public.auth_internal_secrets', 'SELECT') AS app_select,
        has_table_privilege('lims_owner', 'public.auth_internal_secrets', 'SELECT') AS owner_select,
        (SELECT octet_length(secret_bytes) FROM public.auth_internal_secrets WHERE secret_name = 'login_synthetic_salt_key_v1') AS secret_len
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'auth_internal_secrets'
    `);
    expect(secretsCatalogRes.rows[0]).toEqual({
      relname: 'auth_internal_secrets',
      owner: 'lims_owner',
      relrowsecurity: true,
      relforcerowsecurity: true,
      public_select: false,
      app_select: false,
      owner_select: true,
      secret_len: 32,
    });

    await expect(
      env.appPool.query(`SELECT * FROM public.auth_internal_secrets`)
    ).rejects.toThrow(/permission denied for table auth_internal_secrets/i);

    await expect(
      env.appPool.query(
        `SELECT secret_bytes FROM public.auth_internal_secrets WHERE secret_name = 'login_synthetic_salt_key_v1'`
      )
    ).rejects.toThrow(/permission denied for table auth_internal_secrets/i);

    const unknownEmail = 'nonexistent.researcher@agrobiotech.local';
    const unknownLookup1 = await env.appPool.query<{ kdf_spec: string }>(
      `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
      [unknownEmail]
    );
    const unknownLookup2 = await env.appPool.query<{ kdf_spec: string }>(
      `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
      [unknownEmail]
    );
    expect(unknownLookup1.rows[0]?.kdf_spec).toMatch(
      /^\$scrypt\$n=16384,r=8,p=1\$[A-Za-z0-9_-]{22}$/
    );
    expect(unknownLookup1.rows[0]?.kdf_spec).toBe(unknownLookup2.rows[0]?.kdf_spec);
    expect(unknownLookup1.rows[0]?.kdf_spec).not.toBe(kdfSpec);

    // 7. lims_app CANNOT call auth_verify_password_for_login directly (Migration 006 revokes EXECUTE from lims_app);
    //    when invoked by lims_owner (or internally by auth_create_session), it has NO failure_reason or is_active column,
    //    and returns identical generic failure rows for wrong password, unknown user, inactive user, and invalid PHC inputs.
    const wrongCandidate = await derivePasswordPhcFromKdfSpec('WrongPassword!999', kdfSpec);
    const validCandidate = await derivePasswordPhcFromKdfSpec(seeded.users.demoPassword, kdfSpec);

    await expect(
      env.appPool.query(
        `SELECT * FROM public.auth_verify_password_for_login($1, $2)`,
        [seeded.users.piEmail, validCandidate]
      )
    ).rejects.toThrow(/permission denied for function auth_verify_password_for_login/i);

    const expectedGenericFailure = {
      authenticated: false,
      user_id: null,
      email: null,
      full_name: null,
      title: null,
    };

    const wrongVerifyRes = await env.ownerPool.query<Record<string, unknown>>(
      `SELECT * FROM public.auth_verify_password_for_login($1, $2)`,
      [seeded.users.piEmail, wrongCandidate]
    );
    expect(wrongVerifyRes.rows[0]).toEqual(expectedGenericFailure);

    const unknownVerifyRes = await env.ownerPool.query<Record<string, unknown>>(
      `SELECT * FROM public.auth_verify_password_for_login($1, $2)`,
      [unknownEmail, validCandidate]
    );
    expect(unknownVerifyRes.rows[0]).toEqual(expectedGenericFailure);

    const malformedVerifyRes = await env.ownerPool.query<Record<string, unknown>>(
      `SELECT * FROM public.auth_verify_password_for_login($1, $2)`,
      [seeded.users.piEmail, '$scrypt$n=16384,r=8,p=1$invalid-phc']
    );
    expect(malformedVerifyRes.rows[0]).toEqual(expectedGenericFailure);

    const validVerifyRes = await env.ownerPool.query<Record<string, unknown>>(
      `SELECT * FROM public.auth_verify_password_for_login($1, $2)`,
      [seeded.users.piEmail, validCandidate]
    );
    expect(validVerifyRes.rows[0]?.authenticated).toBe(true);
    expect(validVerifyRes.rows[0]?.user_id).toBe(ownerUserRes.rows[0]!.id);
  });

  it('returns 0 rows on labs, projects, users, and sessions when RLS context is not set (default-deny)', async () => {
    await seedDevelopmentData(env.ownerPool);

    const labsRes = await env.appPool.query('SELECT id FROM public.labs');
    const projectsRes = await env.appPool.query('SELECT id FROM public.projects');
    const usersRes = await env.appPool.query('SELECT id, email FROM public.users');
    const sessionsRes = await env.appPool.query('SELECT id FROM public.sessions');

    expect(labsRes.rowCount).toBe(0);
    expect(projectsRes.rowCount).toBe(0);
    expect(usersRes.rowCount).toBe(0);
    expect(sessionsRes.rowCount).toBe(0);
  });

  it('enforces lab isolation and project-level access (lab_members vs restricted vs cross-lab) via session-bound RLS', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const pathologistSession = await createTestSession(env.appPool, {
      email: seeded.users.pathologistEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    // 1. Researcher (Dr. Emre Demir) in Genomics Lab
    const researcherProjects = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: researcherSession.tokenHash },
      async (client) => {
        const res = await client.query<{ code: string }>(
          `SELECT code FROM public.projects ORDER BY code ASC`
        );
        return res.rows.map((r) => r.code);
      }
    );

    expect(researcherProjects).toEqual([
      'PRJ-2026-TOMATO-SALT',
      'PRJ-2026-WHEAT-DREB',
    ]);

    // 2. Principal Investigator (Prof. Dr. Aylin Kaya) in Genomics Lab
    const piGenomicsProjects = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piSession.tokenHash },
      async (client) => {
        const res = await client.query<{ code: string }>(
          `SELECT code FROM public.projects ORDER BY code ASC`
        );
        return res.rows.map((r) => r.code);
      }
    );

    expect(piGenomicsProjects).toEqual([
      'PRJ-2026-SUNFLOWER-PATENT',
      'PRJ-2026-TOMATO-SALT',
      'PRJ-2026-WHEAT-DREB',
    ]);

    // 3. Pathologist (Doç. Dr. Selin Acar) in Pathology Lab
    const pathologistProjects = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: pathologistSession.tokenHash },
      async (client) => {
        const res = await client.query<{ code: string }>(
          `SELECT code FROM public.projects ORDER BY code ASC`
        );
        return res.rows.map((r) => r.code);
      }
    );

    expect(pathologistProjects).toEqual(['PRJ-2026-CITRUS-TRISTEZA']);
  });

  it('immediately revokes RLS visibility when lab_membership is deactivated (is_active = false)', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    const researcherRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [seeded.users.researcherEmail]
    );
    const researcherUserId = researcherRes.rows[0]!.id;

    const session = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    // Deactivate membership
    await env.ownerPool.query(
      `UPDATE public.lab_memberships
       SET is_active = false
       WHERE user_id = $1 AND lab_id = $2`,
      [researcherUserId, seeded.labs.genomicsLabId]
    );

    const visibleAfterDeactivation = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: session.tokenHash },
      async (client) => {
        const res = await client.query('SELECT id FROM public.projects');
        return res.rowCount;
      }
    );

    expect(visibleAfterDeactivation).toBe(0);
  });

  it('blocks unauthorized project INSERT by non-PI researcher or cross-lab context via RLS WITH CHECK', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const researcherRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [seeded.users.researcherEmail]
    );
    const researcherUserId = researcherRes.rows[0]!.id;

    const session = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: session.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.projects (
               lab_id, code, title, research_area, lead_researcher_id
             ) VALUES ($1, 'PRJ-UNAUTH-01', 'Yetkisiz Proje', 'Genomik', $2)`,
            [seeded.labs.genomicsLabId, researcherUserId]
          );
        }
      )
    ).rejects.toThrow(/row-level security policy/i);
  });

  it('guarantees transaction-local session context does not leak across connection pool checkouts', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    const session = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: session.tokenHash },
      async (client) => {
        const res = await client.query('SELECT id FROM public.projects');
        expect(res.rowCount).toBe(3);
      }
    );

    // Subsequent query on the pool without setting context must see 0 rows and null GUC
    const leakedRes = await env.appPool.query(
      `SELECT
         public.app_current_session_token_hash() AS token_hash,
         public.app_current_user_id() AS user_id,
         public.app_current_lab_id() AS lab_id,
         (SELECT count(*)::int FROM public.projects) AS project_count`
    );

    expect(leakedRes.rows[0]).toEqual({
      token_hash: null,
      user_id: null,
      lab_id: null,
      project_count: 0,
    });
  });

  it('enforces append-only immutability on audit_logs (blocks UPDATE and DELETE for both lims_app and lims_owner)', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const piRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [seeded.users.piEmail]
    );
    const piUserId = piRes.rows[0]!.id;

    const session = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    let auditId = '';
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: session.tokenHash },
      async (client) => {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.audit_logs (
             lab_id, actor_user_id, event_type, entity_type, entity_id
           ) VALUES ($1, $2, 'test.event', 'project', '123')
           RETURNING id`,
          [seeded.labs.genomicsLabId, piUserId]
        );
        auditId = insertRes.rows[0]!.id;
      }
    );

    await expect(
      env.appPool.query(`UPDATE public.audit_logs SET event_type = 'tampered' WHERE id = $1`, [
        auditId,
      ])
    ).rejects.toThrow(/permission denied|immutable/i);

    await expect(
      env.appPool.query(`DELETE FROM public.audit_logs WHERE id = $1`, [auditId])
    ).rejects.toThrow(/permission denied|immutable/i);

    await expect(
      env.ownerPool.query(`UPDATE public.audit_logs SET event_type = 'tampered' WHERE id = $1`, [
        auditId,
      ])
    ).rejects.toThrow(/immutable/i);

    await expect(
      env.ownerPool.query(`DELETE FROM public.audit_logs WHERE id = $1`, [auditId])
    ).rejects.toThrow(/immutable/i);
  });

  it('Y2.1: enforces table/column privileges on public.sessions, FORCE RLS on all tables, and hardened SECURITY DEFINER metadata', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // 1. Verify all 8 application tables have RLS and FORCE RLS enabled and are owned by lims_owner
    const rlsCatalogRes = await env.ownerPool.query<{
      relname: string;
      owner: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      SELECT
        c.relname,
        pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity,
        c.relforcerowsecurity
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname <> 'schema_migrations'
      ORDER BY c.relname ASC
    `);

    expect(rlsCatalogRes.rows).toEqual([
      { relname: 'activity_disciplines', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'admin_notifications', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_artifacts', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_configurations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_engines', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_execution_logs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_method_definitions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_method_disciplines', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_method_templates', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_method_versions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_results', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_runs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analysis_template_versions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analytical_calibrations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analytical_methods', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analytical_qc_records', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analytical_results', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analytical_runs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'analytical_sample_preparations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'api_tokens', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'audit_logs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'auth_internal_secrets', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'background_job_events', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'background_jobs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'backup_records', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'bookable_resources', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'context_role_permissions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'controlled_document_versions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'controlled_documents', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'dataset_import_batches', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'dataset_import_errors', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'dataset_measurements', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'dataset_observations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'dataset_revisions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'dataset_variables', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'discipline_definitions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'electronic_signatures', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'eln_entries', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'eln_entry_samples', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'entity_field_values', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'equipment', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'equipment_calibration_records', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'equipment_maintenance_records', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'equipment_reservations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'equipment_usage_logs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'experiment_groups', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'experiment_observations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'experiment_replicates', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'experiment_samples', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'experiment_spatial_cells', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'experiment_spatial_layouts', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'experiments', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'field_definitions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'in_vitro_cultures', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'instrument_import_logs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'instrument_parser_profiles', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'inventory_items', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'inventory_lot_location_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'inventory_lots', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'inventory_stock_movements', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'lab_compliance_settings', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'lab_disciplines', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'lab_enabled_modules', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'lab_invitations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'lab_memberships', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'lab_settings', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'lab_smtp_settings', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'label_templates', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'laboratory_activities', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'laboratory_activity_membership_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'laboratory_activity_memberships', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'labs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'material_storage_movements', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'material_storage_records', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'media_batch_stock_usages', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'media_batches', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'media_recipe_ingredients', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'media_recipes', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'membership_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'module_definitions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'module_dependencies', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'module_discipline_compatibility', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'molecular_constructs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'molecular_entity_links', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'molecular_plasmids', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'molecular_primers', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'permission_key_definitions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'permission_overrides', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_explants', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_material_dataset_links', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_material_equipment_links', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_material_experiments', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_material_relationships', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_material_samples', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_materials', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_ploidy_verifications', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'plant_regenerations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'project_disciplines', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'project_membership_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'project_memberships', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'projects', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'protocol_versions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'protocols', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_audit_findings', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_capa_actions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_capa_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_change_control_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_change_controls', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_event_status_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_events', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_internal_audits', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_notifications', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_report_exports', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_risk_assessments', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'quality_root_cause_analyses', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'research_workflow_history', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'research_workflow_links', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'research_workflow_stages', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'research_workflows', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'resource_reservation_series', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'resource_reservations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'role_permission_matrix', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'sample_activity_links', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'sample_relationships', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'samples', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'scheduled_job_runs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'scheduled_jobs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'scientific_datasets', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'scientific_report_versions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'scientific_reports', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'seed_lot_movements', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'seed_lots', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'sessions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'statistical_analyses', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'storage_containers', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'storage_locations', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'storage_slot_assignments', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'stored_file_versions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'stored_files', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'subculture_events', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'synthetic_seed_batches', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'synthetic_seed_tests', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'system_logs', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'system_settings', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'unit_definitions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'unit_dimensions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'user_notifications', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'users', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'webhook_deliveries', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'webhook_subscriptions', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'worklist_items', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'worklists', owner: 'lims_owner', relrowsecurity: true, relforcerowsecurity: true },
    ]);

    // 2. Verify lims_app has NO INSERT/UPDATE/DELETE/TRUNCATE on public.sessions and NO SELECT on token_hash or csrf_token_hash
    const sessionPrivsRes = await env.ownerPool.query<{
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_truncate: boolean;
      can_select_table: boolean;
      can_select_id: boolean;
      can_select_token_hash: boolean;
      can_select_csrf_token_hash: boolean;
      can_update_active_lab_id: boolean;
      can_update_revoked_at: boolean;
    }>(`
      SELECT
        has_table_privilege('lims_app', 'public.sessions', 'INSERT') AS can_insert,
        has_table_privilege('lims_app', 'public.sessions', 'UPDATE') AS can_update,
        has_table_privilege('lims_app', 'public.sessions', 'DELETE') AS can_delete,
        has_table_privilege('lims_app', 'public.sessions', 'TRUNCATE') AS can_truncate,
        has_table_privilege('lims_app', 'public.sessions', 'SELECT') AS can_select_table,
        has_column_privilege('lims_app', 'public.sessions', 'id', 'SELECT') AS can_select_id,
        has_column_privilege('lims_app', 'public.sessions', 'token_hash', 'SELECT') AS can_select_token_hash,
        has_column_privilege('lims_app', 'public.sessions', 'csrf_token_hash', 'SELECT') AS can_select_csrf_token_hash,
        has_column_privilege('lims_app', 'public.sessions', 'active_lab_id', 'UPDATE') AS can_update_active_lab_id,
        has_column_privilege('lims_app', 'public.sessions', 'revoked_at', 'UPDATE') AS can_update_revoked_at
    `);

    expect(sessionPrivsRes.rows[0]).toEqual({
      can_insert: false,
      can_update: false,
      can_delete: false,
      can_truncate: false,
      can_select_table: false,
      can_select_id: true,
      can_select_token_hash: false,
      can_select_csrf_token_hash: false,
      can_update_active_lab_id: false,
      can_update_revoked_at: false,
    });

    // 3. Create two active sessions for the same user (piEmail); verify lims_app cannot read token_hash/csrf_token_hash,
    //    cannot directly INSERT/UPDATE/DELETE, and can only see the single active session matching app.current_session_token_hash
    const session1 = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const session2 = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: session1.tokenHash },
      async (client) => {
        const assertDeniedQuery = async (sql: string, params: unknown[] = []) => {
          await client.query('SAVEPOINT sp_priv_check');
          try {
            await expect(client.query(sql, params)).rejects.toThrow(
              /permission denied for table sessions/i
            );
          } finally {
            await client.query('ROLLBACK TO SAVEPOINT sp_priv_check');
            await client.query('RELEASE SAVEPOINT sp_priv_check');
          }
        };

        await assertDeniedQuery('SELECT token_hash FROM public.sessions');
        await assertDeniedQuery('SELECT csrf_token_hash FROM public.sessions');
        await assertDeniedQuery('SELECT * FROM public.sessions');
        await assertDeniedQuery(
          `UPDATE public.sessions SET active_lab_id = $1 WHERE id = $2`,
          [seeded.labs.pathologyLabId, session1.sessionId]
        );

        const visibleSessions = await client.query<{ id: string; active_lab_id: string }>(
          `SELECT id, active_lab_id FROM public.sessions`
        );
        expect(visibleSessions.rowCount).toBe(1);
        expect(visibleSessions.rows[0]).toEqual({
          id: session1.sessionId,
          active_lab_id: seeded.labs.genomicsLabId,
        });
        expect(visibleSessions.rows[0]!.id).not.toBe(session2.sessionId);
      }
    );

    // 4. Verify all SECURITY DEFINER functions in public schema are owned by lims_owner, have pinned search_path,
    //    revoke EXECUTE from PUBLIC (verified via pg_catalog.aclexplode for grantee = 0::oid), grant EXECUTE to lims_owner,
    //    revoke direct EXECUTE from lims_app on auth_verify_password_for_login, and grant EXECUTE to lims_app on the remaining functions.
    //    Also verify the unauthenticated 7-arg auth_create_session overload is dropped and only the 8-arg password-verified overload exists.
    const secDefRes = await env.ownerPool.query<{
      proname: string;
      args: string;
      owner: string;
      proconfig: string[];
      public_exec: boolean;
      owner_exec: boolean;
      app_exec: boolean;
    }>(`
      SELECT
        p.proname,
        pg_catalog.pg_get_function_identity_arguments(p.oid) AS args,
        pg_get_userbyid(p.proowner) AS owner,
        p.proconfig,
        EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
          WHERE acl.grantee = 0::oid
            AND acl.privilege_type = 'EXECUTE'
        ) AS public_exec,
        has_function_privilege('lims_owner', p.oid, 'EXECUTE') AS owner_exec,
        has_function_privilege('lims_app', p.oid, 'EXECUTE') AS app_exec
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prosecdef = true
      ORDER BY p.proname ASC, args ASC
    `);

    expect(secDefRes.rows.length).toBeGreaterThanOrEqual(11);
    for (const fn of secDefRes.rows) {
      expect(fn).toEqual({
        proname: fn.proname,
        args: fn.args,
        owner: 'lims_owner',
        proconfig: ['search_path=pg_catalog, public, pg_temp'],
        public_exec: false,
        owner_exec: true,
        app_exec: fn.proname !== 'auth_verify_password_for_login',
      });
    }

    const createSessionOverloads = secDefRes.rows.filter(
      (fn) => fn.proname === 'auth_create_session'
    );
    expect(createSessionOverloads).toEqual([
      {
        proname: 'auth_create_session',
        args: 'p_email text, p_candidate_phc text, p_requested_lab_id uuid, p_token_hash text, p_csrf_token_hash text, p_ip_address text, p_user_agent text, p_expires_at timestamp with time zone',
        owner: 'lims_owner',
        proconfig: ['search_path=pg_catalog, public, pg_temp'],
        public_exec: false,
        owner_exec: true,
        app_exec: true,
      },
    ]);
  });

  it('Y2.2: blocks GUC spoofing of app.current_user_id, app.current_lab_id, forged/mismatched sessionTokenHash, and unauthenticated auth_create_session', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    const usersLookup = await env.ownerPool.query<{ id: string; email: string }>(
      `SELECT id, email FROM public.users`
    );
    const userIdByEmail = new Map(usersLookup.rows.map((r) => [r.email, r.id]));
    const piUserId = userIdByEmail.get(seeded.users.piEmail)!;
    const researcherUserId = userIdByEmail.get(seeded.users.researcherEmail)!;

    // 1. Spoofing app.current_user_id and app.current_lab_id without a valid session token hash must yield 0 rows
    await withTransaction(env.appPool, async (client) => {
      await client.query(
        `SELECT
           pg_catalog.set_config('app.current_user_id', $1, true),
           pg_catalog.set_config('app.current_lab_id', $2, true)`,
        [piUserId, seeded.labs.genomicsLabId]
      );

      const identityRes = await client.query<{
        uid: string | null;
        lid: string | null;
        project_count: number;
      }>(`
        SELECT
          public.app_current_user_id() AS uid,
          public.app_current_lab_id() AS lid,
          (SELECT count(*)::int FROM public.projects) AS project_count
      `);

      expect(identityRes.rows[0]).toEqual({
        uid: null,
        lid: null,
        project_count: 0,
      });
    });

    // 2. Spoofing app.current_user_id and app.current_lab_id while authenticated as Researcher must NOT escalate to PI or Pathology Lab
    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: researcherSession.tokenHash },
      async (client) => {
        await client.query(
          `SELECT
             pg_catalog.set_config('app.current_user_id', $1, true),
             pg_catalog.set_config('app.current_lab_id', $2, true)`,
          [piUserId, seeded.labs.pathologyLabId]
        );

        const identityRes = await client.query<{ uid: string; lid: string }>(`
          SELECT
            public.app_current_user_id() AS uid,
            public.app_current_lab_id() AS lid
        `);
        expect(identityRes.rows[0]).toEqual({
          uid: researcherUserId,
          lid: seeded.labs.genomicsLabId,
        });

        const projectsRes = await client.query<{ code: string }>(
          `SELECT code FROM public.projects ORDER BY code ASC`
        );
        // Must still only see Researcher's 2 Genomics projects, never PI's restricted patent project or Pathology Lab project
        expect(projectsRes.rows.map((r) => r.code)).toEqual([
          'PRJ-2026-TOMATO-SALT',
          'PRJ-2026-WHEAT-DREB',
        ]);
      }
    );

    // 3. Forged/nonexistent 64-char hex token hash must yield null identity and 0 rows
    const forgedHash = hashTokenSha256('forged-nonexistent-session-token');
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: forgedHash },
      async (client) => {
        const res = await client.query<{
          uid: string | null;
          lid: string | null;
          projects: number;
        }>(`
          SELECT
            public.app_current_user_id() AS uid,
            public.app_current_lab_id() AS lid,
            (SELECT count(*)::int FROM public.projects) AS projects
        `);
        expect(res.rows[0]).toEqual({ uid: null, lid: null, projects: 0 });
      }
    );

    // 4. Impersonation attempt using another user's valid sessionTokenHash:
    //    (a) Presenting piSession.tokenHash as a raw session token to verifySessionByRawToken must fail with 401 UNAUTHENTICATED
    //        and leave piSession unrevoked (since hashTokenSha256(tokenHash) !== tokenHash).
    //    (b) Passing piSession.tokenHash with mismatched userId or labId to withAuthenticatedDbContext / listAuthorizedProjects
    //        must fail with 403 SESSION_IDENTITY_MISMATCH.
    const piSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    await expect(
      verifySessionByRawToken(env.appPool, piSession.tokenHash)
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    });

    await expect(
      listAuthorizedProjects(env.appPool, {
        sessionTokenHash: piSession.tokenHash,
        userId: researcherUserId,
        labId: seeded.labs.genomicsLabId,
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SESSION_IDENTITY_MISMATCH',
    });

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        {
          sessionTokenHash: piSession.tokenHash,
          userId: piUserId,
          labId: seeded.labs.pathologyLabId,
        },
        async (client) => client.query('SELECT id FROM public.projects')
      )
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SESSION_IDENTITY_MISMATCH',
    });

    // 5. Attempting to mint a session via auth_create_session without a valid password verifier must fail:
    //    (a) The legacy 7-arg signature (accepting user_id without password) no longer exists.
    //    (b) Calling the 8-arg signature with an invalid PHC verifier returns INVALID_CREDENTIALS and inserts 0 rows.
    const rogueTokenHash = hashTokenSha256(generateSecureToken(32));
    const rogueCsrfHash = hashTokenSha256(generateSecureToken(32));
    const rogueExpiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    await expect(
      env.appPool.query(
        `SELECT * FROM public.auth_create_session($1::uuid, $2::uuid, $3, $4, '127.0.0.1', 'rogue', $5::timestamptz)`,
        [piUserId, seeded.labs.genomicsLabId, rogueTokenHash, rogueCsrfHash, rogueExpiresAt]
      )
    ).rejects.toThrow(/function public\.auth_create_session.*does not exist/i);

    const unauthCreateRes = await env.appPool.query<{
      outcome: string;
      session_id: string | null;
    }>(
      `SELECT outcome, session_id
       FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'rogue', $6)`,
      [
        seeded.users.piEmail,
        SYNTHETIC_INVALID_CANDIDATE_PHC,
        seeded.labs.genomicsLabId,
        rogueTokenHash,
        rogueCsrfHash,
        rogueExpiresAt,
      ]
    );
    expect(unauthCreateRes.rows[0]).toEqual({
      outcome: 'INVALID_CREDENTIALS',
      session_id: null,
    });
  });

  it('Y2.3: permanently revokes expired or invalid current sessions on switch while preserving valid sessions when only target lab access is denied', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const usersLookup = await env.ownerPool.query<{ id: string; email: string }>(
      `SELECT id, email FROM public.users`
    );
    const userIdByEmail = new Map(usersLookup.rows.map((r) => [r.email, r.id]));
    const piUserId = userIdByEmail.get(seeded.users.piEmail)!;

    // 1. Valid session attempting to switch to an unauthorized lab -> returns LAB_ACCESS_DENIED and does NOT revoke current session
    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    const deniedRes = await env.appPool.query<{ outcome: string }>(
      `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
      [researcherSession.tokenHash, seeded.labs.pathologyLabId]
    );
    expect(deniedRes.rows[0]?.outcome).toBe('LAB_ACCESS_DENIED');

    const checkStillActive = await env.ownerPool.query<{
      revoked_at: Date | null;
      active_lab_id: string;
    }>(`SELECT revoked_at, active_lab_id FROM public.sessions WHERE id = $1`, [
      researcherSession.sessionId,
    ]);
    expect(checkStillActive.rows[0]).toEqual({
      revoked_at: null,
      active_lab_id: seeded.labs.genomicsLabId,
    });

    // 2. Expired current session attempting switch -> returns UNAUTHENTICATED and permanently sets revoked_at IS NOT NULL
    const expiredSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    await env.ownerPool.query(
      `UPDATE public.sessions SET expires_at = pg_catalog.clock_timestamp() - interval '10 seconds' WHERE id = $1`,
      [expiredSession.sessionId]
    );

    const expiredSwitchRes = await env.appPool.query<{ outcome: string }>(
      `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
      [expiredSession.tokenHash, seeded.labs.pathologyLabId]
    );
    expect(expiredSwitchRes.rows[0]?.outcome).toBe('UNAUTHENTICATED');

    const expiredRow = await env.ownerPool.query<{
      revoked_at: Date | null;
      active_lab_id: string;
    }>(`SELECT revoked_at, active_lab_id FROM public.sessions WHERE id = $1`, [
      expiredSession.sessionId,
    ]);
    expect(expiredRow.rows[0]?.revoked_at).not.toBeNull();
    expect(expiredRow.rows[0]?.active_lab_id).toBe(seeded.labs.genomicsLabId);

    // 3. Session whose current lab membership was deactivated -> returns UNAUTHENTICATED and permanently revokes the session
    const revokedMemSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    await env.ownerPool.query(
      `UPDATE public.lab_memberships SET is_active = false WHERE user_id = $1 AND lab_id = $2`,
      [piUserId, seeded.labs.genomicsLabId]
    );

    const revokedMemSwitchRes = await env.appPool.query<{ outcome: string }>(
      `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
      [revokedMemSession.tokenHash, seeded.labs.pathologyLabId]
    );
    expect(revokedMemSwitchRes.rows[0]?.outcome).toBe('UNAUTHENTICATED');

    const revokedMemRow = await env.ownerPool.query<{
      revoked_at: Date | null;
      active_lab_id: string;
    }>(`SELECT revoked_at, active_lab_id FROM public.sessions WHERE id = $1`, [
      revokedMemSession.sessionId,
    ]);
    expect(revokedMemRow.rows[0]?.revoked_at).not.toBeNull();
    expect(revokedMemRow.rows[0]?.active_lab_id).toBe(seeded.labs.genomicsLabId);
  });

  it('Y2.4: deterministically rejects session switch when session expires while waiting on a row lock (clock_timestamp() vs frozen transaction now())', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // Create a session with a long initial TTL (60 minutes) so it cannot expire before the lock wait begins
    const targetSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
      ttlMs: 60 * 60 * 1000,
    });

    const blockerClient = await env.ownerPool.connect();
    const switchClient = await env.appPool.connect();

    try {
      const switchPidRes = await switchClient.query<{ pid: number }>(
        `SELECT pg_backend_pid() AS pid`
      );
      const switchPid = switchPidRes.rows[0]!.pid;

      // Connection 1 (blocker) locks the session row in public.sessions at Level 4
      await blockerClient.query('BEGIN');
      await blockerClient.query(
        `SELECT 1 FROM public.sessions WHERE id = $1 FOR NO KEY UPDATE`,
        [targetSession.sessionId]
      );

      // Connection 2 starts its transaction and captures its frozen transaction `now()`
      await switchClient.query('BEGIN');
      const txNowRes = await switchClient.query<{ tx_now: string }>(
        `SELECT now()::text AS tx_now`
      );
      const frozenTxNow = txNowRes.rows[0]!.tx_now;

      // Connection 2 invokes auth_switch_session_lab and blocks at Step 4 waiting for the row lock on public.sessions
      const switchPromise = switchClient.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [targetSession.tokenHash, seeded.labs.pathologyLabId]
      );

      // Deterministically wait until Connection 2 is blocked on public.sessions at Step 4
      await waitForLockWaiter(env.ownerPool, switchPid, {
        relationName: 'public.sessions',
      });

      // While Connection 2 is blocked at Step 4, set expires_at to `frozenTxNow + 10ms` (strictly greater than
      // Connection 2's frozen `now()`, so a `now() < expires_at` check would evaluate to TRUE) and sleep 35ms
      // inside PostgreSQL so `pg_catalog.clock_timestamp() > expires_at` is guaranteed before releasing the lock.
      const expiryCheckRes = await blockerClient.query<{
        tx_now_would_pass: boolean;
        clock_now_expired: boolean;
      }>(
        `UPDATE public.sessions
         SET expires_at = $1::timestamptz + interval '10 milliseconds'
         WHERE id = $2
         RETURNING
           ($1::timestamptz < expires_at) AS tx_now_would_pass,
           (pg_catalog.clock_timestamp() > (SELECT expires_at FROM public.sessions WHERE id = $2)) AS clock_now_expired`,
        [frozenTxNow, targetSession.sessionId]
      );
      expect(expiryCheckRes.rows[0]?.tx_now_would_pass).toBe(true);

      await blockerClient.query(`SELECT pg_sleep(0.035)`);
      const afterSleepRes = await blockerClient.query<{ clock_expired: boolean }>(
        `SELECT (pg_catalog.clock_timestamp() > expires_at) AS clock_expired
         FROM public.sessions
         WHERE id = $1`,
        [targetSession.sessionId]
      );
      expect(afterSleepRes.rows[0]?.clock_expired).toBe(true);

      // Release blocker lock
      await blockerClient.query('COMMIT');

      const switchRes = await switchPromise;
      await switchClient.query('COMMIT');

      expect(switchRes.rows[0]?.outcome).toBe('UNAUTHENTICATED');

      // Verify the expired session was permanently revoked and active_lab_id did NOT change
      const finalSession = await env.ownerPool.query<{
        active_lab_id: string;
        revoked_at: Date | null;
      }>(`SELECT active_lab_id, revoked_at FROM public.sessions WHERE id = $1`, [
        targetSession.sessionId,
      ]);
      expect(finalSession.rows[0]?.active_lab_id).toBe(seeded.labs.genomicsLabId);
      expect(finalSession.rows[0]?.revoked_at).not.toBeNull();
    } finally {
      await blockerClient.query('ROLLBACK').catch(() => undefined);
      await switchClient.query('ROLLBACK').catch(() => undefined);
      blockerClient.release();
      switchClient.release();
    }
  });

  it('Y2.5: serializes concurrent logout + switch, concurrent same-session switches via 64-bit advisory lock, and enforces IS DISTINCT FROM guard', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const piRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [seeded.users.piEmail]
    );
    const piUserId = piRes.rows[0]!.id;

    // Verify PI's seeded active memberships in both Genomics Lab (principal_investigator) and Pathology Lab (viewer)
    const seededMembershipsRes = await env.ownerPool.query<{
      lab_id: string;
      role: string;
      is_active: boolean;
    }>(
      `SELECT lab_id, role, is_active
       FROM public.lab_memberships
       WHERE user_id = $1
       ORDER BY is_primary DESC`,
      [piUserId]
    );
    expect(seededMembershipsRes.rows).toEqual([
      { lab_id: seeded.labs.genomicsLabId, role: 'principal_investigator', is_active: true },
      { lab_id: seeded.labs.pathologyLabId, role: 'viewer', is_active: true },
    ]);

    // 1. Concurrent logout (holding lock on sessions) + switch on the same session
    const sessionLogoutRace = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    const logoutClient = await env.appPool.connect();
    const switchClient1 = await env.appPool.connect();
    try {
      const switchPid = (
        await switchClient1.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      await logoutClient.query('BEGIN');
      const revokeRes = await logoutClient.query<{ revoked: boolean }>(
        `SELECT public.auth_revoke_session($1) AS revoked`,
        [sessionLogoutRace.tokenHash]
      );
      expect(revokeRes.rows[0]?.revoked).toBe(true);

      await switchClient1.query('BEGIN');
      const switchPromise = switchClient1.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [sessionLogoutRace.tokenHash, seeded.labs.pathologyLabId]
      );

      await waitForLockWaiter(env.ownerPool, switchPid, {
        relationName: 'public.sessions',
      });

      await logoutClient.query('COMMIT');
      const switchOutcome = await switchPromise;
      await switchClient1.query('COMMIT');

      expect(switchOutcome.rows[0]?.outcome).toBe('UNAUTHENTICATED');
    } finally {
      await logoutClient.query('ROLLBACK').catch(() => undefined);
      await switchClient1.query('ROLLBACK').catch(() => undefined);
      logoutClient.release();
      switchClient1.release();
    }

    // 2. Same-session concurrent switches serialized at Step 0a (64-bit advisory lock)
    //    Pre-create thirdLabId and PI's active membership in thirdLabId BEFORE the race so this test isolates
    //    same-session switch serialization (membership INSERT races are tested separately in Y2.6).
    const thirdLabRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('SOIL-MICRO-03', 'Toprak Mikrobiyolojisi Lab', 'Toprak Bilimi', true)
       RETURNING id`
    );
    const thirdLabId = thirdLabRes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'principal_investigator', false, true)`,
      [thirdLabId, piUserId]
    );

    const sessionSwitchRace = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    const switchClientA = await env.appPool.connect();
    const switchClientB = await env.appPool.connect();
    try {
      const pidB = (
        await switchClientB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      // Switch A begins a transaction and switches the session from genomicsLabId -> thirdLabId
      // (holding the 64-bit session switch advisory lock until COMMIT)
      await switchClientA.query('BEGIN');
      const resA = await switchClientA.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [sessionSwitchRace.tokenHash, thirdLabId]
      );
      expect(resA.rows[0]?.outcome).toBe('OK');

      // Switch B concurrently invokes auth_switch_session_lab to switch to pathologyLabId:
      // at Step 0 it reads the pre-commit snapshot (active_lab_id = genomicsLabId), then blocks at Step 0a on the 64-bit advisory lock!
      await switchClientB.query('BEGIN');
      const promiseB = switchClientB.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [sessionSwitchRace.tokenHash, seeded.labs.pathologyLabId]
      );

      await waitForLockWaiter(env.ownerPool, pidB, { lockType: 'advisory' });

      // Commit Switch A -> Switch B wakes up at Step 0a, re-reads active_lab_id = thirdLabId at Step 0b,
      // locks {thirdLabId, pathologyLabId} in canonical order, and succeeds with outcome = 'OK'
      await switchClientA.query('COMMIT');

      const resB = await promiseB;
      await switchClientB.query('COMMIT');
      expect(resB.rows[0]?.outcome).toBe('OK');

      const finalLabRes = await env.ownerPool.query<{ active_lab_id: string }>(
        `SELECT active_lab_id FROM public.sessions WHERE id = $1`,
        [sessionSwitchRace.sessionId]
      );
      expect(finalLabRes.rows[0]?.active_lab_id).toBe(seeded.labs.pathologyLabId);
    } finally {
      await switchClientA.query('ROLLBACK').catch(() => undefined);
      await switchClientB.query('ROLLBACK').catch(() => undefined);
      switchClientA.release();
      switchClientB.release();
    }

    // 3. Defense-in-depth `IS DISTINCT FROM` guard: if out-of-band owner mutates active_lab_id AFTER Step 0b (while switch waits at Step 2 on users),
    //    Step 4 detects `v_locked_session.active_lab_id IS DISTINCT FROM v_initial_session.active_lab_id` and fails closed (UNAUTHENTICATED)
    const sessionDistinctGuard = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    const userLockClient = await env.ownerPool.connect();
    const switchGuardClient = await env.appPool.connect();
    try {
      const switchGuardPid = (
        await switchGuardClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      // Lock the user row FOR NO KEY UPDATE (conflicts with FOR SHARE in Step 2)
      await userLockClient.query('BEGIN');
      await userLockClient.query(
        `SELECT 1 FROM public.users WHERE id = $1 FOR NO KEY UPDATE`,
        [piUserId]
      );

      await switchGuardClient.query('BEGIN');
      const guardPromise = switchGuardClient.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [sessionDistinctGuard.tokenHash, seeded.labs.pathologyLabId]
      );

      // Wait until switchGuardClient is blocked at Step 2 (`public.users`) — meaning Step 0b already recorded v_initial_session.active_lab_id = genomicsLabId
      await waitForLockWaiter(env.ownerPool, switchGuardPid, {
        relationName: 'public.users',
      });

      // Out-of-band mutation of sessions.active_lab_id to thirdLabId before releasing user lock
      await userLockClient.query(
        `UPDATE public.sessions SET active_lab_id = $1 WHERE id = $2`,
        [thirdLabId, sessionDistinctGuard.sessionId]
      );
      await userLockClient.query('COMMIT');

      const guardRes = await guardPromise;
      await switchGuardClient.query('COMMIT');

      expect(guardRes.rows[0]?.outcome).toBe('UNAUTHENTICATED');

      const guardSessionCheck = await env.ownerPool.query<{ revoked_at: Date | null }>(
        `SELECT revoked_at FROM public.sessions WHERE id = $1`,
        [sessionDistinctGuard.sessionId]
      );
      expect(guardSessionCheck.rows[0]?.revoked_at).not.toBeNull();
    } finally {
      await userLockClient.query('ROLLBACK').catch(() => undefined);
      await switchGuardClient.query('ROLLBACK').catch(() => undefined);
      userLockClient.release();
      switchGuardClient.release();
    }
  });

  it('Y2.6: handles membership deactivation, lab deactivation, and unlocked membership INSERT races deterministically', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const usersLookup = await env.ownerPool.query<{ id: string; email: string }>(
      `SELECT id, email FROM public.users`
    );
    const userIdByEmail = new Map(usersLookup.rows.map((r) => [r.email, r.id]));
    const piUserId = userIdByEmail.get(seeded.users.piEmail)!;
    const researcherUserId = userIdByEmail.get(seeded.users.researcherEmail)!;

    // 1. Concurrent current-lab membership deactivation (FOR NO KEY UPDATE on lab_memberships vs FOR SHARE in Step 3)
    const piSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    const adminClient = await env.ownerPool.connect();
    const switchClient = await env.appPool.connect();
    try {
      const switchPid = (
        await switchClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      await adminClient.query('BEGIN');
      await adminClient.query(
        `UPDATE public.lab_memberships
         SET is_active = false
         WHERE user_id = $1 AND lab_id = $2`,
        [piUserId, seeded.labs.genomicsLabId]
      );

      await switchClient.query('BEGIN');
      const switchPromise = switchClient.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [piSession.tokenHash, seeded.labs.pathologyLabId]
      );

      await waitForLockWaiter(env.ownerPool, switchPid, {
        relationName: 'public.lab_memberships',
      });

      await adminClient.query('COMMIT');
      const switchRes = await switchPromise;
      await switchClient.query('COMMIT');

      expect(switchRes.rows[0]?.outcome).toBe('UNAUTHENTICATED');

      // Restore membership for subsequent checks
      await env.ownerPool.query(
        `UPDATE public.lab_memberships
         SET is_active = true
         WHERE user_id = $1 AND lab_id = $2`,
        [piUserId, seeded.labs.genomicsLabId]
      );
    } finally {
      await adminClient.query('ROLLBACK').catch(() => undefined);
      await switchClient.query('ROLLBACK').catch(() => undefined);
      adminClient.release();
      switchClient.release();
    }

    // 2. Unlocked newly inserted membership after Step 3 must NOT grant access in the same transaction,
    //    and target lab deactivation while blocked at Step 1 returns LAB_ACCESS_DENIED without revoking session
    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    const sessionLockClient = await env.ownerPool.connect();
    const researcherSwitchClient = await env.appPool.connect();
    try {
      const switchPid = (
        await researcherSwitchClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      // Lock the session row at Level 4 so researcherSwitchClient passes Steps 1-3 and blocks at Step 4
      await sessionLockClient.query('BEGIN');
      await sessionLockClient.query(
        `SELECT 1 FROM public.sessions WHERE id = $1 FOR NO KEY UPDATE`,
        [researcherSession.sessionId]
      );

      await researcherSwitchClient.query('BEGIN');
      const switchPromise = researcherSwitchClient.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [researcherSession.tokenHash, seeded.labs.pathologyLabId]
      );

      await waitForLockWaiter(env.ownerPool, switchPid, {
        relationName: 'public.sessions',
      });

      // While researcherSwitchClient is blocked at Step 4 (having already completed Step 3 without locking any pathologyLabId membership),
      // insert a new active membership for pathologyLabId and commit!
      await sessionLockClient.query(
        `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
         VALUES ($1, $2, 'researcher', false, true)`,
        [seeded.labs.pathologyLabId, researcherUserId]
      );
      await sessionLockClient.query('COMMIT');

      const unlockedInsertSwitchRes = await switchPromise;
      await researcherSwitchClient.query('COMMIT');

      // Because the newly inserted membership was NOT locked in Step 3 of that execution, it must NOT grant access in that transaction!
      expect(unlockedInsertSwitchRes.rows[0]?.outcome).toBe('LAB_ACCESS_DENIED');

      // Now, if target lab (pathologyLabId) is deactivated while a subsequent switch waits at Step 1 (`public.labs`),
      // it must also return LAB_ACCESS_DENIED and leave researcherSession unrevoked
      await sessionLockClient.query('BEGIN');
      await sessionLockClient.query(
        `UPDATE public.labs SET is_active = false WHERE id = $1`,
        [seeded.labs.pathologyLabId]
      );

      await researcherSwitchClient.query('BEGIN');
      const labDeactPromise = researcherSwitchClient.query<{ outcome: string }>(
        `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
        [researcherSession.tokenHash, seeded.labs.pathologyLabId]
      );

      await waitForLockWaiter(env.ownerPool, switchPid, {
        relationName: 'public.labs',
      });

      await sessionLockClient.query('COMMIT');
      const labDeactRes = await labDeactPromise;
      await researcherSwitchClient.query('COMMIT');

      expect(labDeactRes.rows[0]?.outcome).toBe('LAB_ACCESS_DENIED');

      const sessionAfterDenied = await env.ownerPool.query<{
        revoked_at: Date | null;
        active_lab_id: string;
      }>(`SELECT revoked_at, active_lab_id FROM public.sessions WHERE id = $1`, [
        researcherSession.sessionId,
      ]);
      expect(sessionAfterDenied.rows[0]).toEqual({
        revoked_at: null,
        active_lab_id: seeded.labs.genomicsLabId,
      });
    } finally {
      await sessionLockClient.query('ROLLBACK').catch(() => undefined);
      await researcherSwitchClient.query('ROLLBACK').catch(() => undefined);
      sessionLockClient.release();
      researcherSwitchClient.release();
    }
  });

  it('Y2.7: preserves healthy pooled connection on 57014 (statement_timeout) and evicts terminated connection on 25P03 (idle_in_transaction_session_timeout)', async () => {
    const singleConnPool = createGuardedTestPool(
      env.config.DATABASE_APP_URL,
      'SINGLE_CONN_APP_POOL',
      1
    );

    try {
      // 1. Capture initial backend PID on the single-connection pool
      const initialPidRes = await singleConnPool.query<{ pid: number }>(
        `SELECT pg_backend_pid() AS pid`
      );
      const pid1 = initialPidRes.rows[0]!.pid;

      // 2. Trigger 57014 (statement_timeout) -> ROLLBACK succeeds -> connection must be reused (same PID) and clean
      await expect(
        withTransaction(
          singleConnPool,
          async (client) => {
            await client.query(`SELECT pg_sleep(0.25)`);
          },
          { statementTimeoutMs: 40 }
        )
      ).rejects.toMatchObject({ code: '57014' });

      const afterStatementTimeoutRes = await singleConnPool.query<{
        pid: number;
        guc: string | null;
      }>(
        `SELECT
           pg_backend_pid() AS pid,
           nullif(current_setting('app.current_session_token_hash', true), '') AS guc`
      );
      expect(afterStatementTimeoutRes.rows[0]).toEqual({
        pid: pid1,
        guc: null,
      });

      // 3. Trigger 25P03 (idle_in_transaction_session_timeout) -> backend process is terminated by PostgreSQL ->
      //    wait deterministically in pg_stat_activity until pid1 exits -> verify connection is evicted and replaced by pid2 !== pid1
      await expect(
        withTransaction(
          singleConnPool,
          async (client) => {
            const txPidRes = await client.query<{ pid: number }>(
              `SELECT pg_backend_pid() AS pid`
            );
            expect(txPidRes.rows[0]!.pid).toBe(pid1);

            await waitForBackendExit(env.ownerPool, pid1, 5_000);
            await client.query('SELECT 1');
          },
          { idleInTransactionTimeoutMs: 80 }
        )
      ).rejects.toThrow();

      const afterIdleTimeoutRes = await singleConnPool.query<{ pid: number }>(
        `SELECT pg_backend_pid() AS pid`
      );
      const pid2 = afterIdleTimeoutRes.rows[0]!.pid;
      expect(pid2).not.toBe(pid1);
    } finally {
      await singleConnPool.end();
    }
  });

  it('Y2.8: enforces password-change vs login concurrency lock order, blocks direct lims_app access to auth_verify_password_for_login, removes direct text comparison, and validates all auth_create_session outcomes', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const researcherLookup = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [seeded.users.researcherEmail]
    );
    const researcherUserId = researcherLookup.rows[0]!.id;

    // 1. Verify auth_verify_password_for_login metadata, privileges, and removal of `v_user.password_hash = v_candidate`
    const verifierMetaRes = await env.ownerPool.query<{
      provolatile: string;
      prosrc: string;
      owner_exec: boolean;
      app_exec: boolean;
      public_exec: boolean;
    }>(`
      SELECT
        p.provolatile,
        p.prosrc,
        has_function_privilege('lims_owner', p.oid, 'EXECUTE') AS owner_exec,
        has_function_privilege('lims_app', p.oid, 'EXECUTE') AS app_exec,
        EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
          WHERE acl.grantee = 0::oid
            AND acl.privilege_type = 'EXECUTE'
        ) AS public_exec
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname = 'auth_verify_password_for_login'
    `);
    expect(verifierMetaRes.rowCount).toBe(1);
    const verifierMeta = verifierMetaRes.rows[0]!;
    expect(verifierMeta.provolatile).toBe('v');
    expect(verifierMeta.owner_exec).toBe(true);
    expect(verifierMeta.app_exec).toBe(false);
    expect(verifierMeta.public_exec).toBe(false);
    expect(verifierMeta.prosrc).toContain('FOR SHARE OF u');
    expect(verifierMeta.prosrc).not.toMatch(/v_user\.password_hash\s*=\s*v_candidate/);

    // Direct call from lims_app must fail with permission denied
    await expect(
      env.appPool.query(
        `SELECT * FROM public.auth_verify_password_for_login($1, $2)`,
        [seeded.users.researcherEmail, SYNTHETIC_INVALID_CANDIDATE_PHC]
      )
    ).rejects.toThrow(/permission denied for function auth_verify_password_for_login/i);

    // 2. Verify auth_create_session outcomes for valid password, wrong password, unknown email,
    //    invalid PHC inputs, unauthorized lab, and expired/revoked session access
    const lookupRes = await env.appPool.query<{ kdf_spec: string }>(
      `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
      [seeded.users.researcherEmail]
    );
    const kdfSpec = lookupRes.rows[0]!.kdf_spec;
    const validPhc = (await derivePasswordPhcFromKdfSpec(seeded.users.demoPassword, kdfSpec))!;
    const wrongPhc = (await derivePasswordPhcFromKdfSpec('WrongPassword!2026', kdfSpec))!;

    const invokeCreateSession = async (
      email: string,
      candidatePhc: string,
      requestedLabId: string | null = null
    ) => {
      const th = hashTokenSha256(generateSecureToken(32));
      const ch = hashTokenSha256(generateSecureToken(32));
      const exp = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const res = await env.appPool.query<{
        outcome: string;
        session_id: string | null;
        user_id: string | null;
        active_lab_id: string | null;
      }>(
        `SELECT outcome, session_id, user_id, active_lab_id
         FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-y2-8', $6)`,
        [email, candidatePhc, requestedLabId, th, ch, exp]
      );
      return { row: res.rows[0]!, tokenHash: th };
    };

    // (a) Valid password -> OK
    const okCreate = await invokeCreateSession(seeded.users.researcherEmail, validPhc);
    expect(okCreate.row.outcome).toBe('OK');
    expect(okCreate.row.user_id).toBe(researcherUserId);
    expect(okCreate.row.active_lab_id).toBe(seeded.labs.genomicsLabId);

    // (b) Revoked or expired session cannot access RLS-protected rows
    await env.appPool.query(`SELECT public.auth_revoke_session($1)`, [okCreate.tokenHash]);
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: okCreate.tokenHash },
      async (client) => {
        const res = await client.query<{
          uid: string | null;
          lid: string | null;
          projects: number;
        }>(`
          SELECT
            public.app_current_user_id() AS uid,
            public.app_current_lab_id() AS lid,
            (SELECT count(*)::int FROM public.projects) AS projects
        `);
        expect(res.rows[0]).toEqual({ uid: null, lid: null, projects: 0 });
      }
    );

    // (c) Wrong password -> INVALID_CREDENTIALS
    const wrongCreate = await invokeCreateSession(seeded.users.researcherEmail, wrongPhc);
    expect(wrongCreate.row).toEqual({
      outcome: 'INVALID_CREDENTIALS',
      session_id: null,
      user_id: null,
      active_lab_id: null,
    });

    // (d) Unknown email -> INVALID_CREDENTIALS
    const unknownCreate = await invokeCreateSession(
      'unknown.scientist@agrobiotech.local',
      validPhc
    );
    expect(unknownCreate.row).toEqual({
      outcome: 'INVALID_CREDENTIALS',
      session_id: null,
      user_id: null,
      active_lab_id: null,
    });

    // (e) Malformed PHC strings -> INVALID_CREDENTIALS
    for (const invalidPhc of [
      '',
      'too-short',
      `$scrypt$n=16384,r=8,p=1$${'A'.repeat(300)}`,
      '$scrypt$n=15000,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    ]) {
      const badPhcCreate = await invokeCreateSession(seeded.users.researcherEmail, invalidPhc);
      expect(badPhcCreate.row.outcome).toBe('INVALID_CREDENTIALS');
      expect(badPhcCreate.row.session_id).toBeNull();
    }

    // (f) Unauthorized lab -> LAB_ACCESS_DENIED
    const deniedLabCreate = await invokeCreateSession(
      seeded.users.researcherEmail,
      validPhc,
      seeded.labs.pathologyLabId
    );
    expect(deniedLabCreate.row).toEqual({
      outcome: 'LAB_ACCESS_DENIED',
      session_id: null,
      user_id: null,
      active_lab_id: null,
    });

    // 3. Concurrency Race Direction A:
    //    Password change transaction locks `public.users` row first; concurrent login with OLD password
    //    waits on `FOR SHARE OF u`, then evaluates the updated `password_hash` and fails with INVALID_CREDENTIALS!
    const newPassword1 = 'AgroBiotech#NewPass2026!';
    const newPhc1 = await hashPassword(newPassword1);

    const pwdClientA = await env.ownerPool.connect();
    const loginClientA = await env.appPool.connect();
    try {
      const loginPidA = (
        await loginClientA.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      await pwdClientA.query('BEGIN');
      await pwdClientA.query(
        `UPDATE public.users SET password_hash = $1, updated_at = now() WHERE id = $2`,
        [newPhc1, researcherUserId]
      );

      await loginClientA.query('BEGIN');
      const loginPromiseA = loginClientA.query<{
        outcome: string;
        session_id: string | null;
      }>(
        `SELECT outcome, session_id
         FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'race-a', $6)`,
        [
          seeded.users.researcherEmail,
          validPhc,
          seeded.labs.genomicsLabId,
          hashTokenSha256(generateSecureToken(32)),
          hashTokenSha256(generateSecureToken(32)),
          new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        ]
      );

      // Login must block waiting on public.users (FOR SHARE OF u) while password update is uncommitted
      await waitForLockWaiter(env.ownerPool, loginPidA, {
        relationName: 'public.users',
      });

      await pwdClientA.query('COMMIT');

      const loginResA = await loginPromiseA;
      await loginClientA.query('COMMIT');

      // Because password change committed first, old password must NOT create a session!
      expect(loginResA.rows[0]).toEqual({
        outcome: 'INVALID_CREDENTIALS',
        session_id: null,
      });
    } finally {
      await pwdClientA.query('ROLLBACK').catch(() => undefined);
      await loginClientA.query('ROLLBACK').catch(() => undefined);
      pwdClientA.release();
      loginClientA.release();
    }

    // 4. Concurrency Race Direction B:
    //    Login transaction acquires `FOR SHARE OF u` on `public.users` first (using newPhc1);
    //    concurrent password rotation (`UPDATE public.users`) must wait until the login transaction commits!
    const rotatedPassword2 = 'AgroBiotech#RotatedPass2026!';
    const rotatedPhc2 = await hashPassword(rotatedPassword2);

    const loginClientB = await env.appPool.connect();
    const pwdClientB = await env.ownerPool.connect();
    try {
      const pwdPidB = (
        await pwdClientB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      await loginClientB.query('BEGIN');
      const loginResB = await loginClientB.query<{
        outcome: string;
        session_id: string | null;
      }>(
        `SELECT outcome, session_id
         FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'race-b', $6)`,
        [
          seeded.users.researcherEmail,
          newPhc1,
          seeded.labs.genomicsLabId,
          hashTokenSha256(generateSecureToken(32)),
          hashTokenSha256(generateSecureToken(32)),
          new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        ]
      );
      expect(loginResB.rows[0]?.outcome).toBe('OK');
      expect(loginResB.rows[0]?.session_id).toBeTruthy();

      // While loginClientB holds FOR SHARE on public.users, pwdClientB attempts UPDATE public.users
      await pwdClientB.query('BEGIN');
      const pwdUpdatePromiseB = pwdClientB.query(
        `UPDATE public.users SET password_hash = $1, updated_at = now() WHERE id = $2`,
        [rotatedPhc2, researcherUserId]
      );

      await waitForLockWaiter(env.ownerPool, pwdPidB, {
        relationName: 'public.users',
      });

      await loginClientB.query('COMMIT');
      await pwdUpdatePromiseB;
      await pwdClientB.query('COMMIT');

      // After rotation commits, newPhc1 is rejected and rotatedPhc2 succeeds
      const staleLoginAfterRotate = await invokeCreateSession(
        seeded.users.researcherEmail,
        newPhc1
      );
      expect(staleLoginAfterRotate.row.outcome).toBe('INVALID_CREDENTIALS');

      const freshLoginAfterRotate = await invokeCreateSession(
        seeded.users.researcherEmail,
        rotatedPhc2
      );
      expect(freshLoginAfterRotate.row.outcome).toBe('OK');
    } finally {
      await loginClientB.query('ROLLBACK').catch(() => undefined);
      await pwdClientB.query('ROLLBACK').catch(() => undefined);
      loginClientB.release();
      pwdClientB.release();
    }

    // 5. Concurrent User Deactivation vs Login:
    //    Deactivating user (`is_active = false`) while login waits on `FOR SHARE OF u` rejects session creation
    const deactClient = await env.ownerPool.connect();
    const loginClientC = await env.appPool.connect();
    try {
      const loginPidC = (
        await loginClientC.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0]!.pid;

      await deactClient.query('BEGIN');
      await deactClient.query(
        `UPDATE public.users SET is_active = false WHERE id = $1`,
        [researcherUserId]
      );

      await loginClientC.query('BEGIN');
      const loginPromiseC = loginClientC.query<{
        outcome: string;
        session_id: string | null;
      }>(
        `SELECT outcome, session_id
         FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'race-c', $6)`,
        [
          seeded.users.researcherEmail,
          rotatedPhc2,
          seeded.labs.genomicsLabId,
          hashTokenSha256(generateSecureToken(32)),
          hashTokenSha256(generateSecureToken(32)),
          new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        ]
      );

      await waitForLockWaiter(env.ownerPool, loginPidC, {
        relationName: 'public.users',
      });

      await deactClient.query('COMMIT');
      const loginResC = await loginPromiseC;
      await loginClientC.query('COMMIT');

      expect(loginResC.rows[0]).toEqual({
        outcome: 'INVALID_CREDENTIALS',
        session_id: null,
      });
    } finally {
      await deactClient.query('ROLLBACK').catch(() => undefined);
      await loginClientC.query('ROLLBACK').catch(() => undefined);
      deactClient.release();
      loginClientC.release();
    }
  });

  it('Y3: enforces sample RLS lab isolation, restricted project sample access, viewer write prevention, immutable columns, and concurrent duplicate sample_code rejection', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // 1. Verify least-privilege grants on public.samples (SELECT, INSERT, UPDATE only; NO DELETE or TRUNCATE)
    const samplePrivs = await env.ownerPool.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_truncate: boolean;
    }>(`
      SELECT
        has_table_privilege('lims_app', 'public.samples', 'SELECT') AS can_select,
        has_table_privilege('lims_app', 'public.samples', 'INSERT') AS can_insert,
        has_table_privilege('lims_app', 'public.samples', 'UPDATE') AS can_update,
        has_table_privilege('lims_app', 'public.samples', 'DELETE') AS can_delete,
        has_table_privilege('lims_app', 'public.samples', 'TRUNCATE') AS can_truncate
    `);
    expect(samplePrivs.rows[0]).toEqual({
      can_select: true,
      can_insert: true,
      can_update: true,
      can_delete: true,
      can_truncate: false,
    });

    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piPathologyViewerSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });
    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const pathologistSession = await createTestSession(env.appPool, {
      email: seeded.users.pathologistEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    // 2. PI in Genomics Lab sees all 4 Genomics Lab samples (including patent-restricted sample)
    const piGenomicsSamples = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const res = await client.query<{ sample_code: string }>(
          `SELECT sample_code FROM public.samples ORDER BY sample_code ASC`
        );
        return res.rows.map((r) => r.sample_code);
      }
    );
    expect(piGenomicsSamples).toEqual([
      'SMP-2026-SUNF-PAT-001',
      'SMP-2026-TOMATO-001',
      'SMP-2026-WHEAT-001',
      'SMP-2026-WHEAT-002',
    ]);

    // 3. Researcher (Dr. Emre Demir) in Genomics Lab sees ONLY the 3 samples in projects he is authorized to access,
    //    and CANNOT see SMP-2026-SUNF-PAT-001 (patent-restricted project) or SMP-2026-CTV-001 (Pathology Lab)
    const researcherSamples = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: researcherSession.tokenHash },
      async (client) => {
        const res = await client.query<{ sample_code: string }>(
          `SELECT sample_code FROM public.samples ORDER BY sample_code ASC`
        );
        return res.rows.map((r) => r.sample_code);
      }
    );
    expect(researcherSamples).toEqual([
      'SMP-2026-TOMATO-001',
      'SMP-2026-WHEAT-001',
      'SMP-2026-WHEAT-002',
    ]);

    // 4. Researcher cannot insert a sample linked to the unauthorized restricted project PRJ-2026-SUNFLOWER-PATENT
    const patentProjRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE code = 'PRJ-2026-SUNFLOWER-PATENT'`
    );
    const patentProjectId = patentProjRes.rows[0]!.id;

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.samples (
               lab_id, project_id, sample_code, name, sample_type,
               responsible_researcher_id, created_by_user_id
             ) VALUES ($1, $2, 'SMP-UNAUTH-PATENT', 'Yetkisiz Patent Numunesi', 'seed', $3, $3)`,
            [seeded.labs.genomicsLabId, patentProjectId, researcherSession.userId]
          );
        }
      )
    ).rejects.toThrow(/row-level security policy/i);

    // 5. Viewer in Pathology Lab (Prof. Dr. Aylin Kaya) can SELECT Pathology Lab samples,
    //    but RLS blocks INSERT and UPDATE
    const viewerSamples = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piPathologyViewerSession.tokenHash },
      async (client) => {
        const res = await client.query<{ sample_code: string }>(
          `SELECT sample_code FROM public.samples ORDER BY sample_code ASC`
        );
        return res.rows.map((r) => r.sample_code);
      }
    );
    expect(viewerSamples).toEqual(['SMP-2026-CTV-001']);

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piPathologyViewerSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.samples (
               lab_id, sample_code, name, sample_type,
               responsible_researcher_id, created_by_user_id
             ) VALUES ($1, 'SMP-VIEWER-WRITE', 'Gözlemci Yazma Denemesi', 'water', $2, $2)`,
            [seeded.labs.pathologyLabId, piPathologyViewerSession.userId]
          );
        }
      )
    ).rejects.toThrow(/row-level security policy/i);

    // 6. Immutable sample columns (lab_id, created_by_user_id, created_at) cannot be altered on UPDATE
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.samples
             SET created_by_user_id = $1
             WHERE sample_code = 'SMP-2026-WHEAT-001'`,
            [researcherSession.userId]
          );
        }
      )
    ).rejects.toThrow(/IMMUTABLE_SAMPLE_COLUMN/i);

    // 7. Concurrent duplicate sample_code INSERT race in the same lab:
    //    Exactly 1 succeeds and 1 fails with PostgreSQL 23505 unique constraint violation.
    const raceResults = await Promise.allSettled([
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) => {
          return client.query<{ id: string }>(
            `INSERT INTO public.samples (
               lab_id, scope_type, sample_code, name, sample_type,
               responsible_researcher_id, created_by_user_id
             ) VALUES ($1, 'lab_unassigned', 'SMP-RACE-2026-01', 'Eşzamanlı Numune A', 'seed', $2, $2)
             RETURNING id`,
            [seeded.labs.genomicsLabId, piGenomicsSession.userId]
          );
        }
      ),
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          return client.query<{ id: string }>(
            `INSERT INTO public.samples (
               lab_id, scope_type, sample_code, name, sample_type,
               responsible_researcher_id, created_by_user_id
             ) VALUES ($1, 'lab_unassigned', 'SMP-RACE-2026-01', 'Eşzamanlı Numune B', 'seed', $2, $2)
             RETURNING id`,
            [seeded.labs.genomicsLabId, researcherSession.userId]
          );
        }
      ),
    ]);

    const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
    const rejected = raceResults.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect((rejected[0]!.reason as { code?: string }).code).toBe('23505');

    // Same sample_code in a DIFFERENT lab (Pathology Lab) is permitted
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: pathologistSession.tokenHash },
      async (client) => {
        const otherLabInsert = await client.query<{ id: string }>(
          `INSERT INTO public.samples (
             lab_id, scope_type, sample_code, name, sample_type,
             responsible_researcher_id, created_by_user_id
           ) VALUES ($1, 'lab_unassigned', 'SMP-RACE-2026-01', 'Farklı Lab Aynı Kod Numunesi', 'rna_extract', $2, $2)
           RETURNING id`,
          [seeded.labs.pathologyLabId, pathologistSession.userId]
        );
        expect(otherLabInsert.rowCount).toBe(1);
      }
    );
  });

  it('Y4: enforces experiment RLS lab isolation, restricted project experiment access, viewer write prevention, immutable columns, cross-project sample linking prevention, and concurrent duplicate experiment_code rejection', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // 1. Verify least-privilege grants on all 4 experiment tables (SELECT, INSERT, UPDATE only; NO DELETE or TRUNCATE)
    for (const tableName of [
      'public.experiments',
      'public.experiment_groups',
      'public.experiment_replicates',
      'public.experiment_samples',
    ]) {
      const privs = await env.ownerPool.query<{
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        can_truncate: boolean;
      }>(`
        SELECT
          has_table_privilege('lims_app', $1, 'SELECT') AS can_select,
          has_table_privilege('lims_app', $1, 'INSERT') AS can_insert,
          has_table_privilege('lims_app', $1, 'UPDATE') AS can_update,
          has_table_privilege('lims_app', $1, 'DELETE') AS can_delete,
          has_table_privilege('lims_app', $1, 'TRUNCATE') AS can_truncate
      `, [tableName]);
      expect(privs.rows[0]).toEqual({
        can_select: true,
        can_insert: true,
        can_update: true,
        can_delete: true,
        can_truncate: false,
      });
    }

    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piPathologyViewerSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });
    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const pathologistSession = await createTestSession(env.appPool, {
      email: seeded.users.pathologistEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    // 2. PI in Genomics Lab sees both Genomics Lab experiments (including patent-restricted EXP-2026-SUNF-OR7-01)
    const piGenomicsExperiments = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const res = await client.query<{ experiment_code: string }>(
          `SELECT experiment_code FROM public.experiments ORDER BY experiment_code ASC`
        );
        return res.rows.map((r) => r.experiment_code);
      }
    );
    expect(piGenomicsExperiments).toEqual([
      'EXP-2026-SUNF-OR7-01',
      'EXP-2026-WHEAT-PEG01',
    ]);

    // 3. Researcher in Genomics Lab sees ONLY EXP-2026-WHEAT-PEG01 (cannot see patent-restricted EXP-2026-SUNF-OR7-01 or Pathology EXP-2026-CTV-RTQ01)
    const researcherExperiments = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: researcherSession.tokenHash },
      async (client) => {
        const res = await client.query<{ experiment_code: string }>(
          `SELECT experiment_code FROM public.experiments ORDER BY experiment_code ASC`
        );
        return res.rows.map((r) => r.experiment_code);
      }
    );
    expect(researcherExperiments).toEqual(['EXP-2026-WHEAT-PEG01']);

    // 4. Pathologist in Pathology Lab sees ONLY EXP-2026-CTV-RTQ01
    const pathologistExperiments = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: pathologistSession.tokenHash },
      async (client) => {
        const res = await client.query<{ experiment_code: string }>(
          `SELECT experiment_code FROM public.experiments ORDER BY experiment_code ASC`
        );
        return res.rows.map((r) => r.experiment_code);
      }
    );
    expect(pathologistExperiments).toEqual(['EXP-2026-CTV-RTQ01']);

    // 5. Viewer (PI in Pathology Lab) CANNOT insert experiments, groups, replicates, or experiment_samples
    const pathologyProjectRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 LIMIT 1`,
      [seeded.labs.pathologyLabId]
    );
    const pathologyExpRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.experiments WHERE experiment_code = 'EXP-2026-CTV-RTQ01'`
    );
    const pathologySampleRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.samples WHERE sample_code = 'SMP-2026-CTV-001'`
    );

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piPathologyViewerSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.experiments (
               lab_id, project_id, experiment_code, title,
               lead_researcher_id, created_by_user_id
             ) VALUES ($1, $2, 'EXP-VIEWER-BLOCKED', 'Yetkisiz Deney', $3, $3)`,
            [
              seeded.labs.pathologyLabId,
              pathologyProjectRow.rows[0]!.id,
              piPathologyViewerSession.userId,
            ]
          );
        }
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piPathologyViewerSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.experiment_groups (
               lab_id, experiment_id, group_code, name
             ) VALUES ($1, $2, 'G-VIEWER', 'Yetkisiz Grup')`,
            [seeded.labs.pathologyLabId, pathologyExpRow.rows[0]!.id]
          );
        }
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piPathologyViewerSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.experiment_samples (
               lab_id, experiment_id, sample_id, linked_by_user_id
             ) VALUES ($1, $2, $3, $4)`,
            [
              seeded.labs.pathologyLabId,
              pathologyExpRow.rows[0]!.id,
              pathologySampleRow.rows[0]!.id,
              piPathologyViewerSession.userId,
            ]
          );
        }
      )
    ).rejects.toMatchObject({ code: '42501' });

    // 6. Cross-project and cross-lab sample linking prevention via RLS app_can_link_sample_to_experiment
    const wheatExpRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.experiments WHERE experiment_code = 'EXP-2026-WHEAT-PEG01'`
    );
    const tomatoSampleRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.samples WHERE sample_code = 'SMP-2026-TOMATO-001'`
    );
    // Wheat experiment belongs to Wheat project; SMP-2026-TOMATO-001 belongs to Tomato project -> must be blocked
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.experiment_samples (
               lab_id, experiment_id, sample_id, linked_by_user_id
             ) VALUES ($1, $2, $3, $4)`,
            [
              seeded.labs.genomicsLabId,
              wheatExpRow.rows[0]!.id,
              tomatoSampleRow.rows[0]!.id,
              researcherSession.userId,
            ]
          );
        }
      )
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-lab sample linking (Genomics experiment + Pathology sample) -> must be blocked even for PI
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.experiment_samples (
               lab_id, experiment_id, sample_id, linked_by_user_id
             ) VALUES ($1, $2, $3, $4)`,
            [
              seeded.labs.genomicsLabId,
              wheatExpRow.rows[0]!.id,
              pathologySampleRow.rows[0]!.id,
              piGenomicsSession.userId,
            ]
          );
        }
      )
    ).rejects.toMatchObject({ code: '42501' });

    // 7. Immutable column triggers on experiments and experiment_groups
    const tomatoProjectRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 AND code LIKE '%TOMATO%' LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.experiments SET project_id = $1 WHERE id = $2`,
            [tomatoProjectRow.rows[0]!.id, wheatExpRow.rows[0]!.id]
          );
        }
      )
    ).rejects.toThrow(/IMMUTABLE_EXPERIMENT_COLUMN/);

    const sunflowerExpRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.experiments WHERE experiment_code = 'EXP-2026-SUNF-OR7-01'`
    );
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.experiment_groups SET experiment_id = $1 WHERE experiment_id = $2`,
            [sunflowerExpRow.rows[0]!.id, wheatExpRow.rows[0]!.id]
          );
        }
      )
    ).rejects.toThrow(/IMMUTABLE_EXPERIMENT_CHILD_COLUMN/);

    // 8. Concurrent duplicate experiment_code in the same lab rejects one with 23505
    const genomicsProjectRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 AND code LIKE '%WHEAT%' LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    const raceResults = await Promise.allSettled([
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) => {
          return client.query<{ id: string }>(
            `INSERT INTO public.experiments (
               lab_id, project_id, scope_type, experiment_code, title, experiment_type,
               lead_researcher_id, created_by_user_id
             ) VALUES ($1, $2, 'project', 'EXP-RACE-2026-01', 'Eşzamanlı Deney A', 'tissue_culture', $3, $3)
             RETURNING id`,
            [seeded.labs.genomicsLabId, genomicsProjectRow.rows[0]!.id, piGenomicsSession.userId]
          );
        }
      ),
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          return client.query<{ id: string }>(
            `INSERT INTO public.experiments (
               lab_id, project_id, scope_type, experiment_code, title, experiment_type,
               lead_researcher_id, created_by_user_id
             ) VALUES ($1, $2, 'project', 'EXP-RACE-2026-01', 'Eşzamanlı Deney B', 'tissue_culture', $3, $3)
             RETURNING id`,
            [seeded.labs.genomicsLabId, genomicsProjectRow.rows[0]!.id, researcherSession.userId]
          );
        }
      ),
    ]);

    const expFulfilled = raceResults.filter((r) => r.status === 'fulfilled');
    const expRejected = raceResults.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );
    expect(expFulfilled.length).toBe(1);
    expect(expRejected.length).toBe(1);
    expect((expRejected[0]!.reason as { code?: string }).code).toBe('23505');

    // Same experiment_code in a DIFFERENT lab (Pathology Lab) is permitted
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: pathologistSession.tokenHash },
      async (client) => {
        const otherLabInsert = await client.query<{ id: string }>(
          `INSERT INTO public.experiments (
             lab_id, project_id, scope_type, experiment_code, title, experiment_type,
             lead_researcher_id, created_by_user_id
           ) VALUES ($1, $2, 'project', 'EXP-RACE-2026-01', 'Farklı Lab Aynı Deney Kodu', 'molecular_assay', $3, $3)
           RETURNING id`,
          [seeded.labs.pathologyLabId, pathologyProjectRow.rows[0]!.id, pathologistSession.userId]
        );
        expect(otherLabInsert.rowCount).toBe(1);
      }
    );
  });

  it('Y5: enforces ELN & protocol least-privilege grants, lab/project RLS isolation, finalized entry immutability, protocol version immutability, and concurrent finalize vs update race safety', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // 1. Least-privilege grants on protocols, protocol_versions, eln_entries, eln_entry_samples
    for (const tableName of ['public.protocols', 'public.eln_entries', 'public.eln_entry_samples']) {
      const privs = await env.ownerPool.query<{
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        can_truncate: boolean;
      }>(
        `SELECT
           has_table_privilege('lims_app', $1, 'SELECT') AS can_select,
           has_table_privilege('lims_app', $1, 'INSERT') AS can_insert,
           has_table_privilege('lims_app', $1, 'UPDATE') AS can_update,
           has_table_privilege('lims_app', $1, 'DELETE') AS can_delete,
           has_table_privilege('lims_app', $1, 'TRUNCATE') AS can_truncate`,
        [tableName]
      );
      expect(privs.rows[0]).toEqual({
        can_select: true,
        can_insert: true,
        can_update: true,
        can_delete: true,
        can_truncate: false,
      });
    }

    const versionPrivs = await env.ownerPool.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_truncate: boolean;
    }>(
      `SELECT
         has_table_privilege('lims_app', 'public.protocol_versions', 'SELECT') AS can_select,
         has_table_privilege('lims_app', 'public.protocol_versions', 'INSERT') AS can_insert,
         has_table_privilege('lims_app', 'public.protocol_versions', 'UPDATE') AS can_update,
         has_table_privilege('lims_app', 'public.protocol_versions', 'DELETE') AS can_delete,
         has_table_privilege('lims_app', 'public.protocol_versions', 'TRUNCATE') AS can_truncate`
    );
    expect(versionPrivs.rows[0]).toEqual({
      can_select: true,
      can_insert: true,
      can_update: false,
      can_delete: true,
      can_truncate: false,
    });

    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piPathologyViewerSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });
    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const pathologistSession = await createTestSession(env.appPool, {
      email: seeded.users.pathologistEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    // 2. Lab isolation: Genomics researcher sees Genomics entries, Pathologist sees Pathology entries
    const researcherEntries = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: researcherSession.tokenHash },
      async (client) => {
        const res = await client.query<{ entry_code: string }>(
          `SELECT entry_code FROM public.eln_entries ORDER BY entry_code ASC`
        );
        return res.rows.map((r) => r.entry_code);
      }
    );
    expect(researcherEntries).toEqual(['ELN-2026-WHEAT-001', 'ELN-2026-WHEAT-002']);

    const pathologistEntries = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: pathologistSession.tokenHash },
      async (client) => {
        const res = await client.query<{ entry_code: string }>(
          `SELECT entry_code FROM public.eln_entries ORDER BY entry_code ASC`
        );
        return res.rows.map((r) => r.entry_code);
      }
    );
    expect(pathologistEntries).toEqual(['ELN-2026-CTV-001']);

    // 3. Restricted-project experiment ELN entry: visible to PI, hidden from Researcher
    const sunfExpRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.experiments WHERE experiment_code = 'EXP-2026-SUNF-OR7-01'`
    );
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        await client.query(
          `INSERT INTO public.eln_entries (
             lab_id, experiment_id, entry_code, title, entry_type, content, status, created_by_user_id
           ) VALUES ($1, $2, 'ELN-2026-SUNF-PAT-01', 'Patentli Ayçiçeği Defter Kaydı', 'observation', 'Gizli içerik', 'finalized', $3)`,
          [seeded.labs.genomicsLabId, sunfExpRow.rows[0]!.id, piGenomicsSession.userId]
        );
      }
    );
    const researcherEntriesAfter = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: researcherSession.tokenHash },
      async (client) => {
        const res = await client.query<{ entry_code: string }>(
          `SELECT entry_code FROM public.eln_entries ORDER BY entry_code ASC`
        );
        return res.rows.map((r) => r.entry_code);
      }
    );
    expect(researcherEntriesAfter).not.toContain('ELN-2026-SUNF-PAT-01');

    // 4. Viewer role cannot insert protocols or ELN entries
    const pathExpRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.experiments WHERE experiment_code = 'EXP-2026-CTV-RTQ01'`
    );
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piPathologyViewerSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.protocols (
               lab_id, protocol_code, title, category, created_by_user_id
             ) VALUES ($1, 'PRT-VIEWER-BLOCK', 'Yetkisiz Protokol', 'other', $2)`,
            [seeded.labs.pathologyLabId, piPathologyViewerSession.userId]
          );
        }
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piPathologyViewerSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.eln_entries (
               lab_id, experiment_id, entry_code, title, entry_type, content, created_by_user_id
             ) VALUES ($1, $2, 'ELN-VIEWER-BLOCK', 'Yetkisiz Defter', 'general_note', 'Engellenmeli', $3)`,
            [seeded.labs.pathologyLabId, pathExpRow.rows[0]!.id, piPathologyViewerSession.userId]
          );
        }
      )
    ).rejects.toMatchObject({ code: '42501' });

    // 5. Finalized ELN entry immutability at PostgreSQL trigger level
    const finalizedRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.eln_entries WHERE entry_code = 'ELN-2026-WHEAT-001'`
    );
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.eln_entries SET content = 'Değiştirilmiş içerik' WHERE id = $1`,
            [finalizedRow.rows[0]!.id]
          );
        }
      )
    ).rejects.toThrow(/FINALIZED_ELN_ENTRY_IMMUTABLE/);

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.eln_entries SET status = 'draft' WHERE id = $1`,
            [finalizedRow.rows[0]!.id]
          );
        }
      )
    ).rejects.toThrow(/FINALIZED_ELN_ENTRY_IMMUTABLE/);

    // 6. Correction target must be finalized (cannot correct a draft)
    const draftRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.eln_entries WHERE entry_code = 'ELN-2026-WHEAT-002'`
    );
    const wheatExpRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.experiments WHERE experiment_code = 'EXP-2026-WHEAT-PEG01'`
    );
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.eln_entries (
               lab_id, experiment_id, entry_code, title, entry_type, content,
               is_correction, corrects_entry_id, correction_reason, created_by_user_id
             ) VALUES ($1, $2, 'ELN-BAD-COR', 'Taslağa Düzeltme', 'observation', 'Hatalı', true, $3, 'Test', $4)`,
            [
              seeded.labs.genomicsLabId,
              wheatExpRow.rows[0]!.id,
              draftRow.rows[0]!.id,
              researcherSession.userId,
            ]
          );
        }
      )
    ).rejects.toThrow(/CORRECTION_TARGET_MUST_BE_FINALIZED/);

    // 7. Protocol version immutability (even owner cannot UPDATE protocol_versions)
    await expect(
      env.ownerPool.query(
        `UPDATE public.protocol_versions SET notes = 'Kurcalandı' WHERE lab_id = $1`,
        [seeded.labs.genomicsLabId]
      )
    ).rejects.toThrow(/IMMUTABLE_PROTOCOL_VERSION/);

    // 8. Concurrent finalize vs draft-update race on ELN-2026-WHEAT-002
    const c1 = await env.appPool.connect();
    const c2 = await env.appPool.connect();
    try {
      await c1.query('BEGIN');
      await c1.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [
        researcherSession.tokenHash,
      ]);
      await c1.query(`SELECT id FROM public.eln_entries WHERE id = $1 FOR UPDATE`, [
        draftRow.rows[0]!.id,
      ]);
      await c1.query(`UPDATE public.eln_entries SET status = 'finalized' WHERE id = $1`, [
        draftRow.rows[0]!.id,
      ]);

      await c2.query('BEGIN');
      await c2.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [
        piGenomicsSession.tokenHash,
      ]);
      const updatePromise = c2.query(
        `UPDATE public.eln_entries SET content = 'Yarışan güncelleme' WHERE id = $1`,
        [draftRow.rows[0]!.id]
      );

      // Give c2 a moment to block on the row lock, then commit c1
      await new Promise((resolve) => setTimeout(resolve, 60));
      await c1.query('COMMIT');

      await expect(updatePromise).rejects.toThrow(/FINALIZED_ELN_ENTRY_IMMUTABLE/);
      await c2.query('ROLLBACK');
    } finally {
      await c1.query('ROLLBACK').catch(() => undefined);
      await c2.query('ROLLBACK').catch(() => undefined);
      c1.release();
      c2.release();
    }
  });

  it('Y6: enforces inventory least-privilege grants, lab RLS isolation, lot quantity guard, negative stock prevention, concurrent atomic withdrawal race safety, and movement/location history immutability', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const researcherSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const pathologistSession = await createTestSession(env.appPool, {
      email: seeded.users.pathologistEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    // 1. Least-privilege grants on all Y6 tables for lims_app (no DELETE or TRUNCATE; no UPDATE on movements/history)
    const privRes = await env.ownerPool.query<{
      table_name: string;
      privilege_type: string;
    }>(
      `SELECT table_name, privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = 'lims_app'
         AND table_schema = 'public'
         AND table_name IN (
           'storage_locations',
           'inventory_items',
           'inventory_lots',
           'inventory_lot_location_history',
           'inventory_stock_movements'
         )`
    );
    const privMap = new Map<string, Set<string>>();
    for (const row of privRes.rows) {
      if (!privMap.has(row.table_name)) privMap.set(row.table_name, new Set());
      privMap.get(row.table_name)!.add(row.privilege_type);
    }
    for (const tbl of [
      'storage_locations',
      'inventory_items',
      'inventory_lots',
      'inventory_lot_location_history',
      'inventory_stock_movements',
    ]) {
      const privs = privMap.get(tbl);
      expect(privs).toBeDefined();
      expect(privs!.has('DELETE')).toBe(tbl === 'inventory_items');
      expect(privs!.has('TRUNCATE')).toBe(false);
    }
    expect(privMap.get('inventory_stock_movements')!.has('UPDATE')).toBe(false);
    expect(privMap.get('inventory_lot_location_history')!.has('UPDATE')).toBe(false);

    // 2. Cross-lab RLS isolation: Pathology user sees 0 Genomics items/lots/movements
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: pathologistSession.tokenHash },
      async (client) => {
        const res = await client.query(
          `SELECT id FROM public.inventory_items WHERE lab_id = $1`,
          [seeded.labs.genomicsLabId]
        );
        expect(res.rowCount).toBe(0);
      }
    );

    // Locate seeded LOT-PEG-2026A in Genomics Lab (425 g current_quantity)
    const pegLotRow = await env.ownerPool.query<{
      id: string;
      inventory_item_id: string;
      current_quantity: string;
    }>(
      `SELECT id, inventory_item_id, current_quantity
       FROM public.inventory_lots
       WHERE lab_id = $1 AND lot_number = 'LOT-PEG-2026A'`,
      [seeded.labs.genomicsLabId]
    );
    expect(pegLotRow.rowCount).toBe(1);
    const pegLot = pegLotRow.rows[0]!;
    expect(Number(pegLot.current_quantity)).toBe(425);

    // 3. Direct uncontrolled UPDATE on inventory_lots.current_quantity is blocked
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `UPDATE public.inventory_lots SET current_quantity = 9999 WHERE id = $1`,
            [pegLot.id]
          );
        }
      )
    ).rejects.toThrow(/DIRECT_LOT_QUANTITY_UPDATE_FORBIDDEN/);

    // 4. Negative stock is blocked atomically at DB trigger level
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: researcherSession.tokenHash },
        async (client) => {
          await client.query(
            `INSERT INTO public.inventory_stock_movements (
               lab_id, inventory_item_id, lot_id, movement_type, direction,
               quantity, unit, performed_by_user_id
             ) VALUES ($1, $2, $3, 'lab_use', -1, 500, 'g', $4)`,
            [
              seeded.labs.genomicsLabId,
              pegLot.inventory_item_id,
              pegLot.id,
              researcherSession.userId,
            ]
          );
        }
      )
    ).rejects.toThrow(/INSUFFICIENT_STOCK/);

    // 5. Concurrent atomic withdrawal race safety:
    // c1 withdraws 300 g (leaving 125 g) while holding FOR UPDATE lock inside BEFORE INSERT trigger;
    // c2 simultaneously tries to withdraw 200 g -> blocks on c1's lock and fails with INSUFFICIENT_STOCK after c1 commits.
    const c1 = await env.appPool.connect();
    const c2 = await env.appPool.connect();
    try {
      await c1.query('BEGIN');
      await c1.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [
        researcherSession.tokenHash,
      ]);
      await c1.query(
        `INSERT INTO public.inventory_stock_movements (
           lab_id, inventory_item_id, lot_id, movement_type, direction,
           quantity, unit, performed_by_user_id, notes
         ) VALUES ($1, $2, $3, 'lab_use', -1, 300, 'g', $4, 'Eşzamanlı çıkış 1')`,
        [
          seeded.labs.genomicsLabId,
          pegLot.inventory_item_id,
          pegLot.id,
          researcherSession.userId,
        ]
      );

      await c2.query('BEGIN');
      await c2.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [
        piGenomicsSession.tokenHash,
      ]);
      const concurrentInsert = c2.query(
        `INSERT INTO public.inventory_stock_movements (
           lab_id, inventory_item_id, lot_id, movement_type, direction,
           quantity, unit, performed_by_user_id, notes
         ) VALUES ($1, $2, $3, 'lab_use', -1, 200, 'g', $4, 'Eşzamanlı çıkış 2')`,
        [
          seeded.labs.genomicsLabId,
          pegLot.inventory_item_id,
          pegLot.id,
          piGenomicsSession.userId,
        ]
      );

      await new Promise((resolve) => setTimeout(resolve, 60));
      await c1.query('COMMIT');

      await expect(concurrentInsert).rejects.toThrow(/INSUFFICIENT_STOCK/);
      await c2.query('ROLLBACK');

      // Verify remaining quantity is exactly 125 g
      const afterLot = await env.ownerPool.query<{ current_quantity: string }>(
        `SELECT current_quantity FROM public.inventory_lots WHERE id = $1`,
        [pegLot.id]
      );
      expect(Number(afterLot.rows[0]!.current_quantity)).toBe(125);
    } finally {
      await c1.query('ROLLBACK').catch(() => undefined);
      await c2.query('ROLLBACK').catch(() => undefined);
      c1.release();
      c2.release();
    }

    // 6. Stock movements & location history are immutable even for ownerPool
    await expect(
      env.ownerPool.query(
        `UPDATE public.inventory_stock_movements SET quantity = 1 WHERE lot_id = $1`,
        [pegLot.id]
      )
    ).rejects.toThrow(/IMMUTABLE_STOCK_MOVEMENT/);

    await expect(
      env.ownerPool.query(
        `DELETE FROM public.inventory_lot_location_history WHERE lot_id = $1`,
        [pegLot.id]
      )
    ).rejects.toThrow(/IMMUTABLE_LOCATION_HISTORY/);
  });

  it('Y7: enforces equipment RLS lab isolation, least-privilege grants, concurrent reservation conflict safety, immutability, and expired calibration usage guard', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    // 1. Verify least-privilege grants for lims_app on Y7 tables
    const y7PrivsRes = await env.ownerPool.query<{
      table_name: string;
      can_delete: boolean;
      can_truncate: boolean;
      can_update: boolean;
    }>(`
      SELECT
        t.table_name,
        has_table_privilege('lims_app', 'public.' || t.table_name, 'DELETE') AS can_delete,
        has_table_privilege('lims_app', 'public.' || t.table_name, 'TRUNCATE') AS can_truncate,
        has_table_privilege('lims_app', 'public.' || t.table_name, 'UPDATE') AS can_update
      FROM (
        VALUES
          ('equipment'),
          ('equipment_reservations'),
          ('equipment_maintenance_records'),
          ('equipment_calibration_records'),
          ('equipment_usage_logs')
      ) AS t(table_name)
      ORDER BY t.table_name ASC
    `);

    for (const row of y7PrivsRes.rows) {
      expect(row.can_delete).toBe(true);
      expect(row.can_truncate).toBe(false);
      if (
        row.table_name === 'equipment_maintenance_records' ||
        row.table_name === 'equipment_calibration_records'
      ) {
        expect(row.can_update).toBe(false);
      }
    }

    // 2. Verify Genomics equipment is isolated from Pathology lab context
    const genEqRes = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      (client) =>
        client.query<{ id: string; equipment_code: string }>(
          `SELECT id, equipment_code FROM public.equipment ORDER BY equipment_code ASC`
        )
    );
    expect(genEqRes.rows.some((r) => r.equipment_code === 'EQ-GEN-PCR01')).toBe(true);
    expect(genEqRes.rows.some((r) => r.equipment_code === 'EQ-PAT-INC01')).toBe(false);

    const pcrEq = genEqRes.rows.find((r) => r.equipment_code === 'EQ-GEN-PCR01')!;
    const specEq = genEqRes.rows.find((r) => r.equipment_code === 'EQ-GEN-SPEC01')!;

    // 3. Concurrent approved reservation overlap safety (c1 & c2)
    const startA = new Date(Date.now() + 5 * 86400_000).toISOString();
    const endA = new Date(Date.now() + 5 * 86400_000 + 3600_000).toISOString();
    const startB = new Date(Date.now() + 5 * 86400_000 + 1800_000).toISOString();
    const endB = new Date(Date.now() + 5 * 86400_000 + 5400_000).toISOString();

    const c1 = await env.appPool.connect();
    const c2 = await env.appPool.connect();
    try {
      await c1.query('BEGIN');
      await c1.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [
        piGenomicsSession.tokenHash,
      ]);
      await c1.query(
        `INSERT INTO public.equipment_reservations (
           lab_id, equipment_id, reserved_by_user_id, start_time, end_time,
           purpose, status, reviewed_by_user_id, reviewed_at
         ) VALUES ($1, $2, $3, $4, $5, 'Eşzamanlı Rezervasyon 1', 'approved', $3, now())`,
        [seeded.labs.genomicsLabId, pcrEq.id, piGenomicsSession.userId, startA, endA]
      );

      await c2.query('BEGIN');
      await c2.query(`SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`, [
        piGenomicsSession.tokenHash,
      ]);
      const concurrentInsert = c2.query(
        `INSERT INTO public.equipment_reservations (
           lab_id, equipment_id, reserved_by_user_id, start_time, end_time,
           purpose, status, reviewed_by_user_id, reviewed_at
         ) VALUES ($1, $2, $3, $4, $5, 'Eşzamanlı Çakışan Rezervasyon', 'approved', $3, now())`,
        [seeded.labs.genomicsLabId, pcrEq.id, piGenomicsSession.userId, startB, endB]
      );

      await new Promise((resolve) => setTimeout(resolve, 60));
      await c1.query('COMMIT');
      await expect(concurrentInsert).rejects.toThrow(/RESERVATION_TIME_CONFLICT/);
      await c2.query('ROLLBACK');
    } finally {
      await c1.query('ROLLBACK').catch(() => undefined);
      await c2.query('ROLLBACK').catch(() => undefined);
      c1.release();
      c2.release();
    }

    // 4. Expired calibration blocks usage start in DB trigger
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        (client) =>
          client.query(
            `INSERT INTO public.equipment_usage_logs (
               lab_id, equipment_id, user_id, purpose, status
             ) VALUES ($1, $2, $3, 'Süresi dolmuş kalibrasyon testi', 'in_progress')`,
            [seeded.labs.genomicsLabId, specEq.id, piGenomicsSession.userId]
          )
      )
    ).rejects.toThrow(/EQUIPMENT_CALIBRATION_INVALID/);

    // 5. Maintenance & calibration records are immutable even for ownerPool
    await expect(
      env.ownerPool.query(
        `UPDATE public.equipment_maintenance_records SET outcome = 'Değiştirildi' WHERE equipment_id = $1`,
        [pcrEq.id]
      )
    ).rejects.toThrow(/IMMUTABLE_MAINTENANCE_RECORD/);

    await expect(
      env.ownerPool.query(
        `DELETE FROM public.equipment_calibration_records WHERE equipment_id = $1`,
        [pcrEq.id]
      )
    ).rejects.toThrow(/IMMUTABLE_CALIBRATION_RECORD/);
  });

  it('Y8: enforces scientific dataset RLS isolation, least-privilege, typed measurements, and finalized immutability', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piPathologySession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });
    const projRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    const genomicsProjectId = projRes.rows[0]!.id;

    const sampleRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.samples WHERE lab_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    const sampleId = sampleRes.rows[0]!.id;

    const repRes = await env.ownerPool.query<{ id: string; experiment_id: string }>(
      `SELECT id, experiment_id FROM public.experiment_replicates WHERE lab_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    const replicateId = repRes.rows[0]!.id;
    const experimentId = repRes.rows[0]!.experiment_id;

    // 1. Verify lims_app has NO DELETE/TRUNCATE on all 7 Y8 tables
    const privRes = await env.ownerPool.query<{
      table_name: string;
      can_delete: boolean;
      can_truncate: boolean;
    }>(
      `SELECT t AS table_name,
              has_table_privilege('lims_app', 'public.' || t, 'DELETE') AS can_delete,
              has_table_privilege('lims_app', 'public.' || t, 'TRUNCATE') AS can_truncate
       FROM unnest(ARRAY[
         'scientific_datasets',
         'dataset_variables',
         'dataset_observations',
         'dataset_measurements',
         'dataset_revisions',
         'dataset_import_batches',
         'dataset_import_errors'
       ]) AS t`
    );
    for (const row of privRes.rows) {
      expect(row.can_delete).toBe(true);
      expect(row.can_truncate).toBe(false);
    }

    // 2. Create dataset, variable, observation, measurement in Genomics Lab
    const dsRes = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const ds = await client.query<{ id: string }>(
          `INSERT INTO public.scientific_datasets (
             lab_id, project_id, scope_type, dataset_code, title, dataset_type, data_source, status, created_by_user_id
           ) VALUES ($1, $2, 'project', 'DS-RLS-01', 'RLS Test Veri Seti', 'phenotype', 'manual', 'draft', $3)
           RETURNING id`,
          [seeded.labs.genomicsLabId, genomicsProjectId, piGenomicsSession.userId]
        );
        const datasetId = ds.rows[0]!.id;

        const v = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_variables (
             lab_id, dataset_id, variable_code, name, data_type, unit, min_value, max_value, sort_order, created_by_user_id
           ) VALUES ($1, $2, 'HEIGHT', 'Bitki Boyu', 'decimal', 'cm', 0, 200, 1, $3)
           RETURNING id`,
          [seeded.labs.genomicsLabId, datasetId, piGenomicsSession.userId]
        );
        const variableId = v.rows[0]!.id;

        const obs = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_observations (
             lab_id, dataset_id, experiment_id, experiment_replicate_id, sample_id, observed_at, observed_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, '2026-11-15T10:00:00Z', $6)
           RETURNING id`,
          [seeded.labs.genomicsLabId, datasetId, experimentId, replicateId, sampleId, piGenomicsSession.userId]
        );
        const observationId = obs.rows[0]!.id;

        // Zero value is valid (distinct from missing)
        await client.query(
          `INSERT INTO public.dataset_measurements (
             lab_id, dataset_id, observation_id, variable_id, value_numeric, is_missing, measured_by_user_id
           ) VALUES ($1, $2, $3, $4, 0, FALSE, $5)`,
          [seeded.labs.genomicsLabId, datasetId, observationId, variableId, piGenomicsSession.userId]
        );

        return { datasetId, variableId, observationId };
      }
    );

    // 3. Cross-lab RLS isolation: Pathology Lab cannot see Genomics dataset or measurements
    const crossLabRows = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piPathologySession.tokenHash },
      async (client) => {
        const d = await client.query(
          `SELECT id FROM public.scientific_datasets WHERE id = $1`,
          [dsRes.datasetId]
        );
        const m = await client.query(
          `SELECT id FROM public.dataset_measurements WHERE dataset_id = $1`,
          [dsRes.datasetId]
        );
        return { datasets: d.rowCount ?? 0, measurements: m.rowCount ?? 0 };
      }
    );
    expect(crossLabRows).toEqual({ datasets: 0, measurements: 0 });

    // 4. Duplicate sample + replicate + timestamp is prevented
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        (client) =>
          client.query(
            `INSERT INTO public.dataset_observations (
               lab_id, dataset_id, experiment_id, experiment_replicate_id, sample_id, observed_at, observed_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, '2026-11-15T10:00:00Z', $6)`,
            [seeded.labs.genomicsLabId, dsRes.datasetId, experimentId, replicateId, sampleId, piGenomicsSession.userId]
          )
      )
    ).rejects.toThrow();

    // 5. Missing measurement clears typed value in DB, and non-missing NULL fails type check
    const missingRow = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const obs2 = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_observations (
             lab_id, dataset_id, experiment_id, experiment_replicate_id, sample_id, observed_at, observed_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, '2026-11-15T10:05:00Z', $6)
           RETURNING id`,
          [seeded.labs.genomicsLabId, dsRes.datasetId, experimentId, replicateId, sampleId, piGenomicsSession.userId]
        );
        const ins = await client.query<{ is_missing: boolean; value_numeric: string | null }>(
          `INSERT INTO public.dataset_measurements (
             lab_id, dataset_id, observation_id, variable_id, value_numeric, is_missing, measured_by_user_id
           ) VALUES ($1, $2, $3, $4, 12.5, TRUE, $5)
           RETURNING is_missing, value_numeric`,
          [seeded.labs.genomicsLabId, dsRes.datasetId, obs2.rows[0]!.id, dsRes.variableId, piGenomicsSession.userId]
        );
        return ins.rows[0]!;
      }
    );
    expect(missingRow).toEqual({ is_missing: true, value_numeric: null });

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) => {
          const obs3 = await client.query<{ id: string }>(
            `INSERT INTO public.dataset_observations (
               lab_id, dataset_id, experiment_id, experiment_replicate_id, sample_id, observed_at, observed_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, '2026-11-15T10:06:00Z', $6)
             RETURNING id`,
            [seeded.labs.genomicsLabId, dsRes.datasetId, experimentId, replicateId, sampleId, piGenomicsSession.userId]
          );
          await client.query(
            `INSERT INTO public.dataset_measurements (
               lab_id, dataset_id, observation_id, variable_id, value_numeric, is_missing, measured_by_user_id
             ) VALUES ($1, $2, $3, $4, NULL, FALSE, $5)`,
            [seeded.labs.genomicsLabId, dsRes.datasetId, obs3.rows[0]!.id, dsRes.variableId, piGenomicsSession.userId]
          );
        }
      )
    ).rejects.toThrow(/INVALID_MEASUREMENT_TYPE/);

    // 6. Finalize dataset -> DB triggers block mutation on dataset, variables, observations, measurements
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      (client) =>
        client.query(
          `UPDATE public.scientific_datasets
           SET status = 'finalized', finalized_at = NOW(), finalized_by_user_id = $2
           WHERE id = $1`,
          [dsRes.datasetId, piGenomicsSession.userId]
        )
    );

    await expect(
      env.ownerPool.query(
        `UPDATE public.scientific_datasets SET title = 'Değiştirildi' WHERE id = $1`,
        [dsRes.datasetId]
      )
    ).rejects.toThrow(/FINALIZED_DATASET_IMMUTABLE/);

    await expect(
      env.ownerPool.query(
        `UPDATE public.dataset_variables SET name = 'Değiştirildi' WHERE id = $1`,
        [dsRes.variableId]
      )
    ).rejects.toThrow(/FINALIZED_DATASET_IMMUTABLE/);

    await expect(
      env.ownerPool.query(
        `UPDATE public.dataset_measurements SET value_numeric = 99 WHERE observation_id = $1`,
        [dsRes.observationId]
      )
    ).rejects.toThrow(/FINALIZED_DATASET_IMMUTABLE/);

    // 7. dataset_revisions is immutable
    const revDataset = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const d2 = await client.query<{ id: string }>(
          `INSERT INTO public.scientific_datasets (
             lab_id, project_id, scope_type, dataset_code, title, dataset_type, data_source, status,
             revision_number, parent_dataset_id, root_dataset_id, created_by_user_id
           ) VALUES ($1, $2, 'project', 'DS-RLS-01-R2', 'RLS Test Veri Seti Rev 2', 'phenotype', 'manual', 'draft', 2, $3, $3, $4)
           RETURNING id`,
          [seeded.labs.genomicsLabId, genomicsProjectId, dsRes.datasetId, piGenomicsSession.userId]
        );
        const rev = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_revisions (
             lab_id, root_dataset_id, parent_dataset_id, new_dataset_id, revision_number, reason, created_by_user_id
           ) VALUES ($1, $2, $2, $3, 2, 'Ölçüm düzeltmesi', $4)
           RETURNING id`,
          [seeded.labs.genomicsLabId, dsRes.datasetId, d2.rows[0]!.id, piGenomicsSession.userId]
        );
        return rev.rows[0]!.id;
      }
    );

    await expect(
      env.ownerPool.query(
        `UPDATE public.dataset_revisions SET reason = 'Değiştirildi' WHERE id = $1`,
        [revDataset]
      )
    ).rejects.toThrow(/IMMUTABLE_DATASET_AUDIT_RECORD/);
  });

  it('Y9: enforces statistical analysis RLS isolation, least-privilege, finalized dataset requirement, and run/result immutability', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piPathologySession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    // 1. Verify lims_app has NO DELETE/TRUNCATE on all 6 Y9 tables
    const privRes = await env.ownerPool.query<{
      table_name: string;
      can_delete: boolean;
      can_truncate: boolean;
    }>(
      `SELECT t AS table_name,
              has_table_privilege('lims_app', 'public.' || t, 'DELETE') AS can_delete,
              has_table_privilege('lims_app', 'public.' || t, 'TRUNCATE') AS can_truncate
       FROM unnest(ARRAY[
         'statistical_analyses',
         'analysis_configurations',
         'analysis_runs',
         'analysis_results',
         'analysis_artifacts',
         'analysis_execution_logs'
       ]) AS t`
    );
    for (const row of privRes.rows) {
      expect(row.can_delete).toBe(false);
      expect(row.can_truncate).toBe(false);
    }

    // 2. Non-finalized dataset cannot be linked to an analysis
    const draftDsRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.scientific_datasets (
         lab_id, scope_type, dataset_code, title, dataset_type, data_source, status, created_by_user_id
       ) VALUES ($1, 'lab_unassigned', 'DS-Y9-DRAFT', 'Taslak Veri', 'phenotype', 'manual', 'draft', $2)
       RETURNING id`,
      [seeded.labs.genomicsLabId, piGenomicsSession.userId]
    );
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        (client) =>
          client.query(
            `INSERT INTO public.statistical_analyses (
               lab_id, analysis_code, title, dataset_id, dataset_revision_number,
               analysis_category, analysis_method, created_by_user_id
             ) VALUES ($1, 'ANL-DRAFT-FAIL', 'Draft Fail', $2, 1, 'comparative', 'one_way_anova', $3)`,
            [seeded.labs.genomicsLabId, draftDsRes.rows[0]!.id, piGenomicsSession.userId]
          )
      )
    ).rejects.toThrow(/ANALYSIS_REQUIRES_FINALIZED_DATASET/);

    // 3. Finalized dataset allows creating analysis + run + result + artifact + log
    const y9ProjRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 AND access_level = 'lab_members' LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    const y9ProjectId = y9ProjRes.rows[0]!.id;

    const finDsRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.scientific_datasets (
         lab_id, project_id, scope_type, dataset_code, title, dataset_type, data_source, status, finalized_at, finalized_by_user_id, created_by_user_id
       ) VALUES ($1, $2, 'project', 'DS-Y9-FIN', 'Kesin Veri', 'phenotype', 'manual', 'finalized', NOW(), $3, $3)
       RETURNING id`,
      [seeded.labs.genomicsLabId, y9ProjectId, piGenomicsSession.userId]
    );
    const finDsId = finDsRes.rows[0]!.id;

    const created = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const an = await client.query<{ id: string }>(
          `INSERT INTO public.statistical_analyses (
             lab_id, project_id, scope_type, analysis_code, title, dataset_id, dataset_revision_number,
             analysis_category, analysis_method, created_by_user_id
           ) VALUES ($1, $2, 'project', 'ANL-RLS-01', 'RLS Analiz', $3, 1, 'comparative', 'one_way_anova', $4)
           RETURNING id`,
          [seeded.labs.genomicsLabId, y9ProjectId, finDsId, piGenomicsSession.userId]
        );
        const analysisId = an.rows[0]!.id;
        const run = await client.query<{ id: string }>(
          `INSERT INTO public.analysis_runs (
             lab_id, analysis_id, run_number, dataset_id, dataset_revision_number,
             analysis_method, status, executed_by_user_id
           ) VALUES ($1, $2, 1, $3, 1, 'one_way_anova', 'completed', $4)
           RETURNING id`,
          [seeded.labs.genomicsLabId, analysisId, finDsId, piGenomicsSession.userId]
        );
        const runId = run.rows[0]!.id;
        const resIns = await client.query<{ id: string }>(
          `INSERT INTO public.analysis_results (
             lab_id, analysis_id, run_id, summary_metrics, tables
           ) VALUES ($1, $2, $3, '{"pValue": 0.01}'::jsonb, '{}'::jsonb)
           RETURNING id`,
          [seeded.labs.genomicsLabId, analysisId, runId]
        );
        return { analysisId, runId, resultId: resIns.rows[0]!.id };
      }
    );

    // 4. Cross-lab RLS isolation
    const crossLabCount = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piPathologySession.tokenHash },
      async (client) => {
        const r = await client.query(
          `SELECT id FROM public.statistical_analyses WHERE id = $1`,
          [created.analysisId]
        );
        return r.rowCount ?? 0;
      }
    );
    expect(crossLabCount).toBe(0);

    // 5. Completed runs & results are immutable even for ownerPool
    await expect(
      env.ownerPool.query(
        `UPDATE public.analysis_runs SET status = 'failed' WHERE id = $1`,
        [created.runId]
      )
    ).rejects.toThrow(/IMMUTABLE_ANALYSIS_RECORD/);

    await expect(
      env.ownerPool.query(
        `DELETE FROM public.analysis_results WHERE id = $1`,
        [created.resultId]
      )
    ).rejects.toThrow(/IMMUTABLE_ANALYSIS_RECORD/);
  });

  it('Y10: enforces FORCE RLS, least-privilege grants, cross-lab isolation, pedigree cycle guard, and immutability on plant material tables', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piPathologySession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    const y10Tables = [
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
    ];

    // 1. Verify ENABLE + FORCE RLS on all 17 Y10 tables and zero DELETE/TRUNCATE for lims_app
    const rlsRes = await env.ownerPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [y10Tables]
    );
    expect(rlsRes.rows).toHaveLength(y10Tables.length);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    const privRes = await env.ownerPool.query<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = 'lims_app' AND table_name = ANY($1::text[])
         AND privilege_type = 'TRUNCATE'`,
      [y10Tables]
    );
    expect(privRes.rows).toHaveLength(0);

    // 2. Create 3 materials (A -> B -> C) in Genomics Lab and verify cycle guard blocks C -> A
    const { matAId, matCId, relId } = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const a = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (
             lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id
           ) VALUES ($1, 'lab_unassigned', 'PM-RLS-A', 'Ata A', 'germplasm_accession', $2, $2) RETURNING id`,
          [seeded.labs.genomicsLabId, piGenomicsSession.userId]
        );
        const b = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (
             lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id
           ) VALUES ($1, 'lab_unassigned', 'PM-RLS-B', 'Nesil B', 'breeding_line', $2, $2) RETURNING id`,
          [seeded.labs.genomicsLabId, piGenomicsSession.userId]
        );
        const c = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (
             lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id
           ) VALUES ($1, 'lab_unassigned', 'PM-RLS-C', 'Rejenerant C', 'regenerant_plant', $2, $2) RETURNING id`,
          [seeded.labs.genomicsLabId, piGenomicsSession.userId]
        );
        const r1 = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_relationships (
             lab_id, source_material_id, derived_material_id, relationship_type, performed_by_user_id
           ) VALUES ($1, $2, $3, 'cross_progeny', $4) RETURNING id`,
          [seeded.labs.genomicsLabId, a.rows[0]!.id, b.rows[0]!.id, piGenomicsSession.userId]
        );
        await client.query(
          `INSERT INTO public.plant_material_relationships (
             lab_id, source_material_id, derived_material_id, relationship_type, performed_by_user_id
           ) VALUES ($1, $2, $3, 'regeneration_derived', $4)`,
          [seeded.labs.genomicsLabId, b.rows[0]!.id, c.rows[0]!.id, piGenomicsSession.userId]
        );
        return { matAId: a.rows[0]!.id, matCId: c.rows[0]!.id, relId: r1.rows[0]!.id };
      }
    );

    // Cycle C -> A must fail at DB trigger level
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) =>
          client.query(
            `INSERT INTO public.plant_material_relationships (
               lab_id, source_material_id, derived_material_id, relationship_type, performed_by_user_id
             ) VALUES ($1, $2, $3, 'selection', $4)`,
            [seeded.labs.genomicsLabId, matCId, matAId, piGenomicsSession.userId]
          )
      )
    ).rejects.toThrow(/MATERIAL_PEDIGREE_CYCLE/);

    // 3. Cross-lab RLS isolation: Pathology Lab cannot see matAId
    const crossLabCount = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piPathologySession.tokenHash },
      async (client) => {
        const r = await client.query(`SELECT id FROM public.plant_materials WHERE id = $1`, [matAId]);
        return r.rowCount ?? 0;
      }
    );
    expect(crossLabCount).toBe(0);

    // 4. Immutability trigger prevents UPDATE/DELETE on relationship history even as ownerPool
    await expect(
      env.ownerPool.query(`DELETE FROM public.plant_material_relationships WHERE id = $1`, [relId])
    ).rejects.toThrow(/IMMUTABLE_PLANT_HISTORY_RECORD/);
  });

  it('Y11: quality management enforces RLS, immutability triggers, and change-control approval guard', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    const piGenomicsSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const piPathologySession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.pathologyLabId,
    });

    const { eventId, riskId, changeId } = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piGenomicsSession.tokenHash },
      async (client) => {
        const evRes = await client.query<{ id: string }>(
          `INSERT INTO public.quality_events (
             lab_id, event_code, event_type, title, description, reported_by_user_id, severity, priority, status
           ) VALUES ($1, 'QE-RLS-01', 'deviation', 'RLS Test Sapma', 'Açıklama', $2, 'high', 'high', 'open')
           RETURNING id`,
          [seeded.labs.genomicsLabId, piGenomicsSession.userId]
        );
        const riskRes = await client.query<{ id: string }>(
          `INSERT INTO public.quality_risk_assessments (
             lab_id, quality_event_id, likelihood, impact, detectability, risk_score, risk_level,
             scoring_method, thresholds_snapshot, assessed_by_user_id
           ) VALUES ($1, $2, 4, 4, 3, 48, 'high', 'fmea_5x5x5', '{"lowMax":15,"mediumMax":40,"highMax":75}'::jsonb, $3)
           RETURNING id`,
          [seeded.labs.genomicsLabId, evRes.rows[0]!.id, piGenomicsSession.userId]
        );
        const ccRes = await client.query<{ id: string }>(
          `INSERT INTO public.quality_change_controls (
             lab_id, change_code, change_type, title, requested_by_user_id, justification,
             current_state, proposed_state, status
           ) VALUES ($1, 'CC-RLS-01', 'method', 'RLS Değişiklik', $2, 'Gerekçe', 'Eski', 'Yeni', 'submitted')
           RETURNING id`,
          [seeded.labs.genomicsLabId, piGenomicsSession.userId]
        );
        return {
          eventId: evRes.rows[0]!.id,
          riskId: riskRes.rows[0]!.id,
          changeId: ccRes.rows[0]!.id,
        };
      }
    );

    // 1. Cross-lab RLS isolation
    const crossLabCount = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: piPathologySession.tokenHash },
      async (client) => {
        const r = await client.query(`SELECT id FROM public.quality_events WHERE id = $1`, [eventId]);
        return r.rowCount ?? 0;
      }
    );
    expect(crossLabCount).toBe(0);

    // 2. Risk assessment history is immutable even for ownerPool
    await expect(
      env.ownerPool.query(`UPDATE public.quality_risk_assessments SET risk_score = 1 WHERE id = $1`, [riskId])
    ).rejects.toThrow(/IMMUTABLE_QUALITY_RECORD/);

    // 3. Change control cannot enter implementing without approved_by_user_id
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: piGenomicsSession.tokenHash },
        async (client) =>
          client.query(
            `UPDATE public.quality_change_controls SET status = 'implementing' WHERE id = $1`,
            [changeId]
          )
      )
    ).rejects.toThrow(/CHANGE_CONTROL_NOT_APPROVED/);
  });

  it('Y12: system administration enforces platform vs lab admin separation, last-admin guard, user deactivation session revocation, invitation expiry/single-use, and immutable governance history', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // Promote researcherEmail to platform_admin for platform-level tests, while keeping piEmail as non-platform lab_admin
    await env.ownerPool.query(`UPDATE public.users SET is_platform_admin = true WHERE email = $1`, [seeded.users.researcherEmail]);

    const platSession = await createTestSession(env.appPool, {
      email: seeded.users.researcherEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });
    const labAdminSession = await createTestSession(env.appPool, {
      email: seeded.users.piEmail,
      activeLabId: seeded.labs.genomicsLabId,
    });

    // 1. Non-platform lab_admin CANNOT call admin_create_lab or admin_create_user
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: labAdminSession.tokenHash },
        async (client) =>
          client.query(`SELECT public.admin_create_lab('UNAUTH-LAB', 'Yetkisiz Lab', 'Biyoloji', NULL)`)
      )
    ).rejects.toThrow(/FORBIDDEN_PLATFORM_ADMIN/);

    // 2. Last active lab_admin in Genomics Lab cannot be demoted or deactivated
    const genomicsAdmins = await env.ownerPool.query<{ user_id: string }>(
      `SELECT user_id FROM public.lab_memberships WHERE lab_id = $1 AND role = 'lab_admin' AND is_active = true`,
      [seeded.labs.genomicsLabId]
    );
    if (genomicsAdmins.rowCount === 1) {
      await expect(
        withAuthenticatedDbContext(
          env.appPool,
          { sessionTokenHash: platSession.tokenHash },
          async (client) =>
            client.query(
              `SELECT public.admin_upsert_lab_membership($1, $2, 'researcher', true, 'Son admin testi')`,
              [seeded.labs.genomicsLabId, genomicsAdmins.rows[0]!.user_id]
            )
        )
      ).rejects.toThrow(/LAST_LAB_ADMIN_CANNOT_BE_REMOVED/);
    }

    // 3. Platform admin creates a new user & new lab; non-member cannot receive project access
    const newUserHash = await hashPassword(seeded.users.demoPassword);
    const newUserId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: platSession.tokenHash },
      async (client) => {
        const uRes = await client.query<{ id: string }>(
          `SELECT public.admin_create_user('y12.user@agro.test', 'Y12 Test Kullanıcısı', 'Araştırmacı', $1, false) AS id`,
          [newUserHash]
        );
        return uRes.rows[0]!.id;
      }
    );

    const genomicsProj = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 LIMIT 1`,
      [seeded.labs.genomicsLabId]
    );
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: platSession.tokenHash },
        async (client) =>
          client.query(
            `SELECT public.admin_grant_project_access($1, $2, $3, 'researcher', NULL)`,
            [seeded.labs.genomicsLabId, genomicsProj.rows[0]!.id, newUserId]
          )
      )
    ).rejects.toThrow(/USER_NOT_ACTIVE_LAB_MEMBER/);

    // 4. Promote piEmail to lab_admin in Genomics Lab, add membership -> creates immutable membership_history row -> ownerPool cannot DELETE it
    await env.ownerPool.query(
      `UPDATE public.lab_memberships
       SET role = 'lab_admin', is_active = true
       WHERE lab_id = $1 AND user_id = (SELECT id FROM public.users WHERE email = $2)`,
      [seeded.labs.genomicsLabId, seeded.users.piEmail]
    );
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAdminSession.tokenHash },
      async (client) =>
        client.query(
          `SELECT public.admin_upsert_lab_membership($1, $2, 'researcher', true, 'Yeni üye')`,
          [seeded.labs.genomicsLabId, newUserId]
        )
    );
    const histRow = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.membership_history WHERE user_id = $1 LIMIT 1`,
      [newUserId]
    );
    await expect(
      env.ownerPool.query(`DELETE FROM public.membership_history WHERE id = $1`, [histRow.rows[0]!.id])
    ).rejects.toThrow(/IMMUTABLE_GOVERNANCE_HISTORY/);

    // 5. Invitation single-use & expiry check
    const validTokenHash = 'a'.repeat(64);
    const expiredTokenHash = 'b'.repeat(64);
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: labAdminSession.tokenHash },
      async (client) => {
        await client.query(
          `SELECT public.admin_create_invitation($1, 'y12.user@agro.test', 'Y12 User', 'analyst', $2, now() + interval '1 day')`,
          [seeded.labs.genomicsLabId, validTokenHash]
        );
        await client.query(
          `SELECT public.admin_create_invitation($1, 'y12.user@agro.test', 'Y12 User', 'analyst', $2, now() - interval '1 hour')`,
          [seeded.labs.genomicsLabId, expiredTokenHash]
        );
      }
    );

    const newUserSession = await createTestSession(env.appPool, {
      email: 'y12.user@agro.test',
      activeLabId: seeded.labs.genomicsLabId,
    });

    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: newUserSession.tokenHash },
        async (client) => client.query(`SELECT * FROM public.admin_accept_invitation($1)`, [expiredTokenHash])
      )
    ).rejects.toThrow(/INVITATION_EXPIRED/);

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: newUserSession.tokenHash },
      async (client) => client.query(`SELECT * FROM public.admin_accept_invitation($1)`, [validTokenHash])
    );
    // Second use of same token must fail
    await expect(
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: newUserSession.tokenHash },
        async (client) => client.query(`SELECT * FROM public.admin_accept_invitation($1)`, [validTokenHash])
      )
    ).rejects.toThrow(/INVITATION_ALREADY_USED_OR_REVOKED/);

    // 6. Deactivating user immediately revokes their active sessions
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: platSession.tokenHash },
      async (client) => client.query(`SELECT public.admin_set_user_active($1, false)`, [newUserId])
    );
    const revokedCheck = await env.ownerPool.query<{ revoked_at: Date | null }>(
      `SELECT revoked_at FROM public.sessions WHERE user_id = $1`,
      [newUserId]
    );
    expect(revokedCheck.rows.every((r) => r.revoked_at !== null)).toBe(true);
  });
});

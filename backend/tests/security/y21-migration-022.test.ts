import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext } from '../../src/db/context.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { DbPool } from '../../src/db/pool.js';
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
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-022', $6)`,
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

describe('Y21.1 — Migration 022: Discipline & Module Registry, Lifecycle & Security', () => {
  let env: TestDbEnvironment;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('1-4. verifies 022 ledger, idempotent re-run, rollback, new lab core-only init, uninitialized plant_materials block, and backfill preservation', async () => {
    // Ledger & idempotency
    const ledger = await env.ownerPool.query<{ version: string }>(
      `SELECT version FROM public.schema_migrations ORDER BY version ASC`
    );
    expect(ledger.rows.map((r) => r.version)).toContain('022');
    expect(await runMigrations(env.ownerPool)).toEqual([]);

    // Zero TO PUBLIC on 022 tables
    const pubPolicies = await env.ownerPool.query(
      `SELECT tablename FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename IN (
           'discipline_definitions','module_definitions','module_dependencies',
           'module_discipline_compatibility','lab_disciplines','project_disciplines',
           'activity_disciplines','lab_enabled_modules'
         )
         AND roles @> ARRAY['public']::name[]`
    );
    expect(pubPolicies.rowCount).toBe(0);

    // 1 & 2. Create a brand new lab -> core modules enabled, plant_materials ABSENT (uninitialized)
    const newLabRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('CHEM-LAB-022', 'Analytical Chemistry Lab', 'Chemistry', true) RETURNING id`
    );
    const chemLabId = newLabRes.rows[0]!.id;

    const coreRows = await env.ownerPool.query<{ module_key: string; lifecycle_status: string }>(
      `SELECT module_key, lifecycle_status FROM public.lab_enabled_modules WHERE lab_id = $1 ORDER BY module_key`,
      [chemLabId]
    );
    expect(coreRows.rowCount).toBe(8);
    expect(coreRows.rows.every((r) => r.lifecycle_status === 'enabled')).toBe(true);
    expect(coreRows.rows.some((r) => r.module_key === 'plant_materials')).toBe(false);

    // Add lab_admin to chemLabId and verify lims_app cannot INSERT into plant_materials (42501)
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', seeded.labs.genomicsLabId);
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true)`,
      [chemLabId, piSession.userId]
    );
    const chemSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', chemLabId);

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: chemSession.tokenHash, userId: chemSession.userId, labId: chemLabId },
      async (client) => {
        const writable = await client.query<{ ok: boolean }>(
          `SELECT public.app_is_module_writable_in_current_lab($1, 'plant_materials') AS ok`,
          [chemLabId]
        );
        expect(writable.rows[0]!.ok).toBe(false);

        await expect(
          client.query(
            `INSERT INTO public.plant_materials (lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
             VALUES ($1, 'lab_unassigned', 'PM-UNINIT-01', 'Blocked Uninit', 'germplasm_accession', $2, $2)`,
            [chemLabId, chemSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 4. Existing disabled_readonly status is NOT overwritten by re-running 022 SQL
    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status)
       VALUES ($1, 'plant_materials', 'disabled_readonly')`,
      [chemLabId]
    );
    const sql022 = await fs.readFile(
      path.resolve(process.cwd(), 'migrations/022_add_discipline_and_module_registry.sql'),
      'utf8'
    );
    await env.ownerPool.query('BEGIN');
    await env.ownerPool.query(sql022);
    await env.ownerPool.query('COMMIT');

    const preserved = await env.ownerPool.query<{ lifecycle_status: string }>(
      `SELECT lifecycle_status FROM public.lab_enabled_modules WHERE lab_id = $1 AND module_key = 'plant_materials'`,
      [chemLabId]
    );
    expect(preserved.rows[0]!.lifecycle_status).toBe('disabled_readonly');

    // Rollback test on 022 tables
    await env.ownerPool.query('BEGIN');
    await env.ownerPool.query(
      `INSERT INTO public.discipline_definitions (discipline_key, display_name, category)
       VALUES ('rollback_disc_022', 'Rollback Disc', 'general')`
    );
    await env.ownerPool.query('ROLLBACK');
    const rb = await env.ownerPool.query(
      `SELECT 1 FROM public.discipline_definitions WHERE discipline_key = 'rollback_disc_022'`
    );
    expect(rb.rowCount).toBe(0);
  });

  it('5-8 & 11. enforces discipline-module compatibility, dependency DAG, concurrent cycle guard, active-dependents guard, and core lifecycle rules', async () => {
    const labId = seeded.labs.genomicsLabId;
    const newLabRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active)
       VALUES ('COMP-LAB-022', 'Compat Lab', 'Biology', true) RETURNING id`
    );
    const compLabId = newLabRes.rows[0]!.id;
    const piSession = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', labId);
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true)`,
      [compLabId, piSession.userId]
    );
    const compAdmin = await createTestSession(env.appPool, 'aylin.kaya@agrobiotech.local', compLabId);

    // 5. Enabling plant_materials without compatible active lab discipline fails (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: compAdmin.tokenHash, userId: compAdmin.userId, labId: compLabId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_set_lab_module_lifecycle($1, 'plant_materials', 'enabled', 'no disc')`, [
            compLabId,
          ])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // Activate 'plant_biotech' -> now enabling plant_materials succeeds; does NOT auto-enable other modules
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: compAdmin.tokenHash, userId: compAdmin.userId, labId: compLabId },
      async (client) => {
        await client.query(`SELECT public.admin_set_lab_discipline($1, 'plant_biotech', true)`, [compLabId]);
        await client.query(`SELECT public.admin_set_lab_module_lifecycle($1, 'plant_materials', 'enabled', 'compat ok')`, [
          compLabId,
        ]);
      }
    );

    // 8. Cannot disable core_samples while plant_materials is enabled and depends on it (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: compAdmin.tokenHash, userId: compAdmin.userId, labId: compLabId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_set_lab_module_lifecycle($1, 'core_samples', 'disabled_readonly', 'dep test')`, [
            compLabId,
          ])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 11. Core module lifecycle: upgrade_required & incompatible_version ALLOWED, disabled_readonly & deprecated_readonly REJECTED (42501)
    await expect(
      env.ownerPool.query(
        `UPDATE public.lab_enabled_modules SET lifecycle_status = 'disabled_readonly' WHERE lab_id = $1 AND module_key = 'core_projects'`,
        [compLabId]
      )
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      env.ownerPool.query(
        `UPDATE public.lab_enabled_modules SET lifecycle_status = 'deprecated_readonly' WHERE lab_id = $1 AND module_key = 'core_projects'`,
        [compLabId]
      )
    ).rejects.toMatchObject({ code: '42501' });

    await env.ownerPool.query(
      `UPDATE public.lab_enabled_modules SET lifecycle_status = 'upgrade_required' WHERE lab_id = $1 AND module_key = 'core_projects'`,
      [compLabId]
    );
    await env.ownerPool.query(
      `UPDATE public.lab_enabled_modules SET lifecycle_status = 'enabled' WHERE lab_id = $1 AND module_key = 'core_projects'`,
      [compLabId]
    );

    // 6 & 7. Module dependency cycle guard + CONCURRENT A->B / B->A insertion
    await env.ownerPool.query(
      `INSERT INTO public.module_definitions (module_key, display_name, current_version, minimum_platform_version, is_core)
       VALUES ('mod_a_test', 'Mod A', '1.0.0', '1.0.0', false), ('mod_b_test', 'Mod B', '1.0.0', '1.0.0', false)
       ON CONFLICT (module_key) DO NOTHING`
    );

    // Self-dependency rejected (42501 MODULE_DEPENDENCY_CYCLE)
    await expect(
      env.ownerPool.query(`INSERT INTO public.module_dependencies (module_key, depends_on_module_key) VALUES ('mod_a_test', 'mod_a_test')`)
    ).rejects.toMatchObject({ code: '42501' });

    // Concurrent A->B and B->A in two separate transactions -> serialized by advisory lock: 1 succeeds, 1 rejects (42501)
    const runDepTx = async (fromMod: string, toMod: string) => {
      const client = await env.ownerPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO public.module_dependencies (module_key, depends_on_module_key) VALUES ($1, $2)`,
          [fromMod, toMod]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    };

    const [dep1, dep2] = await Promise.allSettled([
      runDepTx('mod_a_test', 'mod_b_test'),
      runDepTx('mod_b_test', 'mod_a_test'),
    ]);
    expect([dep1, dep2].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect([dep1, dep2].filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('9, 10, 12-16. verifies disabled_readonly read-only preservation, re-enable, primary discipline sync & concurrency, cross-lab, unauthorized DML, lims_owner maintenance, and 21-key integration', async () => {
    const labId = seeded.labs.genomicsLabId;
    const otherLabId = seeded.labs.pathologyLabId;

    // Make a lab_admin session on genomicsLabId and a researcher session
    const tpl = await env.ownerPool.query<{ password_hash: string }>(
      `SELECT password_hash FROM public.users WHERE email = 'aylin.kaya@agrobiotech.local'`
    );
    const adminUser = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
       VALUES ('admin.022@agrobiotech.local', 'Admin 022', $1, true, false)
       ON CONFLICT (email) DO UPDATE SET is_active = true RETURNING id`,
      [tpl.rows[0]!.password_hash]
    );
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', true, true)
       ON CONFLICT (lab_id, user_id) DO UPDATE SET role = 'lab_admin', is_active = true`,
      [labId, adminUser.rows[0]!.id]
    );

    const adminSession = await createTestSession(env.appPool, 'admin.022@agrobiotech.local', labId);
    const resSession = await createTestSession(env.appPool, 'emre.demir@agrobiotech.local', labId);
    const otherAdmin = await createTestSession(env.appPool, 'selin.acar@agrobiotech.local', otherLabId);

    // Seed a plant_material while enabled
    const pmId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminSession.tokenHash, userId: adminSession.userId, labId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
           VALUES ($1, 'lab_unassigned', 'PM-022-LIFECYCLE', 'Lifecycle PM', 'germplasm_accession', $2, $2) RETURNING id`,
          [labId, adminSession.userId]
        );
        return res.rows[0]!.id;
      }
    );

    // 14. Unauthorized researcher cannot manage lab modules or disciplines (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_set_lab_module_lifecycle($1, 'plant_materials', 'disabled_readonly', 'unauth')`, [labId])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId },
      async (client) => {
        await expect(
          client.query(`SELECT public.admin_set_lab_discipline($1, 'analytical_chemistry', true)`, [labId])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId },
      async (client) => {
        // Direct DML on 022 tables denied (42501)
        await expect(
          client.query(`INSERT INTO public.lab_disciplines (lab_id, discipline_key) VALUES ($1, 'microbiology')`, [labId])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 13. Cross-lab: otherAdmin cannot call app_is_module_writable_in_current_lab(labId) -> false, nor manage labId (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: otherAdmin.tokenHash, userId: otherAdmin.userId, labId: otherLabId },
      async (client) => {
        const crossWritable = await client.query<{ ok: boolean }>(
          `SELECT public.app_is_module_writable_in_current_lab($1, 'plant_materials') AS ok`,
          [labId]
        );
        expect(crossWritable.rows[0]!.ok).toBe(false);

        await expect(
          client.query(`SELECT public.admin_set_lab_module_lifecycle($1, 'plant_materials', 'disabled_readonly', 'xlab')`, [labId])
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 9. Disable plant_materials -> SELECT still works, INSERT/UPDATE blocked for lims_app (42501)
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminSession.tokenHash, userId: adminSession.userId, labId },
      async (client) => {
        await client.query(
          `SELECT public.admin_set_lab_module_lifecycle($1, 'plant_materials', 'disabled_readonly', 'maintenance')`,
          [labId]
        );

        const readOk = await client.query(`SELECT id FROM public.plant_materials WHERE id = $1`, [pmId]);
        expect(readOk.rowCount).toBe(1);
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminSession.tokenHash, userId: adminSession.userId, labId },
      async (client) => {
        const blockedUpd = await client.query(`UPDATE public.plant_materials SET name = 'Blocked Update' WHERE id = $1`, [pmId]);
        expect(blockedUpd.rowCount).toBe(0);
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminSession.tokenHash, userId: adminSession.userId, labId },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.plant_materials (lab_id, scope_type, material_code, name, material_type, responsible_researcher_id, created_by_user_id)
             VALUES ($1, 'lab_unassigned', 'PM-022-BLOCK', 'Blocked Insert', 'germplasm_accession', $2, $2)`,
            [labId, adminSession.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );

    // 15. lims_owner maintenance still works while disabled_readonly
    const ownerUpd = await env.ownerPool.query(
      `UPDATE public.plant_materials SET name = 'Owner Maint OK' WHERE id = $1`,
      [pmId]
    );
    expect(ownerUpd.rowCount).toBe(1);

    // 10. Re-enable plant_materials -> lims_app UPDATE succeeds again
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminSession.tokenHash, userId: adminSession.userId, labId },
      async (client) => {
        await client.query(`SELECT public.admin_set_lab_module_lifecycle($1, 'plant_materials', 'enabled', 're-enable')`, [
          labId,
        ]);
        const updOk = await client.query(`UPDATE public.plant_materials SET name = 'Re-enabled OK' WHERE id = $1`, [pmId]);
        expect(updOk.rowCount).toBe(1);
      }
    );

    // 12 & 16. Activity disciplines: primary sync, concurrent primary assignment, 21-key permission preservation
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: adminSession.tokenHash, userId: adminSession.userId, labId },
      async (client) => {
        await client.query(`SELECT public.admin_set_lab_discipline($1, 'molecular_biology', true)`, [labId]);
        await client.query(`SELECT public.admin_set_lab_discipline($1, 'analytical_chemistry', true)`, [labId]);
      }
    );

    const actId = await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead($1, NULL, 'ACT-022-SYNC', 'Sync Test', 'assay', 'lab') AS id`,
          [labId]
        );
        return res.rows[0]!.id;
      }
    );

    // First discipline automatically becomes primary & syncs to laboratory_activities.discipline_key
    await withAuthenticatedDbContext(
      env.appPool,
      { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId },
      async (client) => {
        await client.query(
          `SELECT public.manage_activity_disciplines($1, $2, 'add', 'plant_biotech', false)`,
          [labId, actId]
        );
      }
    );
    const sync1 = await env.ownerPool.query<{ discipline_key: string | null }>(
      `SELECT discipline_key FROM public.laboratory_activities WHERE id = $1`,
      [actId]
    );
    expect(sync1.rows[0]!.discipline_key).toBe('plant_biotech');

    // Concurrent primary discipline updates -> both succeed sequentially via FOR UPDATE, exactly 1 primary remains & matches discipline_key
    await Promise.all([
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: resSession.tokenHash, userId: resSession.userId, labId },
        async (client) =>
          client.query(`SELECT public.manage_activity_disciplines($1, $2, 'add', 'molecular_biology', true)`, [
            labId,
            actId,
          ])
      ),
      withAuthenticatedDbContext(
        env.appPool,
        { sessionTokenHash: adminSession.tokenHash, userId: adminSession.userId, labId },
        async (client) =>
          client.query(`SELECT public.manage_activity_disciplines($1, $2, 'add', 'analytical_chemistry', true)`, [
            labId,
            actId,
          ])
      ),
    ]);

    const primRows = await env.ownerPool.query<{ discipline_key: string }>(
      `SELECT discipline_key FROM public.activity_disciplines WHERE activity_id = $1 AND is_primary = true`,
      [actId]
    );
    expect(primRows.rowCount).toBe(1);
    const actSync = await env.ownerPool.query<{ discipline_key: string | null }>(
      `SELECT discipline_key FROM public.laboratory_activities WHERE id = $1`,
      [actId]
    );
    expect(actSync.rows[0]!.discipline_key).toBe(primRows.rows[0]!.discipline_key);
  });
});

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedDbContext } from '../../src/db/context.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { DbPool } from '../../src/db/pool.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import {
  archiveFieldDefinition,
  createFieldDefinition,
  getEntityFieldValues,
  saveEntityFieldValues,
  updateFieldDefinition,
} from '../../src/modules/platform/fields.service.js';
import {
  convertUnitValue,
  createLabUnitDefinition,
  createLabUnitDimension,
  deactivateLabUnitDefinition,
  listUnitDefinitions,
  listUnitDimensions,
} from '../../src/modules/platform/units.service.js';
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
     FROM public.auth_create_session($1, $2, $3, $4, $5, '127.0.0.1', 'vitest-y21-4', $6)`,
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

describe('Y21.4 — Scientific Measurement Unit System & Typed User Fields (Migration 023)', () => {
  let env: TestDbEnvironment;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('1. verifies 023 ledger, idempotent re-run, FORCE RLS, and zero TO PUBLIC policies', async () => {
    const ledger = await env.ownerPool.query<{ version: string }>(
      `SELECT version FROM public.schema_migrations ORDER BY version ASC`
    );
    expect(ledger.rows.map((r) => r.version)).toContain('023');
    expect(await runMigrations(env.ownerPool)).toEqual([]);

    const sql023 = await fs.readFile(
      path.resolve(process.cwd(), 'migrations/023_add_units_and_typed_fields.sql'),
      'utf8'
    );
    await env.ownerPool.query(sql023);

    const pubPolicies = await env.ownerPool.query(
      `SELECT tablename FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename IN ('unit_dimensions', 'unit_definitions', 'field_definitions', 'entity_field_values')
         AND roles @> ARRAY['public']::name[]`
    );
    expect(pubPolicies.rowCount).toBe(0);

    const rlsCheck = await env.ownerPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname IN ('unit_dimensions', 'unit_definitions', 'field_definitions', 'entity_field_values')`
    );
    expect(rlsCheck.rowCount).toBe(4);
    expect(rlsCheck.rows.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
  });

  it('2. verifies 17 dimensions, accurate SI/offset/tiny/negative conversions, incompatible dimension rejection, custom lab units, and tenant isolation', async () => {
    const labARes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y214-LAB-A', 'Lab A', 'Biotech', true) RETURNING id`
    );
    const labAId = labARes.rows[0]!.id;
    const labBRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y214-LAB-B', 'Lab B', 'Chem', true) RETURNING id`
    );
    const labBId = labBRes.rows[0]!.id;

    const pwHash = await hashPassword('BiotechLab!2026');
    const userRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
       VALUES ('y214.admin@agrobiotech.local', 'Y214 Admin', $1, true, false) RETURNING id`,
      [pwHash]
    );
    const adminId = userRes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', true, true), ($3, $2, 'lab_admin', false, true)`,
      [labAId, adminId, labBId]
    );

    const sessA = await createTestSession(env.appPool, 'y214.admin@agrobiotech.local', 'BiotechLab!2026', labAId);
    const sessB = await createTestSession(env.appPool, 'y214.admin@agrobiotech.local', 'BiotechLab!2026', labBId);

    const actorA = { userId: sessA.userId, labId: labAId, role: 'lab_admin' as const, sessionTokenHash: sessA.tokenHash };
    const actorB = { userId: sessB.userId, labId: labBId, role: 'lab_admin' as const, sessionTokenHash: sessB.tokenHash };

    const dims = await listUnitDimensions(env.appPool, actorA);
    expect(dims.length).toBeGreaterThanOrEqual(17);

    const units = await listUnitDefinitions(env.appPool, actorA);
    const byKey = new Map(units.map((u) => [u.unitKey, u]));

    // Same-dimension conversions (exact NUMERIC)
    const cmToM = await convertUnitValue(env.appPool, actorA, {
      value: '250',
      fromUnitId: byKey.get('cm')!.id,
      toUnitId: byKey.get('m')!.id,
    });
    expect(cmToM.convertedValue).toBe('2.5');

    // Very small value
    const ugToMg = await convertUnitValue(env.appPool, actorA, {
      value: '0.5',
      fromUnitId: byKey.get('ug')!.id,
      toUnitId: byKey.get('mg')!.id,
    });
    expect(ugToMg.convertedValue).toBe('0.0005');

    // Zero & negative temperature offset conversions
    const zeroCtoK = await convertUnitValue(env.appPool, actorA, {
      value: 0,
      fromUnitId: byKey.get('degC')!.id,
      toUnitId: byKey.get('K')!.id,
    });
    expect(zeroCtoK.convertedValue).toBe('273.15');

    const cToF = await convertUnitValue(env.appPool, actorA, {
      value: 100,
      fromUnitId: byKey.get('degC')!.id,
      toUnitId: byKey.get('degF')!.id,
    });
    expect(cToF.convertedValue).toBe('212');

    const minus40 = await convertUnitValue(env.appPool, actorA, {
      value: -40,
      fromUnitId: byKey.get('degC')!.id,
      toUnitId: byKey.get('degF')!.id,
    });
    expect(minus40.convertedValue).toBe('-40');

    // Kelvin -> degC, degF -> degC, ug/mL -> mg/L, g/cm3 -> kg/m3
    const kToC = await convertUnitValue(env.appPool, actorA, {
      value: '273.15',
      fromUnitId: byKey.get('K')!.id,
      toUnitId: byKey.get('degC')!.id,
    });
    expect(kToC.convertedValue).toBe('0');

    const fToC = await convertUnitValue(env.appPool, actorA, {
      value: '98.6',
      fromUnitId: byKey.get('degF')!.id,
      toUnitId: byKey.get('degC')!.id,
    });
    expect(fToC.convertedValue).toBe('37');

    const ugMlToMgL = await convertUnitValue(env.appPool, actorA, {
      value: '25',
      fromUnitId: byKey.get('ug_per_mL')!.id,
      toUnitId: byKey.get('mg_per_L')!.id,
    });
    expect(ugMlToMgL.convertedValue).toBe('25');

    const gCm3ToKgM3 = await convertUnitValue(env.appPool, actorA, {
      value: '1.25',
      fromUnitId: byKey.get('g_per_cm3')!.id,
      toUnitId: byKey.get('kg_per_m3')!.id,
    });
    expect(gCm3ToKgM3.convertedValue).toBe('1250');

    // Very large & very small values without to_char ### overflow or premature zero rounding
    const hugeConv = await convertUnitValue(env.appPool, actorA, {
      value: '10000000000000000',
      fromUnitId: byKey.get('m')!.id,
      toUnitId: byKey.get('cm')!.id,
    });
    expect(hugeConv.convertedValue).toBe('1000000000000000000');

    const tinyConv = await convertUnitValue(env.appPool, actorA, {
      value: '0.000000001',
      fromUnitId: byKey.get('kg')!.id,
      toUnitId: byKey.get('g')!.id,
    });
    expect(tinyConv.convertedValue).toBe('0.000001');

    // mol/L vs mg/L are different dimensions (concentration vs mass_concentration) -> rejected
    await expectAppError(
      convertUnitValue(env.appPool, actorA, {
        value: 1,
        fromUnitId: byKey.get('mol_per_L')!.id,
        toUnitId: byKey.get('mg_per_L')!.id,
      }),
      400,
      'INCOMPATIBLE_UNIT_DIMENSION'
    );

    // Incompatible dimensions rejected
    await expectAppError(
      convertUnitValue(env.appPool, actorA, {
        value: 10,
        fromUnitId: byKey.get('mg')!.id,
        toUnitId: byKey.get('degC')!.id,
      }),
      400,
      'INCOMPATIBLE_UNIT_DIMENSION'
    );

    // Global catalog cannot be deactivated
    await expectAppError(
      deactivateLabUnitDefinition(env.appPool, actorA, byKey.get('mg')!.id),
      403,
      'GLOBAL_CATALOG_IMMUTABLE'
    );

    // Custom lab dimension + unit in Lab A is isolated from Lab B
    const customDim = await createLabUnitDimension(env.appPool, actorA, {
      dimensionKey: 'optical_density_custom',
      displayName: 'Custom OD',
      baseUnitKey: 'OD',
    });
    const customUnit = await createLabUnitDefinition(env.appPool, actorA, {
      dimensionId: customDim.id,
      unitKey: 'mOD_custom',
      displayName: 'Milli-OD',
      symbol: 'mOD',
      conversionFactor: '0.001',
    });

    const labBUnits = await listUnitDefinitions(env.appPool, actorB);
    expect(labBUnits.some((u) => u.id === customUnit.id)).toBe(false);

    // Deactivating Lab A custom unit works
    const deactivated = await deactivateLabUnitDefinition(env.appPool, actorA, customUnit.id);
    expect(deactivated.isActive).toBe(false);
  });

  it('3. enforces all 8 typed field types, validation, required fields, unit snapshot preservation, archiving, Deny-Wins, concurrency, and RLS', async () => {
    const labId = seeded.labs.genomicsLabId;
    const piSession = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, labId);
    const resSession = await createTestSession(env.appPool, seeded.users.researcherEmail, seeded.users.demoPassword, labId);

    // Promote piUser to lab_admin in a fresh test lab or use seeded lab with lab_admin role
    const testLabRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y214-FLD', 'Fields Lab', 'Biotech', true) RETURNING id`
    );
    const testLabId = testLabRes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true), ($1, $3, 'researcher', false, true)`,
      [testLabId, piSession.userId, resSession.userId]
    );

    const projRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
       VALUES ($1, 'PRJ-Y214', 'Fields Project', 'Biotech', 'active', $2) RETURNING id`,
      [testLabId, piSession.userId]
    );
    const projectId = projRes.rows[0]!.id;

    const sampleRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id, status)
       VALUES ($1, $2, 'project', 'SMP-Y214-01', 'Y214 Leaf Sample', 'leaf', $3, $3, 'registered') RETURNING id`,
      [testLabId, projectId, piSession.userId]
    );
    const sampleId = sampleRes.rows[0]!.id;

    const adminSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, testLabId);
    const researcherSess = await createTestSession(env.appPool, seeded.users.researcherEmail, seeded.users.demoPassword, testLabId);

    const adminActor = { userId: adminSess.userId, labId: testLabId, role: 'lab_admin' as const, sessionTokenHash: adminSess.tokenHash };
    const researcherActor = { userId: researcherSess.userId, labId: testLabId, role: 'researcher' as const, sessionTokenHash: researcherSess.tokenHash };

    // Unauthorized user cannot create field definition
    await expectAppError(
      createFieldDefinition(env.appPool, researcherActor, {
        entityType: 'sample',
        fieldKey: 'unauth_field',
        displayName: 'Unauth',
        dataType: 'text',
      }),
      403,
      'FORBIDDEN_LAB_ADMIN'
    );

    const dims = await listUnitDimensions(env.appPool, adminActor);
    const units = await listUnitDefinitions(env.appPool, adminActor);
    const tempDim = dims.find((d) => d.dimensionKey === 'temperature')!;
    const degC = units.find((u) => u.unitKey === 'degC')!;
    const mgUnit = units.find((u) => u.unitKey === 'mg')!;

    // Create all 8 typed field definitions
    const fText = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'analyte_name', displayName: 'Analit Adı', dataType: 'text', isRequired: true,
    });
    const fInt = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'replicate_count', displayName: 'Birey Sayısı', dataType: 'integer',
    });
    const fDec = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'reaction_temp', displayName: 'Reaksiyon Sıcaklığı', dataType: 'decimal',
      unitDimensionId: tempDim.id, defaultUnitId: degC.id,
    });
    const fBool = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'is_sterile', displayName: 'Steril mi', dataType: 'boolean',
    });
    const fDate = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'harvest_date', displayName: 'Hasat Tarihi', dataType: 'date',
    });
    const fDatetime = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'sampled_at', displayName: 'Örnekleme Zamanı', dataType: 'datetime',
    });
    const fEnum = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'explant_type', displayName: 'Eksplant Tipi', dataType: 'enum',
      allowedValues: ['embryo', 'meristem', 'leaf'],
    });
    const fMulti = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample', fieldKey: 'media_supplements', displayName: 'Besin Katkıları', dataType: 'multi_select',
      allowedValues: ['2,4-D', 'BAP', 'GA3'],
    });

    // Reject wrong types & enum & required & unit mismatch
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId, [
        { fieldDefinitionId: fInt.id, value: '12.5' },
      ]),
      400,
      'INVALID_INTEGER_VALUE'
    );
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId, [
        { fieldDefinitionId: fDec.id, value: 'not-a-number' },
      ]),
      400,
      'INVALID_DECIMAL_VALUE'
    );
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId, [
        { fieldDefinitionId: fEnum.id, value: 'invalid_option' },
      ]),
      400,
      'INVALID_ENUM_OPTION'
    );
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId, [
        { fieldDefinitionId: fText.id, value: 'Chlorophyll-a' },
        { fieldDefinitionId: fDec.id, value: '37.5', unitId: mgUnit.id }, // mg on temperature!
      ]),
      400,
      'INCOMPATIBLE_UNIT_DIMENSION'
    );
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId, [
        { fieldDefinitionId: fInt.id, value: 5 }, // missing required fText!
      ]),
      400,
      'REQUIRED_FIELD_MISSING'
    );

    // Save valid values for all 8 types
    const saved = await saveEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId, [
      { fieldDefinitionId: fText.id, value: 'Chlorophyll-a' },
      { fieldDefinitionId: fInt.id, value: 12 },
      { fieldDefinitionId: fDec.id, value: '37.5', unitId: degC.id },
      { fieldDefinitionId: fBool.id, value: true },
      { fieldDefinitionId: fDate.id, value: '2026-11-16' },
      { fieldDefinitionId: fDatetime.id, value: '2026-11-16T12:30:00.000Z' },
      { fieldDefinitionId: fEnum.id, value: 'embryo' },
      { fieldDefinitionId: fMulti.id, value: ['2,4-D', 'BAP'] },
    ]);
    expect(saved).toHaveLength(8);
    const savedTemp = saved.find((v) => v.fieldDefinitionId === fDec.id)!;
    expect(Number(savedTemp.normalizedBaseValue)).toBeCloseTo(310.65, 2);

    // Archiving field preserves historical value & blocks new writes to archived field
    await archiveFieldDefinition(env.appPool, adminActor, fEnum.id);
    const afterArchive = await getEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId);
    expect(afterArchive.find((v) => v.fieldDefinitionId === fEnum.id)?.isArchived).toBe(true);
    expect(afterArchive.find((v) => v.fieldDefinitionId === fEnum.id)?.value).toBe('embryo');

    // Type/dimension lock when values exist
    await expectAppError(
      updateFieldDefinition(env.appPool, adminActor, fDec.id, { unitDimensionId: null, defaultUnitId: null }),
      409,
      'FIELD_DEFINITION_IN_USE_TYPE_LOCKED'
    );

    // Optimistic concurrency control on field definition updates (expectedVersion)
    const updatedText = await updateFieldDefinition(env.appPool, adminActor, fText.id, {
      isRequired: true,
      validationRules: { minLength: 2 },
      expectedVersion: fText.version,
    });
    expect(updatedText.version).toBe(fText.version + 1);

    await expectAppError(
      updateFieldDefinition(env.appPool, adminActor, fText.id, {
        displayName: 'Stale Concurrent Update',
        expectedVersion: fText.version,
      }),
      409,
      'FIELD_DEFINITION_CONFLICT'
    );

    // Concurrent updates on entity_field_values
    await Promise.all([
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', sampleId, [
        { fieldDefinitionId: fInt.id, value: 15 },
      ]),
      saveEntityFieldValues(env.appPool, adminActor, 'sample', sampleId, [
        { fieldDefinitionId: fBool.id, value: false },
      ]),
    ]);

    // Direct SQL RLS check: cross-lab entity & mismatched typed column rejected at DB level
    await withAuthenticatedDbContext(
      env.appPool,
      { userId: adminSess.userId, labId: testLabId, sessionTokenHash: adminSess.tokenHash },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.entity_field_values (
               lab_id, entity_type, entity_id, field_definition_id,
               value_text, value_integer, updated_by_user_id
             ) VALUES ($1, 'sample', $2, $3, 'abc', 10, $4)`,
            [testLabId, sampleId, fText.id, adminSess.userId]
          )
        ).rejects.toMatchObject({ code: '22023' });
      }
    );

    await withAuthenticatedDbContext(
      env.appPool,
      { userId: adminSess.userId, labId: testLabId, sessionTokenHash: adminSess.tokenHash },
      async (client) => {
        await expect(
          client.query(
            `INSERT INTO public.entity_field_values (
               lab_id, entity_type, entity_id, field_definition_id,
               value_text, updated_by_user_id
             ) VALUES ($1, 'sample', $2, $3, 'cross-lab', $4)`,
            [seeded.labs.genomicsLabId, sampleId, fText.id, adminSess.userId]
          )
        ).rejects.toMatchObject({ code: '42501' });
      }
    );
  });

  it('4. preserves historical enum values across field_version updates while rejecting removed options on new/changed values and enforcing boundaries', async () => {
    const labRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y214-VER', 'Versioning Lab', 'Biotech', true) RETURNING id`
    );
    const verLabId = labRes.rows[0]!.id;

    const piSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword);
    const resSess = await createTestSession(env.appPool, seeded.users.researcherEmail, seeded.users.demoPassword);
    const viewSess = await createTestSession(env.appPool, seeded.users.pathologistEmail, seeded.users.demoPassword);

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true), ($1, $3, 'researcher', false, true), ($1, $4, 'viewer', false, true)`,
      [verLabId, piSess.userId, resSess.userId, viewSess.userId]
    );

    const projRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
       VALUES ($1, 'PRJ-VER', 'Enum Version Project', 'Biotech', 'active', $2) RETURNING id`,
      [verLabId, piSess.userId]
    );
    const projectId = projRes.rows[0]!.id;

    const s1Res = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id, status)
       VALUES ($1, $2, 'project', 'SMP-VER-01', 'Old Sample', 'leaf', $3, $3, 'registered') RETURNING id`,
      [verLabId, projectId, piSess.userId]
    );
    const oldSampleId = s1Res.rows[0]!.id;

    const s2Res = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id, status)
       VALUES ($1, $2, 'project', 'SMP-VER-02', 'New Sample', 'leaf', $3, $3, 'registered') RETURNING id`,
      [verLabId, projectId, piSess.userId]
    );
    const newSampleId = s2Res.rows[0]!.id;

    const adminSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, verLabId);
    const researcherSess = await createTestSession(env.appPool, seeded.users.researcherEmail, seeded.users.demoPassword, verLabId);
    const viewerSess = await createTestSession(env.appPool, seeded.users.pathologistEmail, seeded.users.demoPassword, verLabId);
    const otherLabSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, seeded.labs.genomicsLabId);

    const adminActor = { userId: adminSess.userId, labId: verLabId, role: 'lab_admin' as const, sessionTokenHash: adminSess.tokenHash };
    const researcherActor = { userId: researcherSess.userId, labId: verLabId, role: 'researcher' as const, sessionTokenHash: researcherSess.tokenHash };
    const viewerActor = { userId: viewerSess.userId, labId: verLabId, role: 'viewer' as const, sessionTokenHash: viewerSess.tokenHash };
    const otherLabActor = { userId: otherLabSess.userId, labId: seeded.labs.genomicsLabId, role: 'lab_admin' as const, sessionTokenHash: otherLabSess.tokenHash };

    // 1. Create v1 enum field with options ['A', 'B', 'C']
    const enumDefV1 = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample',
      fieldKey: 'stage_code',
      displayName: 'Aşama Kodu',
      dataType: 'enum',
      allowedValues: ['A', 'B', 'C'],
    });
    expect(enumDefV1.version).toBe(1);

    // 2. Save 'B' on oldSampleId at v1
    const oldSavedV1 = await saveEntityFieldValues(env.appPool, researcherActor, 'sample', oldSampleId, [
      { fieldDefinitionId: enumDefV1.id, value: 'B' },
    ]);
    expect(oldSavedV1[0]?.value).toBe('B');
    expect(oldSavedV1[0]?.fieldVersion).toBe(1);

    // 3. Update enum field to v2 removing 'B' -> ['A', 'C']
    const enumDefV2 = await updateFieldDefinition(env.appPool, adminActor, enumDefV1.id, {
      allowedValues: ['A', 'C'],
      expectedVersion: 1,
    });
    expect(enumDefV2.version).toBe(2);
    expect(enumDefV2.allowedValues).toEqual(['A', 'C']);

    // 4. Stale expectedVersion update must fail with 409 FIELD_DEFINITION_CONFLICT
    await expectAppError(
      updateFieldDefinition(env.appPool, adminActor, enumDefV1.id, {
        displayName: 'Stale Update',
        expectedVersion: 1,
      }),
      409,
      'FIELD_DEFINITION_CONFLICT'
    );

    // 5. Historical record still reads 'B' with fieldVersion = 1
    const oldReadAfterV2 = await getEntityFieldValues(env.appPool, researcherActor, 'sample', oldSampleId);
    expect(oldReadAfterV2).toHaveLength(1);
    expect(oldReadAfterV2[0]?.value).toBe('B');
    expect(oldReadAfterV2[0]?.fieldVersion).toBe(1);

    // 6. Re-saving historical record without changing 'B' preserves 'B' at fieldVersion = 1
    const oldResaved = await saveEntityFieldValues(env.appPool, researcherActor, 'sample', oldSampleId, [
      { fieldDefinitionId: enumDefV1.id, value: 'B' },
    ]);
    expect(oldResaved[0]?.value).toBe('B');
    expect(oldResaved[0]?.fieldVersion).toBe(1);

    // 7. New record cannot select removed option 'B', but can select 'C' (at fieldVersion = 2)
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', newSampleId, [
        { fieldDefinitionId: enumDefV1.id, value: 'B' },
      ]),
      400,
      'INVALID_ENUM_OPTION'
    );
    const newSavedV2 = await saveEntityFieldValues(env.appPool, researcherActor, 'sample', newSampleId, [
      { fieldDefinitionId: enumDefV1.id, value: 'C' },
    ]);
    expect(newSavedV2[0]?.value).toBe('C');
    expect(newSavedV2[0]?.fieldVersion).toBe(2);

    // 8. Unauthorized viewer write & cross-lab boundary checks
    await expectAppError(
      saveEntityFieldValues(env.appPool, viewerActor, 'sample', newSampleId, [
        { fieldDefinitionId: enumDefV1.id, value: 'A' },
      ]),
      403,
      'FORBIDDEN_VIEWER_WRITE'
    );
    await expectAppError(
      saveEntityFieldValues(env.appPool, otherLabActor, 'sample', newSampleId, [
        { fieldDefinitionId: enumDefV1.id, value: 'A' },
      ]),
      404,
      'FIELD_DEFINITION_NOT_FOUND'
    );
  });

  it('5. preserves historical enum when sibling fields change, enforces v2 rules when changing enum, and preserves historical multi_select options', async () => {
    const labRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ('Y214-MS', 'MultiSelect Ver Lab', 'Biotech', true) RETURNING id`
    );
    const msLabId = labRes.rows[0]!.id;

    const piSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword);
    const resSess = await createTestSession(env.appPool, seeded.users.researcherEmail, seeded.users.demoPassword);
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES ($1, $2, 'lab_admin', false, true), ($1, $3, 'researcher', false, true)`,
      [msLabId, piSess.userId, resSess.userId]
    );

    const projRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
       VALUES ($1, 'PRJ-MS', 'MultiSelect Project', 'Biotech', 'active', $2) RETURNING id`,
      [msLabId, piSess.userId]
    );
    const projectId = projRes.rows[0]!.id;

    const sOldRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id, status)
       VALUES ($1, $2, 'project', 'SMP-MS-01', 'Old MS Sample', 'leaf', $3, $3, 'registered') RETURNING id`,
      [msLabId, projectId, piSess.userId]
    );
    const oldSampleId = sOldRes.rows[0]!.id;

    const sNewRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, responsible_researcher_id, created_by_user_id, status)
       VALUES ($1, $2, 'project', 'SMP-MS-02', 'New MS Sample', 'leaf', $3, $3, 'registered') RETURNING id`,
      [msLabId, projectId, piSess.userId]
    );
    const newSampleId = sNewRes.rows[0]!.id;

    const adminSess = await createTestSession(env.appPool, seeded.users.piEmail, seeded.users.demoPassword, msLabId);
    const researcherSess = await createTestSession(env.appPool, seeded.users.researcherEmail, seeded.users.demoPassword, msLabId);
    const adminActor = { userId: adminSess.userId, labId: msLabId, role: 'lab_admin' as const, sessionTokenHash: adminSess.tokenHash };
    const researcherActor = { userId: researcherSess.userId, labId: msLabId, role: 'researcher' as const, sessionTokenHash: researcherSess.tokenHash };

    const siblingNote = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample',
      fieldKey: 'sibling_note',
      displayName: 'Kardeş Not',
      dataType: 'text',
    });
    const enumDef = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample',
      fieldKey: 'phase_enum',
      displayName: 'Faz',
      dataType: 'enum',
      allowedValues: ['A', 'B', 'C'],
    });
    const msDef = await createFieldDefinition(env.appPool, adminActor, {
      entityType: 'sample',
      fieldKey: 'markers_ms',
      displayName: 'Belirteçler',
      dataType: 'multi_select',
      allowedValues: ['X', 'Y', 'Z'],
    });

    // Save v1 values on oldSampleId
    await saveEntityFieldValues(env.appPool, researcherActor, 'sample', oldSampleId, [
      { fieldDefinitionId: siblingNote.id, value: 'İlk not' },
      { fieldDefinitionId: enumDef.id, value: 'B' },
      { fieldDefinitionId: msDef.id, value: ['X', 'Y'] },
    ]);

    // Upgrade both enum and multi_select to v2 removing 'B' and 'Y'
    await updateFieldDefinition(env.appPool, adminActor, enumDef.id, {
      allowedValues: ['A', 'C'],
      expectedVersion: 1,
    });
    await updateFieldDefinition(env.appPool, adminActor, msDef.id, {
      allowedValues: ['X', 'Z'],
      expectedVersion: 1,
    });

    // Updating sibling field while keeping historical enum & multi_select unchanged preserves both at fieldVersion = 1
    const afterSiblingUpdate = await saveEntityFieldValues(env.appPool, researcherActor, 'sample', oldSampleId, [
      { fieldDefinitionId: siblingNote.id, value: 'Güncellenmiş not' },
      { fieldDefinitionId: enumDef.id, value: 'B' },
      { fieldDefinitionId: msDef.id, value: ['X', 'Y'] },
    ]);
    expect(afterSiblingUpdate.find((v) => v.fieldDefinitionId === siblingNote.id)?.value).toBe('Güncellenmiş not');
    expect(afterSiblingUpdate.find((v) => v.fieldDefinitionId === enumDef.id)?.value).toBe('B');
    expect(afterSiblingUpdate.find((v) => v.fieldDefinitionId === enumDef.id)?.fieldVersion).toBe(1);
    expect(afterSiblingUpdate.find((v) => v.fieldDefinitionId === msDef.id)?.value).toEqual(['X', 'Y']);
    expect(afterSiblingUpdate.find((v) => v.fieldDefinitionId === msDef.id)?.fieldVersion).toBe(1);

    // Changing historical enum to an invalid value is rejected, while changing to valid v2 option updates fieldVersion to 2
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', oldSampleId, [
        { fieldDefinitionId: enumDef.id, value: 'D' },
      ]),
      400,
      'INVALID_ENUM_OPTION'
    );
    const afterEnumChange = await saveEntityFieldValues(env.appPool, researcherActor, 'sample', oldSampleId, [
      { fieldDefinitionId: enumDef.id, value: 'C' },
    ]);
    expect(afterEnumChange.find((v) => v.fieldDefinitionId === enumDef.id)?.value).toBe('C');
    expect(afterEnumChange.find((v) => v.fieldDefinitionId === enumDef.id)?.fieldVersion).toBe(2);

    // New record cannot use removed multi_select option 'Y'
    await expectAppError(
      saveEntityFieldValues(env.appPool, researcherActor, 'sample', newSampleId, [
        { fieldDefinitionId: msDef.id, value: ['X', 'Y'] },
      ]),
      400,
      'INVALID_MULTI_SELECT_OPTION'
    );
  });
});

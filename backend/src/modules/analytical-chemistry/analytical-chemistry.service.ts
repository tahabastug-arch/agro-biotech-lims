import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { assertEffectivePermission } from '../auth/permissions.js';
import { enforceComplianceSignatureIfRequiredInTx } from '../compliance/compliance.service.js';
import type { InlineSignatureInput } from '../compliance/compliance.types.js';
import type { LabRole } from '../labs/labs.types.js';
import { assertModuleWritable } from '../platform/discipline-integration.js';
import {
  calculateCalibrationRegression,
  calculateInternalStandardCalibration,
  calculateStandardAddition,
  quantifyFromCalibration,
  quantifyInternalStandard,
  type CalibrationRegressionType,
  type CalibrationStandardPoint,
  type StandardAdditionMode,
} from './analytical-calculations.js';

export interface AnalyticalActor {
  sessionTokenHash: string;
  userId: string;
  userEmail?: string | undefined;
  userFullName?: string | undefined;
  labId: string;
  role: LabRole;
  ipAddress?: string | null | undefined;
}

function evaluateComplianceVerdict(
  value: number,
  specMin: number | null,
  specMax: number | null
): 'pass' | 'fail' | 'not_evaluated' {
  if (specMin === null && specMax === null) return 'not_evaluated';
  if (specMin !== null && value < specMin) return 'fail';
  if (specMax !== null && value > specMax) return 'fail';
  return 'pass';
}

function assertNotViewer(actor: AnalyticalActor): void {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'FORBIDDEN_VIEWER_WRITE', 'İzleyici (viewer) rolü analitik kimya kayıtlarını değiştiremez.');
  }
}

export async function listAnalyticalMethods(pool: DbPool, actor: AnalyticalActor) {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query(
        `SELECT id, lab_id AS "labId", method_code AS "methodCode", name, technique,
                version, status, analyte_name AS "analyteName", matrix_type AS "matrixType",
                default_unit_id AS "defaultUnitId", lod_value AS "lodValue", loq_value AS "loqValue",
                spec_min::float8 AS "specMin", spec_max::float8 AS "specMax",
                spec_unit AS "specUnit", measurement_uncertainty::float8 AS "measurementUncertainty",
                registry_method_key AS "registryMethodKey", equipment_id AS "equipmentId",
                parameters, archived_at::text AS "archivedAt",
                created_at::text AS "createdAt", updated_at::text AS "updatedAt"
         FROM public.analytical_methods
         WHERE lab_id = $1
         ORDER BY created_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createAnalyticalMethod(
  pool: DbPool,
  actor: AnalyticalActor,
  input: {
    methodCode: string;
    name: string;
    technique: string;
    analyteName: string;
    matrixType?: string | null | undefined;
    defaultUnitId?: string | null | undefined;
    lodValue?: number | null | undefined;
    loqValue?: number | null | undefined;
    specMin?: number | null | undefined;
    specMax?: number | null | undefined;
    specUnit?: string | null | undefined;
    measurementUncertainty?: number | null | undefined;
    registryMethodKey?: string | null | undefined;
    equipmentId?: string | null | undefined;
    parameters?: Record<string, unknown> | undefined;
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const ins = await client.query(
        `INSERT INTO public.analytical_methods (
           lab_id, method_code, name, technique, version, status,
           analyte_name, matrix_type, default_unit_id, lod_value, loq_value,
           spec_min, spec_max, spec_unit, measurement_uncertainty,
           registry_method_key, equipment_id, parameters, created_by_user_id
         ) VALUES ($1, $2, $3, $4, 1, 'active', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)
         RETURNING id, lab_id AS "labId", method_code AS "methodCode", name, technique,
                   version, status, analyte_name AS "analyteName", matrix_type AS "matrixType",
                   default_unit_id AS "defaultUnitId", lod_value AS "lodValue", loq_value AS "loqValue",
                   spec_min::float8 AS "specMin", spec_max::float8 AS "specMax",
                   spec_unit AS "specUnit", measurement_uncertainty::float8 AS "measurementUncertainty",
                   registry_method_key AS "registryMethodKey", equipment_id AS "equipmentId",
                   parameters, created_at::text AS "createdAt"`,
        [
          actor.labId,
          input.methodCode.trim(),
          input.name.trim(),
          input.technique,
          input.analyteName.trim(),
          input.matrixType?.trim() || null,
          input.defaultUnitId ?? null,
          input.lodValue ?? null,
          input.loqValue ?? null,
          input.specMin ?? null,
          input.specMax ?? null,
          input.specUnit?.trim() || null,
          input.measurementUncertainty ?? null,
          input.registryMethodKey ?? null,
          input.equipmentId ?? null,
          JSON.stringify(input.parameters ?? {}),
          actor.userId,
        ]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.method.create',
        entityType: 'analytical_method',
        entityId: ins.rows[0]!.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { methodCode: input.methodCode.trim(), technique: input.technique },
      });

      return ins.rows[0]!;
    }
  );
}

export async function archiveAnalyticalMethod(pool: DbPool, actor: AnalyticalActor, methodId: string) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');
      const upd = await client.query(
        `UPDATE public.analytical_methods
         SET status = 'archived', archived_at = COALESCE(archived_at, now()), updated_at = now()
         WHERE id = $1 AND lab_id = $2
         RETURNING id, status, archived_at::text AS "archivedAt"`,
        [methodId, actor.labId]
      );
      if (upd.rows.length === 0) {
        throw new AppError(404, 'ANALYTICAL_METHOD_NOT_FOUND', 'Analitik metot bulunamadı.');
      }
      return upd.rows[0]!;
    }
  );
}

export async function listSamplePreparations(pool: DbPool, actor: AnalyticalActor, sampleId?: string) {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query(
        `SELECT p.id, p.lab_id AS "labId", p.prep_code AS "prepCode", p.sample_id AS "sampleId",
                s.sample_code AS "sampleCode", s.name AS "sampleName",
                p.activity_id AS "activityId", p.prep_type AS "prepType", p.sample_role AS "sampleRole",
                p.matrix_description AS "matrixDescription", p.dilution_factor::float8 AS "dilutionFactor",
                p.initial_mass_or_volume::float8 AS "initialMassOrVolume", p.initial_unit_id AS "initialUnitId",
                p.final_volume::float8 AS "finalVolume", p.final_unit_id AS "finalUnitId",
                p.spike_added_concentration::float8 AS "spikeAddedConcentration",
                p.reagent_lot_notes AS "reagentLotNotes", p.notes,
                p.prepared_by_user_id AS "preparedByUserId", p.prepared_at::text AS "preparedAt"
         FROM public.analytical_sample_preparations p
         JOIN public.samples s ON s.id = p.sample_id AND s.lab_id = p.lab_id
         WHERE p.lab_id = $1 ${sampleId ? 'AND p.sample_id = $2' : ''}
         ORDER BY p.prepared_at DESC`,
        sampleId ? [actor.labId, sampleId] : [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createSamplePreparation(
  pool: DbPool,
  actor: AnalyticalActor,
  input: {
    prepCode: string;
    sampleId: string;
    activityId?: string | null | undefined;
    prepType: string;
    sampleRole?: string | undefined;
    matrixDescription?: string | null | undefined;
    dilutionFactor?: number | undefined;
    initialMassOrVolume?: number | null | undefined;
    initialUnitId?: string | null | undefined;
    finalVolume?: number | null | undefined;
    finalUnitId?: string | null | undefined;
    spikeAddedConcentration?: number | null | undefined;
    reagentLotNotes?: string | null | undefined;
    notes?: string | null | undefined;
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const sampleCheck = await client.query(
        `SELECT id FROM public.samples WHERE id = $1 AND lab_id = $2`,
        [input.sampleId, actor.labId]
      );
      if (sampleCheck.rows.length === 0) {
        throw new AppError(404, 'SAMPLE_NOT_FOUND', 'Seçilen numune bu laboratuvarda bulunamadı.');
      }
      if (input.activityId) {
        const actCheck = await client.query(
          `SELECT id FROM public.laboratory_activities WHERE id = $1 AND lab_id = $2`,
          [input.activityId, actor.labId]
        );
        if (actCheck.rows.length === 0) {
          throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Seçilen laboratuvar faaliyeti bu laboratuvarda bulunamadı.');
        }
      }

      const ins = await client.query(
        `INSERT INTO public.analytical_sample_preparations (
           lab_id, prep_code, sample_id, activity_id, prep_type, sample_role,
           matrix_description, dilution_factor, initial_mass_or_volume, initial_unit_id,
           final_volume, final_unit_id, spike_added_concentration, reagent_lot_notes, notes,
           prepared_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING id, lab_id AS "labId", prep_code AS "prepCode", sample_id AS "sampleId",
                   activity_id AS "activityId", prep_type AS "prepType", sample_role AS "sampleRole",
                   dilution_factor::float8 AS "dilutionFactor", prepared_at::text AS "preparedAt"`,
        [
          actor.labId,
          input.prepCode.trim(),
          input.sampleId,
          input.activityId ?? null,
          input.prepType,
          input.sampleRole ?? 'unknown',
          input.matrixDescription?.trim() || null,
          input.dilutionFactor ?? 1,
          input.initialMassOrVolume ?? null,
          input.initialUnitId ?? null,
          input.finalVolume ?? null,
          input.finalUnitId ?? null,
          input.spikeAddedConcentration ?? null,
          input.reagentLotNotes?.trim() || null,
          input.notes?.trim() || null,
          actor.userId,
        ]
      );
      return ins.rows[0]!;
    }
  );
}

export async function listCalibrations(pool: DbPool, actor: AnalyticalActor) {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query(
        `SELECT c.id, c.lab_id AS "labId", c.calibration_code AS "calibrationCode",
                c.calibration_version AS "calibrationVersion",
                c.analytical_method_id AS "analyticalMethodId", m.method_code AS "methodCode", m.name AS "methodName",
                c.equipment_id AS "equipmentId", c.activity_id AS "activityId",
                c.reference_material_name AS "referenceMaterialName",
                c.reference_material_lot AS "referenceMaterialLot",
                c.unit_id AS "unitId", c.regression_type AS "regressionType",
                c.slope::float8 AS slope, c.intercept::float8 AS intercept,
                c.r_squared::float8 AS "rSquared",
                c.calculated_lod::float8 AS "calculatedLod", c.calculated_loq::float8 AS "calculatedLoq",
                c.standards_points AS "standardsPoints",
                c.calculation_parameters AS "calculationParameters",
                c.verification_status AS "verificationStatus",
                c.verified_at::text AS "verifiedAt", c.created_at::text AS "createdAt"
         FROM public.analytical_calibrations c
         JOIN public.analytical_methods m ON m.id = c.analytical_method_id AND m.lab_id = c.lab_id
         WHERE c.lab_id = $1
         ORDER BY c.created_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createCalibration(
  pool: DbPool,
  actor: AnalyticalActor,
  input: {
    calibrationCode: string;
    analyticalMethodId: string;
    equipmentId?: string | null | undefined;
    activityId?: string | null | undefined;
    referenceMaterialName?: string | null | undefined;
    referenceMaterialLot?: string | null | undefined;
    unitId?: string | null | undefined;
    regressionType?: CalibrationRegressionType | undefined;
    standardsPoints: CalibrationStandardPoint[];
    standardAdditionMode?: StandardAdditionMode | undefined;
    sampleVolumeMl?: number | undefined;
    finalVolumeMl?: number | undefined;
    standardConcentration?: number | undefined;
    internalStandardName?: string | undefined;
    internalStandardConcentration?: number | undefined;
  }
) {
  assertNotViewer(actor);
  const regType = input.regressionType ?? 'linear_ols';

  let slope: number;
  let intercept: number;
  let rSquared: number;
  let calculatedLod: number | null;
  let calculatedLoq: number | null;
  let calcParams: Record<string, unknown> = {};

  if (regType === 'standard_addition') {
    const sa = calculateStandardAddition({
      points: input.standardsPoints,
      mode: input.standardAdditionMode,
      sampleVolumeMl: input.sampleVolumeMl,
      finalVolumeMl: input.finalVolumeMl,
      standardConcentration: input.standardConcentration,
      dilutionFactor: 1,
    });
    slope = sa.slope;
    intercept = sa.intercept;
    rSquared = sa.rSquared;
    calculatedLod = sa.calculatedLod;
    calculatedLoq = sa.calculatedLoq;
    calcParams = {
      mode: sa.mode,
      sampleVolumeMl: input.sampleVolumeMl ?? null,
      finalVolumeMl: input.finalVolumeMl ?? null,
      standardConcentration: input.standardConcentration ?? null,
      xIntercept: sa.xIntercept,
      measuredConcentration: sa.measuredConcentration,
      sampleConcentration: sa.sampleConcentration,
      concentrationSe: sa.concentrationSe,
      volumeCorrectionFactor: sa.volumeCorrectionFactor,
      residualSd: sa.residualSd,
      outOfRange: sa.outOfRange,
    };
  } else if (regType === 'internal_standard') {
    const isCal = calculateInternalStandardCalibration(
      input.standardsPoints,
      input.internalStandardConcentration
    );
    slope = isCal.slope;
    intercept = isCal.intercept;
    rSquared = isCal.rSquared;
    calculatedLod = isCal.calculatedLod;
    calculatedLoq = isCal.calculatedLoq;
    calcParams = {
      internalStandardName: input.internalStandardName?.trim() || null,
      internalStandardConcentration: input.internalStandardConcentration ?? isCal.internalStandardConcentrations[0] ?? null,
      signalRatios: isCal.signalRatios,
      concentrationRatios: isCal.concentrationRatios,
      minRatio: isCal.minConcentration,
      maxRatio: isCal.maxConcentration,
      residualSd: isCal.residualSd,
    };
  } else {
    const regression = calculateCalibrationRegression(input.standardsPoints, regType);
    slope = regression.slope;
    intercept = regression.intercept;
    rSquared = regression.rSquared;
    calculatedLod = regression.calculatedLod;
    calculatedLoq = regression.calculatedLoq;
    calcParams = {
      minConcentration: regression.minConcentration,
      maxConcentration: regression.maxConcentration,
      residualSd: regression.residualSd,
      slopeSe: regression.slopeSe,
      interceptSe: regression.interceptSe,
    };
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const mRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM public.analytical_methods WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [input.analyticalMethodId, actor.labId]
      );
      const method = mRes.rows[0];
      if (!method) {
        throw new AppError(404, 'ANALYTICAL_METHOD_NOT_FOUND', 'Analitik metot bulunamadı.');
      }
      if (method.status === 'archived') {
        throw new AppError(409, 'ANALYTICAL_METHOD_ARCHIVED', 'Arşivlenmiş analitik metot ile yeni kalibrasyon oluşturulamaz.');
      }

      const verRes = await client.query<{ next_ver: number }>(
        `SELECT (COALESCE(MAX(calibration_version), 0) + 1)::int AS next_ver
         FROM public.analytical_calibrations
         WHERE lab_id = $1 AND analytical_method_id = $2 AND regression_type = $3`,
        [actor.labId, input.analyticalMethodId, regType]
      );
      const calibrationVersion = verRes.rows[0]?.next_ver ?? 1;

      const ins = await client.query(
        `INSERT INTO public.analytical_calibrations (
           lab_id, calibration_code, calibration_version, analytical_method_id, equipment_id, activity_id,
           reference_material_name, reference_material_lot, unit_id, regression_type,
           slope, intercept, r_squared, calculated_lod, calculated_loq, standards_points,
           calculation_parameters, verification_status, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, 'pending', $18)
         RETURNING id, lab_id AS "labId", calibration_code AS "calibrationCode",
                   calibration_version AS "calibrationVersion",
                   analytical_method_id AS "analyticalMethodId", regression_type AS "regressionType",
                   slope::float8 AS slope, intercept::float8 AS intercept,
                   r_squared::float8 AS "rSquared",
                   calculated_lod::float8 AS "calculatedLod", calculated_loq::float8 AS "calculatedLoq",
                   calculation_parameters AS "calculationParameters",
                   verification_status AS "verificationStatus", created_at::text AS "createdAt"`,
        [
          actor.labId,
          input.calibrationCode.trim(),
          calibrationVersion,
          input.analyticalMethodId,
          input.equipmentId ?? null,
          input.activityId ?? null,
          input.referenceMaterialName?.trim() || null,
          input.referenceMaterialLot?.trim() || null,
          input.unitId ?? null,
          regType,
          slope,
          intercept,
          rSquared,
          calculatedLod,
          calculatedLoq,
          JSON.stringify(input.standardsPoints),
          JSON.stringify(calcParams),
          actor.userId,
        ]
      );
      return ins.rows[0]!;
    }
  );
}

export async function verifyCalibration(
  pool: DbPool,
  actor: AnalyticalActor,
  calibrationId: string,
  status: 'verified' | 'failed'
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');
      const upd = await client.query(
        `UPDATE public.analytical_calibrations
         SET verification_status = $1, verified_by_user_id = $2, verified_at = now(), updated_at = now()
         WHERE id = $3 AND lab_id = $4
         RETURNING id, verification_status AS "verificationStatus", verified_at::text AS "verifiedAt"`,
        [status, actor.userId, calibrationId, actor.labId]
      );
      if (upd.rows.length === 0) {
        throw new AppError(404, 'CALIBRATION_NOT_FOUND', 'Kalibrasyon kaydı bulunamadı.');
      }
      return upd.rows[0]!;
    }
  );
}

export async function listAnalyticalRuns(pool: DbPool, actor: AnalyticalActor) {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query(
        `SELECT r.id, r.lab_id AS "labId", r.run_code AS "runCode",
                r.sample_id AS "sampleId", s.sample_code AS "sampleCode", s.name AS "sampleName",
                r.preparation_id AS "preparationId",
                r.analytical_method_id AS "analyticalMethodId", m.method_code AS "methodCode", m.name AS "methodName", m.technique,
                r.method_version AS "methodVersion", r.calibration_id AS "calibrationId",
                r.calibration_version AS "calibrationVersion",
                r.equipment_id AS "equipmentId", r.equipment_status_snapshot AS "equipmentStatusSnapshot",
                r.activity_id AS "activityId", r.raw_data_file_id AS "rawDataFileId",
                r.raw_signal_value::float8 AS "rawSignalValue",
                r.internal_standard_signal::float8 AS "internalStandardSignal",
                r.internal_standard_concentration::float8 AS "internalStandardConcentration",
                r.signal_ratio::float8 AS "signalRatio",
                r.sample_volume_ml::float8 AS "sampleVolumeMl",
                r.total_volume_ml::float8 AS "totalVolumeMl",
                r.raw_payload AS "rawPayload",
                r.operator_user_id AS "operatorUserId", r.acquired_at::text AS "acquiredAt"
         FROM public.analytical_runs r
         JOIN public.samples s ON s.id = r.sample_id AND s.lab_id = r.lab_id
         JOIN public.analytical_methods m ON m.id = r.analytical_method_id AND m.lab_id = r.lab_id
         WHERE r.lab_id = $1
         ORDER BY r.acquired_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createAnalyticalRun(
  pool: DbPool,
  actor: AnalyticalActor,
  input: {
    runCode: string;
    sampleId: string;
    preparationId?: string | null | undefined;
    analyticalMethodId: string;
    calibrationId?: string | null | undefined;
    equipmentId?: string | null | undefined;
    activityId?: string | null | undefined;
    rawDataFileId?: string | null | undefined;
    rawSignalValue?: number | null | undefined;
    internalStandardSignal?: number | null | undefined;
    internalStandardConcentration?: number | null | undefined;
    sampleVolumeMl?: number | null | undefined;
    totalVolumeMl?: number | null | undefined;
    rawPayload?: Record<string, unknown> | undefined;
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const mRes = await client.query<{ id: string; version: number; status: string }>(
        `SELECT id, version, status FROM public.analytical_methods WHERE id = $1 AND lab_id = $2`,
        [input.analyticalMethodId, actor.labId]
      );
      const method = mRes.rows[0];
      if (!method) {
        throw new AppError(404, 'ANALYTICAL_METHOD_NOT_FOUND', 'Analitik metot bulunamadı.');
      }
      if (method.status === 'archived') {
        throw new AppError(409, 'ANALYTICAL_METHOD_ARCHIVED', 'Arşivlenmiş analitik metot ile yeni çalıştırma başlatılamaz.');
      }

      let calibrationVersion: number | null = null;
      let computedSignalRatio: number | null = null;
      if (input.calibrationId) {
        const calRes = await client.query<{
          id: string;
          calibration_version: number;
          regression_type: string;
        }>(
          `SELECT id, calibration_version, regression_type FROM public.analytical_calibrations WHERE id = $1 AND lab_id = $2`,
          [input.calibrationId, actor.labId]
        );
        const cal = calRes.rows[0];
        if (!cal) {
          throw new AppError(404, 'CALIBRATION_NOT_FOUND', 'Seçilen kalibrasyon kaydı bu laboratuvarda bulunamadı.');
        }
        calibrationVersion = cal.calibration_version;
        if (cal.regression_type === 'internal_standard') {
          if (input.internalStandardSignal === undefined || input.internalStandardSignal === null || input.internalStandardSignal <= 0) {
            throw new AppError(400, 'INVALID_INTERNAL_STANDARD_SIGNAL', 'İç standart kalibrasyonlu çalıştırmada iç standart sinyali (> 0) zorunludur.');
          }
          if (input.rawSignalValue === undefined || input.rawSignalValue === null || input.rawSignalValue < 0) {
            throw new AppError(400, 'NEGATIVE_SIGNAL', 'İç standart kalibrasyonlu çalıştırmada analit sinyali (>= 0) zorunludur.');
          }
          computedSignalRatio = input.rawSignalValue / input.internalStandardSignal;
        }
      } else if (
        input.internalStandardSignal !== undefined &&
        input.internalStandardSignal !== null &&
        input.internalStandardSignal > 0 &&
        input.rawSignalValue !== undefined &&
        input.rawSignalValue !== null
      ) {
        computedSignalRatio = input.rawSignalValue / input.internalStandardSignal;
      }

      let equipmentStatusSnapshot: string | null = null;
      if (input.equipmentId) {
        const eqRes = await client.query<{ status: string }>(
          `SELECT status FROM public.equipment WHERE id = $1 AND lab_id = $2`,
          [input.equipmentId, actor.labId]
        );
        if (eqRes.rows.length === 0) {
          throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Seçilen cihaz bu laboratuvarda bulunamadı.');
        }
        equipmentStatusSnapshot = eqRes.rows[0]!.status;
      }

      const ins = await client.query(
        `INSERT INTO public.analytical_runs (
           lab_id, run_code, sample_id, preparation_id, analytical_method_id, method_version,
           calibration_id, calibration_version, equipment_id, equipment_status_snapshot, activity_id,
           raw_data_file_id, raw_signal_value, internal_standard_signal, internal_standard_concentration,
           signal_ratio, sample_volume_ml, total_volume_ml, raw_payload, operator_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb, $20)
         RETURNING id, lab_id AS "labId", run_code AS "runCode", sample_id AS "sampleId",
                   analytical_method_id AS "analyticalMethodId", method_version AS "methodVersion",
                   calibration_id AS "calibrationId", calibration_version AS "calibrationVersion",
                   equipment_id AS "equipmentId", equipment_status_snapshot AS "equipmentStatusSnapshot",
                   raw_data_file_id AS "rawDataFileId",
                   raw_signal_value::float8 AS "rawSignalValue",
                   internal_standard_signal::float8 AS "internalStandardSignal",
                   internal_standard_concentration::float8 AS "internalStandardConcentration",
                   signal_ratio::float8 AS "signalRatio",
                   sample_volume_ml::float8 AS "sampleVolumeMl",
                   total_volume_ml::float8 AS "totalVolumeMl",
                   acquired_at::text AS "acquiredAt"`,
        [
          actor.labId,
          input.runCode.trim(),
          input.sampleId,
          input.preparationId ?? null,
          input.analyticalMethodId,
          method.version,
          input.calibrationId ?? null,
          calibrationVersion,
          input.equipmentId ?? null,
          equipmentStatusSnapshot,
          input.activityId ?? null,
          input.rawDataFileId ?? null,
          input.rawSignalValue ?? null,
          input.internalStandardSignal ?? null,
          input.internalStandardConcentration ?? null,
          computedSignalRatio,
          input.sampleVolumeMl ?? null,
          input.totalVolumeMl ?? null,
          JSON.stringify(input.rawPayload ?? {}),
          actor.userId,
        ]
      );
      return ins.rows[0]!;
    }
  );
}

export async function listAnalyticalResults(pool: DbPool, actor: AnalyticalActor) {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query(
        `SELECT res.id, res.lab_id AS "labId", res.run_id AS "runId",
                r.run_code AS "runCode", r.sample_id AS "sampleId", s.sample_code AS "sampleCode",
                res.result_version AS "resultVersion", res.analyte_name AS "analyteName",
                res.measured_concentration::float8 AS "measuredConcentration",
                res.dilution_corrected_concentration::float8 AS "dilutionCorrectedConcentration",
                res.unit_id AS "unitId", u.symbol AS "unitSymbol",
                res.normalized_base_value::float8 AS "normalizedBaseValue",
                res.recovery_percent::float8 AS "recoveryPercent",
                res.rsd_percent::float8 AS "rsdPercent",
                res.expanded_uncertainty::float8 AS "expandedUncertainty",
                res.spec_min::float8 AS "specMin", res.spec_max::float8 AS "specMax",
                res.spec_unit AS "specUnit",
                res.measurement_uncertainty::float8 AS "measurementUncertainty",
                res.compliance_verdict AS "complianceVerdict",
                res.below_lod AS "belowLod", res.below_loq AS "belowLoq",
                res.qc_status AS "qcStatus", res.approval_status AS "approvalStatus",
                res.approved_by_user_id AS "approvedByUserId", res.approved_at::text AS "approvedAt",
                res.quality_event_id AS "qualityEventId",
                res.calculation_parameters AS "calculationParameters",
                res.created_at::text AS "createdAt"
         FROM public.analytical_results res
         JOIN public.analytical_runs r ON r.id = res.run_id AND r.lab_id = res.lab_id
         JOIN public.samples s ON s.id = r.sample_id AND s.lab_id = res.lab_id
         JOIN public.unit_definitions u ON u.id = res.unit_id
         WHERE res.lab_id = $1
         ORDER BY res.created_at DESC, res.result_version DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function recordAnalyticalResult(
  pool: DbPool,
  actor: AnalyticalActor,
  input: {
    runId: string;
    analyteName?: string | undefined;
    measuredConcentration?: number | undefined;
    unitId: string;
    recoveryPercent?: number | null | undefined;
    rsdPercent?: number | null | undefined;
    expandedUncertainty?: number | null | undefined;
    specMin?: number | null | undefined;
    specMax?: number | null | undefined;
    specUnit?: string | null | undefined;
    measurementUncertainty?: number | null | undefined;
    complianceVerdict?: 'pass' | 'fail' | 'not_evaluated' | undefined;
    qcStatus?: 'pending' | 'passed' | 'warning' | 'failed' | undefined;
    qualityEventId?: string | null | undefined;
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const runRes = await client.query<{
        id: string;
        preparation_id: string | null;
        calibration_id: string | null;
        calibration_version: number | null;
        method_version: number;
        raw_signal_value: string | null;
        internal_standard_signal: string | null;
        internal_standard_concentration: string | null;
        signal_ratio: string | null;
        sample_volume_ml: string | null;
        total_volume_ml: string | null;
        analyte_name: string;
        lod_value: string | null;
        loq_value: string | null;
        method_spec_min: string | null;
        method_spec_max: string | null;
        method_spec_unit: string | null;
        method_uncertainty: string | null;
      }>(
        `SELECT r.id, r.preparation_id, r.calibration_id, r.calibration_version, r.method_version,
                r.raw_signal_value, r.internal_standard_signal, r.internal_standard_concentration,
                r.signal_ratio, r.sample_volume_ml, r.total_volume_ml,
                m.analyte_name, m.lod_value, m.loq_value,
                m.spec_min AS method_spec_min, m.spec_max AS method_spec_max,
                m.spec_unit AS method_spec_unit, m.measurement_uncertainty AS method_uncertainty
         FROM public.analytical_runs r
         JOIN public.analytical_methods m ON m.id = r.analytical_method_id AND m.lab_id = r.lab_id
         WHERE r.id = $1 AND r.lab_id = $2
         FOR UPDATE OF r`,
        [input.runId, actor.labId]
      );
      const run = runRes.rows[0];
      if (!run) {
        throw new AppError(404, 'ANALYTICAL_RUN_NOT_FOUND', 'Analitik çalıştırma kaydı bulunamadı.');
      }

      if (input.qualityEventId) {
        const qeRes = await client.query(
          `SELECT id FROM public.quality_events WHERE id = $1 AND lab_id = $2`,
          [input.qualityEventId, actor.labId]
        );
        if (qeRes.rows.length === 0) {
          throw new AppError(404, 'QUALITY_EVENT_NOT_FOUND', 'Seçilen kalite olayı bu laboratuvarda bulunamadı.');
        }
      }

      let dilutionFactor = 1;
      if (run.preparation_id) {
        const prepRes = await client.query<{ dilution_factor: string }>(
          `SELECT dilution_factor FROM public.analytical_sample_preparations WHERE id = $1 AND lab_id = $2`,
          [run.preparation_id, actor.labId]
        );
        if (prepRes.rows[0]) {
          dilutionFactor = Number(prepRes.rows[0].dilution_factor);
        }
      }

      let measured = input.measuredConcentration;
      let dilutionCorrected = measured !== undefined ? measured * dilutionFactor : undefined;
      let calLod: number | null = run.lod_value !== null ? Number(run.lod_value) : null;
      let calLoq: number | null = run.loq_value !== null ? Number(run.loq_value) : null;
      let resultCalcParams: Record<string, unknown> = {
        methodVersion: run.method_version,
        dilutionFactor,
        manualConcentration: measured !== undefined,
      };

      if (measured === undefined) {
        if (!run.calibration_id) {
          throw new AppError(
            400,
            'QUANTIFICATION_INPUT_REQUIRED',
            'Ölçülen konsantrasyon belirtilmediğinde çalıştırmada kalibrasyon kaydı bulunmalıdır.'
          );
        }
        const calRes = await client.query<{
          calibration_code: string;
          calibration_version: number;
          unit_id: string | null;
          regression_type: CalibrationRegressionType;
          slope: string | null;
          intercept: string | null;
          calculated_lod: string | null;
          calculated_loq: string | null;
          calculation_parameters: Record<string, unknown> | null;
        }>(
          `SELECT calibration_code, calibration_version, unit_id, regression_type,
                  slope, intercept, calculated_lod, calculated_loq, calculation_parameters
           FROM public.analytical_calibrations WHERE id = $1 AND lab_id = $2`,
          [run.calibration_id, actor.labId]
        );
        const cal = calRes.rows[0];
        if (!cal || cal.slope === null || cal.intercept === null) {
          throw new AppError(400, 'CALIBRATION_NOT_COMPUTED', 'Kalibrasyon eğimi/kesimi hesaplanmamış.');
        }

        let unitScaleFactor = 1;
        let unitConverted = false;
        if (cal.unit_id && cal.unit_id !== input.unitId) {
          const unitRows = await client.query<{
            id: string;
            dimension_id: string;
            dimension_key: string;
            conversion_factor: string;
            conversion_offset: string;
            is_active: boolean;
          }>(
            `SELECT u.id, u.dimension_id, d.dimension_key, u.conversion_factor, u.conversion_offset, u.is_active
             FROM public.unit_definitions u
             JOIN public.unit_dimensions d ON d.id = u.dimension_id
             WHERE u.id = ANY($1::uuid[]) AND (u.lab_id IS NULL OR u.lab_id = $2)`,
            [[cal.unit_id, input.unitId], actor.labId]
          );
          const calUnit = unitRows.rows.find((u) => u.id === cal.unit_id);
          const resUnit = unitRows.rows.find((u) => u.id === input.unitId);
          if (!calUnit || !resUnit || !calUnit.is_active || !resUnit.is_active) {
            throw new AppError(400, 'INVALID_ANALYTICAL_UNIT', 'Kalibrasyon veya sonuç birimi geçersiz.');
          }
          if (calUnit.dimension_id !== resUnit.dimension_id) {
            throw new AppError(
              400,
              'UNIT_MISMATCH',
              `Sonuç birimi (${resUnit.dimension_key}) bağlı kalibrasyonun boyutuyla (${calUnit.dimension_key}) uyumsuz.`
            );
          }
          const calFactor = Number(calUnit.conversion_factor);
          const resFactor = Number(resUnit.conversion_factor);
          if (calFactor <= 0 || resFactor <= 0) {
            throw new AppError(400, 'INVALID_ANALYTICAL_UNIT', 'Birim dönüşüm katsayısı pozitif olmalıdır.');
          }
          // Concentration dimensions are proportional (offset = 0); convert calUnit -> base -> resUnit
          unitScaleFactor = calFactor / resFactor;
          unitConverted = true;
        }

        const calParams = cal.calculation_parameters ?? {};
        const slopeNum = Number(cal.slope);
        const interceptNum = Number(cal.intercept);

        if (cal.regression_type === 'standard_addition') {
          const saMeasured = Number(calParams.measuredConcentration ?? (interceptNum / slopeNum)) * unitScaleFactor;
          const volCorr = Number(calParams.volumeCorrectionFactor ?? 1);
          measured = saMeasured;
          dilutionCorrected = saMeasured * volCorr * dilutionFactor;
          resultCalcParams = {
            ...resultCalcParams,
            calibrationCode: cal.calibration_code,
            calibrationVersion: run.calibration_version ?? cal.calibration_version,
            regressionType: cal.regression_type,
            mode: calParams.mode ?? 'constant_volume',
            slope: slopeNum,
            intercept: interceptNum,
            xIntercept: calParams.xIntercept ?? -interceptNum / slopeNum,
            volumeCorrectionFactor: volCorr,
            unitConverted,
            unitScaleFactor,
            sampleVolumeMl: calParams.sampleVolumeMl ?? (run.sample_volume_ml !== null ? Number(run.sample_volume_ml) : null),
            finalVolumeMl: calParams.finalVolumeMl ?? (run.total_volume_ml !== null ? Number(run.total_volume_ml) : null),
          };
        } else if (cal.regression_type === 'internal_standard') {
          if (run.raw_signal_value === null || run.internal_standard_signal === null) {
            throw new AppError(
              400,
              'MISSING_INTERNAL_STANDARD_DATA',
              'İç standart kantitasyonu için çalıştırmada analit sinyali ve iç standart sinyali bulunmalıdır.'
            );
          }
          const isConc =
            run.internal_standard_concentration !== null
              ? Number(run.internal_standard_concentration)
              : Number(calParams.internalStandardConcentration);
          if (!Number.isFinite(isConc) || isConc <= 0) {
            throw new AppError(
              400,
              'INVALID_INTERNAL_STANDARD_CONCENTRATION',
              'İç standart kantitasyonu için geçerli iç standart konsantrasyonu (C_IS > 0) gereklidir.'
            );
          }
          const minRatio = typeof calParams.minRatio === 'number' ? calParams.minRatio : undefined;
          const maxRatio = typeof calParams.maxRatio === 'number' ? calParams.maxRatio : undefined;
          const q = quantifyInternalStandard({
            analyteSignal: Number(run.raw_signal_value),
            internalStandardSignal: Number(run.internal_standard_signal),
            internalStandardConcentration: isConc,
            slope: slopeNum,
            intercept: interceptNum,
            dilutionFactor,
            calibrationRatioRange: minRatio !== undefined && maxRatio !== undefined ? { min: minRatio, max: maxRatio } : undefined,
          });
          measured = q.measuredConcentration * unitScaleFactor;
          dilutionCorrected = q.dilutionCorrectedConcentration * unitScaleFactor;
          resultCalcParams = {
            ...resultCalcParams,
            calibrationCode: cal.calibration_code,
            calibrationVersion: run.calibration_version ?? cal.calibration_version,
            regressionType: cal.regression_type,
            slope: slopeNum,
            intercept: interceptNum,
            analyteSignal: Number(run.raw_signal_value),
            internalStandardSignal: Number(run.internal_standard_signal),
            internalStandardConcentration: isConc,
            signalRatio: q.signalRatio,
            concentrationRatio: q.concentrationRatio,
            unitConverted,
            unitScaleFactor,
            outOfRange: q.outOfRange,
          };
        } else {
          if (run.raw_signal_value === null) {
            throw new AppError(
              400,
              'QUANTIFICATION_INPUT_REQUIRED',
              'Ölçülen konsantrasyon belirtilmediğinde çalıştırmada ham sinyal değeri bulunmalıdır.'
            );
          }
          const q = quantifyFromCalibration({
            rawSignal: Number(run.raw_signal_value),
            slope: slopeNum,
            intercept: interceptNum,
            dilutionFactor,
          });
          measured = q.measuredConcentration * unitScaleFactor;
          dilutionCorrected = q.dilutionCorrectedConcentration * unitScaleFactor;
          resultCalcParams = {
            ...resultCalcParams,
            calibrationCode: cal.calibration_code,
            calibrationVersion: run.calibration_version ?? cal.calibration_version,
            regressionType: cal.regression_type,
            slope: slopeNum,
            intercept: interceptNum,
            rawSignalValue: Number(run.raw_signal_value),
            unitConverted,
            unitScaleFactor,
            outOfRange: q.outOfRange,
          };
        }

        if (calLod === null && cal.calculated_lod !== null) calLod = Number(cal.calculated_lod) * unitScaleFactor;
        if (calLoq === null && cal.calculated_loq !== null) calLoq = Number(cal.calculated_loq) * unitScaleFactor;
      }

      const belowLod = calLod !== null ? measured < calLod : false;
      const belowLoq = calLoq !== null ? measured < calLoq : false;

      // Supersede any prior approved version and compute next result_version
      const verRes = await client.query<{ max_ver: number }>(
        `SELECT COALESCE(MAX(result_version), 0)::int AS max_ver
         FROM public.analytical_results WHERE run_id = $1 AND lab_id = $2`,
        [input.runId, actor.labId]
      );
      const nextVer = (verRes.rows[0]?.max_ver ?? 0) + 1;

      if (nextVer > 1) {
        await client.query(
          `UPDATE public.analytical_results
           SET approval_status = 'superseded'
           WHERE run_id = $1 AND lab_id = $2 AND approval_status = 'approved'`,
          [input.runId, actor.labId]
        );
      }

      const effectiveSpecMin =
        input.specMin !== undefined ? input.specMin : run.method_spec_min !== null ? Number(run.method_spec_min) : null;
      const effectiveSpecMax =
        input.specMax !== undefined ? input.specMax : run.method_spec_max !== null ? Number(run.method_spec_max) : null;
      const effectiveSpecUnit = input.specUnit !== undefined ? input.specUnit?.trim() || null : run.method_spec_unit;
      const effectiveUncertainty =
        input.measurementUncertainty !== undefined
          ? input.measurementUncertainty
          : input.expandedUncertainty !== undefined
            ? input.expandedUncertainty
            : run.method_uncertainty !== null
              ? Number(run.method_uncertainty)
              : null;
      const effectiveVerdict =
        input.complianceVerdict ??
        evaluateComplianceVerdict(dilutionCorrected!, effectiveSpecMin, effectiveSpecMax);

      const ins = await client.query(
        `INSERT INTO public.analytical_results (
           lab_id, run_id, result_version, analyte_name,
           measured_concentration, dilution_corrected_concentration, unit_id,
           recovery_percent, rsd_percent, expanded_uncertainty,
           spec_min, spec_max, spec_unit, measurement_uncertainty, compliance_verdict,
           below_lod, below_loq, qc_status, approval_status,
           quality_event_id, calculation_parameters, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'draft', $19, $20::jsonb, $21)
         RETURNING id, lab_id AS "labId", run_id AS "runId", result_version AS "resultVersion",
                   analyte_name AS "analyteName",
                   measured_concentration::float8 AS "measuredConcentration",
                   dilution_corrected_concentration::float8 AS "dilutionCorrectedConcentration",
                   unit_id AS "unitId", normalized_base_value::float8 AS "normalizedBaseValue",
                   spec_min::float8 AS "specMin", spec_max::float8 AS "specMax",
                   spec_unit AS "specUnit",
                   measurement_uncertainty::float8 AS "measurementUncertainty",
                   compliance_verdict AS "complianceVerdict",
                   below_lod AS "belowLod", below_loq AS "belowLoq",
                   qc_status AS "qcStatus", approval_status AS "approvalStatus",
                   calculation_parameters AS "calculationParameters",
                   created_at::text AS "createdAt"`,
        [
          actor.labId,
          input.runId,
          nextVer,
          input.analyteName?.trim() || run.analyte_name,
          measured,
          dilutionCorrected!,
          input.unitId,
          input.recoveryPercent ?? null,
          input.rsdPercent ?? null,
          input.expandedUncertainty ?? effectiveUncertainty,
          effectiveSpecMin,
          effectiveSpecMax,
          effectiveSpecUnit,
          effectiveUncertainty,
          effectiveVerdict,
          belowLod,
          belowLoq,
          input.qcStatus ?? 'pending',
          input.qualityEventId ?? null,
          JSON.stringify(resultCalcParams),
          actor.userId,
        ]
      );
      return ins.rows[0]!;
    }
  );
}

export async function updateDraftAnalyticalResult(
  pool: DbPool,
  actor: AnalyticalActor,
  resultId: string,
  input: {
    measuredConcentration?: number | undefined;
    qcStatus?: 'pending' | 'passed' | 'warning' | 'failed' | undefined;
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const cur = await client.query<{
        id: string;
        approval_status: string;
        run_id: string;
        preparation_id: string | null;
        calibration_id: string | null;
        lod_value: string | null;
        loq_value: string | null;
      }>(
        `SELECT res.id, res.approval_status, res.run_id,
                r.preparation_id, r.calibration_id,
                m.lod_value, m.loq_value
         FROM public.analytical_results res
         JOIN public.analytical_runs r ON r.id = res.run_id AND r.lab_id = res.lab_id
         JOIN public.analytical_methods m ON m.id = r.analytical_method_id AND m.lab_id = r.lab_id
         WHERE res.id = $1 AND res.lab_id = $2
         FOR UPDATE OF res`,
        [resultId, actor.labId]
      );
      if (cur.rows.length === 0) {
        throw new AppError(404, 'ANALYTICAL_RESULT_NOT_FOUND', 'Analitik sonuç bulunamadı.');
      }
      const row = cur.rows[0]!;
      if (row.approval_status === 'approved') {
        throw new AppError(409, 'APPROVED_RESULT_IMMUTABLE', 'Onaylanmış analitik sonuç değiştirilemez; yeni sonuç sürümü oluşturun.');
      }
      if (row.approval_status === 'superseded') {
        throw new AppError(409, 'RESULT_SUPERSEDED', 'Geçersiz kılınmış (superseded) analitik sonuç değiştirilemez.');
      }

      const sets: string[] = [];
      const vals: unknown[] = [];
      let idx = 1;
      if (input.measuredConcentration !== undefined) {
        let dilutionFactor = 1;
        if (row.preparation_id) {
          const prepRes = await client.query<{ dilution_factor: string }>(
            `SELECT dilution_factor FROM public.analytical_sample_preparations WHERE id = $1 AND lab_id = $2`,
            [row.preparation_id, actor.labId]
          );
          if (prepRes.rows[0]) {
            dilutionFactor = Number(prepRes.rows[0].dilution_factor);
          }
        }
        let lod: number | null = row.lod_value !== null ? Number(row.lod_value) : null;
        let loq: number | null = row.loq_value !== null ? Number(row.loq_value) : null;
        if ((lod === null || loq === null) && row.calibration_id) {
          const calRes = await client.query<{ calculated_lod: string | null; calculated_loq: string | null }>(
            `SELECT calculated_lod, calculated_loq FROM public.analytical_calibrations WHERE id = $1 AND lab_id = $2`,
            [row.calibration_id, actor.labId]
          );
          if (calRes.rows[0]) {
            if (lod === null && calRes.rows[0].calculated_lod !== null) lod = Number(calRes.rows[0].calculated_lod);
            if (loq === null && calRes.rows[0].calculated_loq !== null) loq = Number(calRes.rows[0].calculated_loq);
          }
        }
        const dilutionCorrected = input.measuredConcentration * dilutionFactor;
        const belowLod = lod !== null ? input.measuredConcentration < lod : false;
        const belowLoq = loq !== null ? input.measuredConcentration < loq : false;

        sets.push(`measured_concentration = $${idx++}`);
        vals.push(input.measuredConcentration);
        sets.push(`dilution_corrected_concentration = $${idx++}`);
        vals.push(dilutionCorrected);
        sets.push(`below_lod = $${idx++}`);
        vals.push(belowLod);
        sets.push(`below_loq = $${idx++}`);
        vals.push(belowLoq);
      }
      if (input.qcStatus !== undefined) {
        sets.push(`qc_status = $${idx++}`);
        vals.push(input.qcStatus);
      }
      if (sets.length === 0) {
        throw new AppError(400, 'NO_CHANGES', 'Güncellenecek alan belirtilmedi.');
      }
      const upd = await client.query(
        `UPDATE public.analytical_results
         SET ${sets.join(', ')}
         WHERE id = $${idx} AND lab_id = $${idx + 1} AND approval_status IN ('draft', 'reviewed')
         RETURNING id, measured_concentration::float8 AS "measuredConcentration",
                   dilution_corrected_concentration::float8 AS "dilutionCorrectedConcentration",
                   below_lod AS "belowLod", below_loq AS "belowLoq",
                   qc_status AS "qcStatus", approval_status AS "approvalStatus"`,
        [...vals, resultId, actor.labId]
      );
      if (upd.rows.length === 0) {
        throw new AppError(409, 'RESULT_CONCURRENTLY_MODIFIED', 'Analitik sonuç eşzamanlı olarak değiştirildi.');
      }
      return upd.rows[0]!;
    }
  );
}

export async function approveAnalyticalResult(
  pool: DbPool,
  actor: AnalyticalActor,
  resultId: string,
  options?: { signature?: InlineSignatureInput | null | undefined }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const cur = await client.query<{
        approval_status: string;
        qc_status: string;
        quality_event_id: string | null;
      }>(
        `SELECT approval_status, qc_status, quality_event_id
         FROM public.analytical_results
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [resultId, actor.labId]
      );
      if (cur.rows.length === 0) {
        throw new AppError(404, 'ANALYTICAL_RESULT_NOT_FOUND', 'Analitik sonuç bulunamadı.');
      }
      const current = cur.rows[0]!;
      if (current.approval_status === 'approved') {
        throw new AppError(409, 'RESULT_ALREADY_APPROVED', 'Bu analitik sonuç zaten onaylanmıştır.');
      }
      if (current.approval_status === 'superseded') {
        throw new AppError(409, 'RESULT_SUPERSEDED', 'Geçersiz kılınmış (superseded) analitik sonuç onaylanamaz.');
      }
      if (current.qc_status === 'failed' && !current.quality_event_id) {
        throw new AppError(
          409,
          'QC_FAILED_APPROVAL_BLOCKED',
          'QC durumu başarısız (failed) olan sonuç kalite olayı (quality_event_id) bağlanmadan onaylanamaz.'
        );
      }

      await enforceComplianceSignatureIfRequiredInTx(client, actor, {
        entityType: 'analytical_result',
        entityId: resultId,
        defaultMeaning: 'approved',
        inlineSignature: options?.signature ?? null,
      });

      const upd = await client.query(
        `UPDATE public.analytical_results
         SET approval_status = 'approved', approved_by_user_id = $1, approved_at = now()
         WHERE id = $2 AND lab_id = $3 AND approval_status IN ('draft', 'reviewed')
         RETURNING id, approval_status AS "approvalStatus", approved_by_user_id AS "approvedByUserId", approved_at::text AS "approvedAt"`,
        [actor.userId, resultId, actor.labId]
      );
      if (upd.rows.length === 0) {
        throw new AppError(409, 'RESULT_CONCURRENTLY_MODIFIED', 'Analitik sonuç eşzamanlı olarak değiştirildi.');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.result.approve',
        entityType: 'analytical_result',
        entityId: resultId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {},
      });

      return upd.rows[0]!;
    }
  );
}

export async function listQcRecords(pool: DbPool, actor: AnalyticalActor) {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query(
        `SELECT q.id, q.lab_id AS "labId", q.qc_code AS "qcCode",
                q.analytical_method_id AS "analyticalMethodId", m.method_code AS "methodCode",
                q.calibration_id AS "calibrationId", q.run_id AS "runId",
                q.qc_type AS "qcType", q.target_value::float8 AS "targetValue",
                q.measured_value::float8 AS "measuredValue",
                q.lower_control_limit::float8 AS "lowerControlLimit",
                q.upper_control_limit::float8 AS "upperControlLimit",
                q.recovery_percent::float8 AS "recoveryPercent",
                q.rsd_percent::float8 AS "rsdPercent",
                q.status, q.quality_event_id AS "qualityEventId",
                q.recorded_at::text AS "recordedAt"
         FROM public.analytical_qc_records q
         JOIN public.analytical_methods m ON m.id = q.analytical_method_id AND m.lab_id = q.lab_id
         WHERE q.lab_id = $1
         ORDER BY q.recorded_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createQcRecord(
  pool: DbPool,
  actor: AnalyticalActor,
  input: {
    qcCode: string;
    analyticalMethodId: string;
    calibrationId?: string | null | undefined;
    runId?: string | null | undefined;
    qcType: string;
    targetValue?: number | null | undefined;
    measuredValue: number;
    lowerControlLimit?: number | null | undefined;
    upperControlLimit?: number | null | undefined;
    recoveryPercent?: number | null | undefined;
    rsdPercent?: number | null | undefined;
    qualityEventId?: string | null | undefined;
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertEffectivePermission(client, { labId: actor.labId, permissionKey: 'data.edit' });
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      if (input.qualityEventId) {
        const qeRes = await client.query(
          `SELECT id FROM public.quality_events WHERE id = $1 AND lab_id = $2`,
          [input.qualityEventId, actor.labId]
        );
        if (qeRes.rows.length === 0) {
          throw new AppError(404, 'QUALITY_EVENT_NOT_FOUND', 'Seçilen kalite olayı bu laboratuvarda bulunamadı.');
        }
      }

      let status: 'passed' | 'warning' | 'failed' = 'passed';
      if (
        (input.lowerControlLimit !== undefined && input.lowerControlLimit !== null && input.measuredValue < input.lowerControlLimit) ||
        (input.upperControlLimit !== undefined && input.upperControlLimit !== null && input.measuredValue > input.upperControlLimit)
      ) {
        status = 'failed';
      }

      const ins = await client.query(
        `INSERT INTO public.analytical_qc_records (
           lab_id, qc_code, analytical_method_id, calibration_id, run_id, qc_type,
           target_value, measured_value, lower_control_limit, upper_control_limit,
           recovery_percent, rsd_percent, status, quality_event_id, recorded_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING id, lab_id AS "labId", qc_code AS "qcCode", qc_type AS "qcType",
                   measured_value::float8 AS "measuredValue", status, recorded_at::text AS "recordedAt"`,
        [
          actor.labId,
          input.qcCode.trim(),
          input.analyticalMethodId,
          input.calibrationId ?? null,
          input.runId ?? null,
          input.qcType,
          input.targetValue ?? null,
          input.measuredValue,
          input.lowerControlLimit ?? null,
          input.upperControlLimit ?? null,
          input.recoveryPercent ?? null,
          input.rsdPercent ?? null,
          status,
          input.qualityEventId ?? null,
          actor.userId,
        ]
      );
      return ins.rows[0]!;
    }
  );
}

export async function getAnalyticalResultProvenance(pool: DbPool, actor: AnalyticalActor, resultId: string) {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query(
        `SELECT res.id, res.lab_id AS "labId", res.result_version AS "resultVersion",
                res.analyte_name AS "analyteName",
                res.measured_concentration::float8 AS "measuredConcentration",
                res.dilution_corrected_concentration::float8 AS "dilutionCorrectedConcentration",
                res.unit_id AS "unitId", u.symbol AS "unitSymbol",
                res.normalized_base_value::float8 AS "normalizedBaseValue",
                res.recovery_percent::float8 AS "recoveryPercent",
                res.rsd_percent::float8 AS "rsdPercent",
                res.expanded_uncertainty::float8 AS "expandedUncertainty",
                res.spec_min::float8 AS "specMin", res.spec_max::float8 AS "specMax",
                res.spec_unit AS "specUnit",
                res.measurement_uncertainty::float8 AS "measurementUncertainty",
                res.compliance_verdict AS "complianceVerdict",
                res.below_lod AS "belowLod", res.below_loq AS "belowLoq",
                res.qc_status AS "qcStatus", res.approval_status AS "approvalStatus",
                res.approved_by_user_id AS "approvedByUserId", res.approved_at::text AS "approvedAt",
                res.quality_event_id AS "qualityEventId",
                res.calculation_parameters AS "calculationParameters",
                res.created_at::text AS "createdAt",
                r.id AS "runId", r.run_code AS "runCode", r.method_version AS "methodVersion",
                r.calibration_version AS "calibrationVersion",
                r.raw_signal_value::float8 AS "rawSignalValue",
                r.internal_standard_signal::float8 AS "internalStandardSignal",
                r.internal_standard_concentration::float8 AS "internalStandardConcentration",
                r.signal_ratio::float8 AS "signalRatio",
                r.sample_volume_ml::float8 AS "sampleVolumeMl",
                r.total_volume_ml::float8 AS "totalVolumeMl",
                r.raw_payload AS "rawPayload",
                r.raw_data_file_id AS "rawDataFileId", r.equipment_status_snapshot AS "equipmentStatusSnapshot",
                r.operator_user_id AS "operatorUserId", r.acquired_at::text AS "acquiredAt",
                s.id AS "sampleId", s.sample_code AS "sampleCode", s.name AS "sampleName",
                m.id AS "methodId", m.method_code AS "methodCode", m.name AS "methodName",
                m.technique, m.registry_method_key AS "registryMethodKey",
                p.id AS "preparationId", p.prep_code AS "prepCode", p.dilution_factor::float8 AS "dilutionFactor",
                c.id AS "calibrationId", c.calibration_code AS "calibrationCode",
                c.calibration_version AS "currentCalibrationVersion",
                c.regression_type AS "regressionType", c.slope::float8 AS "calibrationSlope",
                c.intercept::float8 AS "calibrationIntercept", c.r_squared::float8 AS "calibrationRSquared",
                c.standards_points AS "standardsPoints",
                c.calculation_parameters AS "calibrationCalculationParameters",
                c.reference_material_name AS "referenceMaterialName", c.reference_material_lot AS "referenceMaterialLot",
                f.original_filename AS "rawFileName", f.sha256_checksum AS "rawFileSha256"
         FROM public.analytical_results res
         JOIN public.analytical_runs r ON r.id = res.run_id AND r.lab_id = res.lab_id
         JOIN public.samples s ON s.id = r.sample_id AND s.lab_id = res.lab_id
         JOIN public.analytical_methods m ON m.id = r.analytical_method_id AND m.lab_id = res.lab_id
         JOIN public.unit_definitions u ON u.id = res.unit_id
         LEFT JOIN public.analytical_sample_preparations p ON p.id = r.preparation_id AND p.lab_id = res.lab_id
         LEFT JOIN public.analytical_calibrations c ON c.id = r.calibration_id AND c.lab_id = res.lab_id
         LEFT JOIN public.stored_files f ON f.id = r.raw_data_file_id AND f.lab_id = res.lab_id
         WHERE res.id = $1 AND res.lab_id = $2`,
        [resultId, actor.labId]
      );
      if (res.rows.length === 0) {
        throw new AppError(404, 'ANALYTICAL_RESULT_NOT_FOUND', 'Analitik sonuç bulunamadı.');
      }
      const qcRes = await client.query(
        `SELECT id, qc_code AS "qcCode", qc_type AS "qcType",
                target_value::float8 AS "targetValue", measured_value::float8 AS "measuredValue",
                status, recorded_at::text AS "recordedAt"
         FROM public.analytical_qc_records
         WHERE lab_id = $1 AND run_id = $2
         ORDER BY recorded_at DESC`,
        [actor.labId, res.rows[0]!.runId]
      );
      return {
        ...res.rows[0]!,
        qcRecords: qcRes.rows,
      };
    }
  );
}

export async function updateAnalyticalMethod(
  pool: DbPool,
  actor: AnalyticalActor,
  methodId: string,
  input: {
    name?: string;
    technique?: string;
    analyteName?: string;
    matrixType?: string | null;
    lodValue?: number | null;
    loqValue?: number | null;
    linearRangeMin?: number | null;
    linearRangeMax?: number | null;
    acceptanceRsdMax?: number | null;
    recoveryMinPercent?: number | null;
    recoveryMaxPercent?: number | null;
    sopReference?: string | null;
    notes?: string | null;
    status?: 'active' | 'draft' | 'archived';
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const sets: string[] = [];
      const values: unknown[] = [];
      let idx = 1;
      if (input.name !== undefined) {
        sets.push(`name = $${idx++}`);
        values.push(input.name.trim());
      }
      if (input.technique !== undefined) {
        sets.push(`technique = $${idx++}`);
        values.push(input.technique);
      }
      if (input.analyteName !== undefined) {
        sets.push(`analyte_name = $${idx++}`);
        values.push(input.analyteName.trim());
      }
      if (input.matrixType !== undefined) {
        sets.push(`matrix_type = $${idx++}`);
        values.push(input.matrixType?.trim() || null);
      }
      if (input.lodValue !== undefined) {
        sets.push(`lod_value = $${idx++}`);
        values.push(input.lodValue);
      }
      if (input.loqValue !== undefined) {
        sets.push(`loq_value = $${idx++}`);
        values.push(input.loqValue);
      }
      if (input.linearRangeMin !== undefined) {
        sets.push(`linear_range_min = $${idx++}`);
        values.push(input.linearRangeMin);
      }
      if (input.linearRangeMax !== undefined) {
        sets.push(`linear_range_max = $${idx++}`);
        values.push(input.linearRangeMax);
      }
      if (input.acceptanceRsdMax !== undefined) {
        sets.push(`acceptance_rsd_max = $${idx++}`);
        values.push(input.acceptanceRsdMax);
      }
      if (input.recoveryMinPercent !== undefined) {
        sets.push(`recovery_min_percent = $${idx++}`);
        values.push(input.recoveryMinPercent);
      }
      if (input.recoveryMaxPercent !== undefined) {
        sets.push(`recovery_max_percent = $${idx++}`);
        values.push(input.recoveryMaxPercent);
      }
      if (input.sopReference !== undefined) {
        sets.push(`sop_reference = $${idx++}`);
        values.push(input.sopReference?.trim() || null);
      }
      if (input.notes !== undefined) {
        sets.push(`notes = $${idx++}`);
        values.push(input.notes?.trim() || null);
      }
      if (input.status !== undefined) {
        sets.push(`status = $${idx++}`);
        values.push(input.status);
      }

      if (sets.length === 0) {
        const list = await listAnalyticalMethods(pool, actor);
        const found = list.find((m) => m.id === methodId);
        if (!found) throw new AppError(404, 'ANALYTICAL_METHOD_NOT_FOUND', 'Analitik metot bulunamadı.');
        return found;
      }

      sets.push(`updated_at = now()`);
      values.push(methodId, actor.labId);
      const res = await client.query<{ id: string }>(
        `UPDATE public.analytical_methods SET ${sets.join(', ')} WHERE id = $${idx++} AND lab_id = $${idx++} RETURNING id`,
        values
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'ANALYTICAL_METHOD_NOT_FOUND', 'Analitik metot bulunamadı.');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.method.updated',
        entityType: 'analytical_method',
        entityId: methodId,
        ipAddress: actor.ipAddress ?? null,
      });

      const list = await listAnalyticalMethods(pool, actor);
      return list.find((m) => m.id === methodId)!;
    }
  );
}

export async function unarchiveAnalyticalMethod(
  pool: DbPool,
  actor: AnalyticalActor,
  methodId: string
) {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ANALYTICAL_UNARCHIVE',
      'Arşivlenmiş analitik metodu yalnızca laboratuvar yöneticisi (lab_admin) arşivden çıkarabilir.'
    );
  }
  return updateAnalyticalMethod(pool, actor, methodId, { status: 'active' });
}

export async function deleteAnalyticalMethod(
  pool: DbPool,
  actor: AnalyticalActor,
  methodId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; methodCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ANALYTICAL_DELETE',
      'Analitik metodu kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const existingRes = await client.query<{ id: string; method_code: string; name: string; status: string }>(
        `SELECT id, method_code, name, status FROM public.analytical_methods WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [methodId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ANALYTICAL_METHOD_NOT_FOUND', 'Silinecek analitik metot bulunamadı.');
      }

      const signedRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.electronic_signatures es
         WHERE es.lab_id = $2
           AND (
             (es.entity_type = 'coa_report' AND es.entity_id IN (SELECT id FROM public.analytical_runs WHERE analytical_method_id = $1 AND lab_id = $2))
             OR (es.entity_type = 'analytical_result' AND es.entity_id IN (
               SELECT res.id FROM public.analytical_results res
               JOIN public.analytical_runs r ON r.id = res.run_id AND r.lab_id = res.lab_id
               WHERE r.analytical_method_id = $1 AND r.lab_id = $2
             ))
           )`,
        [methodId, actor.labId]
      );
      const signedCount = signedRes.rows[0]?.cnt ?? 0;
      if (signedCount > 0) {
        throw new AppError(
          409,
          'ANALYTICAL_METHOD_HAS_SIGNED_RECORDS',
          'Bu metoda bağlı çalıştırma veya sonuçlarda kriptografik e-imzalı yasal kayıt bulunduğu için metot kalıcı olarak silinemez. Bunun yerine metodu arşivleyin.',
          {
            totalDependencies: signedCount,
            dependencies: { signedRecords: signedCount },
            canForceDelete: false,
            canArchive: existing.status !== 'archived',
            signed: true,
          }
        );
      }

      const depRes = await client.query<{ runs: number; calibrations: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.analytical_runs WHERE analytical_method_id = $1 AND lab_id = $2) AS runs,
           (SELECT COUNT(*)::int FROM public.analytical_calibrations WHERE analytical_method_id = $1 AND lab_id = $2) AS calibrations`,
        [methodId, actor.labId]
      );
      const c = depRes.rows[0] ?? { runs: 0, calibrations: 0 };
      const dependencies: Record<string, number> = {};
      if (c.runs > 0) dependencies.runs = c.runs;
      if (c.calibrations > 0) dependencies.calibrations = c.calibrations;
      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !options?.force) {
        throw new AppError(
          409,
          'ANALYTICAL_METHOD_HAS_DEPENDENCIES',
          `Bu metoda bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}). Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın veya metodu arşivleyin.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      if (totalDependencies > 0) {
        await client.query(
          `DELETE FROM public.analytical_qc_records
           WHERE lab_id = $2 AND run_id IN (SELECT id FROM public.analytical_runs WHERE analytical_method_id = $1 AND lab_id = $2)`,
          [methodId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.analytical_results
           WHERE lab_id = $2 AND run_id IN (SELECT id FROM public.analytical_runs WHERE analytical_method_id = $1 AND lab_id = $2)`,
          [methodId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.analytical_runs WHERE analytical_method_id = $1 AND lab_id = $2`,
          [methodId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.analytical_calibrations WHERE analytical_method_id = $1 AND lab_id = $2`,
          [methodId, actor.labId]
        );
      }

      await client.query(
        `DELETE FROM public.analytical_methods WHERE id = $1 AND lab_id = $2`,
        [methodId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.method.deleted',
        entityType: 'analytical_method',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { methodCode: existing.method_code, name: existing.name, force: Boolean(options?.force), cleanedDependencies: dependencies },
      });

      return { deletedId: existing.id, methodCode: existing.method_code, cleanedDependencies: dependencies };
    }
  );
}

export async function updateAnalyticalRun(
  pool: DbPool,
  actor: AnalyticalActor,
  runId: string,
  input: {
    runCode?: string;
    injectionSequence?: number | null;
    dilutionFactor?: number;
    status?: string;
    notes?: string | null;
  }
) {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const sets: string[] = [];
      const values: unknown[] = [];
      let idx = 1;
      if (input.runCode !== undefined) {
        sets.push(`run_code = $${idx++}`);
        values.push(input.runCode.trim());
      }
      if (input.injectionSequence !== undefined) {
        sets.push(`injection_sequence = $${idx++}`);
        values.push(input.injectionSequence);
      }
      if (input.dilutionFactor !== undefined) {
        sets.push(`dilution_factor = $${idx++}`);
        values.push(input.dilutionFactor);
      }
      if (input.status !== undefined) {
        sets.push(`status = $${idx++}`);
        values.push(input.status);
      }
      if (input.notes !== undefined) {
        sets.push(`notes = $${idx++}`);
        values.push(input.notes?.trim() || null);
      }

      if (sets.length > 0) {
        sets.push(`updated_at = now()`);
        values.push(runId, actor.labId);
        const res = await client.query<{ id: string }>(
          `UPDATE public.analytical_runs SET ${sets.join(', ')} WHERE id = $${idx++} AND lab_id = $${idx++} RETURNING id`,
          values
        );
        if (res.rowCount === 0) {
          throw new AppError(404, 'ANALYTICAL_RUN_NOT_FOUND', 'Analitik çalıştırma bulunamadı.');
        }
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.run.updated',
        entityType: 'analytical_run',
        entityId: runId,
        ipAddress: actor.ipAddress ?? null,
      });

      const list = await listAnalyticalRuns(pool, actor);
      const found = list.find((r) => r.id === runId);
      if (!found) throw new AppError(404, 'ANALYTICAL_RUN_NOT_FOUND', 'Analitik çalıştırma bulunamadı.');
      return found;
    }
  );
}

export async function deleteAnalyticalRun(
  pool: DbPool,
  actor: AnalyticalActor,
  runId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; runCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ANALYTICAL_DELETE',
      'Analitik çalıştırmayı kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const existingRes = await client.query<{ id: string; run_code: string }>(
        `SELECT id, run_code FROM public.analytical_runs WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [runId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ANALYTICAL_RUN_NOT_FOUND', 'Silinecek analitik çalıştırma bulunamadı.');
      }

      const signedRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.electronic_signatures es
         WHERE es.lab_id = $2
           AND (
             (es.entity_type = 'coa_report' AND es.entity_id = $1)
             OR (es.entity_type = 'analytical_result' AND es.entity_id IN (
               SELECT id FROM public.analytical_results WHERE run_id = $1 AND lab_id = $2
             ))
           )`,
        [runId, actor.labId]
      );
      const signedCount = signedRes.rows[0]?.cnt ?? 0;
      if (signedCount > 0) {
        throw new AppError(
          409,
          'ANALYTICAL_RUN_SIGNED_IMMUTABLE',
          'Bu çalıştırmaya bağlı kriptografik e-imzalı sonuç veya CoA raporu bulunduğu için kalıcı olarak silinemez.',
          {
            totalDependencies: signedCount,
            dependencies: { signedRecords: signedCount },
            canForceDelete: false,
            canArchive: false,
            signed: true,
          }
        );
      }

      const depRes = await client.query<{ results: number; qc_records: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.analytical_results WHERE run_id = $1 AND lab_id = $2) AS results,
           (SELECT COUNT(*)::int FROM public.analytical_qc_records WHERE run_id = $1 AND lab_id = $2) AS qc_records`,
        [runId, actor.labId]
      );
      const c = depRes.rows[0] ?? { results: 0, qc_records: 0 };
      const dependencies: Record<string, number> = {};
      if (c.results > 0) dependencies.results = c.results;
      if (c.qc_records > 0) dependencies.qcRecords = c.qc_records;
      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !options?.force) {
        throw new AppError(
          409,
          'ANALYTICAL_RUN_HAS_DEPENDENCIES',
          `Bu çalıştırmaya bağlı ${totalDependencies} sonuç/QC kaydı bulunuyor. Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: false,
          }
        );
      }

      await client.query(`DELETE FROM public.analytical_qc_records WHERE run_id = $1 AND lab_id = $2`, [runId, actor.labId]);
      await client.query(`DELETE FROM public.analytical_results WHERE run_id = $1 AND lab_id = $2`, [runId, actor.labId]);
      await client.query(`DELETE FROM public.analytical_runs WHERE id = $1 AND lab_id = $2`, [runId, actor.labId]);

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.run.deleted',
        entityType: 'analytical_run',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { runCode: existing.run_code, force: Boolean(options?.force), cleanedDependencies: dependencies },
      });

      return { deletedId: existing.id, runCode: existing.run_code, cleanedDependencies: dependencies };
    }
  );
}

export async function reopenAnalyticalResult(
  pool: DbPool,
  actor: AnalyticalActor,
  resultId: string
) {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ANALYTICAL_REOPEN',
      'Onaylanmış analitik sonucu yalnızca laboratuvar yöneticisi (lab_admin) taslağa geri alabilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const existingRes = await client.query<{ id: string; run_id: string; approval_status: string }>(
        `SELECT id, run_id, approval_status FROM public.analytical_results WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [resultId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ANALYTICAL_RESULT_NOT_FOUND', 'Analitik sonuç bulunamadı.');
      }

      const signedRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.electronic_signatures es
         WHERE es.lab_id = $3
           AND (
             (es.entity_type = 'analytical_result' AND es.entity_id = $1)
             OR (es.entity_type = 'coa_report' AND es.entity_id = $2)
           )`,
        [resultId, existing.run_id, actor.labId]
      );
      if ((signedRes.rows[0]?.cnt ?? 0) > 0) {
        throw new AppError(
          409,
          'SIGNED_ANALYTICAL_RESULT_IMMUTABLE',
          'Kriptografik e-imzalı analitik sonuç taslağa geri alınamaz.',
          { canForceDelete: false, canArchive: false, signed: true }
        );
      }

      await client.query(
        `UPDATE public.analytical_results
         SET approval_status = 'draft', approved_by_user_id = NULL, approved_at = NULL, updated_at = now()
         WHERE id = $1 AND lab_id = $2`,
        [resultId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.result.reopened',
        entityType: 'analytical_result',
        entityId: resultId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { previousStatus: existing.approval_status, newStatus: 'draft' },
      });

      const list = await listAnalyticalResults(pool, actor);
      return list.find((r) => r.id === resultId)!;
    }
  );
}

export async function deleteAnalyticalResult(
  pool: DbPool,
  actor: AnalyticalActor,
  resultId: string
): Promise<{ deletedId: string }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ANALYTICAL_DELETE',
      'Analitik sonucu kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'analytical_chemistry');

      const existingRes = await client.query<{ id: string; run_id: string; analyte_name: string }>(
        `SELECT id, run_id, analyte_name FROM public.analytical_results WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [resultId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ANALYTICAL_RESULT_NOT_FOUND', 'Silinecek analitik sonuç bulunamadı.');
      }

      const signedRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.electronic_signatures es
         WHERE es.lab_id = $3
           AND (
             (es.entity_type = 'analytical_result' AND es.entity_id = $1)
             OR (es.entity_type = 'coa_report' AND es.entity_id = $2)
           )`,
        [resultId, existing.run_id, actor.labId]
      );
      if ((signedRes.rows[0]?.cnt ?? 0) > 0) {
        throw new AppError(
          409,
          'SIGNED_ANALYTICAL_RESULT_IMMUTABLE',
          'Kriptografik e-imzalı analitik sonuç kalıcı olarak silinemez.',
          { canForceDelete: false, canArchive: false, signed: true }
        );
      }

      await client.query(
        `DELETE FROM public.analytical_results WHERE id = $1 AND lab_id = $2`,
        [resultId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.result.deleted',
        entityType: 'analytical_result',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { runId: existing.run_id, analyteName: existing.analyte_name },
      });

      return { deletedId: existing.id };
    }
  );
}

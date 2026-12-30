import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import type { LabRole } from '../labs/labs.types.js';
import { generateCoaPdfForRun } from '../pdf/report-exports.service.js';
import { resolveRequestLocale } from '../shared/locale.js';
import {
  approveAnalyticalResult,
  archiveAnalyticalMethod,
  createAnalyticalMethod,
  createAnalyticalRun,
  createCalibration,
  createQcRecord,
  createSamplePreparation,
  deleteAnalyticalMethod,
  deleteAnalyticalResult,
  deleteAnalyticalRun,
  getAnalyticalResultProvenance,
  listAnalyticalMethods,
  listAnalyticalResults,
  listAnalyticalRuns,
  listCalibrations,
  listQcRecords,
  listSamplePreparations,
  recordAnalyticalResult,
  reopenAnalyticalResult,
  unarchiveAnalyticalMethod,
  updateAnalyticalMethod,
  updateAnalyticalRun,
  updateDraftAnalyticalResult,
  verifyCalibration,
} from './analytical-chemistry.service.js';

const IdParamSchema = z.object({ id: z.string().uuid() });

const TechniqueEnum = z.enum([
  'hplc', 'gc', 'gc_ms', 'lc_ms_ms', 'uv_vis', 'ftir', 'aas',
  'icp_oes', 'icp_ms', 'ion_chromatography', 'titration',
  'gravimetric', 'electrochemical', 'other',
]);

const CreateMethodSchema = z.object({
  methodCode: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  technique: TechniqueEnum,
  analyteName: z.string().trim().min(1).max(160),
  matrixType: z.string().trim().max(120).nullable().optional(),
  defaultUnitId: z.string().uuid().nullable().optional(),
  lodValue: z.number().min(0).nullable().optional(),
  loqValue: z.number().min(0).nullable().optional(),
  specMin: z.number().nullable().optional(),
  specMax: z.number().nullable().optional(),
  specUnit: z.string().trim().max(64).nullable().optional(),
  measurementUncertainty: z.number().min(0).nullable().optional(),
  registryMethodKey: z.string().trim().max(64).nullable().optional(),
  equipmentId: z.string().uuid().nullable().optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
});

const CreatePrepSchema = z.object({
  prepCode: z.string().trim().min(1).max(64),
  sampleId: z.string().uuid(),
  activityId: z.string().uuid().nullable().optional(),
  prepType: z.enum([
    'acceptance', 'extraction', 'dilution', 'filtration',
    'digestion', 'subsampling', 'blank', 'control', 'spike', 'other',
  ]),
  sampleRole: z.enum(['unknown', 'blank', 'control', 'spike', 'reference_material', 'duplicate']).optional(),
  matrixDescription: z.string().trim().max(500).nullable().optional(),
  dilutionFactor: z.number().positive().optional(),
  initialMassOrVolume: z.number().min(0).nullable().optional(),
  initialUnitId: z.string().uuid().nullable().optional(),
  finalVolume: z.number().min(0).nullable().optional(),
  finalUnitId: z.string().uuid().nullable().optional(),
  spikeAddedConcentration: z.number().min(0).nullable().optional(),
  reagentLotNotes: z.string().trim().max(500).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const CreateCalibrationSchema = z.object({
  calibrationCode: z.string().trim().min(1).max(64),
  analyticalMethodId: z.string().uuid(),
  equipmentId: z.string().uuid().nullable().optional(),
  activityId: z.string().uuid().nullable().optional(),
  referenceMaterialName: z.string().trim().max(200).nullable().optional(),
  referenceMaterialLot: z.string().trim().max(120).nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  regressionType: z.enum(['linear_ols', 'weighted_1_x', 'weighted_1_x2', 'standard_addition', 'internal_standard']).optional(),
  standardAdditionMode: z.enum(['constant_volume', 'variable_volume']).optional(),
  sampleVolumeMl: z.number().positive().optional(),
  finalVolumeMl: z.number().positive().optional(),
  standardConcentration: z.number().positive().optional(),
  internalStandardName: z.string().trim().max(160).optional(),
  internalStandardConcentration: z.number().positive().optional(),
  standardsPoints: z.array(
    z.object({
      level: z.string().trim().max(32).optional(),
      concentration: z.number(),
      response: z.number(),
      weight: z.number().positive().optional(),
      internalStandardSignal: z.number().optional(),
      internalStandardConcentration: z.number().optional(),
      addedStandardVolumeMl: z.number().min(0).optional(),
      totalVolumeMl: z.number().positive().optional(),
    })
  ).min(3),
});

const CreateRunSchema = z.object({
  runCode: z.string().trim().min(1).max(64),
  sampleId: z.string().uuid(),
  preparationId: z.string().uuid().nullable().optional(),
  analyticalMethodId: z.string().uuid(),
  calibrationId: z.string().uuid().nullable().optional(),
  equipmentId: z.string().uuid().nullable().optional(),
  activityId: z.string().uuid().nullable().optional(),
  rawDataFileId: z.string().uuid().nullable().optional(),
  rawSignalValue: z.number().nullable().optional(),
  internalStandardSignal: z.number().nullable().optional(),
  internalStandardConcentration: z.number().positive().nullable().optional(),
  sampleVolumeMl: z.number().positive().nullable().optional(),
  totalVolumeMl: z.number().positive().nullable().optional(),
  rawPayload: z.record(z.string(), z.unknown()).optional(),
});

const RecordResultSchema = z.object({
  runId: z.string().uuid(),
  analyteName: z.string().trim().min(1).max(160).optional(),
  measuredConcentration: z.number().optional(),
  unitId: z.string().uuid(),
  recoveryPercent: z.number().min(0).nullable().optional(),
  rsdPercent: z.number().min(0).nullable().optional(),
  expandedUncertainty: z.number().min(0).nullable().optional(),
  specMin: z.number().nullable().optional(),
  specMax: z.number().nullable().optional(),
  specUnit: z.string().trim().max(64).nullable().optional(),
  measurementUncertainty: z.number().min(0).nullable().optional(),
  complianceVerdict: z.enum(['pass', 'fail', 'not_evaluated']).optional(),
  qcStatus: z.enum(['pending', 'passed', 'warning', 'failed']).optional(),
  qualityEventId: z.string().uuid().nullable().optional(),
});

const CreateQcSchema = z.object({
  qcCode: z.string().trim().min(1).max(64),
  analyticalMethodId: z.string().uuid(),
  calibrationId: z.string().uuid().nullable().optional(),
  runId: z.string().uuid().nullable().optional(),
  qcType: z.enum([
    'control_chart', 'method_validation', 'method_verification',
    'spike_recovery', 'blank_check', 'duplicate_precision',
  ]),
  targetValue: z.number().nullable().optional(),
  measuredValue: z.number(),
  lowerControlLimit: z.number().nullable().optional(),
  upperControlLimit: z.number().nullable().optional(),
  recoveryPercent: z.number().nullable().optional(),
  rsdPercent: z.number().nullable().optional(),
  qualityEventId: z.string().uuid().nullable().optional(),
});

export async function registerAnalyticalChemistryRoutes(
  app: FastifyInstance,
  opts: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(opts.pool, opts.config);

  const actorFrom = (req: {
    sessionContext?: {
      tokenHash: string;
      user: { id: string; email: string; fullName: string };
      activeLab: { id: string; code: string; name: string; department: string; role: LabRole };
    };
    ip: string;
  }) => {
    if (!req.sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }
    return {
      sessionTokenHash: req.sessionContext.tokenHash,
      userId: req.sessionContext.user.id,
      userEmail: req.sessionContext.user.email,
      userFullName: req.sessionContext.user.fullName,
      labId: req.sessionContext.activeLab.id,
      role: req.sessionContext.activeLab.role,
      ipAddress: req.ip ?? null,
    };
  };

  app.get('/analytical-chemistry/methods', { preHandler: [requireAuth] }, async (request) => {
    const methods = await listAnalyticalMethods(opts.pool, actorFrom(request));
    return { methods };
  });

  app.post('/analytical-chemistry/methods', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = CreateMethodSchema.parse(request.body);
    const method = await createAnalyticalMethod(opts.pool, actorFrom(request), body);
    return reply.code(201).send({ method });
  });

  app.post('/analytical-chemistry/methods/:id/archive', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const method = await archiveAnalyticalMethod(opts.pool, actorFrom(request), id);
    return { method };
  });

  app.post('/analytical-chemistry/methods/:id/unarchive', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const method = await unarchiveAnalyticalMethod(opts.pool, actorFrom(request), id);
    return { method };
  });

  app.patch('/analytical-chemistry/methods/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200).optional(),
      technique: TechniqueEnum.optional(),
      analyteName: z.string().trim().min(1).max(160).optional(),
      matrixType: z.string().trim().max(120).nullable().optional(),
      lodValue: z.number().min(0).nullable().optional(),
      loqValue: z.number().min(0).nullable().optional(),
      linearRangeMin: z.number().nullable().optional(),
      linearRangeMax: z.number().nullable().optional(),
      acceptanceRsdMax: z.number().min(0).nullable().optional(),
      recoveryMinPercent: z.number().min(0).nullable().optional(),
      recoveryMaxPercent: z.number().min(0).nullable().optional(),
      sopReference: z.string().trim().max(240).nullable().optional(),
      notes: z.string().trim().max(4000).nullable().optional(),
      status: z.enum(['active', 'draft', 'archived']).optional(),
    }).parse(request.body);
    const method = await updateAnalyticalMethod(opts.pool, actorFrom(request), id, body);
    return { method };
  });

  app.delete('/analytical-chemistry/methods/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAnalyticalMethod(opts.pool, actorFrom(request), id, { force });
  });

  app.get('/analytical-chemistry/preparations', { preHandler: [requireAuth] }, async (request) => {
    const { sampleId } = z.object({ sampleId: z.string().uuid().optional() }).parse(request.query);
    const preparations = await listSamplePreparations(opts.pool, actorFrom(request), sampleId);
    return { preparations };
  });

  app.post('/analytical-chemistry/preparations', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = CreatePrepSchema.parse(request.body);
    const preparation = await createSamplePreparation(opts.pool, actorFrom(request), body);
    return reply.code(201).send({ preparation });
  });

  app.get('/analytical-chemistry/calibrations', { preHandler: [requireAuth] }, async (request) => {
    const calibrations = await listCalibrations(opts.pool, actorFrom(request));
    return { calibrations };
  });

  app.post('/analytical-chemistry/calibrations', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = CreateCalibrationSchema.parse(request.body);
    const calibration = await createCalibration(opts.pool, actorFrom(request), body);
    return reply.code(201).send({ calibration });
  });

  app.post('/analytical-chemistry/calibrations/:id/verify', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const { status } = z.object({ status: z.enum(['verified', 'failed']) }).parse(request.body);
    const calibration = await verifyCalibration(opts.pool, actorFrom(request), id, status);
    return { calibration };
  });

  app.get('/analytical-chemistry/runs', { preHandler: [requireAuth] }, async (request) => {
    const runs = await listAnalyticalRuns(opts.pool, actorFrom(request));
    return { runs };
  });

  app.post('/analytical-chemistry/runs', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = CreateRunSchema.parse(request.body);
    const run = await createAnalyticalRun(opts.pool, actorFrom(request), body);
    return reply.code(201).send({ run });
  });

  app.patch('/analytical-chemistry/runs/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const body = z.object({
      runCode: z.string().trim().min(1).max(64).optional(),
      injectionSequence: z.number().int().min(1).nullable().optional(),
      dilutionFactor: z.number().positive().optional(),
      status: z.enum(['scheduled', 'in_progress', 'completed', 'aborted', 'failed']).optional(),
      notes: z.string().trim().max(4000).nullable().optional(),
    }).parse(request.body);
    const run = await updateAnalyticalRun(opts.pool, actorFrom(request), id, body);
    return { run };
  });

  app.delete('/analytical-chemistry/runs/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAnalyticalRun(opts.pool, actorFrom(request), id, { force });
  });

  app.get('/analytical-chemistry/runs/:id/coa.pdf', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = IdParamSchema.parse(request.params);
    const auth = request.sessionContext!;
    const locale = resolveRequestLocale(request);
    const pdf = await generateCoaPdfForRun(
      opts.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        userFullName: auth.user.fullName,
        labId: auth.activeLab.id,
        labCode: auth.activeLab.code,
        labName: auth.activeLab.name,
        labDepartment: auth.activeLab.department,
        role: auth.activeLab.role,
        ipAddress: request.ip ?? null,
      },
      id,
      locale
    );
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${pdf.fileName}"`)
      .header('X-Content-SHA256', pdf.contentSha256)
      .send(pdf.buffer);
  });

  app.get('/analytical-chemistry/results', { preHandler: [requireAuth] }, async (request) => {
    const results = await listAnalyticalResults(opts.pool, actorFrom(request));
    return { results };
  });

  app.get('/analytical-chemistry/results/:id/provenance', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const provenance = await getAnalyticalResultProvenance(opts.pool, actorFrom(request), id);
    return { provenance };
  });

  app.post('/analytical-chemistry/results', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = RecordResultSchema.parse(request.body);
    const result = await recordAnalyticalResult(opts.pool, actorFrom(request), body);
    return reply.code(201).send({ result });
  });

  app.patch('/analytical-chemistry/results/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const body = z.object({
      measuredConcentration: z.number().optional(),
      qcStatus: z.enum(['pending', 'passed', 'warning', 'failed']).optional(),
    }).parse(request.body);
    const result = await updateDraftAnalyticalResult(opts.pool, actorFrom(request), id, body);
    return { result };
  });

  app.post('/analytical-chemistry/results/:id/approve', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const body = z
      .object({
        signature: z
          .object({
            password: z.string().min(1).max(256),
            reason: z.string().trim().max(1000).nullable().optional(),
            meaning: z.enum(['authored', 'reviewed', 'approved', 'verified']).optional(),
          })
          .optional(),
      })
      .optional()
      .parse(request.body ?? undefined);
    const result = await approveAnalyticalResult(opts.pool, actorFrom(request), id, {
      signature: body?.signature ?? null,
    });
    return { result };
  });

  app.post('/analytical-chemistry/results/:id/reopen', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    const result = await reopenAnalyticalResult(opts.pool, actorFrom(request), id);
    return { result };
  });

  app.delete('/analytical-chemistry/results/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = IdParamSchema.parse(request.params);
    return deleteAnalyticalResult(opts.pool, actorFrom(request), id);
  });

  app.get('/analytical-chemistry/qc', { preHandler: [requireAuth] }, async (request) => {
    const qcRecords = await listQcRecords(opts.pool, actorFrom(request));
    return { qcRecords };
  });

  app.post('/analytical-chemistry/qc', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = CreateQcSchema.parse(request.body);
    const qcRecord = await createQcRecord(opts.pool, actorFrom(request), body);
    return reply.code(201).send({ qcRecord });
  });
}

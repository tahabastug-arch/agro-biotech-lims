import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { resolveRequestLocale } from '../shared/locale.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  createAndExportScientificReport,
  createExperimentObservation,
  createWorkflow,
  deleteWorkflow,
  downloadScientificReportVersion,
  getAnalysisProvenance,
  getWorkflowDetail,
  linkWorkflowRecord,
  listExperimentObservations,
  listScientificReports,
  listWorkflows,
  syncObservationsToDataset,
  updateWorkflow,
  updateWorkflowStage,
  updateWorkflowStatus,
  type WorkflowActor,
} from './workflows.service.js';

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return parsed.data;
}

function getActor(request: FastifyRequest): WorkflowActor {
  const session = request.sessionContext;
  if (!session || !session.activeLab) {
    throw new AppError(401, 'UNAUTHORIZED', 'Aktif laboratuvar oturumu gerekli.');
  }
  return {
    userId: session.user.id,
    labId: session.activeLab.id,
    role: session.activeLab.role,
    sessionTokenHash: session.tokenHash,
  };
}

const linkEntityTypeEnum = z.enum([
  'plant_material',
  'seed_lot',
  'in_vitro_culture',
  'sample',
  'experiment',
  'experiment_group',
  'experiment_replicate',
  'protocol_version',
  'eln_entry',
  'inventory_lot',
  'equipment',
  'dataset',
  'dataset_revision',
  'analysis',
  'analysis_run',
  'stored_file',
]);

const workflowStatusEnum = z.enum(['draft', 'active', 'on_hold', 'completed', 'cancelled']);
const stageStatusEnum = z.enum(['pending', 'in_progress', 'completed', 'skipped', 'blocked']);

export async function registerWorkflowRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/workflows', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const query = parseOrThrow(
      z.object({
        projectId: z.string().uuid().optional(),
        status: workflowStatusEnum.optional(),
      }),
      request.query
    );
    const workflows = await listWorkflows(deps.pool, actor, query);
    return { workflows };
  });

  app.post('/workflows', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        projectId: z.string().uuid(),
        workflowCode: z.string().min(2).max(80),
        title: z.string().min(2).max(250),
        description: z.string().max(2000).nullable().optional(),
        templateKey: z.string().trim().min(1).max(80).nullable().optional(),
        enforceStageOrder: z.boolean().optional(),
        leadUserId: z.string().uuid().optional(),
        targetEndDate: z.string().nullable().optional(),
        notes: z.string().max(4000).nullable().optional(),
        stages: z
          .array(
            z.object({
              stageOrder: z.number().int().min(1),
              stageKey: z.string().min(2).max(80),
              title: z.string().min(2).max(200),
              description: z.string().nullable().optional(),
              requiredRecordTypes: z.array(linkEntityTypeEnum).optional(),
              completionCriteria: z.string().nullable().optional(),
              responsibleUserId: z.string().uuid().nullable().optional(),
            })
          )
          .optional(),
      }),
      request.body
    );
    const detail = await createWorkflow(deps.pool, actor, body);
    return reply.code(201).send(detail);
  });

  app.get('/workflows/observations', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const query = parseOrThrow(
      z.object({
        experimentId: z.string().uuid().optional(),
        workflowId: z.string().uuid().optional(),
      }),
      request.query
    );
    const observations = await listExperimentObservations(deps.pool, actor, query);
    return { observations };
  });

  app.post('/workflows/observations', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        experimentId: z.string().uuid(),
        experimentGroupId: z.string().uuid().nullable().optional(),
        experimentReplicateId: z.string().uuid().nullable().optional(),
        sampleId: z.string().uuid().nullable().optional(),
        plantMaterialId: z.string().uuid().nullable().optional(),
        workflowId: z.string().uuid().nullable().optional(),
        observedAt: z.string().optional(),
        variableKey: z.string().min(1).max(80),
        variableName: z.string().min(1).max(150),
        unit: z.string().max(48).nullable().optional(),
        dataType: z.enum(['numeric', 'integer', 'categorical', 'boolean', 'text']),
        isMissing: z.boolean().optional(),
        valueNumeric: z.number().nullable().optional(),
        valueInteger: z.number().int().nullable().optional(),
        valueText: z.string().nullable().optional(),
        valueBoolean: z.boolean().nullable().optional(),
        valueCategorical: z.string().nullable().optional(),
        validityStatus: z.enum(['valid', 'suspect', 'invalid']).optional(),
        notes: z.string().max(2000).nullable().optional(),
        storedFileId: z.string().uuid().nullable().optional(),
      }),
      request.body
    );
    const observation = await createExperimentObservation(deps.pool, actor, body);
    return reply.code(201).send({ observation });
  });

  app.post('/workflows/observations/sync-to-dataset', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        experimentId: z.string().uuid(),
        datasetId: z.string().uuid(),
        workflowId: z.string().uuid().nullable().optional(),
      }),
      request.body
    );
    return syncObservationsToDataset(deps.pool, actor, body);
  });

  app.get('/workflows/provenance/analyses/:analysisId', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { analysisId } = parseOrThrow(z.object({ analysisId: z.string().uuid() }), request.params);
    const query = parseOrThrow(z.object({ analysisRunId: z.string().uuid().optional() }), request.query);
    const provenance = await getAnalysisProvenance(deps.pool, actor, analysisId, query.analysisRunId);
    return { provenance };
  });

  app.get('/workflows/reports', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const reports = await listScientificReports(deps.pool, actor);
    return { reports };
  });

  app.post('/workflows/reports', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        projectId: z.string().uuid(),
        workflowId: z.string().uuid().nullable().optional(),
        analysisId: z.string().uuid(),
        analysisRunId: z.string().uuid().nullable().optional(),
        reportCode: z.string().min(2).max(80),
        title: z.string().min(2).max(250),
        exportFormat: z.enum(['pdf', 'docx']),
      }),
      request.body
    );
    const locale = resolveRequestLocale(request);
    const result = await createAndExportScientificReport(deps.pool, actor, { ...body, locale });
    return reply.code(201).send(result);
  });

  app.get(
    '/workflows/reports/:reportId/versions/:versionNumber/download',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const actor = getActor(request);
      const params = parseOrThrow(
        z.object({
          reportId: z.string().uuid(),
          versionNumber: z.coerce.number().int().min(1),
        }),
        request.params
      );
      const file = await downloadScientificReportVersion(deps.pool, actor, params.reportId, params.versionNumber);
      reply.header('Content-Type', file.mimeType);
      reply.header('Content-Disposition', `attachment; filename="${file.filename}"`);
      reply.header('X-Content-SHA256', file.sha256Checksum);
      return reply.send(file.bytes);
    }
  );

  app.get('/workflows/:workflowId', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { workflowId } = parseOrThrow(z.object({ workflowId: z.string().uuid() }), request.params);
    return getWorkflowDetail(deps.pool, actor, workflowId);
  });

  app.patch('/workflows/:workflowId', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { workflowId } = parseOrThrow(z.object({ workflowId: z.string().uuid() }), request.params);
    const body = parseOrThrow(
      z.object({
        title: z.string().trim().min(2).max(250).optional(),
        description: z.string().max(4000).nullable().optional(),
        targetEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        leadUserId: z.string().uuid().optional(),
        enforceStageOrder: z.boolean().optional(),
        notes: z.string().max(4000).nullable().optional(),
        status: workflowStatusEnum.optional(),
      }),
      request.body
    );
    const workflow = await updateWorkflow(deps.pool, actor, workflowId, body);
    return { workflow };
  });

  app.delete('/workflows/:workflowId', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { workflowId } = parseOrThrow(z.object({ workflowId: z.string().uuid() }), request.params);
    const query = parseOrThrow(
      z.object({ force: z.enum(['true', 'false']).optional() }),
      request.query
    );
    return deleteWorkflow(deps.pool, actor, workflowId, { force: query.force === 'true' });
  });

  app.patch('/workflows/:workflowId/status', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { workflowId } = parseOrThrow(z.object({ workflowId: z.string().uuid() }), request.params);
    const body = parseOrThrow(
      z.object({
        status: workflowStatusEnum,
        reason: z.string().max(1000).nullable().optional(),
      }),
      request.body
    );
    const workflow = await updateWorkflowStatus(deps.pool, actor, workflowId, body);
    return { workflow };
  });

  app.patch('/workflows/:workflowId/stages/:stageId', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { workflowId, stageId } = parseOrThrow(
      z.object({ workflowId: z.string().uuid(), stageId: z.string().uuid() }),
      request.params
    );
    const body = parseOrThrow(
      z.object({
        status: stageStatusEnum,
        responsibleUserId: z.string().uuid().nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
        reason: z.string().max(1000).nullable().optional(),
        expectedVersion: z.number().int().min(1).optional(),
      }),
      request.body
    );
    const stage = await updateWorkflowStage(deps.pool, actor, workflowId, stageId, body);
    return { stage };
  });

  app.post('/workflows/:workflowId/links', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = getActor(request);
    const { workflowId } = parseOrThrow(z.object({ workflowId: z.string().uuid() }), request.params);
    const body = parseOrThrow(
      z.object({
        stageId: z.string().uuid().nullable().optional(),
        entityType: linkEntityTypeEnum,
        entityId: z.string().uuid(),
        linkRole: z.enum(['primary', 'input', 'output', 'reference', 'attachment']).optional(),
        notes: z.string().max(1000).nullable().optional(),
      }),
      request.body
    );
    const link = await linkWorkflowRecord(deps.pool, actor, workflowId, body);
    return reply.code(201).send({ link });
  });
}

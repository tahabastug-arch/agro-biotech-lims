import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  bulkAddWorklistItems,
  bulkUpdateWorklistItemResults,
  commitWorklistToDataset,
  commitWorklistToRun,
  createWorklist,
  deleteWorklist,
  deleteWorklistItem,
  getWorklistDetail,
  listWorklists,
  updateWorklist,
} from './worklists.service.js';
import type { WorklistActor } from './worklists.types.js';

const WorklistTypeEnum = z.enum(['analytical_batch', 'plate_96', 'plate_384', 'general_batch']);
const WorklistStatusEnum = z.enum(['draft', 'in_progress', 'completed', 'approved', 'cancelled']);
const WellRoleEnum = z.enum(['sample', 'blank', 'standard', 'control', 'duplicate']);
const WorklistItemStatusEnum = z.enum(['pending', 'measured', 'verified', 'rejected']);
const WorklistQcFlagEnum = z.enum(['pass', 'warn', 'fail', 'not_evaluated']);

const InlineSignatureSchema = z
  .object({
    password: z.string().min(1).max(256),
    reason: z.string().trim().max(1000).nullable().optional(),
    meaning: z.enum(['authored', 'reviewed', 'approved', 'verified']).optional(),
  })
  .nullable()
  .optional();

const UuidParam = z.object({ id: z.string().uuid('Geçerli bir çalışma listesi UUID belirtilmelidir.') });
const ItemParams = z.object({
  id: z.string().uuid(),
  itemId: z.string().uuid(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): WorklistActor {
  const auth = request.sessionContext!;
  return {
    sessionTokenHash: auth.tokenHash,
    userId: auth.user.id,
    userEmail: auth.user.email,
    userFullName: auth.user.fullName,
    labId: auth.activeLab.id,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerWorklistRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/worklists', { preHandler: [requireAuth] }, async (request) => {
    const query = parseOrThrow(
      z.object({
        status: WorklistStatusEnum.optional(),
        worklistType: WorklistTypeEnum.optional(),
        projectId: z.string().uuid().optional(),
        search: z.string().max(120).optional(),
      }),
      request.query
    );
    const worklists = await listWorklists(deps.pool, extractActor(request), query);
    return { worklists };
  });

  app.get('/worklists/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    return getWorklistDetail(deps.pool, extractActor(request), id);
  });

  app.post('/worklists', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        code: z.string().trim().min(2).max(64),
        title: z.string().trim().min(2).max(240),
        worklistType: WorklistTypeEnum.optional(),
        projectId: z.string().uuid().nullable().optional(),
        activityId: z.string().uuid().nullable().optional(),
        equipmentId: z.string().uuid().nullable().optional(),
        analyticalMethodId: z.string().uuid().nullable().optional(),
        analyticalRunId: z.string().uuid().nullable().optional(),
        plateRows: z.number().int().min(1).max(32).nullable().optional(),
        plateCols: z.number().int().min(1).max(32).nullable().optional(),
        assignedTo: z.string().uuid().nullable().optional(),
        notes: z.string().max(4000).nullable().optional(),
      }),
      request.body
    );
    const worklist = await createWorklist(deps.pool, extractActor(request), body);
    return reply.code(201).send({ worklist });
  });

  app.patch('/worklists/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        title: z.string().trim().min(2).max(240).optional(),
        status: WorklistStatusEnum.optional(),
        projectId: z.string().uuid().nullable().optional(),
        activityId: z.string().uuid().nullable().optional(),
        equipmentId: z.string().uuid().nullable().optional(),
        analyticalMethodId: z.string().uuid().nullable().optional(),
        analyticalRunId: z.string().uuid().nullable().optional(),
        assignedTo: z.string().uuid().nullable().optional(),
        notes: z.string().max(4000).nullable().optional(),
        signature: InlineSignatureSchema,
      }),
      request.body
    );
    const worklist = await updateWorklist(deps.pool, extractActor(request), id, body);
    return { worklist };
  });

  app.post('/worklists/:id/items/bulk', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        autoAssignPlate: z.boolean().optional(),
        items: z
          .array(
            z.object({
              sampleId: z.string().uuid().nullable().optional(),
              wellRole: WellRoleEnum.optional(),
              plateRow: z.number().int().min(1).max(32).nullable().optional(),
              plateCol: z.number().int().min(1).max(32).nullable().optional(),
              plateLabel: z.string().trim().max(16).nullable().optional(),
              analyteName: z.string().trim().max(160).nullable().optional(),
              expectedValue: z.number().finite().nullable().optional(),
              measuredValue: z.number().finite().nullable().optional(),
              unitId: z.string().uuid().nullable().optional(),
              unitText: z.string().trim().max(64).nullable().optional(),
              notes: z.string().max(2000).nullable().optional(),
            })
          )
          .min(1)
          .max(400),
      }),
      request.body
    );
    const result = await bulkAddWorklistItems(deps.pool, extractActor(request), id, body);
    return reply.code(201).send(result);
  });

  app.patch('/worklists/:id/items/bulk-results', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        items: z
          .array(
            z.object({
              itemId: z.string().uuid().optional(),
              plateLabel: z.string().trim().max(16).optional(),
              plateRow: z.number().int().min(1).max(32).optional(),
              plateCol: z.number().int().min(1).max(32).optional(),
              measuredValue: z.number().finite().nullable().optional(),
              expectedValue: z.number().finite().nullable().optional(),
              analyteName: z.string().trim().max(160).nullable().optional(),
              unitId: z.string().uuid().nullable().optional(),
              unitText: z.string().trim().max(64).nullable().optional(),
              status: WorklistItemStatusEnum.optional(),
              qcFlag: WorklistQcFlagEnum.optional(),
              wellRole: WellRoleEnum.optional(),
              sampleId: z.string().uuid().nullable().optional(),
              notes: z.string().max(2000).nullable().optional(),
            })
          )
          .min(1)
          .max(400),
      }),
      request.body
    );
    return bulkUpdateWorklistItemResults(deps.pool, extractActor(request), id, body.items);
  });

  app.delete('/worklists/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const query = parseOrThrow(
      z.object({
        force: z.enum(['true', 'false']).optional(),
      }),
      request.query
    );
    return deleteWorklist(deps.pool, extractActor(request), id, {
      force: query.force === 'true',
    });
  });

  app.delete('/worklists/:id/items/:itemId', { preHandler: [requireAuth] }, async (request) => {
    const { id, itemId } = parseOrThrow(ItemParams, request.params);
    return deleteWorklistItem(deps.pool, extractActor(request), id, itemId);
  });

  app.post('/worklists/:id/commit-to-run', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        analyticalRunId: z.string().uuid().nullable().optional(),
        analyticalMethodId: z.string().uuid().nullable().optional(),
        unitId: z.string().uuid().nullable().optional(),
        includeStatuses: z.array(WorklistItemStatusEnum).optional(),
        approveResults: z.boolean().optional(),
        signature: InlineSignatureSchema,
      }),
      request.body ?? {}
    );
    return commitWorklistToRun(deps.pool, extractActor(request), id, body);
  });

  app.post('/worklists/:id/commit-to-dataset', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        datasetId: z.string().uuid('Geçerli bir veri seti UUID belirtilmelidir.'),
        variableId: z.string().uuid().nullable().optional(),
        autoCreateVariable: z.boolean().optional(),
        includeStatuses: z.array(WorklistItemStatusEnum).optional(),
        approveWorklist: z.boolean().optional(),
        signature: InlineSignatureSchema,
      }),
      request.body
    );
    return commitWorklistToDataset(deps.pool, extractActor(request), id, body);
  });
}

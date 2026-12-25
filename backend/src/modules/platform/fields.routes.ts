import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  archiveFieldDefinition,
  createFieldDefinition,
  getEntityFieldValues,
  listFieldDefinitions,
  saveEntityFieldValues,
  updateFieldDefinition,
} from './fields.service.js';

function getActor(request: FastifyRequest): AdminActor {
  const session = request.sessionContext;
  if (!session) {
    throw new AppError(401, 'UNAUTHORIZED', 'Aktif laboratuvar oturumu gerekli.');
  }
  return {
    userId: session.user.id,
    labId: session.activeLab.id,
    role: session.activeLab.role,
    sessionTokenHash: session.tokenHash,
  };
}

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new AppError(400, 'VALIDATION_ERROR', firstIssue?.message ?? 'Geçersiz istek verisi.');
  }
  return parsed.data;
}

const EntityTypeEnum = z.enum(['sample', 'experiment', 'plant_material', 'dataset']);
const DataTypeEnum = z.enum([
  'text',
  'integer',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'enum',
  'multi_select',
]);

export async function registerFieldRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/platform/fields', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const query = parseOrThrow(
      z.object({
        entityType: EntityTypeEnum.optional(),
        includeInactive: z.coerce.boolean().optional(),
      }),
      request.query
    );
    const fields = await listFieldDefinitions(deps.pool, actor, query);
    return { fields };
  });

  app.post('/platform/fields', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        entityType: EntityTypeEnum,
        fieldKey: z.string().trim().regex(/^[a-z][a-z0-9_]{1,63}$/),
        displayName: z.string().trim().min(1).max(120),
        description: z.string().trim().max(500).optional(),
        dataType: DataTypeEnum,
        isRequired: z.boolean().optional(),
        sortOrder: z.number().int().min(0).max(10000).optional(),
        validationRules: z.record(z.string(), z.unknown()).optional(),
        unitDimensionId: z.string().uuid().nullable().optional(),
        defaultUnitId: z.string().uuid().nullable().optional(),
        allowedValues: z.array(z.string().trim().min(1).max(120)).nullable().optional(),
      }),
      request.body
    );
    const field = await createFieldDefinition(deps.pool, actor, body);
    return reply.code(201).send({ field });
  });

  app.patch('/platform/fields/:id', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const body = parseOrThrow(
      z.object({
        displayName: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(500).optional(),
        isRequired: z.boolean().optional(),
        sortOrder: z.number().int().min(0).max(10000).optional(),
        validationRules: z.record(z.string(), z.unknown()).optional(),
        allowedValues: z.array(z.string().trim().min(1).max(120)).nullable().optional(),
        unitDimensionId: z.string().uuid().nullable().optional(),
        defaultUnitId: z.string().uuid().nullable().optional(),
        expectedVersion: z.number().int().min(1).optional(),
      }),
      request.body
    );
    const field = await updateFieldDefinition(deps.pool, actor, id, body);
    return { field };
  });

  app.post('/platform/fields/:id/archive', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const field = await archiveFieldDefinition(deps.pool, actor, id);
    return { field };
  });

  app.get('/platform/entity-fields/:entityType/:entityId', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const params = parseOrThrow(
      z.object({ entityType: EntityTypeEnum, entityId: z.string().uuid() }),
      request.params
    );
    const values = await getEntityFieldValues(deps.pool, actor, params.entityType, params.entityId);
    return { values };
  });

  app.put('/platform/entity-fields/:entityType/:entityId', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const params = parseOrThrow(
      z.object({ entityType: EntityTypeEnum, entityId: z.string().uuid() }),
      request.params
    );
    const body = parseOrThrow(
      z.object({
        values: z.array(
          z.object({
            fieldDefinitionId: z.string().uuid(),
            value: z.unknown(),
            unitId: z.string().uuid().nullable().optional(),
          })
        ),
      }),
      request.body
    );
    const values = await saveEntityFieldValues(
      deps.pool,
      actor,
      params.entityType,
      params.entityId,
      body.values
    );
    return { values };
  });
}

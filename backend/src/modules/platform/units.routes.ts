import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  convertUnitValue,
  createLabUnitDefinition,
  createLabUnitDimension,
  deactivateLabUnitDefinition,
  listUnitDefinitions,
  listUnitDimensions,
} from './units.service.js';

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

export async function registerUnitRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/platform/unit-dimensions', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const dimensions = await listUnitDimensions(deps.pool, actor);
    return { dimensions };
  });

  app.post('/platform/unit-dimensions', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        dimensionKey: z.string().trim().regex(/^[a-z0-9_]{2,64}$/),
        displayName: z.string().trim().min(1).max(120),
        description: z.string().trim().max(500).optional(),
        baseUnitKey: z.string().trim().regex(/^[a-zA-Z0-9_]{1,64}$/),
      }),
      request.body
    );
    const dimension = await createLabUnitDimension(deps.pool, actor, body);
    return reply.code(201).send({ dimension });
  });

  app.get('/platform/units', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const query = parseOrThrow(
      z.object({
        dimensionId: z.string().uuid().optional(),
        dimensionKey: z.string().trim().optional(),
        search: z.string().trim().max(80).optional(),
        includeInactive: z.coerce.boolean().optional(),
      }),
      request.query
    );
    const units = await listUnitDefinitions(deps.pool, actor, query);
    return { units };
  });

  app.post('/platform/units', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        dimensionId: z.string().uuid(),
        unitKey: z.string().trim().regex(/^[a-zA-Z0-9_]{1,64}$/),
        displayName: z.string().trim().min(1).max(120),
        symbol: z.string().trim().min(1).max(32),
        conversionFactor: z.union([z.number().positive(), z.string().regex(/^\d+(\.\d+)?$/)]),
        conversionOffset: z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)]).optional(),
        isBaseUnit: z.boolean().optional(),
        precision: z.number().int().min(0).max(12).optional(),
      }),
      request.body
    );
    const unit = await createLabUnitDefinition(deps.pool, actor, body);
    return reply.code(201).send({ unit });
  });

  app.patch('/platform/units/:id/deactivate', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const unit = await deactivateLabUnitDefinition(deps.pool, actor, id);
    return { unit };
  });

  app.post('/platform/units/convert', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const body = parseOrThrow(
      z.object({
        value: z.union([z.number().finite(), z.string().trim().regex(/^-?\d+(\.\d+)?$/)]),
        fromUnitId: z.string().uuid(),
        toUnitId: z.string().uuid(),
      }),
      request.body
    );
    return convertUnitValue(deps.pool, actor, body);
  });
}

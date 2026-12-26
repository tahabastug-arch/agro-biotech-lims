import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  getUnifiedNotificationCenter,
  markAllUnifiedNotificationsRead,
  markUnifiedNotificationRead,
} from './notifications.service.js';
import type { NotificationActor } from './notifications.types.js';

const CategoryEnum = z.enum([
  'inventory',
  'equipment',
  'plant_storage',
  'quality',
  'admin',
  'system',
]);

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): NotificationActor {
  const auth = request.sessionContext!;
  return {
    sessionTokenHash: auth.tokenHash,
    userId: auth.user.id,
    labId: auth.activeLab.id,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerNotificationRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/notifications/center', { preHandler: [requireAuth] }, async (request) => {
    const query = parseOrThrow(
      z.object({
        category: CategoryEnum.optional(),
        unreadOnly: z
          .enum(['true', 'false'])
          .transform((v) => v === 'true')
          .optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
      request.query
    );
    return getUnifiedNotificationCenter(deps.pool, extractActor(request), query);
  });

  app.post('/notifications/read-all', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(
      z.object({
        category: CategoryEnum.optional(),
      }).optional(),
      request.body ?? {}
    );
    return markAllUnifiedNotificationsRead(deps.pool, extractActor(request), body?.category);
  });

  app.post('/notifications/:id/read', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().min(1).max(240) }), request.params);
    return markUnifiedNotificationRead(deps.pool, extractActor(request), id);
  });
}

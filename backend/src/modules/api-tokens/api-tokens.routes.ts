import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  createAuthorizedApiToken,
  listAuthorizedApiTokens,
  revokeAuthorizedApiToken,
} from './api-tokens.service.js';
import { API_TOKEN_SCOPE_CATALOG } from './api-tokens.types.js';

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError(400, 'INVALID_INPUT', issue?.message || 'Geçersiz istek verisi.');
  }
  return parsed.data;
}

function extractActor(request: FastifyRequest): AdminActor {
  const auth = request.sessionContext;
  if (!auth) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum gerekli.');
  return {
    userId: auth.user.id,
    labId: auth.activeLab.id,
    role: auth.activeLab.role,
    sessionTokenHash: auth.tokenHash,
    ipAddress: request.ip || null,
  };
}

const CreateApiTokenBodySchema = z.object({
  name: z.string().trim().min(2, 'Anahtar adı en az 2 karakter olmalıdır.').max(120),
  scopes: z.array(z.string().trim().min(2)).min(1, 'En az bir kapsam (scope) seçilmelidir.').max(50),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

export async function registerApiTokenRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/api-tokens', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedApiTokens(deps.pool, extractActor(request));
    return {
      items,
      availableScopes: API_TOKEN_SCOPE_CATALOG,
    };
  });

  app.post('/api-tokens', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateApiTokenBodySchema, request.body);
    const result = await createAuthorizedApiToken(deps.pool, extractActor(request), body);
    return reply.code(201).send(result);
  });

  app.post('/api-tokens/:id/revoke', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const token = await revokeAuthorizedApiToken(deps.pool, extractActor(request), id);
    return { token };
  });
}

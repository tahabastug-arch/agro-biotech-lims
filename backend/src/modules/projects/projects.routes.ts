import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import { listAuthorizedProjects } from './projects.service.js';

const ProjectsQuerySchema = z.object({
  status: z
    .enum(['planning', 'active', 'on_hold', 'completed', 'archived'])
    .optional(),
  search: z.string().max(120).optional(),
});

export async function registerProjectRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;
  const requireAuth = createRequireAuthPreHandler(pool, config);

  app.get('/projects', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedQuery = ProjectsQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedQuery.error.issues[0]?.message ?? 'Geçersiz sorgu parametreleri.'
      );
    }

    const projects = await listAuthorizedProjects(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      status: parsedQuery.data.status,
      search: parsedQuery.data.search,
    });

    return reply.code(200).send({
      lab: sessionContext.activeLab,
      count: projects.length,
      projects,
    });
  });
}

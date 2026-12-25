import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  downloadAuthorizedArtifact,
  getAuthorizedAnalysisById,
  listAuthorizedAnalyses,
} from './analyses.service.js';

const UuidParamSchema = z.object({
  id: z.string().uuid('Geçerli bir UUID kimliği belirtilmelidir.'),
});

const ArtifactParamSchema = z.object({
  id: z.string().uuid(),
  artifactId: z.string().uuid(),
});

const ListAnalysesQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  projectId: z.string().uuid().optional(),
  experimentId: z.string().uuid().optional(),
  datasetId: z.string().uuid().optional(),
  status: z.enum(['draft', 'ready', 'running', 'completed', 'failed', 'archived']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Geçersiz istek verisi.'
    );
  }
  return parsed.data;
}

function throwRRuntimeRemoved(): never {
  throw new AppError(
    410,
    'R_RUNTIME_REMOVED',
    'Gömülü R istatistiksel analiz motoru kaldırılmıştır. Geçmiş kayıtlar salt-okunur olarak erişilebilir.'
  );
}

export async function registerAnalysisRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  // Read-only access to historical analysis records (provenance & QMS)
  app.get('/analyses', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const query = parseOrThrow(ListAnalysesQuerySchema, request.query);
    const result = await listAuthorizedAnalyses(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...query,
    });
    return { lab: auth.activeLab, ...result };
  });

  app.get('/analyses/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const analysis = await getAuthorizedAnalysisById(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      analysisId: id,
    });
    return { lab: auth.activeLab, analysis };
  });

  app.get('/analyses/:id/artifacts/:artifactId/download', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id, artifactId } = parseOrThrow(ArtifactParamSchema, request.params);
    const artifact = await downloadAuthorizedArtifact(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      analysisId: id,
      artifactId,
    });
    const safeFileName = artifact.fileName.replace(/[^A-Za-z0-9._-]/g, '_');
    return reply
      .header('Content-Type', artifact.mimeType)
      .header('Content-Disposition', `attachment; filename="${safeFileName}"`)
      .send(artifact.bytes);
  });

  // Explicitly retire R creation / execution / script generation endpoints with 410 Gone
  app.post('/analyses', { preHandler: [requireAuth] }, async () => {
    throwRRuntimeRemoved();
  });

  app.post('/analyses/:id/run', { preHandler: [requireAuth] }, async () => {
    throwRRuntimeRemoved();
  });

  app.post('/analyses/:id/script', { preHandler: [requireAuth] }, async () => {
    throwRRuntimeRemoved();
  });
}

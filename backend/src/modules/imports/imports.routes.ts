import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import { getBulkCsvTemplate, importEntitiesFromCsv } from './imports.service.js';
import type { BulkImportActor } from './imports.types.js';

const EntityParamSchema = z.object({
  entity: z.enum(['samples', 'inventory_items', 'plant_materials', 'equipment']),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): BulkImportActor {
  const auth = request.sessionContext!;
  return {
    sessionTokenHash: auth.tokenHash,
    userId: auth.user.id,
    labId: auth.activeLab.id,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerImportRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/imports/:entity/template.csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const { entity } = parseOrThrow(EntityParamSchema, request.params);
    const tpl = getBulkCsvTemplate(entity);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${tpl.fileName}"`)
      .send(tpl.csv);
  });

  app.post('/imports/:entity/csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const { entity } = parseOrThrow(EntityParamSchema, request.params);
    const query = parseOrThrow(
      z.object({
        dryRun: z
          .union([z.boolean(), z.enum(['true', 'false'])])
          .transform((v) => v === true || v === 'true')
          .optional(),
      }),
      request.query
    );
    const body = parseOrThrow(
      z.object({
        csvContent: z.string().min(1, 'CSV içeriği boş olamaz.'),
        delimiter: z.enum([',', ';']).nullable().optional(),
        dryRun: z.boolean().optional(),
      }),
      request.body
    );

    const dryRun = body.dryRun ?? query.dryRun ?? false;
    const result = await importEntitiesFromCsv(deps.pool, extractActor(request), entity, {
      csvContent: body.csvContent,
      delimiter: body.delimiter ?? null,
      dryRun,
    });

    return reply.code(dryRun ? 200 : result.errorCount > 0 ? 400 : 201).send(result);
  });
}

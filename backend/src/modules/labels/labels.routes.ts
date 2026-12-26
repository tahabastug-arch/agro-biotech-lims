import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  createLabelTemplate,
  listLabelTemplates,
  renderLabels,
  resolveScanCode,
  updateLabelTemplate,
} from './labels.service.js';
import type { LabelActor } from './labels.types.js';

const TargetTypeEnum = z.enum([
  'sample',
  'inventory_lot',
  'in_vitro_culture',
  'equipment',
  'storage_container',
]);
const FormatEnum = z.enum(['pdf_a4', 'zpl']);
const BarcodeTypeEnum = z.enum(['code128', 'qr', 'datamatrix']);
const UuidParam = z.object({ id: z.string().uuid('Geçerli bir UUID belirtilmelidir.') });

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): LabelActor {
  const auth = request.sessionContext!;
  return {
    sessionTokenHash: auth.tokenHash,
    userId: auth.user.id,
    labId: auth.activeLab.id,
    labCode: auth.activeLab.code,
    labName: auth.activeLab.name,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerLabelRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/labels/templates', { preHandler: [requireAuth] }, async (request) => {
    const query = parseOrThrow(
      z.object({
        targetType: TargetTypeEnum.optional(),
        format: FormatEnum.optional(),
      }),
      request.query
    );
    const templates = await listLabelTemplates(deps.pool, extractActor(request), query);
    return { templates };
  });

  app.post('/labels/templates', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        code: z.string().trim().min(2).max(64),
        name: z.string().trim().min(2).max(200),
        targetType: TargetTypeEnum,
        format: FormatEnum,
        barcodeType: BarcodeTypeEnum.default('code128'),
        widthMm: z.coerce.number().min(10).max(210),
        heightMm: z.coerce.number().min(8).max(297),
        columnsPerRow: z.coerce.number().int().min(1).max(10).optional(),
        layoutConfig: z.record(z.string(), z.unknown()).optional(),
        isDefault: z.boolean().optional(),
      }),
      request.body
    );
    const template = await createLabelTemplate(deps.pool, extractActor(request), body);
    return reply.code(201).send({ template });
  });

  app.patch('/labels/templates/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        name: z.string().trim().min(2).max(200).optional(),
        barcodeType: BarcodeTypeEnum.optional(),
        widthMm: z.coerce.number().min(10).max(210).optional(),
        heightMm: z.coerce.number().min(8).max(297).optional(),
        columnsPerRow: z.coerce.number().int().min(1).max(10).optional(),
        layoutConfig: z.record(z.string(), z.unknown()).optional(),
        isDefault: z.boolean().optional(),
        isActive: z.boolean().optional(),
      }),
      request.body
    );
    const template = await updateLabelTemplate(deps.pool, extractActor(request), id, body);
    return { template };
  });

  app.post('/labels/render', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        targetType: TargetTypeEnum,
        entityIds: z.array(z.string().uuid()).min(1).max(200),
        templateId: z.string().uuid().nullable().optional(),
        format: FormatEnum.optional(),
        barcodeType: BarcodeTypeEnum.optional(),
        widthMm: z.coerce.number().min(10).max(210).optional(),
        heightMm: z.coerce.number().min(8).max(297).optional(),
        columnsPerRow: z.coerce.number().int().min(1).max(10).optional(),
        copies: z.coerce.number().int().min(1).max(20).optional(),
        thermalPage: z.boolean().optional(),
        dpi: z.coerce.number().int().min(150).max(600).optional(),
      }),
      request.body
    );
    const rendered = await renderLabels(deps.pool, extractActor(request), body);
    return reply
      .header('Content-Type', rendered.contentType)
      .header('Content-Disposition', `attachment; filename="${rendered.fileName}"`)
      .header('X-Label-Count', String(rendered.labelCount))
      .send(rendered.payload);
  });

  app.get('/scan/resolve', { preHandler: [requireAuth] }, async (request) => {
    const { code } = parseOrThrow(
      z.object({
        code: z.string().trim().min(1, 'Taranacak kod girilmelidir.').max(240),
      }),
      request.query
    );
    return resolveScanCode(deps.pool, extractActor(request), code);
  });
}

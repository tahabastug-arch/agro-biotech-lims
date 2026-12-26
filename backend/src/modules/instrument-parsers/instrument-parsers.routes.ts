import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  commitInstrumentImport,
  createParserProfile,
  listBuiltInPresets,
  listInstrumentImportLogs,
  listParserProfiles,
  previewInstrumentImport,
  updateParserProfile,
} from './instrument-parsers.service.js';
import type { InstrumentParserActor } from './instrument-parsers.types.js';

const InstrumentTypeEnum = z.enum([
  'qpcr',
  'spectrophotometer',
  'plate_reader',
  'hplc_gc',
  'balance',
  'general',
]);
const ParserFormatEnum = z.enum(['delimited_table', 'matrix_96', 'key_value_txt', 'json_path']);
const DelimiterEnum = z.enum([',', ';', '\t', 'auto']);
const TargetTypeEnum = z.enum(['worklist', 'dataset', 'analytical_run']);

const ValueTransformSchema = z
  .object({
    decimalSeparator: z.enum(['.', ',', 'auto']).optional(),
    multiplier: z.number().finite().optional(),
    offset: z.number().finite().optional(),
    roundDecimals: z.number().int().min(0).max(10).optional(),
    defaultAnalyte: z.string().trim().max(160).optional(),
    defaultUnit: z.string().trim().max(64).optional(),
    recordsPath: z.string().trim().max(200).optional(),
  })
  .optional();

const InlineProfileConfigSchema = z
  .object({
    format: ParserFormatEnum,
    delimiter: DelimiterEnum.optional(),
    skipRows: z.number().int().min(0).max(500).optional(),
    headerRowIndex: z.number().int().min(0).max(500).optional(),
    sampleCodeColumn: z.string().max(120).nullable().optional(),
    valueColumn: z.string().max(120).nullable().optional(),
    analyteColumn: z.string().max(120).nullable().optional(),
    unitColumn: z.string().max(120).nullable().optional(),
    wellColumn: z.string().max(120).nullable().optional(),
    columnMap: z.record(z.string(), z.string()).optional(),
    valueTransform: ValueTransformSchema,
  })
  .nullable()
  .optional();

const UuidParam = z.object({ id: z.string().uuid('Geçerli bir şablon UUID belirtilmelidir.') });

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): InstrumentParserActor {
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

export async function registerInstrumentParserRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/instrument-parsers/presets', { preHandler: [requireAuth] }, async () => {
    return { presets: listBuiltInPresets() };
  });

  app.get('/instrument-parsers/profiles', { preHandler: [requireAuth] }, async (request) => {
    const query = parseOrThrow(
      z.object({
        activeOnly: z
          .union([z.boolean(), z.enum(['true', 'false'])])
          .transform((v) => v === true || v === 'true')
          .optional(),
        instrumentType: InstrumentTypeEnum.optional(),
      }),
      request.query
    );
    const profiles = await listParserProfiles(deps.pool, extractActor(request), query);
    return { profiles };
  });

  app.post('/instrument-parsers/profiles', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        code: z.string().trim().min(2).max(64),
        name: z.string().trim().min(2).max(200),
        instrumentType: InstrumentTypeEnum.optional(),
        equipmentId: z.string().uuid().nullable().optional(),
        analyticalMethodId: z.string().uuid().nullable().optional(),
        format: ParserFormatEnum,
        delimiter: DelimiterEnum.optional(),
        skipRows: z.number().int().min(0).max(500).optional(),
        headerRowIndex: z.number().int().min(0).max(500).optional(),
        sampleCodeColumn: z.string().max(120).nullable().optional(),
        valueColumn: z.string().max(120).nullable().optional(),
        analyteColumn: z.string().max(120).nullable().optional(),
        unitColumn: z.string().max(120).nullable().optional(),
        wellColumn: z.string().max(120).nullable().optional(),
        columnMap: z.record(z.string(), z.string()).optional(),
        valueTransform: ValueTransformSchema,
        isActive: z.boolean().optional(),
      }),
      request.body
    );
    const profile = await createParserProfile(deps.pool, extractActor(request), body);
    return reply.code(201).send({ profile });
  });

  app.patch('/instrument-parsers/profiles/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        name: z.string().trim().min(2).max(200).optional(),
        instrumentType: InstrumentTypeEnum.optional(),
        equipmentId: z.string().uuid().nullable().optional(),
        analyticalMethodId: z.string().uuid().nullable().optional(),
        format: ParserFormatEnum.optional(),
        delimiter: DelimiterEnum.optional(),
        skipRows: z.number().int().min(0).max(500).optional(),
        headerRowIndex: z.number().int().min(0).max(500).optional(),
        sampleCodeColumn: z.string().max(120).nullable().optional(),
        valueColumn: z.string().max(120).nullable().optional(),
        analyteColumn: z.string().max(120).nullable().optional(),
        unitColumn: z.string().max(120).nullable().optional(),
        wellColumn: z.string().max(120).nullable().optional(),
        columnMap: z.record(z.string(), z.string()).optional(),
        valueTransform: ValueTransformSchema,
        isActive: z.boolean().optional(),
      }),
      request.body
    );
    const profile = await updateParserProfile(deps.pool, extractActor(request), id, body);
    return { profile };
  });

  app.get('/instrument-parsers/logs', { preHandler: [requireAuth] }, async (request) => {
    const query = parseOrThrow(
      z.object({
        targetType: TargetTypeEnum.optional(),
        targetId: z.string().uuid().optional(),
      }),
      request.query
    );
    const logs = await listInstrumentImportLogs(deps.pool, extractActor(request), query);
    return { logs };
  });

  app.post('/instrument-parsers/preview', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(
      z.object({
        profileId: z.string().uuid().nullable().optional(),
        presetCode: z.string().trim().max(64).nullable().optional(),
        profileConfig: InlineProfileConfigSchema,
        fileName: z.string().trim().max(260).optional(),
        rawContent: z.string().min(1, 'Cihaz dosya içeriği boş olamaz.'),
        targetType: TargetTypeEnum.nullable().optional(),
        targetId: z.string().uuid().nullable().optional(),
      }),
      request.body
    );
    return previewInstrumentImport(deps.pool, extractActor(request), body);
  });

  app.post('/instrument-parsers/import', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        profileId: z.string().uuid().nullable().optional(),
        presetCode: z.string().trim().max(64).nullable().optional(),
        profileConfig: InlineProfileConfigSchema,
        targetType: TargetTypeEnum,
        targetId: z.string().uuid('Geçerli bir hedef kayıt UUID belirtilmelidir.'),
        fileName: z.string().trim().min(1).max(260),
        rawContent: z.string().min(1, 'Cihaz dosya içeriği boş olamaz.'),
        variableId: z.string().uuid().nullable().optional(),
        unitId: z.string().uuid().nullable().optional(),
        createMissingWorklistItems: z.boolean().optional(),
      }),
      request.body
    );
    const result = await commitInstrumentImport(deps.pool, extractActor(request), body);
    return reply.code(201).send(result);
  });
}

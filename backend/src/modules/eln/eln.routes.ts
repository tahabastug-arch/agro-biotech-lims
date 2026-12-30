import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import { generateElnEntryPdf } from '../pdf/report-exports.service.js';
import { resolveRequestLocale } from '../shared/locale.js';
import {
  archiveAuthorizedElnEntry,
  createAuthorizedElnEntry,
  createAuthorizedProtocol,
  createElnCorrectionEntry,
  createProtocolVersion,
  deleteAuthorizedElnEntry,
  deleteAuthorizedProtocol,
  finalizeAuthorizedElnEntry,
  getAuthorizedElnEntryById,
  getAuthorizedProtocolById,
  listAuthorizedElnEntries,
  listAuthorizedProtocols,
  listProtocolVersions,
  reopenAuthorizedElnEntry,
  updateAuthorizedElnEntry,
  updateAuthorizedProtocol,
} from './eln.service.js';

const UuidParamSchema = z.object({
  id: z.string().uuid('Geçerli bir UUID kimliği belirtilmelidir.'),
});

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG formatında olmalıdır.');

const IsoTimestampSchema = z
  .string()
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Geçerli bir tarih/saat (ISO-8601) girilmelidir.');

const ProtocolStatusSchema = z.enum(['draft', 'active', 'archived']);

const ProtocolStepSchema = z.object({
  stepNumber: z.coerce.number().int().min(1).max(500),
  title: z.string().trim().min(1).max(200),
  instruction: z.string().trim().min(1).max(4000),
  durationMinutes: z.coerce.number().min(0).max(100000).nullable().optional(),
  temperatureC: z.coerce.number().min(-273).max(2000).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const ProtocolMaterialSchema = z.object({
  name: z.string().trim().min(1).max(200),
  quantity: z.string().trim().max(64).nullable().optional(),
  unit: z.string().trim().max(64).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

const ProtocolChemicalSchema = z.object({
  name: z.string().trim().min(1).max(200),
  concentration: z.string().trim().max(120).nullable().optional(),
  volume: z.string().trim().max(120).nullable().optional(),
  supplier: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

const ProtocolEquipmentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  settings: z.string().trim().max(240).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

const JsonRecordSchema = z.record(z.string(), z.unknown()).refine(
  (obj) => Object.keys(obj).length <= 64,
  'Parametre nesnesi en fazla 64 anahtar içerebilir.'
);

const ProtocolsQuerySchema = z.object({
  search: z.string().trim().max(160).optional(),
  category: z.string().trim().toLowerCase().max(64).optional(),
  status: ProtocolStatusSchema.optional(),
  sortBy: z.enum(['createdAt', 'updatedAt', 'protocolCode', 'title']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const ProtocolVersionsQuerySchema = z.object({
  protocolId: z.string().uuid().optional(),
  search: z.string().trim().max(160).optional(),
  category: z.string().trim().toLowerCase().max(64).optional(),
  status: ProtocolStatusSchema.optional(),
});

const CreateProtocolVersionPayloadSchema = z.object({
  changeSummary: z.string().trim().max(1000).nullable().optional(),
  steps: z.array(ProtocolStepSchema).max(200).optional(),
  materials: z.array(ProtocolMaterialSchema).max(200).optional(),
  chemicals: z.array(ProtocolChemicalSchema).max(200).optional(),
  equipment: z.array(ProtocolEquipmentSchema).max(200).optional(),
  parameters: JsonRecordSchema.optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  activateProtocol: z.boolean().optional(),
});

const CreateProtocolBodySchema = z.object({
  protocolCode: z
    .string()
    .trim()
    .min(2, 'Protokol kodu en az 2 karakter olmalıdır.')
    .max(64)
    .regex(/^[A-Za-z0-9._/-]{2,64}$/, 'Protokol kodu yalnızca harf, rakam ve (-, _, ., /) içerebilir.'),
  title: z.string().trim().min(2, 'Protokol adı en az 2 karakter olmalıdır.').max(240),
  description: z.string().trim().max(2000).nullable().optional(),
  purpose: z.string().trim().max(2000).nullable().optional(),
  category: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{2,64}$/, 'Geçerli bir protokol kategorisi belirtilmelidir.'),
  organismOrMaterial: z.string().trim().max(200).nullable().optional(),
  status: z.enum(['draft', 'active']).optional(),
  initialVersion: CreateProtocolVersionPayloadSchema.omit({ activateProtocol: true }).optional(),
});

const UpdateProtocolBodySchema = z
  .object({
    title: z.string().trim().min(2).max(240).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    purpose: z.string().trim().max(2000).nullable().optional(),
    category: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,64}$/).optional(),
    organismOrMaterial: z.string().trim().max(200).nullable().optional(),
    status: ProtocolStatusSchema.optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: 'Güncelleme için en az bir alan gönderilmelidir.',
  });

const ElnEntryTypeSchema = z.enum([
  'experiment_prep',
  'materials_methods',
  'procedure_log',
  'observation',
  'measurement',
  'result',
  'protocol_deviation',
  'general_note',
]);

const ElnEntryStatusSchema = z.enum(['draft', 'finalized', 'archived']);

const ElnMeasurementSchema = z.object({
  parameterName: z.string().trim().min(1, 'Ölçüm parametresi adı zorunludur.').max(160),
  value: z.string().trim().min(1, 'Ölçüm değeri zorunludur.').max(160),
  unit: z.string().trim().max(64).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

const ElnEntriesQuerySchema = z
  .object({
    search: z.string().trim().max(160).optional(),
    experimentId: z.string().uuid().optional(),
    sampleId: z.string().uuid().optional(),
    entryType: ElnEntryTypeSchema.optional(),
    status: ElnEntryStatusSchema.optional(),
    createdByUserId: z.string().uuid().optional(),
    dateFrom: IsoDateSchema.optional(),
    dateTo: IsoDateSchema.optional(),
    sortBy: z.enum(['recordedAt', 'createdAt', 'updatedAt', 'entryCode', 'title']).optional(),
    sortOrder: z.enum(['asc', 'desc']).optional(),
    page: z.coerce.number().int().min(1).max(10000).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).optional(),
  })
  .refine((q) => !q.dateFrom || !q.dateTo || q.dateFrom <= q.dateTo, {
    message: 'Başlangıç tarihi bitiş tarihinden sonra olamaz.',
  });

const CreateElnEntryBodySchema = z.object({
  experimentId: z.string().uuid('Her defter kaydı geçerli bir deneye (UUID) bağlı olmalıdır.'),
  entryCode: z
    .string()
    .trim()
    .min(2, 'Kayıt kodu en az 2 karakter olmalıdır.')
    .max(64)
    .regex(/^[A-Za-z0-9._/-]{2,64}$/, 'Kayıt kodu yalnızca harf, rakam ve (-, _, ., /) içerebilir.'),
  title: z.string().trim().min(2, 'Kayıt başlığı en az 2 karakter olmalıdır.').max(240),
  entryType: ElnEntryTypeSchema,
  content: z.string().trim().max(20000),
  recordedAt: IsoTimestampSchema.optional(),
  protocolId: z.string().uuid().nullable().optional(),
  protocolVersionId: z.string().uuid().nullable().optional(),
  materialsAndEquipment: z.string().trim().max(4000).nullable().optional(),
  observationsAndResults: z.string().trim().max(8000).nullable().optional(),
  measurements: z.array(ElnMeasurementSchema).max(100).optional(),
  tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
  sampleIds: z.array(z.string().uuid()).max(100).optional(),
  finalizeImmediately: z.boolean().optional(),
});

const UpdateElnEntryBodySchema = z
  .object({
    title: z.string().trim().min(2).max(240).optional(),
    entryType: ElnEntryTypeSchema.optional(),
    content: z.string().trim().max(20000).optional(),
    recordedAt: IsoTimestampSchema.optional(),
    protocolId: z.string().uuid().nullable().optional(),
    protocolVersionId: z.string().uuid().nullable().optional(),
    materialsAndEquipment: z.string().trim().max(4000).nullable().optional(),
    observationsAndResults: z.string().trim().max(8000).nullable().optional(),
    measurements: z.array(ElnMeasurementSchema).max(100).optional(),
    tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
    sampleIds: z.array(z.string().uuid()).max(100).optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: 'Güncelleme için en az bir alan gönderilmelidir.',
  });

const CreateCorrectionBodySchema = z.object({
  entryCode: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9._/-]{2,64}$/),
  title: z.string().trim().min(2).max(240),
  entryType: ElnEntryTypeSchema.optional(),
  content: z.string().trim().max(20000),
  recordedAt: IsoTimestampSchema.optional(),
  correctionReason: z.string().trim().min(3, 'Düzeltme gerekçesi en az 3 karakter olmalıdır.').max(1000),
  materialsAndEquipment: z.string().trim().max(4000).nullable().optional(),
  observationsAndResults: z.string().trim().max(8000).nullable().optional(),
  measurements: z.array(ElnMeasurementSchema).max(100).optional(),
  tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
  sampleIds: z.array(z.string().uuid()).max(100).optional(),
  finalizeImmediately: z.boolean().optional(),
});

const ArchiveElnEntryBodySchema = z
  .object({
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .optional();

export async function registerElnRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;
  const requireAuth = createRequireAuthPreHandler(pool, config);

  // ---------------- Protocols ----------------

  app.get('/protocols', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const parsed = ProtocolsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Geçersiz protokol sorgusu.');
    }

    const result = await listAuthorizedProtocols(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      ...parsed.data,
    });

    return reply.code(200).send({
      lab: session.activeLab,
      items: result.items,
      pagination: result.pagination,
    });
  });

  app.get('/protocols/versions', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const parsed = ProtocolVersionsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Geçersiz sürüm sorgusu.');
    }

    const items = await listProtocolVersions(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      ...parsed.data,
    });

    return reply.code(200).send({ lab: session.activeLab, items });
  });

  app.get('/protocols/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', paramsParsed.error.issues[0]?.message ?? 'Geçersiz protokol kimliği.');
    }

    const protocol = await getAuthorizedProtocolById(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      protocolId: paramsParsed.data.id,
    });

    return reply.code(200).send({ lab: session.activeLab, protocol });
  });

  app.post('/protocols', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const bodyParsed = CreateProtocolBodySchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', bodyParsed.error.issues[0]?.message ?? 'Geçersiz protokol verisi.');
    }

    const protocol = await createAuthorizedProtocol(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      input: bodyParsed.data,
    });

    return reply.code(201).send({ protocol });
  });

  app.patch('/protocols/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz protokol kimliği.');
    }

    const bodyParsed = UpdateProtocolBodySchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', bodyParsed.error.issues[0]?.message ?? 'Geçersiz protokol güncellemesi.');
    }

    const protocol = await updateAuthorizedProtocol(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      protocolId: paramsParsed.data.id,
      input: bodyParsed.data,
    });

    return reply.code(200).send({ protocol });
  });

  app.post('/protocols/:id/versions', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz protokol kimliği.');
    }

    const bodyParsed = CreateProtocolVersionPayloadSchema.safeParse(request.body ?? {});
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', bodyParsed.error.issues[0]?.message ?? 'Geçersiz sürüm verisi.');
    }

    const protocol = await createProtocolVersion(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      protocolId: paramsParsed.data.id,
      input: bodyParsed.data,
    });

    return reply.code(201).send({ protocol });
  });

  // ---------------- ELN Entries ----------------

  app.get('/eln/entries', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const parsed = ElnEntriesQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Geçersiz defter sorgusu.');
    }

    const result = await listAuthorizedElnEntries(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      ...parsed.data,
    });

    return reply.code(200).send({
      lab: session.activeLab,
      items: result.items,
      pagination: result.pagination,
      labMembers: result.labMembers,
    });
  });

  app.get('/eln/entries/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }

    const entry = await getAuthorizedElnEntryById(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      entryId: paramsParsed.data.id,
    });

    return reply.code(200).send({ lab: session.activeLab, entry });
  });

  app.post('/eln/entries', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const bodyParsed = CreateElnEntryBodySchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', bodyParsed.error.issues[0]?.message ?? 'Geçersiz defter kaydı verisi.');
    }

    const entry = await createAuthorizedElnEntry(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      input: bodyParsed.data,
    });

    return reply.code(201).send({ entry });
  });

  app.patch('/eln/entries/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }

    const bodyParsed = UpdateElnEntryBodySchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', bodyParsed.error.issues[0]?.message ?? 'Geçersiz güncelleme verisi.');
    }

    const entry = await updateAuthorizedElnEntry(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      entryId: paramsParsed.data.id,
      input: bodyParsed.data,
    });

    return reply.code(200).send({ entry });
  });

  app.get('/eln/entries/:id/export.pdf', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }
    const locale = resolveRequestLocale(request);
    const pdf = await generateElnEntryPdf(
      pool,
      {
        sessionTokenHash: session.tokenHash,
        userId: session.user.id,
        userFullName: session.user.fullName,
        labId: session.activeLab.id,
        labCode: session.activeLab.code,
        labName: session.activeLab.name,
        labDepartment: session.activeLab.department,
        role: session.activeLab.role,
        ipAddress: request.ip,
      },
      paramsParsed.data.id,
      locale
    );
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${pdf.fileName}"`)
      .header('X-Content-SHA256', pdf.contentSha256)
      .send(pdf.buffer);
  });

  app.post('/eln/entries/:id/finalize', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }

    const bodyParsed = z
      .object({
        signature: z
          .object({
            password: z.string().min(1).max(256),
            reason: z.string().trim().max(1000).nullable().optional(),
            meaning: z.enum(['authored', 'reviewed', 'approved', 'verified']).optional(),
          })
          .optional(),
      })
      .optional()
      .safeParse(request.body ?? undefined);
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz elektronik imza verisi.');
    }

    const entry = await finalizeAuthorizedElnEntry(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      userEmail: session.user.email,
      userFullName: session.user.fullName,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      entryId: paramsParsed.data.id,
      signature: bodyParsed.data?.signature ?? null,
    });

    return reply.code(200).send({ entry });
  });

  app.post('/eln/entries/:id/corrections', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }

    const bodyParsed = CreateCorrectionBodySchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', bodyParsed.error.issues[0]?.message ?? 'Geçersiz düzeltme verisi.');
    }

    const entry = await createElnCorrectionEntry(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      targetEntryId: paramsParsed.data.id,
      input: bodyParsed.data,
    });

    return reply.code(201).send({ entry });
  });

  app.post('/eln/entries/:id/archive', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }

    const bodyParsed = ArchiveElnEntryBodySchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz arşivleme verisi.');
    }

    const entry = await archiveAuthorizedElnEntry(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      entryId: paramsParsed.data.id,
      reason: bodyParsed.data?.reason ?? null,
    });

    return reply.code(200).send({ entry });
  });

  app.post('/eln/entries/:id/reopen', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }

    const entry = await reopenAuthorizedElnEntry(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      entryId: paramsParsed.data.id,
    });

    return reply.code(200).send({ entry });
  });

  app.delete('/eln/entries/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz defter kaydı kimliği.');
    }

    const queryParsed = z
      .object({ force: z.enum(['true', 'false']).optional() })
      .safeParse(request.query);
    const force = queryParsed.success && queryParsed.data.force === 'true';

    const result = await deleteAuthorizedElnEntry(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      entryId: paramsParsed.data.id,
      force,
    });

    return reply.code(200).send(result);
  });

  app.delete('/protocols/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.sessionContext;
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');

    const paramsParsed = UuidParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz protokol kimliği.');
    }

    const queryParsed = z
      .object({ force: z.enum(['true', 'false']).optional() })
      .safeParse(request.query);
    const force = queryParsed.success && queryParsed.data.force === 'true';

    const result = await deleteAuthorizedProtocol(pool, {
      sessionTokenHash: session.tokenHash,
      userId: session.user.id,
      labId: session.activeLab.id,
      userRole: session.activeLab.role,
      ipAddress: request.ip,
      protocolId: paramsParsed.data.id,
      force,
    });

    return reply.code(200).send(result);
  });
}

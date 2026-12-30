import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  aliquotAuthorizedSample,
  createAuthorizedSampleRelationship,
  getAuthorizedSampleLineage,
  poolAuthorizedSamples,
} from './sample-lineage.service.js';
import {
  archiveAuthorizedSample,
  createAuthorizedSample,
  deleteAuthorizedSample,
  getAuthorizedSampleById,
  listAuthorizedSamples,
  unarchiveAuthorizedSample,
  updateAuthorizedSample,
} from './samples.service.js';

const IsoDateStringSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG (YYYY-MM-DD) biçiminde olmalıdır.')
  .refine((val) => !Number.isNaN(Date.parse(`${val}T00:00:00Z`)), {
    message: 'Geçerli bir takvim tarihi giriniz.',
  });

const SampleMetadataSchema = z
  .record(
    z
      .string()
      .trim()
      .min(1, 'Metadata anahtarı boş olamaz.')
      .max(64, 'Metadata anahtarı en fazla 64 karakter olabilir.'),
    z.union([
      z.string().max(500, 'Metadata metin değeri en fazla 500 karakter olabilir.'),
      z.number().finite(),
      z.boolean(),
      z.null(),
    ])
  )
  .refine((obj) => Object.keys(obj).length <= 32, {
    message: 'Metadata en fazla 32 ek alan içerebilir.',
  });

const SampleIdParamsSchema = z.object({
  id: z.string().uuid('Geçerli bir numune kimliği (UUID) belirtilmelidir.'),
});

const SamplesQuerySchema = z
  .object({
    search: z.string().trim().max(120).optional(),
    sampleType: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{2,64}$/, 'Geçersiz numune türü filtresi.')
      .optional(),
    status: z
      .enum([
        'registered',
        'in_analysis',
        'stored',
        'depleted',
        'contaminated',
        'archived',
      ])
      .optional(),
    projectId: z
      .union([
        z.literal('unassigned'),
        z.string().uuid('Geçerli bir proje kimliği (UUID) belirtilmelidir.'),
      ])
      .optional(),
    collectedFrom: IsoDateStringSchema.optional(),
    collectedTo: IsoDateStringSchema.optional(),
    sortBy: z
      .enum([
        'createdAt',
        'updatedAt',
        'sampleCode',
        'name',
        'collectionDate',
        'status',
      ])
      .optional(),
    sortOrder: z.enum(['asc', 'desc']).optional(),
    page: z.coerce.number().int().min(1).max(10000).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).optional(),
  })
  .refine(
    (q) =>
      !q.collectedFrom ||
      !q.collectedTo ||
      q.collectedFrom <= q.collectedTo,
    {
      message: 'Başlangıç toplanma tarihi bitiş tarihinden sonra olamaz.',
    }
  );

const ActiveSampleStatusSchema = z.enum([
  'registered',
  'in_analysis',
  'stored',
  'depleted',
  'contaminated',
]);

const CreateSampleBodySchema = z.object({
  sampleCode: z
    .string()
    .trim()
    .min(2, 'Numune kodu en az 2 karakter olmalıdır.')
    .max(64, 'Numune kodu en fazla 64 karakter olabilir.')
    .regex(
      /^[A-Za-z0-9._/-]{2,64}$/,
      'Numune kodu yalnızca harf, rakam ve (-, _, ., /) karakterlerini içerebilir.'
    ),
  name: z
    .string()
    .trim()
    .min(2, 'Numune adı en az 2 karakter olmalıdır.')
    .max(200, 'Numune adı en fazla 200 karakter olabilir.'),
  sampleType: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9_]{2,64}$/,
      'Numune türü geçerli bir tanımlayıcı (örn. plant_tissue, seed, dna_extract) olmalıdır.'
    ),
  projectId: z
    .string()
    .uuid('Geçerli bir proje kimliği (UUID) belirtilmelidir.')
    .nullable()
    .optional(),
  source: z
    .string()
    .trim()
    .max(240, 'Numune kaynağı en fazla 240 karakter olabilir.')
    .nullable()
    .optional(),
  organismSpecies: z
    .string()
    .trim()
    .max(160, 'Organizma / bitki türü en fazla 160 karakter olabilir.')
    .nullable()
    .optional(),
  genotypeCultivar: z
    .string()
    .trim()
    .max(160, 'Genotip / çeşit bilgisi en fazla 160 karakter olabilir.')
    .nullable()
    .optional(),
  materialType: z
    .string()
    .trim()
    .max(160, 'Doku / materyal tipi en fazla 160 karakter olabilir.')
    .nullable()
    .optional(),
  collectionDate: IsoDateStringSchema.nullable().optional(),
  responsibleResearcherId: z
    .string()
    .uuid('Geçerli bir sorumlu araştırmacı kimliği (UUID) belirtilmelidir.')
    .optional(),
  status: ActiveSampleStatusSchema.optional(),
  storageCondition: z
    .string()
    .trim()
    .max(160, 'Saklama koşulu en fazla 160 karakter olabilir.')
    .nullable()
    .optional(),
  storageLocation: z
    .string()
    .trim()
    .max(200, 'Saklama yeri en fazla 200 karakter olabilir.')
    .nullable()
    .optional(),
  quantity: z.coerce.number().min(0, 'Miktar negatif olamaz.').max(1_000_000_000).nullable().optional(),
  unitId: z.string().uuid('Geçerli bir birim kimliği (UUID) belirtilmelidir.').nullable().optional(),
  parentSampleId: z.string().uuid('Geçerli bir ana numune kimliği (UUID) belirtilmelidir.').nullable().optional(),
  description: z
    .string()
    .trim()
    .max(2000, 'Açıklama en fazla 2000 karakter olabilir.')
    .nullable()
    .optional(),
  notes: z
    .string()
    .trim()
    .max(4000, 'Notlar en fazla 4000 karakter olabilir.')
    .nullable()
    .optional(),
  metadata: SampleMetadataSchema.optional(),
});

const UpdateSampleBodySchema = CreateSampleBodySchema.partial().refine(
  (body) => Object.values(body).some((val) => val !== undefined),
  {
    message: 'Güncelleme için en az bir alan gönderilmelidir.',
  }
);

const ArchiveSampleBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500, 'Arşivleme gerekçesi en fazla 500 karakter olabilir.')
      .nullable()
      .optional(),
  })
  .optional();

const AliquotSampleBodySchema = z.object({
  count: z.coerce.number().int().min(1, 'En az 1 alikot üretilmelidir.').max(96, 'Tek seferde en fazla 96 alikot üretilebilir.'),
  relationshipType: z.enum(['aliquot', 'dilution', 'extract', 'split']).optional(),
  codePrefix: z.string().trim().min(2).max(56).optional(),
  namePrefix: z.string().trim().min(2).max(180).optional(),
  sampleType: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{2,64}$/)
    .optional(),
  quantityPerAliquot: z.coerce.number().min(0).max(1_000_000_000).nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  deductFromParent: z.boolean().optional(),
  ratioOrVolume: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  storageCondition: z.string().trim().max(160).nullable().optional(),
  storageLocation: z.string().trim().max(200).nullable().optional(),
  status: ActiveSampleStatusSchema.optional(),
  responsibleResearcherId: z.string().uuid().optional(),
  autoPlaceContainerId: z.string().uuid().nullable().optional(),
  startRowIndex: z.coerce.number().int().min(1).max(32).optional(),
  startColIndex: z.coerce.number().int().min(1).max(32).optional(),
  fillOrder: z.enum(['row_major', 'col_major']).optional(),
});

const PoolSamplesBodySchema = z.object({
  sourceSampleIds: z
    .array(z.string().uuid('Geçerli bir kaynak numune UUID belirtilmelidir.'))
    .min(2, 'Havuzlama için en az 2 kaynak numune seçilmelidir.')
    .max(96),
  sampleCode: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9._/-]{2,64}$/),
  name: z.string().trim().min(2).max(200),
  sampleType: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{2,64}$/)
    .optional(),
  projectId: z.string().uuid().nullable().optional(),
  quantity: z.coerce.number().min(0).max(1_000_000_000).nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  ratioOrVolume: z.string().trim().max(120).nullable().optional(),
  sourceContributions: z.record(z.string().uuid(), z.string().trim().max(120)).optional(),
  storageCondition: z.string().trim().max(160).nullable().optional(),
  storageLocation: z.string().trim().max(200).nullable().optional(),
  status: ActiveSampleStatusSchema.optional(),
  responsibleResearcherId: z.string().uuid().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  autoPlaceContainerId: z.string().uuid().nullable().optional(),
  rowIndex: z.coerce.number().int().min(1).max(32).optional(),
  colIndex: z.coerce.number().int().min(1).max(32).optional(),
});

const LineageQuerySchema = z.object({
  maxDepth: z.coerce.number().int().min(1).max(10).optional(),
});

const CreateRelationshipBodySchema = z.object({
  childSampleId: z.string().uuid('Geçerli bir alt numune kimliği (UUID) belirtilmelidir.'),
  relationshipType: z.enum(['aliquot', 'dilution', 'extract', 'pool_input', 'split']),
  ratioOrVolume: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export async function registerSampleRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;
  const requireAuth = createRequireAuthPreHandler(pool, config);

  app.get('/samples', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsed = SamplesQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Geçersiz numune sorgu parametreleri.'
      );
    }

    const result = await listAuthorizedSamples(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      search: parsed.data.search,
      sampleType: parsed.data.sampleType,
      status: parsed.data.status,
      projectId: parsed.data.projectId,
      collectedFrom: parsed.data.collectedFrom,
      collectedTo: parsed.data.collectedTo,
      sortBy: parsed.data.sortBy,
      sortOrder: parsed.data.sortOrder,
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
    });

    return reply.code(200).send({
      lab: sessionContext.activeLab,
      items: result.items,
      pagination: result.pagination,
      labMembers: result.labMembers,
    });
  });

  app.get('/samples/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedParams = SampleIdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedParams.error.issues[0]?.message ?? 'Geçersiz numune kimliği.'
      );
    }

    const sample = await getAuthorizedSampleById(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      sampleId: parsedParams.data.id,
    });

    return reply.code(200).send({ sample });
  });

  app.post('/samples', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedBody = CreateSampleBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz numune oluşturma verisi.'
      );
    }

    const sample = await createAuthorizedSample(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userRole: sessionContext.activeLab.role,
      ipAddress: request.ip,
      input: parsedBody.data,
    });

    return reply.code(201).send({ sample });
  });

  const handleUpdateSample = async (
    request: FastifyRequest,
    reply: FastifyReply
  ) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedParams = SampleIdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedParams.error.issues[0]?.message ?? 'Geçersiz numune kimliği.'
      );
    }

    const parsedBody = UpdateSampleBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz numune güncelleme verisi.'
      );
    }

    const sample = await updateAuthorizedSample(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userRole: sessionContext.activeLab.role,
      sampleId: parsedParams.data.id,
      ipAddress: request.ip,
      input: parsedBody.data,
    });

    return reply.code(200).send({ sample });
  };

  app.patch('/samples/:id', { preHandler: [requireAuth] }, handleUpdateSample);
  app.put('/samples/:id', { preHandler: [requireAuth] }, handleUpdateSample);

  app.post(
    '/samples/:id/archive',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = SampleIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz numune kimliği.'
        );
      }

      const parsedBody = ArchiveSampleBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz numune arşivleme verisi.'
        );
      }

      const sample = await archiveAuthorizedSample(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        sampleId: parsedParams.data.id,
        reason: parsedBody.data?.reason ?? null,
        ipAddress: request.ip,
      });

      return reply.code(200).send({ sample });
    }
  );

  app.post('/samples/pool', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedBody = PoolSamplesBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz havuzlama (pool) verisi.'
      );
    }

    const result = await poolAuthorizedSamples(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userRole: sessionContext.activeLab.role,
      ipAddress: request.ip,
      input: parsedBody.data,
    });

    return reply.code(201).send(result);
  });

  app.post(
    '/samples/:id/aliquot',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = SampleIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz numune kimliği.'
        );
      }

      const parsedBody = AliquotSampleBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz alikotlama verisi.'
        );
      }

      const result = await aliquotAuthorizedSample(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        sampleId: parsedParams.data.id,
        ipAddress: request.ip,
        input: parsedBody.data,
      });

      return reply.code(201).send(result);
    }
  );

  app.get(
    '/samples/:id/lineage',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = SampleIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz numune kimliği.'
        );
      }

      const parsedQuery = LineageQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedQuery.error.issues[0]?.message ?? 'Geçersiz soy ağacı sorgu parametresi.'
        );
      }

      const lineage = await getAuthorizedSampleLineage(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        sampleId: parsedParams.data.id,
        maxDepth: parsedQuery.data.maxDepth,
      });

      return reply.code(200).send(lineage);
    }
  );

  app.post(
    '/samples/:id/relationships',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = SampleIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz numune kimliği.'
        );
      }

      const parsedBody = CreateRelationshipBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz soy ağacı ilişkisi verisi.'
        );
      }

      const relationship = await createAuthorizedSampleRelationship(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        parentSampleId: parsedParams.data.id,
        ipAddress: request.ip,
        input: parsedBody.data,
      });

      return reply.code(201).send({ relationship });
    }
  );

  app.post(
    '/samples/:id/unarchive',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = SampleIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz numune kimliği.');
      }

      const sample = await unarchiveAuthorizedSample(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        sampleId: parsedParams.data.id,
        ipAddress: request.ip,
      });

      return reply.code(200).send({ sample });
    }
  );

  app.delete(
    '/samples/:id',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = SampleIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz numune kimliği.');
      }

      const parsedQuery = z
        .object({ force: z.enum(['true', 'false']).optional() })
        .safeParse(request.query);
      const force = parsedQuery.success && parsedQuery.data.force === 'true';

      const result = await deleteAuthorizedSample(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        sampleId: parsedParams.data.id,
        force,
        ipAddress: request.ip,
      });

      return reply.code(200).send(result);
    }
  );
}

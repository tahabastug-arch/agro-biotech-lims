import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  archiveAuthorizedExperiment,
  createAuthorizedExperiment,
  createExperimentGroup,
  createExperimentReplicate,
  deactivateExperimentGroup,
  generateReplicatesForGroup,
  getAuthorizedExperimentById,
  linkSampleToExperiment,
  listAuthorizedExperiments,
  unlinkSampleFromExperiment,
  updateAuthorizedExperiment,
  updateExperimentGroup,
  updateExperimentReplicate,
} from './experiments.service.js';

const IsoDateStringSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG (YYYY-MM-DD) biçiminde olmalıdır.')
  .refine((val) => !Number.isNaN(Date.parse(`${val}T00:00:00Z`)), {
    message: 'Geçerli bir takvim tarihi giriniz.',
  });

const JsonRecordSchema = z
  .record(
    z.string().trim().min(1).max(64),
    z.union([
      z.string().max(1000),
      z.number().finite(),
      z.boolean(),
      z.null(),
      z.array(z.union([z.string().max(200), z.number().finite(), z.boolean()])).max(50),
    ])
  )
  .refine((obj) => Object.keys(obj).length <= 32, {
    message: 'En fazla 32 ek alan içerebilir.',
  });

const ExperimentIdParamsSchema = z.object({
  id: z.string().uuid('Geçerli bir deney kimliği (UUID) belirtilmelidir.'),
});

const ExperimentGroupParamsSchema = z.object({
  id: z.string().uuid('Geçerli bir deney kimliği (UUID) belirtilmelidir.'),
  groupId: z.string().uuid('Geçerli bir deney grubu kimliği (UUID) belirtilmelidir.'),
});

const ExperimentReplicateParamsSchema = z.object({
  id: z.string().uuid('Geçerli bir deney kimliği (UUID) belirtilmelidir.'),
  replicateId: z.string().uuid('Geçerli bir tekerrür kimliği (UUID) belirtilmelidir.'),
});

const ExperimentSampleParamsSchema = z.object({
  id: z.string().uuid('Geçerli bir deney kimliği (UUID) belirtilmelidir.'),
  sampleId: z.string().uuid('Geçerli bir numune kimliği (UUID) belirtilmelidir.'),
});

const ExperimentsQuerySchema = z
  .object({
    search: z.string().trim().max(120).optional(),
    projectId: z
      .string()
      .uuid('Geçerli bir proje kimliği (UUID) belirtilmelidir.')
      .optional(),
    experimentType: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{2,64}$/, 'Geçersiz deney türü filtresi.')
      .optional(),
    designType: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{2,64}$/, 'Geçersiz deney tasarımı filtresi.')
      .optional(),
    status: z
      .enum(['planned', 'active', 'on_hold', 'completed', 'archived'])
      .optional(),
    dateFrom: IsoDateStringSchema.optional(),
    dateTo: IsoDateStringSchema.optional(),
    sortBy: z
      .enum([
        'createdAt',
        'updatedAt',
        'experimentCode',
        'title',
        'startDate',
        'endDate',
        'status',
      ])
      .optional(),
    sortOrder: z.enum(['asc', 'desc']).optional(),
    page: z.coerce.number().int().min(1).max(10000).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).optional(),
  })
  .refine(
    (q) => !q.dateFrom || !q.dateTo || q.dateFrom <= q.dateTo,
    {
      message: 'Başlangıç tarihi bitiş tarihinden sonra olamaz.',
    }
  );

const ActiveExperimentStatusSchema = z.enum([
  'planned',
  'active',
  'on_hold',
  'completed',
]);

const CreateExperimentBodySchema = z
  .object({
    experimentCode: z
      .string()
      .trim()
      .min(2, 'Deney kodu en az 2 karakter olmalıdır.')
      .max(64, 'Deney kodu en fazla 64 karakter olabilir.')
      .regex(
        /^[A-Za-z0-9._/-]{2,64}$/,
        'Deney kodu yalnızca harf, rakam ve (-, _, ., /) karakterlerini içerebilir.'
      ),
    title: z
      .string()
      .trim()
      .min(2, 'Deney adı en az 2 karakter olmalıdır.')
      .max(240, 'Deney adı en fazla 240 karakter olabilir.'),
    projectId: z
      .string()
      .uuid('Her deney geçerli bir araştırma projesine (UUID) bağlı olmalıdır.'),
    objective: z
      .string()
      .trim()
      .max(2000, 'Deney amacı en fazla 2000 karakter olabilir.')
      .nullable()
      .optional(),
    description: z
      .string()
      .trim()
      .max(4000, 'Deney açıklaması en fazla 4000 karakter olabilir.')
      .nullable()
      .optional(),
    leadResearcherId: z
      .string()
      .uuid('Geçerli bir deney sorumlusu kimliği (UUID) belirtilmelidir.')
      .optional(),
    experimentType: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        /^[a-z0-9_]{2,64}$/,
        'Deney tipi geçerli bir tanımlayıcı (örn. tissue_culture, stress_tolerance) olmalıdır.'
      ),
    designType: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        /^[a-z0-9_]{2,64}$/,
        'Deney tasarımı geçerli bir tanımlayıcı (örn. completely_randomized, randomized_complete_block, full_factorial) olmalıdır.'
      )
      .optional(),
    designConfig: JsonRecordSchema.optional(),
    organismSpecies: z.string().trim().max(160).nullable().optional(),
    genotypeCultivar: z.string().trim().max(160).nullable().optional(),
    experimentalMaterial: z.string().trim().max(200).nullable().optional(),
    experimentalUnit: z.string().trim().max(200).nullable().optional(),
    treatmentSummary: z.string().trim().max(1000).nullable().optional(),
    plannedReplicatesPerGroup: z.coerce
      .number()
      .int()
      .min(1, 'Tekerrür sayısı en az 1 olmalıdır.')
      .max(500, 'Tekerrür sayısı en fazla 500 olabilir.')
      .optional(),
    startDate: IsoDateStringSchema.nullable().optional(),
    endDate: IsoDateStringSchema.nullable().optional(),
    status: ActiveExperimentStatusSchema.optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
    metadata: JsonRecordSchema.optional(),
  })
  .refine(
    (b) => !b.startDate || !b.endDate || b.startDate <= b.endDate,
    {
      message: 'Deney başlangıç tarihi bitiş tarihinden sonra olamaz.',
    }
  );

const UpdateExperimentBodySchema = z
  .object({
    experimentCode: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[A-Za-z0-9._/-]{2,64}$/)
      .optional(),
    title: z.string().trim().min(2).max(240).optional(),
    objective: z.string().trim().max(2000).nullable().optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    leadResearcherId: z.string().uuid().optional(),
    experimentType: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{2,64}$/)
      .optional(),
    designType: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{2,64}$/)
      .optional(),
    designConfig: JsonRecordSchema.optional(),
    organismSpecies: z.string().trim().max(160).nullable().optional(),
    genotypeCultivar: z.string().trim().max(160).nullable().optional(),
    experimentalMaterial: z.string().trim().max(200).nullable().optional(),
    experimentalUnit: z.string().trim().max(200).nullable().optional(),
    treatmentSummary: z.string().trim().max(1000).nullable().optional(),
    plannedReplicatesPerGroup: z.coerce.number().int().min(1).max(500).optional(),
    startDate: IsoDateStringSchema.nullable().optional(),
    endDate: IsoDateStringSchema.nullable().optional(),
    status: ActiveExperimentStatusSchema.optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
    metadata: JsonRecordSchema.optional(),
  })
  .refine((body) => Object.values(body).some((val) => val !== undefined), {
    message: 'Güncelleme için en az bir alan gönderilmelidir.',
  });

const ArchiveExperimentBodySchema = z
  .object({
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .optional();

const GroupTypeSchema = z.enum([
  'control',
  'positive_control',
  'negative_control',
  'treatment',
]);

const CreateGroupBodySchema = z.object({
  groupCode: z
    .string()
    .trim()
    .min(1, 'Grup kodu boş olamaz.')
    .max(48)
    .regex(
      /^[A-Za-z0-9._/-]{1,48}$/,
      'Grup kodu yalnızca harf, rakam ve (-, _, ., /) karakterlerini içerebilir.'
    ),
  name: z
    .string()
    .trim()
    .min(2, 'Grup adı en az 2 karakter olmalıdır.')
    .max(160),
  groupType: GroupTypeSchema.default('treatment'),
  treatmentName: z
    .string()
    .trim()
    .min(1, 'Uygulama adı zorunludur.')
    .max(200),
  treatmentDose: z.coerce.number().min(0).max(1_000_000_000).nullable().optional(),
  treatmentUnit: z.string().trim().max(64).nullable().optional(),
  experimentalUnit: z.string().trim().max(200).nullable().optional(),
  replicateCount: z.coerce.number().int().min(1).max(500).optional(),
  blockLabel: z.string().trim().max(80).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  factors: JsonRecordSchema.optional(),
  displayOrder: z.coerce.number().int().min(1).max(10000).optional(),
  autoGenerateReplicates: z.boolean().optional(),
});

const UpdateGroupBodySchema = CreateGroupBodySchema.omit({
  autoGenerateReplicates: true,
})
  .partial()
  .refine((body) => Object.values(body).some((val) => val !== undefined), {
    message: 'Grup güncellemesi için en az bir alan gönderilmelidir.',
  });

const ReplicateStatusSchema = z.enum([
  'planned',
  'in_progress',
  'completed',
  'excluded',
]);

const CreateReplicateBodySchema = z.object({
  groupId: z.string().uuid('Geçerli bir grup kimliği (UUID) belirtilmelidir.'),
  replicateNumber: z.coerce.number().int().min(1).max(1000),
  replicateCode: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9._/-]{2,64}$/),
  experimentalUnitLabel: z.string().trim().max(200).nullable().optional(),
  blockNumber: z.coerce.number().int().min(1).max(500).nullable().optional(),
  sampleId: z.string().uuid().nullable().optional(),
  status: ReplicateStatusSchema.optional(),
  outcomeNotes: z.string().trim().max(2000).nullable().optional(),
  measurements: JsonRecordSchema.optional(),
});

const UpdateReplicateBodySchema = CreateReplicateBodySchema.omit({ groupId: true })
  .partial()
  .refine((body) => Object.values(body).some((val) => val !== undefined), {
    message: 'Tekerrür güncellemesi için en az bir alan gönderilmelidir.',
  });

const LinkSampleBodySchema = z.object({
  sampleId: z.string().uuid('Geçerli bir numune kimliği (UUID) belirtilmelidir.'),
  groupId: z.string().uuid().nullable().optional(),
  replicateId: z.string().uuid().nullable().optional(),
  usageRole: z
    .enum([
      'source_material',
      'input_material',
      'treatment_sample',
      'replicate_sample',
      'output_sample',
      'quality_control',
    ])
    .optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const UnlinkSampleBodySchema = z
  .object({
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .optional();

export async function registerExperimentRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;
  const requireAuth = createRequireAuthPreHandler(pool, config);

  app.get('/experiments', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsed = ExperimentsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Geçersiz deney sorgu parametreleri.'
      );
    }

    const result = await listAuthorizedExperiments(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      search: parsed.data.search,
      projectId: parsed.data.projectId,
      experimentType: parsed.data.experimentType,
      designType: parsed.data.designType,
      status: parsed.data.status,
      dateFrom: parsed.data.dateFrom,
      dateTo: parsed.data.dateTo,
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

  app.get('/experiments/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedParams = ExperimentIdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedParams.error.issues[0]?.message ?? 'Geçersiz deney kimliği.'
      );
    }

    const experiment = await getAuthorizedExperimentById(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      experimentId: parsedParams.data.id,
    });

    return reply.code(200).send({ experiment });
  });

  app.post('/experiments', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedBody = CreateExperimentBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz deney oluşturma verisi.'
      );
    }

    const experiment = await createAuthorizedExperiment(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userRole: sessionContext.activeLab.role,
      ipAddress: request.ip,
      input: parsedBody.data,
    });

    return reply.code(201).send({ experiment });
  });

  const handleUpdateExperiment = async (
    request: FastifyRequest,
    reply: FastifyReply
  ) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedParams = ExperimentIdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedParams.error.issues[0]?.message ?? 'Geçersiz deney kimliği.'
      );
    }

    const parsedBody = UpdateExperimentBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz deney güncelleme verisi.'
      );
    }

    const experiment = await updateAuthorizedExperiment(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userRole: sessionContext.activeLab.role,
      experimentId: parsedParams.data.id,
      ipAddress: request.ip,
      input: parsedBody.data,
    });

    return reply.code(200).send({ experiment });
  };

  app.patch('/experiments/:id', { preHandler: [requireAuth] }, handleUpdateExperiment);
  app.put('/experiments/:id', { preHandler: [requireAuth] }, handleUpdateExperiment);

  app.post(
    '/experiments/:id/archive',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz deney kimliği.'
        );
      }

      const parsedBody = ArchiveExperimentBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz arşivleme verisi.'
        );
      }

      const experiment = await archiveAuthorizedExperiment(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        reason: parsedBody.data?.reason ?? null,
        ipAddress: request.ip,
      });

      return reply.code(200).send({ experiment });
    }
  );

  // Experiment Groups
  app.post(
    '/experiments/:id/groups',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz deney kimliği.'
        );
      }

      const parsedBody = CreateGroupBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz deney grubu verisi.'
        );
      }

      const experiment = await createExperimentGroup(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        ipAddress: request.ip,
        input: parsedBody.data,
      });

      return reply.code(201).send({ experiment });
    }
  );

  app.patch(
    '/experiments/:id/groups/:groupId',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentGroupParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz grup kimliği.'
        );
      }

      const parsedBody = UpdateGroupBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz grup güncelleme verisi.'
        );
      }

      const experiment = await updateExperimentGroup(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        groupId: parsedParams.data.groupId,
        ipAddress: request.ip,
        input: parsedBody.data,
      });

      return reply.code(200).send({ experiment });
    }
  );

  app.delete(
    '/experiments/:id/groups/:groupId',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentGroupParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz grup kimliği.'
        );
      }

      const experiment = await deactivateExperimentGroup(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        groupId: parsedParams.data.groupId,
        ipAddress: request.ip,
      });

      return reply.code(200).send({ experiment });
    }
  );

  // Experiment Replicates
  app.post(
    '/experiments/:id/groups/:groupId/replicates/generate',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentGroupParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz grup kimliği.'
        );
      }

      const experiment = await generateReplicatesForGroup(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        groupId: parsedParams.data.groupId,
        ipAddress: request.ip,
      });

      return reply.code(200).send({ experiment });
    }
  );

  app.post(
    '/experiments/:id/replicates',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz deney kimliği.'
        );
      }

      const parsedBody = CreateReplicateBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz tekerrür verisi.'
        );
      }

      const experiment = await createExperimentReplicate(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        ipAddress: request.ip,
        input: parsedBody.data,
      });

      return reply.code(201).send({ experiment });
    }
  );

  app.patch(
    '/experiments/:id/replicates/:replicateId',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentReplicateParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz tekerrür kimliği.'
        );
      }

      const parsedBody = UpdateReplicateBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz tekerrür güncelleme verisi.'
        );
      }

      const experiment = await updateExperimentReplicate(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        replicateId: parsedParams.data.replicateId,
        ipAddress: request.ip,
        input: parsedBody.data,
      });

      return reply.code(200).send({ experiment });
    }
  );

  // Sample–Experiment Links
  app.post(
    '/experiments/:id/samples',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsedParams = ExperimentIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedParams.error.issues[0]?.message ?? 'Geçersiz deney kimliği.'
        );
      }

      const parsedBody = LinkSampleBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Geçersiz numune bağlama verisi.'
        );
      }

      const experiment = await linkSampleToExperiment(pool, {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        userRole: sessionContext.activeLab.role,
        experimentId: parsedParams.data.id,
        ipAddress: request.ip,
        input: parsedBody.data,
      });

      return reply.code(201).send({ experiment });
    }
  );

  const handleUnlinkSample = async (
    request: FastifyRequest,
    reply: FastifyReply
  ) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedParams = ExperimentSampleParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedParams.error.issues[0]?.message ?? 'Geçersiz deney/numune kimliği.'
      );
    }

    const parsedBody = UnlinkSampleBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz ilişki kaldırma verisi.'
      );
    }

    const experiment = await unlinkSampleFromExperiment(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userRole: sessionContext.activeLab.role,
      experimentId: parsedParams.data.id,
      sampleId: parsedParams.data.sampleId,
      reason: parsedBody.data?.reason ?? null,
      ipAddress: request.ip,
    });

    return reply.code(200).send({ experiment });
  };

  app.delete(
    '/experiments/:id/samples/:sampleId',
    { preHandler: [requireAuth] },
    handleUnlinkSample
  );
  app.post(
    '/experiments/:id/samples/:sampleId/unlink',
    { preHandler: [requireAuth] },
    handleUnlinkSample
  );
}

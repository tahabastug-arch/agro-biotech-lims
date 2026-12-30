import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  exportAuthorizedDatasetTidy,
  getAuthorizedDatasetSummary,
} from './datasets.summary.js';
import {
  archiveAuthorizedDataset,
  commitAuthorizedCsvImport,
  createAuthorizedDataset,
  createAuthorizedDerivedVariable,
  createAuthorizedObservation,
  createAuthorizedRevision,
  createAuthorizedVariable,
  deleteAuthorizedDataset,
  exportAuthorizedDataDictionaryCsv,
  exportAuthorizedDatasetCsv,
  finalizeAuthorizedDataset,
  getAuthorizedDatasetById,
  listAuthorizedDatasets,
  listAuthorizedObservations,
  previewAuthorizedCsvImport,
  reopenAuthorizedDataset,
  softArchiveAuthorizedObservation,
  softDeleteAuthorizedMeasurement,
  updateAuthorizedDataset,
  updateAuthorizedVariable,
  upsertAuthorizedMeasurements,
  validateAuthorizedDataset,
} from './datasets.service.js';

const UuidParamSchema = z.object({
  id: z.string().uuid('Geçerli bir UUID kimliği belirtilmelidir.'),
});

const VariableParamSchema = z.object({
  id: z.string().uuid(),
  variableId: z.string().uuid(),
});

const ObservationParamSchema = z.object({
  id: z.string().uuid(),
  observationId: z.string().uuid(),
});

const MeasurementParamSchema = z.object({
  id: z.string().uuid(),
  measurementId: z.string().uuid(),
});

const DatasetStatusSchema = z.enum(['draft', 'validated', 'finalized', 'archived']);
const DataTypeSchema = z.enum(['integer', 'decimal', 'text', 'boolean', 'date', 'categorical']);

const ListDatasetsQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  projectId: z.string().uuid().optional(),
  experimentId: z.string().uuid().optional(),
  sampleId: z.string().uuid().optional(),
  elnEntryId: z.string().uuid().optional(),
  status: DatasetStatusSchema.optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  sortBy: z.enum(['datasetCode', 'title', 'status', 'createdAt']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const CreateDatasetSchema = z.object({
  datasetCode: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(4000).nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  datasetType: z.string().trim().min(1).max(80),
  dataSource: z.enum(['manual', 'csv_import', 'system_integration']).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const UpdateDatasetSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  datasetType: z.string().trim().min(1).max(80).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const CreateVariableSchema = z.object({
  variableCode: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2000).nullable().optional(),
  dataType: DataTypeSchema,
  unit: z.string().trim().max(48).nullable().optional(),
  minValue: z.number().finite().nullable().optional(),
  maxValue: z.number().finite().nullable().optional(),
  allowedCategories: z.array(z.string().trim().min(1).max(120)).max(100).nullable().optional(),
  decimalPrecision: z.number().int().min(0).max(10).nullable().optional(),
  isRequired: z.boolean().optional(),
  measurementMethod: z.string().trim().max(500).nullable().optional(),
  protocolId: z.string().uuid().nullable().optional(),
  protocolReference: z.string().trim().max(240).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

const UpdateVariableSchema = z.object({
  name: z.string().trim().min(1).max(180).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  unit: z.string().trim().max(48).nullable().optional(),
  minValue: z.number().finite().nullable().optional(),
  maxValue: z.number().finite().nullable().optional(),
  allowedCategories: z.array(z.string().trim().min(1).max(120)).max(100).nullable().optional(),
  decimalPrecision: z.number().int().min(0).max(10).nullable().optional(),
  isRequired: z.boolean().optional(),
  measurementMethod: z.string().trim().max(500).nullable().optional(),
  protocolReference: z.string().trim().max(240).nullable().optional(),
});

const ListObservationsQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  experimentGroupId: z.string().uuid().optional(),
  sampleId: z.string().uuid().optional(),
  equipmentUsageLogId: z.string().uuid().optional(),
  elnEntryId: z.string().uuid().optional(),
  sortBy: z.enum(['observedAt', 'observationCode', 'createdAt']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

const CreateObservationSchema = z.object({
  observationCode: z.string().trim().max(64).nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  experimentGroupId: z.string().uuid().nullable().optional(),
  experimentReplicateId: z.string().uuid().nullable().optional(),
  sampleId: z.string().uuid().nullable().optional(),
  equipmentUsageLogId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  observedAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), 'Geçerli bir tarih/saat girilmelidir.')
    .optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  measurements: z
    .array(
      z.object({
        variableId: z.string().uuid(),
        value: z.unknown().optional(),
        isMissing: z.boolean().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
      })
    )
    .max(200)
    .optional(),
});

const BulkMeasurementsSchema = z.object({
  entries: z
    .array(
      z.object({
        observationId: z.string().uuid(),
        variableId: z.string().uuid(),
        value: z.unknown().optional(),
        isMissing: z.boolean().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
      })
    )
    .min(1)
    .max(1000),
});

const DerivedVariableSchema = z.object({
  variableCode: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2000).nullable().optional(),
  unit: z.string().trim().max(48).nullable().optional(),
  decimalPrecision: z.number().int().min(0).max(10).nullable().optional(),
  formula: z.object({
    operation: z.enum(['ratio', 'sum', 'avg', 'diff', 'product', 'percent', 'scale']),
    sourceVariableCodes: z.array(z.string().trim().min(1).max(64)).min(1).max(10),
    factor: z.number().finite().nullable().optional(),
    offset: z.number().finite().nullable().optional(),
    description: z.string().trim().min(1).max(500),
  }),
});

const CsvMappingItemSchema = z.object({
  csvColumn: z.string().min(1).max(180),
  targetType: z.enum(['variable', 'observationCode', 'observedAt', 'sampleCode', 'notes', 'ignore']),
  variableId: z.string().uuid().nullable().optional(),
  newVariable: z
    .object({
      variableCode: z.string().trim().min(1).max(64),
      name: z.string().trim().min(1).max(180),
      dataType: DataTypeSchema,
      unit: z.string().trim().max(48).nullable().optional(),
      minValue: z.number().finite().nullable().optional(),
      maxValue: z.number().finite().nullable().optional(),
      allowedCategories: z.array(z.string().trim().min(1).max(120)).max(100).nullable().optional(),
      decimalPrecision: z.number().int().min(0).max(10).nullable().optional(),
      isRequired: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});

const CsvPreviewSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  csvContent: z.string().min(1),
  delimiter: z.enum([',', ';']).nullable().optional(),
  decimalSeparator: z.enum(['.', ',']).nullable().optional(),
  mappings: z.array(CsvMappingItemSchema).optional(),
});

const CsvCommitSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  csvContent: z.string().min(1),
  delimiter: z.enum([',', ';']),
  decimalSeparator: z.enum(['.', ',']),
  mappings: z.array(CsvMappingItemSchema).min(1),
});

const RevisionCreateSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
});

const ExportQuerySchema = z.object({
  delimiter: z.enum([',', ';']).optional(),
  decimalSeparator: z.enum(['.', ',']).optional(),
});

const OptionalBoundSchema = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? undefined : v),
  z.coerce.number().finite().optional()
);

const SummaryQuerySchema = z.object({
  groupBy: z.string().trim().max(120).optional(),
  lowerBound: OptionalBoundSchema,
  upperBound: OptionalBoundSchema,
});

const TidyExportQuerySchema = z.object({
  format: z.enum(['csv', 'tsv', 'summary_csv']).optional(),
  delimiter: z.enum([',', ';']).optional(),
  groupBy: z.string().trim().max(120).optional(),
  lowerBound: OptionalBoundSchema,
  upperBound: OptionalBoundSchema,
});

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new AppError(400, 'VALIDATION_ERROR', first?.message ?? 'Geçersiz istek verisi.');
  }
  return parsed.data;
}

export async function registerDatasetRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/datasets', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const query = parseOrThrow(ListDatasetsQuerySchema, request.query);
    const result = await listAuthorizedDatasets(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      search: query.search,
      projectId: query.projectId,
      experimentId: query.experimentId,
      sampleId: query.sampleId,
      elnEntryId: query.elnEntryId,
      status: query.status,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
      page: query.page,
      pageSize: query.pageSize,
    });
    return { lab: auth.activeLab, ...result };
  });

  app.post('/datasets', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateDatasetSchema, request.body);
    const dataset = await createAuthorizedDataset(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      body
    );
    return reply.status(201).send({ dataset });
  });

  app.get('/datasets/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const dataset = await getAuthorizedDatasetById(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      datasetId: id,
    });
    return { dataset };
  });

  app.patch('/datasets/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateDatasetSchema, request.body);
    const dataset = await updateAuthorizedDataset(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body
    );
    return { dataset };
  });

  app.post('/datasets/:id/archive', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const dataset = await archiveAuthorizedDataset(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id
    );
    return { dataset };
  });

  app.post('/datasets/:id/reopen', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const dataset = await reopenAuthorizedDataset(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id
    );
    return { dataset };
  });

  app.delete('/datasets/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedDataset(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      { force }
    );
  });

  app.post('/datasets/:id/validate', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const report = await validateAuthorizedDataset(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      true
    );
    return { report };
  });

  app.post('/datasets/:id/finalize', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const result = await finalizeAuthorizedDataset(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id
    );
    return result;
  });

  app.post('/datasets/:id/revisions', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(RevisionCreateSchema, request.body);
    const dataset = await createAuthorizedRevision(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body.reason
    );
    return reply.status(201).send({ dataset });
  });

  app.post('/datasets/:id/variables', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateVariableSchema, request.body);
    const variable = await createAuthorizedVariable(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body
    );
    return reply.status(201).send({ variable });
  });

  app.patch('/datasets/:id/variables/:variableId', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id, variableId } = parseOrThrow(VariableParamSchema, request.params);
    const body = parseOrThrow(UpdateVariableSchema, request.body);
    const variable = await updateAuthorizedVariable(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      variableId,
      body
    );
    return { variable };
  });

  app.post('/datasets/:id/derived-variables', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(DerivedVariableSchema, request.body);
    const result = await createAuthorizedDerivedVariable(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body
    );
    return reply.status(201).send(result);
  });

  app.get('/datasets/:id/observations', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const query = parseOrThrow(ListObservationsQuerySchema, request.query);
    const result = await listAuthorizedObservations(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      datasetId: id,
      search: query.search,
      experimentGroupId: query.experimentGroupId,
      sampleId: query.sampleId,
      equipmentUsageLogId: query.equipmentUsageLogId,
      elnEntryId: query.elnEntryId,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
      page: query.page,
      pageSize: query.pageSize,
    });
    return { lab: auth.activeLab, ...result };
  });

  app.post('/datasets/:id/observations', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateObservationSchema, request.body);
    const observation = await createAuthorizedObservation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body
    );
    return reply.status(201).send({ observation });
  });

  app.post('/datasets/:id/observations/:observationId/archive', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id, observationId } = parseOrThrow(ObservationParamSchema, request.params);
    await softArchiveAuthorizedObservation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      observationId
    );
    return { archived: true };
  });

  app.post('/datasets/:id/measurements/bulk', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(BulkMeasurementsSchema, request.body);
    const result = await upsertAuthorizedMeasurements(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body.entries
    );
    return result;
  });

  app.delete('/datasets/:id/measurements/:measurementId', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id, measurementId } = parseOrThrow(MeasurementParamSchema, request.params);
    await softDeleteAuthorizedMeasurement(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      measurementId
    );
    return { deleted: true };
  });

  app.post('/datasets/:id/import/preview', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CsvPreviewSchema, request.body);
    const preview = await previewAuthorizedCsvImport(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body
    );
    return { preview };
  });

  app.post('/datasets/:id/import/commit', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CsvCommitSchema, request.body);
    const result = await commitAuthorizedCsvImport(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      body
    );
    return reply.status(201).send(result);
  });

  app.get('/datasets/:id/export/csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const query = parseOrThrow(ExportQuerySchema, request.query);
    const { fileName, csvContent } = await exportAuthorizedDatasetCsv(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      datasetId: id,
      delimiter: query.delimiter,
      decimalSeparator: query.decimalSeparator,
    });
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
      .send(csvContent);
  });

  app.get('/datasets/:id/export/dictionary', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const query = parseOrThrow(ExportQuerySchema, request.query);
    const { fileName, csvContent } = await exportAuthorizedDataDictionaryCsv(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      datasetId: id,
      delimiter: query.delimiter,
    });
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
      .send(csvContent);
  });

  app.get('/datasets/:id/summary', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const query = parseOrThrow(SummaryQuerySchema, request.query);
    const summary = await getAuthorizedDatasetSummary(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      datasetId: id,
      groupBy: query.groupBy,
      lowerBound: query.lowerBound,
      upperBound: query.upperBound,
    });
    return { lab: auth.activeLab, summary };
  });

  app.get('/datasets/:id/export-tidy', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const query = parseOrThrow(TidyExportQuerySchema, request.query);
    const { fileName, contentType, content } = await exportAuthorizedDatasetTidy(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      datasetId: id,
      format: query.format ?? 'csv',
      delimiter: query.delimiter,
      groupBy: query.groupBy,
      lowerBound: query.lowerBound,
      upperBound: query.upperBound,
    });
    const safeFileName = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
    return reply
      .header('Content-Type', contentType)
      .header('Content-Disposition', `attachment; filename="${safeFileName}"`)
      .send(content);
  });
}

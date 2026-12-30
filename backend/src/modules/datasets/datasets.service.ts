import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { assertEffectivePermission } from '../auth/permissions.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';

async function recordAuditLog(
  client: PoolClient,
  input: {
    labId: string;
    actorUserId: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    ipAddress?: string | null;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  await recordAuditEvent(client, {
    labId: input.labId,
    actorUserId: input.actorUserId,
    eventType: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    ipAddress: input.ipAddress ?? null,
    metadata: input.details ?? {},
  });
}
import { parseCsvContent, sanitizeCsvCell } from './datasets.csv.js';
import type {
  CsvColumnMappingInput,
  CsvImportPreviewResult,
  DatasetDataSource,
  DatasetDetailItem,
  DatasetImportBatchItem,
  DatasetMeasurementItem,
  DatasetObservationItem,
  DatasetRevisionItem,
  DatasetStatus,
  DatasetSummaryItem,
  DatasetValidationReport,
  DatasetVariableItem,
  DatasetWriteActorParams,
  DerivationFormulaSpec,
  MeasurementDataOrigin,
  ValidationIssueItem,
  VariableDataType,
} from './datasets.types.js';

const WRITE_ROLES = new Set<LabRole>([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
]);

const FINALIZE_ROLES = new Set<LabRole>([
  'lab_admin',
  'principal_investigator',
  'researcher',
]);

function assertCanWriteDataset(role: LabRole): void {
  if (!WRITE_ROLES.has(role)) {
    throw new AppError(
      403,
      'FORBIDDEN_DATASET_WRITE',
      'Bu rol bilimsel veri seti oluşturma veya düzenleme yetkisine sahip değildir.'
    );
  }
}

function assertCanFinalizeDataset(role: LabRole): void {
  if (!FINALIZE_ROLES.has(role)) {
    throw new AppError(
      403,
      'FORBIDDEN_DATASET_FINALIZE',
      'Veri setini kesinleştirme yetkisi yalnızca yönetici, PI veya araştırmacı rollerine aittir.'
    );
  }
}

function mapPgError(err: unknown): never {
  if (err && typeof err === 'object' && 'code' in err) {
    const pgErr = err as { code?: string; message?: string; constraint?: string };
    const msg = pgErr.message ?? '';
    if (msg.includes('FINALIZED_DATASET_IMMUTABLE') || msg.includes('DATASET_DELETE_NOT_ALLOWED')) {
      throw new AppError(
        409,
        'FINALIZED_DATASET_IMMUTABLE',
        'Kesinleştirilmiş veya arşivlenmiş veri setleri değiştirilemez. Lütfen yeni bir revizyon oluşturun.'
      );
    }
    if (
      msg.includes('INVALID_MEASUREMENT_TYPE') ||
      msg.includes('MEASUREMENT_OUT_OF_RANGE') ||
      msg.includes('INVALID_CATEGORICAL_VALUE')
    ) {
      throw new AppError(400, 'INVALID_MEASUREMENT_VALUE', msg);
    }
    if (pgErr.code === '23505') {
      if (msg.includes('uq_scientific_datasets_lab_code')) {
        throw new AppError(409, 'DUPLICATE_DATASET_CODE', 'Bu veri seti kodu laboratuvarda zaten kullanılıyor.');
      }
      if (msg.includes('uq_dataset_variables_ds_code')) {
        throw new AppError(409, 'DUPLICATE_VARIABLE_CODE', 'Bu değişken kodu veri setinde zaten tanımlı.');
      }
      if (msg.includes('uq_dataset_observations')) {
        throw new AppError(409, 'DUPLICATE_OBSERVATION', 'Aynı numune, tekerrür ve zaman için mükerrer gözlem kaydı oluşturulamaz.');
      }
      throw new AppError(409, 'CONFLICT', 'Yinelenen kayıt hatası.');
    }
    if (pgErr.code === '23503') {
      throw new AppError(
        400,
        'INVALID_REFERENCE',
        'Seçilen proje, deney, grup, tekerrür, numune, ELN veya cihaz kullanım kaydı geçerli değil ya da aynı laboratuvara/deneye ait değil.'
      );
    }
  }
  throw err;
}

const DATASET_SELECT_FIELDS = `
  d.id,
  d.lab_id AS "labId",
  d.dataset_code AS "datasetCode",
  d.title,
  d.description,
  d.project_id AS "projectId",
  p.code AS "projectCode",
  d.experiment_id AS "experimentId",
  e.experiment_code AS "experimentCode",
  e.title AS "experimentTitle",
  d.eln_entry_id AS "elnEntryId",
  eln.entry_code AS "elnEntryCode",
  d.dataset_type AS "datasetType",
  d.data_source AS "dataSource",
  d.status,
  d.tags,
  d.metadata,
  d.revision_number AS "revisionNumber",
  d.parent_dataset_id AS "parentDatasetId",
  d.root_dataset_id AS "rootDatasetId",
  d.revision_reason AS "revisionReason",
  d.finalized_at AS "finalizedAt",
  d.finalized_by_user_id AS "finalizedByUserId",
  fu.full_name AS "finalizedByName",
  d.archived_at AS "archivedAt",
  d.created_by_user_id AS "createdByUserId",
  cu.full_name AS "createdByName",
  d.created_at AS "createdAt",
  d.updated_at AS "updatedAt",
  (SELECT count(*)::int FROM public.dataset_variables dv WHERE dv.dataset_id = d.id) AS "variableCount",
  (SELECT count(*)::int FROM public.dataset_observations dobs WHERE dobs.dataset_id = d.id AND dobs.is_archived = false) AS "observationCount"
`;

async function fetchDatasetSummaryById(
  client: PoolClient,
  labId: string,
  datasetId: string
): Promise<DatasetSummaryItem | null> {
  const res = await client.query<DatasetSummaryItem>(
    `SELECT ${DATASET_SELECT_FIELDS}
     FROM public.scientific_datasets d
     JOIN public.users cu ON cu.id = d.created_by_user_id
     LEFT JOIN public.users fu ON fu.id = d.finalized_by_user_id
     LEFT JOIN public.projects p ON p.id = d.project_id
     LEFT JOIN public.experiments e ON e.id = d.experiment_id
     LEFT JOIN public.eln_entries eln ON eln.id = d.eln_entry_id
     WHERE d.id = $1 AND d.lab_id = $2`,
    [datasetId, labId]
  );
  return res.rows[0] ?? null;
}

async function fetchDatasetVariables(
  client: PoolClient,
  labId: string,
  datasetId: string
): Promise<DatasetVariableItem[]> {
  const res = await client.query<
    Omit<DatasetVariableItem, 'minValue' | 'maxValue'> & {
      minValue: string | null;
      maxValue: string | null;
    }
  >(
    `SELECT
       dv.id,
       dv.lab_id AS "labId",
       dv.dataset_id AS "datasetId",
       dv.variable_code AS "variableCode",
       dv.name,
       dv.description,
       dv.data_type AS "dataType",
       dv.unit,
       dv.min_value AS "minValue",
       dv.max_value AS "maxValue",
       dv.allowed_categories AS "allowedCategories",
       dv.decimal_precision AS "decimalPrecision",
       dv.is_required AS "isRequired",
       dv.measurement_method AS "measurementMethod",
       dv.protocol_id AS "protocolId",
       pr.protocol_code AS "protocolCode",
       dv.protocol_reference AS "protocolReference",
       dv.is_derived AS "isDerived",
       dv.derivation_formula AS "derivationFormula",
       dv.sort_order AS "sortOrder",
       dv.created_by_user_id AS "createdByUserId",
       u.full_name AS "createdByName",
       dv.created_at AS "createdAt",
       dv.updated_at AS "updatedAt"
     FROM public.dataset_variables dv
     JOIN public.users u ON u.id = dv.created_by_user_id
     LEFT JOIN public.protocols pr ON pr.id = dv.protocol_id
     WHERE dv.lab_id = $1 AND dv.dataset_id = $2
     ORDER BY dv.sort_order ASC, dv.created_at ASC`,
    [labId, datasetId]
  );
  return res.rows.map((r) => ({
    ...r,
    minValue: r.minValue !== null ? Number(r.minValue) : null,
    maxValue: r.maxValue !== null ? Number(r.maxValue) : null,
  }));
}

export async function listAuthorizedDatasets(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    search?: string;
    projectId?: string;
    experimentId?: string;
    sampleId?: string;
    elnEntryId?: string;
    status?: DatasetStatus;
    dateFrom?: string;
    dateTo?: string;
    sortBy?: 'datasetCode' | 'title' | 'status' | 'createdAt';
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }
): Promise<{
  items: DatasetSummaryItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions: string[] = ['d.lab_id = $1'];
      const values: unknown[] = [params.labId];

      if (params.search?.trim()) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(d.dataset_code ILIKE $${idx} OR d.title ILIKE $${idx} OR COALESCE(d.description, '') ILIKE $${idx})`
        );
      }
      if (params.projectId) {
        values.push(params.projectId);
        conditions.push(`d.project_id = $${values.length}`);
      }
      if (params.experimentId) {
        values.push(params.experimentId);
        conditions.push(`d.experiment_id = $${values.length}`);
      }
      if (params.elnEntryId) {
        values.push(params.elnEntryId);
        conditions.push(`d.eln_entry_id = $${values.length}`);
      }
      if (params.sampleId) {
        values.push(params.sampleId);
        conditions.push(
          `EXISTS (SELECT 1 FROM public.dataset_observations dobs WHERE dobs.dataset_id = d.id AND dobs.sample_id = $${values.length} AND dobs.is_archived = false)`
        );
      }
      if (params.status) {
        values.push(params.status);
        conditions.push(`d.status = $${values.length}`);
      }
      if (params.dateFrom) {
        values.push(params.dateFrom);
        conditions.push(`d.created_at::date >= $${values.length}::date`);
      }
      if (params.dateTo) {
        values.push(params.dateTo);
        conditions.push(`d.created_at::date <= $${values.length}::date`);
      }

      const whereSql = conditions.join(' AND ');
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM public.scientific_datasets d WHERE ${whereSql}`,
        values
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const sortColumnMap: Record<string, string> = {
        datasetCode: 'd.dataset_code',
        title: 'd.title',
        status: 'd.status',
        createdAt: 'd.created_at',
      };
      const orderCol = sortColumnMap[params.sortBy ?? 'createdAt'] ?? 'd.created_at';
      const orderDir = params.sortDir === 'asc' ? 'ASC' : 'DESC';

      const listRes = await client.query<DatasetSummaryItem>(
        `SELECT ${DATASET_SELECT_FIELDS}
         FROM public.scientific_datasets d
         JOIN public.users cu ON cu.id = d.created_by_user_id
         LEFT JOIN public.users fu ON fu.id = d.finalized_by_user_id
         LEFT JOIN public.projects p ON p.id = d.project_id
         LEFT JOIN public.experiments e ON e.id = d.experiment_id
         LEFT JOIN public.eln_entries eln ON eln.id = d.eln_entry_id
         WHERE ${whereSql}
         ORDER BY ${orderCol} ${orderDir}
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, offset]
      );

      return {
        items: listRes.rows,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
      };
    }
  );
}

export async function getAuthorizedDatasetById(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string; datasetId: string }
): Promise<DatasetDetailItem> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const summary = await fetchDatasetSummaryById(client, params.labId, params.datasetId);
      if (!summary) {
        throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
      }

      const variables = await fetchDatasetVariables(client, params.labId, params.datasetId);
      const rootId = summary.rootDatasetId ?? summary.id;

      const revisionsRes = await client.query<DatasetRevisionItem>(
        `SELECT
           dr.id,
           dr.lab_id AS "labId",
           dr.root_dataset_id AS "rootDatasetId",
           dr.parent_dataset_id AS "parentDatasetId",
           dr.new_dataset_id AS "newDatasetId",
           nd.dataset_code AS "newDatasetCode",
           nd.status AS "newDatasetStatus",
           dr.revision_number AS "revisionNumber",
           dr.reason,
           dr.created_by_user_id AS "createdByUserId",
           u.full_name AS "createdByName",
           dr.created_at AS "createdAt"
         FROM public.dataset_revisions dr
         JOIN public.scientific_datasets nd ON nd.id = dr.new_dataset_id
         JOIN public.users u ON u.id = dr.created_by_user_id
         WHERE dr.lab_id = $1 AND dr.root_dataset_id = $2
         ORDER BY dr.revision_number ASC`,
        [params.labId, rootId]
      );

      const batchesRes = await client.query<DatasetImportBatchItem>(
        `SELECT
           b.id,
           b.lab_id AS "labId",
           b.dataset_id AS "datasetId",
           b.file_name AS "fileName",
           b.delimiter,
           b.decimal_separator AS "decimalSeparator",
           b.total_rows AS "totalRows",
           b.success_rows AS "successRows",
           b.error_rows AS "errorRows",
           b.status,
           b.imported_by_user_id AS "importedByUserId",
           u.full_name AS "importedByName",
           b.created_at AS "createdAt"
         FROM public.dataset_import_batches b
         JOIN public.users u ON u.id = b.imported_by_user_id
         WHERE b.lab_id = $1 AND b.dataset_id = $2
         ORDER BY b.created_at DESC
         LIMIT 50`,
        [params.labId, params.datasetId]
      );

      return {
        ...summary,
        variables,
        revisions: revisionsRes.rows,
        importBatches: batchesRes.rows,
      };
    }
  );
}

export async function createAuthorizedDataset(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  input: {
    datasetCode: string;
    title: string;
    description?: string | null;
    projectId?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    datasetType: string;
    dataSource?: DatasetDataSource;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }
): Promise<DatasetSummaryItem> {
  assertCanWriteDataset(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertEffectivePermission(client, {
          labId: actor.labId,
          permissionKey: 'data.create',
          projectId: input.projectId ?? null,
        });
        const dsScopeType = input.projectId ? 'project' : 'lab_unassigned';
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.scientific_datasets (
             lab_id, dataset_code, title, description, project_id, scope_type, experiment_id, eln_entry_id,
             dataset_type, data_source, status, tags, metadata, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'draft', $11, $12, $13)
           RETURNING id`,
          [
            actor.labId,
            input.datasetCode.trim(),
            input.title.trim(),
            input.description?.trim() || null,
            input.projectId ?? null,
            dsScopeType,
            input.experimentId ?? null,
            input.elnEntryId ?? null,
            input.datasetType.trim(),
            input.dataSource ?? 'manual',
            input.tags ?? [],
            JSON.stringify(input.metadata ?? {}),
            actor.userId,
          ]
        );
        const createdId = res.rows[0]!.id;
        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.create',
          entityType: 'scientific_dataset',
          entityId: createdId,
          ipAddress: actor.ipAddress,
          details: { datasetCode: input.datasetCode.trim(), title: input.title.trim() },
        });
        return (await fetchDatasetSummaryById(client, actor.labId, createdId))!;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function updateAuthorizedDataset(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  input: {
    title?: string;
    description?: string | null;
    projectId?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    datasetType?: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }
): Promise<DatasetSummaryItem> {
  assertCanWriteDataset(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existing = await fetchDatasetSummaryById(client, actor.labId, datasetId);
        if (!existing) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
        }
        await assertEffectivePermission(client, {
          labId: actor.labId,
          permissionKey: 'data.edit',
          projectId: existing.projectId,
        });
        if (existing.status === 'finalized' || existing.status === 'archived') {
          throw new AppError(
            409,
            'FINALIZED_DATASET_IMMUTABLE',
            'Kesinleştirilmiş veya arşivlenmiş veri setleri değiştirilemez. Lütfen yeni bir revizyon oluşturun.'
          );
        }
        await assertEffectivePermission(client, {
          labId: actor.labId,
          permissionKey: 'data.edit',
          projectId: existing.projectId,
          recordStatus: existing.status,
        });
        await client.query(
          `UPDATE public.scientific_datasets
           SET
             title = COALESCE($3, title),
             description = CASE WHEN $4::boolean THEN $5 ELSE description END,
             project_id = CASE WHEN $6::boolean THEN $7 ELSE project_id END,
             experiment_id = CASE WHEN $8::boolean THEN $9 ELSE experiment_id END,
             eln_entry_id = CASE WHEN $10::boolean THEN $11 ELSE eln_entry_id END,
             dataset_type = COALESCE($12, dataset_type),
             tags = COALESCE($13, tags),
             metadata = COALESCE($14, metadata)
           WHERE id = $1 AND lab_id = $2`,
          [
            datasetId,
            actor.labId,
            input.title?.trim() ?? null,
            input.description !== undefined,
            input.description?.trim() ?? null,
            input.projectId !== undefined,
            input.projectId ?? null,
            input.experimentId !== undefined,
            input.experimentId ?? null,
            input.elnEntryId !== undefined,
            input.elnEntryId ?? null,
            input.datasetType?.trim() ?? null,
            input.tags ?? null,
            input.metadata ? JSON.stringify(input.metadata) : null,
          ]
        );
        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.update',
          entityType: 'scientific_dataset',
          entityId: datasetId,
          ipAddress: actor.ipAddress,
          details: input,
        });
        return (await fetchDatasetSummaryById(client, actor.labId, datasetId))!;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function archiveAuthorizedDataset(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string
): Promise<DatasetSummaryItem> {
  assertCanFinalizeDataset(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existing = await fetchDatasetSummaryById(client, actor.labId, datasetId);
        if (!existing) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
        }
        await assertEffectivePermission(client, {
          labId: actor.labId,
          permissionKey: 'data.delete',
          projectId: existing.projectId,
          recordStatus: existing.status,
        });
        await client.query(
          `UPDATE public.scientific_datasets SET status = 'archived' WHERE id = $1 AND lab_id = $2`,
          [datasetId, actor.labId]
        );
        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.archive',
          entityType: 'scientific_dataset',
          entityId: datasetId,
          ipAddress: actor.ipAddress,
        });
        return (await fetchDatasetSummaryById(client, actor.labId, datasetId))!;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function reopenAuthorizedDataset(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string
): Promise<DatasetSummaryItem> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_DATASET_REOPEN',
      'Kesinleştirilmiş veya arşivlenmiş veri setini yalnızca laboratuvar yöneticisi (lab_admin) taslağa geri alabilir.'
    );
  }
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existing = await fetchDatasetSummaryById(client, actor.labId, datasetId);
        if (!existing) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
        }
        await client.query(
          `UPDATE public.scientific_datasets
           SET status = 'draft', finalized_at = NULL, archived_at = NULL
           WHERE id = $1 AND lab_id = $2`,
          [datasetId, actor.labId]
        );
        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.reopen',
          entityType: 'scientific_dataset',
          entityId: datasetId,
          ipAddress: actor.ipAddress,
          details: { previousStatus: existing.status, newStatus: 'draft' },
        });
        return (await fetchDatasetSummaryById(client, actor.labId, datasetId))!;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function deleteAuthorizedDataset(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; datasetCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_DATASET_DELETE',
      'Bilimsel veri setini kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existingRes = await client.query<{
          id: string;
          dataset_code: string;
          name: string;
          status: DatasetStatus;
        }>(
          `SELECT id, dataset_code, name, status
           FROM public.scientific_datasets
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [datasetId, actor.labId]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Silinecek veri seti bulunamadı.');
        }

        const depRes = await client.query<{
          variables: number;
          observations: number;
          measurements: number;
          revisions: number;
          import_batches: number;
          statistical_analyses: number;
          quality_events: number;
          plant_links: number;
          child_datasets: number;
        }>(
          `SELECT
             (SELECT COUNT(*)::int FROM public.dataset_variables WHERE dataset_id = $1 AND lab_id = $2) AS variables,
             (SELECT COUNT(*)::int FROM public.dataset_observations WHERE dataset_id = $1 AND lab_id = $2) AS observations,
             (SELECT COUNT(*)::int FROM public.dataset_measurements WHERE dataset_id = $1 AND lab_id = $2) AS measurements,
             (SELECT COUNT(*)::int FROM public.dataset_revisions WHERE dataset_id = $1 AND lab_id = $2) AS revisions,
             (SELECT COUNT(*)::int FROM public.dataset_import_batches WHERE dataset_id = $1 AND lab_id = $2) AS import_batches,
             (SELECT COUNT(*)::int FROM public.statistical_analyses WHERE dataset_id = $1 AND lab_id = $2) AS statistical_analyses,
             (SELECT COUNT(*)::int FROM public.quality_events WHERE dataset_id = $1 AND lab_id = $2) AS quality_events,
             (SELECT COUNT(*)::int FROM public.plant_material_dataset_links WHERE dataset_id = $1 AND lab_id = $2) AS plant_links,
             (SELECT COUNT(*)::int FROM public.scientific_datasets WHERE (parent_dataset_id = $1 OR root_dataset_id = $1) AND id <> $1 AND lab_id = $2) AS child_datasets`,
          [datasetId, actor.labId]
        );
        const c = depRes.rows[0] ?? {
          variables: 0,
          observations: 0,
          measurements: 0,
          revisions: 0,
          import_batches: 0,
          statistical_analyses: 0,
          quality_events: 0,
          plant_links: 0,
          child_datasets: 0,
        };
        const dependencies: Record<string, number> = {};
        if (c.variables > 0) dependencies.variables = c.variables;
        if (c.observations > 0) dependencies.observations = c.observations;
        if (c.measurements > 0) dependencies.measurements = c.measurements;
        if (c.revisions > 0) dependencies.revisions = c.revisions;
        if (c.import_batches > 0) dependencies.importBatches = c.import_batches;
        if (c.statistical_analyses > 0) dependencies.statisticalAnalyses = c.statistical_analyses;
        if (c.quality_events > 0) dependencies.qualityEvents = c.quality_events;
        if (c.plant_links > 0) dependencies.plantMaterialLinks = c.plant_links;
        if (c.child_datasets > 0) dependencies.childRevisions = c.child_datasets;

        const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);
        const canForceDelete = c.statistical_analyses === 0 && c.child_datasets === 0;

        if (totalDependencies > 0 && !options?.force) {
          throw new AppError(
            409,
            'DATASET_HAS_DEPENDENCIES',
            `Bu veri setine bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
              .map(([k, v]) => `${k}: ${v}`)
              .join(', ')}). Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın veya veri setini arşivleyin.`,
            {
              totalDependencies,
              dependencies,
              canForceDelete,
              canArchive: existing.status !== 'archived',
            }
          );
        }

        if (options?.force && !canForceDelete) {
          throw new AppError(
            409,
            'DATASET_HAS_PROTECTED_DEPENDENCIES',
            'Bu veri setine bağlı istatistiksel analizler veya türetilmiş revizyon veri setleri bulunduğu için doğrudan silinemez. Önce bağlı kayıtları kaldırın veya veri setini arşivleyin.',
            {
              totalDependencies,
              dependencies,
              canForceDelete: false,
              canArchive: existing.status !== 'archived',
            }
          );
        }

        if (options?.force) {
          await client.query(
            `UPDATE public.quality_events SET dataset_id = NULL WHERE dataset_id = $1 AND lab_id = $2`,
            [datasetId, actor.labId]
          );
          await client.query(
            `UPDATE public.plant_ploidy_verifications SET dataset_id = NULL WHERE dataset_id = $1 AND lab_id = $2`,
            [datasetId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.plant_material_dataset_links WHERE dataset_id = $1 AND lab_id = $2`,
            [datasetId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.dataset_import_errors
             WHERE lab_id = $2 AND batch_id IN (SELECT id FROM public.dataset_import_batches WHERE dataset_id = $1 AND lab_id = $2)`,
            [datasetId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.dataset_import_batches WHERE dataset_id = $1 AND lab_id = $2`,
            [datasetId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.dataset_revisions
             WHERE lab_id = $2 AND (dataset_id = $1 OR previous_dataset_id = $1 OR new_dataset_id = $1)`,
            [datasetId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.dataset_measurements WHERE dataset_id = $1 AND lab_id = $2`,
            [datasetId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.dataset_observations WHERE dataset_id = $1 AND lab_id = $2`,
            [datasetId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.dataset_variables WHERE dataset_id = $1 AND lab_id = $2`,
            [datasetId, actor.labId]
          );
        }

        await client.query(
          `DELETE FROM public.scientific_datasets WHERE id = $1 AND lab_id = $2`,
          [datasetId, actor.labId]
        );

        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.delete',
          entityType: 'scientific_dataset',
          entityId: existing.id,
          ipAddress: actor.ipAddress,
          details: {
            datasetCode: existing.dataset_code,
            name: existing.name,
            force: Boolean(options?.force),
            cleanedDependencies: dependencies,
          },
        });

        return {
          deletedId: existing.id,
          datasetCode: existing.dataset_code,
          cleanedDependencies: dependencies,
        };
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function createAuthorizedVariable(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  input: {
    variableCode: string;
    name: string;
    description?: string | null;
    dataType: VariableDataType;
    unit?: string | null;
    minValue?: number | null;
    maxValue?: number | null;
    allowedCategories?: string[] | null;
    decimalPrecision?: number | null;
    isRequired?: boolean;
    measurementMethod?: string | null;
    protocolId?: string | null;
    protocolReference?: string | null;
    sortOrder?: number;
  }
): Promise<DatasetVariableItem> {
  assertCanWriteDataset(actor.role);
  if (
    input.minValue !== null &&
    input.minValue !== undefined &&
    input.maxValue !== null &&
    input.maxValue !== undefined &&
    input.maxValue < input.minValue
  ) {
    throw new AppError(400, 'INVALID_VARIABLE_RANGE', 'Maksimum değer minimum değerden küçük olamaz.');
  }
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const ds = await fetchDatasetSummaryById(client, actor.labId, datasetId);
        if (!ds) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
        }
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_variables (
             lab_id, dataset_id, variable_code, name, description, data_type, unit,
             min_value, max_value, allowed_categories, decimal_precision, is_required,
             measurement_method, protocol_id, protocol_reference, sort_order, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
           RETURNING id`,
          [
            actor.labId,
            datasetId,
            input.variableCode.trim(),
            input.name.trim(),
            input.description?.trim() || null,
            input.dataType,
            input.unit?.trim() || null,
            input.minValue ?? null,
            input.maxValue ?? null,
            input.allowedCategories ?? null,
            input.decimalPrecision ?? null,
            input.isRequired ?? false,
            input.measurementMethod?.trim() || null,
            input.protocolId ?? null,
            input.protocolReference?.trim() || null,
            input.sortOrder ?? 0,
            actor.userId,
          ]
        );
        const vars = await fetchDatasetVariables(client, actor.labId, datasetId);
        const created = vars.find((v) => v.id === res.rows[0]!.id)!;
        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.variable.create',
          entityType: 'dataset_variable',
          entityId: created.id,
          ipAddress: actor.ipAddress,
          details: { datasetId, variableCode: created.variableCode, dataType: created.dataType },
        });
        return created;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function updateAuthorizedVariable(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  variableId: string,
  input: {
    name?: string;
    description?: string | null;
    unit?: string | null;
    minValue?: number | null;
    maxValue?: number | null;
    allowedCategories?: string[] | null;
    decimalPrecision?: number | null;
    isRequired?: boolean;
    measurementMethod?: string | null;
    protocolReference?: string | null;
  }
): Promise<DatasetVariableItem> {
  assertCanWriteDataset(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const vars = await fetchDatasetVariables(client, actor.labId, datasetId);
        const existing = vars.find((v) => v.id === variableId);
        if (!existing) {
          throw new AppError(404, 'VARIABLE_NOT_FOUND', 'Değişken bulunamadı.');
        }

        const measCountRes = await client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt
           FROM public.dataset_measurements
           WHERE lab_id = $1 AND dataset_id = $2 AND variable_id = $3 AND is_deleted = false AND is_missing = false`,
          [actor.labId, datasetId, variableId]
        );
        const hasMeasurements = Number(measCountRes.rows[0]?.cnt ?? 0) > 0;
        if (hasMeasurements && input.unit !== undefined && input.unit !== existing.unit) {
          throw new AppError(
            409,
            'VARIABLE_HAS_MEASUREMENTS',
            'Ölçüm kaydı girilmiş bir değişkenin ölçü birimi değiştirilemez.'
          );
        }

        await client.query(
          `UPDATE public.dataset_variables
           SET
             name = COALESCE($4, name),
             description = CASE WHEN $5::boolean THEN $6 ELSE description END,
             unit = CASE WHEN $7::boolean THEN $8 ELSE unit END,
             min_value = CASE WHEN $9::boolean THEN $10 ELSE min_value END,
             max_value = CASE WHEN $11::boolean THEN $12 ELSE max_value END,
             allowed_categories = CASE WHEN $13::boolean THEN $14 ELSE allowed_categories END,
             decimal_precision = CASE WHEN $15::boolean THEN $16 ELSE decimal_precision END,
             is_required = COALESCE($17, is_required),
             measurement_method = CASE WHEN $18::boolean THEN $19 ELSE measurement_method END,
             protocol_reference = CASE WHEN $20::boolean THEN $21 ELSE protocol_reference END
           WHERE id = $1 AND dataset_id = $2 AND lab_id = $3`,
          [
            variableId,
            datasetId,
            actor.labId,
            input.name?.trim() ?? null,
            input.description !== undefined,
            input.description?.trim() ?? null,
            input.unit !== undefined,
            input.unit?.trim() ?? null,
            input.minValue !== undefined,
            input.minValue ?? null,
            input.maxValue !== undefined,
            input.maxValue ?? null,
            input.allowedCategories !== undefined,
            input.allowedCategories ?? null,
            input.decimalPrecision !== undefined,
            input.decimalPrecision ?? null,
            input.isRequired ?? null,
            input.measurementMethod !== undefined,
            input.measurementMethod?.trim() ?? null,
            input.protocolReference !== undefined,
            input.protocolReference?.trim() ?? null,
          ]
        );

        const updatedVars = await fetchDatasetVariables(client, actor.labId, datasetId);
        return updatedVars.find((v) => v.id === variableId)!;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function listAuthorizedObservations(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    datasetId: string;
    search?: string;
    experimentGroupId?: string;
    sampleId?: string;
    equipmentUsageLogId?: string;
    elnEntryId?: string;
    sortBy?: 'observedAt' | 'observationCode' | 'createdAt';
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }
): Promise<{
  items: DatasetObservationItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, params.pageSize ?? 50));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions: string[] = ['o.lab_id = $1', 'o.dataset_id = $2', 'o.is_archived = false'];
      const values: unknown[] = [params.labId, params.datasetId];

      if (params.search?.trim()) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(COALESCE(o.observation_code, '') ILIKE $${idx} OR COALESCE(o.notes, '') ILIKE $${idx} OR COALESCE(s.sample_code, '') ILIKE $${idx})`
        );
      }
      if (params.experimentGroupId) {
        values.push(params.experimentGroupId);
        conditions.push(`o.experiment_group_id = $${values.length}`);
      }
      if (params.sampleId) {
        values.push(params.sampleId);
        conditions.push(`o.sample_id = $${values.length}`);
      }
      if (params.equipmentUsageLogId) {
        values.push(params.equipmentUsageLogId);
        conditions.push(`o.equipment_usage_log_id = $${values.length}`);
      }
      if (params.elnEntryId) {
        values.push(params.elnEntryId);
        conditions.push(`o.eln_entry_id = $${values.length}`);
      }

      const whereSql = conditions.join(' AND ');
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total
         FROM public.dataset_observations o
         LEFT JOIN public.samples s ON s.id = o.sample_id
         WHERE ${whereSql}`,
        values
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const sortMap: Record<string, string> = {
        observedAt: 'o.observed_at',
        observationCode: 'o.observation_code',
        createdAt: 'o.created_at',
      };
      const orderCol = sortMap[params.sortBy ?? 'observedAt'] ?? 'o.observed_at';
      const orderDir = params.sortDir === 'asc' ? 'ASC' : 'DESC';

      const obsRes = await client.query<Omit<DatasetObservationItem, 'measurements'>>(
        `SELECT
           o.id,
           o.lab_id AS "labId",
           o.dataset_id AS "datasetId",
           o.observation_code AS "observationCode",
           o.experiment_id AS "experimentId",
           e.experiment_code AS "experimentCode",
           o.experiment_group_id AS "experimentGroupId",
           eg.name AS "experimentGroupName",
           o.experiment_replicate_id AS "experimentReplicateId",
           er.replicate_number AS "replicateNumber",
           o.sample_id AS "sampleId",
           s.sample_code AS "sampleCode",
           s.name AS "sampleName",
           o.equipment_usage_log_id AS "equipmentUsageLogId",
           eq.equipment_code AS "equipmentCode",
           eq.name AS "equipmentName",
           o.eln_entry_id AS "elnEntryId",
           eln.entry_code AS "elnEntryCode",
           o.observed_at AS "observedAt",
           o.observed_by_user_id AS "observedByUserId",
           u.full_name AS "observedByName",
           o.notes,
           o.created_at AS "createdAt",
           o.updated_at AS "updatedAt"
         FROM public.dataset_observations o
         JOIN public.users u ON u.id = o.observed_by_user_id
         LEFT JOIN public.experiments e ON e.id = o.experiment_id
         LEFT JOIN public.experiment_groups eg ON eg.id = o.experiment_group_id
         LEFT JOIN public.experiment_replicates er ON er.id = o.experiment_replicate_id
         LEFT JOIN public.samples s ON s.id = o.sample_id
         LEFT JOIN public.equipment_usage_logs eul ON eul.id = o.equipment_usage_log_id
         LEFT JOIN public.equipment eq ON eq.id = eul.equipment_id
         LEFT JOIN public.eln_entries eln ON eln.id = o.eln_entry_id
         WHERE ${whereSql}
         ORDER BY ${orderCol} ${orderDir}, o.created_at ASC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, offset]
      );

      const obsIds = obsRes.rows.map((r) => r.id);
      const measByObs = new Map<string, DatasetMeasurementItem[]>();
      if (obsIds.length > 0) {
        const measRes = await client.query<
          Omit<DatasetMeasurementItem, 'valueInteger' | 'valueNumeric'> & {
            valueInteger: string | null;
            valueNumeric: string | null;
          }
        >(
          `SELECT
             m.id,
             m.lab_id AS "labId",
             m.dataset_id AS "datasetId",
             m.observation_id AS "observationId",
             m.variable_id AS "variableId",
             dv.variable_code AS "variableCode",
             m.is_missing AS "isMissing",
             m.value_integer AS "valueInteger",
             m.value_numeric AS "valueNumeric",
             m.value_text AS "valueText",
             m.value_boolean AS "valueBoolean",
             m.value_date::text AS "valueDate",
             m.value_categorical AS "valueCategorical",
             m.measured_at AS "measuredAt",
             m.measured_by_user_id AS "measuredByUserId",
             u.full_name AS "measuredByName",
             m.notes,
             m.data_origin AS "dataOrigin",
             m.transformation_description AS "transformationDescription",
             m.source_variable_ids AS "sourceVariableIds",
             m.created_at AS "createdAt",
             m.updated_at AS "updatedAt"
           FROM public.dataset_measurements m
           JOIN public.dataset_variables dv ON dv.id = m.variable_id
           JOIN public.users u ON u.id = m.measured_by_user_id
           WHERE m.lab_id = $1 AND m.dataset_id = $2 AND m.observation_id = ANY($3::uuid[]) AND m.is_deleted = false`,
          [params.labId, params.datasetId, obsIds]
        );
        for (const row of measRes.rows) {
          const item: DatasetMeasurementItem = {
            ...row,
            valueInteger: row.valueInteger !== null ? Number(row.valueInteger) : null,
            valueNumeric: row.valueNumeric !== null ? Number(row.valueNumeric) : null,
          };
          const list = measByObs.get(row.observationId) ?? [];
          list.push(item);
          measByObs.set(row.observationId, list);
        }
      }

      return {
        items: obsRes.rows.map((obs) => ({
          ...obs,
          measurements: measByObs.get(obs.id) ?? [],
        })),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
      };
    }
  );
}

interface ParsedMeasurementColumns {
  isMissing: boolean;
  valueInteger: number | null;
  valueNumeric: number | null;
  valueText: string | null;
  valueBoolean: boolean | null;
  valueDate: string | null;
  valueCategorical: string | null;
}

function normalizeMeasurementInput(
  variable: DatasetVariableItem,
  rawValue: unknown,
  isMissingExplicit?: boolean,
  decimalSeparator: '.' | ',' = '.'
): ParsedMeasurementColumns {
  const emptyResult: ParsedMeasurementColumns = {
    isMissing: true,
    valueInteger: null,
    valueNumeric: null,
    valueText: null,
    valueBoolean: null,
    valueDate: null,
    valueCategorical: null,
  };

  if (
    isMissingExplicit === true ||
    rawValue === null ||
    rawValue === undefined ||
    (typeof rawValue === 'string' && rawValue.trim() === '')
  ) {
    return emptyResult;
  }

  if (variable.dataType === 'integer') {
    const str = String(rawValue).trim();
    if (!/^-?\d+$/.test(str)) {
      throw new AppError(
        400,
        'INVALID_MEASUREMENT_TYPE',
        `${variable.name} (${variable.variableCode}) tam sayı olmalıdır.`
      );
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num)) {
      throw new AppError(400, 'INVALID_MEASUREMENT_TYPE', `${variable.name} geçerli bir tam sayı değil.`);
    }
    if (variable.minValue !== null && num < variable.minValue) {
      throw new AppError(
        400,
        'MEASUREMENT_OUT_OF_RANGE',
        `${variable.name} minimum değerden (${variable.minValue}) küçük olamaz.`
      );
    }
    if (variable.maxValue !== null && num > variable.maxValue) {
      throw new AppError(
        400,
        'MEASUREMENT_OUT_OF_RANGE',
        `${variable.name} maksimum değerden (${variable.maxValue}) büyük olamaz.`
      );
    }
    return { ...emptyResult, isMissing: false, valueInteger: num };
  }

  if (variable.dataType === 'decimal') {
    const rawStr = String(rawValue).trim();
    const normalized = decimalSeparator === ',' ? rawStr.replace(',', '.') : rawStr;
    if (!/^-?\d+(\.\d+)?$/.test(normalized)) {
      throw new AppError(
        400,
        'INVALID_MEASUREMENT_TYPE',
        `${variable.name} (${variable.variableCode}) ondalıklı sayı olmalıdır.`
      );
    }
    const num = Number(normalized);
    if (!Number.isFinite(num)) {
      throw new AppError(400, 'INVALID_MEASUREMENT_TYPE', `${variable.name} geçerli bir sayı değil.`);
    }
    if (variable.minValue !== null && num < variable.minValue) {
      throw new AppError(
        400,
        'MEASUREMENT_OUT_OF_RANGE',
        `${variable.name} minimum değerden (${variable.minValue}) küçük olamaz.`
      );
    }
    if (variable.maxValue !== null && num > variable.maxValue) {
      throw new AppError(
        400,
        'MEASUREMENT_OUT_OF_RANGE',
        `${variable.name} maksimum değerden (${variable.maxValue}) büyük olamaz.`
      );
    }
    const rounded =
      variable.decimalPrecision !== null
        ? Number(num.toFixed(variable.decimalPrecision))
        : num;
    return { ...emptyResult, isMissing: false, valueNumeric: rounded };
  }

  if (variable.dataType === 'boolean') {
    if (typeof rawValue === 'boolean') {
      return { ...emptyResult, isMissing: false, valueBoolean: rawValue };
    }
    const s = String(rawValue).trim().toLowerCase();
    if (['true', '1', 'evet', 'yes'].includes(s)) {
      return { ...emptyResult, isMissing: false, valueBoolean: true };
    }
    if (['false', '0', 'hayır', 'hayir', 'no'].includes(s)) {
      return { ...emptyResult, isMissing: false, valueBoolean: false };
    }
    throw new AppError(
      400,
      'INVALID_MEASUREMENT_TYPE',
      `${variable.name} boolean (evet/hayır, true/false) olmalıdır.`
    );
  }

  if (variable.dataType === 'date') {
    const s = String(rawValue).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
      throw new AppError(
        400,
        'INVALID_MEASUREMENT_TYPE',
        `${variable.name} YYYY-AA-GG formatında geçerli bir tarih olmalıdır.`
      );
    }
    return { ...emptyResult, isMissing: false, valueDate: s };
  }

  if (variable.dataType === 'categorical') {
    const s = String(rawValue).trim();
    if (variable.allowedCategories && variable.allowedCategories.length > 0) {
      if (!variable.allowedCategories.includes(s)) {
        throw new AppError(
          400,
          'INVALID_CATEGORICAL_VALUE',
          `${variable.name} için "${s}" geçerli kategorik değerlerden biri değil (${variable.allowedCategories.join(', ')}).`
        );
      }
    }
    return { ...emptyResult, isMissing: false, valueCategorical: s };
  }

  // text
  const s = String(rawValue).trim();
  return { ...emptyResult, isMissing: false, valueText: s };
}

export async function createAuthorizedObservation(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  input: {
    observationCode?: string | null;
    experimentId?: string | null;
    experimentGroupId?: string | null;
    experimentReplicateId?: string | null;
    sampleId?: string | null;
    equipmentUsageLogId?: string | null;
    elnEntryId?: string | null;
    observedAt?: string;
    notes?: string | null;
    measurements?: Array<{
      variableId: string;
      value?: unknown;
      isMissing?: boolean;
      notes?: string | null;
      dataOrigin?: MeasurementDataOrigin;
    }>;
  }
): Promise<DatasetObservationItem> {
  assertCanWriteDataset(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const ds = await fetchDatasetSummaryById(client, actor.labId, datasetId);
        if (!ds) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
        }

        const effectiveExpId = input.experimentId ?? ds.experimentId ?? null;
        if ((input.experimentGroupId || input.experimentReplicateId) && !effectiveExpId) {
          throw new AppError(
            400,
            'EXPERIMENT_REQUIRED_FOR_GROUP_OR_REPLICATE',
            'Deney grubu veya tekerrür bağlamak için deney seçilmelidir.'
          );
        }

        // Validate replicate belongs to group if both given
        if (input.experimentGroupId && input.experimentReplicateId) {
          const repRes = await client.query<{ group_id: string | null }>(
            `SELECT group_id FROM public.experiment_replicates WHERE id = $1 AND lab_id = $2`,
            [input.experimentReplicateId, actor.labId]
          );
          if (repRes.rows[0]?.group_id && repRes.rows[0].group_id !== input.experimentGroupId) {
            throw new AppError(
              400,
              'INCONSISTENT_REPLICATE_GROUP',
              'Seçilen tekerrür belirtilen deney grubuna ait değil.'
            );
          }
        }

        const obsRes = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_observations (
             lab_id, dataset_id, observation_code, experiment_id, experiment_group_id,
             experiment_replicate_id, sample_id, equipment_usage_log_id, eln_entry_id,
             observed_at, observed_by_user_id, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, now()), $11, $12)
           RETURNING id`,
          [
            actor.labId,
            datasetId,
            input.observationCode?.trim() || null,
            effectiveExpId,
            input.experimentGroupId ?? null,
            input.experimentReplicateId ?? null,
            input.sampleId ?? null,
            input.equipmentUsageLogId ?? null,
            input.elnEntryId ?? ds.elnEntryId ?? null,
            input.observedAt ?? null,
            actor.userId,
            input.notes?.trim() || null,
          ]
        );
        const obsId = obsRes.rows[0]!.id;

        if (input.measurements && input.measurements.length > 0) {
          const vars = await fetchDatasetVariables(client, actor.labId, datasetId);
          const varMap = new Map(vars.map((v) => [v.id, v]));
          for (const m of input.measurements) {
            const variable = varMap.get(m.variableId);
            if (!variable) {
              throw new AppError(404, 'VARIABLE_NOT_FOUND', `Değişken bulunamadı: ${m.variableId}`);
            }
            const parsed = normalizeMeasurementInput(variable, m.value, m.isMissing);
            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing,
                 value_integer, value_numeric, value_text, value_boolean, value_date, value_categorical,
                 measured_by_user_id, notes, data_origin
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
              [
                actor.labId,
                datasetId,
                obsId,
                m.variableId,
                parsed.isMissing,
                parsed.valueInteger,
                parsed.valueNumeric,
                parsed.valueText,
                parsed.valueBoolean,
                parsed.valueDate,
                parsed.valueCategorical,
                actor.userId,
                m.notes?.trim() || null,
                m.dataOrigin ?? 'raw',
              ]
            );
          }
        }

        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.observation.create',
          entityType: 'dataset_observation',
          entityId: obsId,
          ipAddress: actor.ipAddress,
          details: { datasetId, observationCode: input.observationCode ?? null },
        });

        const list = await listAuthorizedObservationsFromClient(client, actor.labId, datasetId, obsId);
        return list!;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

async function listAuthorizedObservationsFromClient(
  client: PoolClient,
  labId: string,
  datasetId: string,
  observationId: string
): Promise<DatasetObservationItem | null> {
  const obsRes = await client.query<Omit<DatasetObservationItem, 'measurements'>>(
    `SELECT
       o.id,
       o.lab_id AS "labId",
       o.dataset_id AS "datasetId",
       o.observation_code AS "observationCode",
       o.experiment_id AS "experimentId",
       e.experiment_code AS "experimentCode",
       o.experiment_group_id AS "experimentGroupId",
       eg.name AS "experimentGroupName",
       o.experiment_replicate_id AS "experimentReplicateId",
       er.replicate_number AS "replicateNumber",
       o.sample_id AS "sampleId",
       s.sample_code AS "sampleCode",
       s.name AS "sampleName",
       o.equipment_usage_log_id AS "equipmentUsageLogId",
       eq.equipment_code AS "equipmentCode",
       eq.name AS "equipmentName",
       o.eln_entry_id AS "elnEntryId",
       eln.entry_code AS "elnEntryCode",
       o.observed_at AS "observedAt",
       o.observed_by_user_id AS "observedByUserId",
       u.full_name AS "observedByName",
       o.notes,
       o.created_at AS "createdAt",
       o.updated_at AS "updatedAt"
     FROM public.dataset_observations o
     JOIN public.users u ON u.id = o.observed_by_user_id
     LEFT JOIN public.experiments e ON e.id = o.experiment_id
     LEFT JOIN public.experiment_groups eg ON eg.id = o.experiment_group_id
     LEFT JOIN public.experiment_replicates er ON er.id = o.experiment_replicate_id
     LEFT JOIN public.samples s ON s.id = o.sample_id
     LEFT JOIN public.equipment_usage_logs eul ON eul.id = o.equipment_usage_log_id
     LEFT JOIN public.equipment eq ON eq.id = eul.equipment_id
     LEFT JOIN public.eln_entries eln ON eln.id = o.eln_entry_id
     WHERE o.id = $1 AND o.dataset_id = $2 AND o.lab_id = $3`,
    [observationId, datasetId, labId]
  );
  const row = obsRes.rows[0];
  if (!row) return null;

  const measRes = await client.query<
    Omit<DatasetMeasurementItem, 'valueInteger' | 'valueNumeric'> & {
      valueInteger: string | null;
      valueNumeric: string | null;
    }
  >(
    `SELECT
       m.id, m.lab_id AS "labId", m.dataset_id AS "datasetId", m.observation_id AS "observationId",
       m.variable_id AS "variableId", dv.variable_code AS "variableCode", m.is_missing AS "isMissing",
       m.value_integer AS "valueInteger", m.value_numeric AS "valueNumeric", m.value_text AS "valueText",
       m.value_boolean AS "valueBoolean", m.value_date::text AS "valueDate", m.value_categorical AS "valueCategorical",
       m.measured_at AS "measuredAt", m.measured_by_user_id AS "measuredByUserId", u.full_name AS "measuredByName",
       m.notes, m.data_origin AS "dataOrigin", m.transformation_description AS "transformationDescription",
       m.source_variable_ids AS "sourceVariableIds", m.created_at AS "createdAt", m.updated_at AS "updatedAt"
     FROM public.dataset_measurements m
     JOIN public.dataset_variables dv ON dv.id = m.variable_id
     JOIN public.users u ON u.id = m.measured_by_user_id
     WHERE m.lab_id = $1 AND m.dataset_id = $2 AND m.observation_id = $3 AND m.is_deleted = false`,
    [labId, datasetId, observationId]
  );

  return {
    ...row,
    measurements: measRes.rows.map((m) => ({
      ...m,
      valueInteger: m.valueInteger !== null ? Number(m.valueInteger) : null,
      valueNumeric: m.valueNumeric !== null ? Number(m.valueNumeric) : null,
    })),
  };
}

export async function upsertAuthorizedMeasurements(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  entries: Array<{
    observationId: string;
    variableId: string;
    value?: unknown;
    isMissing?: boolean;
    notes?: string | null;
  }>
): Promise<{ updatedCount: number }> {
  assertCanWriteDataset(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const vars = await fetchDatasetVariables(client, actor.labId, datasetId);
        const varMap = new Map(vars.map((v) => [v.id, v]));

        for (const item of entries) {
          const variable = varMap.get(item.variableId);
          if (!variable) {
            throw new AppError(404, 'VARIABLE_NOT_FOUND', `Değişken bulunamadı: ${item.variableId}`);
          }
          const parsed = normalizeMeasurementInput(variable, item.value, item.isMissing);
          await client.query(
            `INSERT INTO public.dataset_measurements (
               lab_id, dataset_id, observation_id, variable_id, is_missing,
               value_integer, value_numeric, value_text, value_boolean, value_date, value_categorical,
               measured_by_user_id, notes, data_origin
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'raw')
             ON CONFLICT (observation_id, variable_id) WHERE is_deleted = false
             DO UPDATE SET
               is_missing = EXCLUDED.is_missing,
               value_integer = EXCLUDED.value_integer,
               value_numeric = EXCLUDED.value_numeric,
               value_text = EXCLUDED.value_text,
               value_boolean = EXCLUDED.value_boolean,
               value_date = EXCLUDED.value_date,
               value_categorical = EXCLUDED.value_categorical,
               measured_at = now(),
               measured_by_user_id = EXCLUDED.measured_by_user_id,
               notes = COALESCE(EXCLUDED.notes, dataset_measurements.notes)`,
            [
              actor.labId,
              datasetId,
              item.observationId,
              item.variableId,
              parsed.isMissing,
              parsed.valueInteger,
              parsed.valueNumeric,
              parsed.valueText,
              parsed.valueBoolean,
              parsed.valueDate,
              parsed.valueCategorical,
              actor.userId,
              item.notes?.trim() || null,
            ]
          );
        }

        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.measurement.bulk_upsert',
          entityType: 'scientific_dataset',
          entityId: datasetId,
          ipAddress: actor.ipAddress,
          details: { count: entries.length },
        });
        return { updatedCount: entries.length };
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function softDeleteAuthorizedMeasurement(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  measurementId: string
): Promise<void> {
  assertCanWriteDataset(actor.role);
  try {
    await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const res = await client.query(
          `UPDATE public.dataset_measurements
           SET is_deleted = true
           WHERE id = $1 AND dataset_id = $2 AND lab_id = $3 AND is_deleted = false`,
          [measurementId, datasetId, actor.labId]
        );
        if (res.rowCount === 0) {
          throw new AppError(404, 'MEASUREMENT_NOT_FOUND', 'Ölçüm kaydı bulunamadı.');
        }
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function softArchiveAuthorizedObservation(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  observationId: string
): Promise<void> {
  assertCanWriteDataset(actor.role);
  try {
    await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const res = await client.query(
          `UPDATE public.dataset_observations
           SET is_archived = true
           WHERE id = $1 AND dataset_id = $2 AND lab_id = $3 AND is_archived = false`,
          [observationId, datasetId, actor.labId]
        );
        if (res.rowCount === 0) {
          throw new AppError(404, 'OBSERVATION_NOT_FOUND', 'Gözlem kaydı bulunamadı.');
        }
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

async function computeValidationReport(
  client: PoolClient,
  labId: string,
  datasetId: string
): Promise<DatasetValidationReport> {
  const ds = await fetchDatasetSummaryById(client, labId, datasetId);
  if (!ds) {
    throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
  }
  const variables = await fetchDatasetVariables(client, labId, datasetId);
  const errors: ValidationIssueItem[] = [];
  const warnings: ValidationIssueItem[] = [];

  if (variables.length === 0) {
    errors.push({
      severity: 'error',
      code: 'NO_VARIABLES_DEFINED',
      message: 'Veri setinde en az bir değişken tanımlanmalıdır.',
    });
  }

  const obsRes = await client.query<{
    id: string;
    observation_code: string | null;
    experiment_id: string | null;
    experiment_group_id: string | null;
    experiment_replicate_id: string | null;
    sample_id: string | null;
  }>(
    `SELECT id, observation_code, experiment_id, experiment_group_id, experiment_replicate_id, sample_id
     FROM public.dataset_observations
     WHERE lab_id = $1 AND dataset_id = $2 AND is_archived = false
     ORDER BY created_at ASC`,
    [labId, datasetId]
  );

  if (obsRes.rowCount === 0) {
    errors.push({
      severity: 'error',
      code: 'NO_OBSERVATIONS',
      message: 'Veri setinde en az bir gözlem kaydı bulunmalıdır.',
    });
  }

  // Check duplicate sample+replicate combinations
  const seenSampleRep = new Set<string>();
  for (const obs of obsRes.rows) {
    if (obs.sample_id && obs.experiment_replicate_id) {
      const key = `${obs.sample_id}:${obs.experiment_replicate_id}`;
      if (seenSampleRep.has(key)) {
        warnings.push({
          severity: 'warning',
          code: 'DUPLICATE_SAMPLE_REPLICATE',
          message: 'Aynı numune ve tekerrür için birden fazla gözlem kaydı mevcut.',
          observationId: obs.id,
          observationCode: obs.observation_code,
        });
      }
      seenSampleRep.add(key);
    }
    if (ds.experimentId && obs.experiment_id && obs.experiment_id !== ds.experimentId) {
      errors.push({
        severity: 'error',
        code: 'INCONSISTENT_EXPERIMENT_LINK',
        message: 'Gözlem kaydının deney bağlantısı veri setinin deneyiyle uyuşmuyor.',
        observationId: obs.id,
        observationCode: obs.observation_code,
      });
    }
  }

  // Check missing required variables & optional missing warnings
  const measRes = await client.query<{
    observation_id: string;
    variable_id: string;
    is_missing: boolean;
  }>(
    `SELECT observation_id, variable_id, is_missing
     FROM public.dataset_measurements
     WHERE lab_id = $1 AND dataset_id = $2 AND is_deleted = false`,
    [labId, datasetId]
  );
  const measMap = new Map<string, boolean>();
  for (const m of measRes.rows) {
    measMap.set(`${m.observation_id}:${m.variable_id}`, !m.is_missing);
  }

  for (const obs of obsRes.rows) {
    for (const v of variables) {
      const hasVal = measMap.get(`${obs.id}:${v.id}`) ?? false;
      if (!hasVal) {
        if (v.isRequired) {
          errors.push({
            severity: 'error',
            code: 'MISSING_REQUIRED_MEASUREMENT',
            message: `Zorunlu değişken eksik: ${v.name} (${v.variableCode})`,
            observationId: obs.id,
            observationCode: obs.observation_code,
            variableId: v.id,
            variableCode: v.variableCode,
          });
        } else {
          warnings.push({
            severity: 'warning',
            code: 'MISSING_OPTIONAL_MEASUREMENT',
            message: `Ölçülmemiş değer: ${v.name} (${v.variableCode})`,
            observationId: obs.id,
            observationCode: obs.observation_code,
            variableId: v.id,
            variableCode: v.variableCode,
          });
        }
      }
    }
  }

  return {
    datasetId,
    isValid: errors.length === 0,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

export async function validateAuthorizedDataset(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  markValidatedIfClean = false
): Promise<DatasetValidationReport> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const report = await computeValidationReport(client, actor.labId, datasetId);
      if (markValidatedIfClean && report.isValid && WRITE_ROLES.has(actor.role)) {
        await client.query(
          `UPDATE public.scientific_datasets
           SET status = 'validated'
           WHERE id = $1 AND lab_id = $2 AND status = 'draft'`,
          [datasetId, actor.labId]
        );
      }
      return report;
    }
  );
}

export async function finalizeAuthorizedDataset(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string
): Promise<{ dataset: DatasetSummaryItem; validation: DatasetValidationReport }> {
  assertCanFinalizeDataset(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const validation = await computeValidationReport(client, actor.labId, datasetId);
        if (!validation.isValid) {
          throw new AppError(
            409,
            'DATASET_VALIDATION_FAILED',
            `Veri seti kesinleştirilemedi: ${validation.errorCount} doğrulama hatası çözümlenmelidir.`
          );
        }

        await client.query(
          `UPDATE public.scientific_datasets
           SET status = 'finalized', finalized_at = now(), finalized_by_user_id = $3
           WHERE id = $1 AND lab_id = $2`,
          [datasetId, actor.labId, actor.userId]
        );

        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.finalize',
          entityType: 'scientific_dataset',
          entityId: datasetId,
          ipAddress: actor.ipAddress,
        });

        const dataset = (await fetchDatasetSummaryById(client, actor.labId, datasetId))!;
        return { dataset, validation };
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function createAuthorizedRevision(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  parentDatasetId: string,
  reason: string
): Promise<DatasetSummaryItem> {
  assertCanWriteDataset(actor.role);
  if (!reason.trim()) {
    throw new AppError(400, 'REVISION_REASON_REQUIRED', 'Revizyon gerekçesi zorunludur.');
  }
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const parent = await fetchDatasetSummaryById(client, actor.labId, parentDatasetId);
        if (!parent) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Kaynak veri seti bulunamadı.');
        }
        if (parent.status !== 'finalized' && parent.status !== 'archived') {
          throw new AppError(
            409,
            'REVISION_REQUIRES_FINALIZED_DATASET',
            'Yalnızca kesinleştirilmiş veya arşivlenmiş veri setlerinden yeni revizyon oluşturulabilir.'
          );
        }

        const rootId = parent.rootDatasetId ?? parent.id;
        const maxRevRes = await client.query<{ max_rev: number }>(
          `SELECT COALESCE(MAX(revision_number), 1)::int AS max_rev
           FROM public.scientific_datasets
           WHERE lab_id = $1 AND (id = $2 OR root_dataset_id = $2)`,
          [actor.labId, rootId]
        );
        const nextRev = (maxRevRes.rows[0]?.max_rev ?? parent.revisionNumber) + 1;
        const baseCode = parent.datasetCode.replace(/-R\d+$/, '');
        const newCode = `${baseCode}-R${nextRev}`;

        const revCtxRes = await client.query<{ activity_id: string | null; scope_type: string }>(
          `SELECT activity_id, scope_type FROM public.scientific_datasets WHERE id = $1 AND lab_id = $2`,
          [parent.id, actor.labId]
        );
        const revActivityId = revCtxRes.rows[0]?.activity_id ?? null;
        await assertEffectivePermission(client, {
          labId: actor.labId,
          permissionKey: 'data.revise',
          projectId: parent.projectId,
          activityId: revActivityId,
        });
        const rawParentScope = revCtxRes.rows[0]?.scope_type ?? (parent.projectId ? 'project' : 'lab_unassigned');
        const revScopeType = rawParentScope === 'legacy_unassigned' ? 'lab_unassigned' : rawParentScope;

        const newDsRes = await client.query<{ id: string }>(
          `INSERT INTO public.scientific_datasets (
             lab_id, dataset_code, title, description, project_id, activity_id, scope_type, experiment_id, eln_entry_id,
             dataset_type, data_source, status, tags, metadata,
             revision_number, parent_dataset_id, root_dataset_id, revision_reason, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'draft', $12, $13,
             $14, $15, $16, $17, $18
           ) RETURNING id`,
          [
            actor.labId,
            newCode,
            parent.title,
            parent.description,
            parent.projectId,
            revActivityId,
            revScopeType,
            parent.experimentId,
            parent.elnEntryId,
            parent.datasetType,
            parent.dataSource,
            parent.tags,
            JSON.stringify(parent.metadata),
            nextRev,
            parent.id,
            rootId,
            reason.trim(),
            actor.userId,
          ]
        );
        const newDatasetId = newDsRes.rows[0]!.id;

        // Clone variables
        const parentVars = await fetchDatasetVariables(client, actor.labId, parent.id);
        const varIdMap = new Map<string, string>();
        for (const v of parentVars) {
          const vRes = await client.query<{ id: string }>(
            `INSERT INTO public.dataset_variables (
               lab_id, dataset_id, variable_code, name, description, data_type, unit,
               min_value, max_value, allowed_categories, decimal_precision, is_required,
               measurement_method, protocol_id, protocol_reference, is_derived, derivation_formula,
               sort_order, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
             RETURNING id`,
            [
              actor.labId,
              newDatasetId,
              v.variableCode,
              v.name,
              v.description,
              v.dataType,
              v.unit,
              v.minValue,
              v.maxValue,
              v.allowedCategories,
              v.decimalPrecision,
              v.isRequired,
              v.measurementMethod,
              v.protocolId,
              v.protocolReference,
              v.isDerived,
              v.derivationFormula ? JSON.stringify(v.derivationFormula) : null,
              v.sortOrder,
              actor.userId,
            ]
          );
          varIdMap.set(v.id, vRes.rows[0]!.id);
        }

        // Clone observations & non-deleted measurements
        const obsRows = await client.query<{
          id: string;
          observation_code: string | null;
          experiment_id: string | null;
          experiment_group_id: string | null;
          experiment_replicate_id: string | null;
          sample_id: string | null;
          equipment_usage_log_id: string | null;
          eln_entry_id: string | null;
          observed_at: string;
          observed_by_user_id: string;
          notes: string | null;
        }>(
          `SELECT id, observation_code, experiment_id, experiment_group_id, experiment_replicate_id,
                  sample_id, equipment_usage_log_id, eln_entry_id, observed_at, observed_by_user_id, notes
           FROM public.dataset_observations
           WHERE lab_id = $1 AND dataset_id = $2 AND is_archived = false`,
          [actor.labId, parent.id]
        );
        const obsIdMap = new Map<string, string>();
        for (const o of obsRows.rows) {
          const oRes = await client.query<{ id: string }>(
            `INSERT INTO public.dataset_observations (
               lab_id, dataset_id, observation_code, experiment_id, experiment_group_id,
               experiment_replicate_id, sample_id, equipment_usage_log_id, eln_entry_id,
               observed_at, observed_by_user_id, notes
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             RETURNING id`,
            [
              actor.labId,
              newDatasetId,
              o.observation_code,
              o.experiment_id,
              o.experiment_group_id,
              o.experiment_replicate_id,
              o.sample_id,
              o.equipment_usage_log_id,
              o.eln_entry_id,
              o.observed_at,
              o.observed_by_user_id,
              o.notes,
            ]
          );
          obsIdMap.set(o.id, oRes.rows[0]!.id);
        }

        const measRows = await client.query<{
          observation_id: string;
          variable_id: string;
          is_missing: boolean;
          value_integer: string | null;
          value_numeric: string | null;
          value_text: string | null;
          value_boolean: boolean | null;
          value_date: string | null;
          value_categorical: string | null;
          measured_at: string;
          measured_by_user_id: string;
          notes: string | null;
          data_origin: MeasurementDataOrigin;
          transformation_description: string | null;
        }>(
          `SELECT observation_id, variable_id, is_missing, value_integer, value_numeric,
                  value_text, value_boolean, value_date::text, value_categorical,
                  measured_at, measured_by_user_id, notes, data_origin, transformation_description
           FROM public.dataset_measurements
           WHERE lab_id = $1 AND dataset_id = $2 AND is_deleted = false`,
          [actor.labId, parent.id]
        );
        for (const m of measRows.rows) {
          const newObsId = obsIdMap.get(m.observation_id);
          const newVarId = varIdMap.get(m.variable_id);
          if (!newObsId || !newVarId) continue;
          await client.query(
            `INSERT INTO public.dataset_measurements (
               lab_id, dataset_id, observation_id, variable_id, is_missing,
               value_integer, value_numeric, value_text, value_boolean, value_date, value_categorical,
               measured_at, measured_by_user_id, notes, data_origin, transformation_description
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
            [
              actor.labId,
              newDatasetId,
              newObsId,
              newVarId,
              m.is_missing,
              m.value_integer,
              m.value_numeric,
              m.value_text,
              m.value_boolean,
              m.value_date,
              m.value_categorical,
              m.measured_at,
              m.measured_by_user_id,
              m.notes,
              m.data_origin,
              m.transformation_description,
            ]
          );
        }

        await client.query(
          `INSERT INTO public.dataset_revisions (
             lab_id, root_dataset_id, parent_dataset_id, new_dataset_id, revision_number, reason, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [actor.labId, rootId, parent.id, newDatasetId, nextRev, reason.trim(), actor.userId]
        );

        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.revision.create',
          entityType: 'scientific_dataset',
          entityId: newDatasetId,
          ipAddress: actor.ipAddress,
          details: { parentDatasetId: parent.id, revisionNumber: nextRev, reason: reason.trim() },
        });

        return (await fetchDatasetSummaryById(client, actor.labId, newDatasetId))!;
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function createAuthorizedDerivedVariable(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  input: {
    variableCode: string;
    name: string;
    description?: string | null;
    unit?: string | null;
    decimalPrecision?: number | null;
    formula: DerivationFormulaSpec;
  }
): Promise<{ variable: DatasetVariableItem; computedCount: number }> {
  assertCanWriteDataset(actor.role);
  if (input.formula.sourceVariableCodes.length === 0) {
    throw new AppError(400, 'INVALID_DERIVED_FORMULA', 'En az bir kaynak değişken belirtilmelidir.');
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const vars = await fetchDatasetVariables(client, actor.labId, datasetId);
        const varByCode = new Map(vars.map((v) => [v.variableCode, v]));
        const sourceVars: DatasetVariableItem[] = [];
        for (const code of input.formula.sourceVariableCodes) {
          const sv = varByCode.get(code);
          if (!sv) {
            throw new AppError(404, 'SOURCE_VARIABLE_NOT_FOUND', `Kaynak değişken bulunamadı: ${code}`);
          }
          if (sv.dataType !== 'integer' && sv.dataType !== 'decimal') {
            throw new AppError(
              400,
              'INVALID_SOURCE_VARIABLE_TYPE',
              `Türetilmiş hesaplamalar yalnızca sayısal değişkenler üzerinde yapılabilir: ${code}`
            );
          }
          sourceVars.push(sv);
        }

        if (
          (input.formula.operation === 'ratio' ||
            input.formula.operation === 'percent' ||
            input.formula.operation === 'diff') &&
          sourceVars.length !== 2
        ) {
          throw new AppError(
            400,
            'INVALID_DERIVED_FORMULA',
            `${input.formula.operation} işlemi tam olarak 2 kaynak değişken gerektirir.`
          );
        }

        const precision = input.decimalPrecision ?? 4;
        const varRes = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_variables (
             lab_id, dataset_id, variable_code, name, description, data_type, unit,
             decimal_precision, is_required, is_derived, derivation_formula,
             sort_order, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, 'decimal', $6, $7, false, true, $8, $9, $10)
           RETURNING id`,
          [
            actor.labId,
            datasetId,
            input.variableCode.trim(),
            input.name.trim(),
            input.description?.trim() || null,
            input.unit?.trim() || null,
            precision,
            JSON.stringify(input.formula),
            vars.length + 1,
            actor.userId,
          ]
        );
        const newVarId = varRes.rows[0]!.id;
        const sourceVarIds = sourceVars.map((v) => v.id);

        const obsRows = await client.query<{ id: string }>(
          `SELECT id FROM public.dataset_observations WHERE lab_id = $1 AND dataset_id = $2 AND is_archived = false`,
          [actor.labId, datasetId]
        );
        const measRows = await client.query<{
          observation_id: string;
          variable_id: string;
          is_missing: boolean;
          value_integer: string | null;
          value_numeric: string | null;
        }>(
          `SELECT observation_id, variable_id, is_missing, value_integer, value_numeric
           FROM public.dataset_measurements
           WHERE lab_id = $1 AND dataset_id = $2 AND variable_id = ANY($3::uuid[]) AND is_deleted = false`,
          [actor.labId, datasetId, sourceVarIds]
        );

        const valMap = new Map<string, number>();
        for (const m of measRows.rows) {
          if (m.is_missing) continue;
          const num =
            m.value_numeric !== null
              ? Number(m.value_numeric)
              : m.value_integer !== null
                ? Number(m.value_integer)
                : null;
          if (num !== null) {
            valMap.set(`${m.observation_id}:${m.variable_id}`, num);
          }
        }

        let computedCount = 0;
        for (const obs of obsRows.rows) {
          const nums = sourceVarIds.map((id) => valMap.get(`${obs.id}:${id}`));
          if (nums.some((n) => n === undefined)) {
            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing,
                 measured_by_user_id, data_origin, transformation_description, source_variable_ids
               ) VALUES ($1, $2, $3, $4, true, $5, 'derived', $6, $7)`,
              [
                actor.labId,
                datasetId,
                obs.id,
                newVarId,
                actor.userId,
                input.formula.description,
                sourceVarIds,
              ]
            );
            continue;
          }
          const vals = nums as number[];
          let computed: number | null = null;
          switch (input.formula.operation) {
            case 'ratio':
              computed = vals[1] === 0 ? null : vals[0]! / vals[1]!;
              break;
            case 'percent':
              computed = vals[1] === 0 ? null : (vals[0]! / vals[1]!) * 100;
              break;
            case 'diff':
              computed = vals[0]! - vals[1]!;
              break;
            case 'sum':
              computed = vals.reduce((a, b) => a + b, 0);
              break;
            case 'avg':
              computed = vals.reduce((a, b) => a + b, 0) / vals.length;
              break;
            case 'product':
              computed = vals.reduce((a, b) => a * b, 1);
              break;
            case 'scale':
              computed = vals[0]! * (input.formula.factor ?? 1) + (input.formula.offset ?? 0);
              break;
          }

          if (computed === null || !Number.isFinite(computed)) {
            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing,
                 measured_by_user_id, notes, data_origin, transformation_description, source_variable_ids
               ) VALUES ($1, $2, $3, $4, true, $5, 'Sıfıra bölme nedeniyle hesaplanamadı', 'derived', $6, $7)`,
              [
                actor.labId,
                datasetId,
                obs.id,
                newVarId,
                actor.userId,
                input.formula.description,
                sourceVarIds,
              ]
            );
          } else {
            const rounded = Number(computed.toFixed(precision));
            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing, value_numeric,
                 measured_by_user_id, data_origin, transformation_description, source_variable_ids
               ) VALUES ($1, $2, $3, $4, false, $5, $6, 'derived', $7, $8)`,
              [
                actor.labId,
                datasetId,
                obs.id,
                newVarId,
                rounded,
                actor.userId,
                input.formula.description,
                sourceVarIds,
              ]
            );
            computedCount += 1;
          }
        }

        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.variable.derive',
          entityType: 'dataset_variable',
          entityId: newVarId,
          ipAddress: actor.ipAddress,
          details: { datasetId, variableCode: input.variableCode, operation: input.formula.operation, computedCount },
        });

        const updatedVars = await fetchDatasetVariables(client, actor.labId, datasetId);
        return { variable: updatedVars.find((v) => v.id === newVarId)!, computedCount };
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function previewAuthorizedCsvImport(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  input: {
    fileName: string;
    csvContent: string;
    delimiter?: ',' | ';' | null;
    decimalSeparator?: '.' | ',' | null;
    mappings?: CsvColumnMappingInput[];
  }
): Promise<CsvImportPreviewResult> {
  assertCanWriteDataset(actor.role);
  const parsed = parseCsvContent(input.csvContent, input.delimiter ?? null);
  const decimalSep: '.' | ',' = input.decimalSeparator ?? parsed.decimalSeparator;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const ds = await fetchDatasetSummaryById(client, actor.labId, datasetId);
      if (!ds) {
        throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
      }
      const vars = await fetchDatasetVariables(client, actor.labId, datasetId);
      const varMap = new Map(vars.map((v) => [v.id, v]));

      const errors: CsvImportPreviewResult['errors'] = [];
      if (parsed.duplicateHeaders.length > 0) {
        errors.push({
          rowNumber: 1,
          columnName: parsed.duplicateHeaders[0]!,
          rawValue: parsed.duplicateHeaders[0]!,
          errorCode: 'DUPLICATE_CSV_HEADER',
          errorMessage: `Yinelenen sütun başlığı: ${parsed.duplicateHeaders.join(', ')}`,
        });
      }

      const mappings = input.mappings ?? [];
      const headerIndexMap = new Map<string, number>();
      parsed.headers.forEach((h, idx) => headerIndexMap.set(h, idx));

      let errorRowsCount = 0;
      for (let rIdx = 0; rIdx < parsed.rows.length; rIdx += 1) {
        const row = parsed.rows[rIdx]!;
        let rowHasError = false;
        const rowNumber = rIdx + 2; // 1-indexed including header

        for (const map of mappings) {
          if (map.targetType === 'ignore') continue;
          const colIdx = headerIndexMap.get(map.csvColumn);
          if (colIdx === undefined) continue;
          const cellVal = row[colIdx] ?? '';

          if (map.targetType === 'observedAt' && cellVal) {
            if (Number.isNaN(Date.parse(cellVal))) {
              rowHasError = true;
              errors.push({
                rowNumber,
                columnName: map.csvColumn,
                rawValue: cellVal,
                errorCode: 'INVALID_DATE',
                errorMessage: 'Geçersiz gözlem tarihi formatı.',
              });
            }
          } else if (map.targetType === 'variable') {
            const targetVar: DatasetVariableItem | null = map.variableId
              ? (varMap.get(map.variableId) ?? null)
              : map.newVariable
                ? ({
                    id: 'preview',
                    labId: actor.labId,
                    datasetId,
                    variableCode: map.newVariable.variableCode,
                    name: map.newVariable.name,
                    description: null,
                    dataType: map.newVariable.dataType,
                    unit: map.newVariable.unit ?? null,
                    minValue: map.newVariable.minValue ?? null,
                    maxValue: map.newVariable.maxValue ?? null,
                    allowedCategories: map.newVariable.allowedCategories ?? null,
                    decimalPrecision: map.newVariable.decimalPrecision ?? null,
                    isRequired: map.newVariable.isRequired ?? false,
                    measurementMethod: null,
                    protocolId: null,
                    protocolCode: null,
                    protocolReference: null,
                    isDerived: false,
                    derivationFormula: null,
                    sortOrder: 0,
                    createdByUserId: actor.userId,
                    createdByName: '',
                    createdAt: '',
                    updatedAt: '',
                  })
                : null;
            if (!targetVar) continue;
            if (cellVal === '' && targetVar.isRequired) {
              rowHasError = true;
              errors.push({
                rowNumber,
                columnName: map.csvColumn,
                rawValue: '',
                errorCode: 'MISSING_REQUIRED_VALUE',
                errorMessage: `Zorunlu alan boş bırakılamaz: ${targetVar.name}`,
              });
            } else if (cellVal !== '') {
              try {
                normalizeMeasurementInput(targetVar, cellVal, false, decimalSep);
              } catch (err) {
                rowHasError = true;
                errors.push({
                  rowNumber,
                  columnName: map.csvColumn,
                  rawValue: cellVal,
                  errorCode: err instanceof AppError ? err.code : 'INVALID_VALUE',
                  errorMessage: err instanceof Error ? err.message : 'Geçersiz değer',
                });
              }
            }
          }
        }
        if (rowHasError) errorRowsCount += 1;
      }

      const sampleRows = parsed.rows.slice(0, 10).map((row) => {
        const obj: Record<string, string> = {};
        parsed.headers.forEach((h, i) => {
          obj[h] = row[i] ?? '';
        });
        return obj;
      });

      return {
        fileName: input.fileName,
        detectedDelimiter: parsed.delimiter,
        detectedDecimalSeparator: decimalSep,
        delimiterAmbiguous: parsed.delimiterAmbiguous,
        decimalAmbiguous: input.decimalSeparator ? false : parsed.decimalAmbiguous,
        headers: parsed.headers,
        duplicateHeaders: parsed.duplicateHeaders,
        totalRows: parsed.rows.length,
        validRows: parsed.rows.length - errorRowsCount,
        errorRows: errorRowsCount,
        sampleRows,
        errors: errors.slice(0, 200),
      };
    }
  );
}

export async function commitAuthorizedCsvImport(
  pool: DbPool,
  actor: DatasetWriteActorParams,
  datasetId: string,
  input: {
    fileName: string;
    csvContent: string;
    delimiter: ',' | ';';
    decimalSeparator: '.' | ',';
    mappings: CsvColumnMappingInput[];
  }
): Promise<{ batch: DatasetImportBatchItem; importedObservations: number }> {
  assertCanWriteDataset(actor.role);
  const parsed = parseCsvContent(input.csvContent, input.delimiter);
  if (parsed.duplicateHeaders.length > 0) {
    throw new AppError(
      400,
      'DUPLICATE_CSV_HEADER',
      `Yinelenen sütun başlıkları içe aktarılamaz: ${parsed.duplicateHeaders.join(', ')}`
    );
  }

  // First validate via preview
  const preview = await previewAuthorizedCsvImport(pool, actor, datasetId, {
    fileName: input.fileName,
    csvContent: input.csvContent,
    delimiter: input.delimiter,
    decimalSeparator: input.decimalSeparator,
    mappings: input.mappings,
  });

  if (preview.errorRows > 0 || preview.errors.length > 0) {
    // Persist failed batch & error rows cleanly without creating partial observations/measurements
    await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const batchRes = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_import_batches (
             lab_id, dataset_id, file_name, delimiter, decimal_separator,
             total_rows, success_rows, error_rows, status, imported_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, 'failed', $8)
           RETURNING id`,
          [
            actor.labId,
            datasetId,
            input.fileName,
            input.delimiter,
            input.decimalSeparator,
            preview.totalRows,
            preview.errorRows,
            actor.userId,
          ]
        );
        const batchId = batchRes.rows[0]!.id;
        for (const errItem of preview.errors) {
          await client.query(
            `INSERT INTO public.dataset_import_errors (
               lab_id, batch_id, row_number, column_name, raw_value, error_code, error_message
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              actor.labId,
              batchId,
              errItem.rowNumber,
              errItem.columnName,
              errItem.rawValue,
              errItem.errorCode,
              errItem.errorMessage,
            ]
          );
        }
      }
    );
    throw new AppError(
      400,
      'CSV_IMPORT_VALIDATION_FAILED',
      `CSV içe aktarma doğrulaması başarısız: ${preview.errorRows} hatalı satır bulundu. Hiçbir veri kaydedilmedi.`
    );
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const ds = await fetchDatasetSummaryById(client, actor.labId, datasetId);
        if (!ds) {
          throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
        }

        // Create any new variables declared in mapping
        const vars = await fetchDatasetVariables(client, actor.labId, datasetId);
        const varMap = new Map(vars.map((v) => [v.id, v]));
        const mappingVarId = new Map<string, DatasetVariableItem>();

        for (const map of input.mappings) {
          if (map.targetType !== 'variable') continue;
          if (map.variableId) {
            const found = varMap.get(map.variableId);
            if (!found) {
              throw new AppError(404, 'VARIABLE_NOT_FOUND', `Değişken bulunamadı: ${map.variableId}`);
            }
            mappingVarId.set(map.csvColumn, found);
          } else if (map.newVariable) {
            const vRes = await client.query<{ id: string }>(
              `INSERT INTO public.dataset_variables (
                 lab_id, dataset_id, variable_code, name, data_type, unit,
                 min_value, max_value, allowed_categories, decimal_precision, is_required,
                 sort_order, created_by_user_id
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
               RETURNING id`,
              [
                actor.labId,
                datasetId,
                map.newVariable.variableCode.trim(),
                map.newVariable.name.trim(),
                map.newVariable.dataType,
                map.newVariable.unit?.trim() || null,
                map.newVariable.minValue ?? null,
                map.newVariable.maxValue ?? null,
                map.newVariable.allowedCategories ?? null,
                map.newVariable.decimalPrecision ?? null,
                map.newVariable.isRequired ?? false,
                vars.length + mappingVarId.size + 1,
                actor.userId,
              ]
            );
            const allVars = await fetchDatasetVariables(client, actor.labId, datasetId);
            mappingVarId.set(map.csvColumn, allVars.find((v) => v.id === vRes.rows[0]!.id)!);
          }
        }

        // Lookup sample codes if mapped
        const sampleCol = input.mappings.find((m) => m.targetType === 'sampleCode')?.csvColumn;
        const sampleIdByCode = new Map<string, string>();
        if (sampleCol) {
          const sRes = await client.query<{ id: string; sample_code: string }>(
            `SELECT id, sample_code FROM public.samples WHERE lab_id = $1`,
            [actor.labId]
          );
          for (const s of sRes.rows) {
            sampleIdByCode.set(s.sample_code, s.id);
          }
        }

        const headerIndexMap = new Map<string, number>();
        parsed.headers.forEach((h, idx) => headerIndexMap.set(h, idx));

        const obsCodeCol = input.mappings.find((m) => m.targetType === 'observationCode')?.csvColumn;
        const obsAtCol = input.mappings.find((m) => m.targetType === 'observedAt')?.csvColumn;
        const notesCol = input.mappings.find((m) => m.targetType === 'notes')?.csvColumn;

        let importedObservations = 0;
        for (const row of parsed.rows) {
          const obsCode = obsCodeCol ? (row[headerIndexMap.get(obsCodeCol)!] || null) : null;
          const obsAtRaw = obsAtCol ? (row[headerIndexMap.get(obsAtCol)!] || null) : null;
          const notes = notesCol ? (row[headerIndexMap.get(notesCol)!] || null) : null;
          const sampleCodeVal = sampleCol ? (row[headerIndexMap.get(sampleCol)!] || null) : null;
          let sampleId: string | null = null;
          if (sampleCodeVal) {
            sampleId = sampleIdByCode.get(sampleCodeVal) ?? null;
            if (!sampleId) {
              throw new AppError(
                400,
                'SAMPLE_CODE_NOT_FOUND',
                `Numune kodu aktif laboratuvarda bulunamadı: ${sampleCodeVal}`
              );
            }
          }

          const obsInsert = await client.query<{ id: string }>(
            `INSERT INTO public.dataset_observations (
               lab_id, dataset_id, observation_code, experiment_id, sample_id, eln_entry_id,
               observed_at, observed_by_user_id, notes
             ) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8, $9)
             RETURNING id`,
            [
              actor.labId,
              datasetId,
              obsCode,
              ds.experimentId,
              sampleId,
              ds.elnEntryId,
              obsAtRaw ? new Date(obsAtRaw).toISOString() : null,
              actor.userId,
              notes,
            ]
          );
          const obsId = obsInsert.rows[0]!.id;
          importedObservations += 1;

          for (const [csvCol, variable] of mappingVarId.entries()) {
            const colIdx = headerIndexMap.get(csvCol);
            if (colIdx === undefined) continue;
            const cellVal = row[colIdx] ?? '';
            const parsedVal = normalizeMeasurementInput(
              variable,
              cellVal,
              cellVal === '',
              input.decimalSeparator
            );
            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing,
                 value_integer, value_numeric, value_text, value_boolean, value_date, value_categorical,
                 measured_by_user_id, data_origin
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'csv_import')`,
              [
                actor.labId,
                datasetId,
                obsId,
                variable.id,
                parsedVal.isMissing,
                parsedVal.valueInteger,
                parsedVal.valueNumeric,
                parsedVal.valueText,
                parsedVal.valueBoolean,
                parsedVal.valueDate,
                parsedVal.valueCategorical,
                actor.userId,
              ]
            );
          }
        }

        const batchRes = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_import_batches (
             lab_id, dataset_id, file_name, delimiter, decimal_separator,
             total_rows, success_rows, error_rows, status, imported_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'committed', $8)
           RETURNING id`,
          [
            actor.labId,
            datasetId,
            input.fileName,
            input.delimiter,
            input.decimalSeparator,
            parsed.rows.length,
            importedObservations,
            actor.userId,
          ]
        );
        const batchId = batchRes.rows[0]!.id;

        await recordAuditLog(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          action: 'dataset.csv_import.commit',
          entityType: 'dataset_import_batch',
          entityId: batchId,
          ipAddress: actor.ipAddress,
          details: { datasetId, fileName: input.fileName, importedObservations },
        });

        const batchRowRes = await client.query<DatasetImportBatchItem>(
          `SELECT
             b.id, b.lab_id AS "labId", b.dataset_id AS "datasetId", b.file_name AS "fileName",
             b.delimiter, b.decimal_separator AS "decimalSeparator", b.total_rows AS "totalRows",
             b.success_rows AS "successRows", b.error_rows AS "errorRows", b.status,
             b.imported_by_user_id AS "importedByUserId", u.full_name AS "importedByName",
             b.created_at AS "createdAt"
           FROM public.dataset_import_batches b
           JOIN public.users u ON u.id = b.imported_by_user_id
           WHERE b.id = $1`,
          [batchId]
        );

        return { batch: batchRowRes.rows[0]!, importedObservations };
      }
    );
  } catch (err) {
    mapPgError(err);
  }
}

export async function exportAuthorizedDatasetCsv(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    datasetId: string;
    delimiter?: ',' | ';';
    decimalSeparator?: '.' | ',';
  }
): Promise<{ fileName: string; csvContent: string }> {
  const delimiter: ',' | ';' = params.delimiter ?? ',';
  const decimalSep: '.' | ',' = params.decimalSeparator ?? '.';

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const ds = await fetchDatasetSummaryById(client, params.labId, params.datasetId);
      if (!ds) {
        throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
      }
      const variables = await fetchDatasetVariables(client, params.labId, params.datasetId);

      const obsRes = await client.query<{
        id: string;
        observationCode: string | null;
        experimentCode: string | null;
        experimentGroupName: string | null;
        replicateNumber: number | null;
        sampleCode: string | null;
        equipmentCode: string | null;
        elnEntryCode: string | null;
        observedAt: string;
        notes: string | null;
      }>(
        `SELECT
           o.id,
           o.observation_code AS "observationCode",
           e.experiment_code AS "experimentCode",
           eg.name AS "experimentGroupName",
           er.replicate_number AS "replicateNumber",
           s.sample_code AS "sampleCode",
           eq.equipment_code AS "equipmentCode",
           eln.entry_code AS "elnEntryCode",
           o.observed_at::text AS "observedAt",
           o.notes
         FROM public.dataset_observations o
         LEFT JOIN public.experiments e ON e.id = o.experiment_id
         LEFT JOIN public.experiment_groups eg ON eg.id = o.experiment_group_id
         LEFT JOIN public.experiment_replicates er ON er.id = o.experiment_replicate_id
         LEFT JOIN public.samples s ON s.id = o.sample_id
         LEFT JOIN public.equipment_usage_logs eul ON eul.id = o.equipment_usage_log_id
         LEFT JOIN public.equipment eq ON eq.id = eul.equipment_id
         LEFT JOIN public.eln_entries eln ON eln.id = o.eln_entry_id
         WHERE o.lab_id = $1 AND o.dataset_id = $2 AND o.is_archived = false
         ORDER BY o.observed_at ASC, o.created_at ASC`,
        [params.labId, params.datasetId]
      );

      const measRes = await client.query<{
        observation_id: string;
        variable_id: string;
        is_missing: boolean;
        value_integer: string | null;
        value_numeric: string | null;
        value_text: string | null;
        value_boolean: boolean | null;
        value_date: string | null;
        value_categorical: string | null;
        data_origin: MeasurementDataOrigin;
      }>(
        `SELECT observation_id, variable_id, is_missing, value_integer, value_numeric,
                value_text, value_boolean, value_date::text, value_categorical, data_origin
         FROM public.dataset_measurements
         WHERE lab_id = $1 AND dataset_id = $2 AND is_deleted = false`,
        [params.labId, params.datasetId]
      );

      const measLookup = new Map<string, (typeof measRes.rows)[number]>();
      for (const m of measRes.rows) {
        measLookup.set(`${m.observation_id}:${m.variable_id}`, m);
      }

      const headers = [
        'observation_code',
        'experiment_code',
        'experiment_group',
        'replicate_number',
        'sample_code',
        'equipment_code',
        'eln_entry_code',
        'observed_at',
        ...variables.flatMap((v) => [
          v.unit ? `${v.name} (${v.unit})` : v.name,
          `${v.variableCode}_origin`,
        ]),
        'notes',
      ];

      const lines: string[] = [headers.map((h) => sanitizeCsvCell(h, delimiter)).join(delimiter)];

      for (const obs of obsRes.rows) {
        const cells: Array<string | number | boolean | null> = [
          obs.observationCode,
          obs.experimentCode,
          obs.experimentGroupName,
          obs.replicateNumber,
          obs.sampleCode,
          obs.equipmentCode,
          obs.elnEntryCode,
          obs.observedAt,
        ];

        for (const v of variables) {
          const m = measLookup.get(`${obs.id}:${v.id}`);
          if (!m || m.is_missing) {
            // Missing value is strictly empty string, NEVER 0
            cells.push('');
            cells.push(m?.data_origin ?? '');
            continue;
          }
          let outVal: string | number | boolean | null = '';
          if (v.dataType === 'integer') {
            outVal = m.value_integer !== null ? Number(m.value_integer) : '';
          } else if (v.dataType === 'decimal') {
            if (m.value_numeric !== null) {
              const str = String(Number(m.value_numeric));
              outVal = decimalSep === ',' ? str.replace('.', ',') : str;
            }
          } else if (v.dataType === 'boolean') {
            outVal = m.value_boolean;
          } else if (v.dataType === 'date') {
            outVal = m.value_date;
          } else if (v.dataType === 'categorical') {
            outVal = m.value_categorical;
          } else {
            outVal = m.value_text;
          }
          cells.push(outVal);
          cells.push(m.data_origin);
        }

        cells.push(obs.notes);
        lines.push(cells.map((c) => sanitizeCsvCell(c, delimiter)).join(delimiter));
      }

      return {
        fileName: `${ds.datasetCode}.csv`,
        csvContent: `\uFEFF${lines.join('\r\n')}`,
      };
    }
  );
}

export async function exportAuthorizedDataDictionaryCsv(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    datasetId: string;
    delimiter?: ',' | ';';
  }
): Promise<{ fileName: string; csvContent: string }> {
  const delimiter: ',' | ';' = params.delimiter ?? ',';
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const ds = await fetchDatasetSummaryById(client, params.labId, params.datasetId);
      if (!ds) {
        throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
      }
      const variables = await fetchDatasetVariables(client, params.labId, params.datasetId);
      const headers = [
        'variable_code',
        'name',
        'description',
        'data_type',
        'unit',
        'min_value',
        'max_value',
        'allowed_categories',
        'decimal_precision',
        'is_required',
        'is_derived',
        'derivation_description',
        'measurement_method',
        'protocol_reference',
      ];
      const lines: string[] = [headers.map((h) => sanitizeCsvCell(h, delimiter)).join(delimiter)];
      for (const v of variables) {
        const row = [
          v.variableCode,
          v.name,
          v.description,
          v.dataType,
          v.unit,
          v.minValue,
          v.maxValue,
          v.allowedCategories ? v.allowedCategories.join('|') : '',
          v.decimalPrecision,
          v.isRequired,
          v.isDerived,
          v.derivationFormula?.description ?? '',
          v.measurementMethod,
          v.protocolReference ?? v.protocolCode ?? '',
        ];
        lines.push(row.map((c) => sanitizeCsvCell(c, delimiter)).join(delimiter));
      }
      return {
        fileName: `${ds.datasetCode}-data-dictionary.csv`,
        csvContent: `\uFEFF${lines.join('\r\n')}`,
      };
    }
  );
}

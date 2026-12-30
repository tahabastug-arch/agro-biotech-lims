import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { enforceComplianceSignatureIfRequiredInTx } from '../compliance/compliance.service.js';
import type { InlineSignatureInput } from '../compliance/compliance.types.js';
import type { LabRole } from '../labs/labs.types.js';
import { listActiveLabResearchers } from '../samples/samples.service.js';
import type {
  CreateElnCorrectionInput,
  CreateElnEntryInput,
  CreateProtocolInput,
  CreateProtocolVersionInput,
  ElnCorrectionSummaryItem,
  ElnEntryDetailItem,
  ElnEntryItem,
  ElnEntrySampleLinkItem,
  ElnEntryStatus,
  ElnEntryType,
  ElnMeasurementItem,
  ElnPaginationMeta,
  ElnWriteActorParams,
  ListElnEntriesParams,
  ListProtocolsParams,
  ProtocolChemicalItem,
  ProtocolDetailItem,
  ProtocolEquipmentItem,
  ProtocolItem,
  ProtocolMaterialItem,
  ProtocolStatus,
  ProtocolStepItem,
  ProtocolVersionItem,
  UpdateElnEntryInput,
  UpdateProtocolInput,
} from './eln.types.js';

interface ProtocolRow {
  id: string;
  lab_id: string;
  protocol_code: string;
  title: string;
  description: string | null;
  purpose: string | null;
  category: string;
  organism_or_material: string | null;
  status: ProtocolStatus;
  current_version_number: number;
  created_by_user_id: string;
  created_by_name: string;
  archived_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ProtocolVersionRow {
  id: string;
  protocol_id: string;
  lab_id: string;
  version_number: number;
  title_snapshot: string;
  change_summary: string | null;
  steps: ProtocolStepItem[];
  materials: ProtocolMaterialItem[];
  chemicals: ProtocolChemicalItem[];
  equipment: ProtocolEquipmentItem[];
  parameters: Record<string, unknown>;
  notes: string | null;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
}

interface ElnEntryRow {
  id: string;
  lab_id: string;
  experiment_id: string;
  experiment_code: string;
  experiment_title: string;
  project_id: string;
  project_code: string;
  entry_code: string;
  title: string;
  entry_type: ElnEntryType;
  content: string;
  recorded_at: Date | string;
  protocol_id: string | null;
  protocol_code: string | null;
  protocol_title: string | null;
  protocol_version_id: string | null;
  protocol_version_number: number | null;
  materials_and_equipment: string | null;
  observations_and_results: string | null;
  measurements: ElnMeasurementItem[];
  tags: string[];
  status: ElnEntryStatus;
  is_correction: boolean;
  corrects_entry_id: string | null;
  corrects_entry_code: string | null;
  corrects_entry_title: string | null;
  correction_reason: string | null;
  finalized_at: Date | string | null;
  finalized_by_user_id: string | null;
  finalized_by_name: string | null;
  archived_at: Date | string | null;
  archived_by_user_id: string | null;
  archive_reason: string | null;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  correction_count?: number;
}

interface ElnSampleLinkRow {
  id: string;
  eln_entry_id: string;
  sample_id: string;
  sample_code: string;
  sample_name: string;
  sample_type: string;
  notes: string | null;
  linked_at: Date | string;
  linked_by_user_id: string;
  linked_by_name: string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toIso(value);
}

function isPgUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}

function assertWriteRoleAllowed(userRole: LabRole, code: 'ELN_WRITE_FORBIDDEN' | 'PROTOCOL_WRITE_FORBIDDEN'): void {
  if (userRole === 'viewer') {
    throw new AppError(
      403,
      code,
      'Gözlemci (viewer) rolündeki kullanıcılar bu kayıtları oluşturamaz veya değiştiremez.'
    );
  }
}

function assertDbContextMatches(
  dbContext: { userId: string; labId: string },
  expected: { userId: string; labId: string }
): void {
  if (dbContext.userId !== expected.userId || dbContext.labId !== expected.labId) {
    throw new AppError(
      403,
      'SESSION_IDENTITY_MISMATCH',
      'Oturum kimliği ile işlem bağlamı uyuşmuyor.'
    );
  }
}

function mapProtocolRow(row: ProtocolRow): ProtocolItem {
  return {
    id: row.id,
    labId: row.lab_id,
    protocolCode: row.protocol_code,
    title: row.title,
    description: row.description,
    purpose: row.purpose,
    category: row.category,
    organismOrMaterial: row.organism_or_material,
    status: row.status,
    currentVersionNumber: Number(row.current_version_number),
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    archivedAt: toNullableIso(row.archived_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapProtocolVersionRow(row: ProtocolVersionRow): ProtocolVersionItem {
  return {
    id: row.id,
    protocolId: row.protocol_id,
    labId: row.lab_id,
    versionNumber: Number(row.version_number),
    titleSnapshot: row.title_snapshot,
    changeSummary: row.change_summary,
    steps: Array.isArray(row.steps) ? row.steps : [],
    materials: Array.isArray(row.materials) ? row.materials : [],
    chemicals: Array.isArray(row.chemicals) ? row.chemicals : [],
    equipment: Array.isArray(row.equipment) ? row.equipment : [],
    parameters: row.parameters && typeof row.parameters === 'object' ? row.parameters : {},
    notes: row.notes,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
  };
}

function mapElnEntryRow(
  row: ElnEntryRow,
  linkedSamples: ElnEntrySampleLinkItem[] = []
): ElnEntryItem {
  return {
    id: row.id,
    labId: row.lab_id,
    experimentId: row.experiment_id,
    experimentCode: row.experiment_code,
    experimentTitle: row.experiment_title,
    projectId: row.project_id,
    projectCode: row.project_code,
    entryCode: row.entry_code,
    title: row.title,
    entryType: row.entry_type,
    content: row.content,
    recordedAt: toIso(row.recorded_at),
    protocolId: row.protocol_id,
    protocolCode: row.protocol_code,
    protocolTitle: row.protocol_title,
    protocolVersionId: row.protocol_version_id,
    protocolVersionNumber:
      row.protocol_version_number !== null && row.protocol_version_number !== undefined
        ? Number(row.protocol_version_number)
        : null,
    materialsAndEquipment: row.materials_and_equipment,
    observationsAndResults: row.observations_and_results,
    measurements: Array.isArray(row.measurements) ? row.measurements : [],
    tags: Array.isArray(row.tags) ? row.tags : [],
    status: row.status,
    isCorrection: Boolean(row.is_correction),
    correctsEntryId: row.corrects_entry_id,
    correctsEntryCode: row.corrects_entry_code,
    correctsEntryTitle: row.corrects_entry_title,
    correctionReason: row.correction_reason,
    finalizedAt: toNullableIso(row.finalized_at),
    finalizedByUserId: row.finalized_by_user_id,
    finalizedByName: row.finalized_by_name,
    archivedAt: toNullableIso(row.archived_at),
    archivedByUserId: row.archived_by_user_id,
    archiveReason: row.archive_reason,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    linkedSamples,
    correctionCount: Number(row.correction_count ?? 0),
  };
}

const PROTOCOL_SORT_COLUMNS: Record<
  NonNullable<ListProtocolsParams['sortBy']>,
  string
> = {
  createdAt: 'p.created_at',
  updatedAt: 'p.updated_at',
  protocolCode: 'p.protocol_code',
  title: 'p.title',
};

const ELN_SORT_COLUMNS: Record<
  NonNullable<ListElnEntriesParams['sortBy']>,
  string
> = {
  recordedAt: 'en.recorded_at',
  createdAt: 'en.created_at',
  updatedAt: 'en.updated_at',
  entryCode: 'en.entry_code',
  title: 'en.title',
};

async function verifyExperimentWritable(
  client: DbClient,
  experimentId: string,
  labId: string
): Promise<{ id: string; projectId: string; status: string }> {
  const expRes = await client.query<{
    id: string;
    project_id: string;
    status: string;
    can_write: boolean;
  }>(
    `SELECT
       e.id,
       e.project_id,
       e.status,
       public.app_can_write_experiment_in_current_lab(e.id, e.lab_id) AS can_write
     FROM public.experiments e
     WHERE e.id = $1 AND e.lab_id = $2
     FOR SHARE`,
    [experimentId, labId]
  );

  const row = expRes.rows[0];
  if (!row) {
    throw new AppError(
      404,
      'EXPERIMENT_NOT_FOUND',
      'İlişkilendirilecek deney bulunamadı veya erişim yetkiniz yok.'
    );
  }
  if (row.status === 'archived') {
    throw new AppError(
      409,
      'EXPERIMENT_ARCHIVED',
      'Arşivlenmiş deneylere yeni defter kaydı eklenemez veya düzenlenemez.'
    );
  }
  if (!row.can_write) {
    throw new AppError(
      403,
      'EXPERIMENT_WRITE_FORBIDDEN',
      'Bu deney için laboratuvar defteri yazma yetkiniz bulunmuyor.'
    );
  }

  return { id: row.id, projectId: row.project_id, status: row.status };
}

async function verifyProtocolVersionBelongsToLab(
  client: DbClient,
  protocolId: string | null | undefined,
  protocolVersionId: string | null | undefined,
  labId: string
): Promise<{ protocolId: string | null; protocolVersionId: string | null }> {
  if (!protocolId && !protocolVersionId) {
    return { protocolId: null, protocolVersionId: null };
  }
  if ((protocolId && !protocolVersionId) || (!protocolId && protocolVersionId)) {
    throw new AppError(
      400,
      'PROTOCOL_VERSION_REQUIRED',
      'Protokol ve protokol sürümü birlikte seçilmelidir.'
    );
  }

  const res = await client.query<{ id: string }>(
    `SELECT pv.id
     FROM public.protocol_versions pv
     WHERE pv.id = $1
       AND pv.protocol_id = $2
       AND pv.lab_id = $3`,
    [protocolVersionId, protocolId, labId]
  );

  if (!res.rows[0]) {
    throw new AppError(
      404,
      'PROTOCOL_VERSION_NOT_FOUND',
      'Seçilen protokol sürümü aktif laboratuvarda bulunamadı.'
    );
  }

  return {
    protocolId: protocolId ?? null,
    protocolVersionId: protocolVersionId ?? null,
  };
}

async function syncElnEntrySamples(
  client: DbClient,
  params: {
    entryId: string;
    labId: string;
    userId: string;
    sampleIds: string[];
  }
): Promise<void> {
  const uniqueSampleIds = Array.from(new Set(params.sampleIds));

  // Deactivate samples no longer selected
  const existingRes = await client.query<{ id: string; sample_id: string }>(
    `SELECT id, sample_id
     FROM public.eln_entry_samples
     WHERE eln_entry_id = $1 AND lab_id = $2 AND is_active = true`,
    [params.entryId, params.labId]
  );

  const existingMap = new Map(existingRes.rows.map((r) => [r.sample_id, r.id]));
  const desiredSet = new Set(uniqueSampleIds);

  for (const [sampleId, linkId] of existingMap.entries()) {
    if (!desiredSet.has(sampleId)) {
      await client.query(
        `UPDATE public.eln_entry_samples
         SET is_active = false,
             unlinked_at = pg_catalog.clock_timestamp(),
             unlinked_by_user_id = $2
         WHERE id = $1`,
        [linkId, params.userId]
      );
    }
  }

  for (const sampleId of uniqueSampleIds) {
    if (existingMap.has(sampleId)) {
      continue;
    }

    const canLinkRes = await client.query<{ ok: boolean }>(
      `SELECT public.app_can_link_sample_to_eln_entry($1::uuid, $2::uuid, $3::uuid) AS ok`,
      [params.entryId, sampleId, params.labId]
    );
    if (!canLinkRes.rows[0]?.ok) {
      throw new AppError(
        403,
        'ELN_SAMPLE_LINK_FORBIDDEN',
        'Seçilen numune bu defter kaydına bağlanamaz. Numune aynı laboratuvarda ve erişilebilir aynı projede (veya genel havuzda) olmalıdır.'
      );
    }

    await client.query(
      `INSERT INTO public.eln_entry_samples (
         eln_entry_id, sample_id, lab_id, linked_by_user_id, is_active
       ) VALUES ($1, $2, $3, $4, true)`,
      [params.entryId, sampleId, params.labId, params.userId]
    );
  }
}

async function fetchProtocolDetailInternal(
  client: DbClient,
  protocolId: string,
  labId: string
): Promise<ProtocolDetailItem> {
  const protoRes = await client.query<ProtocolRow>(
    `SELECT
       p.*,
       u.full_name AS created_by_name
     FROM public.protocols p
     JOIN public.users u ON u.id = p.created_by_user_id
     WHERE p.id = $1 AND p.lab_id = $2`,
    [protocolId, labId]
  );
  const protoRow = protoRes.rows[0];
  if (!protoRow) {
    throw new AppError(404, 'PROTOCOL_NOT_FOUND', 'Protokol bulunamadı.');
  }

  const versionsRes = await client.query<ProtocolVersionRow>(
    `SELECT
       pv.*,
       u.full_name AS created_by_name
     FROM public.protocol_versions pv
     JOIN public.users u ON u.id = pv.created_by_user_id
     WHERE pv.protocol_id = $1 AND pv.lab_id = $2
     ORDER BY pv.version_number DESC`,
    [protocolId, labId]
  );

  return {
    ...mapProtocolRow(protoRow),
    versions: versionsRes.rows.map(mapProtocolVersionRow),
  };
}

async function loadSamplesForElnEntries(
  client: DbClient,
  entryIds: string[],
  labId: string
): Promise<Map<string, ElnEntrySampleLinkItem[]>> {
  const map = new Map<string, ElnEntrySampleLinkItem[]>();
  if (entryIds.length === 0) {
    return map;
  }

  const res = await client.query<ElnSampleLinkRow>(
    `SELECT
       es.id,
       es.eln_entry_id,
       es.sample_id,
       s.sample_code,
       s.name AS sample_name,
       s.sample_type,
       es.notes,
       es.linked_at,
       es.linked_by_user_id,
       u.full_name AS linked_by_name
     FROM public.eln_entry_samples es
     JOIN public.samples s ON s.id = es.sample_id
     JOIN public.users u ON u.id = es.linked_by_user_id
     WHERE es.eln_entry_id = ANY($1::uuid[])
       AND es.lab_id = $2
       AND es.is_active = true
     ORDER BY es.linked_at ASC`,
    [entryIds, labId]
  );

  for (const row of res.rows) {
    const list = map.get(row.eln_entry_id) ?? [];
    list.push({
      id: row.id,
      sampleId: row.sample_id,
      sampleCode: row.sample_code,
      sampleName: row.sample_name,
      sampleType: row.sample_type,
      notes: row.notes,
      linkedAt: toIso(row.linked_at),
      linkedByUserId: row.linked_by_user_id,
      linkedByName: row.linked_by_name,
    });
    map.set(row.eln_entry_id, list);
  }

  return map;
}

async function fetchElnEntryDetailInternal(
  client: DbClient,
  entryId: string,
  labId: string
): Promise<ElnEntryDetailItem> {
  const entryRes = await client.query<ElnEntryRow>(
    `SELECT
       en.*,
       ex.experiment_code,
       ex.title AS experiment_title,
       ex.project_id,
       pr.code AS project_code,
       p.protocol_code,
       p.title AS protocol_title,
       pv.version_number AS protocol_version_number,
       orig.entry_code AS corrects_entry_code,
       orig.title AS corrects_entry_title,
       u_created.full_name AS created_by_name,
       u_fin.full_name AS finalized_by_name,
       (
         SELECT COUNT(*)::int
         FROM public.eln_entries c
         WHERE c.corrects_entry_id = en.id
           AND c.lab_id = en.lab_id
       ) AS correction_count
     FROM public.eln_entries en
     JOIN public.experiments ex ON ex.id = en.experiment_id
     JOIN public.projects pr ON pr.id = ex.project_id
     JOIN public.users u_created ON u_created.id = en.created_by_user_id
     LEFT JOIN public.protocols p ON p.id = en.protocol_id
     LEFT JOIN public.protocol_versions pv ON pv.id = en.protocol_version_id
     LEFT JOIN public.eln_entries orig ON orig.id = en.corrects_entry_id
     LEFT JOIN public.users u_fin ON u_fin.id = en.finalized_by_user_id
     WHERE en.id = $1 AND en.lab_id = $2`,
    [entryId, labId]
  );

  const row = entryRes.rows[0];
  if (!row) {
    throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'Laboratuvar defteri kaydı bulunamadı.');
  }

  const samplesMap = await loadSamplesForElnEntries(client, [row.id], labId);

  const correctionsRes = await client.query<{
    id: string;
    entry_code: string;
    title: string;
    status: ElnEntryStatus;
    correction_reason: string | null;
    created_by_user_id: string;
    created_by_name: string;
    recorded_at: Date | string;
    finalized_at: Date | string | null;
  }>(
    `SELECT
       c.id,
       c.entry_code,
       c.title,
       c.status,
       c.correction_reason,
       c.created_by_user_id,
       u.full_name AS created_by_name,
       c.recorded_at,
       c.finalized_at
     FROM public.eln_entries c
     JOIN public.users u ON u.id = c.created_by_user_id
     WHERE c.corrects_entry_id = $1 AND c.lab_id = $2
     ORDER BY c.created_at ASC`,
    [entryId, labId]
  );

  const corrections: ElnCorrectionSummaryItem[] = correctionsRes.rows.map((c) => ({
    id: c.id,
    entryCode: c.entry_code,
    title: c.title,
    status: c.status,
    correctionReason: c.correction_reason,
    createdByUserId: c.created_by_user_id,
    createdByName: c.created_by_name,
    recordedAt: toIso(c.recorded_at),
    finalizedAt: toNullableIso(c.finalized_at),
  }));

  return {
    ...mapElnEntryRow(row, samplesMap.get(row.id) ?? []),
    corrections,
  };
}

// ============================================================================
// Protocols API Service Functions
// ============================================================================

export async function listAuthorizedProtocols(
  pool: DbPool,
  params: ListProtocolsParams
): Promise<{ items: ProtocolItem[]; pagination: ElnPaginationMeta }> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const page = Math.max(1, params.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
      const offset = (page - 1) * pageSize;

      const conditions: string[] = ['p.lab_id = $1'];
      const values: unknown[] = [params.labId];

      if (params.search && params.search.trim().length > 0) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(p.protocol_code ILIKE $${idx} OR p.title ILIKE $${idx} OR COALESCE(p.description, '') ILIKE $${idx} OR COALESCE(p.organism_or_material, '') ILIKE $${idx})`
        );
      }

      if (params.category) {
        values.push(params.category);
        conditions.push(`p.category = $${values.length}`);
      }

      if (params.status) {
        values.push(params.status);
        conditions.push(`p.status = $${values.length}`);
      }

      const whereClause = conditions.join(' AND ');
      const sortCol = PROTOCOL_SORT_COLUMNS[params.sortBy ?? 'updatedAt'];
      const sortOrder = params.sortOrder === 'asc' ? 'ASC' : 'DESC';

      const countRes = await client.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total FROM public.protocols p WHERE ${whereClause}`,
        values
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      values.push(pageSize, offset);
      const listRes = await client.query<ProtocolRow>(
        `SELECT p.*, u.full_name AS created_by_name
         FROM public.protocols p
         JOIN public.users u ON u.id = p.created_by_user_id
         WHERE ${whereClause}
         ORDER BY ${sortCol} ${sortOrder}, p.created_at DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values
      );

      return {
        items: listRes.rows.map(mapProtocolRow),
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

export async function getAuthorizedProtocolById(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    protocolId: string;
  }
): Promise<ProtocolDetailItem> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      return fetchProtocolDetailInternal(client, params.protocolId, params.labId);
    }
  );
}

export async function listProtocolVersions(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    protocolId?: string | undefined;
    search?: string | undefined;
    category?: string | undefined;
    status?: ProtocolStatus | undefined;
  }
): Promise<Array<ProtocolVersionItem & { protocolCode: string; protocolTitle: string; protocolStatus: ProtocolStatus; category: string }>> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const conditions: string[] = ['pv.lab_id = $1'];
      const values: unknown[] = [params.labId];

      if (params.protocolId) {
        values.push(params.protocolId);
        conditions.push(`pv.protocol_id = $${values.length}`);
      }
      if (params.category) {
        values.push(params.category);
        conditions.push(`p.category = $${values.length}`);
      }
      if (params.status) {
        values.push(params.status);
        conditions.push(`p.status = $${values.length}`);
      }
      if (params.search && params.search.trim().length > 0) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(p.protocol_code ILIKE $${idx} OR pv.title_snapshot ILIKE $${idx} OR COALESCE(pv.change_summary, '') ILIKE $${idx} OR COALESCE(pv.notes, '') ILIKE $${idx})`
        );
      }

      const res = await client.query<
        ProtocolVersionRow & {
          protocol_code: string;
          protocol_title: string;
          protocol_status: ProtocolStatus;
          category: string;
        }
      >(
        `SELECT
           pv.*,
           u.full_name AS created_by_name,
           p.protocol_code,
           p.title AS protocol_title,
           p.status AS protocol_status,
           p.category
         FROM public.protocol_versions pv
         JOIN public.protocols p ON p.id = pv.protocol_id
         JOIN public.users u ON u.id = pv.created_by_user_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY p.protocol_code ASC, pv.version_number DESC
         LIMIT 200`,
        values
      );

      return res.rows.map((r) => ({
        ...mapProtocolVersionRow(r),
        protocolCode: r.protocol_code,
        protocolTitle: r.protocol_title,
        protocolStatus: r.protocol_status,
        category: r.category,
      }));
    }
  );
}

export async function createAuthorizedProtocol(
  pool: DbPool,
  params: ElnWriteActorParams & { input: CreateProtocolInput }
): Promise<ProtocolDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'PROTOCOL_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const initialStatus = params.input.status ?? 'draft';
      const hasInitialVersion = Boolean(params.input.initialVersion);

      let protocolId: string;
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.protocols (
             lab_id,
             protocol_code,
             title,
             description,
             purpose,
             category,
             organism_or_material,
             status,
             current_version_number,
             created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id`,
          [
            params.labId,
            params.input.protocolCode.trim(),
            params.input.title.trim(),
            params.input.description ?? null,
            params.input.purpose ?? null,
            params.input.category,
            params.input.organismOrMaterial ?? null,
            initialStatus,
            hasInitialVersion ? 1 : 0,
            params.userId,
          ]
        );
        protocolId = insertRes.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'PROTOCOL_CODE_CONFLICT',
            'Bu laboratuvarda aynı protokol kodu zaten kullanılıyor.'
          );
        }
        throw err;
      }

      if (hasInitialVersion && params.input.initialVersion) {
        const iv = params.input.initialVersion;
        await client.query(
          `INSERT INTO public.protocol_versions (
             protocol_id, lab_id, version_number, title_snapshot, change_summary,
             steps, materials, chemicals, equipment, parameters, notes, created_by_user_id
           ) VALUES ($1, $2, 1, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11)`,
          [
            protocolId,
            params.labId,
            params.input.title.trim(),
            iv.changeSummary ?? 'İlk protokol sürümü',
            JSON.stringify(iv.steps ?? []),
            JSON.stringify(iv.materials ?? []),
            JSON.stringify(iv.chemicals ?? []),
            JSON.stringify(iv.equipment ?? []),
            JSON.stringify(iv.parameters ?? {}),
            iv.notes ?? null,
            params.userId,
          ]
        );
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'protocol.created',
        entityType: 'protocol',
        entityId: protocolId,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          protocolCode: params.input.protocolCode.trim(),
          status: initialStatus,
          hasInitialVersion,
        },
      });

      return fetchProtocolDetailInternal(client, protocolId, params.labId);
    }
  );
}

export async function updateAuthorizedProtocol(
  pool: DbPool,
  params: ElnWriteActorParams & { protocolId: string; input: UpdateProtocolInput }
): Promise<ProtocolDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'PROTOCOL_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const existingRes = await client.query<{
        id: string;
        status: ProtocolStatus;
        title: string;
        description: string | null;
        purpose: string | null;
        category: string;
        organism_or_material: string | null;
      }>(
        `SELECT id, status, title, description, purpose, category, organism_or_material
         FROM public.protocols
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.protocolId, params.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'PROTOCOL_NOT_FOUND', 'Protokol bulunamadı.');
      }

      const nextTitle = params.input.title !== undefined ? params.input.title.trim() : existing.title;
      const nextDescription =
        params.input.description !== undefined ? params.input.description : existing.description;
      const nextPurpose =
        params.input.purpose !== undefined ? params.input.purpose : existing.purpose;
      const nextCategory =
        params.input.category !== undefined ? params.input.category : existing.category;
      const nextOrganism =
        params.input.organismOrMaterial !== undefined
          ? params.input.organismOrMaterial
          : existing.organism_or_material;
      const nextStatus = params.input.status !== undefined ? params.input.status : existing.status;

      await client.query(
        `UPDATE public.protocols
         SET title = $2,
             description = $3,
             purpose = $4,
             category = $5,
             organism_or_material = $6,
             status = $7
         WHERE id = $1`,
        [
          existing.id,
          nextTitle,
          nextDescription,
          nextPurpose,
          nextCategory,
          nextOrganism,
          nextStatus,
        ]
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'protocol.updated',
        entityType: 'protocol',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          previousStatus: existing.status,
          newStatus: nextStatus,
        },
      });

      return fetchProtocolDetailInternal(client, existing.id, params.labId);
    }
  );
}

export async function createProtocolVersion(
  pool: DbPool,
  params: ElnWriteActorParams & { protocolId: string; input: CreateProtocolVersionInput }
): Promise<ProtocolDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'PROTOCOL_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const protoRes = await client.query<{
        id: string;
        title: string;
        status: ProtocolStatus;
        current_version_number: number;
      }>(
        `SELECT id, title, status, current_version_number
         FROM public.protocols
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.protocolId, params.labId]
      );
      const proto = protoRes.rows[0];
      if (!proto) {
        throw new AppError(404, 'PROTOCOL_NOT_FOUND', 'Protokol bulunamadı.');
      }
      if (proto.status === 'archived') {
        throw new AppError(
          409,
          'PROTOCOL_ARCHIVED',
          'Arşivlenmiş protokollere yeni sürüm eklenemez.'
        );
      }

      const nextVersionNumber = Number(proto.current_version_number) + 1;

      const versionRes = await client.query<{ id: string }>(
        `INSERT INTO public.protocol_versions (
           protocol_id, lab_id, version_number, title_snapshot, change_summary,
           steps, materials, chemicals, equipment, parameters, notes, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11, $12)
         RETURNING id`,
        [
          proto.id,
          params.labId,
          nextVersionNumber,
          proto.title,
          params.input.changeSummary ?? null,
          JSON.stringify(params.input.steps ?? []),
          JSON.stringify(params.input.materials ?? []),
          JSON.stringify(params.input.chemicals ?? []),
          JSON.stringify(params.input.equipment ?? []),
          JSON.stringify(params.input.parameters ?? {}),
          params.input.notes ?? null,
          params.userId,
        ]
      );

      const nextStatus = params.input.activateProtocol ? 'active' : proto.status;
      await client.query(
        `UPDATE public.protocols
         SET current_version_number = $2,
             status = $3
         WHERE id = $1`,
        [proto.id, nextVersionNumber, nextStatus]
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'protocol.version_created',
        entityType: 'protocol',
        entityId: proto.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          versionId: versionRes.rows[0]!.id,
          versionNumber: nextVersionNumber,
          activated: Boolean(params.input.activateProtocol),
        },
      });

      return fetchProtocolDetailInternal(client, proto.id, params.labId);
    }
  );
}

// ============================================================================
// ELN Entries API Service Functions
// ============================================================================

export async function listAuthorizedElnEntries(
  pool: DbPool,
  params: ListElnEntriesParams
): Promise<{
  items: ElnEntryItem[];
  pagination: ElnPaginationMeta;
  labMembers: Array<{ id: string; fullName: string; email: string; role: LabRole }>;
}> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const page = Math.max(1, params.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
      const offset = (page - 1) * pageSize;

      const conditions: string[] = ['en.lab_id = $1'];
      const values: unknown[] = [params.labId];

      if (params.search && params.search.trim().length > 0) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(en.entry_code ILIKE $${idx} OR en.title ILIKE $${idx} OR en.content ILIKE $${idx} OR COALESCE(en.observations_and_results, '') ILIKE $${idx} OR ex.experiment_code ILIKE $${idx} OR array_to_string(en.tags, ' ') ILIKE $${idx})`
        );
      }

      if (params.experimentId) {
        values.push(params.experimentId);
        conditions.push(`en.experiment_id = $${values.length}`);
      }

      if (params.sampleId) {
        values.push(params.sampleId);
        conditions.push(
          `EXISTS (
             SELECT 1 FROM public.eln_entry_samples esf
             WHERE esf.eln_entry_id = en.id
               AND esf.sample_id = $${values.length}
               AND esf.is_active = true
           )`
        );
      }

      if (params.entryType) {
        values.push(params.entryType);
        conditions.push(`en.entry_type = $${values.length}`);
      }

      if (params.status) {
        values.push(params.status);
        conditions.push(`en.status = $${values.length}`);
      }

      if (params.createdByUserId) {
        values.push(params.createdByUserId);
        conditions.push(`en.created_by_user_id = $${values.length}`);
      }

      if (params.dateFrom) {
        values.push(params.dateFrom);
        conditions.push(`en.recorded_at >= $${values.length}::date`);
      }

      if (params.dateTo) {
        values.push(params.dateTo);
        conditions.push(`en.recorded_at < ($${values.length}::date + interval '1 day')`);
      }

      const whereClause = conditions.join(' AND ');
      const sortCol = ELN_SORT_COLUMNS[params.sortBy ?? 'recordedAt'];
      const sortOrder = params.sortOrder === 'asc' ? 'ASC' : 'DESC';

      const countRes = await client.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total
         FROM public.eln_entries en
         JOIN public.experiments ex ON ex.id = en.experiment_id
         WHERE ${whereClause}`,
        values
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      values.push(pageSize, offset);
      const listRes = await client.query<ElnEntryRow>(
        `SELECT
           en.*,
           ex.experiment_code,
           ex.title AS experiment_title,
           ex.project_id,
           pr.code AS project_code,
           p.protocol_code,
           p.title AS protocol_title,
           pv.version_number AS protocol_version_number,
           orig.entry_code AS corrects_entry_code,
           orig.title AS corrects_entry_title,
           u_created.full_name AS created_by_name,
           u_fin.full_name AS finalized_by_name,
           (
             SELECT COUNT(*)::int
             FROM public.eln_entries c
             WHERE c.corrects_entry_id = en.id
               AND c.lab_id = en.lab_id
           ) AS correction_count
         FROM public.eln_entries en
         JOIN public.experiments ex ON ex.id = en.experiment_id
         JOIN public.projects pr ON pr.id = ex.project_id
         JOIN public.users u_created ON u_created.id = en.created_by_user_id
         LEFT JOIN public.protocols p ON p.id = en.protocol_id
         LEFT JOIN public.protocol_versions pv ON pv.id = en.protocol_version_id
         LEFT JOIN public.eln_entries orig ON orig.id = en.corrects_entry_id
         LEFT JOIN public.users u_fin ON u_fin.id = en.finalized_by_user_id
         WHERE ${whereClause}
         ORDER BY ${sortCol} ${sortOrder}, en.created_at DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values
      );

      const entryIds = listRes.rows.map((r) => r.id);
      const [samplesMap, labMembers] = await Promise.all([
        loadSamplesForElnEntries(client, entryIds, params.labId),
        listActiveLabResearchers(client, params.labId),
      ]);

      return {
        items: listRes.rows.map((row) => mapElnEntryRow(row, samplesMap.get(row.id) ?? [])),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        labMembers,
      };
    }
  );
}

export async function getAuthorizedElnEntryById(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    entryId: string;
  }
): Promise<ElnEntryDetailItem> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      return fetchElnEntryDetailInternal(client, params.entryId, params.labId);
    }
  );
}

export async function createAuthorizedElnEntry(
  pool: DbPool,
  params: ElnWriteActorParams & { input: CreateElnEntryInput }
): Promise<ElnEntryDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'ELN_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      await verifyExperimentWritable(client, params.input.experimentId, params.labId);
      const protoPair = await verifyProtocolVersionBelongsToLab(
        client,
        params.input.protocolId,
        params.input.protocolVersionId,
        params.labId
      );

      let entryId: string;
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.eln_entries (
             lab_id,
             experiment_id,
             entry_code,
             title,
             entry_type,
             content,
             recorded_at,
             protocol_id,
             protocol_version_id,
             materials_and_equipment,
             observations_and_results,
             measurements,
             tags,
             status,
             created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, pg_catalog.clock_timestamp()),
             $8, $9, $10, $11, $12::jsonb, $13::text[], 'draft', $14
           )
           RETURNING id`,
          [
            params.labId,
            params.input.experimentId,
            params.input.entryCode.trim(),
            params.input.title.trim(),
            params.input.entryType,
            params.input.content,
            params.input.recordedAt ?? null,
            protoPair.protocolId,
            protoPair.protocolVersionId,
            params.input.materialsAndEquipment ?? null,
            params.input.observationsAndResults ?? null,
            JSON.stringify(params.input.measurements ?? []),
            params.input.tags ?? [],
            params.userId,
          ]
        );
        entryId = insertRes.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'ELN_ENTRY_CODE_CONFLICT',
            'Bu laboratuvarda aynı defter kayıt kodu zaten kullanılıyor.'
          );
        }
        throw err;
      }

      if (params.input.sampleIds && params.input.sampleIds.length > 0) {
        await syncElnEntrySamples(client, {
          entryId,
          labId: params.labId,
          userId: params.userId,
          sampleIds: params.input.sampleIds,
        });
      }

      if (params.input.finalizeImmediately) {
        await client.query(
          `UPDATE public.eln_entries
           SET status = 'finalized',
               finalized_by_user_id = $2
           WHERE id = $1`,
          [entryId, params.userId]
        );
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: params.input.finalizeImmediately
          ? 'eln.entry_created_and_finalized'
          : 'eln.entry_created',
        entityType: 'eln_entry',
        entityId: entryId,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          entryCode: params.input.entryCode.trim(),
          experimentId: params.input.experimentId,
          entryType: params.input.entryType,
          finalized: Boolean(params.input.finalizeImmediately),
        },
      });

      return fetchElnEntryDetailInternal(client, entryId, params.labId);
    }
  );
}

export async function updateAuthorizedElnEntry(
  pool: DbPool,
  params: ElnWriteActorParams & { entryId: string; input: UpdateElnEntryInput }
): Promise<ElnEntryDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'ELN_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const existingRes = await client.query<{
        id: string;
        experiment_id: string;
        status: ElnEntryStatus;
        title: string;
        entry_type: ElnEntryType;
        content: string;
        recorded_at: Date | string;
        protocol_id: string | null;
        protocol_version_id: string | null;
        materials_and_equipment: string | null;
        observations_and_results: string | null;
        measurements: ElnMeasurementItem[];
        tags: string[];
      }>(
        `SELECT *
         FROM public.eln_entries
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.entryId, params.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'Laboratuvar defteri kaydı bulunamadı.');
      }

      await verifyExperimentWritable(client, existing.experiment_id, params.labId);

      if (existing.status === 'finalized') {
        throw new AppError(
          409,
          'ELN_ENTRY_FINALIZED',
          'Kesinleştirilmiş defter kayıtları doğrudan düzenlenemez. Değişiklik için düzeltme kaydı oluşturun.'
        );
      }
      if (existing.status === 'archived') {
        throw new AppError(
          409,
          'ELN_ENTRY_ARCHIVED',
          'Arşivlenmiş defter kayıtları düzenlenemez.'
        );
      }

      const nextProtocolId =
        params.input.protocolId !== undefined ? params.input.protocolId : existing.protocol_id;
      const nextProtocolVersionId =
        params.input.protocolVersionId !== undefined
          ? params.input.protocolVersionId
          : existing.protocol_version_id;

      const protoPair = await verifyProtocolVersionBelongsToLab(
        client,
        nextProtocolId,
        nextProtocolVersionId,
        params.labId
      );

      await client.query(
        `UPDATE public.eln_entries
         SET title = $2,
             entry_type = $3,
             content = $4,
             recorded_at = COALESCE($5::timestamptz, recorded_at),
             protocol_id = $6,
             protocol_version_id = $7,
             materials_and_equipment = $8,
             observations_and_results = $9,
             measurements = $10::jsonb,
             tags = $11::text[]
         WHERE id = $1`,
        [
          existing.id,
          params.input.title !== undefined ? params.input.title.trim() : existing.title,
          params.input.entryType ?? existing.entry_type,
          params.input.content !== undefined ? params.input.content : existing.content,
          params.input.recordedAt ?? null,
          protoPair.protocolId,
          protoPair.protocolVersionId,
          params.input.materialsAndEquipment !== undefined
            ? params.input.materialsAndEquipment
            : existing.materials_and_equipment,
          params.input.observationsAndResults !== undefined
            ? params.input.observationsAndResults
            : existing.observations_and_results,
          JSON.stringify(
            params.input.measurements !== undefined
              ? params.input.measurements
              : existing.measurements
          ),
          params.input.tags !== undefined ? params.input.tags : existing.tags,
        ]
      );

      if (params.input.sampleIds !== undefined) {
        await syncElnEntrySamples(client, {
          entryId: existing.id,
          labId: params.labId,
          userId: params.userId,
          sampleIds: params.input.sampleIds,
        });
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'eln.entry_updated',
        entityType: 'eln_entry',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          updatedFields: Object.keys(params.input),
        },
      });

      return fetchElnEntryDetailInternal(client, existing.id, params.labId);
    }
  );
}

export async function finalizeAuthorizedElnEntry(
  pool: DbPool,
  params: ElnWriteActorParams & {
    entryId: string;
    userEmail?: string;
    userFullName?: string;
    signature?: InlineSignatureInput | null;
  }
): Promise<ElnEntryDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'ELN_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const existingRes = await client.query<{
        id: string;
        experiment_id: string;
        status: ElnEntryStatus;
      }>(
        `SELECT id, experiment_id, status
         FROM public.eln_entries
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.entryId, params.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'Laboratuvar defteri kaydı bulunamadı.');
      }

      await verifyExperimentWritable(client, existing.experiment_id, params.labId);

      if (existing.status === 'finalized') {
        throw new AppError(
          409,
          'ELN_ENTRY_ALREADY_FINALIZED',
          'Bu defter kaydı zaten kesinleştirilmiş.'
        );
      }
      if (existing.status === 'archived') {
        throw new AppError(
          409,
          'ELN_ENTRY_ARCHIVED',
          'Arşivlenmiş defter kaydı kesinleştirilemez.'
        );
      }

      await enforceComplianceSignatureIfRequiredInTx(
        client,
        {
          sessionTokenHash: params.sessionTokenHash,
          userId: params.userId,
          userEmail: params.userEmail,
          userFullName: params.userFullName,
          labId: params.labId,
          role: params.userRole,
          ipAddress: params.ipAddress ?? null,
        },
        {
          entityType: 'eln_entry',
          entityId: existing.id,
          defaultMeaning: 'approved',
          inlineSignature: params.signature ?? null,
        }
      );

      await client.query(
        `UPDATE public.eln_entries
         SET status = 'finalized',
             finalized_by_user_id = $2
         WHERE id = $1`,
        [existing.id, params.userId]
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'eln.entry_finalized',
        entityType: 'eln_entry',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentId: existing.experiment_id,
        },
      });

      return fetchElnEntryDetailInternal(client, existing.id, params.labId);
    }
  );
}

export async function createElnCorrectionEntry(
  pool: DbPool,
  params: ElnWriteActorParams & { targetEntryId: string; input: CreateElnCorrectionInput }
): Promise<ElnEntryDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'ELN_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const targetRes = await client.query<{
        id: string;
        experiment_id: string;
        entry_type: ElnEntryType;
        status: ElnEntryStatus;
        protocol_id: string | null;
        protocol_version_id: string | null;
      }>(
        `SELECT id, experiment_id, entry_type, status, protocol_id, protocol_version_id
         FROM public.eln_entries
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.targetEntryId, params.labId]
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'Düzeltilecek defter kaydı bulunamadı.');
      }

      if (target.status === 'draft') {
        throw new AppError(
          409,
          'CORRECTION_REQUIRES_FINALIZED',
          'Taslak kayıtlar için düzeltme kaydı yerine doğrudan düzenleme yapılmalıdır.'
        );
      }

      await verifyExperimentWritable(client, target.experiment_id, params.labId);

      let correctionId: string;
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.eln_entries (
             lab_id,
             experiment_id,
             entry_code,
             title,
             entry_type,
             content,
             recorded_at,
             protocol_id,
             protocol_version_id,
             materials_and_equipment,
             observations_and_results,
             measurements,
             tags,
             status,
             is_correction,
             corrects_entry_id,
             correction_reason,
             created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, pg_catalog.clock_timestamp()),
             $8, $9, $10, $11, $12::jsonb, $13::text[], 'draft', true, $14, $15, $16
           )
           RETURNING id`,
          [
            params.labId,
            target.experiment_id,
            params.input.entryCode.trim(),
            params.input.title.trim(),
            params.input.entryType ?? target.entry_type,
            params.input.content,
            params.input.recordedAt ?? null,
            target.protocol_id,
            target.protocol_version_id,
            params.input.materialsAndEquipment ?? null,
            params.input.observationsAndResults ?? null,
            JSON.stringify(params.input.measurements ?? []),
            params.input.tags ?? [],
            target.id,
            params.input.correctionReason.trim(),
            params.userId,
          ]
        );
        correctionId = insertRes.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'ELN_ENTRY_CODE_CONFLICT',
            'Bu laboratuvarda aynı defter kayıt kodu zaten kullanılıyor.'
          );
        }
        throw err;
      }

      if (params.input.sampleIds && params.input.sampleIds.length > 0) {
        await syncElnEntrySamples(client, {
          entryId: correctionId,
          labId: params.labId,
          userId: params.userId,
          sampleIds: params.input.sampleIds,
        });
      }

      if (params.input.finalizeImmediately) {
        await client.query(
          `UPDATE public.eln_entries
           SET status = 'finalized',
               finalized_by_user_id = $2
           WHERE id = $1`,
          [correctionId, params.userId]
        );
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'eln.correction_created',
        entityType: 'eln_entry',
        entityId: correctionId,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          correctsEntryId: target.id,
          correctionReason: params.input.correctionReason.trim(),
          finalized: Boolean(params.input.finalizeImmediately),
        },
      });

      return fetchElnEntryDetailInternal(client, correctionId, params.labId);
    }
  );
}

export async function archiveAuthorizedElnEntry(
  pool: DbPool,
  params: ElnWriteActorParams & { entryId: string; reason?: string | null | undefined }
): Promise<ElnEntryDetailItem> {
  assertWriteRoleAllowed(params.userRole, 'ELN_WRITE_FORBIDDEN');

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {

      const existingRes = await client.query<{
        id: string;
        experiment_id: string;
        status: ElnEntryStatus;
      }>(
        `SELECT id, experiment_id, status
         FROM public.eln_entries
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.entryId, params.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'Laboratuvar defteri kaydı bulunamadı.');
      }

      await verifyExperimentWritable(client, existing.experiment_id, params.labId);

      if (existing.status === 'archived') {
        throw new AppError(
          409,
          'ELN_ENTRY_ALREADY_ARCHIVED',
          'Bu defter kaydı zaten arşivlenmiş.'
        );
      }

      await client.query(
        `UPDATE public.eln_entries
         SET status = 'archived',
             archived_by_user_id = $2,
             archive_reason = $3
         WHERE id = $1`,
        [existing.id, params.userId, params.reason ?? null]
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'eln.entry_archived',
        entityType: 'eln_entry',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          previousStatus: existing.status,
          reason: params.reason ?? null,
        },
      });

      return fetchElnEntryDetailInternal(client, existing.id, params.labId);
    }
  );
}

export async function reopenAuthorizedElnEntry(
  pool: DbPool,
  params: ElnWriteActorParams & { entryId: string }
): Promise<ElnEntryDetailItem> {
  if (params.userRole !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ELN_REOPEN',
      'Arşivlenmiş veya kesinleştirilmiş ELN kaydını yalnızca laboratuvar yöneticisi (lab_admin) taslağa geri alabilir.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const existingRes = await client.query<{
        id: string;
        entry_code: string;
        experiment_id: string;
        status: ElnEntryStatus;
      }>(
        `SELECT id, entry_code, experiment_id, status
         FROM public.eln_entries
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.entryId, params.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'Laboratuvar defteri kaydı bulunamadı.');
      }

      if (existing.status === 'draft') {
        throw new AppError(409, 'ELN_ENTRY_ALREADY_DRAFT', 'Bu defter kaydı zaten taslak durumunda.');
      }

      const sigRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.electronic_signatures
         WHERE lab_id = $1 AND entity_type = 'eln_entry' AND entity_id = $2`,
        [params.labId, existing.id]
      );
      if ((sigRes.rows[0]?.cnt ?? 0) > 0) {
        throw new AppError(
          409,
          'ELN_ENTRY_SIGNED_IMMUTABLE',
          'Kriptografik e-imzalı ELN kaydı taslağa geri alınamaz. Değişiklik gerekiyorsa yeni bir düzeltme kaydı oluşturun.',
          {
            signed: true,
            canForceDelete: false,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      await client.query(
        `UPDATE public.eln_entries
         SET status = 'draft'
         WHERE id = $1 AND lab_id = $2`,
        [existing.id, params.labId]
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'eln.entry_reopened',
        entityType: 'eln_entry',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          entryCode: existing.entry_code,
          previousStatus: existing.status,
          newStatus: 'draft',
        },
      });

      return fetchElnEntryDetailInternal(client, existing.id, params.labId);
    }
  );
}

export async function deleteAuthorizedElnEntry(
  pool: DbPool,
  params: ElnWriteActorParams & { entryId: string; force?: boolean }
): Promise<{ deletedId: string; entryCode: string; cleanedDependencies: Record<string, number> }> {
  if (params.userRole !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ELN_DELETE',
      'Laboratuvar defteri kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const existingRes = await client.query<{
        id: string;
        entry_code: string;
        title: string;
        status: ElnEntryStatus;
      }>(
        `SELECT id, entry_code, title, status
         FROM public.eln_entries
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.entryId, params.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'Silinecek defter kaydı bulunamadı.');
      }

      const sigRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.electronic_signatures
         WHERE lab_id = $1 AND entity_type = 'eln_entry' AND entity_id = $2`,
        [params.labId, existing.id]
      );
      if ((sigRes.rows[0]?.cnt ?? 0) > 0) {
        throw new AppError(
          409,
          'ELN_ENTRY_SIGNED_IMMUTABLE',
          'Kriptografik e-imzalı ELN kayıtları 21 CFR Part 11 / denetim izi gereği kalıcı olarak silinemez. Bunun yerine kaydı arşivleyin.',
          {
            signed: true,
            canForceDelete: false,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      const depRes = await client.query<{
        corrections: number;
        sample_links: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.eln_entries WHERE corrects_entry_id = $1 AND lab_id = $2) AS corrections,
           (SELECT COUNT(*)::int FROM public.eln_entry_samples WHERE eln_entry_id = $1 AND lab_id = $2) AS sample_links`,
        [existing.id, params.labId]
      );

      const counts = depRes.rows[0] ?? { corrections: 0, sample_links: 0 };
      const dependencies: Record<string, number> = {};
      if (counts.corrections > 0) dependencies.corrections = counts.corrections;
      if (counts.sample_links > 0) dependencies.sampleLinks = counts.sample_links;
      if (existing.status === 'finalized') dependencies.finalizedLock = 1;

      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !params.force) {
        throw new AppError(
          409,
          existing.status === 'finalized' && counts.corrections === 0 && counts.sample_links === 0
            ? 'ELN_ENTRY_FINALIZED_DELETE_REQUIRES_FORCE'
            : 'ELN_ENTRY_HAS_DEPENDENCIES',
          `Bu defter kaydına bağlı ${totalDependencies} bağımlılık/kilit bulunuyor (${Object.entries(dependencies)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}). Kalıcı silmek için zorunlu silmeyi (force=true) onaylayın veya kaydı arşivleyin.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      if (params.force && counts.corrections > 0) {
        const signedCorrRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM public.eln_entries c
           JOIN public.electronic_signatures es
             ON es.lab_id = c.lab_id
            AND es.entity_type = 'eln_entry'
            AND es.entity_id = c.id
           WHERE c.corrects_entry_id = $1 AND c.lab_id = $2`,
          [existing.id, params.labId]
        );
        if ((signedCorrRes.rows[0]?.cnt ?? 0) > 0) {
          throw new AppError(
            409,
            'ELN_ENTRY_SIGNED_IMMUTABLE',
            'Bu defter kaydına bağlı kriptografik e-imzalı düzeltme kaydı bulunduğu için kalıcı olarak silinemez. Bunun yerine kaydı arşivleyin.',
            {
              signed: true,
              canForceDelete: false,
              canArchive: existing.status !== 'archived',
            }
          );
        }

        await client.query(
          `DELETE FROM public.eln_entry_samples
           WHERE lab_id = $2 AND eln_entry_id IN (
             SELECT id FROM public.eln_entries WHERE corrects_entry_id = $1 AND lab_id = $2
           )`,
          [existing.id, params.labId]
        );
        await client.query(
          `DELETE FROM public.eln_entries WHERE corrects_entry_id = $1 AND lab_id = $2`,
          [existing.id, params.labId]
        );
      }

      try {
        await client.query(
          `DELETE FROM public.eln_entry_samples WHERE eln_entry_id = $1 AND lab_id = $2`,
          [existing.id, params.labId]
        );
        await client.query(
          `DELETE FROM public.eln_entries WHERE id = $1 AND lab_id = $2`,
          [existing.id, params.labId]
        );
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23503') {
          throw new AppError(
            409,
            'ELN_ENTRY_HAS_PROTECTED_DEPENDENCIES',
            'Bu defter kaydına bağlı korumalı kayıtlar (ör. veri seti, kalite veya bitki materyali kaydı) bulunduğu için kalıcı olarak silinemez. Bunun yerine kaydı arşivleyin.',
            {
              canForceDelete: false,
              canArchive: existing.status !== 'archived',
            }
          );
        }
        throw err;
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'eln.entry_deleted',
        entityType: 'eln_entry',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          entryCode: existing.entry_code,
          title: existing.title,
          previousStatus: existing.status,
          force: Boolean(params.force),
          cleanedDependencies: dependencies,
        },
      });

      return {
        deletedId: existing.id,
        entryCode: existing.entry_code,
        cleanedDependencies: dependencies,
      };
    }
  );
}

export async function deleteAuthorizedProtocol(
  pool: DbPool,
  params: ElnWriteActorParams & { protocolId: string; force?: boolean }
): Promise<{ deletedId: string; protocolCode: string; cleanedDependencies: Record<string, number> }> {
  if (params.userRole !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_PROTOCOL_DELETE',
      'Protokolü kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const existingRes = await client.query<{
        id: string;
        protocol_code: string;
        title: string;
        status: ProtocolStatus;
      }>(
        `SELECT id, protocol_code, title, status
         FROM public.protocols
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [params.protocolId, params.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'PROTOCOL_NOT_FOUND', 'Silinecek protokol bulunamadı.');
      }

      const depRes = await client.query<{ versions: number; eln_entries: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.protocol_versions WHERE protocol_id = $1 AND lab_id = $2) AS versions,
           (SELECT COUNT(*)::int FROM public.eln_entries WHERE protocol_id = $1 AND lab_id = $2) AS eln_entries`,
        [existing.id, params.labId]
      );
      const counts = depRes.rows[0] ?? { versions: 0, eln_entries: 0 };
      const dependencies: Record<string, number> = {};
      if (counts.versions > 0) dependencies.versions = counts.versions;
      if (counts.eln_entries > 0) dependencies.elnEntries = counts.eln_entries;
      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !params.force) {
        throw new AppError(
          409,
          'PROTOCOL_HAS_DEPENDENCIES',
          `Bu protokole bağlı ${totalDependencies} sürüm veya defter kaydı bulunuyor. Zorunlu silmeyi (force=true) onaylayın veya protokolü arşivleyin.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: counts.eln_entries === 0,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      try {
        await client.query(
          `DELETE FROM public.protocol_versions WHERE protocol_id = $1 AND lab_id = $2`,
          [existing.id, params.labId]
        );
        await client.query(
          `DELETE FROM public.protocols WHERE id = $1 AND lab_id = $2`,
          [existing.id, params.labId]
        );
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23503') {
          throw new AppError(
            409,
            'PROTOCOL_HAS_PROTECTED_DEPENDENCIES',
            'Bu protokol aktif defter kayıtları veya deneylerle ilişkili olduğu için kalıcı olarak silinemez. Bunun yerine protokolü arşivleyin.',
            {
              canForceDelete: false,
              canArchive: existing.status !== 'archived',
            }
          );
        }
        throw err;
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'protocol.deleted',
        entityType: 'protocol',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          protocolCode: existing.protocol_code,
          title: existing.title,
          force: Boolean(params.force),
          cleanedDependencies: dependencies,
        },
      });

      return {
        deletedId: existing.id,
        protocolCode: existing.protocol_code,
        cleanedDependencies: dependencies,
      };
    }
  );
}

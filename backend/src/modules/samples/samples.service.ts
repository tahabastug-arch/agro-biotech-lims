import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import type { ProjectAccessLevel, ProjectStatus } from '../projects/projects.types.js';
import { loadStoragePlacementsForSamples } from './sample-lineage.service.js';
import type {
  ExperimentSampleUsageRole,
  LabResearcherOption,
  SampleElnLinkItem,
  SampleExperimentLinkItem,
  SampleItem,
  SampleMetadata,
  SampleSortBy,
  SampleStatus,
  SampleStoragePlacementItem,
  SampleType,
  SamplesPagination,
  SortOrder,
} from './samples.types.js';

interface SampleRow {
  id: string;
  lab_id: string;
  lab_code: string;
  lab_name: string;
  sample_code: string;
  name: string;
  sample_type: string;
  source: string | null;
  organism_species: string | null;
  genotype_cultivar: string | null;
  material_type: string | null;
  collection_date: string | null;
  status: SampleStatus;
  storage_condition: string | null;
  storage_location: string | null;
  quantity: string | null;
  unit_id: string | null;
  unit_symbol: string | null;
  unit_name: string | null;
  parent_sample_id: string | null;
  description: string | null;
  notes: string | null;
  metadata: SampleMetadata | null;
  project_id: string | null;
  project_code: string | null;
  project_title: string | null;
  project_access_level: ProjectAccessLevel | null;
  project_status: ProjectStatus | null;
  responsible_id: string;
  responsible_full_name: string;
  responsible_email: string;
  responsible_title: string | null;
  created_by_id: string;
  created_by_full_name: string;
  created_by_email: string;
  created_by_title: string | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const WRITE_ROLES: ReadonlySet<LabRole> = new Set<LabRole>([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
]);

const SORT_COLUMN_MAP: Record<SampleSortBy, string> = {
  createdAt: 's.created_at',
  updatedAt: 's.updated_at',
  sampleCode: 's.sample_code',
  name: 's.name',
  collectionDate: 's.collection_date',
  status: 's.status',
};

const SAMPLE_DETAIL_SELECT_SQL = `
  SELECT
    s.id,
    s.lab_id,
    l.code AS lab_code,
    l.name AS lab_name,
    s.sample_code,
    s.name,
    s.sample_type,
    s.source,
    s.organism_species,
    s.genotype_cultivar,
    s.material_type,
    s.collection_date::text AS collection_date,
    s.status,
    s.storage_condition,
    s.storage_location,
    s.quantity::text AS quantity,
    s.unit_id,
    ud.symbol AS unit_symbol,
    ud.display_name AS unit_name,
    s.parent_sample_id,
    s.description,
    s.notes,
    s.metadata,
    p.id AS project_id,
    p.code AS project_code,
    p.title AS project_title,
    p.access_level AS project_access_level,
    p.status AS project_status,
    resp.id AS responsible_id,
    resp.full_name AS responsible_full_name,
    resp.email AS responsible_email,
    resp.title AS responsible_title,
    creator.id AS created_by_id,
    creator.full_name AS created_by_full_name,
    creator.email AS created_by_email,
    creator.title AS created_by_title,
    s.archived_at,
    s.created_at,
    s.updated_at
  FROM public.samples s
  JOIN public.labs l
    ON l.id = s.lab_id
  JOIN public.users resp
    ON resp.id = s.responsible_researcher_id
  JOIN public.users creator
    ON creator.id = s.created_by_user_id
  LEFT JOIN public.projects p
    ON p.id = s.project_id
   AND p.lab_id = s.lab_id
  LEFT JOIN public.unit_definitions ud
    ON ud.id = s.unit_id
`;

function mapSampleRow(
  row: SampleRow,
  links: SampleExperimentLinkItem[] = [],
  elnLinks: SampleElnLinkItem[] = [],
  storagePlacements: SampleStoragePlacementItem[] = []
): SampleItem {
  return {
    id: row.id,
    labId: row.lab_id,
    labCode: row.lab_code,
    labName: row.lab_name,
    sampleCode: row.sample_code,
    name: row.name,
    sampleType: row.sample_type,
    source: row.source,
    organismSpecies: row.organism_species,
    genotypeCultivar: row.genotype_cultivar,
    materialType: row.material_type,
    collectionDate: row.collection_date,
    status: row.status,
    storageCondition: row.storage_condition,
    storageLocation: row.storage_location,
    quantity: row.quantity !== null ? Number(row.quantity) : null,
    unitId: row.unit_id,
    unitSymbol: row.unit_symbol,
    unitName: row.unit_name,
    parentSampleId: row.parent_sample_id,
    storagePlacements,
    description: row.description,
    notes: row.notes,
    metadata: row.metadata ?? {},
    project:
      row.project_id && row.project_code && row.project_title && row.project_access_level && row.project_status
        ? {
            id: row.project_id,
            code: row.project_code,
            title: row.project_title,
            accessLevel: row.project_access_level,
            status: row.project_status,
          }
        : null,
    responsibleResearcher: {
      id: row.responsible_id,
      fullName: row.responsible_full_name,
      email: row.responsible_email,
      title: row.responsible_title,
    },
    createdBy: {
      id: row.created_by_id,
      fullName: row.created_by_full_name,
      email: row.created_by_email,
      title: row.created_by_title,
    },
    linkedExperiments: links.filter((l) => l.isActive),
    experimentLinkHistory: links,
    linkedElnEntries: elnLinks,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function loadExperimentLinksForSamples(
  client: DbClient,
  sampleIds: string[],
  labId: string
): Promise<Map<string, SampleExperimentLinkItem[]>> {
  const map = new Map<string, SampleExperimentLinkItem[]>();
  if (sampleIds.length === 0) {
    return map;
  }

  const res = await client.query<{
    link_id: string;
    sample_id: string;
    experiment_id: string;
    experiment_code: string;
    experiment_title: string;
    experiment_status: string;
    project_code: string;
    usage_role: ExperimentSampleUsageRole;
    group_id: string | null;
    group_code: string | null;
    group_name: string | null;
    replicate_id: string | null;
    replicate_code: string | null;
    notes: string | null;
    is_active: boolean;
    linked_at: Date;
    linked_by_full_name: string;
    unlinked_at: Date | null;
    unlinked_by_full_name: string | null;
    unlink_reason: string | null;
  }>(
    `SELECT
       es.id AS link_id,
       es.sample_id,
       e.id AS experiment_id,
       e.experiment_code,
       e.title AS experiment_title,
       e.status AS experiment_status,
       p.code AS project_code,
       es.usage_role,
       eg.id AS group_id,
       eg.group_code,
       eg.name AS group_name,
       er.id AS replicate_id,
       er.replicate_code,
       es.notes,
       es.is_active,
       es.linked_at,
       lb.full_name AS linked_by_full_name,
       es.unlinked_at,
       ub.full_name AS unlinked_by_full_name,
       es.unlink_reason
     FROM public.experiment_samples es
     JOIN public.experiments e
       ON e.id = es.experiment_id
      AND e.lab_id = es.lab_id
     JOIN public.projects p
       ON p.id = e.project_id
      AND p.lab_id = e.lab_id
     JOIN public.users lb
       ON lb.id = es.linked_by_user_id
     LEFT JOIN public.users ub
       ON ub.id = es.unlinked_by_user_id
     LEFT JOIN public.experiment_groups eg
       ON eg.id = es.group_id
      AND eg.experiment_id = es.experiment_id
     LEFT JOIN public.experiment_replicates er
       ON er.id = es.replicate_id
      AND er.experiment_id = es.experiment_id
     WHERE es.sample_id = ANY($1::uuid[])
       AND es.lab_id = $2
       AND es.lab_id = public.app_current_lab_id()
     ORDER BY es.is_active DESC, es.linked_at DESC`,
    [sampleIds, labId]
  );

  for (const row of res.rows) {
    const item: SampleExperimentLinkItem = {
      linkId: row.link_id,
      experimentId: row.experiment_id,
      experimentCode: row.experiment_code,
      experimentTitle: row.experiment_title,
      experimentStatus: row.experiment_status,
      projectCode: row.project_code,
      usageRole: row.usage_role,
      groupId: row.group_id,
      groupCode: row.group_code,
      groupName: row.group_name,
      replicateId: row.replicate_id,
      replicateCode: row.replicate_code,
      notes: row.notes,
      isActive: row.is_active,
      linkedAt: row.linked_at.toISOString(),
      linkedByFullName: row.linked_by_full_name,
      unlinkedAt: row.unlinked_at ? row.unlinked_at.toISOString() : null,
      unlinkedByFullName: row.unlinked_by_full_name,
      unlinkReason: row.unlink_reason,
    };

    const existing = map.get(row.sample_id);
    if (existing) {
      existing.push(item);
    } else {
      map.set(row.sample_id, [item]);
    }
  }

  return map;
}

async function loadElnLinksForSamples(
  client: DbClient,
  sampleIds: string[],
  labId: string
): Promise<Map<string, SampleElnLinkItem[]>> {
  const map = new Map<string, SampleElnLinkItem[]>();
  if (sampleIds.length === 0) {
    return map;
  }

  const res = await client.query<{
    id: string;
    sample_id: string;
    eln_entry_id: string;
    entry_code: string;
    title: string;
    entry_type: string;
    status: string;
    experiment_id: string;
    experiment_code: string;
    recorded_at: Date;
    linked_at: Date;
  }>(
    `SELECT
       ees.id,
       ees.sample_id,
       en.id AS eln_entry_id,
       en.entry_code,
       en.title,
       en.entry_type,
       en.status,
       ex.id AS experiment_id,
       ex.experiment_code,
       en.recorded_at,
       ees.linked_at
     FROM public.eln_entry_samples ees
     JOIN public.eln_entries en
       ON en.id = ees.eln_entry_id
      AND en.lab_id = ees.lab_id
     JOIN public.experiments ex
       ON ex.id = en.experiment_id
      AND ex.lab_id = en.lab_id
     WHERE ees.sample_id = ANY($1::uuid[])
       AND ees.lab_id = $2
       AND ees.is_active = true
     ORDER BY en.recorded_at DESC`,
    [sampleIds, labId]
  );

  for (const row of res.rows) {
    const item: SampleElnLinkItem = {
      id: row.id,
      elnEntryId: row.eln_entry_id,
      entryCode: row.entry_code,
      title: row.title,
      entryType: row.entry_type,
      status: row.status,
      experimentId: row.experiment_id,
      experimentCode: row.experiment_code,
      recordedAt: row.recorded_at.toISOString(),
      linkedAt: row.linked_at.toISOString(),
    };
    const existing = map.get(row.sample_id);
    if (existing) {
      existing.push(item);
    } else {
      map.set(row.sample_id, [item]);
    }
  }

  return map;
}

export function assertWriteRoleAllowed(role: LabRole): void {
  if (!WRITE_ROLES.has(role)) {
    throw new AppError(
      403,
      'SAMPLE_WRITE_FORBIDDEN',
      'Gözlemci (viewer) rolündeki kullanıcılar numune oluşturamaz, düzenleyemez veya arşivleyemez.'
    );
  }
}

export function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export async function fetchSampleDetailByIdWithClient(
  client: DbClient,
  sampleId: string,
  labId: string
): Promise<SampleItem> {
  const res = await client.query<SampleRow>(
    `${SAMPLE_DETAIL_SELECT_SQL}
     WHERE s.id = $1
       AND s.lab_id = $2
       AND s.lab_id = public.app_current_lab_id()
     LIMIT 1`,
    [sampleId, labId]
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      404,
      'SAMPLE_NOT_FOUND',
      'Numune bulunamadı veya bu numuneye erişim yetkiniz bulunmuyor.'
    );
  }

  const [linksMap, elnLinksMap, placementsMap] = await Promise.all([
    loadExperimentLinksForSamples(client, [row.id], labId),
    loadElnLinksForSamples(client, [row.id], labId),
    loadStoragePlacementsForSamples(client, [row.id], labId),
  ]);
  return mapSampleRow(
    row,
    linksMap.get(row.id) ?? [],
    elnLinksMap.get(row.id) ?? [],
    placementsMap.get(row.id) ?? []
  );
}

export async function verifyProjectWriteAccess(
  client: DbClient,
  projectId: string | null | undefined,
  labId: string
): Promise<void> {
  if (!projectId) {
    return;
  }

  const checkRes = await client.query<{ can_write: boolean }>(
    `SELECT public.app_can_write_project_in_current_lab($1::uuid, $2::uuid) AS can_write`,
    [projectId, labId]
  );

  if (!checkRes.rows[0]?.can_write) {
    throw new AppError(
      403,
      'PROJECT_ACCESS_DENIED',
      'Seçilen araştırma projesine erişim veya bu projeye numune bağlama yetkiniz bulunmuyor.'
    );
  }
}

export async function verifyResponsibleResearcherInLab(
  client: DbClient,
  responsibleResearcherId: string,
  labId: string
): Promise<void> {
  const checkRes = await client.query<{ is_member: boolean }>(
    `SELECT public.app_is_active_member_of_lab($1::uuid, $2::uuid) AS is_member`,
    [responsibleResearcherId, labId]
  );

  if (!checkRes.rows[0]?.is_member) {
    throw new AppError(
      400,
      'INVALID_RESPONSIBLE_RESEARCHER',
      'Seçilen sorumlu araştırmacı aktif laboratuvarın yetkili bir üyesi değil.'
    );
  }
}

export async function listActiveLabResearchers(
  client: DbClient,
  labId: string
): Promise<LabResearcherOption[]> {
  const res = await client.query<{
    id: string;
    full_name: string;
    email: string;
    title: string | null;
    role: LabRole;
  }>(
    `SELECT
       u.id,
       u.full_name,
       u.email,
       u.title,
       lm.role
     FROM public.lab_memberships lm
     JOIN public.users u
       ON u.id = lm.user_id
     WHERE lm.lab_id = $1
       AND lm.lab_id = public.app_current_lab_id()
       AND lm.is_active = true
       AND u.is_active = true
     ORDER BY u.full_name ASC`,
    [labId]
  );

  return res.rows.map((row) => ({
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    title: row.title,
    role: row.role,
  }));
}

export interface ListSamplesParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  search?: string | undefined;
  sampleType?: string | undefined;
  status?: SampleStatus | undefined;
  projectId?: string | undefined;
  collectedFrom?: string | undefined;
  collectedTo?: string | undefined;
  sortBy?: SampleSortBy | undefined;
  sortOrder?: SortOrder | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export async function listAuthorizedSamples(
  pool: DbPool,
  params: ListSamplesParams
): Promise<{
  items: SampleItem[];
  pagination: SamplesPagination;
  labMembers: LabResearcherOption[];
}> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const sortBy: SampleSortBy = params.sortBy ?? 'createdAt';
  const sortOrder: SortOrder = params.sortOrder ?? 'desc';
  const sortColumn = SORT_COLUMN_MAP[sortBy] ?? 's.created_at';
  const directionSql = sortOrder === 'asc' ? 'ASC' : 'DESC';

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const values: unknown[] = [params.labId];
      const conditions: string[] = [
        's.lab_id = $1',
        's.lab_id = public.app_current_lab_id()',
      ];

      if (params.sampleType && params.sampleType.trim().length > 0) {
        values.push(params.sampleType.trim());
        conditions.push(`s.sample_type = $${values.length}`);
      }

      if (params.status) {
        values.push(params.status);
        conditions.push(`s.status = $${values.length}`);
      }

      if (params.projectId) {
        if (params.projectId === 'unassigned') {
          conditions.push('s.project_id IS NULL');
        } else {
          values.push(params.projectId);
          conditions.push(`s.project_id = $${values.length}::uuid`);
        }
      }

      if (params.collectedFrom) {
        values.push(params.collectedFrom);
        conditions.push(`s.collection_date >= $${values.length}::date`);
      }

      if (params.collectedTo) {
        values.push(params.collectedTo);
        conditions.push(`s.collection_date <= $${values.length}::date`);
      }

      if (params.search && params.search.trim().length > 0) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(
            s.sample_code ILIKE $${idx}
            OR s.name ILIKE $${idx}
            OR COALESCE(s.organism_species, '') ILIKE $${idx}
            OR COALESCE(s.genotype_cultivar, '') ILIKE $${idx}
            OR COALESCE(s.source, '') ILIKE $${idx}
            OR COALESCE(s.material_type, '') ILIKE $${idx}
            OR COALESCE(s.storage_location, '') ILIKE $${idx}
          )`
        );
      }

      const whereClause = conditions.join(' AND ');

      const countRes = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total
         FROM public.samples s
         WHERE ${whereClause}`,
        values
      );

      const totalCount = Number.parseInt(countRes.rows[0]?.total ?? '0', 10);
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      const offset = (page - 1) * pageSize;

      const listValues = [...values, pageSize, offset];
      const limitParam = `$${values.length + 1}`;
      const offsetParam = `$${values.length + 2}`;

      const rowsRes = await client.query<SampleRow>(
        `${SAMPLE_DETAIL_SELECT_SQL}
         WHERE ${whereClause}
         ORDER BY ${sortColumn} ${directionSql} NULLS LAST, s.sample_code ASC
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        listValues
      );

      const sampleIds = rowsRes.rows.map((r) => r.id);
      const [linksMap, elnLinksMap, placementsMap, labMembers] = await Promise.all([
        loadExperimentLinksForSamples(client, sampleIds, params.labId),
        loadElnLinksForSamples(client, sampleIds, params.labId),
        loadStoragePlacementsForSamples(client, sampleIds, params.labId),
        listActiveLabResearchers(client, params.labId),
      ]);

      return {
        items: rowsRes.rows.map((row) =>
          mapSampleRow(
            row,
            linksMap.get(row.id) ?? [],
            elnLinksMap.get(row.id) ?? [],
            placementsMap.get(row.id) ?? []
          )
        ),
        pagination: {
          page,
          pageSize,
          totalCount,
          totalPages,
        },
        labMembers,
      };
    }
  );
}

export async function getAuthorizedSampleById(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    sampleId: string;
  }
): Promise<SampleItem> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      return fetchSampleDetailByIdWithClient(client, params.sampleId, params.labId);
    }
  );
}

export interface CreateSampleInput {
  sampleCode: string;
  name: string;
  sampleType: SampleType;
  projectId?: string | null | undefined;
  source?: string | null | undefined;
  organismSpecies?: string | null | undefined;
  genotypeCultivar?: string | null | undefined;
  materialType?: string | null | undefined;
  collectionDate?: string | null | undefined;
  responsibleResearcherId?: string | undefined;
  status?: Exclude<SampleStatus, 'archived'> | undefined;
  storageCondition?: string | null | undefined;
  storageLocation?: string | null | undefined;
  quantity?: number | null | undefined;
  unitId?: string | null | undefined;
  parentSampleId?: string | null | undefined;
  description?: string | null | undefined;
  notes?: string | null | undefined;
  metadata?: SampleMetadata | undefined;
}

export async function createAuthorizedSample(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    ipAddress?: string | null | undefined;
    input: CreateSampleInput;
  }
): Promise<SampleItem> {
  assertWriteRoleAllowed(params.userRole);

  const normalizedCode = params.input.sampleCode.trim().toUpperCase();
  const normalizedName = params.input.name.trim();
  const normalizedType = params.input.sampleType.trim().toLowerCase();
  const responsibleResearcherId = params.input.responsibleResearcherId ?? params.userId;
  const projectId = params.input.projectId ?? null;
  const status: SampleStatus = params.input.status ?? 'registered';

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      await verifyProjectWriteAccess(client, projectId, params.labId);
      await verifyResponsibleResearcherInLab(client, responsibleResearcherId, params.labId);

      let insertedId: string;
      try {
        const sampleScopeType = projectId ? 'project' : 'lab_unassigned';
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.samples (
             lab_id,
             project_id,
             scope_type,
             sample_code,
             name,
             sample_type,
             source,
             organism_species,
             genotype_cultivar,
             material_type,
             collection_date,
             responsible_researcher_id,
             status,
             storage_condition,
             storage_location,
             quantity,
             unit_id,
             parent_sample_id,
             description,
             notes,
             metadata,
             created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::date,
             $12, $13, $14, $15, $16, $17, $18, $19, $20, $21::jsonb, $22
           )
           RETURNING id`,
          [
            params.labId,
            projectId,
            sampleScopeType,
            normalizedCode,
            normalizedName,
            normalizedType,
            params.input.source?.trim() || null,
            params.input.organismSpecies?.trim() || null,
            params.input.genotypeCultivar?.trim() || null,
            params.input.materialType?.trim() || null,
            params.input.collectionDate || null,
            responsibleResearcherId,
            status,
            params.input.storageCondition?.trim() || null,
            params.input.storageLocation?.trim() || null,
            params.input.quantity ?? null,
            params.input.unitId ?? null,
            params.input.parentSampleId ?? null,
            params.input.description?.trim() || null,
            params.input.notes?.trim() || null,
            JSON.stringify(params.input.metadata ?? {}),
            params.userId,
          ]
        );
        insertedId = insertRes.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'SAMPLE_CODE_CONFLICT',
            `Bu numune kodu (${normalizedCode}) aktif laboratuvarınızda zaten kayıtlı.`
          );
        }
        throw err;
      }

      const createdSample = await fetchSampleDetailByIdWithClient(
        client,
        insertedId,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'sample.created',
        entityType: 'sample',
        entityId: createdSample.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          sampleCode: createdSample.sampleCode,
          sampleType: createdSample.sampleType,
          status: createdSample.status,
          projectId: createdSample.project?.id ?? null,
          responsibleResearcherId: createdSample.responsibleResearcher.id,
        },
      });

      return createdSample;
    }
  );
}

export interface UpdateSampleInput {
  sampleCode?: string | undefined;
  name?: string | undefined;
  sampleType?: SampleType | undefined;
  projectId?: string | null | undefined;
  source?: string | null | undefined;
  organismSpecies?: string | null | undefined;
  genotypeCultivar?: string | null | undefined;
  materialType?: string | null | undefined;
  collectionDate?: string | null | undefined;
  responsibleResearcherId?: string | undefined;
  status?: Exclude<SampleStatus, 'archived'> | undefined;
  storageCondition?: string | null | undefined;
  storageLocation?: string | null | undefined;
  quantity?: number | null | undefined;
  unitId?: string | null | undefined;
  description?: string | null | undefined;
  notes?: string | null | undefined;
  metadata?: SampleMetadata | undefined;
}

export async function updateAuthorizedSample(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    sampleId: string;
    ipAddress?: string | null | undefined;
    input: UpdateSampleInput;
  }
): Promise<SampleItem> {
  assertWriteRoleAllowed(params.userRole);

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
        sample_code: string;
        name: string;
        sample_type: string;
        project_id: string | null;
        source: string | null;
        organism_species: string | null;
        genotype_cultivar: string | null;
        material_type: string | null;
        collection_date: string | null;
        responsible_researcher_id: string;
        status: SampleStatus;
        storage_condition: string | null;
        storage_location: string | null;
        quantity: string | null;
        unit_id: string | null;
        description: string | null;
        notes: string | null;
        metadata: SampleMetadata;
      }>(
        `SELECT
           id,
           sample_code,
           name,
           sample_type,
           project_id,
           source,
           organism_species,
           genotype_cultivar,
           material_type,
           collection_date::text AS collection_date,
           responsible_researcher_id,
           status,
           storage_condition,
           storage_location,
           quantity::text AS quantity,
           unit_id,
           description,
           notes,
           metadata
         FROM public.samples
         WHERE id = $1
           AND lab_id = $2
           AND lab_id = public.app_current_lab_id()
         FOR UPDATE`,
        [params.sampleId, params.labId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(
          404,
          'SAMPLE_NOT_FOUND',
          'Numune bulunamadı veya bu numuneyi düzenleme yetkiniz bulunmuyor.'
        );
      }

      const isAdminUnarchiving =
        params.userRole === 'lab_admin' &&
        existing.status === 'archived' &&
        params.input.status !== undefined;

      if (existing.status === 'archived' && !isAdminUnarchiving) {
        throw new AppError(
          409,
          'SAMPLE_ARCHIVED_READONLY',
          'Arşivlenmiş numuneler doğrudan düzenlenemez.'
        );
      }

      const nextCode =
        params.input.sampleCode !== undefined
          ? params.input.sampleCode.trim().toUpperCase()
          : existing.sample_code;
      const nextName =
        params.input.name !== undefined ? params.input.name.trim() : existing.name;
      const nextType =
        params.input.sampleType !== undefined
          ? params.input.sampleType.trim().toLowerCase()
          : existing.sample_type;
      const nextProjectId =
        params.input.projectId !== undefined ? params.input.projectId : existing.project_id;
      const nextResponsibleId =
        params.input.responsibleResearcherId !== undefined
          ? params.input.responsibleResearcherId
          : existing.responsible_researcher_id;
      const nextStatus: SampleStatus =
        params.input.status !== undefined ? params.input.status : existing.status;

      const nextSource =
        params.input.source !== undefined
          ? params.input.source?.trim() || null
          : existing.source;
      const nextOrganism =
        params.input.organismSpecies !== undefined
          ? params.input.organismSpecies?.trim() || null
          : existing.organism_species;
      const nextGenotype =
        params.input.genotypeCultivar !== undefined
          ? params.input.genotypeCultivar?.trim() || null
          : existing.genotype_cultivar;
      const nextMaterial =
        params.input.materialType !== undefined
          ? params.input.materialType?.trim() || null
          : existing.material_type;
      const nextCollectionDate =
        params.input.collectionDate !== undefined
          ? params.input.collectionDate || null
          : existing.collection_date;
      const nextStorageCondition =
        params.input.storageCondition !== undefined
          ? params.input.storageCondition?.trim() || null
          : existing.storage_condition;
      const nextStorageLocation =
        params.input.storageLocation !== undefined
          ? params.input.storageLocation?.trim() || null
          : existing.storage_location;
      const nextQuantity =
        params.input.quantity !== undefined
          ? params.input.quantity
          : existing.quantity !== null
            ? Number(existing.quantity)
            : null;
      const nextUnitId =
        params.input.unitId !== undefined ? params.input.unitId : existing.unit_id;
      const nextDescription =
        params.input.description !== undefined
          ? params.input.description?.trim() || null
          : existing.description;
      const nextNotes =
        params.input.notes !== undefined
          ? params.input.notes?.trim() || null
          : existing.notes;
      const nextMetadata =
        params.input.metadata !== undefined ? params.input.metadata : existing.metadata;

      if (nextProjectId !== existing.project_id) {
        await verifyProjectWriteAccess(client, nextProjectId, params.labId);
      }

      if (nextResponsibleId !== existing.responsible_researcher_id) {
        await verifyResponsibleResearcherInLab(client, nextResponsibleId, params.labId);
      }

      try {
        await client.query(
          `UPDATE public.samples
           SET sample_code = $1,
               name = $2,
               sample_type = $3,
               project_id = $4,
               source = $5,
               organism_species = $6,
               genotype_cultivar = $7,
               material_type = $8,
               collection_date = $9::date,
               responsible_researcher_id = $10,
               status = $11,
               storage_condition = $12,
               storage_location = $13,
               quantity = $14,
               unit_id = $15,
               description = $16,
               notes = $17,
               metadata = $18::jsonb
           WHERE id = $19
             AND lab_id = $20`,
          [
            nextCode,
            nextName,
            nextType,
            nextProjectId,
            nextSource,
            nextOrganism,
            nextGenotype,
            nextMaterial,
            nextCollectionDate,
            nextResponsibleId,
            nextStatus,
            nextStorageCondition,
            nextStorageLocation,
            nextQuantity,
            nextUnitId,
            nextDescription,
            nextNotes,
            JSON.stringify(nextMetadata ?? {}),
            params.sampleId,
            params.labId,
          ]
        );
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'SAMPLE_CODE_CONFLICT',
            `Bu numune kodu (${nextCode}) aktif laboratuvarınızda zaten kayıtlı.`
          );
        }
        throw err;
      }

      const updatedSample = await fetchSampleDetailByIdWithClient(
        client,
        params.sampleId,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'sample.updated',
        entityType: 'sample',
        entityId: updatedSample.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          sampleCode: updatedSample.sampleCode,
          previousStatus: existing.status,
          newStatus: updatedSample.status,
          projectId: updatedSample.project?.id ?? null,
          updatedFields: Object.keys(params.input).filter(
            (k) => params.input[k as keyof UpdateSampleInput] !== undefined
          ),
        },
      });

      return updatedSample;
    }
  );
}

export async function archiveAuthorizedSample(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    sampleId: string;
    reason?: string | null | undefined;
    ipAddress?: string | null | undefined;
  }
): Promise<SampleItem> {
  assertWriteRoleAllowed(params.userRole);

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
        sample_code: string;
        status: SampleStatus;
        notes: string | null;
      }>(
        `SELECT id, sample_code, status, notes
         FROM public.samples
         WHERE id = $1
           AND lab_id = $2
           AND lab_id = public.app_current_lab_id()
         FOR UPDATE`,
        [params.sampleId, params.labId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(
          404,
          'SAMPLE_NOT_FOUND',
          'Numune bulunamadı veya bu numuneyi arşivleme yetkiniz bulunmuyor.'
        );
      }

      if (existing.status === 'archived') {
        throw new AppError(
          409,
          'SAMPLE_ALREADY_ARCHIVED',
          'Bu numune zaten arşivlenmiş durumda.'
        );
      }

      const trimmedReason = params.reason?.trim() || null;
      const updatedNotes = trimmedReason
        ? existing.notes
          ? `${existing.notes}\n[Arşiv Notu]: ${trimmedReason}`
          : `[Arşiv Notu]: ${trimmedReason}`
        : existing.notes;

      await client.query(
        `UPDATE public.samples
         SET status = 'archived',
             notes = $1,
             archived_at = pg_catalog.clock_timestamp()
         WHERE id = $2
           AND lab_id = $3`,
        [updatedNotes, params.sampleId, params.labId]
      );

      const archivedSample = await fetchSampleDetailByIdWithClient(
        client,
        params.sampleId,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'sample.archived',
        entityType: 'sample',
        entityId: archivedSample.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          sampleCode: archivedSample.sampleCode,
          previousStatus: existing.status,
          reason: trimmedReason,
        },
      });

      return archivedSample;
    }
  );
}

export async function unarchiveAuthorizedSample(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    sampleId: string;
    targetStatus?: SampleStatus | undefined;
    ipAddress?: string | null | undefined;
  }
): Promise<SampleItem> {
  if (params.userRole !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_SAMPLE_UNARCHIVE',
      'Arşivlenmiş numuneyi yalnızca laboratuvar yöneticisi (lab_admin) arşivden çıkarabilir.'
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
        sample_code: string;
        status: SampleStatus;
      }>(
        `SELECT id, sample_code, status
         FROM public.samples
         WHERE id = $1
           AND lab_id = $2
           AND lab_id = public.app_current_lab_id()
         FOR UPDATE`,
        [params.sampleId, params.labId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'SAMPLE_NOT_FOUND', 'Numune bulunamadı.');
      }

      if (existing.status !== 'archived') {
        throw new AppError(409, 'SAMPLE_NOT_ARCHIVED', 'Bu numune arşivli durumda değil.');
      }

      const nextStatus: SampleStatus =
        params.targetStatus && params.targetStatus !== 'archived'
          ? params.targetStatus
          : 'registered';

      await client.query(
        `UPDATE public.samples
         SET status = $1,
             archived_at = NULL
         WHERE id = $2 AND lab_id = $3`,
        [nextStatus, params.sampleId, params.labId]
      );

      const restored = await fetchSampleDetailByIdWithClient(
        client,
        params.sampleId,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'sample.unarchived',
        entityType: 'sample',
        entityId: restored.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          sampleCode: restored.sampleCode,
          previousStatus: existing.status,
          newStatus: nextStatus,
        },
      });

      return restored;
    }
  );
}

export async function deleteAuthorizedSample(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    sampleId: string;
    force?: boolean;
    ipAddress?: string | null | undefined;
  }
): Promise<{ deletedId: string; sampleCode: string; cleanedDependencies: Record<string, number> }> {
  if (params.userRole !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_SAMPLE_DELETE',
      'Numuneyi kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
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
        sample_code: string;
        name: string;
        status: SampleStatus;
      }>(
        `SELECT id, sample_code, name, status
         FROM public.samples
         WHERE id = $1
           AND lab_id = $2
           AND lab_id = public.app_current_lab_id()
         FOR UPDATE`,
        [params.sampleId, params.labId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'SAMPLE_NOT_FOUND', 'Silinecek numune bulunamadı.');
      }

      const depRes = await client.query<{
        experiment_links: number;
        eln_links: number;
        lineage_links: number;
        activity_links: number;
        observations: number;
        worklist_items: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.experiment_samples WHERE sample_id = $1 AND lab_id = $2) AS experiment_links,
           (SELECT COUNT(*)::int FROM public.eln_entry_samples WHERE sample_id = $1 AND lab_id = $2) AS eln_links,
           (SELECT COUNT(*)::int FROM public.sample_relationships WHERE (parent_sample_id = $1 OR child_sample_id = $1) AND lab_id = $2) AS lineage_links,
           (SELECT COUNT(*)::int FROM public.sample_activity_links WHERE sample_id = $1 AND lab_id = $2) AS activity_links,
           (SELECT COUNT(*)::int FROM public.experiment_observations WHERE sample_id = $1 AND lab_id = $2) AS observations,
           (SELECT COUNT(*)::int FROM public.worklist_items WHERE sample_id = $1 AND lab_id = $2) AS worklist_items`,
        [params.sampleId, params.labId]
      );

      const counts = depRes.rows[0] ?? {
        experiment_links: 0,
        eln_links: 0,
        lineage_links: 0,
        activity_links: 0,
        observations: 0,
        worklist_items: 0,
      };
      const dependencies: Record<string, number> = {};
      if (counts.experiment_links > 0) dependencies.experimentLinks = counts.experiment_links;
      if (counts.eln_links > 0) dependencies.elnLinks = counts.eln_links;
      if (counts.lineage_links > 0) dependencies.lineageLinks = counts.lineage_links;
      if (counts.activity_links > 0) dependencies.activityLinks = counts.activity_links;
      if (counts.observations > 0) dependencies.observations = counts.observations;
      if (counts.worklist_items > 0) dependencies.worklistItems = counts.worklist_items;

      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !params.force) {
        throw new AppError(
          409,
          'SAMPLE_HAS_DEPENDENCIES',
          `Bu numuneye bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}). Kalıcı silmek için zorunlu silmeyi (force=true) onaylayın veya numuneyi arşivleyin.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      try {
        if (params.force) {
          await client.query(
            `UPDATE public.experiment_observations SET sample_id = NULL WHERE sample_id = $1 AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
          await client.query(
            `UPDATE public.experiment_replicates SET sample_id = NULL WHERE sample_id = $1 AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
          await client.query(
            `UPDATE public.experiment_spatial_cells SET sample_id = NULL WHERE sample_id = $1 AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
          await client.query(
            `UPDATE public.worklist_items SET sample_id = NULL WHERE sample_id = $1 AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
          await client.query(
            `DELETE FROM public.experiment_samples WHERE sample_id = $1 AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
          await client.query(
            `DELETE FROM public.eln_entry_samples WHERE sample_id = $1 AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
          await client.query(
            `DELETE FROM public.sample_relationships WHERE (parent_sample_id = $1 OR child_sample_id = $1) AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
          await client.query(
            `DELETE FROM public.sample_activity_links WHERE sample_id = $1 AND lab_id = $2`,
            [params.sampleId, params.labId]
          );
        }

        await client.query(
          `DELETE FROM public.samples WHERE id = $1 AND lab_id = $2`,
          [params.sampleId, params.labId]
        );
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23503') {
          throw new AppError(
            409,
            'SAMPLE_HAS_PROTECTED_DEPENDENCIES',
            'Bu numuneye bağlı korumalı kayıtlar (ör. analiz sonucu, kalite olayı veya bitki materyali bağlantısı) bulunduğu için kalıcı olarak silinemez. Bunun yerine numuneyi arşivleyin.',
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
        eventType: 'sample.deleted',
        entityType: 'sample',
        entityId: params.sampleId,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          sampleCode: existing.sample_code,
          name: existing.name,
          previousStatus: existing.status,
          force: Boolean(params.force),
          cleanedDependencies: dependencies,
        },
      });

      return {
        deletedId: params.sampleId,
        sampleCode: existing.sample_code,
        cleanedDependencies: dependencies,
      };
    }
  );
}

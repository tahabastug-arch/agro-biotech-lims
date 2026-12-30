import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import type { ProjectAccessLevel, ProjectStatus } from '../projects/projects.types.js';
import { listActiveLabResearchers } from '../samples/samples.service.js';
import type {
  ExperimentSampleUsageRole,
  LabResearcherOption,
  SampleStatus,
  SampleType,
} from '../samples/samples.types.js';
import type {
  ExperimentDesignType,
  ExperimentDetailItem,
  ExperimentGroupItem,
  ExperimentGroupType,
  ExperimentReplicateItem,
  ExperimentReplicateStatus,
  ExperimentSampleLinkItem,
  ExperimentSortBy,
  ExperimentStatus,
  ExperimentSummaryItem,
  ExperimentType,
  ExperimentsPagination,
  SortOrder,
} from './experiments.types.js';

interface ExperimentRow {
  id: string;
  lab_id: string;
  lab_code: string;
  lab_name: string;
  experiment_code: string;
  title: string;
  objective: string | null;
  description: string | null;
  experiment_type: string;
  design_type: string;
  design_config: Record<string, unknown> | null;
  organism_species: string | null;
  genotype_cultivar: string | null;
  experimental_material: string | null;
  experimental_unit: string | null;
  treatment_summary: string | null;
  planned_replicates_per_group: number;
  start_date: string | null;
  end_date: string | null;
  status: ExperimentStatus;
  notes: string | null;
  metadata: Record<string, unknown> | null;
  project_id: string;
  project_code: string;
  project_title: string;
  project_access_level: ProjectAccessLevel;
  project_status: ProjectStatus;
  lead_id: string;
  lead_full_name: string;
  lead_email: string;
  lead_title: string | null;
  created_by_id: string;
  created_by_full_name: string;
  created_by_email: string;
  created_by_title: string | null;
  group_count: number;
  replicate_count: number;
  linked_sample_count: number;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ExperimentGroupRow {
  id: string;
  experiment_id: string;
  lab_id: string;
  group_code: string;
  name: string;
  group_type: ExperimentGroupType;
  treatment_name: string;
  treatment_dose: string | null;
  treatment_unit: string | null;
  experimental_unit: string | null;
  replicate_count: number;
  block_label: string | null;
  description: string | null;
  factors: Record<string, unknown> | null;
  display_order: number;
  is_active: boolean;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ExperimentReplicateRow {
  id: string;
  experiment_id: string;
  group_id: string;
  group_code: string;
  group_name: string;
  lab_id: string;
  replicate_number: number;
  replicate_code: string;
  experimental_unit_label: string | null;
  block_number: number | null;
  sample_id: string | null;
  sample_code: string | null;
  sample_name: string | null;
  status: ExperimentReplicateStatus;
  outcome_notes: string | null;
  measurements: Record<string, unknown> | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface ExperimentSampleLinkRow {
  link_id: string;
  experiment_id: string;
  sample_id: string;
  sample_code: string;
  sample_name: string;
  sample_type: SampleType;
  sample_status: SampleStatus;
  organism_species: string | null;
  genotype_cultivar: string | null;
  group_id: string | null;
  group_code: string | null;
  group_name: string | null;
  replicate_id: string | null;
  replicate_code: string | null;
  usage_role: ExperimentSampleUsageRole;
  notes: string | null;
  is_active: boolean;
  linked_at: Date;
  linked_by_full_name: string;
  unlinked_at: Date | null;
  unlinked_by_full_name: string | null;
  unlink_reason: string | null;
}

const WRITE_ROLES: ReadonlySet<LabRole> = new Set<LabRole>([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
]);

const SORT_COLUMN_MAP: Record<ExperimentSortBy, string> = {
  createdAt: 'e.created_at',
  updatedAt: 'e.updated_at',
  experimentCode: 'e.experiment_code',
  title: 'e.title',
  startDate: 'e.start_date',
  endDate: 'e.end_date',
  status: 'e.status',
};

const EXPERIMENT_SUMMARY_SELECT_SQL = `
  SELECT
    e.id,
    e.lab_id,
    l.code AS lab_code,
    l.name AS lab_name,
    e.experiment_code,
    e.title,
    e.objective,
    e.description,
    e.experiment_type,
    e.design_type,
    e.design_config,
    e.organism_species,
    e.genotype_cultivar,
    e.experimental_material,
    e.experimental_unit,
    e.treatment_summary,
    e.planned_replicates_per_group,
    e.start_date::text AS start_date,
    e.end_date::text AS end_date,
    e.status,
    e.notes,
    e.metadata,
    p.id AS project_id,
    p.code AS project_code,
    p.title AS project_title,
    p.access_level AS project_access_level,
    p.status AS project_status,
    lead.id AS lead_id,
    lead.full_name AS lead_full_name,
    lead.email AS lead_email,
    lead.title AS lead_title,
    creator.id AS created_by_id,
    creator.full_name AS created_by_full_name,
    creator.email AS created_by_email,
    creator.title AS created_by_title,
    (
      SELECT count(*)::int
      FROM public.experiment_groups eg
      WHERE eg.experiment_id = e.id AND eg.is_active = true
    ) AS group_count,
    (
      SELECT count(*)::int
      FROM public.experiment_replicates er
      WHERE er.experiment_id = e.id AND er.is_active = true
    ) AS replicate_count,
    (
      SELECT count(*)::int
      FROM public.experiment_samples es
      WHERE es.experiment_id = e.id AND es.is_active = true
    ) AS linked_sample_count,
    e.archived_at,
    e.created_at,
    e.updated_at
  FROM public.experiments e
  JOIN public.labs l
    ON l.id = e.lab_id
  JOIN public.projects p
    ON p.id = e.project_id
   AND p.lab_id = e.lab_id
  JOIN public.users lead
    ON lead.id = e.lead_researcher_id
  JOIN public.users creator
    ON creator.id = e.created_by_user_id
`;

function mapExperimentRow(row: ExperimentRow): ExperimentSummaryItem {
  return {
    id: row.id,
    labId: row.lab_id,
    labCode: row.lab_code,
    labName: row.lab_name,
    experimentCode: row.experiment_code,
    title: row.title,
    objective: row.objective,
    description: row.description,
    experimentType: row.experiment_type,
    designType: row.design_type,
    designConfig: row.design_config ?? {},
    organismSpecies: row.organism_species,
    genotypeCultivar: row.genotype_cultivar,
    experimentalMaterial: row.experimental_material,
    experimentalUnit: row.experimental_unit,
    treatmentSummary: row.treatment_summary,
    plannedReplicatesPerGroup: row.planned_replicates_per_group,
    startDate: row.start_date,
    endDate: row.end_date,
    status: row.status,
    notes: row.notes,
    metadata: row.metadata ?? {},
    project: {
      id: row.project_id,
      code: row.project_code,
      title: row.project_title,
      accessLevel: row.project_access_level,
      status: row.project_status,
    },
    leadResearcher: {
      id: row.lead_id,
      fullName: row.lead_full_name,
      email: row.lead_email,
      title: row.lead_title,
    },
    createdBy: {
      id: row.created_by_id,
      fullName: row.created_by_full_name,
      email: row.created_by_email,
      title: row.created_by_title,
    },
    groupCount: row.group_count,
    replicateCount: row.replicate_count,
    linkedSampleCount: row.linked_sample_count,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapGroupRow(row: ExperimentGroupRow): ExperimentGroupItem {
  return {
    id: row.id,
    experimentId: row.experiment_id,
    labId: row.lab_id,
    groupCode: row.group_code,
    name: row.name,
    groupType: row.group_type,
    treatmentName: row.treatment_name,
    treatmentDose: row.treatment_dose !== null ? Number(row.treatment_dose) : null,
    treatmentUnit: row.treatment_unit,
    experimentalUnit: row.experimental_unit,
    replicateCount: row.replicate_count,
    blockLabel: row.block_label,
    description: row.description,
    factors: row.factors ?? {},
    displayOrder: row.display_order,
    isActive: row.is_active,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapReplicateRow(row: ExperimentReplicateRow): ExperimentReplicateItem {
  return {
    id: row.id,
    experimentId: row.experiment_id,
    groupId: row.group_id,
    groupCode: row.group_code,
    groupName: row.group_name,
    labId: row.lab_id,
    replicateNumber: row.replicate_number,
    replicateCode: row.replicate_code,
    experimentalUnitLabel: row.experimental_unit_label,
    blockNumber: row.block_number,
    sampleId: row.sample_id,
    sampleCode: row.sample_code,
    sampleName: row.sample_name,
    status: row.status,
    outcomeNotes: row.outcome_notes,
    measurements: row.measurements ?? {},
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapSampleLinkRow(row: ExperimentSampleLinkRow): ExperimentSampleLinkItem {
  return {
    linkId: row.link_id,
    experimentId: row.experiment_id,
    sampleId: row.sample_id,
    sampleCode: row.sample_code,
    sampleName: row.sample_name,
    sampleType: row.sample_type,
    sampleStatus: row.sample_status,
    organismSpecies: row.organism_species,
    genotypeCultivar: row.genotype_cultivar,
    groupId: row.group_id,
    groupCode: row.group_code,
    groupName: row.group_name,
    replicateId: row.replicate_id,
    replicateCode: row.replicate_code,
    usageRole: row.usage_role,
    notes: row.notes,
    isActive: row.is_active,
    linkedAt: row.linked_at.toISOString(),
    linkedByFullName: row.linked_by_full_name,
    unlinkedAt: row.unlinked_at ? row.unlinked_at.toISOString() : null,
    unlinkedByFullName: row.unlinked_by_full_name,
    unlinkReason: row.unlink_reason,
  };
}

function assertWriteRoleAllowed(role: LabRole): void {
  if (!WRITE_ROLES.has(role)) {
    throw new AppError(
      403,
      'EXPERIMENT_WRITE_FORBIDDEN',
      'Gözlemci (viewer) rolündeki kullanıcılar deney oluşturamaz, düzenleyemez veya arşivleyemez.'
    );
  }
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

async function verifyProjectWriteAccess(
  client: DbClient,
  projectId: string,
  labId: string
): Promise<void> {
  const checkRes = await client.query<{ can_write: boolean }>(
    `SELECT public.app_can_write_project_in_current_lab($1::uuid, $2::uuid) AS can_write`,
    [projectId, labId]
  );

  if (!checkRes.rows[0]?.can_write) {
    throw new AppError(
      403,
      'PROJECT_ACCESS_DENIED',
      'Seçilen araştırma projesine erişim veya bu proje altında deney yönetme yetkiniz bulunmuyor.'
    );
  }
}

async function verifyLeadResearcherInLab(
  client: DbClient,
  userId: string,
  labId: string
): Promise<void> {
  const checkRes = await client.query<{ is_member: boolean }>(
    `SELECT public.app_is_active_member_of_lab($1::uuid, $2::uuid) AS is_member`,
    [userId, labId]
  );

  if (!checkRes.rows[0]?.is_member) {
    throw new AppError(
      400,
      'INVALID_LEAD_RESEARCHER',
      'Seçilen deney sorumlusu aktif laboratuvarın yetkili bir üyesi değil.'
    );
  }
}

async function lockWritableExperiment(
  client: DbClient,
  experimentId: string,
  labId: string,
  options?: { allowArchivedForAdminReopen?: boolean }
): Promise<{
  id: string;
  experiment_code: string;
  project_id: string;
  status: ExperimentStatus;
  start_date: string | null;
  end_date: string | null;
}> {
  const res = await client.query<{
    id: string;
    experiment_code: string;
    project_id: string;
    status: ExperimentStatus;
    start_date: string | null;
    end_date: string | null;
  }>(
    `SELECT id, experiment_code, project_id, status, start_date::text AS start_date, end_date::text AS end_date
     FROM public.experiments
     WHERE id = $1
       AND lab_id = $2
       AND lab_id = public.app_current_lab_id()
     FOR UPDATE`,
    [experimentId, labId]
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      404,
      'EXPERIMENT_NOT_FOUND',
      'Deney bulunamadı veya bu deney üzerinde işlem yapma yetkiniz bulunmuyor.'
    );
  }

  if (row.status === 'archived' && !options?.allowArchivedForAdminReopen) {
    throw new AppError(
      409,
      'EXPERIMENT_ARCHIVED_READONLY',
      'Arşivlenmiş deneyler doğrudan değiştirilemez.'
    );
  }

  await verifyProjectWriteAccess(client, row.project_id, labId);
  return row;
}

async function fetchExperimentDetailByIdWithClient(
  client: DbClient,
  experimentId: string,
  labId: string
): Promise<ExperimentDetailItem> {
  const expRes = await client.query<ExperimentRow>(
    `${EXPERIMENT_SUMMARY_SELECT_SQL}
     WHERE e.id = $1
       AND e.lab_id = $2
       AND e.lab_id = public.app_current_lab_id()
     LIMIT 1`,
    [experimentId, labId]
  );

  const expRow = expRes.rows[0];
  if (!expRow) {
    throw new AppError(
      404,
      'EXPERIMENT_NOT_FOUND',
      'Deney bulunamadı veya bu deneye erişim yetkiniz bulunmuyor.'
    );
  }

  const [groupsRes, repsRes, linksRes] = await Promise.all([
    client.query<ExperimentGroupRow>(
      `SELECT
         id,
         experiment_id,
         lab_id,
         group_code,
         name,
         group_type,
         treatment_name,
         treatment_dose::text AS treatment_dose,
         treatment_unit,
         experimental_unit,
         replicate_count,
         block_label,
         description,
         factors,
         display_order,
         is_active,
         archived_at,
         created_at,
         updated_at
       FROM public.experiment_groups
       WHERE experiment_id = $1
         AND lab_id = $2
         AND is_active = true
       ORDER BY display_order ASC, group_code ASC`,
      [experimentId, labId]
    ),
    client.query<ExperimentReplicateRow>(
      `SELECT
         er.id,
         er.experiment_id,
         er.group_id,
         eg.group_code,
         eg.name AS group_name,
         er.lab_id,
         er.replicate_number,
         er.replicate_code,
         er.experimental_unit_label,
         er.block_number,
         er.sample_id,
         s.sample_code,
         s.name AS sample_name,
         er.status,
         er.outcome_notes,
         er.measurements,
         er.is_active,
         er.created_at,
         er.updated_at
       FROM public.experiment_replicates er
       JOIN public.experiment_groups eg
         ON eg.id = er.group_id
        AND eg.experiment_id = er.experiment_id
       LEFT JOIN public.samples s
         ON s.id = er.sample_id
        AND s.lab_id = er.lab_id
       WHERE er.experiment_id = $1
         AND er.lab_id = $2
         AND er.is_active = true
         AND eg.is_active = true
       ORDER BY eg.display_order ASC, eg.group_code ASC, er.replicate_number ASC`,
      [experimentId, labId]
    ),
    client.query<ExperimentSampleLinkRow>(
      `SELECT
         es.id AS link_id,
         es.experiment_id,
         s.id AS sample_id,
         s.sample_code,
         s.name AS sample_name,
         s.sample_type,
         s.status AS sample_status,
         s.organism_species,
         s.genotype_cultivar,
         eg.id AS group_id,
         eg.group_code,
         eg.name AS group_name,
         er.id AS replicate_id,
         er.replicate_code,
         es.usage_role,
         es.notes,
         es.is_active,
         es.linked_at,
         lb.full_name AS linked_by_full_name,
         es.unlinked_at,
         ub.full_name AS unlinked_by_full_name,
         es.unlink_reason
       FROM public.experiment_samples es
       JOIN public.samples s
         ON s.id = es.sample_id
        AND s.lab_id = es.lab_id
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
       WHERE es.experiment_id = $1
         AND es.lab_id = $2
       ORDER BY es.is_active DESC, es.linked_at DESC`,
      [experimentId, labId]
    ),
  ]);

  const allLinks = linksRes.rows.map(mapSampleLinkRow);

  return {
    ...mapExperimentRow(expRow),
    groups: groupsRes.rows.map(mapGroupRow),
    replicates: repsRes.rows.map(mapReplicateRow),
    linkedSamples: allLinks.filter((l) => l.isActive),
    sampleLinkHistory: allLinks,
  };
}

export interface ListExperimentsParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  search?: string | undefined;
  projectId?: string | undefined;
  experimentType?: string | undefined;
  designType?: string | undefined;
  status?: ExperimentStatus | undefined;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
  sortBy?: ExperimentSortBy | undefined;
  sortOrder?: SortOrder | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export async function listAuthorizedExperiments(
  pool: DbPool,
  params: ListExperimentsParams
): Promise<{
  items: ExperimentSummaryItem[];
  pagination: ExperimentsPagination;
  labMembers: LabResearcherOption[];
}> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const sortBy: ExperimentSortBy = params.sortBy ?? 'createdAt';
  const sortOrder: SortOrder = params.sortOrder ?? 'desc';
  const sortColumn = SORT_COLUMN_MAP[sortBy] ?? 'e.created_at';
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
        'e.lab_id = $1',
        'e.lab_id = public.app_current_lab_id()',
      ];

      if (params.projectId) {
        values.push(params.projectId);
        conditions.push(`e.project_id = $${values.length}::uuid`);
      }

      if (params.experimentType && params.experimentType.trim().length > 0) {
        values.push(params.experimentType.trim().toLowerCase());
        conditions.push(`e.experiment_type = $${values.length}`);
      }

      if (params.designType && params.designType.trim().length > 0) {
        values.push(params.designType.trim().toLowerCase());
        conditions.push(`e.design_type = $${values.length}`);
      }

      if (params.status) {
        values.push(params.status);
        conditions.push(`e.status = $${values.length}`);
      }

      if (params.dateFrom) {
        values.push(params.dateFrom);
        conditions.push(
          `(e.start_date >= $${values.length}::date OR e.end_date >= $${values.length}::date)`
        );
      }

      if (params.dateTo) {
        values.push(params.dateTo);
        conditions.push(
          `(e.start_date <= $${values.length}::date OR e.end_date <= $${values.length}::date)`
        );
      }

      if (params.search && params.search.trim().length > 0) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(
            e.experiment_code ILIKE $${idx}
            OR e.title ILIKE $${idx}
            OR COALESCE(e.organism_species, '') ILIKE $${idx}
            OR COALESCE(e.genotype_cultivar, '') ILIKE $${idx}
            OR COALESCE(e.experimental_material, '') ILIKE $${idx}
            OR COALESCE(e.treatment_summary, '') ILIKE $${idx}
            OR COALESCE(e.objective, '') ILIKE $${idx}
          )`
        );
      }

      const whereClause = conditions.join(' AND ');

      const countRes = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total
         FROM public.experiments e
         WHERE ${whereClause}`,
        values
      );

      const totalCount = Number.parseInt(countRes.rows[0]?.total ?? '0', 10);
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      const offset = (page - 1) * pageSize;

      const listValues = [...values, pageSize, offset];
      const limitParam = `$${values.length + 1}`;
      const offsetParam = `$${values.length + 2}`;

      const rowsRes = await client.query<ExperimentRow>(
        `${EXPERIMENT_SUMMARY_SELECT_SQL}
         WHERE ${whereClause}
         ORDER BY ${sortColumn} ${directionSql} NULLS LAST, e.experiment_code ASC
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        listValues
      );

      const labMembers = await listActiveLabResearchers(client, params.labId);

      return {
        items: rowsRes.rows.map(mapExperimentRow),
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

export async function getAuthorizedExperimentById(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    experimentId: string;
  }
): Promise<ExperimentDetailItem> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      return fetchExperimentDetailByIdWithClient(
        client,
        params.experimentId,
        params.labId
      );
    }
  );
}

export interface CreateExperimentInput {
  experimentCode: string;
  title: string;
  projectId: string;
  objective?: string | null | undefined;
  description?: string | null | undefined;
  leadResearcherId?: string | undefined;
  experimentType: ExperimentType;
  designType?: ExperimentDesignType | undefined;
  designConfig?: Record<string, unknown> | undefined;
  organismSpecies?: string | null | undefined;
  genotypeCultivar?: string | null | undefined;
  experimentalMaterial?: string | null | undefined;
  experimentalUnit?: string | null | undefined;
  treatmentSummary?: string | null | undefined;
  plannedReplicatesPerGroup?: number | undefined;
  startDate?: string | null | undefined;
  endDate?: string | null | undefined;
  status?: Exclude<ExperimentStatus, 'archived'> | undefined;
  notes?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export async function createAuthorizedExperiment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    ipAddress?: string | null | undefined;
    input: CreateExperimentInput;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  const normalizedCode = params.input.experimentCode.trim().toUpperCase();
  const normalizedTitle = params.input.title.trim();
  const normalizedType = params.input.experimentType.trim().toLowerCase();
  const normalizedDesignType = (
    params.input.designType ?? 'completely_randomized'
  )
    .trim()
    .toLowerCase();
  const leadResearcherId = params.input.leadResearcherId ?? params.userId;
  const status: ExperimentStatus = params.input.status ?? 'planned';

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      await verifyProjectWriteAccess(client, params.input.projectId, params.labId);
      await verifyLeadResearcherInLab(client, leadResearcherId, params.labId);

      let insertedId: string;
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.experiments (
             lab_id,
             project_id,
             scope_type,
             experiment_code,
             title,
             objective,
             description,
             lead_researcher_id,
             experiment_type,
             design_type,
             design_config,
             organism_species,
             genotype_cultivar,
             experimental_material,
             experimental_unit,
             treatment_summary,
             planned_replicates_per_group,
             start_date,
             end_date,
             status,
             notes,
             metadata,
             created_by_user_id
           ) VALUES (
             $1, $2, 'project', $3, $4, $5, $6, $7, $8, $9, $10::jsonb,
             $11, $12, $13, $14, $15, $16, $17::date, $18::date,
             $19, $20, $21::jsonb, $22
           )
           RETURNING id`,
          [
            params.labId,
            params.input.projectId,
            normalizedCode,
            normalizedTitle,
            params.input.objective?.trim() || null,
            params.input.description?.trim() || null,
            leadResearcherId,
            normalizedType,
            normalizedDesignType,
            JSON.stringify(params.input.designConfig ?? {}),
            params.input.organismSpecies?.trim() || null,
            params.input.genotypeCultivar?.trim() || null,
            params.input.experimentalMaterial?.trim() || null,
            params.input.experimentalUnit?.trim() || null,
            params.input.treatmentSummary?.trim() || null,
            params.input.plannedReplicatesPerGroup ?? 3,
            params.input.startDate || null,
            params.input.endDate || null,
            status,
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
            'EXPERIMENT_CODE_CONFLICT',
            `Bu deney kodu (${normalizedCode}) aktif laboratuvarınızda zaten kayıtlı.`
          );
        }
        throw err;
      }

      const detail = await fetchExperimentDetailByIdWithClient(
        client,
        insertedId,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.created',
        entityType: 'experiment',
        entityId: detail.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentCode: detail.experimentCode,
          projectId: detail.project.id,
          projectCode: detail.project.code,
          experimentType: detail.experimentType,
          designType: detail.designType,
          status: detail.status,
        },
      });

      return detail;
    }
  );
}

export interface UpdateExperimentInput {
  experimentCode?: string | undefined;
  title?: string | undefined;
  objective?: string | null | undefined;
  description?: string | null | undefined;
  leadResearcherId?: string | undefined;
  experimentType?: ExperimentType | undefined;
  designType?: ExperimentDesignType | undefined;
  designConfig?: Record<string, unknown> | undefined;
  organismSpecies?: string | null | undefined;
  genotypeCultivar?: string | null | undefined;
  experimentalMaterial?: string | null | undefined;
  experimentalUnit?: string | null | undefined;
  treatmentSummary?: string | null | undefined;
  plannedReplicatesPerGroup?: number | undefined;
  startDate?: string | null | undefined;
  endDate?: string | null | undefined;
  status?: Exclude<ExperimentStatus, 'archived'> | undefined;
  notes?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export async function updateAuthorizedExperiment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    ipAddress?: string | null | undefined;
    input: UpdateExperimentInput;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const allowAdminReopen =
        params.userRole === 'lab_admin' &&
        params.input.status !== undefined;
      const locked = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId,
        { allowArchivedForAdminReopen: allowAdminReopen }
      );

      const existingRes = await client.query<{
        experiment_code: string;
        title: string;
        objective: string | null;
        description: string | null;
        lead_researcher_id: string;
        experiment_type: string;
        design_type: string;
        design_config: Record<string, unknown>;
        organism_species: string | null;
        genotype_cultivar: string | null;
        experimental_material: string | null;
        experimental_unit: string | null;
        treatment_summary: string | null;
        planned_replicates_per_group: number;
        start_date: string | null;
        end_date: string | null;
        status: ExperimentStatus;
        notes: string | null;
        metadata: Record<string, unknown>;
      }>(
        `SELECT
           experiment_code, title, objective, description, lead_researcher_id,
           experiment_type, design_type, design_config, organism_species,
           genotype_cultivar, experimental_material, experimental_unit,
           treatment_summary, planned_replicates_per_group,
           start_date::text AS start_date, end_date::text AS end_date,
           status, notes, metadata
         FROM public.experiments
         WHERE id = $1 AND lab_id = $2`,
        [locked.id, params.labId]
      );

      const existing = existingRes.rows[0]!;
      const nextLeadId =
        params.input.leadResearcherId !== undefined
          ? params.input.leadResearcherId
          : existing.lead_researcher_id;

      if (nextLeadId !== existing.lead_researcher_id) {
        await verifyLeadResearcherInLab(client, nextLeadId, params.labId);
      }

      const nextStartDate =
        params.input.startDate !== undefined
          ? params.input.startDate || null
          : existing.start_date;
      const nextEndDate =
        params.input.endDate !== undefined
          ? params.input.endDate || null
          : existing.end_date;

      if (nextStartDate && nextEndDate && nextStartDate > nextEndDate) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Deney başlangıç tarihi bitiş tarihinden sonra olamaz.'
        );
      }

      const nextCode =
        params.input.experimentCode !== undefined
          ? params.input.experimentCode.trim().toUpperCase()
          : existing.experiment_code;

      try {
        await client.query(
          `UPDATE public.experiments
           SET experiment_code = $1,
               title = $2,
               objective = $3,
               description = $4,
               lead_researcher_id = $5,
               experiment_type = $6,
               design_type = $7,
               design_config = $8::jsonb,
               organism_species = $9,
               genotype_cultivar = $10,
               experimental_material = $11,
               experimental_unit = $12,
               treatment_summary = $13,
               planned_replicates_per_group = $14,
               start_date = $15::date,
               end_date = $16::date,
               status = $17,
               notes = $18,
               metadata = $19::jsonb
           WHERE id = $20 AND lab_id = $21`,
          [
            nextCode,
            params.input.title !== undefined
              ? params.input.title.trim()
              : existing.title,
            params.input.objective !== undefined
              ? params.input.objective?.trim() || null
              : existing.objective,
            params.input.description !== undefined
              ? params.input.description?.trim() || null
              : existing.description,
            nextLeadId,
            params.input.experimentType !== undefined
              ? params.input.experimentType.trim().toLowerCase()
              : existing.experiment_type,
            params.input.designType !== undefined
              ? params.input.designType.trim().toLowerCase()
              : existing.design_type,
            JSON.stringify(
              params.input.designConfig !== undefined
                ? params.input.designConfig
                : existing.design_config
            ),
            params.input.organismSpecies !== undefined
              ? params.input.organismSpecies?.trim() || null
              : existing.organism_species,
            params.input.genotypeCultivar !== undefined
              ? params.input.genotypeCultivar?.trim() || null
              : existing.genotype_cultivar,
            params.input.experimentalMaterial !== undefined
              ? params.input.experimentalMaterial?.trim() || null
              : existing.experimental_material,
            params.input.experimentalUnit !== undefined
              ? params.input.experimentalUnit?.trim() || null
              : existing.experimental_unit,
            params.input.treatmentSummary !== undefined
              ? params.input.treatmentSummary?.trim() || null
              : existing.treatment_summary,
            params.input.plannedReplicatesPerGroup !== undefined
              ? params.input.plannedReplicatesPerGroup
              : existing.planned_replicates_per_group,
            nextStartDate,
            nextEndDate,
            params.input.status !== undefined
              ? params.input.status
              : existing.status,
            params.input.notes !== undefined
              ? params.input.notes?.trim() || null
              : existing.notes,
            JSON.stringify(
              params.input.metadata !== undefined
                ? params.input.metadata
                : existing.metadata
            ),
            locked.id,
            params.labId,
          ]
        );
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'EXPERIMENT_CODE_CONFLICT',
            `Bu deney kodu (${nextCode}) aktif laboratuvarınızda zaten kayıtlı.`
          );
        }
        throw err;
      }

      const detail = await fetchExperimentDetailByIdWithClient(
        client,
        locked.id,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.updated',
        entityType: 'experiment',
        entityId: detail.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentCode: detail.experimentCode,
          previousStatus: existing.status,
          newStatus: detail.status,
          updatedFields: Object.keys(params.input).filter(
            (k) => params.input[k as keyof UpdateExperimentInput] !== undefined
          ),
        },
      });

      return detail;
    }
  );
}

export async function archiveAuthorizedExperiment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    reason?: string | null | undefined;
    ipAddress?: string | null | undefined;
  }
): Promise<ExperimentDetailItem> {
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
        experiment_code: string;
        project_id: string;
        status: ExperimentStatus;
        notes: string | null;
      }>(
        `SELECT id, experiment_code, project_id, status, notes
         FROM public.experiments
         WHERE id = $1
           AND lab_id = $2
           AND lab_id = public.app_current_lab_id()
         FOR UPDATE`,
        [params.experimentId, params.labId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(
          404,
          'EXPERIMENT_NOT_FOUND',
          'Deney bulunamadı veya bu deneyi arşivleme yetkiniz bulunmuyor.'
        );
      }

      await verifyProjectWriteAccess(client, existing.project_id, params.labId);

      if (existing.status === 'archived') {
        throw new AppError(
          409,
          'EXPERIMENT_ALREADY_ARCHIVED',
          'Bu deney zaten arşivlenmiş durumda.'
        );
      }

      const trimmedReason = params.reason?.trim() || null;
      const updatedNotes = trimmedReason
        ? existing.notes
          ? `${existing.notes}\n[Arşiv Notu]: ${trimmedReason}`
          : `[Arşiv Notu]: ${trimmedReason}`
        : existing.notes;

      await client.query(
        `UPDATE public.experiments
         SET status = 'archived',
             notes = $1,
             archived_at = pg_catalog.clock_timestamp()
         WHERE id = $2 AND lab_id = $3`,
        [updatedNotes, existing.id, params.labId]
      );

      const detail = await fetchExperimentDetailByIdWithClient(
        client,
        existing.id,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.archived',
        entityType: 'experiment',
        entityId: detail.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentCode: detail.experimentCode,
          previousStatus: existing.status,
          reason: trimmedReason,
        },
      });

      return detail;
    }
  );
}

export async function unarchiveAuthorizedExperiment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    targetStatus?: 'planned' | 'active' | undefined;
    ipAddress?: string | null | undefined;
  }
): Promise<ExperimentDetailItem> {
  if (params.userRole !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_EXPERIMENT_UNARCHIVE',
      'Arşivlenmiş deneyi yalnızca laboratuvar yöneticisi (lab_admin) arşivden çıkarabilir.'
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
        experiment_code: string;
        project_id: string;
        status: ExperimentStatus;
      }>(
        `SELECT id, experiment_code, project_id, status
         FROM public.experiments
         WHERE id = $1
           AND lab_id = $2
           AND lab_id = public.app_current_lab_id()
         FOR UPDATE`,
        [params.experimentId, params.labId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'EXPERIMENT_NOT_FOUND', 'Deney bulunamadı.');
      }

      if (existing.status !== 'archived') {
        throw new AppError(
          409,
          'EXPERIMENT_NOT_ARCHIVED',
          'Bu deney arşivli durumda değil.'
        );
      }

      const nextStatus = params.targetStatus ?? 'planned';
      await client.query(
        `UPDATE public.experiments
         SET status = $1,
             archived_at = NULL
         WHERE id = $2 AND lab_id = $3`,
        [nextStatus, existing.id, params.labId]
      );

      const detail = await fetchExperimentDetailByIdWithClient(
        client,
        existing.id,
        params.labId
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.unarchived',
        entityType: 'experiment',
        entityId: detail.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentCode: detail.experimentCode,
          previousStatus: existing.status,
          newStatus: nextStatus,
        },
      });

      return detail;
    }
  );
}

export async function deleteAuthorizedExperiment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    force?: boolean;
    ipAddress?: string | null | undefined;
  }
): Promise<{ deletedId: string; experimentCode: string; cleanedDependencies: Record<string, number> }> {
  if (params.userRole !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_EXPERIMENT_DELETE',
      'Deneyi kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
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
        experiment_code: string;
        title: string;
        status: ExperimentStatus;
      }>(
        `SELECT id, experiment_code, title, status
         FROM public.experiments
         WHERE id = $1
           AND lab_id = $2
           AND lab_id = public.app_current_lab_id()
         FOR UPDATE`,
        [params.experimentId, params.labId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'EXPERIMENT_NOT_FOUND', 'Silinecek deney bulunamadı.');
      }

      const depRes = await client.query<{
        groups: number;
        replicates: number;
        sample_links: number;
        eln_entries: number;
        observations: number;
        spatial_layouts: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.experiment_groups WHERE experiment_id = $1 AND lab_id = $2) AS groups,
           (SELECT COUNT(*)::int FROM public.experiment_replicates WHERE experiment_id = $1 AND lab_id = $2) AS replicates,
           (SELECT COUNT(*)::int FROM public.experiment_samples WHERE experiment_id = $1 AND lab_id = $2) AS sample_links,
           (SELECT COUNT(*)::int FROM public.eln_entries WHERE experiment_id = $1 AND lab_id = $2) AS eln_entries,
           (SELECT COUNT(*)::int FROM public.experiment_observations WHERE experiment_id = $1 AND lab_id = $2) AS observations,
           (SELECT COUNT(*)::int FROM public.experiment_spatial_layouts WHERE experiment_id = $1 AND lab_id = $2) AS spatial_layouts`,
        [params.experimentId, params.labId]
      );

      const counts = depRes.rows[0] ?? {
        groups: 0,
        replicates: 0,
        sample_links: 0,
        eln_entries: 0,
        observations: 0,
        spatial_layouts: 0,
      };
      const dependencies: Record<string, number> = {};
      if (counts.groups > 0) dependencies.groups = counts.groups;
      if (counts.replicates > 0) dependencies.replicates = counts.replicates;
      if (counts.sample_links > 0) dependencies.sampleLinks = counts.sample_links;
      if (counts.eln_entries > 0) dependencies.elnEntries = counts.eln_entries;
      if (counts.observations > 0) dependencies.observations = counts.observations;
      if (counts.spatial_layouts > 0) dependencies.spatialLayouts = counts.spatial_layouts;

      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !params.force) {
        throw new AppError(
          409,
          'EXPERIMENT_HAS_DEPENDENCIES',
          `Bu deneye bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}). Kalıcı silmek için zorunlu silmeyi (force=true) onaylayın veya deneyi arşivleyin.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      if (params.force) {
        const signedCheck = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM public.eln_entries e
           JOIN public.electronic_signatures es
             ON es.lab_id = e.lab_id
            AND es.entity_type = 'eln_entry'
            AND es.entity_id = e.id
           WHERE e.experiment_id = $1 AND e.lab_id = $2`,
          [params.experimentId, params.labId]
        );
        if ((signedCheck.rows[0]?.cnt ?? 0) > 0) {
          throw new AppError(
            409,
            'EXPERIMENT_HAS_SIGNED_ELN',
            'Bu deneye bağlı kriptografik e-imzalı ELN kaydı bulunduğu için deney kalıcı olarak silinemez. Bunun yerine deneyi arşivleyin.',
            {
              signedElnCount: signedCheck.rows[0]?.cnt ?? 0,
              canForceDelete: false,
              canArchive: existing.status !== 'archived',
            }
          );
        }

        await client.query(
          `DELETE FROM public.experiment_observations WHERE experiment_id = $1 AND lab_id = $2`,
          [params.experimentId, params.labId]
        );
        await client.query(
          `DELETE FROM public.experiment_spatial_cells
           WHERE lab_id = $2 AND layout_id IN (
             SELECT id FROM public.experiment_spatial_layouts WHERE experiment_id = $1 AND lab_id = $2
           )`,
          [params.experimentId, params.labId]
        );
        await client.query(
          `DELETE FROM public.experiment_spatial_layouts WHERE experiment_id = $1 AND lab_id = $2`,
          [params.experimentId, params.labId]
        );
        await client.query(
          `DELETE FROM public.eln_entry_samples
           WHERE lab_id = $2 AND eln_entry_id IN (
             SELECT id FROM public.eln_entries WHERE experiment_id = $1 AND lab_id = $2
           )`,
          [params.experimentId, params.labId]
        );
        await client.query(
          `DELETE FROM public.eln_entries WHERE experiment_id = $1 AND lab_id = $2`,
          [params.experimentId, params.labId]
        );
        await client.query(
          `DELETE FROM public.experiment_samples WHERE experiment_id = $1 AND lab_id = $2`,
          [params.experimentId, params.labId]
        );
        await client.query(
          `DELETE FROM public.experiment_replicates WHERE experiment_id = $1 AND lab_id = $2`,
          [params.experimentId, params.labId]
        );
        await client.query(
          `DELETE FROM public.experiment_groups WHERE experiment_id = $1 AND lab_id = $2`,
          [params.experimentId, params.labId]
        );
      }

      try {
        await client.query(
          `DELETE FROM public.experiments WHERE id = $1 AND lab_id = $2`,
          [params.experimentId, params.labId]
        );
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23503') {
          throw new AppError(
            409,
            'EXPERIMENT_HAS_PROTECTED_DEPENDENCIES',
            'Bu deneye bağlı korumalı kayıtlar (ör. veri seti, analiz veya kalite kaydı) bulunduğu için kalıcı olarak silinemez. Bunun yerine deneyi arşivleyin.',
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
        eventType: 'experiment.deleted',
        entityType: 'experiment',
        entityId: params.experimentId,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentCode: existing.experiment_code,
          title: existing.title,
          previousStatus: existing.status,
          force: Boolean(params.force),
          cleanedDependencies: dependencies,
        },
      });

      return {
        deletedId: params.experimentId,
        experimentCode: existing.experiment_code,
        cleanedDependencies: dependencies,
      };
    }
  );
}

// ============================================================================
// Experiment Groups Management
// ============================================================================

export interface CreateExperimentGroupInput {
  groupCode: string;
  name: string;
  groupType: ExperimentGroupType;
  treatmentName: string;
  treatmentDose?: number | null | undefined;
  treatmentUnit?: string | null | undefined;
  experimentalUnit?: string | null | undefined;
  replicateCount?: number | undefined;
  blockLabel?: string | null | undefined;
  description?: string | null | undefined;
  factors?: Record<string, unknown> | undefined;
  displayOrder?: number | undefined;
  autoGenerateReplicates?: boolean | undefined;
}

async function generateMissingReplicatesWithClient(
  client: DbClient,
  params: {
    experimentId: string;
    groupId: string;
    groupCode: string;
    labId: string;
    userId: string;
    targetCount: number;
    experimentalUnitLabel: string | null;
  }
): Promise<number> {
  const existingNumsRes = await client.query<{ replicate_number: number }>(
    `SELECT replicate_number
     FROM public.experiment_replicates
     WHERE group_id = $1
       AND experiment_id = $2
       AND lab_id = $3
       AND is_active = true`,
    [params.groupId, params.experimentId, params.labId]
  );

  const existingNumbers = new Set(
    existingNumsRes.rows.map((r) => r.replicate_number)
  );
  let createdCount = 0;

  for (let num = 1; num <= params.targetCount; num += 1) {
    if (existingNumbers.has(num)) continue;
    const replicateCode = `${params.groupCode}-R${num}`.slice(0, 64);
    await client.query(
      `INSERT INTO public.experiment_replicates (
         experiment_id,
         group_id,
         lab_id,
         replicate_number,
         replicate_code,
         experimental_unit_label,
         status,
         created_by_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, 'planned', $7)`,
      [
        params.experimentId,
        params.groupId,
        params.labId,
        num,
        replicateCode,
        params.experimentalUnitLabel,
        params.userId,
      ]
    );
    createdCount += 1;
  }

  return createdCount;
}

export async function createExperimentGroup(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    ipAddress?: string | null | undefined;
    input: CreateExperimentGroupInput;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  const normalizedGroupCode = params.input.groupCode.trim().toUpperCase();
  const replicateCount = params.input.replicateCount ?? 3;

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      let groupId: string;
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.experiment_groups (
             experiment_id,
             lab_id,
             group_code,
             name,
             group_type,
             treatment_name,
             treatment_dose,
             treatment_unit,
             experimental_unit,
             replicate_count,
             block_label,
             description,
             factors,
             display_order,
             created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15
           )
           RETURNING id`,
          [
            exp.id,
            params.labId,
            normalizedGroupCode,
            params.input.name.trim(),
            params.input.groupType,
            params.input.treatmentName.trim(),
            params.input.treatmentDose ?? null,
            params.input.treatmentUnit?.trim() || null,
            params.input.experimentalUnit?.trim() || null,
            replicateCount,
            params.input.blockLabel?.trim() || null,
            params.input.description?.trim() || null,
            JSON.stringify(params.input.factors ?? {}),
            params.input.displayOrder ?? 1,
            params.userId,
          ]
        );
        groupId = insertRes.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'GROUP_CODE_CONFLICT',
            `Bu deney içinde '${normalizedGroupCode}' kodlu aktif bir grup zaten mevcut.`
          );
        }
        throw err;
      }

      if (params.input.autoGenerateReplicates) {
        await generateMissingReplicatesWithClient(client, {
          experimentId: exp.id,
          groupId,
          groupCode: normalizedGroupCode,
          labId: params.labId,
          userId: params.userId,
          targetCount: replicateCount,
          experimentalUnitLabel: params.input.experimentalUnit?.trim() || null,
        });
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.group_created',
        entityType: 'experiment_group',
        entityId: groupId,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentId: exp.id,
          experimentCode: exp.experiment_code,
          groupCode: normalizedGroupCode,
          groupType: params.input.groupType,
          replicateCount,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

export interface UpdateExperimentGroupInput {
  groupCode?: string | undefined;
  name?: string | undefined;
  groupType?: ExperimentGroupType | undefined;
  treatmentName?: string | undefined;
  treatmentDose?: number | null | undefined;
  treatmentUnit?: string | null | undefined;
  experimentalUnit?: string | null | undefined;
  replicateCount?: number | undefined;
  blockLabel?: string | null | undefined;
  description?: string | null | undefined;
  factors?: Record<string, unknown> | undefined;
  displayOrder?: number | undefined;
}

export async function updateExperimentGroup(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    groupId: string;
    ipAddress?: string | null | undefined;
    input: UpdateExperimentGroupInput;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      const groupRes = await client.query<ExperimentGroupRow>(
        `SELECT
           id, experiment_id, lab_id, group_code, name, group_type,
           treatment_name, treatment_dose::text AS treatment_dose,
           treatment_unit, experimental_unit, replicate_count, block_label,
           description, factors, display_order, is_active, archived_at,
           created_at, updated_at
         FROM public.experiment_groups
         WHERE id = $1
           AND experiment_id = $2
           AND lab_id = $3
           AND is_active = true
         FOR UPDATE`,
        [params.groupId, exp.id, params.labId]
      );

      const existing = groupRes.rows[0];
      if (!existing) {
        throw new AppError(
          404,
          'EXPERIMENT_GROUP_NOT_FOUND',
          'Deney grubu bulunamadı veya arşivlenmiş durumda.'
        );
      }

      const nextCode =
        params.input.groupCode !== undefined
          ? params.input.groupCode.trim().toUpperCase()
          : existing.group_code;

      try {
        await client.query(
          `UPDATE public.experiment_groups
           SET group_code = $1,
               name = $2,
               group_type = $3,
               treatment_name = $4,
               treatment_dose = $5,
               treatment_unit = $6,
               experimental_unit = $7,
               replicate_count = $8,
               block_label = $9,
               description = $10,
               factors = $11::jsonb,
               display_order = $12
           WHERE id = $13 AND experiment_id = $14 AND lab_id = $15`,
          [
            nextCode,
            params.input.name !== undefined
              ? params.input.name.trim()
              : existing.name,
            params.input.groupType !== undefined
              ? params.input.groupType
              : existing.group_type,
            params.input.treatmentName !== undefined
              ? params.input.treatmentName.trim()
              : existing.treatment_name,
            params.input.treatmentDose !== undefined
              ? params.input.treatmentDose
              : existing.treatment_dose !== null
                ? Number(existing.treatment_dose)
                : null,
            params.input.treatmentUnit !== undefined
              ? params.input.treatmentUnit?.trim() || null
              : existing.treatment_unit,
            params.input.experimentalUnit !== undefined
              ? params.input.experimentalUnit?.trim() || null
              : existing.experimental_unit,
            params.input.replicateCount !== undefined
              ? params.input.replicateCount
              : existing.replicate_count,
            params.input.blockLabel !== undefined
              ? params.input.blockLabel?.trim() || null
              : existing.block_label,
            params.input.description !== undefined
              ? params.input.description?.trim() || null
              : existing.description,
            JSON.stringify(
              params.input.factors !== undefined
                ? params.input.factors
                : existing.factors ?? {}
            ),
            params.input.displayOrder !== undefined
              ? params.input.displayOrder
              : existing.display_order,
            existing.id,
            exp.id,
            params.labId,
          ]
        );
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'GROUP_CODE_CONFLICT',
            `Bu deney içinde '${nextCode}' kodlu aktif bir grup zaten mevcut.`
          );
        }
        throw err;
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.group_updated',
        entityType: 'experiment_group',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentId: exp.id,
          groupCode: nextCode,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

export async function deactivateExperimentGroup(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    groupId: string;
    ipAddress?: string | null | undefined;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      const groupRes = await client.query<{ id: string; group_code: string }>(
        `SELECT id, group_code
         FROM public.experiment_groups
         WHERE id = $1
           AND experiment_id = $2
           AND lab_id = $3
           AND is_active = true
         FOR UPDATE`,
        [params.groupId, exp.id, params.labId]
      );

      const existing = groupRes.rows[0];
      if (!existing) {
        throw new AppError(
          404,
          'EXPERIMENT_GROUP_NOT_FOUND',
          'Deney grubu bulunamadı veya zaten pasife alınmış.'
        );
      }

      // Preserve scientific auditability: mark group and its replicates inactive instead of hard-deleting
      await client.query(
        `UPDATE public.experiment_replicates
         SET is_active = false
         WHERE group_id = $1 AND experiment_id = $2 AND lab_id = $3 AND is_active = true`,
        [existing.id, exp.id, params.labId]
      );

      await client.query(
        `UPDATE public.experiment_groups
         SET is_active = false,
             archived_at = pg_catalog.clock_timestamp()
         WHERE id = $1 AND experiment_id = $2 AND lab_id = $3`,
        [existing.id, exp.id, params.labId]
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.group_archived',
        entityType: 'experiment_group',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentId: exp.id,
          groupCode: existing.group_code,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

// ============================================================================
// Experiment Replicates Management
// ============================================================================

export async function generateReplicatesForGroup(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    groupId: string;
    ipAddress?: string | null | undefined;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      const groupRes = await client.query<{
        id: string;
        group_code: string;
        replicate_count: number;
        experimental_unit: string | null;
      }>(
        `SELECT id, group_code, replicate_count, experimental_unit
         FROM public.experiment_groups
         WHERE id = $1 AND experiment_id = $2 AND lab_id = $3 AND is_active = true
         FOR UPDATE`,
        [params.groupId, exp.id, params.labId]
      );

      const group = groupRes.rows[0];
      if (!group) {
        throw new AppError(
          404,
          'EXPERIMENT_GROUP_NOT_FOUND',
          'Tekerrür oluşturulacak deney grubu bulunamadı.'
        );
      }

      const createdCount = await generateMissingReplicatesWithClient(client, {
        experimentId: exp.id,
        groupId: group.id,
        groupCode: group.group_code,
        labId: params.labId,
        userId: params.userId,
        targetCount: group.replicate_count,
        experimentalUnitLabel: group.experimental_unit,
      });

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.replicates_generated',
        entityType: 'experiment_group',
        entityId: group.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentId: exp.id,
          groupCode: group.group_code,
          targetCount: group.replicate_count,
          createdCount,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

export interface CreateReplicateInput {
  groupId: string;
  replicateNumber: number;
  replicateCode: string;
  experimentalUnitLabel?: string | null | undefined;
  blockNumber?: number | null | undefined;
  sampleId?: string | null | undefined;
  status?: ExperimentReplicateStatus | undefined;
  outcomeNotes?: string | null | undefined;
  measurements?: Record<string, unknown> | undefined;
}

export async function createExperimentReplicate(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    ipAddress?: string | null | undefined;
    input: CreateReplicateInput;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  const normalizedCode = params.input.replicateCode.trim().toUpperCase();

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      const groupCheck = await client.query<{ id: string }>(
        `SELECT id FROM public.experiment_groups
         WHERE id = $1 AND experiment_id = $2 AND lab_id = $3 AND is_active = true`,
        [params.input.groupId, exp.id, params.labId]
      );
      if (groupCheck.rowCount === 0) {
        throw new AppError(
          404,
          'EXPERIMENT_GROUP_NOT_FOUND',
          'Seçilen deney grubu bulunamadı veya aktif değil.'
        );
      }

      if (params.input.sampleId) {
        const sampleCheck = await client.query<{ ok: boolean }>(
          `SELECT public.app_can_link_sample_to_experiment($1::uuid, $2::uuid, $3::uuid) AS ok`,
          [exp.id, params.input.sampleId, params.labId]
        );
        if (!sampleCheck.rows[0]?.ok) {
          throw new AppError(
            403,
            'SAMPLE_LINK_FORBIDDEN',
            'Seçilen numune bu deneye bağlanamaz (farklı proje/laboratuvar veya arşivlenmiş kayıt).'
          );
        }
      }

      let replicateId: string;
      try {
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.experiment_replicates (
             experiment_id,
             group_id,
             lab_id,
             replicate_number,
             replicate_code,
             experimental_unit_label,
             block_number,
             sample_id,
             status,
             outcome_notes,
             measurements,
             created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12
           )
           RETURNING id`,
          [
            exp.id,
            params.input.groupId,
            params.labId,
            params.input.replicateNumber,
            normalizedCode,
            params.input.experimentalUnitLabel?.trim() || null,
            params.input.blockNumber ?? null,
            params.input.sampleId ?? null,
            params.input.status ?? 'planned',
            params.input.outcomeNotes?.trim() || null,
            JSON.stringify(params.input.measurements ?? {}),
            params.userId,
          ]
        );
        replicateId = res.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'REPLICATE_CONFLICT',
            'Bu grup içinde aynı tekerrür numarası veya deney içinde aynı tekerrür kodu zaten mevcut.'
          );
        }
        throw err;
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.replicate_created',
        entityType: 'experiment_replicate',
        entityId: replicateId,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentId: exp.id,
          groupId: params.input.groupId,
          replicateCode: normalizedCode,
          replicateNumber: params.input.replicateNumber,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

export interface UpdateReplicateInput {
  replicateCode?: string | undefined;
  experimentalUnitLabel?: string | null | undefined;
  blockNumber?: number | null | undefined;
  sampleId?: string | null | undefined;
  status?: ExperimentReplicateStatus | undefined;
  outcomeNotes?: string | null | undefined;
  measurements?: Record<string, unknown> | undefined;
}

export async function updateExperimentReplicate(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    replicateId: string;
    ipAddress?: string | null | undefined;
    input: UpdateReplicateInput;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      const repRes = await client.query<{
        id: string;
        replicate_code: string;
        experimental_unit_label: string | null;
        block_number: number | null;
        sample_id: string | null;
        status: ExperimentReplicateStatus;
        outcome_notes: string | null;
        measurements: Record<string, unknown>;
      }>(
        `SELECT
           id, replicate_code, experimental_unit_label, block_number,
           sample_id, status, outcome_notes, measurements
         FROM public.experiment_replicates
         WHERE id = $1 AND experiment_id = $2 AND lab_id = $3 AND is_active = true
         FOR UPDATE`,
        [params.replicateId, exp.id, params.labId]
      );

      const existing = repRes.rows[0];
      if (!existing) {
        throw new AppError(
          404,
          'EXPERIMENT_REPLICATE_NOT_FOUND',
          'Tekerrür kaydı bulunamadı.'
        );
      }

      const nextSampleId =
        params.input.sampleId !== undefined
          ? params.input.sampleId
          : existing.sample_id;

      if (nextSampleId && nextSampleId !== existing.sample_id) {
        const sampleCheck = await client.query<{ ok: boolean }>(
          `SELECT public.app_can_link_sample_to_experiment($1::uuid, $2::uuid, $3::uuid) AS ok`,
          [exp.id, nextSampleId, params.labId]
        );
        if (!sampleCheck.rows[0]?.ok) {
          throw new AppError(
            403,
            'SAMPLE_LINK_FORBIDDEN',
            'Seçilen numune bu deneye bağlanamaz.'
          );
        }
      }

      const nextCode =
        params.input.replicateCode !== undefined
          ? params.input.replicateCode.trim().toUpperCase()
          : existing.replicate_code;

      try {
        await client.query(
          `UPDATE public.experiment_replicates
           SET replicate_code = $1,
               experimental_unit_label = $2,
               block_number = $3,
               sample_id = $4,
               status = $5,
               outcome_notes = $6,
               measurements = $7::jsonb
           WHERE id = $8 AND experiment_id = $9 AND lab_id = $10`,
          [
            nextCode,
            params.input.experimentalUnitLabel !== undefined
              ? params.input.experimentalUnitLabel?.trim() || null
              : existing.experimental_unit_label,
            params.input.blockNumber !== undefined
              ? params.input.blockNumber
              : existing.block_number,
            nextSampleId,
            params.input.status !== undefined
              ? params.input.status
              : existing.status,
            params.input.outcomeNotes !== undefined
              ? params.input.outcomeNotes?.trim() || null
              : existing.outcome_notes,
            JSON.stringify(
              params.input.measurements !== undefined
                ? params.input.measurements
                : existing.measurements ?? {}
            ),
            existing.id,
            exp.id,
            params.labId,
          ]
        );
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'REPLICATE_CONFLICT',
            `Bu deneyde '${nextCode}' kodlu başka bir aktif tekerrür mevcut.`
          );
        }
        throw err;
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.replicate_updated',
        entityType: 'experiment_replicate',
        entityId: existing.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentId: exp.id,
          replicateCode: nextCode,
          status:
            params.input.status !== undefined
              ? params.input.status
              : existing.status,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

// ============================================================================
// Experiment–Sample Association & History Management
// ============================================================================

export async function linkSampleToExperiment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    ipAddress?: string | null | undefined;
    input: {
      sampleId: string;
      groupId?: string | null | undefined;
      replicateId?: string | null | undefined;
      usageRole?: ExperimentSampleUsageRole | undefined;
      notes?: string | null | undefined;
    };
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      const canLinkRes = await client.query<{ ok: boolean }>(
        `SELECT public.app_can_link_sample_to_experiment($1::uuid, $2::uuid, $3::uuid) AS ok`,
        [exp.id, params.input.sampleId, params.labId]
      );

      if (!canLinkRes.rows[0]?.ok) {
        throw new AppError(
          403,
          'SAMPLE_LINK_FORBIDDEN',
          'Bu numune seçili deneye bağlanamaz. Numune aktif laboratuvara ve aynı projeye (veya proje bağımsız genel havuza) ait olmalı ve kullanıcı yetkili olmalıdır.'
        );
      }

      let linkId: string;
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.experiment_samples (
             experiment_id,
             sample_id,
             lab_id,
             group_id,
             replicate_id,
             usage_role,
             notes,
             is_active,
             linked_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, true, $8
           )
           RETURNING id`,
          [
            exp.id,
            params.input.sampleId,
            params.labId,
            params.input.groupId ?? null,
            params.input.replicateId ?? null,
            params.input.usageRole ?? 'input_material',
            params.input.notes?.trim() || null,
            params.userId,
          ]
        );
        linkId = insertRes.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            'SAMPLE_ALREADY_LINKED',
            'Bu numune zaten bu deney ile aktif olarak ilişkilendirilmiş.'
          );
        }
        throw err;
      }

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.sample_linked',
        entityType: 'experiment',
        entityId: exp.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentCode: exp.experiment_code,
          sampleId: params.input.sampleId,
          linkId,
          usageRole: params.input.usageRole ?? 'input_material',
          groupId: params.input.groupId ?? null,
          replicateId: params.input.replicateId ?? null,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

export async function unlinkSampleFromExperiment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    experimentId: string;
    sampleId: string;
    reason?: string | null | undefined;
    ipAddress?: string | null | undefined;
  }
): Promise<ExperimentDetailItem> {
  assertWriteRoleAllowed(params.userRole);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const exp = await lockWritableExperiment(
        client,
        params.experimentId,
        params.labId
      );

      const linkRes = await client.query<{ id: string }>(
        `SELECT id
         FROM public.experiment_samples
         WHERE experiment_id = $1
           AND sample_id = $2
           AND lab_id = $3
           AND is_active = true
         FOR UPDATE`,
        [exp.id, params.sampleId, params.labId]
      );

      const existingLink = linkRes.rows[0];
      if (!existingLink) {
        throw new AppError(
          404,
          'EXPERIMENT_SAMPLE_LINK_NOT_FOUND',
          'Bu numune ile deney arasında aktif bir ilişki bulunamadı.'
        );
      }

      const trimmedReason = params.reason?.trim() || null;

      await client.query(
        `UPDATE public.experiment_samples
         SET is_active = false,
             unlinked_by_user_id = $1,
             unlinked_at = pg_catalog.clock_timestamp(),
             unlink_reason = $2
         WHERE id = $3 AND lab_id = $4`,
        [params.userId, trimmedReason, existingLink.id, params.labId]
      );

      await recordAuditEvent(client, {
        labId: params.labId,
        actorUserId: params.userId,
        eventType: 'experiment.sample_unlinked',
        entityType: 'experiment',
        entityId: exp.id,
        ipAddress: params.ipAddress ?? null,
        metadata: {
          experimentCode: exp.experiment_code,
          sampleId: params.sampleId,
          linkId: existingLink.id,
          reason: trimmedReason,
        },
      });

      return fetchExperimentDetailByIdWithClient(client, exp.id, params.labId);
    }
  );
}

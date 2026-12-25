import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type {
  CreateProjectInput,
  ProjectAccessLevel,
  ProjectMemberRole,
  ProjectStatus,
  ProjectSummaryItem,
  UpdateProjectInput,
} from './projects.types.js';

const PROJECT_MANAGE_ROLES = new Set(['lab_admin', 'principal_investigator']);

function mapProjectRow(row: ProjectRow): ProjectSummaryItem {
  return {
    id: row.id,
    labId: row.lab_id,
    labCode: row.lab_code,
    labName: row.lab_name,
    code: row.code,
    title: row.title,
    summary: row.summary,
    cropSpecies: row.crop_species,
    researchArea: row.research_area,
    status: row.status,
    accessLevel: row.access_level,
    startDate: row.start_date,
    targetEndDate: row.target_end_date,
    leadResearcher: {
      id: row.lead_id,
      fullName: row.lead_full_name,
      title: row.lead_title,
    },
    myProjectRole: row.my_project_role,
    updatedAt: row.updated_at.toISOString(),
  };
}

async function fetchProjectSummaryById(
  client: DbClient,
  params: { projectId: string; userId: string; labId: string }
): Promise<ProjectSummaryItem | null> {
  const res = await client.query<ProjectRow>(
    `SELECT
       p.id,
       p.lab_id,
       l.code AS lab_code,
       l.name AS lab_name,
       p.code,
       p.title,
       p.summary,
       p.crop_species,
       p.research_area,
       p.status,
       p.access_level,
       p.start_date::text AS start_date,
       p.target_end_date::text AS target_end_date,
       lead.id AS lead_id,
       lead.full_name AS lead_full_name,
       lead.title AS lead_title,
       pm.project_role AS my_project_role,
       p.updated_at
     FROM public.projects p
     JOIN public.labs l
       ON l.id = p.lab_id
     JOIN public.users lead
       ON lead.id = p.lead_researcher_id
     LEFT JOIN public.project_memberships pm
       ON pm.project_id = p.id
      AND pm.lab_id = p.lab_id
      AND pm.user_id = $2
      AND pm.user_id = public.app_current_user_id()
     WHERE p.id = $1
       AND p.lab_id = $3
       AND p.lab_id = public.app_current_lab_id()`,
    [params.projectId, params.userId, params.labId]
  );

  const row = res.rows[0];
  return row ? mapProjectRow(row) : null;
}

function isPgError(err: unknown, code: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === code
  );
}

interface ProjectRow {
  id: string;
  lab_id: string;
  lab_code: string;
  lab_name: string;
  code: string;
  title: string;
  summary: string | null;
  crop_species: string | null;
  research_area: string;
  status: ProjectStatus;
  access_level: ProjectAccessLevel;
  start_date: string | null;
  target_end_date: string | null;
  lead_id: string;
  lead_full_name: string;
  lead_title: string | null;
  my_project_role: ProjectMemberRole | null;
  updated_at: Date;
}

export async function listAuthorizedProjects(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    status?: ProjectStatus | undefined;
    search?: string | undefined;
  }
): Promise<ProjectSummaryItem[]> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const values: unknown[] = [params.userId, params.labId];
      const conditions: string[] = [
        'p.lab_id = $2',
        'p.lab_id = public.app_current_lab_id()',
      ];

      if (params.status) {
        values.push(params.status);
        conditions.push(`p.status = $${values.length}`);
      }

      if (params.search && params.search.trim().length > 0) {
        values.push(`%${params.search.trim()}%`);
        const idx = values.length;
        conditions.push(
          `(p.code ILIKE $${idx} OR p.title ILIKE $${idx} OR COALESCE(p.crop_species, '') ILIKE $${idx} OR p.research_area ILIKE $${idx})`
        );
      }

      const whereClause = conditions.join(' AND ');

      // Both application-level parameterized filtering AND PostgreSQL RLS policies
      // on `projects`, `labs`, `users`, and `project_memberships` enforce access boundaries.
      const res = await client.query<ProjectRow>(
        `SELECT
           p.id,
           p.lab_id,
           l.code AS lab_code,
           l.name AS lab_name,
           p.code,
           p.title,
           p.summary,
           p.crop_species,
           p.research_area,
           p.status,
           p.access_level,
           p.start_date::text AS start_date,
           p.target_end_date::text AS target_end_date,
           lead.id AS lead_id,
           lead.full_name AS lead_full_name,
           lead.title AS lead_title,
           pm.project_role AS my_project_role,
           p.updated_at
         FROM public.projects p
         JOIN public.labs l
           ON l.id = p.lab_id
         JOIN public.users lead
           ON lead.id = p.lead_researcher_id
         LEFT JOIN public.project_memberships pm
           ON pm.project_id = p.id
          AND pm.lab_id = p.lab_id
          AND pm.user_id = $1
          AND pm.user_id = public.app_current_user_id()
         WHERE ${whereClause}
         ORDER BY p.code ASC`,
        values
      );

      return res.rows.map(mapProjectRow);
    }
  );
}

export async function createProject(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userLabRole: string;
    ipAddress?: string | undefined;
    input: CreateProjectInput;
  }
): Promise<ProjectSummaryItem> {
  if (!PROJECT_MANAGE_ROLES.has(params.userLabRole)) {
    throw new AppError(
      403,
      'FORBIDDEN_PROJECT_CREATE',
      'Yeni araştırma projesi oluşturmak için laboratuvar yöneticisi veya baş araştırmacı (PI) yetkisi gereklidir.'
    );
  }

  const normalizedCode = params.input.code.trim().toUpperCase();
  const normalizedTitle = params.input.title.trim();
  const normalizedResearchArea = params.input.researchArea.trim();
  const normalizedSummary = params.input.summary?.trim() ? params.input.summary.trim() : null;
  const normalizedCropSpecies = params.input.cropSpecies?.trim()
    ? params.input.cropSpecies.trim()
    : null;
  const status: ProjectStatus = params.input.status ?? 'active';
  const accessLevel: ProjectAccessLevel = params.input.accessLevel ?? 'lab_members';
  const startDate = params.input.startDate?.trim() ? params.input.startDate.trim() : null;
  const targetEndDate = params.input.targetEndDate?.trim()
    ? params.input.targetEndDate.trim()
    : null;
  const leadResearcherId = params.input.leadResearcherId ?? params.userId;

  if (startDate && targetEndDate && targetEndDate < startDate) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Hedef bitiş tarihi başlangıç tarihinden önce olamaz.'
    );
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: params.sessionTokenHash,
        userId: params.userId,
        labId: params.labId,
      },
      async (client) => {
        // Verify lead researcher is an active member of the active lab
        if (leadResearcherId !== params.userId) {
          const memberCheck = await client.query<{ id: string }>(
            `SELECT u.id
             FROM public.users u
             JOIN public.lab_memberships lm
               ON lm.user_id = u.id
              AND lm.lab_id = $2
              AND lm.is_active = true
             WHERE u.id = $1
               AND u.is_active = true`,
            [leadResearcherId, params.labId]
          );
          if ((memberCheck.rowCount ?? 0) === 0) {
            throw new AppError(
              400,
              'INVALID_LEAD_RESEARCHER',
              'Seçilen proje yürütücüsü aktif laboratuvarın etkin bir üyesi değil.'
            );
          }
        }

        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.projects (
             lab_id,
             code,
             title,
             summary,
             crop_species,
             research_area,
             status,
             access_level,
             lead_researcher_id,
             start_date,
             target_end_date
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date)
           RETURNING id`,
          [
            params.labId,
            normalizedCode,
            normalizedTitle,
            normalizedSummary,
            normalizedCropSpecies,
            normalizedResearchArea,
            status,
            accessLevel,
            leadResearcherId,
            startDate,
            targetEndDate,
          ]
        );

        const projectId = insertRes.rows[0]!.id;

        // Automatically assign project_lead membership to lead researcher (and creator if different)
        // via SECURITY DEFINER admin_grant_project_access so the project is immediately visible
        // with explicit project_memberships under FORCE RLS (including restricted projects).
        await client.query(
          `SELECT public.admin_grant_project_access($1, $2, $3, 'project_lead', $4)`,
          [
            params.labId,
            projectId,
            leadResearcherId,
            'Proje oluşturma sırasında yürütücü otomatik ataması',
          ]
        );

        if (leadResearcherId !== params.userId) {
          await client.query(
            `SELECT public.admin_grant_project_access($1, $2, $3, 'project_lead', $4)`,
            [
              params.labId,
              projectId,
              params.userId,
              'Proje oluşturucu yönetici otomatik ataması',
            ]
          );
        }

        await recordAuditEvent(client, {
          labId: params.labId,
          actorUserId: params.userId,
          eventType: 'project.created',
          entityType: 'project',
          entityId: projectId,
          ipAddress: params.ipAddress,
          metadata: {
            code: normalizedCode,
            title: normalizedTitle,
            researchArea: normalizedResearchArea,
            status,
            accessLevel,
            leadResearcherId,
          },
        });

        const created = await fetchProjectSummaryById(client, {
          projectId,
          userId: params.userId,
          labId: params.labId,
        });

        if (!created) {
          throw new AppError(
            500,
            'PROJECT_READBACK_FAILED',
            'Proje oluşturuldu ancak aktif laboratuvar bağlamında yeniden okunamadı.'
          );
        }

        return created;
      }
    );
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (isPgError(err, '23505')) {
      throw new AppError(
        409,
        'PROJECT_CODE_CONFLICT',
        `Bu laboratuvarda "${normalizedCode}" kodlu bir proje zaten mevcut.`
      );
    }
    if (isPgError(err, '42501')) {
      throw new AppError(
        403,
        'FORBIDDEN_PROJECT_CREATE',
        'Aktif laboratuvarda proje oluşturma yetkiniz bulunmamaktadır.'
      );
    }
    throw err;
  }
}

export async function updateProject(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userLabRole: string;
    projectId: string;
    ipAddress?: string | undefined;
    input: UpdateProjectInput;
  }
): Promise<ProjectSummaryItem> {
  if (!PROJECT_MANAGE_ROLES.has(params.userLabRole)) {
    throw new AppError(
      403,
      'FORBIDDEN_PROJECT_UPDATE',
      'Araştırma projesini düzenlemek için laboratuvar yöneticisi veya baş araştırmacı (PI) yetkisi gereklidir.'
    );
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: params.sessionTokenHash,
        userId: params.userId,
        labId: params.labId,
      },
      async (client) => {
        const existingRes = await client.query<{
          id: string;
          start_date: string | null;
          target_end_date: string | null;
          lead_researcher_id: string;
        }>(
          `SELECT id, start_date::text AS start_date, target_end_date::text AS target_end_date, lead_researcher_id
           FROM public.projects
           WHERE id = $1
             AND lab_id = $2
             AND lab_id = public.app_current_lab_id()
           FOR UPDATE`,
          [params.projectId, params.labId]
        );

        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'PROJECT_NOT_FOUND', 'Güncellenecek proje bulunamadı.');
        }

        const effectiveStart =
          params.input.startDate !== undefined
            ? params.input.startDate?.trim() || null
            : existing.start_date;
        const effectiveEnd =
          params.input.targetEndDate !== undefined
            ? params.input.targetEndDate?.trim() || null
            : existing.target_end_date;

        if (effectiveStart && effectiveEnd && effectiveEnd < effectiveStart) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Hedef bitiş tarihi başlangıç tarihinden önce olamaz.'
          );
        }

        if (
          params.input.leadResearcherId &&
          params.input.leadResearcherId !== existing.lead_researcher_id
        ) {
          const memberCheck = await client.query<{ id: string }>(
            `SELECT u.id
             FROM public.users u
             JOIN public.lab_memberships lm
               ON lm.user_id = u.id
              AND lm.lab_id = $2
              AND lm.is_active = true
             WHERE u.id = $1
               AND u.is_active = true`,
            [params.input.leadResearcherId, params.labId]
          );
          if ((memberCheck.rowCount ?? 0) === 0) {
            throw new AppError(
              400,
              'INVALID_LEAD_RESEARCHER',
              'Seçilen proje yürütücüsü aktif laboratuvarın etkin bir üyesi değil.'
            );
          }
        }

        const setClauses: string[] = [];
        const values: unknown[] = [];

        if (params.input.title !== undefined) {
          values.push(params.input.title.trim());
          setClauses.push(`title = $${values.length}`);
        }
        if (params.input.summary !== undefined) {
          values.push(params.input.summary?.trim() ? params.input.summary.trim() : null);
          setClauses.push(`summary = $${values.length}`);
        }
        if (params.input.cropSpecies !== undefined) {
          values.push(params.input.cropSpecies?.trim() ? params.input.cropSpecies.trim() : null);
          setClauses.push(`crop_species = $${values.length}`);
        }
        if (params.input.researchArea !== undefined) {
          values.push(params.input.researchArea.trim());
          setClauses.push(`research_area = $${values.length}`);
        }
        if (params.input.status !== undefined) {
          values.push(params.input.status);
          setClauses.push(`status = $${values.length}`);
        }
        if (params.input.accessLevel !== undefined) {
          values.push(params.input.accessLevel);
          setClauses.push(`access_level = $${values.length}`);
        }
        if (params.input.leadResearcherId !== undefined) {
          values.push(params.input.leadResearcherId);
          setClauses.push(`lead_researcher_id = $${values.length}`);
        }
        if (params.input.startDate !== undefined) {
          values.push(effectiveStart);
          setClauses.push(`start_date = $${values.length}::date`);
        }
        if (params.input.targetEndDate !== undefined) {
          values.push(effectiveEnd);
          setClauses.push(`target_end_date = $${values.length}::date`);
        }

        if (setClauses.length > 0) {
          setClauses.push('updated_at = now()');
          values.push(params.projectId, params.labId);
          await client.query(
            `UPDATE public.projects
             SET ${setClauses.join(', ')}
             WHERE id = $${values.length - 1}
               AND lab_id = $${values.length}
               AND lab_id = public.app_current_lab_id()`,
            values
          );
        }

        if (
          params.input.leadResearcherId &&
          params.input.leadResearcherId !== existing.lead_researcher_id
        ) {
          await client.query(
            `SELECT public.admin_grant_project_access($1, $2, $3, 'project_lead', $4)`,
            [
              params.labId,
              params.projectId,
              params.input.leadResearcherId,
              'Proje yürütücüsü güncelleme otomatik ataması',
            ]
          );
        }

        await recordAuditEvent(client, {
          labId: params.labId,
          actorUserId: params.userId,
          eventType: 'project.updated',
          entityType: 'project',
          entityId: params.projectId,
          ipAddress: params.ipAddress,
          metadata: {
            updatedFields: Object.keys(params.input),
          },
        });

        const updated = await fetchProjectSummaryById(client, {
          projectId: params.projectId,
          userId: params.userId,
          labId: params.labId,
        });

        if (!updated) {
          throw new AppError(404, 'PROJECT_NOT_FOUND', 'Güncellenen proje okunamadı.');
        }

        return updated;
      }
    );
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (isPgError(err, '42501')) {
      throw new AppError(
        403,
        'FORBIDDEN_PROJECT_UPDATE',
        'Aktif laboratuvarda proje güncelleme yetkiniz bulunmamaktadır.'
      );
    }
    throw err;
  }
}

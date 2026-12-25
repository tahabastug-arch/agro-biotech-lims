import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import type {
  ProjectAccessLevel,
  ProjectMemberRole,
  ProjectStatus,
  ProjectSummaryItem,
} from './projects.types.js';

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

      return res.rows.map((row) => ({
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
      }));
    }
  );
}

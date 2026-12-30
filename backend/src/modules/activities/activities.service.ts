import type { DbPool } from '../../db/pool.js';
import { withAuthenticatedDbContext } from '../../db/context.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';

export interface ActivityActor {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role?: string | undefined;
  ipAddress?: string | null | undefined;
}

export type ActivityStatus =
  | 'planned'
  | 'active'
  | 'on_hold'
  | 'completed'
  | 'archived'
  | 'cancelled';

export type ActivityMemberRole = 'activity_lead' | 'contributor' | 'viewer';

export interface LaboratoryActivitySummary {
  id: string;
  labId: string;
  projectId: string | null;
  projectCode: string | null;
  projectTitle: string | null;
  activityCode: string;
  title: string;
  description: string | null;
  activityType: string;
  disciplineKey: string | null;
  accessLevel: 'lab' | 'restricted';
  status: ActivityStatus;
  responsibleUserId: string;
  responsibleUserName: string;
  canEdit: boolean;
  canManageDisciplines: boolean;
  canManageMembers: boolean;
  canManageAccess: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateActivityInput {
  projectId?: string | null | undefined;
  activityCode: string;
  title: string;
  description?: string | null | undefined;
  activityType: string;
  accessLevel?: 'lab' | 'restricted' | undefined;
  disciplineKey?: string | null | undefined;
}

export interface UpdateActivityInput {
  title?: string | undefined;
  description?: string | null | undefined;
  activityType?: string | undefined;
  status?: ActivityStatus | undefined;
  accessLevel?: 'lab' | 'restricted' | undefined;
  responsibleUserId?: string | undefined;
  projectId?: string | null | undefined;
  activityCode?: string | undefined;
}

export interface ActivityMemberItem {
  id: string;
  activityId: string;
  userId: string;
  fullName: string;
  email: string;
  role: ActivityMemberRole;
  labMemberActive: boolean;
  grantedAt: string;
}

export interface AvailableLabMemberItem {
  userId: string;
  fullName: string;
  email: string;
  labRole: string;
}

export interface ActivityMembersResponse {
  activityId: string;
  canManageMembers: boolean;
  activeLeadCount: number;
  members: ActivityMemberItem[];
  availableLabMembers: AvailableLabMemberItem[];
}

function mapActivityPgError(err: unknown): never {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const pgErr = err as { code?: string; message?: string };
    const msg = pgErr.message ?? '';
    if (pgErr.code === '42501') {
      if (msg.includes('LAST_ACTIVITY_LEAD_CANNOT_BE_REMOVED')) {
        throw new AppError(
          409,
          'LAST_ACTIVITY_LEAD_CANNOT_BE_REMOVED',
          'Aktivitedeki son aktif activity_lead üyesi çıkarılamaz veya rolü düşürülemez.'
        );
      }
      if (msg.includes('FORBIDDEN_ACTIVITY_MEMBERS_MANAGE')) {
        throw new AppError(
          403,
          'FORBIDDEN_ACTIVITY_MEMBERS_MANAGE',
          'Aktivite üyeliklerini yönetmek için activity.members.manage yetkiniz yok.'
        );
      }
      if (msg.includes('FORBIDDEN_ACTIVITY_CREATE')) {
        throw new AppError(
          403,
          'FORBIDDEN_ACTIVITY_CREATE',
          'Bu bağlamda laboratuvar aktivitesi oluşturma yetkiniz yok.'
        );
      }
      throw new AppError(403, 'FORBIDDEN', 'Bu işlem için yetkiniz yok.');
    }
    if (pgErr.code === 'P0002') {
      if (msg.includes('ACTIVITY_MEMBERSHIP_NOT_FOUND')) {
        throw new AppError(404, 'ACTIVITY_MEMBERSHIP_NOT_FOUND', 'Aktif aktivite üyeliği bulunamadı.');
      }
      throw new AppError(404, 'NOT_FOUND', 'İlgili aktivite veya proje bulunamadı.');
    }
    if (pgErr.code === '23505') {
      throw new AppError(409, 'CONFLICT', 'Bu aktivite kodu laboratuvarda zaten kullanılıyor.');
    }
    if (pgErr.code === '23503') {
      if (msg.includes('USER_NOT_ACTIVE_LAB_MEMBER')) {
        throw new AppError(
          400,
          'USER_NOT_ACTIVE_LAB_MEMBER',
          'Seçilen kullanıcı bu laboratuvarın aktif bir üyesi değil.'
        );
      }
      throw new AppError(400, 'VALIDATION_ERROR', msg || 'Geçersiz referans bilgisi.');
    }
    if (pgErr.code === '23514' || pgErr.code === '22023') {
      throw new AppError(400, 'VALIDATION_ERROR', msg || 'Geçersiz aktivite parametreleri.');
    }
  }
  throw err;
}

const ACTIVITY_SELECT_COLUMNS = `
  a.id,
  a.lab_id AS "labId",
  a.project_id AS "projectId",
  p.code AS "projectCode",
  p.title AS "projectTitle",
  a.activity_code AS "activityCode",
  a.title,
  a.description,
  a.activity_type AS "activityType",
  a.discipline_key AS "disciplineKey",
  a.access_level AS "accessLevel",
  a.status,
  a.responsible_user_id AS "responsibleUserId",
  u.full_name AS "responsibleUserName",
  public.app_can_write_activity_in_current_lab(a.id, a.lab_id) AS "canEdit",
  public.app_has_effective_permission(a.lab_id, 'activity.members.manage', a.project_id, a.id) AS "canManageDisciplines",
  public.app_has_effective_permission(a.lab_id, 'activity.members.manage', a.project_id, a.id) AS "canManageMembers",
  public.app_has_effective_permission(a.lab_id, 'activity.access.manage', a.project_id, a.id) AS "canManageAccess",
  a.created_at::text AS "createdAt",
  a.updated_at::text AS "updatedAt"
`;

export async function listAuthorizedActivities(
  pool: DbPool,
  actor: ActivityActor,
  filters?: { projectId?: string | undefined; standaloneOnly?: boolean | undefined }
): Promise<LaboratoryActivitySummary[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const conditions: string[] = ['a.lab_id = $1'];
      const params: unknown[] = [actor.labId];

      if (filters?.projectId) {
        params.push(filters.projectId);
        conditions.push(`a.project_id = $${params.length}`);
      } else if (filters?.standaloneOnly) {
        conditions.push('a.project_id IS NULL');
      }

      const res = await client.query<LaboratoryActivitySummary>(
        `SELECT ${ACTIVITY_SELECT_COLUMNS}
         FROM public.laboratory_activities a
         LEFT JOIN public.projects p ON p.id = a.project_id AND p.lab_id = a.lab_id
         JOIN public.users u ON u.id = a.responsible_user_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY a.created_at DESC`,
        params
      );
      return res.rows;
    }
  );
}

export async function getAuthorizedActivityById(
  pool: DbPool,
  actor: ActivityActor,
  activityId: string
): Promise<LaboratoryActivitySummary> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<LaboratoryActivitySummary>(
        `SELECT ${ACTIVITY_SELECT_COLUMNS}
         FROM public.laboratory_activities a
         LEFT JOIN public.projects p ON p.id = a.project_id AND p.lab_id = a.lab_id
         JOIN public.users u ON u.id = a.responsible_user_id
         WHERE a.id = $1 AND a.lab_id = $2`,
        [activityId, actor.labId]
      );
      if (res.rows.length === 0) {
        throw new AppError(
          404,
          'ACTIVITY_NOT_FOUND',
          'Laboratuvar aktivitesi bulunamadı veya erişim yetkiniz yok.'
        );
      }
      return res.rows[0]!;
    }
  );
}

export async function createAuthorizedActivity(
  pool: DbPool,
  actor: ActivityActor,
  input: CreateActivityInput
): Promise<LaboratoryActivitySummary> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      let activityId: string;
      try {
        const rpcRes = await client.query<{ id: string }>(
          `SELECT public.create_laboratory_activity_with_lead(
             $1::uuid, $2::uuid, $3::text, $4::text, $5::text,
             $6::text, $7::uuid, $8::text, $9::text
           ) AS id`,
          [
            actor.labId,
            input.projectId ?? null,
            input.activityCode,
            input.title,
            input.activityType,
            input.accessLevel ?? 'lab',
            actor.userId,
            input.disciplineKey ?? null,
            input.description ?? null,
          ]
        );
        activityId = rpcRes.rows[0]!.id;
      } catch (err) {
        mapActivityPgError(err);
      }

      if (input.disciplineKey) {
        try {
          await client.query(
            `SELECT public.manage_activity_disciplines($1::uuid, $2::uuid, 'add', $3::text, true)`,
            [actor.labId, activityId, input.disciplineKey]
          );
        } catch (err) {
          mapActivityPgError(err);
        }
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'laboratory_activity',
        entityId: activityId,
        eventType: 'laboratory_activity.created',
        metadata: {
          projectId: input.projectId ?? null,
          activityCode: input.activityCode,
          activityType: input.activityType,
          accessLevel: input.accessLevel ?? 'lab',
        },
      });

      const detail = await client.query<LaboratoryActivitySummary>(
        `SELECT ${ACTIVITY_SELECT_COLUMNS}
         FROM public.laboratory_activities a
         LEFT JOIN public.projects p ON p.id = a.project_id AND p.lab_id = a.lab_id
         JOIN public.users u ON u.id = a.responsible_user_id
         WHERE a.id = $1 AND a.lab_id = $2`,
        [activityId, actor.labId]
      );
      return detail.rows[0]!;
    }
  );
}

export async function updateAuthorizedActivity(
  pool: DbPool,
  actor: ActivityActor,
  activityId: string,
  input: UpdateActivityInput
): Promise<LaboratoryActivitySummary> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{
        id: string;
        projectId: string | null;
        activityCode: string;
        status: ActivityStatus;
        accessLevel: 'lab' | 'restricted';
        responsibleUserId: string;
        canEdit: boolean;
        canManageAccess: boolean;
        canManageMembers: boolean;
      }>(
        `SELECT a.id,
                a.project_id AS "projectId",
                a.activity_code AS "activityCode",
                a.status,
                a.access_level AS "accessLevel",
                a.responsible_user_id AS "responsibleUserId",
                public.app_can_write_activity_in_current_lab(a.id, a.lab_id) AS "canEdit",
                public.app_has_effective_permission(a.lab_id, 'activity.access.manage', a.project_id, a.id) AS "canManageAccess",
                public.app_has_effective_permission(a.lab_id, 'activity.members.manage', a.project_id, a.id) AS "canManageMembers"
         FROM public.laboratory_activities a
         WHERE a.id = $1 AND a.lab_id = $2`,
        [activityId, actor.labId]
      );

      if (existingRes.rows.length === 0) {
        throw new AppError(
          404,
          'ACTIVITY_NOT_FOUND',
          'Laboratuvar aktivitesi bulunamadı veya erişim yetkiniz yok.'
        );
      }

      const existing = existingRes.rows[0]!;

      const isAdminReopening =
        actor.role === 'lab_admin' &&
        (existing.status === 'archived' || existing.status === 'cancelled') &&
        input.status !== undefined &&
        input.status !== 'archived' &&
        input.status !== 'cancelled';

      if ((existing.status === 'archived' || existing.status === 'cancelled') && !isAdminReopening) {
        throw new AppError(
          409,
          'ACTIVITY_TERMINAL_STATUS',
          'Arşivlenmiş veya iptal edilmiş aktiviteler düzenlenemez. Yönetici olarak yeniden açmak için durumu aktif/planlandı olarak değiştirin.'
        );
      }

      if (!existing.canEdit && !isAdminReopening) {
        throw new AppError(
          403,
          'FORBIDDEN_ACTIVITY_UPDATE',
          'Bu laboratuvar aktivitesini düzenleme yetkiniz yok.'
        );
      }

      await client.query(
        `SELECT 1 FROM public.laboratory_activities WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [activityId, actor.labId]
      );

      // Immutable scope/code checks to preserve migration 020/021 child record scope integrity
      if (input.projectId !== undefined && input.projectId !== existing.projectId) {
        throw new AppError(
          409,
          'IMMUTABLE_ACTIVITY_PROJECT',
          'Aktivitenin proje bağlantısı oluşturulduktan sonra değiştirilemez (çocuk kayıtların kapsam bütünlüğü korunur).'
        );
      }

      if (input.activityCode !== undefined && input.activityCode !== existing.activityCode) {
        throw new AppError(
          409,
          'IMMUTABLE_ACTIVITY_CODE',
          'Aktivite kodu oluşturulduktan sonra değiştirilemez.'
        );
      }

      // Separate permission gate for access_level ('activity.access.manage')
      if (input.accessLevel !== undefined && input.accessLevel !== existing.accessLevel) {
        if (!existing.canManageAccess) {
          throw new AppError(
            403,
            'FORBIDDEN_ACTIVITY_ACCESS_MANAGE',
            'Aktivite erişim düzeyini değiştirmek için activity.access.manage yetkiniz yok.'
          );
        }
      }

      // Responsible user validation: must be an active member of the lab
      if (
        input.responsibleUserId !== undefined &&
        input.responsibleUserId !== existing.responsibleUserId
      ) {
        if (!existing.canManageMembers) {
          throw new AppError(
            403,
            'FORBIDDEN_ACTIVITY_MEMBERS_MANAGE',
            'Aktivite sorumlusunu değiştirmek için activity.members.manage yetkiniz yok.'
          );
        }
        const memberCheck = await client.query<{ user_id: string }>(
          `SELECT user_id FROM public.lab_memberships
           WHERE lab_id = $1 AND user_id = $2 AND is_active = true`,
          [actor.labId, input.responsibleUserId]
        );
        if (memberCheck.rows.length === 0) {
          throw new AppError(
            400,
            'USER_NOT_ACTIVE_LAB_MEMBER',
            'Seçilen sorumlu kullanıcı bu laboratuvarın aktif bir üyesi değil.'
          );
        }
      }

      const setClauses: string[] = [];
      const params: unknown[] = [];

      if (input.title !== undefined) {
        params.push(input.title.trim());
        setClauses.push(`title = $${params.length}`);
      }
      if (input.description !== undefined) {
        params.push(input.description);
        setClauses.push(`description = $${params.length}`);
      }
      if (input.activityType !== undefined) {
        params.push(input.activityType.trim());
        setClauses.push(`activity_type = $${params.length}`);
      }
      if (input.status !== undefined) {
        params.push(input.status);
        setClauses.push(`status = $${params.length}`);
      }
      if (input.accessLevel !== undefined) {
        params.push(input.accessLevel);
        setClauses.push(`access_level = $${params.length}`);
      }
      if (input.responsibleUserId !== undefined) {
        params.push(input.responsibleUserId);
        setClauses.push(`responsible_user_id = $${params.length}`);
      }

      if (setClauses.length > 0) {
        params.push(activityId, actor.labId);
        try {
          await client.query(
            `UPDATE public.laboratory_activities
             SET ${setClauses.join(', ')}
             WHERE id = $${params.length - 1} AND lab_id = $${params.length}`,
            params
          );
        } catch (err) {
          mapActivityPgError(err);
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          entityType: 'laboratory_activity',
          entityId: activityId,
          eventType: isAdminReopening
            ? 'laboratory_activity.reopened'
            : 'laboratory_activity.updated',
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            updatedFields: Object.keys(input).filter(
              (k) => input[k as keyof UpdateActivityInput] !== undefined
            ),
            previousStatus: existing.status,
            newStatus: input.status ?? existing.status,
            previousAccessLevel: existing.accessLevel,
            newAccessLevel: input.accessLevel ?? existing.accessLevel,
          },
        });
      }

      const detail = await client.query<LaboratoryActivitySummary>(
        `SELECT ${ACTIVITY_SELECT_COLUMNS}
         FROM public.laboratory_activities a
         LEFT JOIN public.projects p ON p.id = a.project_id AND p.lab_id = a.lab_id
         JOIN public.users u ON u.id = a.responsible_user_id
         WHERE a.id = $1 AND a.lab_id = $2`,
        [activityId, actor.labId]
      );
      return detail.rows[0]!;
    }
  );
}

export async function listAuthorizedActivityMembers(
  pool: DbPool,
  actor: ActivityActor,
  activityId: string
): Promise<ActivityMembersResponse> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const actRes = await client.query<{ id: string; canManageMembers: boolean }>(
        `SELECT a.id,
                public.app_has_effective_permission(a.lab_id, 'activity.members.manage', a.project_id, a.id) AS "canManageMembers"
         FROM public.laboratory_activities a
         WHERE a.id = $1 AND a.lab_id = $2`,
        [activityId, actor.labId]
      );
      if (actRes.rows.length === 0) {
        throw new AppError(
          404,
          'ACTIVITY_NOT_FOUND',
          'Laboratuvar aktivitesi bulunamadı veya erişim yetkiniz yok.'
        );
      }

      const canManageMembers = actRes.rows[0]!.canManageMembers;

      const membersRes = await client.query<ActivityMemberItem>(
        `SELECT m.id,
                m.activity_id AS "activityId",
                m.user_id AS "userId",
                u.full_name AS "fullName",
                u.email,
                m.role,
                COALESCE(lm.is_active, false) AS "labMemberActive",
                m.granted_at::text AS "grantedAt"
         FROM public.laboratory_activity_memberships m
         JOIN public.users u ON u.id = m.user_id
         LEFT JOIN public.lab_memberships lm ON lm.lab_id = m.lab_id AND lm.user_id = m.user_id
         WHERE m.activity_id = $1
           AND m.lab_id = $2
           AND m.revoked_at IS NULL
         ORDER BY
           CASE m.role WHEN 'activity_lead' THEN 1 WHEN 'contributor' THEN 2 ELSE 3 END,
           u.full_name ASC`,
        [activityId, actor.labId]
      );

      let availableLabMembers: AvailableLabMemberItem[] = [];
      if (canManageMembers) {
        const availRes = await client.query<AvailableLabMemberItem>(
          `SELECT lm.user_id AS "userId",
                  u.full_name AS "fullName",
                  u.email,
                  lm.role AS "labRole"
           FROM public.lab_memberships lm
           JOIN public.users u ON u.id = lm.user_id
           WHERE lm.lab_id = $1 AND lm.is_active = true
           ORDER BY u.full_name ASC`,
          [actor.labId]
        );
        availableLabMembers = availRes.rows;
      }

      const activeLeadCount = membersRes.rows.filter(
        (m) => m.role === 'activity_lead' && m.labMemberActive
      ).length;

      return {
        activityId,
        canManageMembers,
        activeLeadCount,
        members: membersRes.rows,
        availableLabMembers,
      };
    }
  );
}

export async function grantAuthorizedActivityMember(
  pool: DbPool,
  actor: ActivityActor,
  activityId: string,
  input: { userId: string; role: ActivityMemberRole; notes?: string | null | undefined }
): Promise<ActivityMembersResponse> {
  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(
          `SELECT public.admin_grant_activity_access($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text)`,
          [actor.labId, activityId, input.userId, input.role, input.notes ?? null]
        );
      } catch (err) {
        mapActivityPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'laboratory_activity_membership',
        entityId: activityId,
        eventType: 'laboratory_activity_membership.granted',
        metadata: { targetUserId: input.userId, role: input.role },
      });
    }
  );

  return listAuthorizedActivityMembers(pool, actor, activityId);
}

export async function revokeAuthorizedActivityMember(
  pool: DbPool,
  actor: ActivityActor,
  activityId: string,
  targetUserId: string,
  notes?: string | null | undefined
): Promise<ActivityMembersResponse> {
  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(
          `SELECT public.admin_revoke_activity_access($1::uuid, $2::uuid, $3::uuid, $4::text)`,
          [actor.labId, activityId, targetUserId, notes ?? null]
        );
      } catch (err) {
        mapActivityPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'laboratory_activity_membership',
        entityId: activityId,
        eventType: 'laboratory_activity_membership.revoked',
        metadata: { targetUserId },
      });
    }
  );

  return listAuthorizedActivityMembers(pool, actor, activityId);
}

export async function deleteAuthorizedActivity(
  pool: DbPool,
  actor: ActivityActor,
  activityId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; activityCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_ACTIVITY_DELETE',
      'Laboratuvar aktivitesini kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{
        id: string;
        activity_code: string;
        title: string;
        status: ActivityStatus;
      }>(
        `SELECT id, activity_code, title, status
         FROM public.laboratory_activities
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [activityId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Silinecek laboratuvar aktivitesi bulunamadı.');
      }

      const depRes = await client.query<{
        sample_links: number;
        experiments: number;
        eln_entries: number;
        worklists: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.sample_activity_links WHERE activity_id = $1 AND lab_id = $2) AS sample_links,
           (SELECT COUNT(*)::int FROM public.experiments WHERE activity_id = $1 AND lab_id = $2) AS experiments,
           (SELECT COUNT(*)::int FROM public.eln_entries WHERE activity_id = $1 AND lab_id = $2) AS eln_entries,
           (SELECT COUNT(*)::int FROM public.worklists WHERE activity_id = $1 AND lab_id = $2) AS worklists`,
        [activityId, actor.labId]
      );

      const counts = depRes.rows[0] ?? {
        sample_links: 0,
        experiments: 0,
        eln_entries: 0,
        worklists: 0,
      };
      const dependencies: Record<string, number> = {};
      if (counts.sample_links > 0) dependencies.sampleLinks = counts.sample_links;
      if (counts.experiments > 0) dependencies.experiments = counts.experiments;
      if (counts.eln_entries > 0) dependencies.elnEntries = counts.eln_entries;
      if (counts.worklists > 0) dependencies.worklists = counts.worklists;

      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !options?.force) {
        throw new AppError(
          409,
          'ACTIVITY_HAS_DEPENDENCIES',
          `Bu aktiviteye bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}). Kalıcı silmek için zorunlu silmeyi (force=true) onaylayın veya aktiviteyi arşivleyin.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      try {
        if (options?.force) {
          await client.query(
            `UPDATE public.experiments SET activity_id = NULL WHERE activity_id = $1 AND lab_id = $2`,
            [activityId, actor.labId]
          );
          await client.query(
            `UPDATE public.eln_entries SET activity_id = NULL WHERE activity_id = $1 AND lab_id = $2`,
            [activityId, actor.labId]
          );
          await client.query(
            `UPDATE public.worklists SET activity_id = NULL WHERE activity_id = $1 AND lab_id = $2`,
            [activityId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.sample_activity_links WHERE activity_id = $1 AND lab_id = $2`,
            [activityId, actor.labId]
          );
        }

        await client.query(
          `DELETE FROM public.activity_disciplines WHERE activity_id = $1 AND lab_id = $2`,
          [activityId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.laboratory_activity_memberships WHERE activity_id = $1 AND lab_id = $2`,
          [activityId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.laboratory_activity_membership_history WHERE activity_id = $1 AND lab_id = $2`,
          [activityId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.laboratory_activities WHERE id = $1 AND lab_id = $2`,
          [activityId, actor.labId]
        );
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23503') {
          throw new AppError(
            409,
            'ACTIVITY_HAS_PROTECTED_DEPENDENCIES',
            'Bu aktiviteye bağlı harici laboratuvar kayıtları bulunduğu için kalıcı olarak silinemez. Bunun yerine aktiviteyi arşivleyin.',
            {
              canForceDelete: false,
              canArchive: existing.status !== 'archived',
            }
          );
        }
        mapActivityPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'laboratory_activity',
        entityId: activityId,
        eventType: 'laboratory_activity.deleted',
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          activityCode: existing.activity_code,
          title: existing.title,
          previousStatus: existing.status,
          force: Boolean(options?.force),
          cleanedDependencies: dependencies,
        },
      });

      return {
        deletedId: activityId,
        activityCode: existing.activity_code,
        cleanedDependencies: dependencies,
      };
    }
  );
}

import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { hashPassword } from '../../security/password.js';
import { generateSecureToken, hashTokenSha256 } from '../../security/token.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { sanitizeCsvCell } from '../datasets/datasets.csv.js';
import type { LabRole } from '../labs/labs.types.js';
import type {
  AdminActor,
  AdminAuditLogItem,
  AdminCapabilities,
  AdminInvitationItem,
  AdminLabItem,
  AdminLabMembershipItem,
  AdminNotificationItem,
  AdminOverviewSummary,
  AdminProjectAccessItem,
  AdminSessionItem,
  AdminUserDetail,
  AdminUserItem,
  GovernanceModuleKey,
  GovernanceRoleKey,
  LabSettingItem,
  MembershipHistoryItem,
  ProjectAccessHistoryItem,
  RolePermissionEntry,
  SystemSettingItem,
} from './admin.types.js';

function mapAdminPgError(err: unknown): never {
  if (err && typeof err === 'object' && 'message' in err) {
    const pgErr = err as { code?: string; message?: string; constraint?: string };
    const msg = pgErr.message ?? '';
    if (msg.includes('FORBIDDEN_PLATFORM_ADMIN')) {
      throw new AppError(403, 'FORBIDDEN_PLATFORM_ADMIN', 'Bu işlem yalnızca Platform Yöneticisi tarafından yapılabilir.');
    }
    if (msg.includes('FORBIDDEN_LAB_ADMIN')) {
      throw new AppError(403, 'FORBIDDEN_LAB_ADMIN', 'Bu işlem için ilgili laboratuvarda Laboratuvar Yöneticisi yetkisi gereklidir.');
    }
    if (msg.includes('FORBIDDEN_PROJECT_ACCESS_ADMIN')) {
      throw new AppError(403, 'FORBIDDEN_PROJECT_ACCESS_ADMIN', 'Proje erişimlerini yönetme yetkiniz bulunmuyor.');
    }
    if (msg.includes('FORBIDDEN_SESSION_REVOKE')) {
      throw new AppError(403, 'FORBIDDEN_SESSION_REVOKE', 'Bu oturumu sonlandırma yetkiniz bulunmuyor.');
    }
    if (msg.includes('FORBIDDEN_INVITATION_DECLINE')) {
      throw new AppError(403, 'FORBIDDEN_INVITATION_DECLINE', 'Yalnızca size gönderilen daveti reddedebilirsiniz.');
    }
    if (msg.includes('LAST_LAB_ADMIN_CANNOT_BE_REMOVED')) {
      throw new AppError(409, 'LAST_LAB_ADMIN_CANNOT_BE_REMOVED', 'Laboratuvarın son aktif yöneticisi kaldırılamaz veya rolü düşürülemez.');
    }
    if (msg.includes('CANNOT_DEACTIVATE_SELF')) {
      throw new AppError(409, 'CANNOT_DEACTIVATE_SELF', 'Kendi hesabınızı devre dışı bırakamazsınız.');
    }
    if (msg.includes('USER_NOT_ACTIVE_LAB_MEMBER')) {
      throw new AppError(409, 'USER_NOT_ACTIVE_LAB_MEMBER', 'Laboratuvar üyeliği aktif olmayan kullanıcıya proje erişimi verilemez.');
    }
    if (msg.includes('INVITATION_EXPIRED')) {
      throw new AppError(409, 'INVITATION_EXPIRED', 'Davet bağlantısının süresi dolmuştur.');
    }
    if (msg.includes('INVITATION_ALREADY_USED_OR_REVOKED')) {
      throw new AppError(409, 'INVITATION_ALREADY_USED_OR_REVOKED', 'Bu davet daha önce kullanılmış veya iptal edilmiş.');
    }
    if (msg.includes('INVITATION_EMAIL_MISMATCH')) {
      throw new AppError(403, 'INVITATION_EMAIL_MISMATCH', 'Bu davet başka bir e-posta adresine gönderilmiştir.');
    }
    if (msg.includes('USER_NOT_FOUND')) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Kullanıcı bulunamadı.');
    }
    if (msg.includes('LAB_NOT_FOUND')) {
      throw new AppError(404, 'LAB_NOT_FOUND', 'Laboratuvar bulunamadı.');
    }
    if (msg.includes('INVITATION_NOT_FOUND')) {
      throw new AppError(404, 'INVITATION_NOT_FOUND', 'Davet bulunamadı.');
    }
    if (msg.includes('SESSION_NOT_FOUND')) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Oturum bulunamadı.');
    }
    if (msg.includes('PROJECT_MEMBERSHIP_NOT_FOUND')) {
      throw new AppError(404, 'PROJECT_MEMBERSHIP_NOT_FOUND', 'Proje üyeliği bulunamadı.');
    }
    if (pgErr.code === '23505') {
      throw new AppError(409, 'DUPLICATE_ADMIN_RECORD', 'Bu e-posta adresi veya kod ile bir kayıt zaten mevcut.');
    }
  }
  throw err;
}

async function isPlatformAdmin(client: PoolClient, userId: string): Promise<boolean> {
  const res = await client.query<{ is_platform_admin: boolean }>(
    `SELECT is_platform_admin FROM public.users WHERE id = $1`,
    [userId]
  );
  return res.rows[0]?.is_platform_admin === true;
}

function assertLabScopeAdmin(isPlat: boolean, actor: AdminActor, targetLabId: string): void {
  if (isPlat) return;
  if (actor.role !== 'lab_admin' || actor.labId !== targetLabId) {
    throw new AppError(403, 'FORBIDDEN_LAB_ADMIN', 'Yalnızca aktif olduğunuz laboratuvarın yönetim işlemlerini gerçekleştirebilirsiniz.');
  }
}

function sanitizeAuditMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (/password|token|secret|hash|csrf/i.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeAuditMetadata(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function createAdminNotification(
  client: PoolClient,
  input: {
    labId: string | null;
    recipientUserId: string;
    notificationType: string;
    title: string;
    message: string;
    entityType?: string;
    entityId?: string;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO public.admin_notifications (
       lab_id, recipient_user_id, notification_type, title, message, entity_type, entity_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      input.labId,
      input.recipientUserId,
      input.notificationType,
      input.title,
      input.message,
      input.entityType ?? null,
      input.entityId ?? null,
    ]
  );
}

// ============================================================================
// 1. Capabilities & Overview
// ============================================================================

export async function getAuthorizedAdminCapabilities(
  pool: DbPool,
  actor: AdminActor
): Promise<AdminCapabilities> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      const isLabAdmin = actor.role === 'lab_admin';
      const isPi = actor.role === 'principal_investigator';

      return {
        isPlatformAdmin: isPlat,
        activeLabId: actor.labId,
        activeLabRole: actor.role,
        canAccessAdminPanel: isPlat || isLabAdmin || isPi,
        canManageUsers: isPlat,
        canManageLabs: isPlat,
        canManageMemberships: isPlat || isLabAdmin,
        canManageRoles: isPlat,
        canManageProjectAccess: isPlat || isLabAdmin || isPi,
        canManageSessions: isPlat || isLabAdmin,
        canViewAuditLogs: isPlat || isLabAdmin || isPi,
        canManageSystemSettings: isPlat,
        canManageLabSettings: isPlat || isLabAdmin,
      };
    }
  );
}

export async function getAuthorizedAdminOverview(
  pool: DbPool,
  actor: AdminActor
): Promise<AdminOverviewSummary> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      if (!isPlat && actor.role !== 'lab_admin' && actor.role !== 'principal_investigator') {
        throw new AppError(403, 'FORBIDDEN_ADMIN_PANEL', 'Sistem yönetimi panosuna erişim yetkiniz yok.');
      }

      const [usersRes, labsRes, sessRes, invRes, auditRes, notifRes] = await Promise.all([
        client.query<{ total: number; active: number }>(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE is_active)::int AS active FROM public.users`
        ),
        client.query<{ total: number; active: number }>(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE is_active)::int AS active FROM public.labs`
        ),
        client.query<{ active: number }>(
          `SELECT count(*)::int AS active FROM public.sessions WHERE revoked_at IS NULL AND expires_at > clock_timestamp()`
        ),
        client.query<{ pending: number }>(
          `SELECT count(*)::int AS pending FROM public.lab_invitations WHERE status = 'pending' AND expires_at > clock_timestamp()`
        ),
        client.query<{ recent: number }>(
          `SELECT count(*)::int AS recent FROM public.audit_logs WHERE created_at >= now() - interval '24 hours'`
        ),
        client.query<{ unread: number }>(
          `SELECT count(*)::int AS unread FROM public.admin_notifications WHERE recipient_user_id = $1 AND is_read = false`,
          [actor.userId]
        ),
      ]);

      return {
        totalUsersCount: usersRes.rows[0]?.total ?? 0,
        activeUsersCount: usersRes.rows[0]?.active ?? 0,
        totalLabsCount: labsRes.rows[0]?.total ?? 0,
        activeLabsCount: labsRes.rows[0]?.active ?? 0,
        activeSessionsCount: sessRes.rows[0]?.active ?? 0,
        pendingInvitationsCount: invRes.rows[0]?.pending ?? 0,
        recentAuditCount24h: auditRes.rows[0]?.recent ?? 0,
        unreadNotificationsCount: notifRes.rows[0]?.unread ?? 0,
      };
    }
  );
}

// ============================================================================
// 2. User Management
// ============================================================================

export async function listAuthorizedAdminUsers(
  pool: DbPool,
  actor: AdminActor,
  filters: { search?: string; isActive?: boolean; page?: number; pageSize?: number }
): Promise<{ items: AdminUserItem[]; total: number; page: number; pageSize: number }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      if (!isPlat && actor.role !== 'lab_admin' && actor.role !== 'principal_investigator') {
        throw new AppError(403, 'FORBIDDEN_USER_LIST', 'Kullanıcı listesini görüntüleme yetkiniz yok.');
      }

      const page = Math.max(1, filters.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
      const offset = (page - 1) * pageSize;

      const conds: string[] = ['1=1'];
      const params: unknown[] = [];
      let p = 1;

      if (filters.search?.trim()) {
        conds.push(`(u.email ILIKE $${p} OR u.full_name ILIKE $${p})`);
        params.push(`%${filters.search.trim()}%`);
        p++;
      }
      if (typeof filters.isActive === 'boolean') {
        conds.push(`u.is_active = $${p}`);
        params.push(filters.isActive);
        p++;
      }

      const where = conds.join(' AND ');
      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.users u WHERE ${where}`,
        params
      );
      const rowsRes = await client.query<AdminUserItem>(
        `SELECT u.id, u.email, u.full_name AS "fullName", u.title, u.is_active AS "isActive",
                u.is_platform_admin AS "isPlatformAdmin",
                u.last_login_at::text AS "lastLoginAt", u.last_activity_at::text AS "lastActivityAt",
                u.created_at::text AS "createdAt", u.updated_at::text AS "updatedAt",
                (SELECT count(*)::int FROM public.lab_memberships lm WHERE lm.user_id = u.id AND lm.is_active = true) AS "labCount"
         FROM public.users u
         WHERE ${where}
         ORDER BY u.full_name ASC
         LIMIT $${p} OFFSET $${p + 1}`,
        [...params, pageSize, offset]
      );

      return { items: rowsRes.rows, total: countRes.rows[0]?.total ?? 0, page, pageSize };
    }
  );
}

export async function getAuthorizedAdminUserDetail(
  pool: DbPool,
  actor: AdminActor,
  targetUserId: string
): Promise<AdminUserDetail> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const userRes = await client.query<AdminUserItem>(
        `SELECT u.id, u.email, u.full_name AS "fullName", u.title, u.is_active AS "isActive",
                u.is_platform_admin AS "isPlatformAdmin",
                u.last_login_at::text AS "lastLoginAt", u.last_activity_at::text AS "lastActivityAt",
                u.created_at::text AS "createdAt", u.updated_at::text AS "updatedAt",
                (SELECT count(*)::int FROM public.lab_memberships lm WHERE lm.user_id = u.id AND lm.is_active = true) AS "labCount"
         FROM public.users u
         WHERE u.id = $1`,
        [targetUserId]
      );
      const user = userRes.rows[0];
      if (!user) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Kullanıcı bulunamadı.');
      }

      const [labRes, projRes] = await Promise.all([
        client.query<{
          id: string;
          labId: string;
          labCode: string;
          labName: string;
          role: LabRole;
          isPrimary: boolean;
          isActive: boolean;
          joinedAt: string;
        }>(
          `SELECT lm.id, lm.lab_id AS "labId", l.code AS "labCode", l.name AS "labName",
                  lm.role, lm.is_primary AS "isPrimary", lm.is_active AS "isActive", lm.joined_at::text AS "joinedAt"
           FROM public.lab_memberships lm
           JOIN public.labs l ON l.id = lm.lab_id
           WHERE lm.user_id = $1
           ORDER BY lm.is_primary DESC, l.name ASC`,
          [targetUserId]
        ),
        client.query<{
          id: string;
          projectId: string;
          projectCode: string;
          projectTitle: string;
          labId: string;
          projectRole: string;
          assignedAt: string;
        }>(
          `SELECT pm.id, pm.project_id AS "projectId", p.code AS "projectCode", p.title AS "projectTitle",
                  pm.lab_id AS "labId", pm.project_role AS "projectRole", pm.assigned_at::text AS "assignedAt"
           FROM public.project_memberships pm
           JOIN public.projects p ON p.id = pm.project_id
           WHERE pm.user_id = $1
           ORDER BY pm.assigned_at DESC`,
          [targetUserId]
        ),
      ]);

      return { user, labMemberships: labRes.rows, projectMemberships: projRes.rows };
    }
  );
}

export async function createAuthorizedUser(
  pool: DbPool,
  actor: AdminActor,
  input: { email: string; fullName: string; title?: string | null; password: string; isPlatformAdmin?: boolean }
): Promise<AdminUserItem> {
  const passwordHash = await hashPassword(input.password);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const res = await client.query<{ id: string }>(
          `SELECT public.admin_create_user($1, $2, $3, $4, $5) AS id`,
          [input.email.trim().toLowerCase(), input.fullName.trim(), input.title?.trim() || null, passwordHash, input.isPlatformAdmin ?? false]
        );
        const newUserId = res.rows[0]!.id;

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'admin.user_created',
          entityType: 'user',
          entityId: newUserId,
          ipAddress: actor.ipAddress,
          metadata: { email: input.email.trim().toLowerCase(), isPlatformAdmin: input.isPlatformAdmin ?? false },
        });

        const detail = await client.query<AdminUserItem>(
          `SELECT id, email, full_name AS "fullName", title, is_active AS "isActive",
                  is_platform_admin AS "isPlatformAdmin", last_login_at::text AS "lastLoginAt",
                  last_activity_at::text AS "lastActivityAt", created_at::text AS "createdAt",
                  updated_at::text AS "updatedAt", 0::int AS "labCount"
           FROM public.users WHERE id = $1`,
          [newUserId]
        );
        return detail.rows[0]!;
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

export async function setAuthorizedUserStatus(
  pool: DbPool,
  actor: AdminActor,
  targetUserId: string,
  isActive: boolean
): Promise<{ ok: boolean }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(`SELECT public.admin_set_user_active($1, $2)`, [targetUserId, isActive]);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: isActive ? 'admin.user_activated' : 'admin.user_deactivated',
          entityType: 'user',
          entityId: targetUserId,
          ipAddress: actor.ipAddress,
          metadata: { isActive },
        });
        if (!isActive) {
          await createAdminNotification(client, {
            labId: null,
            recipientUserId: targetUserId,
            notificationType: 'account_deactivated',
            title: 'Hesabınız devre dışı bırakıldı',
            message: 'Sistem yöneticisi tarafından hesabınız devre dışı bırakıldı ve aktif oturumlarınız sonlandırıldı.',
            entityType: 'user',
            entityId: targetUserId,
          });
        }
        return { ok: true };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

// ============================================================================
// 3. Laboratory Management
// ============================================================================

export async function listAuthorizedAdminLabs(
  pool: DbPool,
  actor: AdminActor
): Promise<AdminLabItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<AdminLabItem>(
        `SELECT l.id, l.code, l.name, l.department, l.description, l.is_active AS "isActive",
                l.created_at::text AS "createdAt", l.updated_at::text AS "updatedAt",
                (SELECT count(*)::int FROM public.lab_memberships lm WHERE lm.lab_id = l.id AND lm.is_active = true) AS "memberCount",
                (SELECT count(*)::int FROM public.projects p WHERE p.lab_id = l.id) AS "projectCount",
                COALESCE(
                  (SELECT array_agg(u.full_name ORDER BY u.full_name)
                   FROM public.lab_memberships lm
                   JOIN public.users u ON u.id = lm.user_id
                   WHERE lm.lab_id = l.id AND lm.role = 'lab_admin' AND lm.is_active = true),
                  ARRAY[]::text[]
                ) AS "adminNames"
         FROM public.labs l
         ORDER BY l.name ASC`
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedLab(
  pool: DbPool,
  actor: AdminActor,
  input: { code: string; name: string; department: string; description?: string | null }
): Promise<AdminLabItem> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const res = await client.query<{ id: string }>(
          `SELECT public.admin_create_lab($1, $2, $3, $4) AS id`,
          [input.code.trim(), input.name.trim(), input.department.trim(), input.description?.trim() || null]
        );
        const labId = res.rows[0]!.id;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'admin.lab_created',
          entityType: 'lab',
          entityId: labId,
          ipAddress: actor.ipAddress,
          metadata: { code: input.code.trim(), name: input.name.trim() },
        });
        const labs = await client.query<AdminLabItem>(
          `SELECT id, code, name, department, description, is_active AS "isActive",
                  created_at::text AS "createdAt", updated_at::text AS "updatedAt",
                  0::int AS "memberCount", 0::int AS "projectCount", ARRAY[]::text[] AS "adminNames"
           FROM public.labs WHERE id = $1`,
          [labId]
        );
        return labs.rows[0]!;
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

export async function updateAuthorizedLab(
  pool: DbPool,
  actor: AdminActor,
  labId: string,
  input: { name?: string; department?: string; description?: string | null; isActive?: boolean }
): Promise<{ ok: boolean }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(
          `SELECT public.admin_update_lab($1, $2, $3, $4, $5)`,
          [labId, input.name ?? null, input.department ?? null, input.description ?? null, input.isActive ?? null]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: input.isActive === false ? 'admin.lab_deactivated' : 'admin.lab_updated',
          entityType: 'lab',
          entityId: labId,
          ipAddress: actor.ipAddress,
          metadata: input,
        });
        return { ok: true };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

// ============================================================================
// 4. Lab Memberships, Invitations & History
// ============================================================================

export async function listAuthorizedLabMemberships(
  pool: DbPool,
  actor: AdminActor,
  labId?: string
): Promise<AdminLabMembershipItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      const effectiveLabId = isPlat ? (labId ?? null) : actor.labId;
      if (!isPlat && labId && labId !== actor.labId) {
        throw new AppError(403, 'FORBIDDEN_LAB_SCOPE', 'Başka bir laboratuvarın üyeliklerini görüntüleyemezsiniz.');
      }
      const res = await client.query<AdminLabMembershipItem>(
        `SELECT lm.id, lm.lab_id AS "labId", l.code AS "labCode", l.name AS "labName",
                lm.user_id AS "userId", u.email, u.full_name AS "fullName",
                lm.role, lm.is_primary AS "isPrimary", lm.is_active AS "isActive",
                lm.joined_at::text AS "joinedAt"
         FROM public.lab_memberships lm
         JOIN public.labs l ON l.id = lm.lab_id
         JOIN public.users u ON u.id = lm.user_id
         WHERE ($1::uuid IS NULL OR lm.lab_id = $1::uuid)
         ORDER BY l.name ASC, u.full_name ASC`,
        [effectiveLabId]
      );
      return res.rows;
    }
  );
}

export async function upsertAuthorizedLabMembership(
  pool: DbPool,
  actor: AdminActor,
  input: { labId: string; userId: string; role: LabRole; isActive: boolean; notes?: string | null }
): Promise<{ membershipId: string }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const isPlat = await isPlatformAdmin(client, actor.userId);
        assertLabScopeAdmin(isPlat, actor, input.labId);

        const res = await client.query<{ id: string }>(
          `SELECT public.admin_upsert_lab_membership($1, $2, $3, $4, $5) AS id`,
          [input.labId, input.userId, input.role, input.isActive, input.notes?.trim() || null]
        );

        await recordAuditEvent(client, {
          labId: input.labId,
          actorUserId: actor.userId,
          eventType: input.isActive ? 'admin.membership_upserted' : 'admin.membership_deactivated',
          entityType: 'lab_membership',
          entityId: res.rows[0]!.id,
          ipAddress: actor.ipAddress,
          metadata: { targetUserId: input.userId, role: input.role, isActive: input.isActive },
        });

        await createAdminNotification(client, {
          labId: input.labId,
          recipientUserId: input.userId,
          notificationType: 'role_or_membership_changed',
          title: 'Laboratuvar üyeliği / rolü güncellendi',
          message: `Laboratuvar üyelik durumunuz (${input.isActive ? 'Aktif' : 'Pasif'}) ve rolünüz (${input.role}) güncellendi.`,
          entityType: 'lab_membership',
          entityId: res.rows[0]!.id,
        });

        return { membershipId: res.rows[0]!.id };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

export async function listAuthorizedMembershipHistory(
  pool: DbPool,
  actor: AdminActor,
  labId?: string
): Promise<MembershipHistoryItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      const targetLab = isPlat ? (labId ?? null) : actor.labId;
      const res = await client.query<MembershipHistoryItem>(
        `SELECT h.id, h.lab_id AS "labId", h.user_id AS "userId", u.full_name AS "userName", u.email AS "userEmail",
                h.action, h.previous_role AS "previousRole", h.new_role AS "newRole",
                h.actor_user_id AS "actorUserId", a.full_name AS "actorName",
                h.notes, h.created_at::text AS "createdAt"
         FROM public.membership_history h
         JOIN public.users u ON u.id = h.user_id
         JOIN public.users a ON a.id = h.actor_user_id
         WHERE ($1::uuid IS NULL OR h.lab_id = $1::uuid)
         ORDER BY h.created_at DESC
         LIMIT 100`,
        [targetLab]
      );
      return res.rows;
    }
  );
}

export async function listAuthorizedInvitations(
  pool: DbPool,
  actor: AdminActor
): Promise<AdminInvitationItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<AdminInvitationItem>(
        `SELECT i.id, i.lab_id AS "labId", l.code AS "labCode", l.name AS "labName",
                i.email, i.full_name AS "fullName", i.role,
                i.invited_by_user_id AS "invitedByUserId", u.full_name AS "invitedByName",
                CASE WHEN i.status = 'pending' AND i.expires_at <= clock_timestamp() THEN 'expired' ELSE i.status END AS status,
                i.expires_at::text AS "expiresAt", i.accepted_at::text AS "acceptedAt",
                i.revoked_at::text AS "revokedAt", i.created_at::text AS "createdAt"
         FROM public.lab_invitations i
         JOIN public.labs l ON l.id = i.lab_id
         JOIN public.users u ON u.id = i.invited_by_user_id
         ORDER BY i.created_at DESC`
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedInvitation(
  pool: DbPool,
  actor: AdminActor,
  input: { labId: string; email: string; fullName?: string | null; role: LabRole; expiresInHours?: number }
): Promise<{ invitationId: string; inviteToken: string; expiresAt: string }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const isPlat = await isPlatformAdmin(client, actor.userId);
        assertLabScopeAdmin(isPlat, actor, input.labId);

        const rawToken = generateSecureToken(24);
        const tokenHash = hashTokenSha256(rawToken);
        const hours = Math.min(336, Math.max(1, input.expiresInHours ?? 72));
        const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();

        const res = await client.query<{ id: string }>(
          `SELECT public.admin_create_invitation($1, $2, $3, $4, $5, $6::timestamptz) AS id`,
          [input.labId, input.email.trim().toLowerCase(), input.fullName?.trim() || null, input.role, tokenHash, expiresAt]
        );
        const invitationId = res.rows[0]!.id;

        await recordAuditEvent(client, {
          labId: input.labId,
          actorUserId: actor.userId,
          eventType: 'admin.invitation_created',
          entityType: 'lab_invitation',
          entityId: invitationId,
          ipAddress: actor.ipAddress,
          metadata: { email: input.email.trim().toLowerCase(), role: input.role, expiresAt },
        });

        // If user already exists, send in-app notification
        const existingUser = await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE lower(email) = $1`,
          [input.email.trim().toLowerCase()]
        );
        if (existingUser.rows[0]) {
          await createAdminNotification(client, {
            labId: input.labId,
            recipientUserId: existingUser.rows[0].id,
            notificationType: 'lab_invitation',
            title: 'Yeni laboratuvar daveti',
            message: `${input.role} rolü ile laboratuvara davet edildiniz.`,
            entityType: 'lab_invitation',
            entityId: invitationId,
          });
        }

        return { invitationId, inviteToken: rawToken, expiresAt };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

export async function acceptAuthorizedInvitation(
  pool: DbPool,
  actor: AdminActor,
  rawToken: string
): Promise<{ invitationId: string; labId: string; role: LabRole }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const tokenHash = hashTokenSha256(rawToken.trim());
        const res = await client.query<{ invitation_id: string; lab_id: string; role: LabRole }>(
          `SELECT invitation_id, lab_id, role FROM public.admin_accept_invitation($1)`,
          [tokenHash]
        );
        const row = res.rows[0]!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'admin.invitation_accepted',
          entityType: 'lab_invitation',
          entityId: row.invitation_id,
          ipAddress: actor.ipAddress,
          metadata: { invitedLabId: row.lab_id, role: row.role },
        });
        return { invitationId: row.invitation_id, labId: row.lab_id, role: row.role };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

export async function updateAuthorizedInvitationStatus(
  pool: DbPool,
  actor: AdminActor,
  invitationId: string,
  status: 'declined' | 'revoked'
): Promise<{ ok: boolean }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(`SELECT public.admin_update_invitation_status($1, $2)`, [invitationId, status]);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: status === 'revoked' ? 'admin.invitation_revoked' : 'admin.invitation_declined',
          entityType: 'lab_invitation',
          entityId: invitationId,
          ipAddress: actor.ipAddress,
          metadata: { status },
        });
        return { ok: true };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

// ============================================================================
// 5. Role & Permission Matrix
// ============================================================================

export async function listAuthorizedRolePermissions(
  pool: DbPool,
  actor: AdminActor
): Promise<RolePermissionEntry[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<RolePermissionEntry>(
        `SELECT role_key AS "roleKey", module_key AS "moduleKey",
                can_read AS "canRead", can_create AS "canCreate", can_update AS "canUpdate",
                can_archive AS "canArchive", can_approve AS "canApprove",
                can_manage AS "canManage", can_export AS "canExport",
                updated_at::text AS "updatedAt"
         FROM public.role_permission_matrix
         ORDER BY role_key ASC, module_key ASC`
      );
      return res.rows;
    }
  );
}

export async function updateAuthorizedRolePermission(
  pool: DbPool,
  actor: AdminActor,
  roleKey: GovernanceRoleKey,
  moduleKey: GovernanceModuleKey,
  perms: {
    canRead: boolean;
    canCreate: boolean;
    canUpdate: boolean;
    canArchive: boolean;
    canApprove: boolean;
    canManage: boolean;
    canExport: boolean;
  }
): Promise<RolePermissionEntry> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      if (!isPlat) {
        throw new AppError(403, 'FORBIDDEN_ROLE_MATRIX_EDIT', 'Rol izin matrisini yalnızca Platform Yöneticisi düzenleyebilir.');
      }
      if (roleKey === 'viewer' && (perms.canCreate || perms.canUpdate || perms.canArchive || perms.canApprove || perms.canManage)) {
        throw new AppError(400, 'VIEWER_MUTATION_FORBIDDEN', 'Viewer rolüne hiçbir veri değiştirme izni atanamaz.');
      }

      const res = await client.query<RolePermissionEntry>(
        `UPDATE public.role_permission_matrix
         SET can_read = $3, can_create = $4, can_update = $5, can_archive = $6,
             can_approve = $7, can_manage = $8, can_export = $9,
             updated_by_user_id = $10, updated_at = now()
         WHERE role_key = $1 AND module_key = $2
         RETURNING role_key AS "roleKey", module_key AS "moduleKey",
                   can_read AS "canRead", can_create AS "canCreate", can_update AS "canUpdate",
                   can_archive AS "canArchive", can_approve AS "canApprove",
                   can_manage AS "canManage", can_export AS "canExport",
                   updated_at::text AS "updatedAt"`,
        [
          roleKey,
          moduleKey,
          perms.canRead,
          perms.canCreate,
          perms.canUpdate,
          perms.canArchive,
          perms.canApprove,
          perms.canManage,
          perms.canExport,
          actor.userId,
        ]
      );
      if (!res.rows[0]) {
        throw new AppError(404, 'ROLE_PERMISSION_NOT_FOUND', 'Rol/modül izin kaydı bulunamadı.');
      }
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'admin.role_permission_updated',
        entityType: 'role_permission_matrix',
        entityId: `${roleKey}:${moduleKey}`,
        ipAddress: actor.ipAddress,
        metadata: { roleKey, moduleKey, perms },
      });
      return res.rows[0];
    }
  );
}

// ============================================================================
// 6. Project Access Management
// ============================================================================

export async function listAuthorizedProjectAccess(
  pool: DbPool,
  actor: AdminActor,
  projectId?: string
): Promise<{ items: AdminProjectAccessItem[]; history: ProjectAccessHistoryItem[] }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const [itemsRes, histRes] = await Promise.all([
        client.query<AdminProjectAccessItem>(
          `SELECT pm.id, pm.project_id AS "projectId", p.code AS "projectCode", p.title AS "projectTitle",
                  p.access_level AS "accessLevel", pm.lab_id AS "labId",
                  pm.user_id AS "userId", u.email AS "userEmail", u.full_name AS "userName",
                  pm.project_role AS "projectRole", pm.assigned_at::text AS "assignedAt"
           FROM public.project_memberships pm
           JOIN public.projects p ON p.id = pm.project_id
           JOIN public.users u ON u.id = pm.user_id
           WHERE pm.lab_id = $1 AND ($2::uuid IS NULL OR pm.project_id = $2::uuid)
           ORDER BY p.code ASC, u.full_name ASC`,
          [actor.labId, projectId ?? null]
        ),
        client.query<ProjectAccessHistoryItem>(
          `SELECT h.id, h.project_id AS "projectId", p.code AS "projectCode", h.lab_id AS "labId",
                  h.user_id AS "userId", u.full_name AS "userName", h.action,
                  h.previous_role AS "previousRole", h.new_role AS "newRole",
                  h.actor_user_id AS "actorUserId", a.full_name AS "actorName",
                  h.notes, h.created_at::text AS "createdAt"
           FROM public.project_membership_history h
           JOIN public.projects p ON p.id = h.project_id
           JOIN public.users u ON u.id = h.user_id
           JOIN public.users a ON a.id = h.actor_user_id
           WHERE h.lab_id = $1 AND ($2::uuid IS NULL OR h.project_id = $2::uuid)
           ORDER BY h.created_at DESC
           LIMIT 100`,
          [actor.labId, projectId ?? null]
        ),
      ]);
      return { items: itemsRes.rows, history: histRes.rows };
    }
  );
}

export async function grantAuthorizedProjectAccess(
  pool: DbPool,
  actor: AdminActor,
  input: {
    projectId: string;
    userId: string;
    projectRole: 'project_lead' | 'researcher' | 'analyst' | 'observer';
    notes?: string | null;
  }
): Promise<{ membershipId: string }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const res = await client.query<{ id: string }>(
          `SELECT public.admin_grant_project_access($1, $2, $3, $4, $5) AS id`,
          [actor.labId, input.projectId, input.userId, input.projectRole, input.notes?.trim() || null]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'admin.project_access_granted',
          entityType: 'project_membership',
          entityId: res.rows[0]!.id,
          ipAddress: actor.ipAddress,
          metadata: { projectId: input.projectId, targetUserId: input.userId, projectRole: input.projectRole },
        });
        await createAdminNotification(client, {
          labId: actor.labId,
          recipientUserId: input.userId,
          notificationType: 'project_access_granted',
          title: 'Proje erişimi tanımlandı',
          message: `Bir araştırma projesine (${input.projectRole}) rolü ile erişiminiz tanımlandı.`,
          entityType: 'project',
          entityId: input.projectId,
        });
        return { membershipId: res.rows[0]!.id };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

export async function revokeAuthorizedProjectAccess(
  pool: DbPool,
  actor: AdminActor,
  input: { projectId: string; userId: string; notes?: string | null }
): Promise<{ ok: boolean }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(
          `SELECT public.admin_revoke_project_access($1, $2, $3, $4)`,
          [actor.labId, input.projectId, input.userId, input.notes?.trim() || null]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'admin.project_access_revoked',
          entityType: 'project',
          entityId: input.projectId,
          ipAddress: actor.ipAddress,
          metadata: { targetUserId: input.userId },
        });
        return { ok: true };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

// ============================================================================
// 7. Session & Security Governance
// ============================================================================

export async function listAuthorizedSessions(
  pool: DbPool,
  actor: AdminActor,
  filters: { mineOnly?: boolean; activeOnly?: boolean; userId?: string }
): Promise<AdminSessionItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<AdminSessionItem>(
        `SELECT * FROM public.admin_list_sessions($1, $2, $3)`,
        [filters.mineOnly ?? false, filters.activeOnly ?? false, filters.userId ?? null]
      );
      return res.rows;
    }
  );
}

export async function revokeAuthorizedSession(
  pool: DbPool,
  actor: AdminActor,
  sessionId: string
): Promise<{ ok: boolean }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const res = await client.query<{ target_user_id: string }>(
          `SELECT public.admin_revoke_session($1) AS target_user_id`,
          [sessionId]
        );
        const targetUserId = res.rows[0]!.target_user_id;

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'admin.session_revoked',
          entityType: 'session',
          entityId: sessionId,
          ipAddress: actor.ipAddress,
          metadata: { targetUserId },
        });
        if (targetUserId !== actor.userId) {
          await createAdminNotification(client, {
            labId: actor.labId,
            recipientUserId: targetUserId,
            notificationType: 'session_revoked',
            title: 'Bir oturumunuz sonlandırıldı',
            message: 'Yönetici tarafından aktif oturumlarınızdan biri güvenlik nedeniyle sonlandırıldı.',
            entityType: 'session',
            entityId: sessionId,
          });
        }
        return { ok: true };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

export async function revokeAuthorizedUserSessions(
  pool: DbPool,
  actor: AdminActor,
  targetUserId: string,
  exceptCurrent: boolean
): Promise<{ revokedCount: number }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const res = await client.query<{ cnt: number }>(
          `SELECT public.admin_revoke_user_sessions($1, $2) AS cnt`,
          [targetUserId, exceptCurrent]
        );
        const revokedCount = res.rows[0]?.cnt ?? 0;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'admin.user_sessions_revoked',
          entityType: 'user',
          entityId: targetUserId,
          ipAddress: actor.ipAddress,
          metadata: { exceptCurrent, revokedCount },
        });
        return { revokedCount };
      } catch (err) {
        mapAdminPgError(err);
      }
    }
  );
}

// ============================================================================
// 8. Audit Log Explorer & CSV Export
// ============================================================================

export async function listAuthorizedAuditLogs(
  pool: DbPool,
  actor: AdminActor,
  filters: {
    actorUserId?: string;
    entityType?: string;
    eventType?: string;
    entityId?: string;
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<{ items: AdminAuditLogItem[]; total: number; page: number; pageSize: number }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      if (!isPlat && actor.role !== 'lab_admin' && actor.role !== 'principal_investigator') {
        throw new AppError(403, 'FORBIDDEN_AUDIT_VIEW', 'Audit kayıtlarını görüntüleme yetkiniz yok.');
      }

      const page = Math.max(1, filters.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
      const offset = (page - 1) * pageSize;

      const conds: string[] = ['1=1'];
      const params: unknown[] = [];
      let p = 1;

      if (filters.actorUserId) {
        conds.push(`al.actor_user_id = $${p}`);
        params.push(filters.actorUserId);
        p++;
      }
      if (filters.entityType?.trim()) {
        conds.push(`al.entity_type = $${p}`);
        params.push(filters.entityType.trim());
        p++;
      }
      if (filters.eventType?.trim()) {
        conds.push(`al.event_type ILIKE $${p}`);
        params.push(`%${filters.eventType.trim()}%`);
        p++;
      }
      if (filters.entityId?.trim()) {
        conds.push(`al.entity_id = $${p}`);
        params.push(filters.entityId.trim());
        p++;
      }
      if (filters.dateFrom) {
        conds.push(`al.created_at >= $${p}::timestamptz`);
        params.push(filters.dateFrom);
        p++;
      }
      if (filters.dateTo) {
        conds.push(`al.created_at <= $${p}::timestamptz`);
        params.push(filters.dateTo);
        p++;
      }

      const where = conds.join(' AND ');
      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.audit_logs al WHERE ${where}`,
        params
      );

      const rowsRes = await client.query<AdminAuditLogItem>(
        `SELECT al.id, al.lab_id AS "labId", l.code AS "labCode",
                al.actor_user_id AS "actorUserId", u.email AS "actorEmail", u.full_name AS "actorName",
                al.event_type AS "eventType", al.entity_type AS "entityType",
                al.entity_id AS "entityId", al.ip_address AS "ipAddress",
                al.metadata, al.created_at::text AS "createdAt"
         FROM public.audit_logs al
         LEFT JOIN public.labs l ON l.id = al.lab_id
         LEFT JOIN public.users u ON u.id = al.actor_user_id
         WHERE ${where}
         ORDER BY al.created_at DESC
         LIMIT $${p} OFFSET $${p + 1}`,
        [...params, pageSize, offset]
      );

      return {
        items: rowsRes.rows.map((r) => ({ ...r, metadata: sanitizeAuditMetadata(r.metadata) })),
        total: countRes.rows[0]?.total ?? 0,
        page,
        pageSize,
      };
    }
  );
}

export async function exportAuthorizedAuditLogsCsv(
  pool: DbPool,
  actor: AdminActor,
  filters: { eventType?: string; entityType?: string; dateFrom?: string; dateTo?: string }
): Promise<{ fileName: string; csv: string }> {
  const result = await listAuthorizedAuditLogs(pool, actor, { ...filters, page: 1, pageSize: 100 });
  const headers = ['ID', 'Tarih', 'Laboratuvar', 'Kullanıcı', 'Olay Türü', 'Modül/Varlık', 'Kayıt ID', 'IP Adresi'];
  const lines = [
    headers.map((h) => sanitizeCsvCell(h, ',')).join(','),
    ...result.items.map((r) =>
      [
        r.id,
        r.createdAt,
        r.labCode ?? 'Platform',
        r.actorEmail ?? '',
        r.eventType,
        r.entityType,
        r.entityId ?? '',
        r.ipAddress ?? '',
      ]
        .map((v) => sanitizeCsvCell(String(v), ','))
        .join(',')
    ),
  ];

  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'admin.audit_logs_exported',
        entityType: 'audit_logs',
        entityId: null,
        ipAddress: actor.ipAddress,
        metadata: { rowCount: result.items.length, filters },
      });
    }
  );

  return {
    fileName: `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`,
    csv: lines.join('\n'),
  };
}

// ============================================================================
// 9. System & Lab Settings
// ============================================================================

export async function listAuthorizedSettings(
  pool: DbPool,
  actor: AdminActor
): Promise<{ systemSettings: SystemSettingItem[]; labSettings: LabSettingItem[] }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const [sysRes, labRes] = await Promise.all([
        client.query<SystemSettingItem>(
          `SELECT setting_key AS "settingKey", setting_value AS "settingValue", value_type AS "valueType",
                  scope, description, min_value::float8 AS "minValue", max_value::float8 AS "maxValue",
                  allowed_values AS "allowedValues", is_security_critical AS "isSecurityCritical",
                  updated_at::text AS "updatedAt"
           FROM public.system_settings
           ORDER BY is_security_critical DESC, setting_key ASC`
        ),
        client.query<LabSettingItem>(
          `SELECT id, lab_id AS "labId", setting_key AS "settingKey", setting_value AS "settingValue",
                  value_type AS "valueType", description, updated_at::text AS "updatedAt"
           FROM public.lab_settings
           WHERE lab_id = $1
           ORDER BY setting_key ASC`,
          [actor.labId]
        ),
      ]);
      return { systemSettings: sysRes.rows, labSettings: labRes.rows };
    }
  );
}

export async function updateAuthorizedSystemSetting(
  pool: DbPool,
  actor: AdminActor,
  settingKey: string,
  settingValue: unknown
): Promise<SystemSettingItem> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      if (!isPlat) {
        throw new AppError(403, 'FORBIDDEN_SYSTEM_SETTING', 'Platform ayarlarını yalnızca Platform Yöneticisi değiştirebilir.');
      }

      const curRes = await client.query<{
        value_type: string;
        min_value: number | null;
        max_value: number | null;
        allowed_values: unknown[] | null;
        is_security_critical: boolean;
      }>(
        `SELECT value_type, min_value::float8, max_value::float8, allowed_values, is_security_critical
         FROM public.system_settings WHERE setting_key = $1 FOR UPDATE`,
        [settingKey]
      );
      const cur = curRes.rows[0];
      if (!cur) throw new AppError(404, 'SETTING_NOT_FOUND', 'Sistem ayarı bulunamadı.');

      if (cur.value_type === 'number') {
        if (typeof settingValue !== 'number' || !Number.isFinite(settingValue)) {
          throw new AppError(400, 'INVALID_SETTING_VALUE', 'Bu ayar için geçerli bir sayısal değer girilmelidir.');
        }
        if (cur.min_value !== null && settingValue < cur.min_value) {
          throw new AppError(400, 'SETTING_BELOW_MIN', `Değer en az ${cur.min_value} olmalıdır.`);
        }
        if (cur.max_value !== null && settingValue > cur.max_value) {
          throw new AppError(400, 'SETTING_ABOVE_MAX', `Değer en fazla ${cur.max_value} olabilir.`);
        }
      }
      if (cur.allowed_values && !cur.allowed_values.includes(settingValue)) {
        throw new AppError(400, 'INVALID_SETTING_OPTION', 'İzin verilen değer seçeneklerinden biri girilmelidir.');
      }

      const upd = await client.query<SystemSettingItem>(
        `UPDATE public.system_settings
         SET setting_value = $2::jsonb, updated_by_user_id = $3, updated_at = now()
         WHERE setting_key = $1
         RETURNING setting_key AS "settingKey", setting_value AS "settingValue", value_type AS "valueType",
                   scope, description, min_value::float8 AS "minValue", max_value::float8 AS "maxValue",
                   allowed_values AS "allowedValues", is_security_critical AS "isSecurityCritical",
                   updated_at::text AS "updatedAt"`,
        [settingKey, JSON.stringify(settingValue), actor.userId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: cur.is_security_critical ? 'admin.security_setting_updated' : 'admin.system_setting_updated',
        entityType: 'system_setting',
        entityId: settingKey,
        ipAddress: actor.ipAddress,
        metadata: { settingKey, settingValue, isSecurityCritical: cur.is_security_critical },
      });

      return upd.rows[0]!;
    }
  );
}

export async function upsertAuthorizedLabSetting(
  pool: DbPool,
  actor: AdminActor,
  input: { settingKey: string; settingValue: unknown; valueType: 'string' | 'number' | 'boolean' | 'json'; description: string }
): Promise<LabSettingItem> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const isPlat = await isPlatformAdmin(client, actor.userId);
      assertLabScopeAdmin(isPlat, actor, actor.labId);

      const res = await client.query<LabSettingItem>(
        `INSERT INTO public.lab_settings (lab_id, setting_key, setting_value, value_type, description, updated_by_user_id)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6)
         ON CONFLICT (lab_id, setting_key)
         DO UPDATE SET setting_value = EXCLUDED.setting_value,
                       value_type = EXCLUDED.value_type,
                       description = EXCLUDED.description,
                       updated_by_user_id = EXCLUDED.updated_by_user_id,
                       updated_at = now()
         RETURNING id, lab_id AS "labId", setting_key AS "settingKey", setting_value AS "settingValue",
                   value_type AS "valueType", description, updated_at::text AS "updatedAt"`,
        [actor.labId, input.settingKey.trim(), JSON.stringify(input.settingValue), input.valueType, input.description.trim(), actor.userId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'admin.lab_setting_upserted',
        entityType: 'lab_setting',
        entityId: res.rows[0]!.id,
        ipAddress: actor.ipAddress,
        metadata: { settingKey: input.settingKey.trim() },
      });

      return res.rows[0]!;
    }
  );
}

// ============================================================================
// 10. Governance Notifications
// ============================================================================

export async function listAuthorizedAdminNotifications(
  pool: DbPool,
  actor: AdminActor
): Promise<AdminNotificationItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<AdminNotificationItem>(
        `SELECT id, lab_id AS "labId", notification_type AS "notificationType",
                title, message, entity_type AS "entityType", entity_id AS "entityId",
                is_read AS "isRead", read_at::text AS "readAt", created_at::text AS "createdAt"
         FROM public.admin_notifications
         WHERE recipient_user_id = $1
         ORDER BY is_read ASC, created_at DESC
         LIMIT 50`,
        [actor.userId]
      );
      return res.rows;
    }
  );
}

export async function markAuthorizedAdminNotificationRead(
  pool: DbPool,
  actor: AdminActor,
  notificationId: string
): Promise<void> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await client.query(
        `UPDATE public.admin_notifications SET is_read = true, read_at = now()
         WHERE id = $1 AND recipient_user_id = $2`,
        [notificationId, actor.userId]
      );
    }
  );
}

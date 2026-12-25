import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  acceptAuthorizedInvitation,
  createAuthorizedInvitation,
  createAuthorizedLab,
  createAuthorizedUser,
  exportAuthorizedAuditLogsCsv,
  getAuthorizedAdminCapabilities,
  getAuthorizedAdminOverview,
  getAuthorizedAdminUserDetail,
  grantAuthorizedProjectAccess,
  listAuthorizedAdminLabs,
  listAuthorizedAdminNotifications,
  listAuthorizedAdminUsers,
  listAuthorizedAuditLogs,
  listAuthorizedInvitations,
  listAuthorizedLabMemberships,
  listAuthorizedMembershipHistory,
  listAuthorizedProjectAccess,
  listAuthorizedRolePermissions,
  listAuthorizedSessions,
  listAuthorizedSettings,
  markAuthorizedAdminNotificationRead,
  revokeAuthorizedProjectAccess,
  revokeAuthorizedSession,
  revokeAuthorizedUserSessions,
  setAuthorizedUserStatus,
  updateAuthorizedInvitationStatus,
  updateAuthorizedLab,
  updateAuthorizedRolePermission,
  updateAuthorizedSystemSetting,
  upsertAuthorizedLabMembership,
  upsertAuthorizedLabSetting,
} from './admin.service.js';
import type { AdminActor, GovernanceModuleKey, GovernanceRoleKey } from './admin.types.js';

const UuidParam = z.object({ id: z.string().uuid() });
const LabRoleEnum = z.enum([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
  'quality_manager',
  'viewer',
]);
const GovernanceRoleEnum = z.enum([
  'platform_admin',
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
  'quality_manager',
  'viewer',
]);
const GovernanceModuleEnum = z.enum([
  'dashboard',
  'projects',
  'samples',
  'experiments',
  'eln',
  'protocols',
  'inventory',
  'equipment',
  'datasets',
  'analyses',
  'plant_materials',
  'quality',
  'controlled_documents',
  'user_management',
  'lab_management',
  'audit_logs',
  'system_settings',
]);

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): AdminActor {
  const auth = request.sessionContext!;
  return {
    userId: auth.user.id,
    labId: auth.activeLab.id,
    sessionTokenHash: auth.tokenHash,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerAdminRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  // Capabilities & Overview
  app.get('/admin/capabilities', { preHandler: [requireAuth] }, async (request) => {
    const capabilities = await getAuthorizedAdminCapabilities(deps.pool, extractActor(request));
    return { capabilities };
  });

  app.get('/admin/overview', { preHandler: [requireAuth] }, async (request) => {
    const overview = await getAuthorizedAdminOverview(deps.pool, extractActor(request));
    return { overview };
  });

  // Notifications
  app.get('/admin/notifications', { preHandler: [requireAuth] }, async (request) => {
    const notifications = await listAuthorizedAdminNotifications(deps.pool, extractActor(request));
    return { notifications };
  });

  app.post('/admin/notifications/:id/read', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    await markAuthorizedAdminNotificationRead(deps.pool, extractActor(request), id);
    return { ok: true };
  });

  // Users
  app.get('/admin/users', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        search: z.string().trim().max(200).optional(),
        isActive: z
          .enum(['true', 'false'])
          .transform((v) => v === 'true')
          .optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      request.query
    );
    return listAuthorizedAdminUsers(deps.pool, extractActor(request), q);
  });

  app.get('/admin/users/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    return getAuthorizedAdminUserDetail(deps.pool, extractActor(request), id);
  });

  app.post('/admin/users', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        email: z.string().trim().email().max(254),
        fullName: z.string().trim().min(2).max(160),
        title: z.string().trim().max(120).nullable().optional(),
        password: z.string().min(8).max(128),
        isPlatformAdmin: z.boolean().optional(),
      }),
      request.body
    );
    const user = await createAuthorizedUser(deps.pool, extractActor(request), body);
    return reply.code(201).send({ user });
  });

  app.post('/admin/users/:id/status', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(z.object({ isActive: z.boolean() }), request.body);
    return setAuthorizedUserStatus(deps.pool, extractActor(request), id, body.isActive);
  });

  // Labs
  app.get('/admin/labs', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedAdminLabs(deps.pool, extractActor(request));
    return { items };
  });

  app.post('/admin/labs', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        code: z.string().trim().min(3).max(64),
        name: z.string().trim().min(2).max(200),
        department: z.string().trim().min(2).max(200),
        description: z.string().trim().max(2000).nullable().optional(),
      }),
      request.body
    );
    const lab = await createAuthorizedLab(deps.pool, extractActor(request), body);
    return reply.code(201).send({ lab });
  });

  app.patch('/admin/labs/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        name: z.string().trim().min(2).max(200).optional(),
        department: z.string().trim().min(2).max(200).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        isActive: z.boolean().optional(),
      }),
      request.body
    );
    return updateAuthorizedLab(deps.pool, extractActor(request), id, body);
  });

  // Lab Memberships & History
  app.get('/admin/memberships', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(z.object({ labId: z.string().uuid().optional() }), request.query);
    const items = await listAuthorizedLabMemberships(deps.pool, extractActor(request), q.labId);
    return { items };
  });

  app.post('/admin/memberships', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(
      z.object({
        labId: z.string().uuid(),
        userId: z.string().uuid(),
        role: LabRoleEnum,
        isActive: z.boolean().default(true),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
      request.body
    );
    return upsertAuthorizedLabMembership(deps.pool, extractActor(request), {
      ...body,
      isActive: body.isActive ?? true,
    });
  });

  app.get('/admin/membership-history', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(z.object({ labId: z.string().uuid().optional() }), request.query);
    const items = await listAuthorizedMembershipHistory(deps.pool, extractActor(request), q.labId);
    return { items };
  });

  // Invitations
  app.get('/admin/invitations', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedInvitations(deps.pool, extractActor(request));
    return { items };
  });

  app.post('/admin/invitations', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        labId: z.string().uuid(),
        email: z.string().trim().email().max(254),
        fullName: z.string().trim().max(160).nullable().optional(),
        role: LabRoleEnum,
        expiresInHours: z.coerce.number().int().min(1).max(336).optional(),
      }),
      request.body
    );
    const res = await createAuthorizedInvitation(deps.pool, extractActor(request), body);
    return reply.code(201).send(res);
  });

  app.post('/admin/invitations/accept', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(z.object({ token: z.string().trim().min(16).max(256) }), request.body);
    return acceptAuthorizedInvitation(deps.pool, extractActor(request), body.token);
  });

  app.post('/admin/invitations/:id/decline', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    return updateAuthorizedInvitationStatus(deps.pool, extractActor(request), id, 'declined');
  });

  app.post('/admin/invitations/:id/revoke', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    return updateAuthorizedInvitationStatus(deps.pool, extractActor(request), id, 'revoked');
  });

  // Role & Permission Matrix
  app.get('/admin/roles', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedRolePermissions(deps.pool, extractActor(request));
    return { items };
  });

  app.put('/admin/roles/:roleKey/:moduleKey', { preHandler: [requireAuth] }, async (request) => {
    const params = parseOrThrow(
      z.object({ roleKey: GovernanceRoleEnum, moduleKey: GovernanceModuleEnum }),
      request.params
    );
    const body = parseOrThrow(
      z.object({
        canRead: z.boolean(),
        canCreate: z.boolean(),
        canUpdate: z.boolean(),
        canArchive: z.boolean(),
        canApprove: z.boolean(),
        canManage: z.boolean(),
        canExport: z.boolean(),
      }),
      request.body
    );
    const entry = await updateAuthorizedRolePermission(
      deps.pool,
      extractActor(request),
      params.roleKey as GovernanceRoleKey,
      params.moduleKey as GovernanceModuleKey,
      body
    );
    return { entry };
  });

  // Project Access
  app.get('/admin/project-access', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(z.object({ projectId: z.string().uuid().optional() }), request.query);
    return listAuthorizedProjectAccess(deps.pool, extractActor(request), q.projectId);
  });

  app.post('/admin/project-access', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(
      z.object({
        projectId: z.string().uuid(),
        userId: z.string().uuid(),
        projectRole: z.enum(['project_lead', 'researcher', 'analyst', 'observer']),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
      request.body
    );
    return grantAuthorizedProjectAccess(deps.pool, extractActor(request), body);
  });

  app.post('/admin/project-access/revoke', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(
      z.object({
        projectId: z.string().uuid(),
        userId: z.string().uuid(),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
      request.body
    );
    return revokeAuthorizedProjectAccess(deps.pool, extractActor(request), body);
  });

  // Sessions
  app.get('/admin/sessions', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        mineOnly: z.coerce.boolean().optional(),
        activeOnly: z.coerce.boolean().optional(),
        userId: z.string().uuid().optional(),
      }),
      request.query
    );
    const items = await listAuthorizedSessions(deps.pool, extractActor(request), q);
    return { items };
  });

  app.post('/admin/sessions/:id/revoke', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    return revokeAuthorizedSession(deps.pool, extractActor(request), id);
  });

  app.post('/admin/users/:id/revoke-sessions', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(z.object({ exceptCurrent: z.boolean().optional() }), request.body ?? {});
    return revokeAuthorizedUserSessions(deps.pool, extractActor(request), id, body.exceptCurrent ?? false);
  });

  // Audit Log Explorer & CSV Export
  app.get('/admin/audit-logs', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        actorUserId: z.string().uuid().optional(),
        entityType: z.string().trim().max(80).optional(),
        eventType: z.string().trim().max(120).optional(),
        entityId: z.string().trim().max(120).optional(),
        dateFrom: z.string().trim().optional(),
        dateTo: z.string().trim().optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      request.query
    );
    return listAuthorizedAuditLogs(deps.pool, extractActor(request), q);
  });

  app.get('/admin/audit-logs/export.csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const q = parseOrThrow(
      z.object({
        entityType: z.string().trim().max(80).optional(),
        eventType: z.string().trim().max(120).optional(),
        dateFrom: z.string().trim().optional(),
        dateTo: z.string().trim().optional(),
      }),
      request.query
    );
    const out = await exportAuthorizedAuditLogsCsv(deps.pool, extractActor(request), q);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
      .send(out.csv);
  });

  // System & Lab Settings
  app.get('/admin/settings', { preHandler: [requireAuth] }, async (request) => {
    return listAuthorizedSettings(deps.pool, extractActor(request));
  });

  app.put('/admin/settings/system/:settingKey', { preHandler: [requireAuth] }, async (request) => {
    const { settingKey } = parseOrThrow(z.object({ settingKey: z.string().trim().min(2).max(100) }), request.params);
    const body = parseOrThrow(z.object({ value: z.unknown() }), request.body);
    const setting = await updateAuthorizedSystemSetting(deps.pool, extractActor(request), settingKey, body.value);
    return { setting };
  });

  app.put('/admin/settings/lab', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(
      z.object({
        settingKey: z.string().trim().min(2).max(100),
        settingValue: z.unknown(),
        valueType: z.enum(['string', 'number', 'boolean', 'json']),
        description: z.string().trim().min(2).max(500),
      }),
      request.body
    );
    const setting = await upsertAuthorizedLabSetting(deps.pool, extractActor(request), {
      ...body,
      settingValue: body.settingValue ?? null,
    });
    return { setting };
  });
}

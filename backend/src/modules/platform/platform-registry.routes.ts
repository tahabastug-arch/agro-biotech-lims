import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  getAuthorizedLabRegistry,
  getAuthorizedSampleCrossModuleProvenance,
  listAuthorizedActivityDisciplines,
  listAuthorizedProjectDisciplines,
  manageAuthorizedActivityDiscipline,
  manageAuthorizedProjectDiscipline,
  setAuthorizedLabDiscipline,
  setAuthorizedLabModuleLifecycle,
} from './platform-registry.service.js';

function getActor(request: FastifyRequest): AdminActor {
  const session = request.sessionContext;
  if (!session) {
    throw new AppError(401, 'UNAUTHORIZED', 'Aktif laboratuvar oturumu gerekli.');
  }
  return {
    userId: session.user.id,
    labId: session.activeLab.id,
    role: session.activeLab.role,
    sessionTokenHash: session.tokenHash,
  };
}

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new AppError(400, 'VALIDATION_ERROR', firstIssue?.message ?? 'Geçersiz istek verisi.');
  }
  return parsed.data;
}

const KeyParam = z.object({
  key: z.string().trim().regex(/^[a-z0-9_]{2,64}$/, 'Geçersiz anahtar formatı.'),
});

const SetDisciplineBody = z.object({
  isActive: z.boolean(),
});

const SetModuleLifecycleBody = z.object({
  lifecycleStatus: z.enum([
    'enabled',
    'disabled_readonly',
    'upgrade_required',
    'incompatible_version',
    'deprecated_readonly',
  ]),
  reason: z.string().trim().max(500).nullable().optional(),
});

export async function registerPlatformRegistryRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/platform/lab-registry', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    return getAuthorizedLabRegistry(deps.pool, actor);
  });

  app.put('/platform/lab-disciplines/:key', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { key } = parseOrThrow(KeyParam, request.params);
    const body = parseOrThrow(SetDisciplineBody, request.body);
    return setAuthorizedLabDiscipline(deps.pool, actor, key, body.isActive);
  });

  app.put('/platform/lab-modules/:key/lifecycle', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { key } = parseOrThrow(KeyParam, request.params);
    const body = parseOrThrow(SetModuleLifecycleBody, request.body);
    return setAuthorizedLabModuleLifecycle(
      deps.pool,
      actor,
      key,
      body.lifecycleStatus,
      body.reason ?? null
    );
  });

  const ManageDisciplineBody = z.object({
    action: z.enum(['add', 'remove', 'set_primary']),
    disciplineKey: z.string().trim().regex(/^[a-z0-9_]{2,64}$/),
    isPrimary: z.boolean().optional(),
  });

  app.get('/platform/projects/:projectId/disciplines', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { projectId } = parseOrThrow(z.object({ projectId: z.string().uuid() }), request.params);
    return listAuthorizedProjectDisciplines(deps.pool, actor, projectId);
  });

  app.put('/platform/projects/:projectId/disciplines', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { projectId } = parseOrThrow(z.object({ projectId: z.string().uuid() }), request.params);
    const body = parseOrThrow(ManageDisciplineBody, request.body);
    return manageAuthorizedProjectDiscipline(deps.pool, actor, projectId, body);
  });

  app.get('/platform/activities/:activityId/disciplines', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { activityId } = parseOrThrow(z.object({ activityId: z.string().uuid() }), request.params);
    return listAuthorizedActivityDisciplines(deps.pool, actor, activityId);
  });

  app.put('/platform/activities/:activityId/disciplines', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { activityId } = parseOrThrow(z.object({ activityId: z.string().uuid() }), request.params);
    const body = parseOrThrow(ManageDisciplineBody, request.body);
    return manageAuthorizedActivityDiscipline(deps.pool, actor, activityId, body);
  });

  app.get('/platform/samples/:sampleId/provenance', { preHandler: [requireAuth] }, async (request) => {
    const actor = getActor(request);
    const { sampleId } = parseOrThrow(z.object({ sampleId: z.string().uuid() }), request.params);
    return getAuthorizedSampleCrossModuleProvenance(deps.pool, actor, sampleId);
  });
}

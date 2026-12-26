import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import {
  createRequireAuthPreHandler,
  getCsrfCookieName,
} from '../auth/auth.middleware.js';
import type { AdminActor } from '../admin/admin.types.js';
import {
  createPlatformBackup,
  getAuthorizedBackupById,
  getBackupRootDir,
  getSanitizedRestoreRecoveryStatus,
  isRestoreRecoveryRequired,
  listAuthorizedBackups,
  preflightRestoreBackup,
  resolveSafeBackupDirWithinRoot,
  restorePlatformBackup,
  verifyBackupIntegrity,
} from './backup.service.js';
import { getAuthorizedDiagnostics } from './diagnostics.service.js';
import {
  archiveAuthorizedFile,
  downloadAuthorizedFile,
  getAuthorizedFileVersions,
  listAuthorizedFiles,
  uploadAuthorizedFile,
  uploadNewFileVersion,
} from './files.service.js';
import {
  cancelAuthorizedJob,
  enqueueBackgroundJob,
  listAuthorizedJobEvents,
  listAuthorizedJobs,
  processNextBackgroundJob,
  retryAuthorizedJob,
} from './jobs.service.js';
import { listAuthorizedSystemLogs } from './logger.js';

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError(400, 'INVALID_INPUT', issue?.message || 'Geçersiz istek verisi.');
  }
  return parsed.data;
}

function extractActor(request: FastifyRequest): AdminActor {
  const auth = request.sessionContext;
  if (!auth) throw new AppError(401, 'UNAUTHENTICATED', 'Oturum gerekli.');
  return {
    userId: auth.user.id,
    labId: auth.activeLab.id,
    role: auth.activeLab.role,
    sessionTokenHash: auth.tokenHash,
    ipAddress: request.ip || null,
  };
}

const EntityTypeEnum = z.enum([
  'project', 'laboratory_activity', 'sample', 'experiment', 'eln_entry', 'protocol',
  'plant_material', 'analysis', 'quality_event', 'controlled_document',
  'worklist', 'dataset', 'analytical_run', 'instrument_import',
  'scheduled_report', 'molecular_plasmid', 'molecular_construct', 'system', 'other',
]);

const RetentionPolicyEnum = z.enum(['standard', 'regulatory_long_term', 'temporary']);

const JobTypeEnum = z.enum([
  'csv_export', 'csv_import', 'report_generation',
  'file_integrity_check', 'expired_invitations_cleanup', 'notification_dispatch',
  'retention_policy_check', 'webhook_delivery', 'scheduled_job',
]);

export async function registerOpsRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  // Diagnostics (admin only: platform_admin, lab_admin, or principal_investigator)
  app.get('/ops/diagnostics', { preHandler: [requireAuth] }, async (request) => {
    const actor = extractActor(request);
    const isPlat = await withAuthenticatedDbContext(
      deps.pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (client) => {
        const res = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
        return Boolean(res.rows[0]?.p);
      }
    );
    if (!isPlat && !['lab_admin', 'principal_investigator'].includes(actor.role)) {
      throw new AppError(403, 'FORBIDDEN_OPS_DIAGNOSTICS', 'Sistem tanılama bilgilerini görüntüleme yetkiniz yok.');
    }
    return withAuthenticatedDbContext(
      deps.pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async () => getAuthorizedDiagnostics(deps.pool, isPlat)
    );
  });

  // Centralized File Storage
  app.get('/ops/files', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        entityType: EntityTypeEnum.optional(),
        entityId: z.string().uuid().optional(),
        status: z.enum(['active', 'archived', 'retention_flagged']).optional(),
      }),
      request.query
    );
    const items = await listAuthorizedFiles(deps.pool, extractActor(request), q);
    return { items };
  });

  app.post('/ops/files', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        filename: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().min(3).max(150),
        contentBase64: z.string().min(1),
        entityType: EntityTypeEnum.default('other'),
        entityId: z.string().uuid().nullable().optional(),
        retentionPolicy: RetentionPolicyEnum.default('standard'),
        retentionUntil: z.string().datetime().nullable().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
      request.body
    );
    const bytes = Buffer.from(body.contentBase64, 'base64');
    const file = await uploadAuthorizedFile(deps.pool, extractActor(request), {
      filename: body.filename,
      mimeType: body.mimeType,
      bytes,
      entityType: body.entityType ?? 'other',
      entityId: body.entityId ?? null,
      retentionPolicy: body.retentionPolicy,
      retentionUntil: body.retentionUntil ?? null,
      notes: body.notes ?? null,
    });
    return reply.code(201).send({ file });
  });

  app.post('/ops/files/:fileId/versions', { preHandler: [requireAuth] }, async (request, reply) => {
    const { fileId } = parseOrThrow(z.object({ fileId: z.string().uuid() }), request.params);
    const body = parseOrThrow(
      z.object({
        filename: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().min(3).max(150),
        contentBase64: z.string().min(1),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
      request.body
    );
    const bytes = Buffer.from(body.contentBase64, 'base64');
    const file = await uploadNewFileVersion(deps.pool, extractActor(request), fileId, {
      filename: body.filename,
      mimeType: body.mimeType,
      bytes,
      notes: body.notes ?? null,
    });
    return reply.code(201).send({ file });
  });

  app.get('/ops/files/:fileId/versions', { preHandler: [requireAuth] }, async (request) => {
    const { fileId } = parseOrThrow(z.object({ fileId: z.string().uuid() }), request.params);
    const items = await getAuthorizedFileVersions(deps.pool, extractActor(request), fileId);
    return { items };
  });

  app.get('/ops/files/:fileId/download', { preHandler: [requireAuth] }, async (request, reply) => {
    const { fileId } = parseOrThrow(z.object({ fileId: z.string().uuid() }), request.params);
    const out = await downloadAuthorizedFile(deps.pool, extractActor(request), fileId);
    return reply
      .header('Content-Type', out.mimeType)
      .header('Content-Disposition', `attachment; filename="${out.filename.replace(/"/g, '')}"`)
      .header('X-File-SHA256', out.sha256Checksum)
      .send(out.bytes);
  });

  app.post('/ops/files/:fileId/archive', { preHandler: [requireAuth] }, async (request) => {
    const { fileId } = parseOrThrow(z.object({ fileId: z.string().uuid() }), request.params);
    await archiveAuthorizedFile(deps.pool, extractActor(request), fileId);
    return { archived: true };
  });

  // Background Jobs & History
  app.get('/ops/jobs', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({ status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']).optional() }),
      request.query
    );
    const items = await listAuthorizedJobs(deps.pool, extractActor(request), q.status);
    return { items };
  });

  app.post('/ops/jobs', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        jobType: JobTypeEnum,
        labId: z.string().uuid().nullable().optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
        idempotencyKey: z.string().trim().min(3).max(160).nullable().optional(),
        maxAttempts: z.number().int().min(1).max(10).optional(),
        timeoutMs: z.number().int().min(100).max(3_600_000).optional(),
      }),
      request.body
    );
    const res = await enqueueBackgroundJob(deps.pool, extractActor(request), body);
    return reply.code(res.deduplicated ? 200 : 201).send(res);
  });

  app.get('/ops/job-events', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(z.object({ jobId: z.string().uuid().optional() }), request.query);
    const items = await listAuthorizedJobEvents(deps.pool, extractActor(request), q.jobId);
    return { items };
  });

  app.post('/ops/jobs/:jobId/cancel', { preHandler: [requireAuth] }, async (request) => {
    const { jobId } = parseOrThrow(z.object({ jobId: z.string().uuid() }), request.params);
    await cancelAuthorizedJob(deps.pool, extractActor(request), jobId);
    return { cancelled: true };
  });

  app.post('/ops/jobs/:jobId/retry', { preHandler: [requireAuth] }, async (request) => {
    const { jobId } = parseOrThrow(z.object({ jobId: z.string().uuid() }), request.params);
    await retryAuthorizedJob(deps.pool, extractActor(request), jobId);
    return { retried: true };
  });

  // Trigger a single worker cycle on demand (admin only)
  app.post('/ops/jobs/run-next', { preHandler: [requireAuth] }, async (request) => {
    const actor = extractActor(request);
    const isPlat = await withAuthenticatedDbContext(
      deps.pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (client) => Boolean((await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`)).rows[0]?.p)
    );
    if (!isPlat && actor.role !== 'lab_admin') {
      throw new AppError(403, 'FORBIDDEN_JOB_WORKER_TRIGGER', 'İşleyici tetikleme yetkiniz yok.');
    }
    return processNextBackgroundJob(deps.pool);
  });

  // System Logs (admin-readable, distinct from audit_logs)
  app.get('/ops/logs', { preHandler: [requireAuth] }, async (request) => {
    const actor = extractActor(request);
    const q = parseOrThrow(
      z.object({
        level: z.enum(['debug', 'info', 'warn', 'error', 'fatal']).optional(),
        module: z.string().trim().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
      request.query
    );
    return withAuthenticatedDbContext(
      deps.pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (client) => {
        const isPlat = Boolean((await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`)).rows[0]?.p);
        if (!isPlat && !['lab_admin', 'principal_investigator'].includes(actor.role)) {
          throw new AppError(403, 'FORBIDDEN_SYSTEM_LOGS', 'Sistem loglarını görüntüleme yetkiniz yok.');
        }
        const items = await listAuthorizedSystemLogs(client, {
          labId: isPlat ? null : actor.labId,
          isPlatformAdmin: isPlat,
          level: q.level,
          module: q.module,
          limit: q.limit,
        });
        return { items };
      }
    );
  });

  // Backup & Recovery History (platform_admin only)
  app.get('/ops/backups/recovery-status', { preHandler: [requireAuth] }, async (request) => {
    const actor = extractActor(request);
    await withAuthenticatedDbContext(
      deps.pool,
      { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
      async (client) => {
        const platRes = await client.query<{ p: boolean }>(`SELECT public.app_is_platform_admin() AS p`);
        if (!platRes.rows[0]?.p) {
          throw new AppError(403, 'FORBIDDEN_PLATFORM_ADMIN', 'Kurtarma durumunu yalnızca Platform Yöneticisi görüntüleyebilir.');
        }
      }
    );
    return getSanitizedRestoreRecoveryStatus();
  });

  app.get('/ops/backups', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedBackups(deps.pool, extractActor(request));
    return { items, backupRootDir: getBackupRootDir() };
  });

  app.post('/ops/backups', { preHandler: [requireAuth] }, async (request, reply) => {
    const backup = await createPlatformBackup(deps.pool, extractActor(request));
    return reply.code(201).send({ backup });
  });

  app.post('/ops/backups/:backupId/verify', { preHandler: [requireAuth] }, async (request) => {
    const { backupId } = parseOrThrow(z.object({ backupId: z.string().uuid() }), request.params);
    return verifyBackupIntegrity(deps.pool, extractActor(request), backupId);
  });

  app.post('/ops/backups/:backupId/preflight', { preHandler: [requireAuth] }, async (request) => {
    const { backupId } = parseOrThrow(
      z.object({ backupId: z.string().trim().min(1).max(160) }),
      request.params
    );
    const actor = extractActor(request);
    return preflightRestoreBackup(deps.pool, actor, {
      backupId,
      backupRootDir: getBackupRootDir(),
    });
  });

  app.post('/ops/backups/:backupId/restore', { preHandler: [requireAuth] }, async (request, reply) => {
    const { backupId } = parseOrThrow(
      z.object({ backupId: z.string().trim().min(1).max(160) }),
      request.params
    );
    const body = parseOrThrow(
      z.object({
        confirmOverwrite: z.boolean().optional(),
        createSafetyBackup: z.boolean().optional(),
      }),
      request.body ?? {}
    );
    if (body.confirmOverwrite !== true) {
      throw new AppError(
        400,
        'RESTORE_CONFIRMATION_REQUIRED',
        'Geri yükleme işlemi mevcut laboratuvar verilerinin üzerine yazacağı için açık kullanıcı onayı (confirmOverwrite: true) zorunludur.'
      );
    }

    const actor = extractActor(request);
    const target = await getAuthorizedBackupById(deps.pool, actor, backupId);
    const pathMod = await import('node:path');
    const rootDir = getBackupRootDir();
    let backupDir: string;
    if (target && target.manifestPath) {
      backupDir = pathMod.dirname(target.manifestPath);
    } else {
      backupDir = resolveSafeBackupDirWithinRoot(rootDir, backupId);
    }

    const res = await restorePlatformBackup(deps.pool, actor, {
      backupDir,
      backupRootDir: rootDir,
      targetDatabaseUrl: process.env.DATABASE_BACKUP_URL ?? deps.config.DATABASE_MIGRATE_URL,
      createSafetyBackup: body.createSafetyBackup ?? !isRestoreRecoveryRequired(),
      requireConfirmation: true,
      confirmOverwrite: body.confirmOverwrite,
    });

    if (res.sessionInvalidated) {
      const secureCookie = deps.config.NODE_ENV === 'production' && !deps.config.DESKTOP_LOCAL_MODE;
      reply.clearCookie(deps.config.SESSION_COOKIE_NAME, {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookie,
        path: '/',
      });
      reply.clearCookie(getCsrfCookieName(deps.config.SESSION_COOKIE_NAME), {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookie,
        path: '/',
      });
    }

    return res;
  });
}

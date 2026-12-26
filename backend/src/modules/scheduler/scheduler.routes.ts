import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import { resolveRequestLocale } from '../shared/locale.js';
import {
  createAuthorizedScheduledJob,
  listAuthorizedScheduledJobRuns,
  listAuthorizedScheduledJobs,
  runAuthorizedScheduledJobNow,
  updateAuthorizedScheduledJob,
} from './scheduler.service.js';
import { SCHEDULED_JOB_TYPE_CATALOG } from './scheduler.types.js';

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

const JobTypeEnum = z.enum([
  'alert_digest',
  'qms_summary_report',
  'inventory_expiry_report',
  'calibration_due_report',
]);

const IntervalUnitEnum = z.enum(['hourly', 'daily', 'weekly', 'monthly']);

const CreateScheduledJobSchema = z.object({
  code: z.string().trim().min(2).max(64),
  name: z.string().trim().min(2).max(200),
  jobType: JobTypeEnum,
  intervalUnit: IntervalUnitEnum,
  intervalValue: z.number().int().min(1).max(365).optional(),
  runHourUtc: z.number().int().min(0).max(23).optional(),
  runDayOfWeek: z.number().int().min(0).max(6).nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});

const UpdateScheduledJobSchema = z.object({
  name: z.string().trim().min(2).max(200).optional(),
  intervalUnit: IntervalUnitEnum.optional(),
  intervalValue: z.number().int().min(1).max(365).optional(),
  runHourUtc: z.number().int().min(0).max(23).optional(),
  runDayOfWeek: z.number().int().min(0).max(6).nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});

export async function registerSchedulerRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/scheduler/jobs', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedScheduledJobs(deps.pool, extractActor(request));
    return {
      items,
      jobTypes: SCHEDULED_JOB_TYPE_CATALOG,
    };
  });

  app.post('/scheduler/jobs', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateScheduledJobSchema, request.body);
    const job = await createAuthorizedScheduledJob(deps.pool, extractActor(request), body);
    return reply.code(201).send({ job });
  });

  app.patch('/scheduler/jobs/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const body = parseOrThrow(UpdateScheduledJobSchema, request.body);
    const job = await updateAuthorizedScheduledJob(deps.pool, extractActor(request), id, body);
    return { job };
  });

  app.get('/scheduler/jobs/:id/runs', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const items = await listAuthorizedScheduledJobRuns(deps.pool, extractActor(request), id);
    return { items };
  });

  app.post('/scheduler/jobs/:id/run-now', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const locale = resolveRequestLocale(request);
    return runAuthorizedScheduledJobNow(deps.pool, extractActor(request), id, locale);
  });
}

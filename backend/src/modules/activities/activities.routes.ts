import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  createAuthorizedActivity,
  deleteAuthorizedActivity,
  getAuthorizedActivityById,
  grantAuthorizedActivityMember,
  listAuthorizedActivities,
  listAuthorizedActivityMembers,
  revokeAuthorizedActivityMember,
  updateAuthorizedActivity,
} from './activities.service.js';

const ActivitiesQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
  standaloneOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((val) => val === 'true'),
});

const ActivityParamsSchema = z.object({
  activityId: z.string().uuid(),
});

const ActivityMemberParamsSchema = z.object({
  activityId: z.string().uuid(),
  userId: z.string().uuid(),
});

const CreateActivitySchema = z.object({
  projectId: z.string().uuid().nullable().optional(),
  activityCode: z
    .string()
    .trim()
    .min(2, 'Aktivite kodu en az 2 karakter olmalıdır.')
    .max(64, 'Aktivite kodu en fazla 64 karakter olabilir.'),
  title: z
    .string()
    .trim()
    .min(2, 'Aktivite başlığı en az 2 karakter olmalıdır.')
    .max(240, 'Aktivite başlığı en fazla 240 karakter olabilir.'),
  description: z.string().max(4000).nullable().optional(),
  activityType: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{2,64}$/, 'Aktivite türü yalnızca küçük harf, rakam ve alt çizgi içerebilir.'),
  accessLevel: z.enum(['lab', 'restricted']).optional(),
  disciplineKey: z
    .string()
    .regex(/^[a-z0-9_]{2,64}$/)
    .nullable()
    .optional(),
});

const UpdateActivitySchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, 'Aktivite başlığı en az 2 karakter olmalıdır.')
    .max(240, 'Aktivite başlığı en fazla 240 karakter olabilir.')
    .optional(),
  description: z.string().max(4000).nullable().optional(),
  activityType: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{2,64}$/, 'Aktivite türü yalnızca küçük harf, rakam ve alt çizgi içerebilir.')
    .optional(),
  status: z
    .enum(['planned', 'active', 'on_hold', 'completed', 'archived', 'cancelled'])
    .optional(),
  accessLevel: z.enum(['lab', 'restricted']).optional(),
  responsibleUserId: z.string().uuid().optional(),
  projectId: z.string().uuid().nullable().optional(),
  activityCode: z.string().optional(),
});

const GrantActivityMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(['activity_lead', 'contributor', 'viewer']),
  notes: z.string().max(240).nullable().optional(),
});

export async function registerActivityRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;
  const requireAuth = createRequireAuthPreHandler(pool, config);

  app.get('/activities', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsed = ActivitiesQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Geçersiz sorgu parametreleri.'
      );
    }

    const activities = await listAuthorizedActivities(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
      },
      {
        projectId: parsed.data.projectId,
        standaloneOnly: parsed.data.standaloneOnly,
      }
    );

    return reply.code(200).send({
      lab: sessionContext.activeLab,
      count: activities.length,
      activities,
    });
  });

  app.get('/activities/:activityId', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsed = ActivityParamsSchema.safeParse(request.params);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz aktivite kimliği.');
    }

    const activity = await getAuthorizedActivityById(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
      },
      parsed.data.activityId
    );

    return reply.code(200).send({ activity });
  });

  app.post('/activities', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsed = CreateActivitySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Geçersiz aktivite bilgileri.'
      );
    }

    const activity = await createAuthorizedActivity(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
      },
      parsed.data
    );

    return reply.code(201).send({ activity });
  });

  app.patch('/activities/:activityId', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const paramsParsed = ActivityParamsSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz aktivite kimliği.');
    }

    const bodyParsed = UpdateActivitySchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        bodyParsed.error.issues[0]?.message ?? 'Geçersiz güncelleme bilgileri.'
      );
    }

    const activity = await updateAuthorizedActivity(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        role: sessionContext.activeLab.role,
        ipAddress: request.ip,
      },
      paramsParsed.data.activityId,
      bodyParsed.data
    );

    return reply.code(200).send({ activity });
  });

  app.delete('/activities/:activityId', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const paramsParsed = ActivityParamsSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz aktivite kimliği.');
    }

    const queryParsed = z
      .object({ force: z.enum(['true', 'false']).optional() })
      .safeParse(request.query);
    const force = queryParsed.success && queryParsed.data.force === 'true';

    const result = await deleteAuthorizedActivity(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
        role: sessionContext.activeLab.role,
        ipAddress: request.ip,
      },
      paramsParsed.data.activityId,
      { force }
    );

    return reply.code(200).send(result);
  });

  app.get('/activities/:activityId/members', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const paramsParsed = ActivityParamsSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz aktivite kimliği.');
    }

    const result = await listAuthorizedActivityMembers(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
      },
      paramsParsed.data.activityId
    );

    return reply.code(200).send(result);
  });

  app.put('/activities/:activityId/members', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const paramsParsed = ActivityParamsSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz aktivite kimliği.');
    }

    const bodyParsed = GrantActivityMemberSchema.safeParse(request.body);
    if (!bodyParsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        bodyParsed.error.issues[0]?.message ?? 'Geçersiz üyelik bilgileri.'
      );
    }

    const result = await grantAuthorizedActivityMember(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
      },
      paramsParsed.data.activityId,
      bodyParsed.data
    );

    return reply.code(200).send(result);
  });

  app.delete('/activities/:activityId/members/:userId', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const paramsParsed = ActivityMemberParamsSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Geçersiz aktivite veya kullanıcı kimliği.');
    }

    const result = await revokeAuthorizedActivityMember(
      pool,
      {
        sessionTokenHash: sessionContext.tokenHash,
        userId: sessionContext.user.id,
        labId: sessionContext.activeLab.id,
      },
      paramsParsed.data.activityId,
      paramsParsed.data.userId
    );

    return reply.code(200).send(result);
  });
}

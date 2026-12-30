import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  createProject,
  deleteProject,
  listAuthorizedProjects,
  updateProject,
} from './projects.service.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const OptionalDateSchema = z
  .union([
    z.literal(''),
    z.null(),
    z.string().trim().regex(ISO_DATE_REGEX, 'Tarih YYYY-AA-GG formatında olmalıdır.'),
  ])
  .optional();

const ProjectsQuerySchema = z.object({
  status: z
    .enum(['planning', 'active', 'on_hold', 'completed', 'archived'])
    .optional(),
  search: z.string().max(120).optional(),
});

const CreateProjectBodySchema = z.object({
  code: z
    .string()
    .trim()
    .min(3, 'Proje kodu en az 3 karakter olmalıdır.')
    .max(64, 'Proje kodu en fazla 64 karakter olabilir.')
    .regex(
      /^[A-Za-z0-9._-]+$/,
      'Proje kodu yalnızca harf, rakam, nokta (.), tire (-) veya alt çizgi (_) içerebilir.'
    ),
  title: z
    .string()
    .trim()
    .min(3, 'Proje adı en az 3 karakter olmalıdır.')
    .max(240, 'Proje adı en fazla 240 karakter olabilir.'),
  summary: z.string().max(4000, 'Proje açıklaması en fazla 4000 karakter olabilir.').nullable().optional(),
  cropSpecies: z.string().max(200, 'Hedef tür / konu en fazla 200 karakter olabilir.').nullable().optional(),
  researchArea: z
    .string()
    .trim()
    .min(2, 'Araştırma alanı en az 2 karakter olmalıdır.')
    .max(200, 'Araştırma alanı en fazla 200 karakter olabilir.'),
  status: z
    .enum(['planning', 'active', 'on_hold', 'completed', 'archived'])
    .optional()
    .default('active'),
  accessLevel: z
    .enum(['lab_members', 'restricted'])
    .optional()
    .default('lab_members'),
  leadResearcherId: z.string().uuid('Geçersiz proje yürütücüsü kimliği.').optional(),
  startDate: OptionalDateSchema,
  targetEndDate: OptionalDateSchema,
});

const ProjectParamsSchema = z.object({
  id: z.string().uuid('Geçersiz proje kimliği.'),
});

const UpdateProjectBodySchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Proje adı en az 3 karakter olmalıdır.')
    .max(240, 'Proje adı en fazla 240 karakter olabilir.')
    .optional(),
  summary: z.string().max(4000, 'Proje açıklaması en fazla 4000 karakter olabilir.').nullable().optional(),
  cropSpecies: z.string().max(200, 'Hedef tür / konu en fazla 200 karakter olabilir.').nullable().optional(),
  researchArea: z
    .string()
    .trim()
    .min(2, 'Araştırma alanı en az 2 karakter olmalıdır.')
    .max(200, 'Araştırma alanı en fazla 200 karakter olabilir.')
    .optional(),
  status: z.enum(['planning', 'active', 'on_hold', 'completed', 'archived']).optional(),
  accessLevel: z.enum(['lab_members', 'restricted']).optional(),
  leadResearcherId: z.string().uuid('Geçersiz proje yürütücüsü kimliği.').optional(),
  startDate: OptionalDateSchema,
  targetEndDate: OptionalDateSchema,
});

export async function registerProjectRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;
  const requireAuth = createRequireAuthPreHandler(pool, config);

  app.get('/projects', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedQuery = ProjectsQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedQuery.error.issues[0]?.message ?? 'Geçersiz sorgu parametreleri.'
      );
    }

    const projects = await listAuthorizedProjects(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      status: parsedQuery.data.status,
      search: parsedQuery.data.search,
    });

    return reply.code(200).send({
      lab: sessionContext.activeLab,
      count: projects.length,
      projects,
    });
  });

  app.post('/projects', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedBody = CreateProjectBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz proje bilgileri.'
      );
    }

    const project = await createProject(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userLabRole: sessionContext.activeLab.role,
      ipAddress: request.ip,
      input: parsedBody.data,
    });

    return reply.code(201).send({
      project,
    });
  });

  app.patch('/projects/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedParams = ProjectParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedParams.error.issues[0]?.message ?? 'Geçersiz proje kimliği.'
      );
    }

    const parsedBody = UpdateProjectBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Geçersiz proje güncelleme bilgileri.'
      );
    }

    const project = await updateProject(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userLabRole: sessionContext.activeLab.role,
      projectId: parsedParams.data.id,
      ipAddress: request.ip,
      input: parsedBody.data,
    });

    return reply.code(200).send({
      project,
    });
  });

  app.delete('/projects/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const parsedParams = ProjectParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsedParams.error.issues[0]?.message ?? 'Geçersiz proje kimliği.'
      );
    }

    const parsedQuery = z
      .object({ force: z.enum(['true', 'false']).optional() })
      .safeParse(request.query);
    const force = parsedQuery.success && parsedQuery.data.force === 'true';

    const result = await deleteProject(pool, {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
      userLabRole: sessionContext.activeLab.role,
      projectId: parsedParams.data.id,
      force,
      ipAddress: request.ip,
    });

    return reply.code(200).send(result);
  });
}

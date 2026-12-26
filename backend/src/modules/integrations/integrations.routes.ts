import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  createAuthorizedWebhook,
  deleteAuthorizedWebhook,
  getAuthorizedLabSmtpSettings,
  listAuthorizedWebhookDeliveries,
  listAuthorizedWebhooks,
  sendAuthorizedLabSmtpTestEmail,
  sendAuthorizedWebhookTest,
  updateAuthorizedLabSmtpSettings,
  updateAuthorizedWebhook,
} from './integrations.service.js';
import { WEBHOOK_EVENT_CATALOG } from './integrations.types.js';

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

const CreateWebhookSchema = z.object({
  name: z.string().trim().min(2).max(160),
  targetUrl: z.string().trim().min(8).max(1000),
  secretHmac: z.string().trim().min(16).max(256).optional(),
  eventTypes: z.array(z.string().trim().min(2)).min(1).max(30),
  isActive: z.boolean().optional(),
});

const UpdateWebhookSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  targetUrl: z.string().trim().min(8).max(1000).optional(),
  secretHmac: z.string().trim().min(16).max(256).optional(),
  eventTypes: z.array(z.string().trim().min(2)).min(1).max(30).optional(),
  isActive: z.boolean().optional(),
});

const UpdateSmtpSchema = z.object({
  enabled: z.boolean().optional(),
  host: z.string().trim().max(255).nullable().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.boolean().optional(),
  username: z.string().trim().max(255).nullable().optional(),
  password: z.string().max(500).nullable().optional(),
  clearPassword: z.boolean().optional(),
  fromEmail: z.string().trim().email('Geçerli bir gönderen e-posta adresi giriniz.').nullable().or(z.literal('')).optional(),
  fromName: z.string().trim().max(160).nullable().optional(),
  recipientEmails: z.array(z.string().trim().email('Geçerli alıcı e-posta adresi giriniz.')).max(30).optional(),
});

const TestSmtpSchema = z.object({
  recipientEmail: z.string().trim().email().nullable().optional(),
});

export async function registerIntegrationRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  // Webhooks
  app.get('/integrations/webhooks', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedWebhooks(deps.pool, extractActor(request));
    return {
      items,
      availableEvents: WEBHOOK_EVENT_CATALOG,
    };
  });

  app.post('/integrations/webhooks', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateWebhookSchema, request.body);
    const result = await createAuthorizedWebhook(deps.pool, extractActor(request), body);
    return reply.code(201).send(result);
  });

  app.patch('/integrations/webhooks/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const body = parseOrThrow(UpdateWebhookSchema, request.body);
    const webhook = await updateAuthorizedWebhook(deps.pool, extractActor(request), id, body);
    return { webhook };
  });

  app.delete('/integrations/webhooks/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    await deleteAuthorizedWebhook(deps.pool, extractActor(request), id);
    return { deleted: true };
  });

  app.get('/integrations/webhooks/:id/deliveries', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    const items = await listAuthorizedWebhookDeliveries(deps.pool, extractActor(request), id);
    return { items };
  });

  app.post('/integrations/webhooks/:id/test', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), request.params);
    return sendAuthorizedWebhookTest(deps.pool, extractActor(request), id);
  });

  // Optional SMTP Settings
  app.get('/integrations/smtp', { preHandler: [requireAuth] }, async (request) => {
    const settings = await getAuthorizedLabSmtpSettings(deps.pool, extractActor(request));
    return { settings };
  });

  app.patch('/integrations/smtp', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(UpdateSmtpSchema, request.body);
    const settings = await updateAuthorizedLabSmtpSettings(deps.pool, extractActor(request), {
      ...body,
      fromEmail: body.fromEmail === '' ? null : body.fromEmail,
    });
    return { settings };
  });

  app.post('/integrations/smtp/test', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(TestSmtpSchema, request.body ?? {});
    return sendAuthorizedLabSmtpTestEmail(
      deps.pool,
      extractActor(request),
      body.recipientEmail ?? null
    );
  });
}

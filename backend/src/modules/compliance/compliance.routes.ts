import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  createElectronicSignature,
  getLabComplianceSettings,
  listElectronicSignatures,
  updateLabComplianceSettings,
  verifyElectronicSignature,
} from './compliance.service.js';
import type { ComplianceActor } from './compliance.types.js';

const EntityTypeEnum = z.enum([
  'eln_entry',
  'analytical_result',
  'controlled_document_version',
  'coa_report',
  'worklist',
]);
const MeaningEnum = z.enum(['authored', 'reviewed', 'approved', 'verified']);
const UuidParam = z.object({ id: z.string().uuid('Geçerli bir UUID belirtilmelidir.') });

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): ComplianceActor {
  const auth = request.sessionContext!;
  return {
    sessionTokenHash: auth.tokenHash,
    userId: auth.user.id,
    userEmail: auth.user.email,
    userFullName: auth.user.fullName,
    labId: auth.activeLab.id,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerComplianceRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/compliance/settings', { preHandler: [requireAuth] }, async (request) => {
    const settings = await getLabComplianceSettings(deps.pool, extractActor(request));
    return { settings };
  });

  app.patch('/compliance/settings', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(
      z.object({
        iso17025StrictMode: z.boolean().optional(),
        requireReauthForApproval: z.boolean().optional(),
        requireSignatureReason: z.boolean().optional(),
        coaHeaderText: z.string().trim().max(500).nullable().optional(),
        coaFooterText: z.string().trim().max(500).nullable().optional(),
      }),
      request.body
    );
    const settings = await updateLabComplianceSettings(deps.pool, extractActor(request), body);
    return { settings };
  });

  app.get('/signatures', { preHandler: [requireAuth] }, async (request) => {
    const query = parseOrThrow(
      z.object({
        entityType: EntityTypeEnum.optional(),
        entityId: z.string().uuid().optional(),
      }),
      request.query
    );
    const signatures = await listElectronicSignatures(deps.pool, extractActor(request), query);
    return { signatures };
  });

  app.post('/signatures', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        entityType: EntityTypeEnum,
        entityId: z.string().uuid(),
        meaning: MeaningEnum,
        reason: z.string().trim().max(1000).nullable().optional(),
        password: z.string().min(1, 'Parola doğrulaması gereklidir.').max(256),
      }),
      request.body
    );
    const signature = await createElectronicSignature(deps.pool, extractActor(request), body);
    return reply.code(201).send({ signature });
  });

  app.post('/signatures/:id/verify', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const verification = await verifyElectronicSignature(deps.pool, extractActor(request), id);
    return { verification };
  });
}

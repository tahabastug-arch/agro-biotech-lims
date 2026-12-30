import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import { resolveRequestLocale } from '../shared/locale.js';
import {
  completeAuthorizedInternalAudit,
  createAuthorizedAuditFinding,
  createAuthorizedCapaAction,
  createAuthorizedChangeControl,
  createAuthorizedControlledDocument,
  createAuthorizedDocumentNewVersion,
  createAuthorizedInternalAudit,
  createAuthorizedQualityEvent,
  createAuthorizedRiskAssessment,
  createAuthorizedRootCauseAnalysis,
  deleteAuthorizedCapaAction,
  deleteAuthorizedChangeControl,
  deleteAuthorizedControlledDocument,
  deleteAuthorizedInternalAudit,
  deleteAuthorizedQualityEvent,
  exportAuthorizedQualityEventsCsv,
  getAuthorizedControlledDocumentVersions,
  getAuthorizedQualityDashboard,
  getAuthorizedQualityEventDetail,
  listAuthorizedAuditFindings,
  listAuthorizedCapas,
  listAuthorizedChangeControls,
  listAuthorizedControlledDocuments,
  listAuthorizedInternalAudits,
  listAuthorizedQualityEvents,
  listAuthorizedQualityNotifications,
  listAuthorizedQualitySuggestions,
  markAuthorizedNotificationRead,
  transitionAuthorizedCapaStatus,
  transitionAuthorizedChangeControlStatus,
  transitionAuthorizedDocumentVersionStatus,
  transitionAuthorizedQualityEventStatus,
  updateAuthorizedCapaAction,
  updateAuthorizedControlledDocument,
  updateAuthorizedQualityEvent,
} from './quality.service.js';
import type { QualityActor } from './quality.types.js';

const UuidParam = z.object({ id: z.string().uuid() });
const DocVerParam = z.object({ id: z.string().uuid(), versionNumber: z.coerce.number().int().min(1) });

const EventTypeEnum = z.enum([
  'nonconformity',
  'deviation',
  'incident',
  'contamination',
  'equipment_failure',
  'storage_excursion',
  'documentation_error',
  'data_integrity_issue',
  'other',
]);

const EventStatusEnum = z.enum([
  'open',
  'under_review',
  'investigation',
  'action_required',
  'verification',
  'closed',
  'rejected',
]);

const SeverityEnum = z.enum(['low', 'medium', 'high', 'critical']);
const PriorityEnum = z.enum(['low', 'medium', 'high', 'urgent']);

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return res.data;
}

function extractActor(request: FastifyRequest): QualityActor {
  const auth = request.sessionContext!;
  return {
    userId: auth.user.id,
    labId: auth.activeLab.id,
    sessionTokenHash: auth.tokenHash,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerQualityRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  // Dashboard, Suggestions, Reports & Notifications
  app.get('/quality/dashboard', { preHandler: [requireAuth] }, async (request) => {
    const summary = await getAuthorizedQualityDashboard(deps.pool, extractActor(request));
    return { summary };
  });

  app.get('/quality/suggestions', { preHandler: [requireAuth] }, async (request) => {
    const locale = resolveRequestLocale(request);
    const suggestions = await listAuthorizedQualitySuggestions(
      deps.pool,
      extractActor(request),
      locale
    );
    return { suggestions };
  });

  app.get('/quality/reports/events.csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const q = parseOrThrow(
      z.object({
        eventType: EventTypeEnum.optional(),
        status: EventStatusEnum.optional(),
        projectId: z.string().uuid().optional(),
        dateFrom: z.string().trim().optional(),
        dateTo: z.string().trim().optional(),
      }),
      request.query
    );
    const out = await exportAuthorizedQualityEventsCsv(deps.pool, extractActor(request), q);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
      .send(out.csv);
  });

  app.get('/quality/notifications', { preHandler: [requireAuth] }, async (request) => {
    const notifications = await listAuthorizedQualityNotifications(deps.pool, extractActor(request));
    return { notifications };
  });

  app.post('/quality/notifications/:id/read', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    await markAuthorizedNotificationRead(deps.pool, extractActor(request), id);
    return { ok: true };
  });

  // Quality Events
  app.get('/quality/events', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        search: z.string().trim().max(200).optional(),
        eventType: EventTypeEnum.optional(),
        status: EventStatusEnum.optional(),
        severity: SeverityEnum.optional(),
        projectId: z.string().uuid().optional(),
        responsibleUserId: z.string().uuid().optional(),
        dateFrom: z.string().trim().optional(),
        dateTo: z.string().trim().optional(),
        page: z.coerce.number().int().min(1).max(10000).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      request.query
    );
    return listAuthorizedQualityEvents(deps.pool, extractActor(request), q);
  });

  app.post('/quality/events', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        eventCode: z.string().trim().min(2).max(64),
        projectId: z.string().uuid().nullable().optional(),
        eventType: EventTypeEnum,
        title: z.string().trim().min(2).max(240),
        description: z.string().trim().min(2).max(4000),
        occurredAt: z.string().trim().nullable().optional(),
        responsibleUserId: z.string().uuid().nullable().optional(),
        sampleId: z.string().uuid().nullable().optional(),
        experimentId: z.string().uuid().nullable().optional(),
        elnEntryId: z.string().uuid().nullable().optional(),
        equipmentId: z.string().uuid().nullable().optional(),
        inventoryLotId: z.string().uuid().nullable().optional(),
        inventoryStockMovementId: z.string().uuid().nullable().optional(),
        plantMaterialId: z.string().uuid().nullable().optional(),
        cultureId: z.string().uuid().nullable().optional(),
        datasetId: z.string().uuid().nullable().optional(),
        analysisId: z.string().uuid().nullable().optional(),
        sourceModule: z.string().trim().max(48).nullable().optional(),
        sourceRecordType: z.string().trim().max(64).nullable().optional(),
        sourceRecordId: z.string().uuid().nullable().optional(),
        sourceEventKey: z.string().trim().max(160).nullable().optional(),
        eventSource: z.string().trim().max(120).nullable().optional(),
        impactArea: z.string().trim().max(120).nullable().optional(),
        severity: SeverityEnum.optional(),
        priority: PriorityEnum.optional(),
        initialAssessment: z.string().trim().max(4000).nullable().optional(),
        attachments: z.array(z.object({ name: z.string().trim().min(1), reference: z.string().trim().min(1) })).optional(),
      }),
      request.body
    );
    const event = await createAuthorizedQualityEvent(deps.pool, extractActor(request), body);
    return reply.code(201).send({ event });
  });

  app.get('/quality/events/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    return getAuthorizedQualityEventDetail(deps.pool, extractActor(request), id);
  });

  app.post('/quality/events/:id/transition', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        toStatus: EventStatusEnum,
        notes: z.string().trim().max(2000).nullable().optional(),
        responsibleUserId: z.string().uuid().nullable().optional(),
      }),
      request.body
    );
    const event = await transitionAuthorizedQualityEventStatus(deps.pool, extractActor(request), id, body);
    return { event };
  });

  // Risk Assessments
  app.post('/quality/events/:id/risk-assessments', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        likelihood: z.coerce.number().int().min(1).max(5),
        impact: z.coerce.number().int().min(1).max(5),
        detectability: z.coerce.number().int().min(1).max(5),
        rationale: z.string().trim().max(2000).nullable().optional(),
        mitigationRecommendation: z.string().trim().max(2000).nullable().optional(),
        reassessmentDate: z.string().trim().nullable().optional(),
        residualLikelihood: z.coerce.number().int().min(1).max(5).nullable().optional(),
        residualImpact: z.coerce.number().int().min(1).max(5).nullable().optional(),
        residualDetectability: z.coerce.number().int().min(1).max(5).nullable().optional(),
      }),
      request.body
    );
    const assessment = await createAuthorizedRiskAssessment(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ assessment });
  });

  // Root Cause Analyses
  app.post('/quality/events/:id/root-causes', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        method: z.enum(['5_why', 'fishbone', 'root_cause_classification', 'free_form']),
        investigationQuestion: z.string().trim().min(2).max(2000),
        causeEffectData: z.record(z.string(), z.unknown()).optional(),
        rootCause: z.string().trim().max(2000).nullable().optional(),
        evidenceAndNotes: z.string().trim().max(4000).nullable().optional(),
        conclusion: z.string().trim().max(2000).nullable().optional(),
        completeImmediately: z.boolean().optional(),
      }),
      request.body
    );
    const rootCause = await createAuthorizedRootCauseAnalysis(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ rootCause });
  });

  // CAPA Actions
  app.get('/quality/capas', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        status: z.enum(['planned', 'in_progress', 'completed', 'verified', 'ineffective', 'cancelled']).optional(),
        overdueOnly: z.coerce.boolean().optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      request.query
    );
    return listAuthorizedCapas(deps.pool, extractActor(request), q);
  });

  app.post('/quality/events/:id/capas', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        capaCode: z.string().trim().min(2).max(64),
        actionType: z.enum(['corrective', 'preventive', 'containment', 'immediate_correction']),
        description: z.string().trim().min(2).max(4000),
        responsibleUserId: z.string().uuid().optional(),
        startDate: z.string().trim().optional(),
        targetDueDate: z.string().trim().min(4),
        replacesCapaId: z.string().uuid().nullable().optional(),
      }),
      request.body
    );
    const capa = await createAuthorizedCapaAction(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ capa });
  });

  app.post('/quality/capas/:id/transition', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        toStatus: z.enum(['planned', 'in_progress', 'completed', 'verified', 'ineffective', 'cancelled']),
        completionEvidence: z.string().trim().max(4000).nullable().optional(),
        effectivenessEvaluation: z.string().trim().max(4000).nullable().optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
      }),
      request.body
    );
    const capa = await transitionAuthorizedCapaStatus(deps.pool, extractActor(request), id, body);
    return { capa };
  });

  // Change Controls
  app.get('/quality/change-controls', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedChangeControls(deps.pool, extractActor(request));
    return { items };
  });

  app.post('/quality/change-controls', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        changeCode: z.string().trim().min(2).max(64),
        changeType: z.enum([
          'sop_protocol',
          'equipment',
          'method',
          'material',
          'software_system',
          'process',
          'storage_condition',
          'other',
        ]),
        title: z.string().trim().min(2).max(240),
        justification: z.string().trim().min(2).max(4000),
        currentState: z.string().trim().min(2).max(4000),
        proposedState: z.string().trim().min(2).max(4000),
        impactAnalysis: z.string().trim().max(4000).nullable().optional(),
        riskAssessmentSummary: z.string().trim().max(2000).nullable().optional(),
        projectId: z.string().uuid().nullable().optional(),
        affectedModules: z.array(z.string().trim()).optional(),
        implementationPlan: z.string().trim().max(4000).nullable().optional(),
      }),
      request.body
    );
    const changeControl = await createAuthorizedChangeControl(deps.pool, extractActor(request), body);
    return reply.code(201).send({ changeControl });
  });

  app.post('/quality/change-controls/:id/transition', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        toStatus: z.enum(['draft', 'submitted', 'under_review', 'approved', 'rejected', 'implementing', 'verification', 'closed', 'cancelled']),
        verificationResult: z.string().trim().max(4000).nullable().optional(),
        implementationDate: z.string().trim().nullable().optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
      }),
      request.body
    );
    const changeControl = await transitionAuthorizedChangeControlStatus(deps.pool, extractActor(request), id, body);
    return { changeControl };
  });

  // Internal Audits & Findings
  app.get('/quality/audits', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedInternalAudits(deps.pool, extractActor(request));
    return { items };
  });

  app.post('/quality/audits', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        auditCode: z.string().trim().min(2).max(64),
        title: z.string().trim().min(2).max(240),
        auditType: z.string().trim().min(2).max(64),
        scope: z.string().trim().min(2).max(2000),
        leadAuditorId: z.string().uuid().optional(),
        plannedDate: z.string().trim().min(4),
        checklist: z.array(z.object({ item: z.string(), checked: z.boolean(), note: z.string().optional() })).optional(),
      }),
      request.body
    );
    const audit = await createAuthorizedInternalAudit(deps.pool, extractActor(request), body);
    return reply.code(201).send({ audit });
  });

  app.post('/quality/audits/:id/complete', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        auditResult: z.string().trim().min(1).max(64),
        reportSummary: z.string().trim().min(2).max(4000),
        actualDate: z.string().trim().optional(),
      }),
      request.body
    );
    const audit = await completeAuthorizedInternalAudit(deps.pool, extractActor(request), id, body);
    return { audit };
  });

  app.get('/quality/audits/:id/findings', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const findings = await listAuthorizedAuditFindings(deps.pool, extractActor(request), id);
    return { findings };
  });

  app.post('/quality/audits/:id/findings', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        findingCode: z.string().trim().min(2).max(64),
        title: z.string().trim().min(2).max(240),
        severity: z.enum(['observation', 'minor', 'major', 'critical']),
        description: z.string().trim().min(2).max(4000),
        evidence: z.string().trim().max(4000).nullable().optional(),
        followUpAction: z.string().trim().max(2000).nullable().optional(),
        convertToQualityEvent: z.boolean().optional(),
      }),
      request.body
    );
    const finding = await createAuthorizedAuditFinding(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ finding });
  });

  // Controlled Documents
  app.get('/quality/documents', { preHandler: [requireAuth] }, async (request) => {
    const items = await listAuthorizedControlledDocuments(deps.pool, extractActor(request));
    return { items };
  });

  app.post('/quality/documents', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(
      z.object({
        documentCode: z.string().trim().min(2).max(64),
        title: z.string().trim().min(2).max(240),
        documentType: z.enum(['sop', 'work_instruction', 'form', 'policy', 'guideline', 'template', 'other']),
        contentSummary: z.string().trim().min(2).max(8000),
        fileReference: z.string().trim().max(1000).nullable().optional(),
        changeDescription: z.string().trim().max(2000).nullable().optional(),
        reviewDueDate: z.string().trim().nullable().optional(),
        linkedProtocolId: z.string().uuid().nullable().optional(),
        linkedProtocolVersionId: z.string().uuid().nullable().optional(),
      }),
      request.body
    );
    const res = await createAuthorizedControlledDocument(deps.pool, extractActor(request), body);
    return reply.code(201).send(res);
  });

  app.get('/quality/documents/:id/versions', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const versions = await getAuthorizedControlledDocumentVersions(deps.pool, extractActor(request), id);
    return { versions };
  });

  app.post('/quality/documents/:id/versions', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        titleSnapshot: z.string().trim().min(2).max(240).optional(),
        contentSummary: z.string().trim().min(2).max(8000),
        fileReference: z.string().trim().max(1000).nullable().optional(),
        changeDescription: z.string().trim().min(2).max(2000),
        reviewDueDate: z.string().trim().nullable().optional(),
        linkedProtocolVersionId: z.string().uuid().nullable().optional(),
      }),
      request.body
    );
    const version = await createAuthorizedDocumentNewVersion(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ version });
  });

  app.post('/quality/documents/:id/versions/:versionNumber/transition', { preHandler: [requireAuth] }, async (request) => {
    const { id, versionNumber } = parseOrThrow(DocVerParam, request.params);
    const body = parseOrThrow(
      z.object({
        toStatus: z.enum(['draft', 'under_review', 'approved', 'effective', 'obsolete', 'archived']),
        effectiveDate: z.string().trim().nullable().optional(),
        signature: z
          .object({
            password: z.string().min(1).max(256),
            reason: z.string().trim().max(1000).nullable().optional(),
            meaning: z.enum(['authored', 'reviewed', 'approved', 'verified']).optional(),
          })
          .optional(),
      }),
      request.body
    );
    const auth = request.sessionContext!;
    const version = await transitionAuthorizedDocumentVersionStatus(
      deps.pool,
      {
        ...extractActor(request),
        userEmail: auth.user.email,
        userFullName: auth.user.fullName,
      },
      id,
      versionNumber,
      body
    );
    return { version };
  });

  app.patch('/quality/events/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        title: z.string().trim().min(2).max(240).optional(),
        description: z.string().trim().min(2).max(4000).optional(),
        severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
        sourceModule: z.string().trim().min(1).max(64).optional(),
        immediateContainmentAction: z.string().trim().max(4000).nullable().optional(),
        targetClosureDate: z.string().trim().nullable().optional(),
      }),
      request.body
    );
    const event = await updateAuthorizedQualityEvent(deps.pool, extractActor(request), id, body);
    return { event };
  });

  app.delete('/quality/events/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedQualityEvent(deps.pool, extractActor(request), id, { force });
  });

  app.patch('/quality/capas/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        description: z.string().trim().min(2).max(4000).optional(),
        targetDueDate: z.string().trim().min(4).optional(),
        actionType: z.enum(['corrective', 'preventive', 'containment', 'immediate_correction']).optional(),
      }),
      request.body
    );
    const capa = await updateAuthorizedCapaAction(deps.pool, extractActor(request), id, body);
    return { capa };
  });

  app.delete('/quality/capas/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedCapaAction(deps.pool, extractActor(request), id, { force });
  });

  app.patch('/quality/documents/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const body = parseOrThrow(
      z.object({
        title: z.string().trim().min(2).max(240).optional(),
        documentType: z.enum(['sop', 'work_instruction', 'form', 'policy', 'guideline', 'template', 'other']).optional(),
        isActive: z.boolean().optional(),
      }),
      request.body
    );
    const document = await updateAuthorizedControlledDocument(deps.pool, extractActor(request), id, body);
    return { document };
  });

  app.delete('/quality/documents/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedControlledDocument(deps.pool, extractActor(request), id, { force });
  });

  app.delete('/quality/change-controls/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    return deleteAuthorizedChangeControl(deps.pool, extractActor(request), id);
  });

  app.delete('/quality/audits/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParam, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedInternalAudit(deps.pool, extractActor(request), id, { force });
  });
}

import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { assertEffectivePermission } from '../auth/permissions.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { enforceComplianceSignatureIfRequiredInTx } from '../compliance/compliance.service.js';
import type { InlineSignatureInput } from '../compliance/compliance.types.js';
import { sanitizeCsvCell } from '../datasets/datasets.csv.js';
import type { LabRole } from '../labs/labs.types.js';
import {
  DEFAULT_LOCALE,
  type SupportedLocale,
} from '../shared/locale.js';
import {
  collectQualitySuggestions,
  enrichQualityEventLabels,
} from '../platform/discipline-integration.js';
import {
  DEFAULT_RISK_SCORING_CONFIG,
  type AuditFindingSeverity,
  type CapaActionType,
  type CapaStatus,
  type ChangeControlStatus,
  type ChangeControlType,
  type ControlledDocumentItem,
  type ControlledDocumentStatus,
  type ControlledDocumentType,
  type ControlledDocumentVersionItem,
  type QualityActor,
  type QualityAuditFindingItem,
  type QualityCapaItem,
  type QualityChangeControlItem,
  type QualityDashboardSummary,
  type QualityEventItem,
  type QualityEventStatus,
  type QualityEventStatusHistoryItem,
  type QualityEventType,
  type QualityInternalAuditItem,
  type QualityNotificationItem,
  type QualityPriority,
  type QualityRiskAssessmentItem,
  type QualityRootCauseItem,
  type QualitySeverity,
  type QualitySuggestionItem,
  type RiskLevel,
  type RiskScoringConfig,
  type RootCauseMethod,
} from './quality.types.js';

const WRITE_ROLES: ReadonlySet<LabRole> = new Set([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
  'quality_manager',
]);

const APPROVAL_ROLES: ReadonlySet<LabRole> = new Set(['lab_admin', 'principal_investigator', 'quality_manager']);

function assertCanWriteQuality(role: LabRole): void {
  if (!WRITE_ROLES.has(role)) {
    throw new AppError(
      403,
      'FORBIDDEN_QUALITY_WRITE',
      'Kalite yönetimi kayıtları oluşturma veya güncelleme yetkiniz bulunmamaktadır.'
    );
  }
}

function assertCanApproveQuality(role: LabRole): void {
  if (!APPROVAL_ROLES.has(role)) {
    throw new AppError(
      403,
      'FORBIDDEN_QUALITY_APPROVAL',
      'Bu onay, kapatma veya kesinleştirme işlemi yalnızca Baş Araştırmacı veya Laboratuvar Yöneticisi tarafından yapılabilir.'
    );
  }
}

export function computeRiskScoreAndLevel(
  likelihood: number,
  impact: number,
  detectability: number,
  config: RiskScoringConfig = DEFAULT_RISK_SCORING_CONFIG
): { riskScore: number; riskLevel: RiskLevel; config: RiskScoringConfig } {
  const score = likelihood * impact * detectability;
  let level: RiskLevel = 'critical';
  if (score <= config.thresholds.lowMax) level = 'low';
  else if (score <= config.thresholds.mediumMax) level = 'medium';
  else if (score <= config.thresholds.highMax) level = 'high';
  return { riskScore: score, riskLevel: level, config };
}

function mapPgError(err: unknown): never {
  if (err && typeof err === 'object' && 'code' in err) {
    const pgErr = err as { code?: string; message?: string; constraint?: string };
    const msg = pgErr.message ?? '';
    if (msg.includes('IMMUTABLE_QUALITY_RECORD') || msg.includes('IMMUTABLE_CONTROLLED_DOCUMENT')) {
      throw new AppError(409, 'IMMUTABLE_QUALITY_RECORD', 'Kesinleşmiş veya onaylanmış kalite kaydı değiştirilemez.');
    }
    if (msg.includes('CHANGE_CONTROL_NOT_APPROVED')) {
      throw new AppError(409, 'CHANGE_CONTROL_NOT_APPROVED', 'Onaylanmamış değişiklik talebi uygulanamaz veya kapatılamaz.');
    }
    if (pgErr.code === '23505') {
      if (pgErr.constraint === 'uq_quality_events_lab_source_key' || msg.includes('uq_quality_events_lab_source_key')) {
        throw new AppError(409, 'DUPLICATE_SOURCE_QUALITY_EVENT', 'Bu kaynak olay için zaten bir kalite kaydı oluşturulmuş.');
      }
      throw new AppError(409, 'QUALITY_CODE_CONFLICT', 'Bu laboratuvarda aynı kalite kaydı kodu zaten mevcut.');
    }
    if (pgErr.code === '23503') {
      throw new AppError(400, 'INVALID_REFERENCE', 'İlişkilendirilen proje, numune, deney veya kayıt bu laboratuvarda bulunamadı.');
    }
  }
  throw err;
}

async function verifyProjectWriteAccess(client: PoolClient, projectId: string | null | undefined, labId: string): Promise<void> {
  if (!projectId) return;
  const res = await client.query<{ can_write: boolean }>(
    `SELECT public.app_can_write_project_in_current_lab($1::uuid, $2::uuid) AS can_write`,
    [projectId, labId]
  );
  if (!res.rows[0]?.can_write) {
    throw new AppError(403, 'PROJECT_ACCESS_DENIED', 'Seçilen projeye kalite kaydı bağlama yetkiniz bulunmuyor.');
  }
}

async function createNotification(
  client: PoolClient,
  input: {
    labId: string;
    recipientUserId: string;
    notificationType: string;
    title: string;
    message: string;
    entityType?: string | null;
    entityId?: string | null;
    severity?: 'info' | 'warning' | 'high' | 'critical';
  }
): Promise<void> {
  await client.query(
    `INSERT INTO public.quality_notifications (
       lab_id, recipient_user_id, notification_type, title, message, entity_type, entity_id, severity
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.labId,
      input.recipientUserId,
      input.notificationType,
      input.title,
      input.message,
      input.entityType ?? null,
      input.entityId ?? null,
      input.severity ?? 'info',
    ]
  );
}

const EVENT_SELECT_FIELDS = `
  qe.id,
  qe.lab_id AS "labId",
  qe.event_code AS "eventCode",
  qe.project_id AS "projectId",
  p.code AS "projectCode",
  qe.event_type AS "eventType",
  qe.title,
  qe.description,
  qe.detected_at::text AS "detectedAt",
  qe.occurred_at::text AS "occurredAt",
  qe.reported_by_user_id AS "reportedByUserId",
  rep.full_name AS "reportedByName",
  qe.responsible_user_id AS "responsibleUserId",
  resp.full_name AS "responsibleUserName",
  qe.sample_id AS "sampleId",
  s.sample_code AS "sampleCode",
  qe.experiment_id AS "experimentId",
  e.experiment_code AS "experimentCode",
  qe.eln_entry_id AS "elnEntryId",
  eln.entry_code AS "elnEntryCode",
  qe.equipment_id AS "equipmentId",
  eq.equipment_code AS "equipmentCode",
  qe.inventory_lot_id AS "inventoryLotId",
  il.lot_number AS "inventoryLotCode",
  qe.plant_material_id AS "plantMaterialId",
  NULL::text AS "plantMaterialCode",
  qe.culture_id AS "cultureId",
  NULL::text AS "cultureCode",
  qe.dataset_id AS "datasetId",
  sd.dataset_code AS "datasetCode",
  qe.analysis_id AS "analysisId",
  qe.source_module AS "sourceModule",
  qe.source_record_type AS "sourceRecordType",
  qe.source_record_id AS "sourceRecordId",
  qe.source_event_key AS "sourceEventKey",
  qe.event_source AS "eventSource",
  qe.impact_area AS "impactArea",
  qe.severity,
  qe.priority,
  qe.status,
  qe.initial_assessment AS "initialAssessment",
  qe.attachments,
  qe.closed_at::text AS "closedAt",
  qe.closed_by_user_id AS "closedByUserId",
  (SELECT qra.risk_score FROM public.quality_risk_assessments qra WHERE qra.quality_event_id = qe.id ORDER BY qra.assessed_at DESC LIMIT 1) AS "latestRiskScore",
  (SELECT qra.risk_level FROM public.quality_risk_assessments qra WHERE qra.quality_event_id = qe.id ORDER BY qra.assessed_at DESC LIMIT 1) AS "latestRiskLevel",
  qe.created_at::text AS "createdAt",
  qe.updated_at::text AS "updatedAt"
`;

async function fetchQualityEventById(client: PoolClient, labId: string, eventId: string): Promise<QualityEventItem> {
  const res = await client.query<QualityEventItem>(
    `SELECT ${EVENT_SELECT_FIELDS}
     FROM public.quality_events qe
     JOIN public.users rep ON rep.id = qe.reported_by_user_id
     LEFT JOIN public.users resp ON resp.id = qe.responsible_user_id
     LEFT JOIN public.projects p ON p.id = qe.project_id
     LEFT JOIN public.samples s ON s.id = qe.sample_id
     LEFT JOIN public.experiments e ON e.id = qe.experiment_id
     LEFT JOIN public.eln_entries eln ON eln.id = qe.eln_entry_id
     LEFT JOIN public.equipment eq ON eq.id = qe.equipment_id
     LEFT JOIN public.inventory_lots il ON il.id = qe.inventory_lot_id
     LEFT JOIN public.scientific_datasets sd ON sd.id = qe.dataset_id
     WHERE qe.id = $1 AND qe.lab_id = $2`,
    [eventId, labId]
  );
  if (!res.rows[0]) {
    throw new AppError(404, 'QUALITY_EVENT_NOT_FOUND', 'Kalite olayı bulunamadı.');
  }
  await enrichQualityEventLabels(client, labId, res.rows);
  return res.rows[0];
}

// ============================================================================
// 1. Quality Events & Status Transitions
// ============================================================================

export async function listAuthorizedQualityEvents(
  pool: DbPool,
  actor: QualityActor,
  filters: {
    search?: string;
    eventType?: QualityEventType;
    status?: QualityEventStatus;
    severity?: QualitySeverity;
    projectId?: string;
    responsibleUserId?: string;
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<{ items: QualityEventItem[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const conds: string[] = ['qe.lab_id = $1'];
      const params: unknown[] = [actor.labId];

      if (filters.search) {
        params.push(`%${filters.search}%`);
        const i = params.length;
        conds.push(`(qe.event_code ILIKE $${i} OR qe.title ILIKE $${i} OR qe.description ILIKE $${i})`);
      }
      if (filters.eventType) { params.push(filters.eventType); conds.push(`qe.event_type = $${params.length}`); }
      if (filters.status) { params.push(filters.status); conds.push(`qe.status = $${params.length}`); }
      if (filters.severity) { params.push(filters.severity); conds.push(`qe.severity = $${params.length}`); }
      if (filters.projectId) { params.push(filters.projectId); conds.push(`qe.project_id = $${params.length}`); }
      if (filters.responsibleUserId) { params.push(filters.responsibleUserId); conds.push(`qe.responsible_user_id = $${params.length}`); }
      if (filters.dateFrom) { params.push(filters.dateFrom); conds.push(`qe.detected_at >= $${params.length}::date`); }
      if (filters.dateTo) { params.push(filters.dateTo); conds.push(`qe.detected_at < ($${params.length}::date + INTERVAL '1 day')`); }

      const where = conds.join(' AND ');
      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.quality_events qe WHERE ${where}`,
        params
      );

      params.push(pageSize, offset);
      const listRes = await client.query<QualityEventItem>(
        `SELECT ${EVENT_SELECT_FIELDS}
         FROM public.quality_events qe
         JOIN public.users rep ON rep.id = qe.reported_by_user_id
         LEFT JOIN public.users resp ON resp.id = qe.responsible_user_id
         LEFT JOIN public.projects p ON p.id = qe.project_id
         LEFT JOIN public.samples s ON s.id = qe.sample_id
         LEFT JOIN public.experiments e ON e.id = qe.experiment_id
         LEFT JOIN public.eln_entries eln ON eln.id = qe.eln_entry_id
         LEFT JOIN public.equipment eq ON eq.id = qe.equipment_id
         LEFT JOIN public.inventory_lots il ON il.id = qe.inventory_lot_id
         LEFT JOIN public.scientific_datasets sd ON sd.id = qe.dataset_id
         WHERE ${where}
         ORDER BY qe.detected_at DESC, qe.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      await enrichQualityEventLabels(client, actor.labId, listRes.rows);
      return { items: listRes.rows, total: countRes.rows[0]?.total ?? 0, page, pageSize };
    }
  );
}

export async function getAuthorizedQualityEventDetail(
  pool: DbPool,
  actor: QualityActor,
  eventId: string
): Promise<{
  event: QualityEventItem;
  statusHistory: QualityEventStatusHistoryItem[];
  riskAssessments: QualityRiskAssessmentItem[];
  rootCauseAnalyses: QualityRootCauseItem[];
  capaActions: QualityCapaItem[];
}> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const event = await fetchQualityEventById(client, actor.labId, eventId);
      const [histRes, riskRes, rcaRes, capaRes] = await Promise.all([
        client.query<QualityEventStatusHistoryItem>(
          `SELECT h.id, h.quality_event_id AS "qualityEventId", h.from_status AS "fromStatus",
                  h.to_status AS "toStatus", h.changed_by_user_id AS "changedByUserId",
                  u.full_name AS "changedByName", h.notes, h.changed_at::text AS "changedAt"
           FROM public.quality_event_status_history h
           JOIN public.users u ON u.id = h.changed_by_user_id
           WHERE h.lab_id = $1 AND h.quality_event_id = $2
           ORDER BY h.changed_at DESC`,
          [actor.labId, eventId]
        ),
        client.query<QualityRiskAssessmentItem>(
          `SELECT r.id, r.quality_event_id AS "qualityEventId", r.likelihood, r.impact, r.detectability,
                  r.risk_score AS "riskScore", r.risk_level AS "riskLevel", r.scoring_method AS "scoringMethod",
                  r.thresholds_snapshot AS "thresholdsSnapshot", r.rationale,
                  r.mitigation_recommendation AS "mitigationRecommendation",
                  r.reassessment_date::text AS "reassessmentDate",
                  r.residual_risk_score AS "residualRiskScore", r.residual_risk_level AS "residualRiskLevel",
                  r.assessed_by_user_id AS "assessedByUserId", u.full_name AS "assessedByName",
                  r.assessed_at::text AS "assessedAt"
           FROM public.quality_risk_assessments r
           JOIN public.users u ON u.id = r.assessed_by_user_id
           WHERE r.lab_id = $1 AND r.quality_event_id = $2
           ORDER BY r.assessed_at DESC`,
          [actor.labId, eventId]
        ),
        client.query<QualityRootCauseItem>(
          `SELECT r.id, r.quality_event_id AS "qualityEventId", r.method,
                  r.investigation_question AS "investigationQuestion", r.cause_effect_data AS "causeEffectData",
                  r.root_cause AS "rootCause", r.evidence_and_notes AS "evidenceAndNotes",
                  r.conclusion, r.status, r.completed_at::text AS "completedAt",
                  r.investigated_by_user_id AS "investigatedByUserId", u.full_name AS "investigatedByName",
                  r.investigated_at::text AS "investigatedAt"
           FROM public.quality_root_cause_analyses r
           JOIN public.users u ON u.id = r.investigated_by_user_id
           WHERE r.lab_id = $1 AND r.quality_event_id = $2
           ORDER BY r.investigated_at DESC`,
          [actor.labId, eventId]
        ),
        client.query<QualityCapaItem>(
          `SELECT c.id, c.capa_code AS "capaCode", c.quality_event_id AS "qualityEventId",
                  qe.event_code AS "qualityEventCode", c.action_type AS "actionType", c.description,
                  c.responsible_user_id AS "responsibleUserId", resp.full_name AS "responsibleUserName",
                  c.start_date::text AS "startDate", c.target_due_date::text AS "targetDueDate",
                  c.completed_at::text AS "completedAt", c.status,
                  c.completion_evidence AS "completionEvidence",
                  c.effectiveness_evaluation AS "effectivenessEvaluation",
                  c.verified_by_user_id AS "verifiedByUserId", ver.full_name AS "verifiedByName",
                  c.verified_at::text AS "verifiedAt", c.replaces_capa_id AS "replacesCapaId",
                  (c.status IN ('planned', 'in_progress') AND c.target_due_date < CURRENT_DATE) AS "isOverdue",
                  c.created_at::text AS "createdAt"
           FROM public.quality_capa_actions c
           JOIN public.quality_events qe ON qe.id = c.quality_event_id
           JOIN public.users resp ON resp.id = c.responsible_user_id
           LEFT JOIN public.users ver ON ver.id = c.verified_by_user_id
           WHERE c.lab_id = $1 AND c.quality_event_id = $2
           ORDER BY c.created_at DESC`,
          [actor.labId, eventId]
        ),
      ]);

      return {
        event,
        statusHistory: histRes.rows,
        riskAssessments: riskRes.rows,
        rootCauseAnalyses: rcaRes.rows,
        capaActions: capaRes.rows,
      };
    }
  );
}

export async function createAuthorizedQualityEvent(
  pool: DbPool,
  actor: QualityActor,
  input: {
    eventCode: string;
    projectId?: string | null;
    eventType: QualityEventType;
    title: string;
    description: string;
    occurredAt?: string | null;
    responsibleUserId?: string | null;
    sampleId?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    equipmentId?: string | null;
    inventoryLotId?: string | null;
    inventoryStockMovementId?: string | null;
    plantMaterialId?: string | null;
    cultureId?: string | null;
    datasetId?: string | null;
    analysisId?: string | null;
    sourceModule?: string | null;
    sourceRecordType?: string | null;
    sourceRecordId?: string | null;
    sourceEventKey?: string | null;
    eventSource?: string | null;
    impactArea?: string | null;
    severity?: QualitySeverity;
    priority?: QualityPriority;
    initialAssessment?: string | null;
    attachments?: Array<{ name: string; reference: string }>;
  }
): Promise<QualityEventItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await verifyProjectWriteAccess(client, input.projectId, actor.labId);
        await assertEffectivePermission(client, {
          labId: actor.labId,
          permissionKey: 'quality.create',
          projectId: input.projectId ?? null,
        });
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.quality_events (
             lab_id, event_code, project_id, event_type, title, description, occurred_at,
             reported_by_user_id, responsible_user_id, sample_id, experiment_id, eln_entry_id,
             equipment_id, inventory_lot_id, inventory_stock_movement_id, plant_material_id,
             culture_id, dataset_id, analysis_id, source_module, source_record_type,
             source_record_id, source_event_key, event_source, impact_area, severity,
             priority, status, initial_assessment, attachments
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12,
             $13, $14, $15, $16,
             $17, $18, $19, $20, $21,
             $22, $23, $24, $25, $26,
             $27, 'open', $28, $29::jsonb
           ) RETURNING id`,
          [
            actor.labId,
            input.eventCode.trim(),
            input.projectId || null,
            input.eventType,
            input.title.trim(),
            input.description.trim(),
            input.occurredAt || null,
            actor.userId,
            input.responsibleUserId || null,
            input.sampleId || null,
            input.experimentId || null,
            input.elnEntryId || null,
            input.equipmentId || null,
            input.inventoryLotId || null,
            input.inventoryStockMovementId || null,
            input.plantMaterialId || null,
            input.cultureId || null,
            input.datasetId || null,
            input.analysisId || null,
            input.sourceModule || null,
            input.sourceRecordType || null,
            input.sourceRecordId || null,
            input.sourceEventKey || null,
            input.eventSource || null,
            input.impactArea || null,
            input.severity ?? 'medium',
            input.priority ?? 'medium',
            input.initialAssessment || null,
            JSON.stringify(input.attachments ?? []),
          ]
        );
        const eventId = ins.rows[0]!.id;

        await client.query(
          `INSERT INTO public.quality_event_status_history (
             lab_id, quality_event_id, from_status, to_status, changed_by_user_id, notes
           ) VALUES ($1, $2, NULL, 'open', $3, 'Kalite olayı oluşturuldu')`,
          [actor.labId, eventId, actor.userId]
        );

        if (input.responsibleUserId) {
          await createNotification(client, {
            labId: actor.labId,
            recipientUserId: input.responsibleUserId,
            notificationType: 'quality_event_assigned',
            title: `Yeni Kalite Olayı Atandı: ${input.eventCode.trim()}`,
            message: input.title.trim(),
            entityType: 'quality_event',
            entityId: eventId,
            severity: input.severity === 'critical' || input.severity === 'high' ? input.severity : 'warning',
          });
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_event.created',
          entityType: 'quality_event',
          entityId: eventId,
          ipAddress: actor.ipAddress,
          metadata: { eventCode: input.eventCode.trim(), eventType: input.eventType, severity: input.severity ?? 'medium' },
        });

        return fetchQualityEventById(client, actor.labId, eventId);
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

const VALID_EVENT_TRANSITIONS: Record<QualityEventStatus, QualityEventStatus[]> = {
  open: ['under_review', 'investigation', 'rejected'],
  under_review: ['investigation', 'action_required', 'rejected', 'closed'],
  investigation: ['action_required', 'verification', 'rejected'],
  action_required: ['verification', 'investigation'],
  verification: ['closed', 'action_required', 'investigation'],
  closed: [],
  rejected: [],
};

export async function transitionAuthorizedQualityEventStatus(
  pool: DbPool,
  actor: QualityActor,
  eventId: string,
  input: { toStatus: QualityEventStatus; notes?: string | null; responsibleUserId?: string | null }
): Promise<QualityEventItem> {
  assertCanWriteQuality(actor.role);
  if (input.toStatus === 'closed' || input.toStatus === 'rejected') {
    assertCanApproveQuality(actor.role);
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const curRes = await client.query<{
          id: string;
          status: QualityEventStatus;
          event_code: string;
          project_id: string | null;
          activity_id: string | null;
        }>(
          `SELECT id, status, event_code, project_id, activity_id FROM public.quality_events WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
          [eventId, actor.labId]
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new AppError(404, 'QUALITY_EVENT_NOT_FOUND', 'Kalite olayı bulunamadı.');
        }

        if (input.toStatus === 'closed') {
          await assertEffectivePermission(client, {
            labId: actor.labId,
            permissionKey: 'quality.close',
            projectId: cur.project_id,
            activityId: cur.activity_id,
          });
        } else if (input.toStatus === 'under_review' || input.toStatus === 'rejected') {
          await assertEffectivePermission(client, {
            labId: actor.labId,
            permissionKey: 'quality.review',
            projectId: cur.project_id,
            activityId: cur.activity_id,
          });
        }

        const allowed = VALID_EVENT_TRANSITIONS[cur.status] ?? [];
        const isAdminReopen =
          actor.role === 'lab_admin' &&
          (cur.status === 'closed' || cur.status === 'rejected') &&
          input.toStatus === 'open';
        if (!allowed.includes(input.toStatus) && !isAdminReopen) {
          throw new AppError(
            409,
            'INVALID_QUALITY_EVENT_TRANSITION',
            `${cur.status} durumundan ${input.toStatus} durumuna geçiş yapılamaz.`
          );
        }

        await client.query(
          `UPDATE public.quality_events
           SET status = $3::text,
               responsible_user_id = COALESCE($4::uuid, responsible_user_id),
               closed_at = CASE WHEN $3::text IN ('closed', 'rejected') THEN now() WHEN $3::text = 'open' THEN NULL ELSE closed_at END,
               closed_by_user_id = CASE WHEN $3::text IN ('closed', 'rejected') THEN $5::uuid WHEN $3::text = 'open' THEN NULL ELSE closed_by_user_id END,
               updated_at = now()
           WHERE id = $1 AND lab_id = $2`,
          [eventId, actor.labId, input.toStatus, input.responsibleUserId ?? null, actor.userId]
        );

        await client.query(
          `INSERT INTO public.quality_event_status_history (
             lab_id, quality_event_id, from_status, to_status, changed_by_user_id, notes
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [actor.labId, eventId, cur.status, input.toStatus, actor.userId, input.notes?.trim() || null]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_event.status_changed',
          entityType: 'quality_event',
          entityId: eventId,
          ipAddress: actor.ipAddress,
          metadata: { fromStatus: cur.status, toStatus: input.toStatus },
        });

        return fetchQualityEventById(client, actor.labId, eventId);
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// 2. Risk Assessments
// ============================================================================

export async function createAuthorizedRiskAssessment(
  pool: DbPool,
  actor: QualityActor,
  eventId: string,
  input: {
    likelihood: number;
    impact: number;
    detectability: number;
    rationale?: string | null;
    mitigationRecommendation?: string | null;
    reassessmentDate?: string | null;
    residualLikelihood?: number | null;
    residualImpact?: number | null;
    residualDetectability?: number | null;
  }
): Promise<QualityRiskAssessmentItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await fetchQualityEventById(client, actor.labId, eventId);
        const computed = computeRiskScoreAndLevel(input.likelihood, input.impact, input.detectability);
        const residual =
          input.residualLikelihood && input.residualImpact && input.residualDetectability
            ? computeRiskScoreAndLevel(input.residualLikelihood, input.residualImpact, input.residualDetectability)
            : null;

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.quality_risk_assessments (
             lab_id, quality_event_id, likelihood, impact, detectability, risk_score, risk_level,
             scoring_method, thresholds_snapshot, rationale, mitigation_recommendation,
             reassessment_date, residual_risk_score, residual_risk_level, assessed_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15)
           RETURNING id`,
          [
            actor.labId,
            eventId,
            input.likelihood,
            input.impact,
            input.detectability,
            computed.riskScore,
            computed.riskLevel,
            computed.config.scoringMethod,
            JSON.stringify(computed.config.thresholds),
            input.rationale?.trim() || null,
            input.mitigationRecommendation?.trim() || null,
            input.reassessmentDate || null,
            residual?.riskScore ?? null,
            residual?.riskLevel ?? null,
            actor.userId,
          ]
        );

        const rowRes = await client.query<QualityRiskAssessmentItem>(
          `SELECT r.id, r.quality_event_id AS "qualityEventId", r.likelihood, r.impact, r.detectability,
                  r.risk_score AS "riskScore", r.risk_level AS "riskLevel", r.scoring_method AS "scoringMethod",
                  r.thresholds_snapshot AS "thresholdsSnapshot", r.rationale,
                  r.mitigation_recommendation AS "mitigationRecommendation",
                  r.reassessment_date::text AS "reassessmentDate",
                  r.residual_risk_score AS "residualRiskScore", r.residual_risk_level AS "residualRiskLevel",
                  r.assessed_by_user_id AS "assessedByUserId", u.full_name AS "assessedByName",
                  r.assessed_at::text AS "assessedAt"
           FROM public.quality_risk_assessments r
           JOIN public.users u ON u.id = r.assessed_by_user_id
           WHERE r.id = $1`,
          [ins.rows[0]!.id]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_risk_assessment.created',
          entityType: 'quality_event',
          entityId: eventId,
          ipAddress: actor.ipAddress,
          metadata: { riskScore: computed.riskScore, riskLevel: computed.riskLevel },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// 3. Root Cause Analyses
// ============================================================================

export async function createAuthorizedRootCauseAnalysis(
  pool: DbPool,
  actor: QualityActor,
  eventId: string,
  input: {
    method: RootCauseMethod;
    investigationQuestion: string;
    causeEffectData?: Record<string, unknown>;
    rootCause?: string | null;
    evidenceAndNotes?: string | null;
    conclusion?: string | null;
    completeImmediately?: boolean;
  }
): Promise<QualityRootCauseItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await fetchQualityEventById(client, actor.labId, eventId);
        const status = input.completeImmediately ? 'completed' : 'in_progress';
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.quality_root_cause_analyses (
             lab_id, quality_event_id, method, investigation_question, cause_effect_data,
             root_cause, evidence_and_notes, conclusion, status, completed_at, investigated_by_user_id
           ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::text, CASE WHEN $9::text = 'completed' THEN now() ELSE NULL END, $10)
           RETURNING id`,
          [
            actor.labId,
            eventId,
            input.method,
            input.investigationQuestion.trim(),
            JSON.stringify(input.causeEffectData ?? {}),
            input.rootCause?.trim() || null,
            input.evidenceAndNotes?.trim() || null,
            input.conclusion?.trim() || null,
            status,
            actor.userId,
          ]
        );
        const rowRes = await client.query<QualityRootCauseItem>(
          `SELECT r.id, r.quality_event_id AS "qualityEventId", r.method,
                  r.investigation_question AS "investigationQuestion", r.cause_effect_data AS "causeEffectData",
                  r.root_cause AS "rootCause", r.evidence_and_notes AS "evidenceAndNotes",
                  r.conclusion, r.status, r.completed_at::text AS "completedAt",
                  r.investigated_by_user_id AS "investigatedByUserId", u.full_name AS "investigatedByName",
                  r.investigated_at::text AS "investigatedAt"
           FROM public.quality_root_cause_analyses r
           JOIN public.users u ON u.id = r.investigated_by_user_id
           WHERE r.id = $1`,
          [ins.rows[0]!.id]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_rca.created',
          entityType: 'quality_event',
          entityId: eventId,
          ipAddress: actor.ipAddress,
          metadata: { method: input.method, status },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// 4. CAPA (Corrective and Preventive Actions)
// ============================================================================

export async function listAuthorizedCapas(
  pool: DbPool,
  actor: QualityActor,
  filters: { status?: CapaStatus; overdueOnly?: boolean; page?: number; pageSize?: number }
): Promise<{ items: QualityCapaItem[]; total: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const conds: string[] = ['c.lab_id = $1'];
      const params: unknown[] = [actor.labId];
      if (filters.status) { params.push(filters.status); conds.push(`c.status = $${params.length}`); }
      if (filters.overdueOnly) { conds.push(`c.status IN ('planned', 'in_progress') AND c.target_due_date < CURRENT_DATE`); }
      const where = conds.join(' AND ');
      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.quality_capa_actions c WHERE ${where}`,
        params
      );
      params.push(pageSize, offset);
      const listRes = await client.query<QualityCapaItem>(
        `SELECT c.id, c.capa_code AS "capaCode", c.quality_event_id AS "qualityEventId",
                qe.event_code AS "qualityEventCode", c.action_type AS "actionType", c.description,
                c.responsible_user_id AS "responsibleUserId", resp.full_name AS "responsibleUserName",
                c.start_date::text AS "startDate", c.target_due_date::text AS "targetDueDate",
                c.completed_at::text AS "completedAt", c.status,
                c.completion_evidence AS "completionEvidence",
                c.effectiveness_evaluation AS "effectivenessEvaluation",
                c.verified_by_user_id AS "verifiedByUserId", ver.full_name AS "verifiedByName",
                c.verified_at::text AS "verifiedAt", c.replaces_capa_id AS "replacesCapaId",
                (c.status IN ('planned', 'in_progress') AND c.target_due_date < CURRENT_DATE) AS "isOverdue",
                c.created_at::text AS "createdAt"
         FROM public.quality_capa_actions c
         JOIN public.quality_events qe ON qe.id = c.quality_event_id
         JOIN public.users resp ON resp.id = c.responsible_user_id
         LEFT JOIN public.users ver ON ver.id = c.verified_by_user_id
         WHERE ${where}
         ORDER BY c.target_due_date ASC, c.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return { items: listRes.rows, total: countRes.rows[0]?.total ?? 0 };
    }
  );
}

export async function createAuthorizedCapaAction(
  pool: DbPool,
  actor: QualityActor,
  eventId: string,
  input: {
    capaCode: string;
    actionType: CapaActionType;
    description: string;
    responsibleUserId?: string;
    startDate?: string;
    targetDueDate: string;
    replacesCapaId?: string | null;
  }
): Promise<QualityCapaItem> {
  assertCanWriteQuality(actor.role);
  const responsibleId = input.responsibleUserId ?? actor.userId;
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await fetchQualityEventById(client, actor.labId, eventId);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.quality_capa_actions (
             lab_id, capa_code, quality_event_id, action_type, description, responsible_user_id,
             start_date, target_due_date, status, replaces_capa_id, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::date, CURRENT_DATE), $8::date, 'planned', $9, $10)
           RETURNING id`,
          [
            actor.labId,
            input.capaCode.trim(),
            eventId,
            input.actionType,
            input.description.trim(),
            responsibleId,
            input.startDate || null,
            input.targetDueDate,
            input.replacesCapaId || null,
            actor.userId,
          ]
        );
        const capaId = ins.rows[0]!.id;
        await client.query(
          `INSERT INTO public.quality_capa_history (lab_id, capa_id, from_status, to_status, notes, changed_by_user_id)
           VALUES ($1, $2, NULL, 'planned', 'CAPA faaliyeti oluşturuldu', $3)`,
          [actor.labId, capaId, actor.userId]
        );
        await createNotification(client, {
          labId: actor.labId,
          recipientUserId: responsibleId,
          notificationType: 'capa_assigned',
          title: `Yeni CAPA Atandı: ${input.capaCode.trim()}`,
          message: `Hedef tarih: ${input.targetDueDate} — ${input.description.trim()}`,
          entityType: 'quality_capa',
          entityId: capaId,
          severity: 'warning',
        });
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_capa.created',
          entityType: 'quality_capa',
          entityId: capaId,
          ipAddress: actor.ipAddress,
          metadata: { qualityEventId: eventId, capaCode: input.capaCode.trim(), actionType: input.actionType },
        });
        const rowRes = await client.query<QualityCapaItem>(
          `SELECT c.id, c.capa_code AS "capaCode", c.quality_event_id AS "qualityEventId",
                  qe.event_code AS "qualityEventCode", c.action_type AS "actionType", c.description,
                  c.responsible_user_id AS "responsibleUserId", resp.full_name AS "responsibleUserName",
                  c.start_date::text AS "startDate", c.target_due_date::text AS "targetDueDate",
                  c.completed_at::text AS "completedAt", c.status,
                  c.completion_evidence AS "completionEvidence",
                  c.effectiveness_evaluation AS "effectivenessEvaluation",
                  c.verified_by_user_id AS "verifiedByUserId", ver.full_name AS "verifiedByName",
                  c.verified_at::text AS "verifiedAt", c.replaces_capa_id AS "replacesCapaId",
                  (c.status IN ('planned', 'in_progress') AND c.target_due_date < CURRENT_DATE) AS "isOverdue",
                  c.created_at::text AS "createdAt"
           FROM public.quality_capa_actions c
           JOIN public.quality_events qe ON qe.id = c.quality_event_id
           JOIN public.users resp ON resp.id = c.responsible_user_id
           LEFT JOIN public.users ver ON ver.id = c.verified_by_user_id
           WHERE c.id = $1`,
          [capaId]
        );
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function transitionAuthorizedCapaStatus(
  pool: DbPool,
  actor: QualityActor,
  capaId: string,
  input: {
    toStatus: CapaStatus;
    completionEvidence?: string | null;
    effectivenessEvaluation?: string | null;
    notes?: string | null;
  }
): Promise<QualityCapaItem> {
  assertCanWriteQuality(actor.role);
  if (input.toStatus === 'verified' || input.toStatus === 'ineffective') {
    assertCanApproveQuality(actor.role);
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const curRes = await client.query<{ id: string; status: CapaStatus }>(
        `SELECT id, status FROM public.quality_capa_actions WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [capaId, actor.labId]
      );
      const cur = curRes.rows[0];
      if (!cur) throw new AppError(404, 'CAPA_NOT_FOUND', 'CAPA kaydı bulunamadı.');
      if ((input.toStatus === 'verified' || input.toStatus === 'ineffective') && cur.status !== 'completed') {
        throw new AppError(409, 'CAPA_MUST_BE_COMPLETED_FIRST', 'Etkinlik doğrulaması yalnızca tamamlanmış CAPA için yapılabilir.');
      }

      await client.query(
        `UPDATE public.quality_capa_actions
         SET status = $3::text,
             completion_evidence = COALESCE($4::text, completion_evidence),
             effectiveness_evaluation = COALESCE($5::text, effectiveness_evaluation),
             completed_at = CASE WHEN $3::text = 'completed' THEN now() ELSE completed_at END,
             verified_by_user_id = CASE WHEN $3::text IN ('verified', 'ineffective') THEN $6::uuid ELSE verified_by_user_id END,
             verified_at = CASE WHEN $3::text IN ('verified', 'ineffective') THEN now() ELSE verified_at END,
             updated_at = now()
         WHERE id = $1 AND lab_id = $2`,
        [capaId, actor.labId, input.toStatus, input.completionEvidence ?? null, input.effectivenessEvaluation ?? null, actor.userId]
      );

      await client.query(
        `INSERT INTO public.quality_capa_history (lab_id, capa_id, from_status, to_status, notes, changed_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [actor.labId, capaId, cur.status, input.toStatus, input.notes?.trim() || null, actor.userId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: `quality_capa.${input.toStatus}`,
        entityType: 'quality_capa',
        entityId: capaId,
        ipAddress: actor.ipAddress,
        metadata: { fromStatus: cur.status, toStatus: input.toStatus },
      });

      const rowRes = await client.query<QualityCapaItem>(
        `SELECT c.id, c.capa_code AS "capaCode", c.quality_event_id AS "qualityEventId",
                qe.event_code AS "qualityEventCode", c.action_type AS "actionType", c.description,
                c.responsible_user_id AS "responsibleUserId", resp.full_name AS "responsibleUserName",
                c.start_date::text AS "startDate", c.target_due_date::text AS "targetDueDate",
                c.completed_at::text AS "completedAt", c.status,
                c.completion_evidence AS "completionEvidence",
                c.effectiveness_evaluation AS "effectivenessEvaluation",
                c.verified_by_user_id AS "verifiedByUserId", ver.full_name AS "verifiedByName",
                c.verified_at::text AS "verifiedAt", c.replaces_capa_id AS "replacesCapaId",
                (c.status IN ('planned', 'in_progress') AND c.target_due_date < CURRENT_DATE) AS "isOverdue",
                c.created_at::text AS "createdAt"
         FROM public.quality_capa_actions c
         JOIN public.quality_events qe ON qe.id = c.quality_event_id
         JOIN public.users resp ON resp.id = c.responsible_user_id
         LEFT JOIN public.users ver ON ver.id = c.verified_by_user_id
         WHERE c.id = $1`,
        [capaId]
      );
      return rowRes.rows[0]!;
    }
  );
}

// ============================================================================
// 5. Change Control
// ============================================================================

export async function listAuthorizedChangeControls(
  pool: DbPool,
  actor: QualityActor
): Promise<QualityChangeControlItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<QualityChangeControlItem>(
        `SELECT cc.id, cc.change_code AS "changeCode", cc.change_type AS "changeType", cc.title,
                cc.requested_by_user_id AS "requestedByUserId", req.full_name AS "requestedByName",
                cc.requested_at::text AS "requestedAt", cc.justification,
                cc.current_state AS "currentState", cc.proposed_state AS "proposedState",
                cc.impact_analysis AS "impactAnalysis", cc.risk_assessment_summary AS "riskAssessmentSummary",
                cc.project_id AS "projectId", p.code AS "projectCode", cc.affected_modules AS "affectedModules",
                cc.implementation_plan AS "implementationPlan", cc.implementation_date::text AS "implementationDate",
                cc.verification_result AS "verificationResult", cc.status,
                cc.approved_by_user_id AS "approvedByUserId", app.full_name AS "approvedByName",
                cc.approved_at::text AS "approvedAt", cc.verified_by_user_id AS "verifiedByUserId",
                cc.verified_at::text AS "verifiedAt", cc.closed_at::text AS "closedAt"
         FROM public.quality_change_controls cc
         JOIN public.users req ON req.id = cc.requested_by_user_id
         LEFT JOIN public.users app ON app.id = cc.approved_by_user_id
         LEFT JOIN public.projects p ON p.id = cc.project_id
         WHERE cc.lab_id = $1
         ORDER BY cc.requested_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedChangeControl(
  pool: DbPool,
  actor: QualityActor,
  input: {
    changeCode: string;
    changeType: ChangeControlType;
    title: string;
    justification: string;
    currentState: string;
    proposedState: string;
    impactAnalysis?: string | null;
    riskAssessmentSummary?: string | null;
    projectId?: string | null;
    affectedModules?: string[];
    implementationPlan?: string | null;
  }
): Promise<QualityChangeControlItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await verifyProjectWriteAccess(client, input.projectId, actor.labId);
        await assertEffectivePermission(client, {
          labId: actor.labId,
          permissionKey: 'quality.create',
          projectId: input.projectId ?? null,
        });
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.quality_change_controls (
             lab_id, change_code, change_type, title, requested_by_user_id, justification,
             current_state, proposed_state, impact_analysis, risk_assessment_summary,
             project_id, affected_modules, implementation_plan, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, 'draft')
           RETURNING id`,
          [
            actor.labId,
            input.changeCode.trim(),
            input.changeType,
            input.title.trim(),
            actor.userId,
            input.justification.trim(),
            input.currentState.trim(),
            input.proposedState.trim(),
            input.impactAnalysis?.trim() || null,
            input.riskAssessmentSummary?.trim() || null,
            input.projectId || null,
            JSON.stringify(input.affectedModules ?? []),
            input.implementationPlan?.trim() || null,
          ]
        );
        const ccId = ins.rows[0]!.id;
        await client.query(
          `INSERT INTO public.quality_change_control_history (lab_id, change_control_id, from_status, to_status, notes, changed_by_user_id)
           VALUES ($1, $2, NULL, 'draft', 'Değişiklik talebi oluşturuldu', $3)`,
          [actor.labId, ccId, actor.userId]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_change_control.created',
          entityType: 'quality_change_control',
          entityId: ccId,
          ipAddress: actor.ipAddress,
          metadata: { changeCode: input.changeCode.trim(), changeType: input.changeType },
        });
        const rowRes = await client.query<QualityChangeControlItem>(
          `SELECT cc.id, cc.change_code AS "changeCode", cc.change_type AS "changeType", cc.title,
                  cc.requested_by_user_id AS "requestedByUserId", req.full_name AS "requestedByName",
                  cc.requested_at::text AS "requestedAt", cc.justification,
                  cc.current_state AS "currentState", cc.proposed_state AS "proposedState",
                  cc.impact_analysis AS "impactAnalysis", cc.risk_assessment_summary AS "riskAssessmentSummary",
                  cc.project_id AS "projectId", p.code AS "projectCode", cc.affected_modules AS "affectedModules",
                  cc.implementation_plan AS "implementationPlan", cc.implementation_date::text AS "implementationDate",
                  cc.verification_result AS "verificationResult", cc.status,
                  cc.approved_by_user_id AS "approvedByUserId", app.full_name AS "approvedByName",
                  cc.approved_at::text AS "approvedAt", cc.verified_by_user_id AS "verifiedByUserId",
                  cc.verified_at::text AS "verifiedAt", cc.closed_at::text AS "closedAt"
           FROM public.quality_change_controls cc
           JOIN public.users req ON req.id = cc.requested_by_user_id
           LEFT JOIN public.users app ON app.id = cc.approved_by_user_id
           LEFT JOIN public.projects p ON p.id = cc.project_id
           WHERE cc.id = $1 AND cc.lab_id = $2`,
          [ccId, actor.labId]
        );
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function transitionAuthorizedChangeControlStatus(
  pool: DbPool,
  actor: QualityActor,
  ccId: string,
  input: {
    toStatus: ChangeControlStatus;
    verificationResult?: string | null;
    implementationDate?: string | null;
    notes?: string | null;
  }
): Promise<QualityChangeControlItem> {
  assertCanWriteQuality(actor.role);
  if (['approved', 'rejected', 'closed'].includes(input.toStatus)) {
    assertCanApproveQuality(actor.role);
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const curRes = await client.query<{ id: string; status: ChangeControlStatus }>(
          `SELECT id, status FROM public.quality_change_controls WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
          [ccId, actor.labId]
        );
        const cur = curRes.rows[0];
        if (!cur) throw new AppError(404, 'CHANGE_CONTROL_NOT_FOUND', 'Değişiklik talebi bulunamadı.');

        if (input.toStatus === 'closed') {
          await assertEffectivePermission(client, {
            labId: actor.labId,
            permissionKey: 'quality.close',
          });
        } else if (input.toStatus === 'approved' || input.toStatus === 'rejected') {
          await assertEffectivePermission(client, {
            labId: actor.labId,
            permissionKey: 'quality.review',
          });
        }

        await client.query(
          `UPDATE public.quality_change_controls
           SET status = $3::text,
               approved_by_user_id = CASE WHEN $3::text = 'approved' THEN $4::uuid ELSE approved_by_user_id END,
               approved_at = CASE WHEN $3::text = 'approved' THEN now() ELSE approved_at END,
               implementation_date = COALESCE($5::date, implementation_date),
               verification_result = COALESCE($6::text, verification_result),
               verified_by_user_id = CASE WHEN $3::text = 'closed' THEN $4::uuid ELSE verified_by_user_id END,
               verified_at = CASE WHEN $3::text = 'closed' THEN now() ELSE verified_at END,
               closed_at = CASE WHEN $3::text IN ('closed', 'rejected', 'cancelled') THEN now() ELSE closed_at END,
               updated_at = now()
           WHERE id = $1 AND lab_id = $2`,
          [ccId, actor.labId, input.toStatus, actor.userId, input.implementationDate ?? null, input.verificationResult ?? null]
        );
        await client.query(
          `INSERT INTO public.quality_change_control_history (lab_id, change_control_id, from_status, to_status, notes, changed_by_user_id)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [actor.labId, ccId, cur.status, input.toStatus, input.notes?.trim() || null, actor.userId]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: `quality_change_control.${input.toStatus}`,
          entityType: 'quality_change_control',
          entityId: ccId,
          ipAddress: actor.ipAddress,
          metadata: { fromStatus: cur.status, toStatus: input.toStatus },
        });
        const rowRes = await client.query<QualityChangeControlItem>(
          `SELECT cc.id, cc.change_code AS "changeCode", cc.change_type AS "changeType", cc.title,
                  cc.requested_by_user_id AS "requestedByUserId", req.full_name AS "requestedByName",
                  cc.requested_at::text AS "requestedAt", cc.justification,
                  cc.current_state AS "currentState", cc.proposed_state AS "proposedState",
                  cc.impact_analysis AS "impactAnalysis", cc.risk_assessment_summary AS "riskAssessmentSummary",
                  cc.project_id AS "projectId", p.code AS "projectCode", cc.affected_modules AS "affectedModules",
                  cc.implementation_plan AS "implementationPlan", cc.implementation_date::text AS "implementationDate",
                  cc.verification_result AS "verificationResult", cc.status,
                  cc.approved_by_user_id AS "approvedByUserId", app.full_name AS "approvedByName",
                  cc.approved_at::text AS "approvedAt", cc.verified_by_user_id AS "verifiedByUserId",
                  cc.verified_at::text AS "verifiedAt", cc.closed_at::text AS "closedAt"
           FROM public.quality_change_controls cc
           JOIN public.users req ON req.id = cc.requested_by_user_id
           LEFT JOIN public.users app ON app.id = cc.approved_by_user_id
           LEFT JOIN public.projects p ON p.id = cc.project_id
           WHERE cc.id = $1`,
          [ccId]
        );
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// 6. Internal Audits & Findings
// ============================================================================

export async function listAuthorizedInternalAudits(
  pool: DbPool,
  actor: QualityActor
): Promise<QualityInternalAuditItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<QualityInternalAuditItem>(
        `SELECT a.id, a.audit_code AS "auditCode", a.title, a.audit_type AS "auditType", a.scope,
                a.lead_auditor_id AS "leadAuditorId", u.full_name AS "leadAuditorName",
                a.planned_date::text AS "plannedDate", a.actual_date::text AS "actualDate",
                a.checklist, a.attachments, a.audit_result AS "auditResult",
                a.report_summary AS "reportSummary", a.status, a.completed_at::text AS "completedAt",
                (SELECT count(*)::int FROM public.quality_audit_findings f WHERE f.audit_id = a.id) AS "findingCount",
                a.created_at::text AS "createdAt"
         FROM public.quality_internal_audits a
         JOIN public.users u ON u.id = a.lead_auditor_id
         WHERE a.lab_id = $1
         ORDER BY a.planned_date DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedInternalAudit(
  pool: DbPool,
  actor: QualityActor,
  input: {
    auditCode: string;
    title: string;
    auditType: string;
    scope: string;
    leadAuditorId?: string;
    plannedDate: string;
    checklist?: Array<{ item: string; checked: boolean; note?: string }>;
  }
): Promise<QualityInternalAuditItem> {
  assertCanWriteQuality(actor.role);
  const auditorId = input.leadAuditorId ?? actor.userId;
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.quality_internal_audits (
             lab_id, audit_code, title, audit_type, scope, lead_auditor_id, planned_date, checklist, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::jsonb, $9)
           RETURNING id`,
          [
            actor.labId,
            input.auditCode.trim(),
            input.title.trim(),
            input.auditType.trim(),
            input.scope.trim(),
            auditorId,
            input.plannedDate,
            JSON.stringify(input.checklist ?? []),
            actor.userId,
          ]
        );
        await createNotification(client, {
          labId: actor.labId,
          recipientUserId: auditorId,
          notificationType: 'audit_planned',
          title: `İç Denetim Planlandı: ${input.auditCode.trim()}`,
          message: `${input.plannedDate} — ${input.title.trim()}`,
          entityType: 'quality_audit',
          entityId: ins.rows[0]!.id,
          severity: 'info',
        });
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_audit.created',
          entityType: 'quality_audit',
          entityId: ins.rows[0]!.id,
          ipAddress: actor.ipAddress,
          metadata: { auditCode: input.auditCode.trim() },
        });
        const rowRes = await client.query<QualityInternalAuditItem>(
          `SELECT a.id, a.audit_code AS "auditCode", a.title, a.audit_type AS "auditType", a.scope,
                  a.lead_auditor_id AS "leadAuditorId", u.full_name AS "leadAuditorName",
                  a.planned_date::text AS "plannedDate", a.actual_date::text AS "actualDate",
                  a.checklist, a.attachments, a.audit_result AS "auditResult",
                  a.report_summary AS "reportSummary", a.status, a.completed_at::text AS "completedAt",
                  (SELECT count(*)::int FROM public.quality_audit_findings f WHERE f.audit_id = a.id) AS "findingCount",
                  a.created_at::text AS "createdAt"
           FROM public.quality_internal_audits a
           JOIN public.users u ON u.id = a.lead_auditor_id
           WHERE a.id = $1 AND a.lab_id = $2`,
          [ins.rows[0]!.id, actor.labId]
        );
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function completeAuthorizedInternalAudit(
  pool: DbPool,
  actor: QualityActor,
  auditId: string,
  input: { auditResult: string; reportSummary: string; actualDate?: string }
): Promise<QualityInternalAuditItem> {
  assertCanApproveQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const upd = await client.query(
          `UPDATE public.quality_internal_audits
           SET status = 'completed',
               audit_result = $3,
               report_summary = $4,
               actual_date = COALESCE($5::date, CURRENT_DATE),
               completed_at = now(),
               completed_by_user_id = $6,
               updated_at = now()
           WHERE id = $1 AND lab_id = $2
           RETURNING id`,
          [auditId, actor.labId, input.auditResult.trim(), input.reportSummary.trim(), input.actualDate || null, actor.userId]
        );
        if (!upd.rows[0]) throw new AppError(404, 'AUDIT_NOT_FOUND', 'İç denetim kaydı bulunamadı.');
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'quality_audit.completed',
          entityType: 'quality_audit',
          entityId: auditId,
          ipAddress: actor.ipAddress,
          metadata: { auditResult: input.auditResult.trim() },
        });
        const res = await client.query<QualityInternalAuditItem>(
          `SELECT a.id, a.audit_code AS "auditCode", a.title, a.audit_type AS "auditType", a.scope,
                  a.lead_auditor_id AS "leadAuditorId", u.full_name AS "leadAuditorName",
                  a.planned_date::text AS "plannedDate", a.actual_date::text AS "actualDate",
                  a.checklist, a.attachments, a.audit_result AS "auditResult",
                  a.report_summary AS "reportSummary", a.status, a.completed_at::text AS "completedAt",
                  (SELECT count(*)::int FROM public.quality_audit_findings f WHERE f.audit_id = a.id) AS "findingCount",
                  a.created_at::text AS "createdAt"
           FROM public.quality_internal_audits a
           JOIN public.users u ON u.id = a.lead_auditor_id
           WHERE a.id = $1`,
          [auditId]
        );
        return res.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function createAuthorizedAuditFinding(
  pool: DbPool,
  actor: QualityActor,
  auditId: string,
  input: {
    findingCode: string;
    title: string;
    severity: AuditFindingSeverity;
    description: string;
    evidence?: string | null;
    followUpAction?: string | null;
    convertToQualityEvent?: boolean;
  }
): Promise<QualityAuditFindingItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const audRes = await client.query<{ status: string; audit_code: string }>(
          `SELECT status, audit_code FROM public.quality_internal_audits WHERE id = $1 AND lab_id = $2`,
          [auditId, actor.labId]
        );
        if (!audRes.rows[0]) throw new AppError(404, 'AUDIT_NOT_FOUND', 'İç denetim kaydı bulunamadı.');
        const isAddendum = audRes.rows[0].status === 'completed';

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.quality_audit_findings (
             lab_id, audit_id, finding_code, title, severity, description, evidence,
             follow_up_action, is_addendum, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id`,
          [
            actor.labId,
            auditId,
            input.findingCode.trim(),
            input.title.trim(),
            input.severity,
            input.description.trim(),
            input.evidence?.trim() || null,
            input.followUpAction?.trim() || null,
            isAddendum,
            actor.userId,
          ]
        );
        const findingId = ins.rows[0]!.id;

        if (input.convertToQualityEvent) {
          const qeIns = await client.query<{ id: string }>(
            `INSERT INTO public.quality_events (
               lab_id, event_code, event_type, title, description, reported_by_user_id,
               source_module, source_record_type, source_record_id, source_event_key,
               event_source, severity, status
             ) VALUES (
               $1, $2, 'nonconformity', $3, $4, $5,
               'internal_audit', 'quality_audit_finding', $6, $7,
               $8, $9, 'open'
             ) RETURNING id`,
            [
              actor.labId,
              `QE-${input.findingCode.trim()}`,
              input.title.trim(),
              input.description.trim(),
              actor.userId,
              findingId,
              `audit_finding:${findingId}`,
              `İç Denetim (${audRes.rows[0].audit_code})`,
              input.severity === 'critical' ? 'critical' : input.severity === 'major' ? 'high' : 'medium',
            ]
          );
          await client.query(
            `UPDATE public.quality_audit_findings SET linked_quality_event_id = $2 WHERE id = $1`,
            [findingId, qeIns.rows[0]!.id]
          );
        }

        const rowRes = await client.query<QualityAuditFindingItem>(
          `SELECT f.id, f.audit_id AS "auditId", f.finding_code AS "findingCode", f.title,
                  f.severity, f.description, f.evidence, f.linked_quality_event_id AS "linkedQualityEventId",
                  qe.event_code AS "linkedQualityEventCode", f.follow_up_action AS "followUpAction",
                  f.is_addendum AS "isAddendum", f.created_by_user_id AS "createdByUserId",
                  u.full_name AS "createdByName", f.created_at::text AS "createdAt"
           FROM public.quality_audit_findings f
           JOIN public.users u ON u.id = f.created_by_user_id
           LEFT JOIN public.quality_events qe ON qe.id = f.linked_quality_event_id
           WHERE f.id = $1`,
          [findingId]
        );
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function listAuthorizedAuditFindings(
  pool: DbPool,
  actor: QualityActor,
  auditId: string
): Promise<QualityAuditFindingItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<QualityAuditFindingItem>(
        `SELECT f.id, f.audit_id AS "auditId", f.finding_code AS "findingCode", f.title,
                f.severity, f.description, f.evidence, f.linked_quality_event_id AS "linkedQualityEventId",
                qe.event_code AS "linkedQualityEventCode", f.follow_up_action AS "followUpAction",
                f.is_addendum AS "isAddendum", f.created_by_user_id AS "createdByUserId",
                u.full_name AS "createdByName", f.created_at::text AS "createdAt"
         FROM public.quality_audit_findings f
         JOIN public.users u ON u.id = f.created_by_user_id
         LEFT JOIN public.quality_events qe ON qe.id = f.linked_quality_event_id
         WHERE f.lab_id = $1 AND f.audit_id = $2
         ORDER BY f.created_at ASC`,
        [actor.labId, auditId]
      );
      return res.rows;
    }
  );
}

// ============================================================================
// 7. Controlled Document Management (with Protocol Integration)
// ============================================================================

export async function listAuthorizedControlledDocuments(
  pool: DbPool,
  actor: QualityActor
): Promise<ControlledDocumentItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<ControlledDocumentItem>(
        `SELECT d.id, d.document_code AS "documentCode", d.title, d.document_type AS "documentType",
                d.current_version_number AS "currentVersionNumber", d.status,
                d.linked_protocol_id AS "linkedProtocolId", p.protocol_code AS "linkedProtocolCode",
                d.prepared_by_user_id AS "preparedByUserId", u.full_name AS "preparedByName",
                d.created_at::text AS "createdAt", d.updated_at::text AS "updatedAt"
         FROM public.controlled_documents d
         JOIN public.users u ON u.id = d.prepared_by_user_id
         LEFT JOIN public.protocols p ON p.id = d.linked_protocol_id
         WHERE d.lab_id = $1
         ORDER BY d.updated_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function getAuthorizedControlledDocumentVersions(
  pool: DbPool,
  actor: QualityActor,
  documentId: string
): Promise<ControlledDocumentVersionItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<ControlledDocumentVersionItem>(
        `SELECT v.id, v.document_id AS "documentId", v.version_number AS "versionNumber",
                v.title_snapshot AS "titleSnapshot", v.content_summary AS "contentSummary",
                v.file_reference AS "fileReference", v.change_description AS "changeDescription",
                v.status, v.prepared_by_user_id AS "preparedByUserId", prep.full_name AS "preparedByName",
                v.reviewed_by_user_id AS "reviewedByUserId", rev.full_name AS "reviewedByName",
                v.reviewed_at::text AS "reviewedAt",
                v.approved_by_user_id AS "approvedByUserId", app.full_name AS "approvedByName",
                v.approved_at::text AS "approvedAt",
                v.effective_date::text AS "effectiveDate", v.review_due_date::text AS "reviewDueDate",
                v.linked_protocol_version_id AS "linkedProtocolVersionId", v.created_at::text AS "createdAt"
         FROM public.controlled_document_versions v
         JOIN public.users prep ON prep.id = v.prepared_by_user_id
         LEFT JOIN public.users rev ON rev.id = v.reviewed_by_user_id
         LEFT JOIN public.users app ON app.id = v.approved_by_user_id
         WHERE v.lab_id = $1 AND v.document_id = $2
         ORDER BY v.version_number DESC`,
        [actor.labId, documentId]
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedControlledDocument(
  pool: DbPool,
  actor: QualityActor,
  input: {
    documentCode: string;
    title: string;
    documentType: ControlledDocumentType;
    contentSummary: string;
    fileReference?: string | null;
    changeDescription?: string | null;
    reviewDueDate?: string | null;
    linkedProtocolId?: string | null;
    linkedProtocolVersionId?: string | null;
  }
): Promise<{ document: ControlledDocumentItem; version: ControlledDocumentVersionItem }> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const docIns = await client.query<{ id: string }>(
          `INSERT INTO public.controlled_documents (
             lab_id, document_code, title, document_type, current_version_number, status,
             linked_protocol_id, prepared_by_user_id
           ) VALUES ($1, $2, $3, $4, 1, 'draft', $5, $6)
           RETURNING id`,
          [actor.labId, input.documentCode.trim(), input.title.trim(), input.documentType, input.linkedProtocolId || null, actor.userId]
        );
        const docId = docIns.rows[0]!.id;

        await client.query(
          `INSERT INTO public.controlled_document_versions (
             lab_id, document_id, version_number, title_snapshot, content_summary,
             file_reference, change_description, status, prepared_by_user_id,
             review_due_date, linked_protocol_version_id
           ) VALUES ($1, $2, 1, $3, $4, $5, $6, 'draft', $7, $8::date, $9)`,
          [
            actor.labId,
            docId,
            input.title.trim(),
            input.contentSummary.trim(),
            input.fileReference?.trim() || null,
            input.changeDescription?.trim() || 'İlk taslak sürüm',
            actor.userId,
            input.reviewDueDate || null,
            input.linkedProtocolVersionId || null,
          ]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'controlled_document.created',
          entityType: 'controlled_document',
          entityId: docId,
          ipAddress: actor.ipAddress,
          metadata: { documentCode: input.documentCode.trim(), documentType: input.documentType },
        });

        const docRowRes = await client.query<ControlledDocumentItem>(
          `SELECT d.id, d.document_code AS "documentCode", d.title, d.document_type AS "documentType",
                  d.current_version_number AS "currentVersionNumber", d.status,
                  d.linked_protocol_id AS "linkedProtocolId", p.protocol_code AS "linkedProtocolCode",
                  d.prepared_by_user_id AS "preparedByUserId", u.full_name AS "preparedByName",
                  d.created_at::text AS "createdAt", d.updated_at::text AS "updatedAt"
           FROM public.controlled_documents d
           JOIN public.users u ON u.id = d.prepared_by_user_id
           LEFT JOIN public.protocols p ON p.id = d.linked_protocol_id
           WHERE d.id = $1 AND d.lab_id = $2`,
          [docId, actor.labId]
        );
        const verRowRes = await client.query<ControlledDocumentVersionItem>(
          `SELECT v.id, v.document_id AS "documentId", v.version_number AS "versionNumber",
                  v.title_snapshot AS "titleSnapshot", v.content_summary AS "contentSummary",
                  v.file_reference AS "fileReference", v.change_description AS "changeDescription",
                  v.status, v.prepared_by_user_id AS "preparedByUserId", prep.full_name AS "preparedByName",
                  v.reviewed_by_user_id AS "reviewedByUserId", rev.full_name AS "reviewedByName",
                  v.reviewed_at::text AS "reviewedAt",
                  v.approved_by_user_id AS "approvedByUserId", app.full_name AS "approvedByName",
                  v.approved_at::text AS "approvedAt",
                  v.effective_date::text AS "effectiveDate", v.review_due_date::text AS "reviewDueDate",
                  v.linked_protocol_version_id AS "linkedProtocolVersionId", v.created_at::text AS "createdAt"
           FROM public.controlled_document_versions v
           JOIN public.users prep ON prep.id = v.prepared_by_user_id
           LEFT JOIN public.users rev ON rev.id = v.reviewed_by_user_id
           LEFT JOIN public.users app ON app.id = v.approved_by_user_id
           WHERE v.document_id = $1 AND v.lab_id = $2
           ORDER BY v.version_number DESC LIMIT 1`,
          [docId, actor.labId]
        );
        return { document: docRowRes.rows[0]!, version: verRowRes.rows[0]! };
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function createAuthorizedDocumentNewVersion(
  pool: DbPool,
  actor: QualityActor,
  documentId: string,
  input: {
    titleSnapshot?: string;
    contentSummary: string;
    fileReference?: string | null;
    changeDescription: string;
    reviewDueDate?: string | null;
    linkedProtocolVersionId?: string | null;
  }
): Promise<ControlledDocumentVersionItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const docRes = await client.query<{ id: string; title: string; current_version_number: number }>(
          `SELECT id, title, current_version_number FROM public.controlled_documents WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
          [documentId, actor.labId]
        );
        const doc = docRes.rows[0];
        if (!doc) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Kontrollü doküman bulunamadı.');

        const nextVer = doc.current_version_number + 1;
        const verIns = await client.query<{ id: string }>(
          `INSERT INTO public.controlled_document_versions (
             lab_id, document_id, version_number, title_snapshot, content_summary,
             file_reference, change_description, status, prepared_by_user_id,
             review_due_date, linked_protocol_version_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9::date, $10)
           RETURNING id`,
          [
            actor.labId,
            documentId,
            nextVer,
            input.titleSnapshot?.trim() || doc.title,
            input.contentSummary.trim(),
            input.fileReference?.trim() || null,
            input.changeDescription.trim(),
            actor.userId,
            input.reviewDueDate || null,
            input.linkedProtocolVersionId || null,
          ]
        );
        await client.query(
          `UPDATE public.controlled_documents
           SET current_version_number = $3, title = COALESCE($4, title), status = 'draft', updated_at = now()
           WHERE id = $1 AND lab_id = $2`,
          [documentId, actor.labId, nextVer, input.titleSnapshot?.trim() || null]
        );
        const verRowRes = await client.query<ControlledDocumentVersionItem>(
          `SELECT v.id, v.document_id AS "documentId", v.version_number AS "versionNumber",
                  v.title_snapshot AS "titleSnapshot", v.content_summary AS "contentSummary",
                  v.file_reference AS "fileReference", v.change_description AS "changeDescription",
                  v.status, v.prepared_by_user_id AS "preparedByUserId", prep.full_name AS "preparedByName",
                  v.reviewed_by_user_id AS "reviewedByUserId", rev.full_name AS "reviewedByName",
                  v.reviewed_at::text AS "reviewedAt",
                  v.approved_by_user_id AS "approvedByUserId", app.full_name AS "approvedByName",
                  v.approved_at::text AS "approvedAt",
                  v.effective_date::text AS "effectiveDate", v.review_due_date::text AS "reviewDueDate",
                  v.linked_protocol_version_id AS "linkedProtocolVersionId", v.created_at::text AS "createdAt"
           FROM public.controlled_document_versions v
           JOIN public.users prep ON prep.id = v.prepared_by_user_id
           LEFT JOIN public.users rev ON rev.id = v.reviewed_by_user_id
           LEFT JOIN public.users app ON app.id = v.approved_by_user_id
           WHERE v.id = $1 AND v.lab_id = $2`,
          [verIns.rows[0]!.id, actor.labId]
        );
        return verRowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function transitionAuthorizedDocumentVersionStatus(
  pool: DbPool,
  actor: QualityActor & { userEmail?: string; userFullName?: string },
  documentId: string,
  versionNumber: number,
  input: {
    toStatus: ControlledDocumentStatus;
    effectiveDate?: string | null;
    signature?: InlineSignatureInput | null;
  }
): Promise<ControlledDocumentVersionItem> {
  assertCanWriteQuality(actor.role);
  if (['approved', 'effective', 'obsolete', 'archived'].includes(input.toStatus)) {
    assertCanApproveQuality(actor.role);
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        if (input.toStatus === 'approved') {
          const verLookup = await client.query<{ id: string }>(
            `SELECT id FROM public.controlled_document_versions
             WHERE document_id = $1 AND version_number = $2 AND lab_id = $3
             FOR UPDATE`,
            [documentId, versionNumber, actor.labId]
          );
          if (!verLookup.rows[0]) {
            throw new AppError(404, 'DOCUMENT_VERSION_NOT_FOUND', 'Doküman sürümü bulunamadı.');
          }
          await enforceComplianceSignatureIfRequiredInTx(client, actor, {
            entityType: 'controlled_document_version',
            entityId: verLookup.rows[0].id,
            defaultMeaning: 'approved',
            inlineSignature: input.signature ?? null,
          });
        }

        const upd = await client.query<{ id: string }>(
          `UPDATE public.controlled_document_versions
           SET status = $4::text,
               reviewed_by_user_id = CASE WHEN $4::text = 'under_review' THEN $5::uuid ELSE reviewed_by_user_id END,
               reviewed_at = CASE WHEN $4::text = 'under_review' THEN now() ELSE reviewed_at END,
               approved_by_user_id = CASE WHEN $4::text = 'approved' THEN $5::uuid ELSE approved_by_user_id END,
               approved_at = CASE WHEN $4::text = 'approved' THEN now() ELSE approved_at END,
               effective_date = CASE WHEN $4::text = 'effective' THEN COALESCE($6::date, CURRENT_DATE) ELSE effective_date END
           WHERE document_id = $1 AND version_number = $2 AND lab_id = $3
           RETURNING id`,
          [documentId, versionNumber, actor.labId, input.toStatus, actor.userId, input.effectiveDate ?? null]
        );
        if (!upd.rows[0]) throw new AppError(404, 'DOCUMENT_VERSION_NOT_FOUND', 'Doküman sürümü bulunamadı.');

        await client.query(
          `UPDATE public.controlled_documents SET status = $3, updated_at = now() WHERE id = $1 AND lab_id = $2`,
          [documentId, actor.labId, input.toStatus]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: `controlled_document.${input.toStatus}`,
          entityType: 'controlled_document',
          entityId: documentId,
          ipAddress: actor.ipAddress,
          metadata: { versionNumber, toStatus: input.toStatus },
        });
        const verRowRes = await client.query<ControlledDocumentVersionItem>(
          `SELECT v.id, v.document_id AS "documentId", v.version_number AS "versionNumber",
                  v.title_snapshot AS "titleSnapshot", v.content_summary AS "contentSummary",
                  v.file_reference AS "fileReference", v.change_description AS "changeDescription",
                  v.status, v.prepared_by_user_id AS "preparedByUserId", prep.full_name AS "preparedByName",
                  v.reviewed_by_user_id AS "reviewedByUserId", rev.full_name AS "reviewedByName",
                  v.reviewed_at::text AS "reviewedAt",
                  v.approved_by_user_id AS "approvedByUserId", app.full_name AS "approvedByName",
                  v.approved_at::text AS "approvedAt",
                  v.effective_date::text AS "effectiveDate", v.review_due_date::text AS "reviewDueDate",
                  v.linked_protocol_version_id AS "linkedProtocolVersionId", v.created_at::text AS "createdAt"
           FROM public.controlled_document_versions v
           JOIN public.users prep ON prep.id = v.prepared_by_user_id
           LEFT JOIN public.users rev ON rev.id = v.reviewed_by_user_id
           LEFT JOIN public.users app ON app.id = v.approved_by_user_id
           WHERE v.document_id = $1 AND v.version_number = $2 AND v.lab_id = $3`,
          [documentId, versionNumber, actor.labId]
        );
        return verRowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// 8. Cross-Module Quality Suggestions, Dashboard, CSV Reports & Notifications
// ============================================================================

export async function listAuthorizedQualitySuggestions(
  pool: DbPool,
  actor: QualityActor,
  locale: SupportedLocale = DEFAULT_LOCALE
): Promise<QualitySuggestionItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const suggestions: QualitySuggestionItem[] = [];

      const eqRes = await client.query<{
        id: string;
        equipment_code: string;
        name: string;
        next_calibration_date: string;
      }>(
        `SELECT eq.id, eq.equipment_code, eq.name, latest_cal.next_calibration_date::text
         FROM public.equipment eq
         CROSS JOIN LATERAL (
           SELECT ecl.next_calibration_date
           FROM public.equipment_calibration_records ecl
           WHERE ecl.equipment_id = eq.id AND ecl.lab_id = eq.lab_id
           ORDER BY ecl.calibration_date DESC, ecl.created_at DESC
           LIMIT 1
         ) latest_cal
         WHERE eq.lab_id = $1
           AND eq.requires_calibration = true
           AND eq.is_archived = false
           AND latest_cal.next_calibration_date IS NOT NULL
           AND latest_cal.next_calibration_date < CURRENT_DATE
           AND NOT EXISTS (
             SELECT 1 FROM public.quality_events qe
             WHERE qe.lab_id = $1 AND qe.source_event_key = 'equipment_cal_overdue:' || eq.id::text
           )
         LIMIT 10`,
        [actor.labId]
      );

      const lotRes = await client.query<{
        id: string;
        lot_number: string;
        item_name: string;
        expiration_date: string;
      }>(
        `SELECT il.id, il.lot_number, ii.name AS item_name, il.expiration_date::text
         FROM public.inventory_lots il
         JOIN public.inventory_items ii ON ii.id = il.inventory_item_id
         WHERE il.lab_id = $1
           AND il.current_quantity > 0
           AND il.expiration_date IS NOT NULL
           AND il.expiration_date < CURRENT_DATE
           AND NOT EXISTS (
             SELECT 1 FROM public.quality_events qe
             WHERE qe.lab_id = $1 AND qe.source_event_key = 'inventory_lot_expired:' || il.id::text
           )
         LIMIT 10`,
        [actor.labId]
      );

      const disciplineSuggestions = await collectQualitySuggestions({
        client,
        labId: actor.labId,
      });

      for (const eq of eqRes.rows) {
        suggestions.push({
          sourceModule: 'equipment',
          sourceRecordType: 'equipment',
          sourceRecordId: eq.id,
          sourceEventKey: `equipment_cal_overdue:${eq.id}`,
          suggestedEventType: 'equipment_failure',
          suggestedSeverity: 'high',
          title:
            locale === 'en'
              ? `Overdue Calibration: ${eq.equipment_code} (${eq.name})`
              : `Gecikmiş Kalibrasyon: ${eq.equipment_code} (${eq.name})`,
          description:
            locale === 'en'
              ? `Equipment calibration due date (${eq.next_calibration_date}) has passed.`
              : `Cihazın kalibrasyon tarihi (${eq.next_calibration_date}) geçmiştir.`,
        });
      }
      for (const lot of lotRes.rows) {
        suggestions.push({
          sourceModule: 'inventory',
          sourceRecordType: 'inventory_lot',
          sourceRecordId: lot.id,
          sourceEventKey: `inventory_lot_expired:${lot.id}`,
          suggestedEventType: 'nonconformity',
          suggestedSeverity: 'medium',
          title:
            locale === 'en'
              ? `Expired Lot: ${lot.lot_number} (${lot.item_name})`
              : `Son Kullanma Tarihi Geçmiş Parti: ${lot.lot_number} (${lot.item_name})`,
          description:
            locale === 'en'
              ? `Inventory lot expiration date (${lot.expiration_date}) has passed.`
              : `Envanter partisinin son kullanma tarihi (${lot.expiration_date}) geçmiştir.`,
        });
      }
      for (const item of disciplineSuggestions) {
        suggestions.push({
          sourceModule: item.sourceModule,
          sourceRecordType: item.sourceRecordType,
          sourceRecordId: item.sourceRecordId,
          sourceEventKey: item.sourceEventKey,
          suggestedEventType: item.suggestedEventType as QualityEventType,
          suggestedSeverity: item.suggestedSeverity as QualitySeverity,
          title: item.title,
          description: item.description,
        });
      }

      return suggestions;
    }
  );
}

export async function getAuthorizedQualityDashboard(
  pool: DbPool,
  actor: QualityActor
): Promise<QualityDashboardSummary> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const [countsRes, byTypeRes, trendRes] = await Promise.all([
        client.query<{
          open_events: number;
          high_risk_events: number;
          overdue_capa: number;
          pending_cc: number;
          upcoming_doc_reviews: number;
          open_audits: number;
          total_capa: number;
          completed_capa: number;
          avg_closure_days: number | null;
        }>(
          `SELECT
             (SELECT count(*)::int FROM public.quality_events WHERE lab_id = $1 AND status NOT IN ('closed', 'rejected')) AS open_events,
             (SELECT count(*)::int FROM public.quality_events qe
              WHERE qe.lab_id = $1 AND qe.status NOT IN ('closed', 'rejected')
                AND (qe.severity IN ('high', 'critical')
                     OR EXISTS (SELECT 1 FROM public.quality_risk_assessments r WHERE r.quality_event_id = qe.id AND r.risk_level IN ('high', 'critical')))) AS high_risk_events,
             (SELECT count(*)::int FROM public.quality_capa_actions WHERE lab_id = $1 AND status IN ('planned', 'in_progress') AND target_due_date < CURRENT_DATE) AS overdue_capa,
             (SELECT count(*)::int FROM public.quality_change_controls WHERE lab_id = $1 AND status IN ('submitted', 'under_review')) AS pending_cc,
             (SELECT count(*)::int FROM public.controlled_document_versions WHERE lab_id = $1 AND status = 'effective' AND review_due_date IS NOT NULL AND review_due_date <= CURRENT_DATE + INTERVAL '30 days') AS upcoming_doc_reviews,
             (SELECT count(*)::int FROM public.quality_internal_audits WHERE lab_id = $1 AND status IN ('planned', 'in_progress')) AS open_audits,
             (SELECT count(*)::int FROM public.quality_capa_actions WHERE lab_id = $1 AND status <> 'cancelled') AS total_capa,
             (SELECT count(*)::int FROM public.quality_capa_actions WHERE lab_id = $1 AND status IN ('completed', 'verified')) AS completed_capa,
             (SELECT ROUND(AVG(EXTRACT(EPOCH FROM (closed_at - detected_at)) / 86400.0)::numeric, 2)::float8
              FROM public.quality_events WHERE lab_id = $1 AND status = 'closed' AND closed_at IS NOT NULL) AS avg_closure_days`,
          [actor.labId]
        ),
        client.query<{ eventType: string; count: number }>(
          `SELECT event_type AS "eventType", count(*)::int AS count
           FROM public.quality_events WHERE lab_id = $1
           GROUP BY event_type ORDER BY count DESC`,
          [actor.labId]
        ),
        client.query<{ month: string; count: number }>(
          `SELECT to_char(date_trunc('month', detected_at), 'YYYY-MM') AS month, count(*)::int AS count
           FROM public.quality_events WHERE lab_id = $1
           GROUP BY date_trunc('month', detected_at)
           ORDER BY date_trunc('month', detected_at) DESC
           LIMIT 12`,
          [actor.labId]
        ),
      ]);

      const c = countsRes.rows[0]!;
      const capaCompletionRatePercent = c.total_capa > 0 ? Math.round((c.completed_capa / c.total_capa) * 100) : 0;

      return {
        openEventsCount: c.open_events,
        highRiskEventsCount: c.high_risk_events,
        overdueCapaCount: c.overdue_capa,
        pendingChangeControlsCount: c.pending_cc,
        upcomingDocumentReviewsCount: c.upcoming_doc_reviews,
        openAuditsCount: c.open_audits,
        capaCompletionRatePercent,
        averageClosureDays: c.avg_closure_days,
        eventsByType: byTypeRes.rows,
        monthlyTrend: trendRes.rows,
      };
    }
  );
}

export async function exportAuthorizedQualityEventsCsv(
  pool: DbPool,
  actor: QualityActor,
  filters: {
    eventType?: QualityEventType;
    status?: QualityEventStatus;
    projectId?: string;
    dateFrom?: string;
    dateTo?: string;
  }
): Promise<{ fileName: string; csv: string; rowCount: number }> {
  const res = await listAuthorizedQualityEvents(pool, actor, { ...filters, page: 1, pageSize: 100 });
  const header = [
    'Olay Kodu',
    'Tür',
    'Başlık',
    'Şiddet',
    'Öncelik',
    'Durum',
    'Risk Puanı',
    'Risk Seviyesi',
    'Tespit Tarihi',
    'Kapanış Tarihi',
  ];
  const lines = [header.map((h) => sanitizeCsvCell(h, ',')).join(',')];
  for (const row of res.items) {
    lines.push(
      [
        row.eventCode,
        row.eventType,
        row.title,
        row.severity,
        row.priority,
        row.status,
        row.latestRiskScore ?? '',
        row.latestRiskLevel ?? '',
        row.detectedAt,
        row.closedAt ?? '',
      ]
        .map((c) => sanitizeCsvCell(c, ','))
        .join(',')
    );
  }

  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await client.query(
        `INSERT INTO public.quality_report_exports (lab_id, report_type, filters, row_count, exported_by_user_id)
         VALUES ($1, 'quality_events_csv', $2::jsonb, $3, $4)`,
        [actor.labId, JSON.stringify(filters), res.items.length, actor.userId]
      );
    }
  );

  return {
    fileName: `quality_events_${new Date().toISOString().slice(0, 10)}.csv`,
    csv: lines.join('\n'),
    rowCount: res.items.length,
  };
}

export async function listAuthorizedQualityNotifications(
  pool: DbPool,
  actor: QualityActor
): Promise<QualityNotificationItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<QualityNotificationItem>(
        `SELECT id, notification_type AS "notificationType", title, message,
                entity_type AS "entityType", entity_id AS "entityId", severity,
                is_read AS "isRead", read_at::text AS "readAt", created_at::text AS "createdAt"
         FROM public.quality_notifications
         WHERE lab_id = $1 AND recipient_user_id = $2
         ORDER BY is_read ASC, created_at DESC
         LIMIT 50`,
        [actor.labId, actor.userId]
      );
      return res.rows;
    }
  );
}

export async function markAuthorizedNotificationRead(
  pool: DbPool,
  actor: QualityActor,
  notificationId: string
): Promise<void> {
  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await client.query(
        `UPDATE public.quality_notifications
         SET is_read = true, read_at = now()
         WHERE id = $1 AND lab_id = $2 AND recipient_user_id = $3`,
        [notificationId, actor.labId, actor.userId]
      );
    }
  );
}

export async function updateAuthorizedQualityEvent(
  pool: DbPool,
  actor: QualityActor,
  eventId: string,
  input: {
    title?: string;
    description?: string;
    severity?: QualitySeverity;
    priority?: QualityPriority;
    sourceModule?: string;
    immediateContainmentAction?: string | null;
    targetClosureDate?: string | null;
  }
): Promise<QualityEventItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; event_code: string; status: QualityEventStatus }>(
        `SELECT id, event_code, status FROM public.quality_events WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [eventId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'QUALITY_EVENT_NOT_FOUND', 'Kalite olayı bulunamadı.');
      }
      if ((existing.status === 'closed' || existing.status === 'rejected') && actor.role !== 'lab_admin') {
        throw new AppError(
          403,
          'FORBIDDEN_QUALITY_EVENT_EDIT',
          'Kapatılmış veya reddedilmiş kalite olayını yalnızca laboratuvar yöneticisi (lab_admin) düzenleyebilir.'
        );
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      let idx = 1;
      if (input.title !== undefined) {
        sets.push(`title = $${idx++}`);
        values.push(input.title.trim());
      }
      if (input.description !== undefined) {
        sets.push(`description = $${idx++}`);
        values.push(input.description.trim());
      }
      if (input.severity !== undefined) {
        sets.push(`severity = $${idx++}`);
        values.push(input.severity);
      }
      if (input.priority !== undefined) {
        sets.push(`priority = $${idx++}`);
        values.push(input.priority);
      }
      if (input.sourceModule !== undefined) {
        sets.push(`source_module = $${idx++}`);
        values.push(input.sourceModule.trim());
      }
      if (input.immediateContainmentAction !== undefined) {
        sets.push(`immediate_containment_action = $${idx++}`);
        values.push(input.immediateContainmentAction?.trim() || null);
      }
      if (input.targetClosureDate !== undefined) {
        sets.push(`target_closure_date = $${idx++}`);
        values.push(input.targetClosureDate || null);
      }

      if (sets.length > 0) {
        sets.push(`updated_at = now()`);
        values.push(eventId, actor.labId);
        await client.query(
          `UPDATE public.quality_events SET ${sets.join(', ')} WHERE id = $${idx++} AND lab_id = $${idx++}`,
          values
        );
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.event.updated',
        entityType: 'quality_event',
        entityId: eventId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { eventCode: existing.event_code },
      });

      const detail = await getAuthorizedQualityEventDetail(pool, actor, eventId);
      return detail.event;
    }
  );
}

export async function deleteAuthorizedQualityEvent(
  pool: DbPool,
  actor: QualityActor,
  eventId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; eventCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_QUALITY_DELETE',
      'Kalite olayını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; event_code: string; title: string; status: string }>(
        `SELECT id, event_code, title, status FROM public.quality_events WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [eventId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'QUALITY_EVENT_NOT_FOUND', 'Silinecek kalite olayı bulunamadı.');
      }

      const depRes = await client.query<{
        capas: number;
        risk_assessments: number;
        root_causes: number;
        status_history: number;
        audit_findings: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.quality_capa_actions WHERE quality_event_id = $1 AND lab_id = $2) AS capas,
           (SELECT COUNT(*)::int FROM public.quality_risk_assessments WHERE quality_event_id = $1 AND lab_id = $2) AS risk_assessments,
           (SELECT COUNT(*)::int FROM public.quality_root_cause_analyses WHERE quality_event_id = $1 AND lab_id = $2) AS root_causes,
           (SELECT COUNT(*)::int FROM public.quality_event_status_history WHERE quality_event_id = $1 AND lab_id = $2) AS status_history,
           (SELECT COUNT(*)::int FROM public.quality_audit_findings WHERE linked_quality_event_id = $1 AND lab_id = $2) AS audit_findings`,
        [eventId, actor.labId]
      );
      const c = depRes.rows[0] ?? {
        capas: 0,
        risk_assessments: 0,
        root_causes: 0,
        status_history: 0,
        audit_findings: 0,
      };
      const dependencies: Record<string, number> = {};
      if (c.capas > 0) dependencies.capas = c.capas;
      if (c.risk_assessments > 0) dependencies.riskAssessments = c.risk_assessments;
      if (c.root_causes > 0) dependencies.rootCauses = c.root_causes;
      if (c.audit_findings > 0) dependencies.auditFindings = c.audit_findings;
      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !options?.force) {
        throw new AppError(
          409,
          'QUALITY_EVENT_HAS_DEPENDENCIES',
          `Bu kalite olayına bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}). Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: false,
          }
        );
      }

      await client.query(
        `UPDATE public.quality_audit_findings SET linked_quality_event_id = NULL WHERE linked_quality_event_id = $1 AND lab_id = $2`,
        [eventId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_capa_history
         WHERE lab_id = $2 AND capa_id IN (SELECT id FROM public.quality_capa_actions WHERE quality_event_id = $1 AND lab_id = $2)`,
        [eventId, actor.labId]
      );
      await client.query(
        `UPDATE public.quality_capa_actions SET replaces_capa_id = NULL
         WHERE lab_id = $2 AND replaces_capa_id IN (SELECT id FROM public.quality_capa_actions WHERE quality_event_id = $1 AND lab_id = $2)`,
        [eventId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_capa_actions WHERE quality_event_id = $1 AND lab_id = $2`,
        [eventId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_risk_assessments WHERE quality_event_id = $1 AND lab_id = $2`,
        [eventId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_root_cause_analyses WHERE quality_event_id = $1 AND lab_id = $2`,
        [eventId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_event_status_history WHERE quality_event_id = $1 AND lab_id = $2`,
        [eventId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_notifications WHERE entity_type = 'quality_event' AND entity_id = $1 AND lab_id = $2`,
        [eventId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_events WHERE id = $1 AND lab_id = $2`,
        [eventId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.event.deleted',
        entityType: 'quality_event',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          eventCode: existing.event_code,
          title: existing.title,
          force: Boolean(options?.force),
          cleanedDependencies: dependencies,
        },
      });

      return {
        deletedId: existing.id,
        eventCode: existing.event_code,
        cleanedDependencies: dependencies,
      };
    }
  );
}

export async function updateAuthorizedCapaAction(
  pool: DbPool,
  actor: QualityActor,
  capaId: string,
  input: {
    description?: string;
    targetDueDate?: string;
    actionType?: CapaActionType;
  }
): Promise<QualityCapaItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; capa_code: string; status: CapaStatus }>(
        `SELECT id, capa_code, status FROM public.quality_capa_actions WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [capaId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'CAPA_NOT_FOUND', 'CAPA kaydı bulunamadı.');
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      let idx = 1;
      if (input.description !== undefined) {
        sets.push(`description = $${idx++}`);
        values.push(input.description.trim());
      }
      if (input.targetDueDate !== undefined) {
        sets.push(`target_due_date = $${idx++}`);
        values.push(input.targetDueDate);
      }
      if (input.actionType !== undefined) {
        sets.push(`action_type = $${idx++}`);
        values.push(input.actionType);
      }
      if (sets.length > 0) {
        sets.push(`updated_at = now()`);
        values.push(capaId, actor.labId);
        await client.query(
          `UPDATE public.quality_capa_actions SET ${sets.join(', ')} WHERE id = $${idx++} AND lab_id = $${idx++}`,
          values
        );
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.capa.updated',
        entityType: 'quality_capa_action',
        entityId: capaId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { capaCode: existing.capa_code },
      });

      const res = await client.query<QualityCapaItem>(
        `SELECT c.id, c.quality_event_id AS "qualityEventId", e.event_code AS "eventCode",
                c.capa_code AS "capaCode", c.action_type AS "actionType", c.description,
                c.responsible_user_id AS "responsibleUserId", u.full_name AS "responsibleUserName",
                c.start_date::text AS "startDate", c.target_due_date::text AS "targetDueDate",
                c.completion_date::text AS "completionDate", c.status,
                c.completion_evidence AS "completionEvidence",
                c.effectiveness_evaluation AS "effectivenessEvaluation",
                c.verified_at::text AS "verifiedAt",
                (c.status IN ('planned', 'in_progress') AND c.target_due_date < CURRENT_DATE) AS "isOverdue",
                c.created_at::text AS "createdAt"
         FROM public.quality_capa_actions c
         JOIN public.quality_events e ON e.id = c.quality_event_id AND e.lab_id = c.lab_id
         JOIN public.users u ON u.id = c.responsible_user_id
         WHERE c.id = $1 AND c.lab_id = $2`,
        [capaId, actor.labId]
      );
      return res.rows[0]!;
    }
  );
}

export async function deleteAuthorizedCapaAction(
  pool: DbPool,
  actor: QualityActor,
  capaId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; capaCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_QUALITY_DELETE',
      'CAPA kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; capa_code: string }>(
        `SELECT id, capa_code FROM public.quality_capa_actions WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [capaId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'CAPA_NOT_FOUND', 'Silinecek CAPA kaydı bulunamadı.');
      }

      const depRes = await client.query<{ history: number; replacements: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.quality_capa_history WHERE capa_id = $1 AND lab_id = $2) AS history,
           (SELECT COUNT(*)::int FROM public.quality_capa_actions WHERE replaces_capa_id = $1 AND lab_id = $2) AS replacements`,
        [capaId, actor.labId]
      );
      const c = depRes.rows[0] ?? { history: 0, replacements: 0 };
      const dependencies: Record<string, number> = {};
      if (c.replacements > 0) dependencies.replacementCapas = c.replacements;
      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

      if (totalDependencies > 0 && !options?.force) {
        throw new AppError(
          409,
          'CAPA_HAS_DEPENDENCIES',
          `Bu CAPA kaydına bağlı ${totalDependencies} yerine geçen CAPA bulunuyor. Kalıcı silmek için zorunlu silmeyi (force=true) doğrulayın.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: false,
          }
        );
      }

      await client.query(
        `UPDATE public.quality_capa_actions SET replaces_capa_id = NULL WHERE replaces_capa_id = $1 AND lab_id = $2`,
        [capaId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_capa_history WHERE capa_id = $1 AND lab_id = $2`,
        [capaId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_capa_actions WHERE id = $1 AND lab_id = $2`,
        [capaId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.capa.deleted',
        entityType: 'quality_capa_action',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { capaCode: existing.capa_code, force: Boolean(options?.force) },
      });

      return { deletedId: existing.id, capaCode: existing.capa_code, cleanedDependencies: dependencies };
    }
  );
}

export async function updateAuthorizedControlledDocument(
  pool: DbPool,
  actor: QualityActor,
  documentId: string,
  input: {
    title?: string;
    documentType?: ControlledDocumentType;
    isActive?: boolean;
  }
): Promise<ControlledDocumentItem> {
  assertCanWriteQuality(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; document_code: string }>(
        `SELECT id, document_code FROM public.controlled_documents WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [documentId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'CONTROLLED_DOCUMENT_NOT_FOUND', 'Kontrollü doküman bulunamadı.');
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      let idx = 1;
      if (input.title !== undefined) {
        sets.push(`title = $${idx++}`);
        values.push(input.title.trim());
      }
      if (input.documentType !== undefined) {
        sets.push(`document_type = $${idx++}`);
        values.push(input.documentType);
      }
      if (input.isActive !== undefined) {
        sets.push(`is_active = $${idx++}`);
        values.push(input.isActive);
      }
      if (sets.length > 0) {
        sets.push(`updated_at = now()`);
        values.push(documentId, actor.labId);
        await client.query(
          `UPDATE public.controlled_documents SET ${sets.join(', ')} WHERE id = $${idx++} AND lab_id = $${idx++}`,
          values
        );
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.document.updated',
        entityType: 'controlled_document',
        entityId: documentId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { documentCode: existing.document_code },
      });

      const docs = await listAuthorizedControlledDocuments(pool, actor);
      return docs.find((d) => d.id === documentId)!;
    }
  );
}

export async function deleteAuthorizedControlledDocument(
  pool: DbPool,
  actor: QualityActor,
  documentId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; documentCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_QUALITY_DELETE',
      'Kontrollü dokümanı kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; document_code: string; title: string; is_active: boolean }>(
        `SELECT id, document_code, title, is_active FROM public.controlled_documents WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [documentId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'CONTROLLED_DOCUMENT_NOT_FOUND', 'Silinecek kontrollü doküman bulunamadı.');
      }

      const signedRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.controlled_document_versions v
         JOIN public.electronic_signatures es
           ON es.lab_id = v.lab_id
          AND es.entity_type = 'controlled_document_version'
          AND es.entity_id = v.id
         WHERE v.document_id = $1 AND v.lab_id = $2`,
        [documentId, actor.labId]
      );
      const signedCount = signedRes.rows[0]?.cnt ?? 0;
      if (signedCount > 0) {
        throw new AppError(
          409,
          'CONTROLLED_DOCUMENT_SIGNED_IMMUTABLE',
          'Bu kontrollü dokümanın kriptografik e-imzalı sürümü bulunduğu için kalıcı olarak silinemez. Bunun yerine dokümanı pasife/arşive alabilirsiniz.',
          {
            totalDependencies: signedCount,
            dependencies: { signedVersions: signedCount },
            canForceDelete: false,
            canArchive: existing.is_active,
            signed: true,
          }
        );
      }

      const verRes = await client.query<{ versions: number }>(
        `SELECT COUNT(*)::int AS versions FROM public.controlled_document_versions WHERE document_id = $1 AND lab_id = $2`,
        [documentId, actor.labId]
      );
      const versionCount = verRes.rows[0]?.versions ?? 0;
      const dependencies: Record<string, number> = {};
      if (versionCount > 0) dependencies.versions = versionCount;

      if (versionCount > 0 && !options?.force) {
        throw new AppError(
          409,
          'CONTROLLED_DOCUMENT_HAS_VERSIONS',
          `Bu dokümana bağlı ${versionCount} sürüm bulunuyor. Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın.`,
          {
            totalDependencies: versionCount,
            dependencies,
            canForceDelete: true,
            canArchive: existing.is_active,
          }
        );
      }

      await client.query(
        `DELETE FROM public.controlled_document_versions WHERE document_id = $1 AND lab_id = $2`,
        [documentId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.controlled_documents WHERE id = $1 AND lab_id = $2`,
        [documentId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.document.deleted',
        entityType: 'controlled_document',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          documentCode: existing.document_code,
          title: existing.title,
          force: Boolean(options?.force),
          cleanedDependencies: dependencies,
        },
      });

      return { deletedId: existing.id, documentCode: existing.document_code, cleanedDependencies: dependencies };
    }
  );
}

export async function deleteAuthorizedChangeControl(
  pool: DbPool,
  actor: QualityActor,
  changeControlId: string
): Promise<{ deletedId: string; changeCode: string }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_QUALITY_DELETE',
      'Değişiklik kontrol kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; change_code: string }>(
        `SELECT id, change_code FROM public.quality_change_controls WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [changeControlId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'CHANGE_CONTROL_NOT_FOUND', 'Silinecek değişiklik kontrol kaydı bulunamadı.');
      }
      await client.query(
        `DELETE FROM public.quality_change_control_history WHERE change_control_id = $1 AND lab_id = $2`,
        [changeControlId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_change_controls WHERE id = $1 AND lab_id = $2`,
        [changeControlId, actor.labId]
      );
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.change_control.deleted',
        entityType: 'quality_change_control',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { changeCode: existing.change_code },
      });
      return { deletedId: existing.id, changeCode: existing.change_code };
    }
  );
}

export async function deleteAuthorizedInternalAudit(
  pool: DbPool,
  actor: QualityActor,
  auditId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; auditCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_QUALITY_DELETE',
      'İç denetim kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; audit_code: string }>(
        `SELECT id, audit_code FROM public.quality_internal_audits WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [auditId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'AUDIT_NOT_FOUND', 'Silinecek iç denetim bulunamadı.');
      }
      const fRes = await client.query<{ findings: number }>(
        `SELECT COUNT(*)::int AS findings FROM public.quality_audit_findings WHERE audit_id = $1 AND lab_id = $2`,
        [auditId, actor.labId]
      );
      const findingsCount = fRes.rows[0]?.findings ?? 0;
      const dependencies: Record<string, number> = {};
      if (findingsCount > 0) dependencies.findings = findingsCount;
      if (findingsCount > 0 && !options?.force) {
        throw new AppError(
          409,
          'AUDIT_HAS_FINDINGS',
          `Bu iç denetime bağlı ${findingsCount} bulgu bulunuyor. Kalıcı silmek için zorunlu silmeyi (force=true) doğrulayın.`,
          {
            totalDependencies: findingsCount,
            dependencies,
            canForceDelete: true,
            canArchive: false,
          }
        );
      }
      await client.query(
        `DELETE FROM public.quality_audit_findings WHERE audit_id = $1 AND lab_id = $2`,
        [auditId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.quality_internal_audits WHERE id = $1 AND lab_id = $2`,
        [auditId, actor.labId]
      );
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'quality.audit.deleted',
        entityType: 'quality_internal_audit',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { auditCode: existing.audit_code, force: Boolean(options?.force) },
      });
      return { deletedId: existing.id, auditCode: existing.audit_code, cleanedDependencies: dependencies };
    }
  );
}

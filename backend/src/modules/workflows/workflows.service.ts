import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { assertEffectivePermission } from '../auth/permissions.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { downloadAuthorizedFile, uploadAuthorizedFile } from '../ops/files.service.js';
import {
  assertModuleWritable,
  collectProvenanceContributions,
  getWorkflowLinkEntityResolver,
  getWorkflowTemplate,
} from '../platform/discipline-integration.js';
import { buildDocxBuffer, buildPdfBuffer } from './report-generator.js';
import { DEFAULT_LOCALE, type SupportedLocale } from '../shared/locale.js';
import {
  type ExperimentObservation,
  type ObservationDataType,
  type ObservationValidityStatus,
  type ProvenanceChain,
  type ReportExportFormat,
  type ResearchWorkflow,
  type ResearchWorkflowHistoryItem,
  type ResearchWorkflowLink,
  type ResearchWorkflowStage,
  type ScientificReport,
  type ScientificReportVersion,
  type StageStatus,
  type WorkflowDetail,
  type WorkflowLinkEntityType,
  type WorkflowLinkRole,
  type WorkflowStageTemplate,
  type WorkflowStatus,
} from './workflows.types.js';

export type WorkflowActor = AdminActor;

function withWorkflowDb<T>(pool: DbPool, actor: WorkflowActor, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    fn
  );
}

function assertCanWrite(actor: WorkflowActor, actionLabel: string): void {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'FORBIDDEN_VIEWER_MUTATION', `İzleyici rolü ${actionLabel} işlemini gerçekleştiremez.`);
  }
}

const CORE_ENTITY_TABLE_MAP: Partial<Record<WorkflowLinkEntityType, { table: string; labelExpr: string }>> = {
  sample: { table: 'public.samples', labelExpr: 'sample_code' },
  experiment: { table: 'public.experiments', labelExpr: "experiment_code || ' — ' || title" },
  experiment_group: { table: 'public.experiment_groups', labelExpr: "group_code || ' — ' || name" },
  experiment_replicate: { table: 'public.experiment_replicates', labelExpr: 'replicate_code' },
  protocol_version: { table: 'public.protocol_versions', labelExpr: "'v' || version_number::text" },
  eln_entry: { table: 'public.eln_entries', labelExpr: "entry_code || ' — ' || title" },
  inventory_lot: { table: 'public.inventory_lots', labelExpr: 'lot_number' },
  equipment: { table: 'public.equipment', labelExpr: "equipment_code || ' — ' || name" },
  dataset: { table: 'public.scientific_datasets', labelExpr: "dataset_code || ' — ' || title" },
  dataset_revision: { table: 'public.dataset_revisions', labelExpr: "'Rev ' || revision_number::text" },
  analysis: { table: 'public.statistical_analyses', labelExpr: "analysis_code || ' — ' || title" },
  analysis_run: { table: 'public.analysis_runs', labelExpr: "'Run #' || run_number::text" },
  stored_file: { table: 'public.stored_files', labelExpr: 'original_filename' },
};

async function verifyLinkedEntityInLab(
  client: PoolClient,
  labId: string,
  entityType: WorkflowLinkEntityType,
  entityId: string
): Promise<string> {
  const coreSpec = CORE_ENTITY_TABLE_MAP[entityType];
  const registeredSpec = coreSpec ? null : getWorkflowLinkEntityResolver(entityType);
  const spec = coreSpec ?? registeredSpec;
  if (!spec) {
    throw new AppError(400, 'INVALID_ENTITY_TYPE', `Desteklenmeyen kayıt türü: ${entityType}`);
  }
  if (registeredSpec?.moduleKey) {
    await assertModuleWritable(client, labId, registeredSpec.moduleKey);
  }
  const res = await client.query<{ label: string }>(
    `SELECT (${spec.labelExpr})::text AS label
     FROM ${spec.table}
     WHERE id = $1 AND lab_id = $2`,
    [entityId, labId]
  );
  if (res.rowCount === 0) {
    throw new AppError(404, 'LINKED_ENTITY_NOT_FOUND', `Bağlanmak istenen ${entityType} kaydı bu laboratuvarda bulunamadı.`);
  }
  return res.rows[0]!.label;
}

export async function listWorkflows(
  pool: DbPool,
  actor: WorkflowActor,
  filters?: { projectId?: string; status?: WorkflowStatus }
): Promise<ResearchWorkflow[]> {
  return withWorkflowDb(pool, actor, async (client) => {
    const conditions = ['w.lab_id = $1'];
    const values: unknown[] = [actor.labId];
    if (filters?.projectId) {
      values.push(filters.projectId);
      conditions.push(`w.project_id = $${values.length}`);
    }
    if (filters?.status) {
      values.push(filters.status);
      conditions.push(`w.status = $${values.length}`);
    }
    const res = await client.query<ResearchWorkflow>(
      `SELECT w.id, w.lab_id AS "labId", w.project_id AS "projectId",
              p.code AS "projectCode", p.title AS "projectTitle",
              w.workflow_code AS "workflowCode", w.title, w.description,
              w.template_key AS "templateKey", w.status,
              w.enforce_stage_order AS "enforceStageOrder",
              w.lead_user_id AS "leadUserId", lu.full_name AS "leadUserName",
              w.created_by_user_id AS "createdByUserId",
              w.started_at::text AS "startedAt", w.target_end_date::text AS "targetEndDate",
              w.completed_at::text AS "completedAt", w.notes, w.version,
              (SELECT count(*)::int FROM public.research_workflow_stages s WHERE s.workflow_id = w.id) AS "totalStages",
              (SELECT count(*)::int FROM public.research_workflow_stages s WHERE s.workflow_id = w.id AND s.status = 'completed') AS "completedStages",
              w.created_at::text AS "createdAt", w.updated_at::text AS "updatedAt"
       FROM public.research_workflows w
       JOIN public.projects p ON p.id = w.project_id
       JOIN public.users lu ON lu.id = w.lead_user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY w.created_at DESC`,
      values
    );
    return res.rows;
  });
}

export async function createWorkflow(
  pool: DbPool,
  actor: WorkflowActor,
  input: {
    projectId: string;
    workflowCode: string;
    title: string;
    description?: string | null;
    templateKey?: string | null;
    enforceStageOrder?: boolean;
    leadUserId?: string;
    targetEndDate?: string | null;
    notes?: string | null;
    stages?: Array<{
      stageOrder: number;
      stageKey: string;
      title: string;
      description?: string | null;
      requiredRecordTypes?: WorkflowLinkEntityType[];
      completionCriteria?: string | null;
      responsibleUserId?: string | null;
    }>;
  }
): Promise<WorkflowDetail> {
  assertCanWrite(actor, 'iş akışı oluşturma');

  return withWorkflowDb(pool, actor, async (client) => {
    const projectRes = await client.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE id = $1 AND lab_id = $2`,
      [input.projectId, actor.labId]
    );
    if (projectRes.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proje bu laboratuvarda bulunamadı.');
    }

    const registeredTemplate =
      input.templateKey && input.templateKey !== 'custom'
        ? getWorkflowTemplate(input.templateKey)
        : undefined;

    if (input.templateKey && input.templateKey !== 'custom' && !registeredTemplate) {
      throw new AppError(400, 'UNKNOWN_WORKFLOW_TEMPLATE', `Tanımlı iş akışı şablonu bulunamadı: ${input.templateKey}`);
    }

    if (registeredTemplate?.moduleKey) {
      await assertModuleWritable(client, actor.labId, registeredTemplate.moduleKey);
    }

    const leadUserId = input.leadUserId ?? actor.userId;
    const wfRes = await client.query<{ id: string }>(
      `INSERT INTO public.research_workflows (
         lab_id, project_id, scope_type, workflow_code, title, description, template_key,
         status, enforce_stage_order, lead_user_id, created_by_user_id, target_end_date, notes
       ) VALUES ($1, $2, 'project', $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        actor.labId,
        input.projectId,
        input.workflowCode.trim(),
        input.title.trim(),
        input.description ?? null,
        input.templateKey ?? null,
        input.enforceStageOrder ?? true,
        leadUserId,
        actor.userId,
        input.targetEndDate ?? null,
        input.notes ?? null,
      ]
    );
    const workflowId = wfRes.rows[0]!.id;

    let stageTemplates: Array<WorkflowStageTemplate & { responsibleUserId?: string | null }> = [];
    if (registeredTemplate) {
      stageTemplates = registeredTemplate.stages;
    } else if (input.stages && input.stages.length > 0) {
      stageTemplates = input.stages.map((s) => ({
        stageOrder: s.stageOrder,
        stageKey: s.stageKey,
        title: s.title,
        description: s.description ?? '',
        requiredRecordTypes: s.requiredRecordTypes ?? [],
        completionCriteria: s.completionCriteria ?? '',
        responsibleUserId: s.responsibleUserId ?? null,
      }));
    } else {
      stageTemplates = [
        {
          stageOrder: 1,
          stageKey: 'initiation',
          title: '1. Çalışma Başlatma',
          description: 'Araştırma planı ve materyal hazırlığı.',
          requiredRecordTypes: ['experiment'],
          completionCriteria: 'Deney başlatıldı.',
        },
        {
          stageOrder: 2,
          stageKey: 'execution_and_observation',
          title: '2. Uygulama ve Gözlem',
          description: 'ELN kayıtları ve deney gözlemlerinin toplanması.',
          requiredRecordTypes: ['eln_entry', 'dataset'],
          completionCriteria: 'Gözlemler veri setine aktarıldı.',
        },
        {
          stageOrder: 3,
          stageKey: 'analysis_and_reporting',
          title: '3. İstatistiksel Analiz ve Raporlama',
          description: 'R analizi ve bilimsel rapor üretimi.',
          requiredRecordTypes: ['analysis', 'stored_file'],
          completionCriteria: 'Rapor üretildi.',
        },
      ];
    }

    for (const st of stageTemplates) {
      await client.query(
        `INSERT INTO public.research_workflow_stages (
           workflow_id, lab_id, stage_order, stage_key, title, description,
           required_record_types, completion_criteria, responsible_user_id, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')`,
        [
          workflowId,
          actor.labId,
          st.stageOrder,
          st.stageKey,
          st.title,
          st.description || null,
          st.requiredRecordTypes,
          st.completionCriteria || null,
          st.responsibleUserId ?? null,
        ]
      );
    }

    await client.query(
      `INSERT INTO public.research_workflow_history (
         workflow_id, lab_id, event_type, previous_status, new_status, actor_user_id, reason, metadata
       ) VALUES ($1, $2, 'workflow_created', NULL, 'active', $3, $4, $5::jsonb)`,
      [
        workflowId,
        actor.labId,
        actor.userId,
        'Araştırma iş akışı oluşturuldu',
        JSON.stringify({
          templateKey: input.templateKey ?? 'custom',
          moduleKey: registeredTemplate?.moduleKey ?? null,
          moduleVersion: registeredTemplate?.moduleVersion ?? null,
          stageCount: stageTemplates.length,
        }),
      ]
    );

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'research_workflow',
      entityId: workflowId,
      eventType: 'research_workflow.created',
      metadata: { workflowCode: input.workflowCode, title: input.title, stageCount: stageTemplates.length },
    });

    return getWorkflowDetailInTx(client, actor.labId, workflowId);
  });
}

async function getWorkflowDetailInTx(client: PoolClient, labId: string, workflowId: string): Promise<WorkflowDetail> {
  const wfRes = await client.query<ResearchWorkflow>(
    `SELECT w.id, w.lab_id AS "labId", w.project_id AS "projectId",
            p.code AS "projectCode", p.title AS "projectTitle",
            w.workflow_code AS "workflowCode", w.title, w.description,
            w.template_key AS "templateKey", w.status,
            w.enforce_stage_order AS "enforceStageOrder",
            w.lead_user_id AS "leadUserId", lu.full_name AS "leadUserName",
            w.created_by_user_id AS "createdByUserId",
            w.started_at::text AS "startedAt", w.target_end_date::text AS "targetEndDate",
            w.completed_at::text AS "completedAt", w.notes, w.version,
            (SELECT count(*)::int FROM public.research_workflow_stages s WHERE s.workflow_id = w.id) AS "totalStages",
            (SELECT count(*)::int FROM public.research_workflow_stages s WHERE s.workflow_id = w.id AND s.status = 'completed') AS "completedStages",
            w.created_at::text AS "createdAt", w.updated_at::text AS "updatedAt"
     FROM public.research_workflows w
     JOIN public.projects p ON p.id = w.project_id
     JOIN public.users lu ON lu.id = w.lead_user_id
     WHERE w.id = $1 AND w.lab_id = $2`,
    [workflowId, labId]
  );
  if (wfRes.rowCount === 0) {
    throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Araştırma iş akışı bulunamadı.');
  }

  const stagesRes = await client.query<ResearchWorkflowStage>(
    `SELECT s.id, s.workflow_id AS "workflowId", s.lab_id AS "labId",
            s.stage_order AS "stageOrder", s.stage_key AS "stageKey",
            s.title, s.description, s.required_record_types AS "requiredRecordTypes",
            s.completion_criteria AS "completionCriteria",
            s.responsible_user_id AS "responsibleUserId",
            ru.full_name AS "responsibleUserName",
            s.status, s.started_at::text AS "startedAt", s.completed_at::text AS "completedAt",
            s.completed_by_user_id AS "completedByUserId", s.notes, s.version,
            s.created_at::text AS "createdAt", s.updated_at::text AS "updatedAt"
     FROM public.research_workflow_stages s
     LEFT JOIN public.users ru ON ru.id = s.responsible_user_id
     WHERE s.workflow_id = $1 AND s.lab_id = $2
     ORDER BY s.stage_order ASC`,
    [workflowId, labId]
  );

  const linksRes = await client.query<ResearchWorkflowLink>(
    `SELECT l.id, l.workflow_id AS "workflowId", l.stage_id AS "stageId",
            l.lab_id AS "labId", l.entity_type AS "entityType", l.entity_id AS "entityId",
            l.entity_label AS "entityLabel", l.link_role AS "linkRole", l.notes,
            l.linked_by_user_id AS "linkedByUserId", lu.full_name AS "linkedByUserName",
            l.created_at::text AS "createdAt"
     FROM public.research_workflow_links l
     JOIN public.users lu ON lu.id = l.linked_by_user_id
     WHERE l.workflow_id = $1 AND l.lab_id = $2
     ORDER BY l.created_at ASC`,
    [workflowId, labId]
  );

  const historyRes = await client.query<ResearchWorkflowHistoryItem>(
    `SELECT h.id, h.workflow_id AS "workflowId", h.stage_id AS "stageId",
            h.event_type AS "eventType", h.previous_status AS "previousStatus",
            h.new_status AS "newStatus", h.actor_user_id AS "actorUserId",
            au.full_name AS "actorUserName", h.reason, h.metadata,
            h.created_at::text AS "createdAt"
     FROM public.research_workflow_history h
     JOIN public.users au ON au.id = h.actor_user_id
     WHERE h.workflow_id = $1 AND h.lab_id = $2
     ORDER BY h.created_at DESC
     LIMIT 100`,
    [workflowId, labId]
  );

  return {
    workflow: wfRes.rows[0]!,
    stages: stagesRes.rows,
    links: linksRes.rows,
    history: historyRes.rows,
  };
}

export async function getWorkflowDetail(pool: DbPool, actor: WorkflowActor, workflowId: string): Promise<WorkflowDetail> {
  return withWorkflowDb(pool, actor, async (client) => {
    return getWorkflowDetailInTx(client, actor.labId, workflowId);
  });
}

export async function updateWorkflowStatus(
  pool: DbPool,
  actor: WorkflowActor,
  workflowId: string,
  input: { status: WorkflowStatus; reason?: string | null }
): Promise<ResearchWorkflow> {
  assertCanWrite(actor, 'iş akışı durumu güncelleme');

  return withWorkflowDb(pool, actor, async (client) => {
    const curRes = await client.query<{ status: WorkflowStatus }>(
      `SELECT status FROM public.research_workflows WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
      [workflowId, actor.labId]
    );
    if (curRes.rowCount === 0) {
      throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Araştırma iş akışı bulunamadı.');
    }
    const previousStatus = curRes.rows[0]!.status;
    const isReopening =
      (previousStatus === 'completed' || previousStatus === 'cancelled') &&
      input.status !== previousStatus;

    if (isReopening && actor.role !== 'lab_admin') {
      throw new AppError(
        403,
        'FORBIDDEN_WORKFLOW_REOPEN',
        'Tamamlanmış veya iptal edilmiş iş akışını yalnızca laboratuvar yöneticisi (lab_admin) yeniden açabilir.'
      );
    }

    await client.query(
      `UPDATE public.research_workflows
       SET status = $1,
           started_at = CASE WHEN $1 = 'active' AND started_at IS NULL THEN now() ELSE started_at END,
           completed_at = CASE WHEN $1 = 'completed' THEN now() WHEN $1 IN ('draft', 'active', 'on_hold') THEN NULL ELSE completed_at END,
           version = version + 1,
           updated_at = now()
       WHERE id = $2 AND lab_id = $3`,
      [input.status, workflowId, actor.labId]
    );

    await client.query(
      `INSERT INTO public.research_workflow_history (
         workflow_id, lab_id, event_type, previous_status, new_status, actor_user_id, reason
       ) VALUES ($1, $2, 'workflow_status_changed', $3, $4, $5, $6)`,
      [workflowId, actor.labId, previousStatus, input.status, actor.userId, input.reason ?? null]
    );

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'research_workflow',
      entityId: workflowId,
      eventType: isReopening ? 'research_workflow.reopened' : 'research_workflow.status_changed',
      metadata: { beforeStatus: previousStatus, afterStatus: input.status },
    });

    const detail = await getWorkflowDetailInTx(client, actor.labId, workflowId);
    return detail.workflow;
  });
}

export async function updateWorkflow(
  pool: DbPool,
  actor: WorkflowActor,
  workflowId: string,
  input: {
    title?: string | undefined;
    description?: string | null | undefined;
    targetEndDate?: string | null | undefined;
    leadUserId?: string | undefined;
    enforceStageOrder?: boolean | undefined;
    notes?: string | null | undefined;
    status?: WorkflowStatus | undefined;
  }
): Promise<ResearchWorkflow> {
  assertCanWrite(actor, 'iş akışı düzenleme');

  return withWorkflowDb(pool, actor, async (client) => {
    const curRes = await client.query<{
      id: string;
      status: WorkflowStatus;
      title: string;
    }>(
      `SELECT id, status, title FROM public.research_workflows WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
      [workflowId, actor.labId]
    );
    const cur = curRes.rows[0];
    if (!cur) {
      throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Araştırma iş akışı bulunamadı.');
    }

    const isReopening =
      (cur.status === 'completed' || cur.status === 'cancelled') &&
      input.status !== undefined &&
      input.status !== cur.status;

    if (isReopening && actor.role !== 'lab_admin') {
      throw new AppError(
        403,
        'FORBIDDEN_WORKFLOW_REOPEN',
        'Tamamlanmış veya iptal edilmiş iş akışını yalnızca laboratuvar yöneticisi (lab_admin) yeniden açabilir.'
      );
    }

    const setClauses: string[] = [];
    const values: unknown[] = [];

    if (input.title !== undefined) {
      values.push(input.title.trim());
      setClauses.push(`title = $${values.length}`);
    }
    if (input.description !== undefined) {
      values.push(input.description?.trim() ? input.description.trim() : null);
      setClauses.push(`description = $${values.length}`);
    }
    if (input.targetEndDate !== undefined) {
      values.push(input.targetEndDate?.trim() ? input.targetEndDate.trim() : null);
      setClauses.push(`target_end_date = $${values.length}::date`);
    }
    if (input.leadUserId !== undefined) {
      values.push(input.leadUserId);
      setClauses.push(`lead_user_id = $${values.length}`);
    }
    if (input.enforceStageOrder !== undefined) {
      values.push(input.enforceStageOrder);
      setClauses.push(`enforce_stage_order = $${values.length}`);
    }
    if (input.notes !== undefined) {
      values.push(input.notes?.trim() ? input.notes.trim() : null);
      setClauses.push(`notes = $${values.length}`);
    }
    if (input.status !== undefined) {
      values.push(input.status);
      setClauses.push(`status = $${values.length}`);
      if (input.status === 'active') {
        setClauses.push(`started_at = COALESCE(started_at, now())`);
        setClauses.push(`completed_at = NULL`);
      } else if (input.status === 'completed') {
        setClauses.push(`completed_at = now()`);
      } else if (input.status === 'draft' || input.status === 'on_hold') {
        setClauses.push(`completed_at = NULL`);
      }
    }

    if (setClauses.length > 0) {
      setClauses.push('version = version + 1', 'updated_at = now()');
      values.push(workflowId, actor.labId);
      await client.query(
        `UPDATE public.research_workflows
         SET ${setClauses.join(', ')}
         WHERE id = $${values.length - 1} AND lab_id = $${values.length}`,
        values
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'research_workflow',
        entityId: workflowId,
        eventType: isReopening ? 'research_workflow.reopened' : 'research_workflow.updated',
        metadata: {
          previousStatus: cur.status,
          newStatus: input.status ?? cur.status,
          updatedFields: Object.keys(input).filter(
            (k) => input[k as keyof typeof input] !== undefined
          ),
        },
      });
    }

    const detail = await getWorkflowDetailInTx(client, actor.labId, workflowId);
    return detail.workflow;
  });
}

export async function deleteWorkflow(
  pool: DbPool,
  actor: WorkflowActor,
  workflowId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; workflowCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_WORKFLOW_DELETE',
      'Araştırma iş akışını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }

  return withWorkflowDb(pool, actor, async (client) => {
    const curRes = await client.query<{
      id: string;
      workflow_code: string;
      title: string;
      status: WorkflowStatus;
    }>(
      `SELECT id, workflow_code, title, status
       FROM public.research_workflows
       WHERE id = $1 AND lab_id = $2
       FOR UPDATE`,
      [workflowId, actor.labId]
    );
    const cur = curRes.rows[0];
    if (!cur) {
      throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Silinecek araştırma iş akışı bulunamadı.');
    }

    const depRes = await client.query<{
      links: number;
      observations: number;
      reports: number;
      completed_stages: number;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM public.research_workflow_links WHERE workflow_id = $1 AND lab_id = $2) AS links,
         (SELECT COUNT(*)::int FROM public.experiment_observations WHERE workflow_id = $1 AND lab_id = $2) AS observations,
         (SELECT COUNT(*)::int FROM public.scientific_reports WHERE workflow_id = $1 AND lab_id = $2) AS reports,
         (SELECT COUNT(*)::int FROM public.research_workflow_stages WHERE workflow_id = $1 AND lab_id = $2 AND status = 'completed') AS completed_stages`,
      [workflowId, actor.labId]
    );

    const counts = depRes.rows[0] ?? {
      links: 0,
      observations: 0,
      reports: 0,
      completed_stages: 0,
    };
    const dependencies: Record<string, number> = {};
    if (counts.links > 0) dependencies.links = counts.links;
    if (counts.observations > 0) dependencies.observations = counts.observations;
    if (counts.reports > 0) dependencies.reports = counts.reports;
    if (counts.completed_stages > 0) dependencies.completedStages = counts.completed_stages;

    const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

    if (totalDependencies > 0 && !options?.force) {
      throw new AppError(
        409,
        'WORKFLOW_HAS_DEPENDENCIES',
        `Bu iş akışına bağlı ${totalDependencies} kayıt/tamamlanmış aşama bulunuyor (${Object.entries(dependencies)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ')}). Kalıcı silmek için zorunlu silmeyi (force=true) onaylayın veya iş akışını arşivleyin.`,
        {
          totalDependencies,
          dependencies,
          canForceDelete: true,
          canArchive: cur.status !== 'cancelled',
        }
      );
    }

    try {
      await client.query(
        `UPDATE public.experiment_observations SET workflow_id = NULL WHERE workflow_id = $1 AND lab_id = $2`,
        [workflowId, actor.labId]
      );
      await client.query(
        `UPDATE public.scientific_reports SET workflow_id = NULL WHERE workflow_id = $1 AND lab_id = $2`,
        [workflowId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.research_workflow_links WHERE workflow_id = $1 AND lab_id = $2`,
        [workflowId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.research_workflow_history WHERE workflow_id = $1 AND lab_id = $2`,
        [workflowId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.research_workflow_stages WHERE workflow_id = $1 AND lab_id = $2`,
        [workflowId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.research_workflows WHERE id = $1 AND lab_id = $2`,
        [workflowId, actor.labId]
      );
    } catch (err) {
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23503') {
        throw new AppError(
          409,
          'WORKFLOW_HAS_PROTECTED_DEPENDENCIES',
          'Bu iş akışına bağlı korumalı kayıtlar bulunduğu için kalıcı olarak silinemez. Bunun yerine iş akışını arşivleyin.',
          {
            canForceDelete: false,
            canArchive: cur.status !== 'cancelled',
          }
        );
      }
      throw err;
    }

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'research_workflow',
      entityId: workflowId,
      eventType: 'research_workflow.deleted',
      metadata: {
        workflowCode: cur.workflow_code,
        title: cur.title,
        previousStatus: cur.status,
        force: Boolean(options?.force),
        cleanedDependencies: dependencies,
      },
    });

    return {
      deletedId: workflowId,
      workflowCode: cur.workflow_code,
      cleanedDependencies: dependencies,
    };
  });
}

export async function updateWorkflowStage(
  pool: DbPool,
  actor: WorkflowActor,
  workflowId: string,
  stageId: string,
  input: {
    status: StageStatus;
    responsibleUserId?: string | null;
    notes?: string | null;
    reason?: string | null;
    expectedVersion?: number;
  }
): Promise<ResearchWorkflowStage> {
  assertCanWrite(actor, 'iş akışı aşaması güncelleme');

  return withWorkflowDb(pool, actor, async (client) => {
    const wfRes = await client.query<{ enforceStageOrder: boolean; status: WorkflowStatus }>(
      `SELECT enforce_stage_order AS "enforceStageOrder", status
       FROM public.research_workflows
       WHERE id = $1 AND lab_id = $2`,
      [workflowId, actor.labId]
    );
    if (wfRes.rowCount === 0) {
      throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Araştırma iş akışı bulunamadı.');
    }

    const stageRes = await client.query<{
      id: string;
      stageOrder: number;
      status: StageStatus;
      version: number;
    }>(
      `SELECT id, stage_order AS "stageOrder", status, version
       FROM public.research_workflow_stages
       WHERE id = $1 AND workflow_id = $2 AND lab_id = $3
       FOR UPDATE`,
      [stageId, workflowId, actor.labId]
    );
    if (stageRes.rowCount === 0) {
      throw new AppError(404, 'WORKFLOW_STAGE_NOT_FOUND', 'İş akışı aşaması bulunamadı.');
    }
    const currentStage = stageRes.rows[0]!;

    if (input.expectedVersion !== undefined && input.expectedVersion !== currentStage.version) {
      throw new AppError(409, 'WORKFLOW_STAGE_CONFLICT', 'Aşama başka bir kullanıcı tarafından güncellenmiş. Lütfen yenileyin.');
    }

    if (wfRes.rows[0]!.enforceStageOrder && (input.status === 'in_progress' || input.status === 'completed')) {
      const priorIncomplete = await client.query<{ stageOrder: number; title: string; status: StageStatus }>(
        `SELECT stage_order AS "stageOrder", title, status
         FROM public.research_workflow_stages
         WHERE workflow_id = $1 AND lab_id = $2 AND stage_order < $3
           AND status NOT IN ('completed', 'skipped')
         ORDER BY stage_order ASC
         LIMIT 1`,
        [workflowId, actor.labId, currentStage.stageOrder]
      );
      if ((priorIncomplete.rowCount ?? 0) > 0) {
        const blocker = priorIncomplete.rows[0]!;
        throw new AppError(
          409,
          'STAGE_ORDER_VIOLATION',
          `Sıralı aşama kuralı: "${blocker.title}" (Aşama ${blocker.stageOrder}) tamamlanmadan sonraki aşamaya geçilemez.`
        );
      }
    }

    const updRes = await client.query<ResearchWorkflowStage>(
      `UPDATE public.research_workflow_stages
       SET status = $1,
           responsible_user_id = COALESCE($2, responsible_user_id),
           notes = COALESCE($3, notes),
           started_at = CASE WHEN $1 = 'in_progress' AND started_at IS NULL THEN now() ELSE started_at END,
           completed_at = CASE WHEN $1 = 'completed' THEN now() ELSE completed_at END,
           completed_by_user_id = CASE WHEN $1 = 'completed' THEN $4 ELSE completed_by_user_id END,
           version = version + 1,
           updated_at = now()
       WHERE id = $5 AND workflow_id = $6 AND lab_id = $7 AND version = $8
       RETURNING id, workflow_id AS "workflowId", lab_id AS "labId",
                 stage_order AS "stageOrder", stage_key AS "stageKey",
                 title, description, required_record_types AS "requiredRecordTypes",
                 completion_criteria AS "completionCriteria",
                 responsible_user_id AS "responsibleUserId",
                 NULL::text AS "responsibleUserName",
                 status, started_at::text AS "startedAt", completed_at::text AS "completedAt",
                 completed_by_user_id AS "completedByUserId", notes, version,
                 created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
      [
        input.status,
        input.responsibleUserId ?? null,
        input.notes ?? null,
        actor.userId,
        stageId,
        workflowId,
        actor.labId,
        currentStage.version,
      ]
    );
    if (updRes.rowCount === 0) {
      throw new AppError(409, 'WORKFLOW_STAGE_CONFLICT', 'Aşama eşzamanlı güncelleme nedeniyle değiştirilemedi.');
    }

    await client.query(
      `INSERT INTO public.research_workflow_history (
         workflow_id, stage_id, lab_id, event_type, previous_status, new_status, actor_user_id, reason
       ) VALUES ($1, $2, $3, 'stage_status_changed', $4, $5, $6, $7)`,
      [workflowId, stageId, actor.labId, currentStage.status, input.status, actor.userId, input.reason ?? null]
    );

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'research_workflow_stage',
      entityId: stageId,
      eventType: 'research_workflow_stage.status_changed',
      metadata: {
        beforeStatus: currentStage.status,
        beforeVersion: currentStage.version,
        afterStatus: input.status,
        afterVersion: currentStage.version + 1,
      },
    });

    return updRes.rows[0]!;
  });
}

export async function linkWorkflowRecord(
  pool: DbPool,
  actor: WorkflowActor,
  workflowId: string,
  input: {
    stageId?: string | null;
    entityType: WorkflowLinkEntityType;
    entityId: string;
    linkRole?: WorkflowLinkRole;
    notes?: string | null;
  }
): Promise<ResearchWorkflowLink> {
  assertCanWrite(actor, 'iş akışına kayıt bağlama');

  return withWorkflowDb(pool, actor, async (client) => {
    const wfRes = await client.query<{ id: string }>(
      `SELECT id FROM public.research_workflows WHERE id = $1 AND lab_id = $2`,
      [workflowId, actor.labId]
    );
    if (wfRes.rowCount === 0) {
      throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Araştırma iş akışı bulunamadı.');
    }

    if (input.stageId) {
      const stRes = await client.query<{ id: string }>(
        `SELECT id FROM public.research_workflow_stages WHERE id = $1 AND workflow_id = $2 AND lab_id = $3`,
        [input.stageId, workflowId, actor.labId]
      );
      if (stRes.rowCount === 0) {
        throw new AppError(404, 'WORKFLOW_STAGE_NOT_FOUND', 'Belirtilen iş akışı aşaması bulunamadı.');
      }
    }

    const entityLabel = await verifyLinkedEntityInLab(client, actor.labId, input.entityType, input.entityId);

    let insRes = await client.query<{ id: string; createdAt: string }>(
      `INSERT INTO public.research_workflow_links (
         workflow_id, stage_id, lab_id, entity_type, entity_id, entity_label, link_role, notes, linked_by_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (workflow_id, stage_id, entity_type, entity_id) DO NOTHING
       RETURNING id, created_at::text AS "createdAt"`,
      [
        workflowId,
        input.stageId ?? null,
        actor.labId,
        input.entityType,
        input.entityId,
        entityLabel,
        input.linkRole ?? 'primary',
        input.notes ?? null,
        actor.userId,
      ]
    );
    if (insRes.rowCount === 0) {
      insRes = await client.query<{ id: string; createdAt: string }>(
        `SELECT id, created_at::text AS "createdAt"
         FROM public.research_workflow_links
         WHERE workflow_id = $1 AND stage_id IS NOT DISTINCT FROM $2 AND entity_type = $3 AND entity_id = $4`,
        [workflowId, input.stageId ?? null, input.entityType, input.entityId]
      );
    }

    await client.query(
      `INSERT INTO public.research_workflow_history (
         workflow_id, stage_id, lab_id, event_type, actor_user_id, reason, metadata
       ) VALUES ($1, $2, $3, 'record_linked', $4, $5, $6::jsonb)`,
      [
        workflowId,
        input.stageId ?? null,
        actor.labId,
        actor.userId,
        `${input.entityType} kaydı bağlandı`,
        JSON.stringify({ entityType: input.entityType, entityId: input.entityId, entityLabel }),
      ]
    );

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'research_workflow_link',
      entityId: insRes.rows[0]!.id,
      eventType: 'research_workflow.record_linked',
      metadata: { workflowId, entityType: input.entityType, entityId: input.entityId },
    });

    const userRes = await client.query<{ fullName: string }>(`SELECT full_name AS "fullName" FROM public.users WHERE id = $1`, [
      actor.userId,
    ]);

    return {
      id: insRes.rows[0]!.id,
      workflowId,
      stageId: input.stageId ?? null,
      labId: actor.labId,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel,
      linkRole: input.linkRole ?? 'primary',
      notes: input.notes ?? null,
      linkedByUserId: actor.userId,
      linkedByUserName: userRes.rows[0]?.fullName ?? '',
      createdAt: insRes.rows[0]!.createdAt,
    };
  });
}

export async function listExperimentObservations(
  pool: DbPool,
  actor: WorkflowActor,
  filters?: { experimentId?: string; workflowId?: string }
): Promise<ExperimentObservation[]> {
  return withWorkflowDb(pool, actor, async (client) => {
    const conditions = ['eo.lab_id = $1'];
    const values: unknown[] = [actor.labId];
    if (filters?.experimentId) {
      values.push(filters.experimentId);
      conditions.push(`eo.experiment_id = $${values.length}`);
    }
    if (filters?.workflowId) {
      values.push(filters.workflowId);
      conditions.push(`eo.workflow_id = $${values.length}`);
    }
    const res = await client.query<ExperimentObservation>(
      `SELECT eo.id, eo.lab_id AS "labId", eo.experiment_id AS "experimentId",
              e.experiment_code AS "experimentCode",
              eo.experiment_group_id AS "experimentGroupId",
              eo.experiment_replicate_id AS "experimentReplicateId",
              eo.sample_id AS "sampleId", eo.plant_material_id AS "plantMaterialId",
              eo.workflow_id AS "workflowId", eo.observed_at::text AS "observedAt",
              eo.observed_by_user_id AS "observedByUserId", u.full_name AS "observedByUserName",
              eo.variable_key AS "variableKey", eo.variable_name AS "variableName",
              eo.unit, eo.data_type AS "dataType", eo.is_missing AS "isMissing",
              eo.value_numeric AS "valueNumeric", eo.value_integer AS "valueInteger",
              eo.value_text AS "valueText", eo.value_boolean AS "valueBoolean",
              eo.value_categorical AS "valueCategorical",
              eo.validity_status AS "validityStatus", eo.notes,
              eo.stored_file_id AS "storedFileId",
              eo.synced_dataset_id AS "syncedDatasetId", eo.synced_at::text AS "syncedAt",
              eo.created_at::text AS "createdAt", eo.updated_at::text AS "updatedAt"
       FROM public.experiment_observations eo
       JOIN public.experiments e ON e.id = eo.experiment_id
       JOIN public.users u ON u.id = eo.observed_by_user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY eo.observed_at DESC, eo.created_at DESC
       LIMIT 500`,
      values
    );
    return res.rows;
  });
}

export async function createExperimentObservation(
  pool: DbPool,
  actor: WorkflowActor,
  input: {
    experimentId: string;
    experimentGroupId?: string | null;
    experimentReplicateId?: string | null;
    sampleId?: string | null;
    plantMaterialId?: string | null;
    workflowId?: string | null;
    observedAt?: string;
    variableKey: string;
    variableName: string;
    unit?: string | null;
    dataType: ObservationDataType;
    isMissing?: boolean;
    valueNumeric?: number | null;
    valueInteger?: number | null;
    valueText?: string | null;
    valueBoolean?: boolean | null;
    valueCategorical?: string | null;
    validityStatus?: ObservationValidityStatus;
    notes?: string | null;
    storedFileId?: string | null;
  }
): Promise<ExperimentObservation> {
  assertCanWrite(actor, 'deney gözlemi ekleme');

  const isMissing = Boolean(input.isMissing);
  if (isMissing) {
    if (
      input.valueNumeric != null ||
      input.valueInteger != null ||
      input.valueText != null ||
      input.valueBoolean != null ||
      input.valueCategorical != null
    ) {
      throw new AppError(400, 'INVALID_MISSING_OBSERVATION', 'Eksik veri (isMissing=true) işaretlenen gözlemde değer alanı boş olmalıdır.');
    }
  } else {
    if (input.dataType === 'numeric' && (input.valueNumeric === null || input.valueNumeric === undefined)) {
      throw new AppError(400, 'MISSING_NUMERIC_VALUE', 'Sayısal gözlem için değer zorunludur (0 geçerli bir değerdir).');
    }
    if (input.dataType === 'integer' && (input.valueInteger === null || input.valueInteger === undefined)) {
      throw new AppError(400, 'MISSING_INTEGER_VALUE', 'Tamsayı gözlem için değer zorunludur.');
    }
  }

  return withWorkflowDb(pool, actor, async (client) => {
    const expRes = await client.query<{ id: string }>(
      `SELECT id FROM public.experiments WHERE id = $1 AND lab_id = $2`,
      [input.experimentId, actor.labId]
    );
    if (expRes.rowCount === 0) {
      throw new AppError(404, 'EXPERIMENT_NOT_FOUND', 'Deney bu laboratuvarda bulunamadı.');
    }

    const insRes = await client.query<{ id: string }>(
      `INSERT INTO public.experiment_observations (
         lab_id, experiment_id, experiment_group_id, experiment_replicate_id,
         sample_id, plant_material_id, workflow_id, observed_at, observed_by_user_id,
         variable_key, variable_name, unit, data_type, is_missing,
         value_numeric, value_integer, value_text, value_boolean, value_categorical,
         validity_status, notes, stored_file_id
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now()), $9,
         $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22
       )
       RETURNING id`,
      [
        actor.labId,
        input.experimentId,
        input.experimentGroupId ?? null,
        input.experimentReplicateId ?? null,
        input.sampleId ?? null,
        input.plantMaterialId ?? null,
        input.workflowId ?? null,
        input.observedAt ?? null,
        actor.userId,
        input.variableKey.trim(),
        input.variableName.trim(),
        input.unit ?? null,
        input.dataType,
        isMissing,
        isMissing ? null : input.valueNumeric ?? null,
        isMissing ? null : input.valueInteger ?? null,
        isMissing ? null : input.valueText ?? null,
        isMissing ? null : input.valueBoolean ?? null,
        isMissing ? null : input.valueCategorical ?? null,
        input.validityStatus ?? 'valid',
        input.notes ?? null,
        input.storedFileId ?? null,
      ]
    );

    const obsId = insRes.rows[0]!.id;
    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'experiment_observation',
      entityId: obsId,
      eventType: 'experiment_observation.created',
      metadata: {
        experimentId: input.experimentId,
        variableKey: input.variableKey,
        isMissing,
        valueNumeric: input.valueNumeric ?? null,
      },
    });

    const rows = await client.query<ExperimentObservation>(
      `SELECT eo.id, eo.lab_id AS "labId", eo.experiment_id AS "experimentId",
              e.experiment_code AS "experimentCode",
              eo.experiment_group_id AS "experimentGroupId",
              eo.experiment_replicate_id AS "experimentReplicateId",
              eo.sample_id AS "sampleId", eo.plant_material_id AS "plantMaterialId",
              eo.workflow_id AS "workflowId", eo.observed_at::text AS "observedAt",
              eo.observed_by_user_id AS "observedByUserId", u.full_name AS "observedByUserName",
              eo.variable_key AS "variableKey", eo.variable_name AS "variableName",
              eo.unit, eo.data_type AS "dataType", eo.is_missing AS "isMissing",
              eo.value_numeric AS "valueNumeric", eo.value_integer AS "valueInteger",
              eo.value_text AS "valueText", eo.value_boolean AS "valueBoolean",
              eo.value_categorical AS "valueCategorical",
              eo.validity_status AS "validityStatus", eo.notes,
              eo.stored_file_id AS "storedFileId",
              eo.synced_dataset_id AS "syncedDatasetId", eo.synced_at::text AS "syncedAt",
              eo.created_at::text AS "createdAt", eo.updated_at::text AS "updatedAt"
       FROM public.experiment_observations eo
       JOIN public.experiments e ON e.id = eo.experiment_id
       JOIN public.users u ON u.id = eo.observed_by_user_id
       WHERE eo.id = $1`,
      [obsId]
    );
    return rows.rows[0]!;
  });
}

export async function syncObservationsToDataset(
  pool: DbPool,
  actor: WorkflowActor,
  input: {
    experimentId: string;
    datasetId: string;
    workflowId?: string | null;
  }
): Promise<{ syncedCount: number; datasetObservationIds: string[] }> {
  assertCanWrite(actor, 'gözlemleri veri setine aktarma');

  return withWorkflowDb(pool, actor, async (client) => {
    const dsRes = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM public.scientific_datasets WHERE id = $1 AND lab_id = $2`,
      [input.datasetId, actor.labId]
    );
    if (dsRes.rowCount === 0) {
      throw new AppError(404, 'DATASET_NOT_FOUND', 'Hedef bilimsel veri seti bulunamadı.');
    }
    if (dsRes.rows[0]!.status === 'finalized' || dsRes.rows[0]!.status === 'archived') {
      throw new AppError(409, 'DATASET_IMMUTABLE', 'Kesinleştirilmiş veya arşivlenmiş veri setine gözlem aktarılamaz.');
    }

    const obsRes = await client.query<{
      id: string;
      experimentGroupId: string | null;
      experimentReplicateId: string | null;
      sampleId: string | null;
      observedAt: string;
      observedByUserId: string;
      variableKey: string;
      variableName: string;
      unit: string | null;
      dataType: ObservationDataType;
      isMissing: boolean;
      valueNumeric: number | null;
      valueInteger: number | null;
      valueText: string | null;
      valueBoolean: boolean | null;
      valueCategorical: string | null;
      notes: string | null;
    }>(
      `SELECT id, experiment_group_id AS "experimentGroupId",
              experiment_replicate_id AS "experimentReplicateId",
              sample_id AS "sampleId", observed_at::text AS "observedAt",
              observed_by_user_id AS "observedByUserId",
              variable_key AS "variableKey", variable_name AS "variableName",
              unit, data_type AS "dataType", is_missing AS "isMissing",
              value_numeric AS "valueNumeric", value_integer AS "valueInteger",
              value_text AS "valueText", value_boolean AS "valueBoolean",
              value_categorical AS "valueCategorical", notes
       FROM public.experiment_observations
       WHERE lab_id = $1 AND experiment_id = $2
         AND validity_status = 'valid'
         AND synced_dataset_id IS NULL
       ORDER BY observed_at ASC, created_at ASC`,
      [actor.labId, input.experimentId]
    );

    if (obsRes.rowCount === 0) {
      return { syncedCount: 0, datasetObservationIds: [] };
    }

    // Ensure dataset_variables exist for each variableKey
    const varIdByKey = new Map<string, string>();
    for (const row of obsRes.rows) {
      if (varIdByKey.has(row.variableKey)) continue;
      const mappedType = row.dataType === 'numeric' ? 'decimal' : row.dataType;
      const existingVar = await client.query<{ id: string }>(
        `SELECT id FROM public.dataset_variables WHERE dataset_id = $1 AND variable_code = $2`,
        [input.datasetId, row.variableKey]
      );
      if ((existingVar.rowCount ?? 0) > 0) {
        varIdByKey.set(row.variableKey, existingVar.rows[0]!.id);
      } else {
        const createdVar = await client.query<{ id: string }>(
          `INSERT INTO public.dataset_variables (
             lab_id, dataset_id, variable_code, name, data_type, unit, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [actor.labId, input.datasetId, row.variableKey, row.variableName, mappedType, row.unit, actor.userId]
        );
        varIdByKey.set(row.variableKey, createdVar.rows[0]!.id);
      }
    }

    const datasetObservationIds: string[] = [];
    for (const row of obsRes.rows) {
      const dsObsRes = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_observations (
           lab_id, dataset_id, observation_code, experiment_id,
           experiment_group_id, experiment_replicate_id, sample_id,
           observed_at, observed_by_user_id, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9, $10)
         RETURNING id`,
        [
          actor.labId,
          input.datasetId,
          `OBS-${row.id.slice(0, 8).toUpperCase()}`,
          input.experimentId,
          row.experimentGroupId,
          row.experimentReplicateId,
          row.sampleId,
          row.observedAt,
          row.observedByUserId,
          row.notes,
        ]
      );
      const dsObsId = dsObsRes.rows[0]!.id;
      datasetObservationIds.push(dsObsId);

      const variableId = varIdByKey.get(row.variableKey)!;
      await client.query(
        `INSERT INTO public.dataset_measurements (
           lab_id, dataset_id, observation_id, variable_id, is_missing,
           value_integer, value_numeric, value_text, value_boolean, value_categorical,
           measured_at, measured_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12)`,
        [
          actor.labId,
          input.datasetId,
          dsObsId,
          variableId,
          row.isMissing,
          row.isMissing ? null : row.valueInteger,
          row.isMissing ? null : row.valueNumeric,
          row.isMissing ? null : row.valueText,
          row.isMissing ? null : row.valueBoolean,
          row.isMissing ? null : row.valueCategorical,
          row.observedAt,
          row.observedByUserId,
        ]
      );

      await client.query(
        `UPDATE public.experiment_observations
         SET synced_dataset_id = $1, synced_at = now(), updated_at = now()
         WHERE id = $2 AND lab_id = $3`,
        [input.datasetId, row.id, actor.labId]
      );
    }

    if (input.workflowId) {
      await client.query(
        `INSERT INTO public.research_workflow_history (
           workflow_id, lab_id, event_type, actor_user_id, reason, metadata
         ) VALUES ($1, $2, 'observation_synced', $3, $4, $5::jsonb)`,
        [
          input.workflowId,
          actor.labId,
          actor.userId,
          `${obsRes.rows.length} gözlem veri setine aktarıldı`,
          JSON.stringify({ datasetId: input.datasetId, syncedCount: obsRes.rows.length }),
        ]
      );
    }

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'scientific_dataset',
      entityId: input.datasetId,
      eventType: 'experiment_observations.synced_to_dataset',
      metadata: { experimentId: input.experimentId, syncedCount: obsRes.rows.length },
    });

    return { syncedCount: obsRes.rows.length, datasetObservationIds };
  });
}

export async function getAnalysisProvenance(
  pool: DbPool,
  actor: WorkflowActor,
  analysisId: string,
  analysisRunId?: string
): Promise<ProvenanceChain> {
  return withWorkflowDb(pool, actor, async (client) => {
    return getAnalysisProvenanceInTx(client, actor.labId, analysisId, analysisRunId);
  });
}

async function getAnalysisProvenanceInTx(
  client: PoolClient,
  labId: string,
  analysisId: string,
  analysisRunId?: string
): Promise<ProvenanceChain> {
  const analysisRes = await client.query<ProvenanceChain['analysis']>(
    `SELECT a.id, a.analysis_code AS "analysisCode", a.title,
            a.analysis_method AS "analysisMethod", a.status,
            a.dataset_id AS "datasetId", a.dataset_revision_number AS "datasetRevisionNumber",
            a.created_by_user_id AS "createdByUserId", u.full_name AS "createdByUserName",
            a.created_at::text AS "createdAt"
     FROM public.statistical_analyses a
     JOIN public.users u ON u.id = a.created_by_user_id
     WHERE a.id = $1 AND a.lab_id = $2`,
    [analysisId, labId]
  );
  if (analysisRes.rowCount === 0) {
    throw new AppError(404, 'ANALYSIS_NOT_FOUND', 'İstatistiksel analiz bu laboratuvarda bulunamadı.');
  }
  const analysis = analysisRes.rows[0]!;

  const runRes = await client.query<{
    id: string;
    runNumber: number;
    status: string;
    rVersion: string | null;
    summaryStats: Record<string, unknown> | null;
    parametersSnapshot: Record<string, unknown> | null;
    datasetRevisionNumber: number;
    startedAt: string | null;
    completedAt: string | null;
  }>(
    analysisRunId
      ? `SELECT ar.id, ar.run_number AS "runNumber", ar.status, ar.r_version AS "rVersion",
                COALESCE(res.summary_metrics, ar.assumption_results) AS "summaryStats",
                ar.parameters_snapshot AS "parametersSnapshot",
                ar.dataset_revision_number AS "datasetRevisionNumber",
                ar.started_at::text AS "startedAt", ar.finished_at::text AS "completedAt"
         FROM public.analysis_runs ar
         LEFT JOIN public.analysis_results res ON res.run_id = ar.id AND res.lab_id = ar.lab_id
         WHERE ar.id = $1 AND ar.analysis_id = $2 AND ar.lab_id = $3`
      : `SELECT ar.id, ar.run_number AS "runNumber", ar.status, ar.r_version AS "rVersion",
                COALESCE(res.summary_metrics, ar.assumption_results) AS "summaryStats",
                ar.parameters_snapshot AS "parametersSnapshot",
                ar.dataset_revision_number AS "datasetRevisionNumber",
                ar.started_at::text AS "startedAt", ar.finished_at::text AS "completedAt"
         FROM public.analysis_runs ar
         LEFT JOIN public.analysis_results res ON res.run_id = ar.id AND res.lab_id = ar.lab_id
         WHERE ar.analysis_id = $1 AND ar.lab_id = $2
         ORDER BY ar.run_number DESC
         LIMIT 1`,
    analysisRunId ? [analysisRunId, analysisId, labId] : [analysisId, labId]
  );
  const analysisRun = runRes.rows[0] ?? null;
  const pinnedRevisionNumber = analysisRun?.datasetRevisionNumber ?? analysis.datasetRevisionNumber;

  const artifactsRes = await client.query<ProvenanceChain['artifacts'][number]>(
    `SELECT id, artifact_type AS "artifactType", file_name AS filename, mime_type AS "mimeType",
            size_bytes::int AS "sizeBytes", sha256_checksum AS "sha256Checksum"
     FROM public.analysis_artifacts
     WHERE analysis_id = $1 AND lab_id = $2
     ORDER BY created_at ASC`,
    [analysisId, labId]
  );

  const dsRes = await client.query<{
    id: string;
    datasetCode: string;
    title: string;
    currentRevisionNumber: number;
  }>(
    `SELECT sd.id, sd.dataset_code AS "datasetCode", sd.title,
            GREATEST(
              sd.revision_number,
              COALESCE((SELECT max(s2.revision_number) FROM public.scientific_datasets s2 WHERE s2.lab_id = sd.lab_id AND (s2.root_dataset_id = COALESCE(sd.root_dataset_id, sd.id) OR s2.id = COALESCE(sd.root_dataset_id, sd.id))), sd.revision_number)
            )::int AS "currentRevisionNumber"
     FROM public.scientific_datasets sd
     WHERE sd.id = $1 AND sd.lab_id = $2`,
    [analysis.datasetId, labId]
  );
  const ds = dsRes.rows[0]!;

  const revRes = await client.query<{ snapshotSummary: Record<string, unknown> | null }>(
    `SELECT jsonb_build_object('revisionNumber', revision_number, 'reason', reason) AS "snapshotSummary"
     FROM public.dataset_revisions
     WHERE (new_dataset_id = $1 OR root_dataset_id = $1) AND lab_id = $2 AND revision_number = $3
     LIMIT 1`,
    [analysis.datasetId, labId, pinnedRevisionNumber]
  );

  const obsCountRes = await client.query<{ obsCount: number; measCount: number }>(
    `SELECT (SELECT count(*)::int FROM public.dataset_observations WHERE dataset_id = $1 AND lab_id = $2 AND is_archived = false) AS "obsCount",
            (SELECT count(*)::int FROM public.dataset_measurements WHERE dataset_id = $1 AND lab_id = $2) AS "measCount"`,
    [analysis.datasetId, labId]
  );

  const experimentsRes = await client.query<ProvenanceChain['experiments'][number]>(
    `SELECT DISTINCT e.id, e.experiment_code AS "experimentCode", e.title, e.status,
            u.full_name AS "leadResearcherName"
     FROM public.dataset_observations dob
     JOIN public.experiments e ON e.id = dob.experiment_id
     JOIN public.users u ON u.id = e.lead_researcher_id
     WHERE dob.dataset_id = $1 AND dob.lab_id = $2 AND dob.is_archived = false`,
    [analysis.datasetId, labId]
  );

  const groupsRes = await client.query<ProvenanceChain['experimentGroups'][number]>(
    `SELECT DISTINCT g.id, g.group_code AS "groupCode", g.name, g.treatment_name AS "treatmentDescription"
     FROM public.dataset_observations dob
     JOIN public.experiment_groups g ON g.id = dob.experiment_group_id
     WHERE dob.dataset_id = $1 AND dob.lab_id = $2 AND dob.is_archived = false`,
    [analysis.datasetId, labId]
  );

  const repsRes = await client.query<ProvenanceChain['experimentReplicates'][number]>(
    `SELECT DISTINCT r.id, r.replicate_code AS "replicateCode", r.replicate_number AS "replicateNumber"
     FROM public.dataset_observations dob
     JOIN public.experiment_replicates r ON r.id = dob.experiment_replicate_id
     WHERE dob.dataset_id = $1 AND dob.lab_id = $2 AND dob.is_archived = false`,
    [analysis.datasetId, labId]
  );

  const samplesRes = await client.query<ProvenanceChain['samples'][number]>(
    `SELECT DISTINCT s.id, s.sample_code AS "sampleCode", s.sample_type AS "sampleType", s.status
     FROM public.dataset_observations dob
     JOIN public.samples s ON s.id = dob.sample_id
     WHERE dob.dataset_id = $1 AND dob.lab_id = $2 AND dob.is_archived = false`,
    [analysis.datasetId, labId]
  );

  const experimentIds = experimentsRes.rows.map((e) => e.id);
  const sampleIds = samplesRes.rows.map((s) => s.id);
  const { byKey, moduleContributions } = await collectProvenanceContributions({
    client,
    labId,
    analysisId,
    experimentIds,
    sampleIds,
  });
  const plantMaterials = (byKey.plantMaterials as ProvenanceChain['plantMaterials'] | undefined) ?? [];

  const elnRes =
    experimentIds.length > 0
      ? await client.query<ProvenanceChain['elnEntries'][number]>(
          `SELECT DISTINCT eln.id, eln.entry_code AS "entryCode", eln.title, eln.status,
                  u.full_name AS "authorName", eln.finalized_at::text AS "finalizedAt"
           FROM public.eln_entries eln
           JOIN public.users u ON u.id = eln.created_by_user_id
           WHERE eln.lab_id = $1 AND eln.experiment_id = ANY($2::uuid[])`,
          [labId, experimentIds]
        )
      : { rows: [] as ProvenanceChain['elnEntries'] };

  const protocolsRes =
    experimentIds.length > 0
      ? await client.query<ProvenanceChain['protocols'][number]>(
          `SELECT DISTINCT p.id AS "protocolId", p.protocol_code AS "protocolCode", p.title,
                  pv.id AS "versionId", pv.version_number AS "versionNumber"
           FROM public.eln_entries eln
           JOIN public.protocols p ON p.id = eln.protocol_id
           JOIN public.protocol_versions pv ON pv.id = eln.protocol_version_id
           WHERE eln.lab_id = $1 AND eln.experiment_id = ANY($2::uuid[])`,
          [labId, experimentIds]
        )
      : { rows: [] as ProvenanceChain['protocols'] };

  const workflowsRes = await client.query<ProvenanceChain['workflows'][number]>(
    `SELECT DISTINCT w.id, w.workflow_code AS "workflowCode", w.title, w.status
     FROM public.research_workflows w
     JOIN public.research_workflow_links l ON l.workflow_id = w.id
     WHERE w.lab_id = $1
       AND (
         (l.entity_type = 'analysis' AND l.entity_id = $2)
         OR (l.entity_type = 'dataset' AND l.entity_id = $3)
         OR (l.entity_type = 'experiment' AND l.entity_id = ANY($4::uuid[]))
       )`,
    [labId, analysisId, analysis.datasetId, experimentIds]
  );

  return {
    analysis,
    analysisRun: analysisRun
      ? {
          id: analysisRun.id,
          runNumber: analysisRun.runNumber,
          status: analysisRun.status,
          rVersion: analysisRun.rVersion,
          summaryStats: analysisRun.summaryStats,
          parametersSnapshot: analysisRun.parametersSnapshot,
          startedAt: analysisRun.startedAt,
          completedAt: analysisRun.completedAt,
        }
      : null,
    artifacts: artifactsRes.rows,
    dataset: {
      id: ds.id,
      datasetCode: ds.datasetCode,
      title: ds.title,
      currentRevisionNumber: ds.currentRevisionNumber,
      pinnedRevisionNumber,
      observationCount: obsCountRes.rows[0]?.obsCount ?? 0,
      measurementCount: obsCountRes.rows[0]?.measCount ?? 0,
      pinnedRevisionSummary: revRes.rows[0]?.snapshotSummary ?? null,
    },
    experiments: experimentsRes.rows,
    experimentGroups: groupsRes.rows,
    experimentReplicates: repsRes.rows,
    samples: samplesRes.rows,
    plantMaterials,
    protocols: protocolsRes.rows,
    elnEntries: elnRes.rows,
    workflows: workflowsRes.rows,
    moduleContributions,
  };
}

export async function listScientificReports(pool: DbPool, actor: WorkflowActor): Promise<ScientificReport[]> {
  return withWorkflowDb(pool, actor, async (client) => {
    return listScientificReportsInTx(client, actor.labId);
  });
}

async function listScientificReportsInTx(client: PoolClient, labId: string): Promise<ScientificReport[]> {
    const repRes = await client.query<Omit<ScientificReport, 'versions'>>(
      `SELECT id, lab_id AS "labId", project_id AS "projectId", workflow_id AS "workflowId",
              analysis_id AS "analysisId", analysis_run_id AS "analysisRunId",
              report_code AS "reportCode", title, current_version AS "currentVersion",
              created_by_user_id AS "createdByUserId",
              created_at::text AS "createdAt", updated_at::text AS "updatedAt"
       FROM public.scientific_reports
       WHERE lab_id = $1
       ORDER BY created_at DESC`,
      [labId]
    );
    const reports: ScientificReport[] = [];
    for (const r of repRes.rows) {
      const verRes = await client.query<ScientificReportVersion>(
        `SELECT v.id, v.report_id AS "reportId", v.version_number AS "versionNumber",
                v.export_format AS "exportFormat", v.dataset_id AS "datasetId",
                v.dataset_revision_number AS "datasetRevisionNumber",
                v.stored_file_id AS "storedFileId", v.sha256_checksum AS "sha256Checksum",
                v.generated_by_user_id AS "generatedByUserId", u.full_name AS "generatedByUserName",
                v.created_at::text AS "createdAt"
         FROM public.scientific_report_versions v
         JOIN public.users u ON u.id = v.generated_by_user_id
         WHERE v.report_id = $1 AND v.lab_id = $2
         ORDER BY v.version_number DESC`,
        [r.id, labId]
      );
      reports.push({ ...r, versions: verRes.rows });
    }
    return reports;
}

export async function createAndExportScientificReport(
  pool: DbPool,
  actor: WorkflowActor,
  input: {
    projectId: string;
    workflowId?: string | null;
    analysisId: string;
    analysisRunId?: string | null;
    reportCode: string;
    title: string;
    exportFormat: ReportExportFormat;
    locale?: SupportedLocale;
  }
): Promise<{ report: ScientificReport; version: ScientificReportVersion }> {
  assertCanWrite(actor, 'bilimsel rapor üretme');
  const locale: SupportedLocale = input.locale ?? DEFAULT_LOCALE;
  const isEn = locale === 'en';

  // Step 1: Resolve provenance inside DB without re-running any statistical analysis
  const provenance = await withWorkflowDb(pool, actor, async (client) => {
    await assertEffectivePermission(client, {
      labId: actor.labId,
      permissionKey: 'report.create',
      projectId: input.projectId,
    });
    return getAnalysisProvenanceInTx(client, actor.labId, input.analysisId, input.analysisRunId ?? undefined);
  });

  const lines: string[] = isEn
    ? [
        `Report Code: ${input.reportCode}`,
        `Analysis: ${provenance.analysis.analysisCode} - ${provenance.analysis.title}`,
        `Analysis Method: ${provenance.analysis.analysisMethod}`,
        `Dataset: ${provenance.dataset.datasetCode} (Pinned Revision: v${provenance.dataset.pinnedRevisionNumber} / Current: v${provenance.dataset.currentRevisionNumber})`,
        `Observations / Measurements: ${provenance.dataset.observationCount} / ${provenance.dataset.measurementCount}`,
        `R Version: ${provenance.analysisRun?.rVersion ?? 'N/A'}`,
        '',
        '--- Genetic Materials ---',
        ...(provenance.plantMaterials.length > 0
          ? provenance.plantMaterials.map((m) => `* ${m.materialCode} (${m.materialName}) | Species: ${m.species} | Genotype: ${m.genotypeName ?? '-'}`)
          : ['* No linked plant genetic materials']),
        '',
        '--- Experiments & Groups ---',
        ...(provenance.experiments.length > 0
          ? provenance.experiments.map((e) => `* ${e.experimentCode}: ${e.title} (Lead: ${e.leadResearcherName})`)
          : ['* No linked experiments']),
        '',
        '--- Protocols & ELN ---',
        ...provenance.protocols.map((p) => `* Protocol ${p.protocolCode} v${p.versionNumber}: ${p.title}`),
        ...provenance.elnEntries.map((eln) => `* ELN ${eln.entryCode}: ${eln.title} (${eln.status})`),
        '',
        '--- Analysis Summary (Compiled from Existing Output) ---',
        JSON.stringify(provenance.analysisRun?.summaryStats ?? {}, null, 2),
      ]
    : [
        `Rapor Kodu: ${input.reportCode}`,
        `Analiz: ${provenance.analysis.analysisCode} - ${provenance.analysis.title}`,
        `Analiz Yontemi: ${provenance.analysis.analysisMethod}`,
        `Veri Seti: ${provenance.dataset.datasetCode} (Sabit Revizyon: v${provenance.dataset.pinnedRevisionNumber} / Guncel: v${provenance.dataset.currentRevisionNumber})`,
        `Gozlem / Olcum Sayisi: ${provenance.dataset.observationCount} / ${provenance.dataset.measurementCount}`,
        `R Surumu: ${provenance.analysisRun?.rVersion ?? 'N/A'}`,
        '',
        '--- Genetik Materyaller ---',
        ...(provenance.plantMaterials.length > 0
          ? provenance.plantMaterials.map((m) => `* ${m.materialCode} (${m.materialName}) | Tur: ${m.species} | Genotip: ${m.genotypeName ?? '-'}`)
          : ['* Bagli bitkisel genetik materyal yok']),
        '',
        '--- Deneyler ve Gruplar ---',
        ...(provenance.experiments.length > 0
          ? provenance.experiments.map((e) => `* ${e.experimentCode}: ${e.title} (Sorumlu: ${e.leadResearcherName})`)
          : ['* Bagli deney yok']),
        '',
        '--- Protokoller ve ELN ---',
        ...provenance.protocols.map((p) => `* Protokol ${p.protocolCode} v${p.versionNumber}: ${p.title}`),
        ...provenance.elnEntries.map((eln) => `* ELN ${eln.entryCode}: ${eln.title} (${eln.status})`),
        '',
        '--- Analiz Ozeti (Mevcut Ciktidan Derlenmistir) ---',
        JSON.stringify(provenance.analysisRun?.summaryStats ?? {}, null, 2),
      ];

  const summaryMarkdown = `# ${input.title}\n\n${lines.join('\n')}`;
  const isPdf = input.exportFormat === 'pdf';
  const bytes = isPdf
    ? buildPdfBuffer(input.title, lines, locale)
    : buildDocxBuffer(input.title, lines, locale);
  const ext = isPdf ? 'pdf' : 'docx';
  const mimeType = isPdf
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  const uploaded = await uploadAuthorizedFile(pool, actor, {
    filename: `${input.reportCode.replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`,
    mimeType,
    bytes,
    entityType: 'analysis',
    entityId: input.analysisId,
    retentionPolicy: 'regulatory_long_term',
    notes: `Bilimsel Rapor (${input.title})`,
  });

  return withWorkflowDb(pool, actor, async (client) => {
    const existingRep = await client.query<{ id: string; currentVersion: number }>(
      `SELECT id, current_version AS "currentVersion"
       FROM public.scientific_reports
       WHERE lab_id = $1 AND report_code = $2
       FOR UPDATE`,
      [actor.labId, input.reportCode.trim()]
    );

    let reportId: string;
    let nextVersion = 1;
    if ((existingRep.rowCount ?? 0) > 0) {
      reportId = existingRep.rows[0]!.id;
      nextVersion = existingRep.rows[0]!.currentVersion + 1;
      await client.query(
        `UPDATE public.scientific_reports SET current_version = $1, updated_at = now() WHERE id = $2`,
        [nextVersion, reportId]
      );
    } else {
      const insRep = await client.query<{ id: string }>(
        `INSERT INTO public.scientific_reports (
           lab_id, project_id, scope_type, workflow_id, analysis_id, analysis_run_id,
           report_code, title, current_version, created_by_user_id
         ) VALUES ($1, $2, 'project', $3, $4, $5, $6, $7, 1, $8)
         RETURNING id`,
        [
          actor.labId,
          input.projectId,
          input.workflowId ?? null,
          input.analysisId,
          provenance.analysisRun?.id ?? input.analysisRunId ?? null,
          input.reportCode.trim(),
          input.title.trim(),
          actor.userId,
        ]
      );
      reportId = insRep.rows[0]!.id;
    }

    const verIns = await client.query<Omit<ScientificReportVersion, 'generatedByUserName'>>(
      `INSERT INTO public.scientific_report_versions (
         report_id, lab_id, version_number, export_format, dataset_id,
         dataset_revision_number, provenance_snapshot, summary_markdown,
         stored_file_id, sha256_checksum, generated_by_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
       RETURNING id, report_id AS "reportId", version_number AS "versionNumber",
                 export_format AS "exportFormat", dataset_id AS "datasetId",
                 dataset_revision_number AS "datasetRevisionNumber",
                 stored_file_id AS "storedFileId", sha256_checksum AS "sha256Checksum",
                 generated_by_user_id AS "generatedByUserId", created_at::text AS "createdAt"`,
      [
        reportId,
        actor.labId,
        nextVersion,
        input.exportFormat,
        provenance.dataset.id,
        provenance.dataset.pinnedRevisionNumber,
        JSON.stringify(provenance),
        summaryMarkdown,
        uploaded.id,
        uploaded.sha256Checksum,
        actor.userId,
      ]
    );

    if (input.workflowId) {
      await client.query(
        `INSERT INTO public.research_workflow_history (
           workflow_id, lab_id, event_type, actor_user_id, reason, metadata
         ) VALUES ($1, $2, 'report_generated', $3, $4, $5::jsonb)`,
        [
          input.workflowId,
          actor.labId,
          actor.userId,
          `Bilimsel rapor v${nextVersion} (${input.exportFormat.toUpperCase()}) üretildi`,
          JSON.stringify({ reportId, versionNumber: nextVersion, storedFileId: uploaded.id }),
        ]
      );
    }

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      entityType: 'scientific_report',
      entityId: reportId,
      eventType: 'scientific_report.version_generated',
      metadata: {
        versionNumber: nextVersion,
        exportFormat: input.exportFormat,
        datasetRevisionNumber: provenance.dataset.pinnedRevisionNumber,
        storedFileId: uploaded.id,
      },
    });

    const reports = await listScientificReportsInTx(client, actor.labId);
    const report = reports.find((r) => r.id === reportId)!;
    const version = report.versions.find((v) => v.id === verIns.rows[0]!.id)!;
    return { report, version };
  });
}

export async function downloadScientificReportVersion(
  pool: DbPool,
  actor: WorkflowActor,
  reportId: string,
  versionNumber: number
): Promise<{ filename: string; mimeType: string; bytes: Buffer; sha256Checksum: string }> {
  const storedFileId = await withWorkflowDb(
    pool,
    actor,
    async (client) => {
      const res = await client.query<{ storedFileId: string }>(
        `SELECT stored_file_id AS "storedFileId"
         FROM public.scientific_report_versions
         WHERE report_id = $1 AND version_number = $2 AND lab_id = $3`,
        [reportId, versionNumber, actor.labId]
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'REPORT_VERSION_NOT_FOUND', 'Rapor sürümü bulunamadı.');
      }
      return res.rows[0]!.storedFileId;
    }
  );

  const file = await downloadAuthorizedFile(pool, actor, storedFileId);
  return {
    filename: file.filename,
    mimeType: file.mimeType,
    bytes: file.bytes,
    sha256Checksum: file.sha256Checksum,
  };
}

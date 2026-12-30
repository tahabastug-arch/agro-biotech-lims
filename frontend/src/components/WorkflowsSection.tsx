import { useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import {
  buildApiUrl,
  createExperimentObservationApi,
  createScientificReportApi,
  createWorkflowApi,
  deleteWorkflowApi,
  fetchAnalysisProvenanceApi,
  fetchExperimentObservationsApi,
  fetchScientificReportsApi,
  fetchWorkflowDetailApi,
  fetchWorkflowsApi,
  linkWorkflowRecordApi,
  syncObservationsToDatasetApi,
  updateWorkflowApi,
  updateWorkflowStageApi,
} from '../api/client.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import type {
  AnalysisProvenanceChain,
  ExperimentObservationItem,
  ProjectSummaryItem,
  ResearchWorkflowItem,
  ScientificReportItem,
  WorkflowDetailResponse,
  WorkflowLinkEntityType,
  WorkflowStageStatus,
  WorkflowStatus,
} from '../types/api.js';

interface WorkflowsSectionProps {
  projects: ProjectSummaryItem[];
  canMutate: boolean;
  isAdmin?: boolean;
}

const WORKFLOW_STATUS_KEYS: Record<WorkflowStatus, TranslationKey> = {
  draft: 'workflows.status.draft',
  active: 'workflows.status.active',
  on_hold: 'workflows.status.on_hold',
  completed: 'workflows.status.completed',
  cancelled: 'workflows.status.cancelled',
};

const WORKFLOW_STAGE_STATUS_KEYS: Record<WorkflowStageStatus, TranslationKey> = {
  pending: 'workflows.stageStatus.pending',
  in_progress: 'workflows.stageStatus.in_progress',
  completed: 'workflows.stageStatus.completed',
  skipped: 'workflows.stageStatus.skipped',
  blocked: 'workflows.stageStatus.blocked',
};

const OBSERVATION_VALIDITY_KEYS: Record<ExperimentObservationItem['validityStatus'], TranslationKey> = {
  valid: 'workflows.validityStatus.valid',
  suspect: 'workflows.validityStatus.suspect',
  invalid: 'workflows.validityStatus.invalid',
};

const LINK_ENTITY_TYPE_OPTIONS: Array<{ value: WorkflowLinkEntityType; labelKey: TranslationKey }> = [
  { value: 'plant_material', labelKey: 'workflows.entityType.plant_material' },
  { value: 'seed_lot', labelKey: 'workflows.entityType.seed_lot' },
  { value: 'in_vitro_culture', labelKey: 'workflows.entityType.in_vitro_culture' },
  { value: 'sample', labelKey: 'workflows.entityType.sample' },
  { value: 'experiment', labelKey: 'workflows.entityType.experiment' },
  { value: 'protocol_version', labelKey: 'workflows.entityType.protocol_version' },
  { value: 'eln_entry', labelKey: 'workflows.entityType.eln_entry' },
  { value: 'inventory_lot', labelKey: 'workflows.entityType.inventory_lot' },
  { value: 'equipment', labelKey: 'workflows.entityType.equipment' },
  { value: 'dataset', labelKey: 'workflows.entityType.dataset' },
  { value: 'analysis', labelKey: 'workflows.entityType.analysis' },
];

export function WorkflowsSection({ projects, canMutate, isAdmin = false }: WorkflowsSectionProps) {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'workflows' | 'observations' | 'provenance' | 'reports'>('workflows');
  const [workflows, setWorkflows] = useState<ResearchWorkflowItem[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<WorkflowDetailResponse | null>(null);
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editStatus, setEditStatus] = useState<WorkflowStatus>('draft');
  const [editTargetEndDate, setEditTargetEndDate] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editEnforceOrder, setEditEnforceOrder] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [observations, setObservations] = useState<ExperimentObservationItem[]>([]);
  const [reports, setReports] = useState<ScientificReportItem[]>([]);
  const [provenance, setProvenance] = useState<AnalysisProvenanceChain | null>(null);

  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [workflowCode, setWorkflowCode] = useState('WF-MAIZE-001');
  const [title, setTitle] = useState(() => t('workflows.defaults.workflowTitle'));
  const [templateKey, setTemplateKey] = useState<'maize_in_vitro_synthetic_seed' | 'custom'>(
    'maize_in_vitro_synthetic_seed'
  );

  // Link record state
  const [linkStageId, setLinkStageId] = useState('');
  const [linkEntityType, setLinkEntityType] = useState<WorkflowLinkEntityType>('experiment');
  const [linkEntityId, setLinkEntityId] = useState('');

  // Observation state
  const [obsExpId, setObsExpId] = useState('');
  const [obsVarKey, setObsVarKey] = useState('germination_rate');
  const [obsVarName, setObsVarName] = useState(() => t('workflows.defaults.obsVarName'));
  const [obsUnit, setObsUnit] = useState('%');
  const [obsValueNumeric, setObsValueNumeric] = useState('85');
  const [obsIsMissing, setObsIsMissing] = useState(false);
  const [syncDatasetId, setSyncDatasetId] = useState('');

  // Provenance & Report state
  const [analysisIdInput, setAnalysisIdInput] = useState('');
  const [reportCode, setReportCode] = useState('RPT-MAIZE-001');
  const [reportTitle, setReportTitle] = useState(() => t('workflows.defaults.reportTitle'));
  const [reportFormat, setReportFormat] = useState<'pdf' | 'docx'>('pdf');

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function loadWorkflows() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWorkflowsApi();
      setWorkflows(res.workflows);
      if (res.workflows[0] && !selectedDetail) {
        const detail = await fetchWorkflowDetailApi(res.workflows[0].id);
        setSelectedDetail(detail);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function loadObservations() {
    try {
      const res = await fetchExperimentObservationsApi();
      setObservations(res.observations);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.loadObservationsFailed'));
    }
  }

  async function loadReports() {
    try {
      const res = await fetchScientificReportsApi();
      setReports(res.reports);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.loadReportsFailed'));
    }
  }

  useEffect(() => {
    void loadWorkflows();
    void loadObservations();
    void loadReports();
  }, []);

  async function handleCreateWorkflow(e: React.FormEvent) {
    e.preventDefault();
    if (!projectId) {
      setError(t('workflows.error.selectProject'));
      return;
    }
    setError(null);
    setMessage(null);
    try {
      const detail = await createWorkflowApi({
        projectId,
        workflowCode,
        title,
        templateKey,
        enforceStageOrder: true,
      });
      setSelectedDetail(detail);
      setMessage(t('workflows.notice.created', { count: detail.stages.length }));
      await loadWorkflows();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.createFailed'));
    }
  }

  async function handleStageTransition(stageId: string, status: WorkflowStageStatus, expectedVersion: number) {
    if (!selectedDetail) return;
    setError(null);
    setMessage(null);
    try {
      await updateWorkflowStageApi(selectedDetail.workflow.id, stageId, { status, expectedVersion });
      const refreshed = await fetchWorkflowDetailApi(selectedDetail.workflow.id);
      setSelectedDetail(refreshed);
      setMessage(t('workflows.notice.stageUpdated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.stageUpdateFailed'));
    }
  }

  async function handleLinkRecord(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDetail || !linkEntityId.trim()) return;
    setError(null);
    try {
      await linkWorkflowRecordApi(selectedDetail.workflow.id, {
        stageId: linkStageId || null,
        entityType: linkEntityType,
        entityId: linkEntityId.trim(),
      });
      const refreshed = await fetchWorkflowDetailApi(selectedDetail.workflow.id);
      setSelectedDetail(refreshed);
      setLinkEntityId('');
      setMessage(t('workflows.notice.recordLinked'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.linkFailed'));
    }
  }

  async function handleCreateObservation(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await createExperimentObservationApi({
        experimentId: obsExpId.trim(),
        workflowId: selectedDetail?.workflow.id ?? null,
        variableKey: obsVarKey,
        variableName: obsVarName,
        unit: obsUnit || null,
        dataType: 'numeric',
        isMissing: obsIsMissing,
        valueNumeric: obsIsMissing ? null : Number(obsValueNumeric),
      });
      setMessage(t('workflows.notice.observationSaved'));
      await loadObservations();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.observationSaveFailed'));
    }
  }

  async function handleSyncToDataset() {
    if (!obsExpId.trim() || !syncDatasetId.trim()) {
      setError(t('workflows.error.syncMissingIds'));
      return;
    }
    setError(null);
    try {
      const res = await syncObservationsToDatasetApi({
        experimentId: obsExpId.trim(),
        datasetId: syncDatasetId.trim(),
        workflowId: selectedDetail?.workflow.id ?? null,
      });
      setMessage(t('workflows.notice.observationsSynced', { count: res.syncedCount }));
      await loadObservations();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.syncFailed'));
    }
  }

  async function handleInspectProvenance(e: React.FormEvent) {
    e.preventDefault();
    if (!analysisIdInput.trim()) return;
    setError(null);
    try {
      const res = await fetchAnalysisProvenanceApi(analysisIdInput.trim());
      setProvenance(res.provenance);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.provenanceFailed'));
    }
  }

  async function handleGenerateReport(e: React.FormEvent) {
    e.preventDefault();
    if (!projectId || !analysisIdInput.trim()) {
      setError(t('workflows.error.reportMissingIds'));
      return;
    }
    setError(null);
    try {
      await createScientificReportApi({
        projectId,
        workflowId: selectedDetail?.workflow.id ?? null,
        analysisId: analysisIdInput.trim(),
        reportCode,
        title: reportTitle,
        exportFormat: reportFormat,
      });
      setMessage(t('workflows.notice.reportGenerated'));
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workflows.error.reportFailed'));
    }
  }

  function openWorkflowEditDrawer() {
    if (!selectedDetail) return;
    const wf = selectedDetail.workflow;
    setEditTitle(wf.title);
    setEditDescription(wf.description ?? '');
    setEditStatus(wf.status);
    setEditTargetEndDate(wf.targetEndDate ?? '');
    setEditNotes(wf.notes ?? '');
    setEditEnforceOrder(wf.enforceStageOrder);
    setEditDrawerOpen(true);
  }

  async function handleSaveWorkflowEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDetail) return;
    setEditSubmitting(true);
    setError(null);
    try {
      const res = await updateWorkflowApi(selectedDetail.workflow.id, {
        title: editTitle.trim(),
        description: editDescription.trim() || null,
        status: editStatus,
        targetEndDate: editTargetEndDate.trim() || null,
        notes: editNotes.trim() || null,
        enforceStageOrder: editEnforceOrder,
      });
      setEditDrawerOpen(false);
      setMessage(t('adminCrud.feedback.updated', { label: `${res.workflow.workflowCode} — ${res.workflow.title}` }));
      const detail = await fetchWorkflowDetailApi(res.workflow.id);
      setSelectedDetail(detail);
      await loadWorkflows();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('api.error.requestFailed'));
    } finally {
      setEditSubmitting(false);
    }
  }

  async function handleReopenWorkflow() {
    if (!selectedDetail) return;
    setReopening(true);
    setError(null);
    try {
      const res = await updateWorkflowApi(selectedDetail.workflow.id, { status: 'active' });
      setMessage(t('adminCrud.feedback.reopened', { label: `${res.workflow.workflowCode} — ${res.workflow.title}` }));
      const detail = await fetchWorkflowDetailApi(res.workflow.id);
      setSelectedDetail(detail);
      await loadWorkflows();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('api.error.requestFailed'));
    } finally {
      setReopening(false);
    }
  }

  return (
    <section className="card workflows-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('workflows.heading')}</h2>
          <p className="section-subtitle">
            {formatScientificText(t('workflows.subtitle'))}
          </p>
        </div>
        <div className="section-actions">
          <button type="button" className={subTab === 'workflows' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('workflows')}>
            {t('workflows.tabs.workflows', { count: workflows.length })}
          </button>
          <button type="button" className={subTab === 'observations' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('observations')}>
            {t('workflows.tabs.observations', { count: observations.length })}
          </button>
          <button type="button" className={subTab === 'provenance' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('provenance')}>
            {t('workflows.tabs.provenance')}
          </button>
          <button type="button" className={subTab === 'reports' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('reports')}>
            {t('workflows.tabs.reports', { count: reports.length })}
          </button>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {message && <div className="alert success">{message}</div>}

      {subTab === 'workflows' && (
        <div className="workflows-grid">
          <div className="workflows-col">
            {canMutate && (
              <form onSubmit={handleCreateWorkflow} className="card workflows-form-stack">
                <h3 className="workflows-heading-reset">{t('workflows.createForm.title')}</h3>
                <select aria-label={t('workflows.createForm.projectAria')} value={projectId} onChange={(e) => setProjectId(e.target.value)} required>
                  <option value="">{t('workflows.createForm.projectPlaceholder')}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.title}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={t('workflows.createForm.codePlaceholder')}
                  value={workflowCode}
                  onChange={(e) => setWorkflowCode(e.target.value)}
                  placeholder={t('workflows.createForm.codePlaceholder')}
                  required
                />
                <input
                  aria-label={t('workflows.createForm.titleAria')}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('workflows.createForm.titlePlaceholder')}
                  required
                />
                <select
                  aria-label={t('workflows.createForm.templateAria')}
                  value={templateKey}
                  onChange={(e) => setTemplateKey(e.target.value as 'maize_in_vitro_synthetic_seed' | 'custom')}
                >
                  <option value="maize_in_vitro_synthetic_seed">{t('workflows.createForm.templateMaize')}</option>
                  <option value="custom">{t('workflows.createForm.templateCustom')}</option>
                </select>
                <button type="submit" className="btn-primary">{t('workflows.createForm.submitBtn')}</button>
              </form>
            )}

            <div className="card">
              <h3 className="workflows-heading-top">{t('workflows.list.title')}</h3>
              {loading && <p className="muted">{t('workflows.loading')}</p>}
              {workflows.map((wf) => (
                <div
                  key={wf.id}
                  onClick={() => void fetchWorkflowDetailApi(wf.id).then(setSelectedDetail)}
                  className={`workflows-list-item${selectedDetail?.workflow.id === wf.id ? ' active' : ''}`}
                >
                  <strong className="mono-code">{wf.workflowCode}</strong> — {wf.title}
                  <div className="muted workflows-list-meta">
                    {t('workflows.list.meta', {
                      status: t(WORKFLOW_STATUS_KEYS[wf.status]),
                      completed: wf.completedStages,
                      total: wf.totalStages,
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            {selectedDetail ? (
              <div className="workflows-detail-stack">
                <div className="section-header">
                  <div>
                    <h3 className="workflows-heading-reset">
                      <span className="mono-code">{selectedDetail.workflow.workflowCode}</span> — {selectedDetail.workflow.title}
                    </h3>
                    <div className="muted">
                      {t('workflows.detail.meta', {
                        projectCode: selectedDetail.workflow.projectCode,
                        orderRule: selectedDetail.workflow.enforceStageOrder
                          ? t('workflows.detail.orderActive')
                          : t('workflows.detail.orderFlexible'),
                      })}
                    </div>
                  </div>
                  {(canMutate || isAdmin) && (
                    <div className="section-actions">
                      {canMutate && (
                        <button
                          type="button"
                          className="secondary-btn"
                          data-testid="workflow-edit-btn"
                          onClick={openWorkflowEditDrawer}
                        >
                          {t('adminCrud.actions.edit')}
                        </button>
                      )}
                      {isAdmin &&
                        (selectedDetail.workflow.status === 'completed' ||
                          selectedDetail.workflow.status === 'cancelled') && (
                          <button
                            type="button"
                            className="secondary-btn"
                            data-testid="workflow-reopen-btn"
                            disabled={reopening}
                            onClick={() => void handleReopenWorkflow()}
                          >
                            {t('adminCrud.actions.reopenActive')}
                          </button>
                        )}
                      {isAdmin && (
                        <button
                          type="button"
                          className="ui-btn-danger"
                          data-testid="workflow-delete-btn"
                          onClick={() => setDeleteOpen(true)}
                        >
                          {t('adminCrud.actions.delete')}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {canMutate && (
                  <form onSubmit={handleLinkRecord} className="workflows-link-form">
                    <select aria-label={t('workflows.linkForm.stageAria')} value={linkStageId} onChange={(e) => setLinkStageId(e.target.value)}>
                      <option value="">{t('workflows.linkForm.generalStage')}</option>
                      {selectedDetail.stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          {t('workflows.linkForm.stageOption', { order: s.stageOrder, title: s.title })}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={t('workflows.linkForm.entityTypeAria')}
                      value={linkEntityType}
                      onChange={(e) => setLinkEntityType(e.target.value as WorkflowLinkEntityType)}
                    >
                      {LINK_ENTITY_TYPE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {t(opt.labelKey)}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={t('workflows.linkForm.entityIdAria')}
                      value={linkEntityId}
                      onChange={(e) => setLinkEntityId(e.target.value)}
                      placeholder={t('workflows.linkForm.entityIdPlaceholder')}
                      required
                    />
                    <button type="submit" className="btn-secondary">{t('workflows.linkForm.submitBtn')}</button>
                  </form>
                )}

                <div className="workflows-stages-list">
                  {selectedDetail.stages.map((st) => (
                    <div key={st.id} className="ui-subcard">
                      <div className="workflows-stage-top">
                        <strong>{st.title}</strong>
                        <span className="badge">{t(WORKFLOW_STAGE_STATUS_KEYS[st.status])}</span>
                      </div>
                      {st.description && <div className="muted workflows-stage-desc">{formatScientificText(st.description)}</div>}
                      {canMutate && (
                        <div className="workflows-stage-actions">
                          <button type="button" className="btn-secondary" onClick={() => void handleStageTransition(st.id, 'in_progress', st.version)}>
                            {t('workflows.stage.startBtn')}
                          </button>
                          <button type="button" className="btn-primary" onClick={() => void handleStageTransition(st.id, 'completed', st.version)}>
                            {t('workflows.stage.completeBtn')}
                          </button>
                          <button type="button" className="btn-secondary" onClick={() => void handleStageTransition(st.id, 'skipped', st.version)}>
                            {t('workflows.stage.skipBtn')}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="muted">{t('workflows.detail.selectPrompt')}</p>
            )}
          </div>
        </div>
      )}

      {subTab === 'observations' && (
        <div className="workflows-tab-stack">
          {canMutate && (
            <form onSubmit={handleCreateObservation} className="card workflows-obs-form">
              <input
                aria-label={t('workflows.observations.experimentIdPlaceholder')}
                value={obsExpId}
                onChange={(e) => setObsExpId(e.target.value)}
                placeholder={t('workflows.observations.experimentIdPlaceholder')}
                required
              />
              <input
                aria-label={t('workflows.observations.variableKeyPlaceholder')}
                value={obsVarKey}
                onChange={(e) => setObsVarKey(e.target.value)}
                placeholder={t('workflows.observations.variableKeyPlaceholder')}
                required
              />
              <input
                aria-label={t('workflows.observations.variableNamePlaceholder')}
                value={obsVarName}
                onChange={(e) => setObsVarName(e.target.value)}
                placeholder={t('workflows.observations.variableNamePlaceholder')}
                required
              />
              <input
                aria-label={t('workflows.observations.unitAria')}
                value={obsUnit}
                onChange={(e) => setObsUnit(e.target.value)}
                placeholder={t('workflows.observations.unitPlaceholder')}
                className="workflows-obs-unit"
              />
              <label className="workflows-obs-check">
                <input type="checkbox" checked={obsIsMissing} onChange={(e) => setObsIsMissing(e.target.checked)} />
                {t('workflows.observations.missingLabel')}
              </label>
              {!obsIsMissing && (
                <input
                  aria-label={t('workflows.observations.valueAria')}
                  type="number"
                  step="any"
                  value={obsValueNumeric}
                  onChange={(e) => setObsValueNumeric(e.target.value)}
                  placeholder={t('workflows.observations.valuePlaceholder')}
                  required
                />
              )}
              <button type="submit" className="btn-primary">{t('workflows.observations.addBtn')}</button>
              <input
                aria-label={t('workflows.observations.targetDatasetPlaceholder')}
                value={syncDatasetId}
                onChange={(e) => setSyncDatasetId(e.target.value)}
                placeholder={t('workflows.observations.targetDatasetPlaceholder')}
              />
              <button type="button" className="btn-secondary" onClick={() => void handleSyncToDataset()}>
                {t('workflows.observations.syncBtn')}
              </button>
            </form>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('workflows.observations.col.experiment')}</th>
                  <th>{t('workflows.observations.col.variable')}</th>
                  <th className="col-numeric">{t('workflows.observations.col.value')}</th>
                  <th>{t('workflows.observations.col.status')}</th>
                  <th>{t('workflows.observations.col.datasetSync')}</th>
                </tr>
              </thead>
              <tbody>
                {observations.map((o) => (
                  <tr key={o.id}>
                    <td className="mono-code">{o.experimentCode}</td>
                    <td>{o.variableName} ({o.variableKey})</td>
                    <td className="col-numeric">
                      {o.isMissing
                        ? t('workflows.observations.missingValue')
                        : `${o.valueNumeric ?? o.valueInteger ?? o.valueText ?? '-'} ${o.unit ?? ''}`}
                    </td>
                    <td>{t(OBSERVATION_VALIDITY_KEYS[o.validityStatus])}</td>
                    <td>
                      {o.syncedDatasetId
                        ? t('workflows.observations.synced', { id: o.syncedDatasetId.slice(0, 8) })
                        : t('workflows.observations.pendingSync')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'provenance' && (
        <div className="workflows-tab-stack">
          <form onSubmit={handleInspectProvenance} className="workflows-provenance-form">
            <input
              aria-label={t('workflows.provenance.analysisIdPlaceholder')}
              value={analysisIdInput}
              onChange={(e) => setAnalysisIdInput(e.target.value)}
              placeholder={t('workflows.provenance.analysisIdPlaceholder')}
              required
              className="workflows-provenance-input"
            />
            <button type="submit" className="btn-primary">{t('workflows.provenance.inspectBtn')}</button>
          </form>
          {provenance && (
            <div className="card workflows-provenance-grid">
              <div>
                <strong>{t('workflows.provenance.step1')}</strong>
                <div><span className="mono-code">{provenance.analysis.analysisCode}</span> — {provenance.analysis.title}</div>
                <div className="muted">
                  {t('workflows.provenance.method', { method: provenance.analysis.analysisMethod })}
                </div>
              </div>
              <div>
                <strong>{t('workflows.provenance.step2')}</strong>
                <div><span className="mono-code">{provenance.dataset.datasetCode}</span> (v{provenance.dataset.pinnedRevisionNumber})</div>
                <div className="muted">
                  {t('workflows.provenance.datasetMeta', {
                    current: provenance.dataset.currentRevisionNumber,
                    count: provenance.dataset.observationCount,
                  })}
                </div>
              </div>
              <div>
                <strong>{t('workflows.provenance.step3')}</strong>
                <div>{provenance.experiments.map((e) => e.experimentCode).join(', ') || '-'}</div>
                <div className="muted">
                  {t('workflows.provenance.experimentsMeta', {
                    samples: provenance.samples.length,
                    replicates: provenance.experimentReplicates.length,
                  })}
                </div>
              </div>
              <div>
                <strong>{t('workflows.provenance.step4')}</strong>
                <div>{provenance.plantMaterials.map((m) => `${m.materialCode} (${m.genotypeName ?? m.species})`).join(', ') || '-'}</div>
                <div className="muted">
                  {t('workflows.provenance.materialsMeta', {
                    protocols: provenance.protocols.length,
                    entries: provenance.elnEntries.length,
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'reports' && (
        <div className="workflows-tab-stack">
          {canMutate && (
            <form onSubmit={handleGenerateReport} className="card workflows-report-form">
              <input
                aria-label={t('workflows.reports.analysisIdPlaceholder')}
                value={analysisIdInput}
                onChange={(e) => setAnalysisIdInput(e.target.value)}
                placeholder={t('workflows.reports.analysisIdPlaceholder')}
                required
              />
              <input
                aria-label={t('workflows.reports.codePlaceholder')}
                value={reportCode}
                onChange={(e) => setReportCode(e.target.value)}
                placeholder={t('workflows.reports.codePlaceholder')}
                required
              />
              <input
                aria-label={t('workflows.reports.titlePlaceholder')}
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                placeholder={t('workflows.reports.titlePlaceholder')}
                required
              />
              <select
                aria-label={t('workflows.reports.formatAria')}
                value={reportFormat}
                onChange={(e) => setReportFormat(e.target.value as 'pdf' | 'docx')}
              >
                <option value="pdf">{t('workflows.reports.formatPdf')}</option>
                <option value="docx">{t('workflows.reports.formatDocx')}</option>
              </select>
              <button type="submit" className="btn-primary">{t('workflows.reports.generateBtn')}</button>
            </form>
          )}
          {reports.map((rep) => (
            <div key={rep.id} className="card">
              <strong className="mono-code">{rep.reportCode}</strong> — {rep.title} (v{rep.currentVersion})
              <div className="workflows-report-versions">
                {rep.versions.map((v) => (
                  <a
                    key={v.id}
                    href={buildApiUrl(`/workflows/reports/${encodeURIComponent(rep.id)}/versions/${v.versionNumber}/download`)}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary"
                  >
                    {t('workflows.reports.downloadVersion', {
                      version: v.versionNumber,
                      format: v.exportFormat.toUpperCase(),
                      revision: v.datasetRevisionNumber,
                    })}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {selectedDetail && (
        <Drawer
          open={editDrawerOpen}
          onClose={() => setEditDrawerOpen(false)}
          title={t('adminCrud.workflowEdit.title')}
          subtitle={t('adminCrud.workflowEdit.subtitle')}
          footer={
            <div className="drawer-footer-actions">
              <button
                type="button"
                className="secondary-btn"
                disabled={editSubmitting}
                onClick={() => setEditDrawerOpen(false)}
              >
                {t('adminCrud.actions.cancel')}
              </button>
              <button
                type="submit"
                form="workflow-edit-form"
                className="primary-btn"
                data-testid="workflow-edit-submit-btn"
                disabled={editSubmitting}
              >
                {editSubmitting ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
              </button>
            </div>
          }
        >
          <form
            id="workflow-edit-form"
            className="phase2-drawer-body"
            onSubmit={(e) => void handleSaveWorkflowEdit(e)}
          >
            <label>
              <span>{t('adminCrud.workflowEdit.titleLabel')}</span>
              <input
                type="text"
                required
                data-testid="workflow-edit-title-input"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
            </label>
            <label>
              <span>{t('adminCrud.workflowEdit.statusLabel')}</span>
              <select
                data-testid="workflow-edit-status-select"
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as WorkflowStatus)}
              >
                {(Object.keys(WORKFLOW_STATUS_KEYS) as WorkflowStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {t(WORKFLOW_STATUS_KEYS[st])}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('adminCrud.workflowEdit.targetEndDateLabel')}</span>
              <input
                type="date"
                value={editTargetEndDate}
                onChange={(e) => setEditTargetEndDate(e.target.value)}
              />
            </label>
            <label>
              <span>{t('adminCrud.workflowEdit.descriptionLabel')}</span>
              <textarea
                rows={3}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
              />
            </label>
            <label>
              <span>{t('adminCrud.workflowEdit.notesLabel')}</span>
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
              />
            </label>
            <label className="phase2-checkbox-row">
              <input
                type="checkbox"
                checked={editEnforceOrder}
                onChange={(e) => setEditEnforceOrder(e.target.checked)}
              />
              {t('adminCrud.workflowEdit.enforceStageOrderLabel')}
            </label>
          </form>
        </Drawer>
      )}

      {selectedDetail && (
        <AdminDeleteConfirmDrawer
          open={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          itemLabel={`${selectedDetail.workflow.workflowCode} — ${selectedDetail.workflow.title}`}
          testIdPrefix="workflow"
          onConfirmDelete={async (force) => {
            const target = selectedDetail.workflow;
            await deleteWorkflowApi(target.id, { force });
            setMessage(
              t('adminCrud.feedback.deleted', {
                label: `${target.workflowCode} — ${target.title}`,
              })
            );
            setSelectedDetail(null);
            await loadWorkflows();
          }}
          onArchiveInstead={
            selectedDetail.workflow.status !== 'cancelled'
              ? async () => {
                  const target = selectedDetail.workflow;
                  await updateWorkflowApi(target.id, { status: 'cancelled' });
                  setMessage(
                    t('adminCrud.feedback.archived', {
                      label: `${target.workflowCode} — ${target.title}`,
                    })
                  );
                  const detail = await fetchWorkflowDetailApi(target.id);
                  setSelectedDetail(detail);
                  await loadWorkflows();
                }
              : undefined
          }
        />
      )}
    </section>
  );
}

import { useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import {
  buildApiUrl,
  createExperimentObservationApi,
  createScientificReportApi,
  createWorkflowApi,
  fetchAnalysisProvenanceApi,
  fetchExperimentObservationsApi,
  fetchScientificReportsApi,
  fetchWorkflowDetailApi,
  fetchWorkflowsApi,
  linkWorkflowRecordApi,
  syncObservationsToDatasetApi,
  updateWorkflowStageApi,
} from '../api/client.js';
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

export function WorkflowsSection({ projects, canMutate }: WorkflowsSectionProps) {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'workflows' | 'observations' | 'provenance' | 'reports'>('workflows');
  const [workflows, setWorkflows] = useState<ResearchWorkflowItem[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<WorkflowDetailResponse | null>(null);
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

  return (
    <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>{t('workflows.heading')}</h2>
          <p className="muted" style={{ margin: '0.25rem 0 0' }}>
            {formatScientificText(t('workflows.subtitle'))}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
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
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: '1rem' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {canMutate && (
              <form onSubmit={handleCreateWorkflow} className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <h3 style={{ margin: 0 }}>{t('workflows.createForm.title')}</h3>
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
              <h3 style={{ marginTop: 0 }}>{t('workflows.list.title')}</h3>
              {loading && <p className="muted">{t('workflows.loading')}</p>}
              {workflows.map((wf) => (
                <div
                  key={wf.id}
                  onClick={() => void fetchWorkflowDetailApi(wf.id).then(setSelectedDetail)}
                  style={{
                    padding: '0.6rem',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    marginBottom: '0.4rem',
                    border: selectedDetail?.workflow.id === wf.id ? '2px solid var(--accent)' : '1px solid var(--border-default)',
                  }}
                >
                  <strong>{wf.workflowCode}</strong> — {wf.title}
                  <div className="muted" style={{ fontSize: '0.85rem' }}>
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <h3 style={{ margin: 0 }}>
                  {selectedDetail.workflow.workflowCode} — {selectedDetail.workflow.title}
                </h3>
                <div className="muted">
                  {t('workflows.detail.meta', {
                    projectCode: selectedDetail.workflow.projectCode,
                    orderRule: selectedDetail.workflow.enforceStageOrder
                      ? t('workflows.detail.orderActive')
                      : t('workflows.detail.orderFlexible'),
                  })}
                </div>

                {canMutate && (
                  <form onSubmit={handleLinkRecord} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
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

                <div style={{ maxHeight: '420px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {selectedDetail.stages.map((st) => (
                    <div key={st.id} className="ui-subcard">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                        <strong>{st.title}</strong>
                        <span className="badge">{t(WORKFLOW_STAGE_STATUS_KEYS[st.status])}</span>
                      </div>
                      {st.description && <div className="muted" style={{ fontSize: '0.82rem' }}>{formatScientificText(st.description)}</div>}
                      {canMutate && (
                        <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.4rem' }}>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {canMutate && (
            <form onSubmit={handleCreateObservation} className="card" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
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
                style={{ width: '80px' }}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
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
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('workflows.observations.col.experiment')}</th>
                <th>{t('workflows.observations.col.variable')}</th>
                <th>{t('workflows.observations.col.value')}</th>
                <th>{t('workflows.observations.col.status')}</th>
                <th>{t('workflows.observations.col.datasetSync')}</th>
              </tr>
            </thead>
            <tbody>
              {observations.map((o) => (
                <tr key={o.id}>
                  <td>{o.experimentCode}</td>
                  <td>{o.variableName} ({o.variableKey})</td>
                  <td>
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
      )}

      {subTab === 'provenance' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <form onSubmit={handleInspectProvenance} style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              aria-label={t('workflows.provenance.analysisIdPlaceholder')}
              value={analysisIdInput}
              onChange={(e) => setAnalysisIdInput(e.target.value)}
              placeholder={t('workflows.provenance.analysisIdPlaceholder')}
              required
              style={{ minWidth: '320px' }}
            />
            <button type="submit" className="btn-primary">{t('workflows.provenance.inspectBtn')}</button>
          </form>
          {provenance && (
            <div className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.75rem' }}>
              <div>
                <strong>{t('workflows.provenance.step1')}</strong>
                <div>{provenance.analysis.analysisCode} — {provenance.analysis.title}</div>
                <div className="muted">
                  {t('workflows.provenance.method', { method: provenance.analysis.analysisMethod })}
                </div>
              </div>
              <div>
                <strong>{t('workflows.provenance.step2')}</strong>
                <div>{provenance.dataset.datasetCode} (v{provenance.dataset.pinnedRevisionNumber})</div>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {canMutate && (
            <form onSubmit={handleGenerateReport} className="card" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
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
              <strong>{rep.reportCode}</strong> — {rep.title} (v{rep.currentVersion})
              <div style={{ marginTop: '0.4rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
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
    </section>
  );
}

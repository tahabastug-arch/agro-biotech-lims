import { useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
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
} from '../types/api.js';

interface WorkflowsSectionProps {
  projects: ProjectSummaryItem[];
  canMutate: boolean;
}

export function WorkflowsSection({ projects, canMutate }: WorkflowsSectionProps) {
  const [subTab, setSubTab] = useState<'workflows' | 'observations' | 'provenance' | 'reports'>('workflows');
  const [workflows, setWorkflows] = useState<ResearchWorkflowItem[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<WorkflowDetailResponse | null>(null);
  const [observations, setObservations] = useState<ExperimentObservationItem[]>([]);
  const [reports, setReports] = useState<ScientificReportItem[]>([]);
  const [provenance, setProvenance] = useState<AnalysisProvenanceChain | null>(null);

  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [workflowCode, setWorkflowCode] = useState('WF-MAIZE-001');
  const [title, setTitle] = useState('Mısırda İn Vitro Rejenerasyon ve Sentetik Tohum Çalışması');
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
  const [obsVarName, setObsVarName] = useState('Çimlenme Oranı');
  const [obsUnit, setObsUnit] = useState('%');
  const [obsValueNumeric, setObsValueNumeric] = useState('85');
  const [obsIsMissing, setObsIsMissing] = useState(false);
  const [syncDatasetId, setSyncDatasetId] = useState('');

  // Provenance & Report state
  const [analysisIdInput, setAnalysisIdInput] = useState('');
  const [reportCode, setReportCode] = useState('RPT-MAIZE-001');
  const [reportTitle, setReportTitle] = useState('Mısır İn Vitro Rejenerasyon Bilimsel Raporu');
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
      setError(err instanceof Error ? err.message : 'İş akışları yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }

  async function loadObservations() {
    try {
      const res = await fetchExperimentObservationsApi();
      setObservations(res.observations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gözlemler yüklenemedi.');
    }
  }

  async function loadReports() {
    try {
      const res = await fetchScientificReportsApi();
      setReports(res.reports);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Raporlar yüklenemedi.');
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
      setError('Lütfen bir proje seçin.');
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
      setMessage(`İş akışı oluşturuldu (${detail.stages.length} aşama).`);
      await loadWorkflows();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'İş akışı oluşturulamadı.');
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
      setMessage('Aşama durumu güncellendi.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Aşama güncellenemedi.');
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
      setMessage('Kayıt iş akışına bağlandı.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kayıt bağlanamadı.');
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
      setMessage('Deney gözlemi kaydedildi.');
      await loadObservations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gözlem kaydedilemedi.');
    }
  }

  async function handleSyncToDataset() {
    if (!obsExpId.trim() || !syncDatasetId.trim()) {
      setError('Aktarım için Deney ID ve Hedef Veri Seti ID girin.');
      return;
    }
    setError(null);
    try {
      const res = await syncObservationsToDatasetApi({
        experimentId: obsExpId.trim(),
        datasetId: syncDatasetId.trim(),
        workflowId: selectedDetail?.workflow.id ?? null,
      });
      setMessage(`${res.syncedCount} gözlem bilimsel veri setine aktarıldı.`);
      await loadObservations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Veri setine aktarım başarısız.');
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
      setError(err instanceof Error ? err.message : 'İzlenebilirlik zinciri alınamadı.');
    }
  }

  async function handleGenerateReport(e: React.FormEvent) {
    e.preventDefault();
    if (!projectId || !analysisIdInput.trim()) {
      setError('Rapor için Proje ve Analiz ID gereklidir.');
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
      setMessage('Bilimsel rapor üretildi ve arşivlendi.');
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rapor üretilemedi.');
    }
  }

  return (
    <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>Uçtan Uca Bilimsel İş Akışları ve İzlenebilirlik (Y14)</h2>
          <p className="muted" style={{ margin: '0.25rem 0 0' }}>
            {formatScientificText(
              'Genetik materyalden in vitro kültür, deney gözlemi, bilimsel veri seti, veri özeti ve PDF/DOCX raporlamaya kadar tam izlenebilirlik.'
            )}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className={subTab === 'workflows' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('workflows')}>
            İş Akışları ({workflows.length})
          </button>
          <button type="button" className={subTab === 'observations' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('observations')}>
            Deney Gözlemleri ({observations.length})
          </button>
          <button type="button" className={subTab === 'provenance' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('provenance')}>
            Veri İzlenebilirliği
          </button>
          <button type="button" className={subTab === 'reports' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSubTab('reports')}>
            Bilimsel Raporlar ({reports.length})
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
                <h3 style={{ margin: 0 }}>Yeni Araştırma İş Akışı</h3>
                <select aria-label="Proje Seçimi" value={projectId} onChange={(e) => setProjectId(e.target.value)} required>
                  <option value="">Proje Seçin...</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.title}
                    </option>
                  ))}
                </select>
                <input aria-label="İş Akışı Kodu" value={workflowCode} onChange={(e) => setWorkflowCode(e.target.value)} placeholder="İş Akışı Kodu" required />
                <input aria-label="İş Akışı Başlığı" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Başlık" required />
                <select aria-label="İş Akışı Şablonu" value={templateKey} onChange={(e) => setTemplateKey(e.target.value as 'maize_in_vitro_synthetic_seed' | 'custom')}>
                  <option value="maize_in_vitro_synthetic_seed">Şablon: Mısır İn Vitro Rejenerasyon & Sentetik Tohum (19 Aşama)</option>
                  <option value="custom">Standart 3 Aşamalı İş Akışı</option>
                </select>
                <button type="submit" className="btn-primary">İş Akışı Oluştur</button>
              </form>
            )}

            <div className="card">
              <h3 style={{ marginTop: 0 }}>Kayıtlı İş Akışları</h3>
              {loading && <p className="muted">Yükleniyor...</p>}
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
                    Durum: {wf.status} | İlerleme: {wf.completedStages}/{wf.totalStages} aşama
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
                  Proje: {selectedDetail.workflow.projectCode} | Sıralı Aşama Kuralı: {selectedDetail.workflow.enforceStageOrder ? 'Aktif' : 'Esnek'}
                </div>

                {canMutate && (
                  <form onSubmit={handleLinkRecord} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <select aria-label="İş Akışı Aşaması" value={linkStageId} onChange={(e) => setLinkStageId(e.target.value)}>
                      <option value="">Genel İş Akışı Bağlantısı</option>
                      {selectedDetail.stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          Aşama {s.stageOrder}: {s.title}
                        </option>
                      ))}
                    </select>
                    <select aria-label="Bağlanacak Kayıt Türü" value={linkEntityType} onChange={(e) => setLinkEntityType(e.target.value as WorkflowLinkEntityType)}>
                      <option value="plant_material">Bitkisel Materyal</option>
                      <option value="seed_lot">Tohum Lotu</option>
                      <option value="in_vitro_culture">İn Vitro Kültür</option>
                      <option value="sample">Numune</option>
                      <option value="experiment">Deney</option>
                      <option value="protocol_version">Protokol Sürümü</option>
                      <option value="eln_entry">ELN Kaydı</option>
                      <option value="inventory_lot">Stok Lotu</option>
                      <option value="equipment">Cihaz</option>
                      <option value="dataset">Veri Seti</option>
                      <option value="analysis">İstatistiksel Analiz</option>
                    </select>
                    <input aria-label="Bağlanacak Kayıt UUID" value={linkEntityId} onChange={(e) => setLinkEntityId(e.target.value)} placeholder="Kayıt UUID" required />
                    <button type="submit" className="btn-secondary">Kayıt Bağla</button>
                  </form>
                )}

                <div style={{ maxHeight: '420px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {selectedDetail.stages.map((st) => (
                    <div key={st.id} className="ui-subcard">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                        <strong>{st.title}</strong>
                        <span className="badge">{st.status}</span>
                      </div>
                      {st.description && <div className="muted" style={{ fontSize: '0.82rem' }}>{formatScientificText(st.description)}</div>}
                      {canMutate && (
                        <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.4rem' }}>
                          <button type="button" className="btn-secondary" onClick={() => void handleStageTransition(st.id, 'in_progress', st.version)}>
                            Başlat
                          </button>
                          <button type="button" className="btn-primary" onClick={() => void handleStageTransition(st.id, 'completed', st.version)}>
                            Tamamla
                          </button>
                          <button type="button" className="btn-secondary" onClick={() => void handleStageTransition(st.id, 'skipped', st.version)}>
                            Atla
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="muted">Detaylarını görüntülemek için sol listeden bir iş akışı seçin.</p>
            )}
          </div>
        </div>
      )}

      {subTab === 'observations' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {canMutate && (
            <form onSubmit={handleCreateObservation} className="card" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <input aria-label="Deney UUID" value={obsExpId} onChange={(e) => setObsExpId(e.target.value)} placeholder="Deney UUID" required />
              <input aria-label="Değişken Kodu" value={obsVarKey} onChange={(e) => setObsVarKey(e.target.value)} placeholder="Değişken Kodu" required />
              <input aria-label="Değişken Adı" value={obsVarName} onChange={(e) => setObsVarName(e.target.value)} placeholder="Değişken Adı" required />
              <input aria-label="Ölçüm Birimi" value={obsUnit} onChange={(e) => setObsUnit(e.target.value)} placeholder="Birim" style={{ width: '80px' }} />
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                <input type="checkbox" checked={obsIsMissing} onChange={(e) => setObsIsMissing(e.target.checked)} />
                Eksik Veri (NA)
              </label>
              {!obsIsMissing && (
                <input aria-label="Gözlem Değeri" type="number" step="any" value={obsValueNumeric} onChange={(e) => setObsValueNumeric(e.target.value)} placeholder="Değer (0 geçerlidir)" required />
              )}
              <button type="submit" className="btn-primary">Gözlem Ekle</button>
              <input aria-label="Hedef Veri Seti UUID" value={syncDatasetId} onChange={(e) => setSyncDatasetId(e.target.value)} placeholder="Hedef Veri Seti UUID" />
              <button type="button" className="btn-secondary" onClick={() => void handleSyncToDataset()}>Veri Setine Aktar</button>
            </form>
          )}
          <table className="data-table">
            <thead>
              <tr>
                <th>Deney</th>
                <th>Değişken</th>
                <th>Değer</th>
                <th>Durum</th>
                <th>Veri Seti Aktarımı</th>
              </tr>
            </thead>
            <tbody>
              {observations.map((o) => (
                <tr key={o.id}>
                  <td>{o.experimentCode}</td>
                  <td>{o.variableName} ({o.variableKey})</td>
                  <td>{o.isMissing ? 'EKSIK (NA)' : `${o.valueNumeric ?? o.valueInteger ?? o.valueText ?? '-'} ${o.unit ?? ''}`}</td>
                  <td>{o.validityStatus}</td>
                  <td>{o.syncedDatasetId ? `Aktarıldı (${o.syncedDatasetId.slice(0, 8)})` : 'Bekliyor'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'provenance' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <form onSubmit={handleInspectProvenance} style={{ display: 'flex', gap: '0.5rem' }}>
            <input aria-label="İstatistiksel Analiz UUID" value={analysisIdInput} onChange={(e) => setAnalysisIdInput(e.target.value)} placeholder="İstatistiksel Analiz UUID" required style={{ minWidth: '320px' }} />
            <button type="submit" className="btn-primary">İzlenebilirlik Zincirini Çözümle</button>
          </form>
          {provenance && (
            <div className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.75rem' }}>
              <div>
                <strong>1. Analiz</strong>
                <div>{provenance.analysis.analysisCode} — {provenance.analysis.title}</div>
                <div className="muted">Yöntem: {provenance.analysis.analysisMethod}</div>
              </div>
              <div>
                <strong>2. Sabit Veri Seti Revizyonu</strong>
                <div>{provenance.dataset.datasetCode} (v{provenance.dataset.pinnedRevisionNumber})</div>
                <div className="muted">Güncel: v{provenance.dataset.currentRevisionNumber} | Gözlem: {provenance.dataset.observationCount}</div>
              </div>
              <div>
                <strong>3. Deneyler ve Numuneler</strong>
                <div>{provenance.experiments.map((e) => e.experimentCode).join(', ') || '-'}</div>
                <div className="muted">Numune: {provenance.samples.length} | Tekerrür: {provenance.experimentReplicates.length}</div>
              </div>
              <div>
                <strong>4. Genetik Materyal & ELN</strong>
                <div>{provenance.plantMaterials.map((m) => `${m.materialCode} (${m.genotypeName ?? m.species})`).join(', ') || '-'}</div>
                <div className="muted">Protokol: {provenance.protocols.length} | ELN: {provenance.elnEntries.length}</div>
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'reports' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {canMutate && (
            <form onSubmit={handleGenerateReport} className="card" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input aria-label="Analiz UUID" value={analysisIdInput} onChange={(e) => setAnalysisIdInput(e.target.value)} placeholder="Analiz UUID" required />
              <input aria-label="Rapor Kodu" value={reportCode} onChange={(e) => setReportCode(e.target.value)} placeholder="Rapor Kodu" required />
              <input aria-label="Rapor Başlığı" value={reportTitle} onChange={(e) => setReportTitle(e.target.value)} placeholder="Rapor Başlığı" required />
              <select aria-label="Rapor Formatı" value={reportFormat} onChange={(e) => setReportFormat(e.target.value as 'pdf' | 'docx')}>
                <option value="pdf">PDF (.pdf)</option>
                <option value="docx">Word (.docx)</option>
              </select>
              <button type="submit" className="btn-primary">Bilimsel Rapor Üret</button>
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
                    v{v.versionNumber} ({v.exportFormat.toUpperCase()}) İndir — Rev v{v.datasetRevisionNumber}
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

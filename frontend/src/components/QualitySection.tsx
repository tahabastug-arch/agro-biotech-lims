import React, { useCallback, useEffect, useState } from 'react';
import {
  completeInternalAuditApi,
  createAuditFindingApi,
  createChangeControlApi,
  createControlledDocumentApi,
  createControlledDocumentVersionApi,
  createInternalAuditApi,
  createQualityCapaApi,
  createQualityEventApi,
  createQualityRiskAssessmentApi,
  createQualityRootCauseApi,
  downloadQualityEventsCsvApi,
  fetchAuditFindingsApi,
  fetchChangeControlsApi,
  fetchControlledDocumentsApi,
  fetchControlledDocumentVersionsApi,
  fetchInternalAuditsApi,
  fetchQualityCapasApi,
  fetchQualityDashboardApi,
  fetchQualityEventDetailApi,
  fetchQualityEventsApi,
  fetchQualityNotificationsApi,
  fetchQualitySuggestionsApi,
  markQualityNotificationReadApi,
  transitionChangeControlApi,
  transitionControlledDocumentVersionApi,
  transitionQualityCapaApi,
  transitionQualityEventApi,
} from '../api/client.js';
import type {
  ControlledDocumentItem,
  ControlledDocumentType,
  ControlledDocumentVersionItem,
  LabRole,
  ProjectSummaryItem,
  QualityAuditFindingItem,
  QualityAuditFindingSeverity,
  QualityCapaActionType,
  QualityCapaItem,
  QualityChangeControlItem,
  QualityChangeControlType,
  QualityDashboardSummary,
  QualityEventDetailResponse,
  QualityEventItem,
  QualityEventStatus,
  QualityEventType,
  QualityInternalAuditItem,
  QualityNotificationItem,
  QualityPriority,
  QualityRootCauseMethod,
  QualitySeverity,
  QualitySuggestionItem,
} from '../types/api.js';

interface QualitySectionProps {
  labId: string;
  userRole: LabRole;
  projects: ProjectSummaryItem[];
}

type QualitySubTab = 'dashboard' | 'events' | 'capas' | 'changes' | 'audits' | 'documents';

const WRITE_ROLES: ReadonlySet<LabRole> = new Set([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
]);

const APPROVER_ROLES: ReadonlySet<LabRole> = new Set(['lab_admin', 'principal_investigator']);

const EVENT_TYPE_LABELS: Record<QualityEventType, string> = {
  nonconformity: 'Uygunsuzluk',
  deviation: 'Sapma',
  incident: 'Olay / Kaza',
  contamination: 'Kontaminasyon',
  equipment_failure: 'Cihaz Arızası',
  storage_excursion: 'Depolama Sapması',
  documentation_error: 'Dokümantasyon Hatası',
  data_integrity_issue: 'Veri Bütünlüğü Sorunu',
  other: 'Diğer',
};

const EVENT_STATUS_LABELS: Record<QualityEventStatus, string> = {
  open: 'Açık',
  under_review: 'İncelemede',
  investigation: 'Araştırılıyor',
  action_required: 'Aksiyon Gerekli',
  verification: 'Doğrulama',
  closed: 'Kapatıldı',
  rejected: 'Reddedildi',
};

const SEVERITY_LABELS: Record<QualitySeverity, string> = {
  low: 'Düşük',
  medium: 'Orta',
  high: 'Yüksek',
  critical: 'Kritik',
};

const CAPA_STATUS_LABELS: Record<string, string> = {
  planned: 'Planlandı',
  in_progress: 'Devam Ediyor',
  completed: 'Tamamlandı',
  verified: 'Doğrulandı',
  ineffective: 'Etkin Değil',
  cancelled: 'İptal',
};

const CHANGE_STATUS_LABELS: Record<string, string> = {
  draft: 'Taslak',
  submitted: 'Gönderildi',
  under_review: 'İncelemede',
  approved: 'Onaylandı',
  rejected: 'Reddedildi',
  implementing: 'Uygulanıyor',
  verification: 'Doğrulama',
  closed: 'Kapatıldı',
  cancelled: 'İptal',
};

const DOC_STATUS_LABELS: Record<string, string> = {
  draft: 'Taslak',
  under_review: 'İncelemede',
  approved: 'Onaylandı',
  effective: 'Yürürlükte',
  obsolete: 'Geçersiz',
  archived: 'Arşiv',
};

export function QualitySection({
  labId,
  userRole,
  projects,
}: QualitySectionProps): React.JSX.Element {
  const canWrite = WRITE_ROLES.has(userRole);
  const canApprove = APPROVER_ROLES.has(userRole);

  const [subTab, setSubTab] = useState<QualitySubTab>('dashboard');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Dashboard / Notifications / Suggestions
  const [dashboard, setDashboard] = useState<QualityDashboardSummary | null>(null);
  const [notifications, setNotifications] = useState<QualityNotificationItem[]>([]);
  const [suggestions, setSuggestions] = useState<QualitySuggestionItem[]>([]);

  // Quality Events
  const [events, setEvents] = useState<QualityEventItem[]>([]);
  const [eventSearch, setEventSearch] = useState('');
  const [eventStatusFilter, setEventStatusFilter] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState('');
  const [selectedEventDetail, setSelectedEventDetail] = useState<QualityEventDetailResponse | null>(null);
  const [showNewEventForm, setShowNewEventForm] = useState(false);
  const [newEventForm, setNewEventForm] = useState({
    eventCode: '',
    projectId: '',
    eventType: 'deviation' as QualityEventType,
    title: '',
    description: '',
    severity: 'medium' as QualitySeverity,
    priority: 'medium' as QualityPriority,
    impactArea: '',
  });
  const [eventTransitionNotes, setEventTransitionNotes] = useState('');

  // Risk & RCA & CAPA inside Event Detail
  const [riskForm, setRiskForm] = useState({
    likelihood: 3,
    impact: 3,
    detectability: 3,
    rationale: '',
    mitigationRecommendation: '',
  });
  const [rcaForm, setRcaForm] = useState({
    method: '5_why' as QualityRootCauseMethod,
    investigationQuestion: '',
    rootCause: '',
    evidenceAndNotes: '',
    conclusion: '',
    completeImmediately: false,
  });
  const [capaForm, setCapaForm] = useState({
    capaCode: '',
    actionType: 'corrective' as QualityCapaActionType,
    description: '',
    targetDueDate: '',
  });

  // CAPAs tab
  const [capas, setCapas] = useState<QualityCapaItem[]>([]);
  const [overdueOnly, setOverdueOnly] = useState(false);

  // Change Controls tab
  const [changeControls, setChangeControls] = useState<QualityChangeControlItem[]>([]);
  const [showNewChangeForm, setShowNewChangeForm] = useState(false);
  const [newChangeForm, setNewChangeForm] = useState({
    changeCode: '',
    changeType: 'sop_protocol' as QualityChangeControlType,
    title: '',
    justification: '',
    currentState: '',
    proposedState: '',
    impactAnalysis: '',
    projectId: '',
  });

  // Audits & Findings tab
  const [audits, setAudits] = useState<QualityInternalAuditItem[]>([]);
  const [selectedAuditId, setSelectedAuditId] = useState<string | null>(null);
  const [auditFindings, setAuditFindings] = useState<QualityAuditFindingItem[]>([]);
  const [showNewAuditForm, setShowNewAuditForm] = useState(false);
  const [newAuditForm, setNewAuditForm] = useState({
    auditCode: '',
    title: '',
    auditType: 'İç Denetim',
    scope: '',
    plannedDate: '',
  });
  const [newFindingForm, setNewFindingForm] = useState({
    findingCode: '',
    title: '',
    severity: 'minor' as QualityAuditFindingSeverity,
    description: '',
    evidence: '',
    convertToQualityEvent: false,
  });

  // Controlled Documents tab
  const [documents, setDocuments] = useState<ControlledDocumentItem[]>([]);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [docVersions, setDocVersions] = useState<ControlledDocumentVersionItem[]>([]);
  const [showNewDocForm, setShowNewDocForm] = useState(false);
  const [newDocForm, setNewDocForm] = useState({
    documentCode: '',
    title: '',
    documentType: 'sop' as ControlledDocumentType,
    contentSummary: '',
    reviewDueDate: '',
  });
  const [newDocVerForm, setNewDocVerForm] = useState({
    contentSummary: '',
    changeDescription: '',
    reviewDueDate: '',
  });

  const loadDashboardData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashRes, notifRes, sugRes] = await Promise.all([
        fetchQualityDashboardApi(),
        fetchQualityNotificationsApi(),
        fetchQualitySuggestionsApi(),
      ]);
      setDashboard(dashRes.summary);
      setNotifications(notifRes.notifications);
      setSuggestions(sugRes.suggestions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kalite panosu yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchQualityEventsApi({
        search: eventSearch.trim() || undefined,
        status: eventStatusFilter || undefined,
        eventType: eventTypeFilter || undefined,
        pageSize: 50,
      });
      setEvents(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kalite olayları yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [eventSearch, eventStatusFilter, eventTypeFilter]);

  const loadEventDetail = useCallback(async (eventId: string) => {
    try {
      const detail = await fetchQualityEventDetailApi(eventId);
      setSelectedEventDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Olay detayı alınamadı.');
    }
  }, []);

  const loadCapas = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchQualityCapasApi({ overdueOnly });
      setCapas(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CAPA listesi yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [overdueOnly]);

  const loadChangeControls = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchChangeControlsApi();
      setChangeControls(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Değişiklik kontrolleri yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAudits = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchInternalAuditsApi();
      setAudits(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'İç denetimler yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAuditFindings = useCallback(async (auditId: string) => {
    try {
      const res = await fetchAuditFindingsApi(auditId);
      setAuditFindings(res.findings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Denetim bulguları yüklenemedi.');
    }
  }, []);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchControlledDocumentsApi();
      setDocuments(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kontrollü dokümanlar yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDocVersions = useCallback(async (docId: string) => {
    try {
      const res = await fetchControlledDocumentVersionsApi(docId);
      setDocVersions(res.versions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Doküman versiyonları yüklenemedi.');
    }
  }, []);

  useEffect(() => {
    setSelectedEventDetail(null);
    setSelectedAuditId(null);
    setSelectedDocId(null);
    if (subTab === 'dashboard') void loadDashboardData();
    else if (subTab === 'events') void loadEvents();
    else if (subTab === 'capas') void loadCapas();
    else if (subTab === 'changes') void loadChangeControls();
    else if (subTab === 'audits') void loadAudits();
    else if (subTab === 'documents') void loadDocuments();
  }, [labId, subTab, loadDashboardData, loadEvents, loadCapas, loadChangeControls, loadAudits, loadDocuments]);

  async function handleExportCsv() {
    try {
      const csv = await downloadQualityEventsCsvApi();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kalite-olaylari-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV indirilemedi.');
    }
  }

  async function handleCreateEventFromSuggestion(s: QualitySuggestionItem) {
    setError(null);
    setNotice(null);
    try {
      const code = `QE-${Date.now().toString().slice(-6)}`;
      await createQualityEventApi({
        eventCode: code,
        eventType: s.suggestedEventType,
        title: s.title,
        description: s.description,
        severity: s.suggestedSeverity,
        sourceModule: s.sourceModule,
        sourceRecordType: s.sourceRecordType,
        sourceRecordId: s.sourceRecordId,
        sourceEventKey: s.sourceEventKey,
      });
      setNotice(`Öneriden kalite olayı oluşturuldu (${code}).`);
      await loadDashboardData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Öneriden olay oluşturulamadı.');
    }
  }

  async function handleCreateEvent(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await createQualityEventApi({
        eventCode: newEventForm.eventCode,
        projectId: newEventForm.projectId || null,
        eventType: newEventForm.eventType,
        title: newEventForm.title,
        description: newEventForm.description,
        severity: newEventForm.severity,
        priority: newEventForm.priority,
        impactArea: newEventForm.impactArea || null,
      });
      setShowNewEventForm(false);
      setNewEventForm({
        eventCode: '',
        projectId: '',
        eventType: 'deviation',
        title: '',
        description: '',
        severity: 'medium',
        priority: 'medium',
        impactArea: '',
      });
      setNotice('Kalite olayı kaydedildi.');
      await loadEvents();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kalite olayı oluşturulamadı.');
    }
  }

  async function handleEventTransition(eventId: string, toStatus: QualityEventStatus) {
    setError(null);
    try {
      await transitionQualityEventApi(eventId, {
        toStatus,
        notes: eventTransitionNotes.trim() || null,
      });
      setEventTransitionNotes('');
      await Promise.all([loadEventDetail(eventId), loadEvents()]);
      setNotice(`Olay durumu "${EVENT_STATUS_LABELS[toStatus]}" olarak güncellendi.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Durum geçişi başarısız.');
    }
  }

  async function handleAddRiskAssessment(e: React.FormEvent, eventId: string) {
    e.preventDefault();
    setError(null);
    try {
      await createQualityRiskAssessmentApi(eventId, {
        likelihood: Number(riskForm.likelihood),
        impact: Number(riskForm.impact),
        detectability: Number(riskForm.detectability),
        rationale: riskForm.rationale || null,
        mitigationRecommendation: riskForm.mitigationRecommendation || null,
      });
      setRiskForm({ likelihood: 3, impact: 3, detectability: 3, rationale: '', mitigationRecommendation: '' });
      await loadEventDetail(eventId);
      setNotice('FMEA risk değerlendirmesi kaydedildi.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Risk değerlendirmesi kaydedilemedi.');
    }
  }

  async function handleAddRca(e: React.FormEvent, eventId: string) {
    e.preventDefault();
    setError(null);
    try {
      await createQualityRootCauseApi(eventId, {
        method: rcaForm.method,
        investigationQuestion: rcaForm.investigationQuestion,
        rootCause: rcaForm.rootCause || null,
        evidenceAndNotes: rcaForm.evidenceAndNotes || null,
        conclusion: rcaForm.conclusion || null,
        completeImmediately: rcaForm.completeImmediately,
      });
      setRcaForm({
        method: '5_why',
        investigationQuestion: '',
        rootCause: '',
        evidenceAndNotes: '',
        conclusion: '',
        completeImmediately: false,
      });
      await loadEventDetail(eventId);
      setNotice('Kök neden analizi kaydedildi.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kök neden analizi kaydedilemedi.');
    }
  }

  async function handleAddCapa(e: React.FormEvent, eventId: string) {
    e.preventDefault();
    setError(null);
    try {
      await createQualityCapaApi(eventId, {
        capaCode: capaForm.capaCode,
        actionType: capaForm.actionType,
        description: capaForm.description,
        targetDueDate: capaForm.targetDueDate,
      });
      setCapaForm({ capaCode: '', actionType: 'corrective', description: '', targetDueDate: '' });
      await loadEventDetail(eventId);
      setNotice('CAPA aksiyonu oluşturuldu.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CAPA oluşturulamadı.');
    }
  }

  async function handleCapaTransition(capaId: string, toStatus: string) {
    setError(null);
    try {
      const payload: {
        toStatus: string;
        completionEvidence?: string;
        effectivenessEvaluation?: string;
      } = { toStatus };
      if (toStatus === 'completed') {
        payload.completionEvidence = 'Uygulama tamamlandı ve kayıt altına alındı.';
      }
      if (toStatus === 'verified' || toStatus === 'ineffective') {
        payload.effectivenessEvaluation =
          toStatus === 'verified' ? 'Etkinlik doğrulaması başarılı.' : 'Etkinlik yetersiz bulundu.';
      }
      await transitionQualityCapaApi(capaId, payload);
      if (selectedEventDetail) {
        await loadEventDetail(selectedEventDetail.event.id);
      }
      if (subTab === 'capas') {
        await loadCapas();
      }
      setNotice(`CAPA durumu "${CAPA_STATUS_LABELS[toStatus] ?? toStatus}" olarak güncellendi.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CAPA durumu güncellenemedi.');
    }
  }

  async function handleCreateChangeControl(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await createChangeControlApi({
        changeCode: newChangeForm.changeCode,
        changeType: newChangeForm.changeType,
        title: newChangeForm.title,
        justification: newChangeForm.justification,
        currentState: newChangeForm.currentState,
        proposedState: newChangeForm.proposedState,
        impactAnalysis: newChangeForm.impactAnalysis || null,
        projectId: newChangeForm.projectId || null,
      });
      setShowNewChangeForm(false);
      setNewChangeForm({
        changeCode: '',
        changeType: 'sop_protocol',
        title: '',
        justification: '',
        currentState: '',
        proposedState: '',
        impactAnalysis: '',
        projectId: '',
      });
      await loadChangeControls();
      setNotice('Değişiklik kontrolü kaydı oluşturuldu.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Değişiklik kontrolü oluşturulamadı.');
    }
  }

  async function handleChangeTransition(id: string, toStatus: string) {
    setError(null);
    try {
      await transitionChangeControlApi(id, {
        toStatus,
        verificationResult: toStatus === 'verification' ? 'Değişiklik doğrulandı.' : undefined,
      });
      await loadChangeControls();
      setNotice(`Değişiklik durumu "${CHANGE_STATUS_LABELS[toStatus] ?? toStatus}" olarak güncellendi.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Değişiklik geçişi başarısız.');
    }
  }

  async function handleCreateAudit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await createInternalAuditApi({
        auditCode: newAuditForm.auditCode,
        title: newAuditForm.title,
        auditType: newAuditForm.auditType,
        scope: newAuditForm.scope,
        plannedDate: newAuditForm.plannedDate,
      });
      setShowNewAuditForm(false);
      setNewAuditForm({ auditCode: '', title: '', auditType: 'İç Denetim', scope: '', plannedDate: '' });
      await loadAudits();
      setNotice('İç denetim planlandı.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'İç denetim oluşturulamadı.');
    }
  }

  async function handleAddFinding(e: React.FormEvent, auditId: string) {
    e.preventDefault();
    setError(null);
    try {
      await createAuditFindingApi(auditId, newFindingForm);
      setNewFindingForm({
        findingCode: '',
        title: '',
        severity: 'minor',
        description: '',
        evidence: '',
        convertToQualityEvent: false,
      });
      await Promise.all([loadAuditFindings(auditId), loadAudits()]);
      setNotice('Denetim bulgusu eklendi.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Denetim bulgusu eklenemedi.');
    }
  }

  async function handleCreateDoc(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await createControlledDocumentApi({
        documentCode: newDocForm.documentCode,
        title: newDocForm.title,
        documentType: newDocForm.documentType,
        contentSummary: newDocForm.contentSummary,
        reviewDueDate: newDocForm.reviewDueDate || null,
      });
      setShowNewDocForm(false);
      setNewDocForm({ documentCode: '', title: '', documentType: 'sop', contentSummary: '', reviewDueDate: '' });
      await loadDocuments();
      setNotice('Kontrollü doküman oluşturuldu.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Doküman oluşturulamadı.');
    }
  }

  async function handleAddDocVersion(e: React.FormEvent, docId: string) {
    e.preventDefault();
    setError(null);
    try {
      await createControlledDocumentVersionApi(docId, {
        contentSummary: newDocVerForm.contentSummary,
        changeDescription: newDocVerForm.changeDescription,
        reviewDueDate: newDocVerForm.reviewDueDate || null,
      });
      setNewDocVerForm({ contentSummary: '', changeDescription: '', reviewDueDate: '' });
      await Promise.all([loadDocVersions(docId), loadDocuments()]);
      setNotice('Yeni doküman versiyonu oluşturuldu.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Yeni versiyon oluşturulamadı.');
    }
  }

  return (
    <section className="panel-card">
      <div className="panel-header-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>Kalite Yönetimi (QMS)</h2>
          <p className="section-desc">
            Sapmalar, uygunsuzluklar, FMEA risk analizi, kök neden, CAPA, değişiklik kontrolü, iç denetim ve kontrollü dokümanlar
          </p>
        </div>
        <button type="button" className="btn-secondary" onClick={() => void handleExportCsv()}>
          Kalite Olayları CSV İndir
        </button>
      </div>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '1rem', marginBottom: '1rem' }}>
        {(
          [
            ['dashboard', 'Kalite Panosu'],
            ['events', 'Kalite Olayları'],
            ['capas', 'CAPA Takibi'],
            ['changes', 'Değişiklik Kontrolü'],
            ['audits', 'İç Denetimler'],
            ['documents', 'Kontrollü Dokümanlar'],
          ] as Array<[QualitySubTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`module-tab-btn ${subTab === key ? 'active' : ''}`}
            onClick={() => setSubTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="error-banner" style={{ marginBottom: '1rem' }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="ui-notice-success">
          {notice}
        </div>
      )}
      {loading && <p>Yükleniyor...</p>}

      {subTab === 'dashboard' && dashboard && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
            <div className="metric-card">
              <div className="metric-label">Açık Kalite Olayları</div>
              <div className="metric-value">{dashboard.openEventsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Yüksek / Kritik Riskli</div>
              <div className="metric-value">{dashboard.highRiskEventsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Gecikmiş CAPA</div>
              <div className="metric-value">{dashboard.overdueCapaCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Bekleyen Değişiklikler</div>
              <div className="metric-value">{dashboard.pendingChangeControlsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Yaklaşan Doküman Gözden Geçirme</div>
              <div className="metric-value">{dashboard.upcomingDocumentReviewsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Açık İç Denetim</div>
              <div className="metric-value">{dashboard.openAuditsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">CAPA Tamamlanma Oranı</div>
              <div className="metric-value">%{dashboard.capaCompletionRatePercent}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Ort. Kapanış Süresi</div>
              <div className="metric-value">
                {dashboard.averageClosureDays !== null ? `${dashboard.averageClosureDays} gün` : '—'}
              </div>
            </div>
          </div>

          <div>
            <h3>Modüller Arası Kalite Önerileri ({suggestions.length})</h3>
            {suggestions.length === 0 ? (
              <p className="muted-text">Şu anda otomatik kalite olayı önerisi bulunmuyor.</p>
            ) : (
              <div style={{ display: 'grid', gap: '0.6rem' }}>
                {suggestions.map((s) => (
                  <div key={s.sourceEventKey} className="ui-list-row">
                    <div>
                      <strong>{s.title}</strong>{' '}
                      <span className="small-text muted-text">
                        [{s.sourceModule} · {SEVERITY_LABELS[s.suggestedSeverity]}]
                      </span>
                      <div className="small-text muted-text">{s.description}</div>
                    </div>
                    {canWrite && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => void handleCreateEventFromSuggestion(s)}
                      >
                        Kalite Olayına Dönüştür
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h3>Kalite Bildirimleri ({notifications.filter((n) => !n.isRead).length} okunmamış)</h3>
            {notifications.length === 0 ? (
              <p className="muted-text">Bildirim bulunmuyor.</p>
            ) : (
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                {notifications.map((n) => (
                  <div
                    key={n.id}
                    className={n.isRead ? 'ui-list-row ui-row-read' : 'ui-list-row ui-row-unread-warn'}
                  >
                    <div>
                      <strong>{n.title}</strong>
                      <div className="small-text muted-text">{n.message}</div>
                    </div>
                    {!n.isRead && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await markQualityNotificationReadApi(n.id);
                          await loadDashboardData();
                        }}
                      >
                        Okundu İşaretle
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'events' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              placeholder="Kod veya başlık ara..."
              value={eventSearch}
              onChange={(e) => setEventSearch(e.target.value)}
            />
            <select value={eventTypeFilter} onChange={(e) => setEventTypeFilter(e.target.value)}>
              <option value="">Tüm Olay Türleri</option>
              {Object.entries(EVENT_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select value={eventStatusFilter} onChange={(e) => setEventStatusFilter(e.target.value)}>
              <option value="">Tüm Durumlar</option>
              {Object.entries(EVENT_STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <button type="button" className="btn-secondary" onClick={() => void loadEvents()}>
              Filtrele
            </button>
            {canWrite && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowNewEventForm((prev) => !prev)}
              >
                {showNewEventForm ? 'Formu Kapat' : '+ Yeni Kalite Olayı'}
              </button>
            )}
          </div>

          {showNewEventForm && canWrite && (
            <form onSubmit={(e) => void handleCreateEvent(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder="Olay Kodu (örn. QE-2026-001)"
                value={newEventForm.eventCode}
                onChange={(e) => setNewEventForm({ ...newEventForm, eventCode: e.target.value })}
              />
              <input
                required
                placeholder="Başlık"
                value={newEventForm.title}
                onChange={(e) => setNewEventForm({ ...newEventForm, title: e.target.value })}
              />
              <select
                value={newEventForm.eventType}
                onChange={(e) => setNewEventForm({ ...newEventForm, eventType: e.target.value as QualityEventType })}
              >
                {Object.entries(EVENT_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                value={newEventForm.severity}
                onChange={(e) => setNewEventForm({ ...newEventForm, severity: e.target.value as QualitySeverity })}
              >
                {Object.entries(SEVERITY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    Şiddet: {v}
                  </option>
                ))}
              </select>
              <select
                value={newEventForm.projectId}
                onChange={(e) => setNewEventForm({ ...newEventForm, projectId: e.target.value })}
              >
                <option value="">İlişkili Proje (Opsiyonel)</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} - {p.title}
                  </option>
                ))}
              </select>
              <input
                placeholder="Etki Alanı (örn. Doku Kültürü)"
                value={newEventForm.impactArea}
                onChange={(e) => setNewEventForm({ ...newEventForm, impactArea: e.target.value })}
              />
              <textarea
                required
                placeholder="Olay açıklaması..."
                value={newEventForm.description}
                onChange={(e) => setNewEventForm({ ...newEventForm, description: e.target.value })}
              />
              <button type="submit" className="btn-primary">
                Kalite Olayı Oluştur
              </button>
            </form>
          )}

          <table className="data-table">
            <thead>
              <tr>
                <th>Kod</th>
                <th>Başlık</th>
                <th>Tür</th>
                <th>Şiddet</th>
                <th>Risk</th>
                <th>Durum</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td>{ev.eventCode}</td>
                  <td>{ev.title}</td>
                  <td>{EVENT_TYPE_LABELS[ev.eventType]}</td>
                  <td>{SEVERITY_LABELS[ev.severity]}</td>
                  <td>{ev.latestRiskScore !== null ? `${ev.latestRiskScore} (${ev.latestRiskLevel})` : '—'}</td>
                  <td>{EVENT_STATUS_LABELS[ev.status]}</td>
                  <td>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void loadEventDetail(ev.id)}
                    >
                      Detay
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {selectedEventDetail && (
            <div className="ui-subcard ui-card-stack">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0 }}>
                  {selectedEventDetail.event.eventCode} — {selectedEventDetail.event.title}
                </h3>
                <button type="button" className="btn-secondary" onClick={() => setSelectedEventDetail(null)}>
                  Kapat
                </button>
              </div>
              <p style={{ margin: 0 }}>{selectedEventDetail.event.description}</p>

              {canWrite && (
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    placeholder="Durum geçiş notu (opsiyonel)"
                    value={eventTransitionNotes}
                    onChange={(e) => setEventTransitionNotes(e.target.value)}
                  />
                  {(['under_review', 'investigation', 'action_required', 'verification', 'closed', 'rejected'] as QualityEventStatus[]).map(
                    (st) => (
                      <button
                        key={st}
                        type="button"
                        className="btn-secondary"
                        disabled={selectedEventDetail.event.status === st}
                        onClick={() => void handleEventTransition(selectedEventDetail.event.id, st)}
                      >
                        {EVENT_STATUS_LABELS[st]}
                      </button>
                    )
                  )}
                </div>
              )}

              <div>
                <h4>FMEA Risk Değerlendirmeleri ({selectedEventDetail.riskAssessments.length})</h4>
                {canWrite && (
                  <form
                    onSubmit={(e) => void handleAddRiskAssessment(e, selectedEventDetail.event.id)}
                    style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}
                  >
                    <label>
                      Olasılık (1-5):
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={riskForm.likelihood}
                        onChange={(e) => setRiskForm({ ...riskForm, likelihood: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      Etki (1-5):
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={riskForm.impact}
                        onChange={(e) => setRiskForm({ ...riskForm, impact: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      Tespit Edilebilirlik (1-5):
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={riskForm.detectability}
                        onChange={(e) => setRiskForm({ ...riskForm, detectability: Number(e.target.value) })}
                      />
                    </label>
                    <input
                      placeholder="Gerekçe"
                      value={riskForm.rationale}
                      onChange={(e) => setRiskForm({ ...riskForm, rationale: e.target.value })}
                    />
                    <button type="submit" className="btn-primary">
                      Risk Ekle
                    </button>
                  </form>
                )}
                {selectedEventDetail.riskAssessments.map((r) => (
                  <div key={r.id} style={{ fontSize: '0.9rem', padding: '0.35rem 0' }}>
                    O:{r.likelihood} × E:{r.impact} × T:{r.detectability} = <strong>{r.riskScore}</strong> ({r.riskLevel}) — {r.assessedByName}
                  </div>
                ))}
              </div>

              <div>
                <h4>Kök Neden Analizleri ({selectedEventDetail.rootCauses.length})</h4>
                {canWrite && (
                  <form
                    onSubmit={(e) => void handleAddRca(e, selectedEventDetail.event.id)}
                    style={{ display: 'grid', gap: '0.4rem', marginBottom: '0.5rem' }}
                  >
                    <select
                      value={rcaForm.method}
                      onChange={(e) => setRcaForm({ ...rcaForm, method: e.target.value as QualityRootCauseMethod })}
                    >
                      <option value="5_why">5-Why (5 Neden)</option>
                      <option value="fishbone">Balık Kılçığı (Fishbone)</option>
                      <option value="root_cause_classification">Kök Neden Sınıflandırma</option>
                      <option value="free_form">Serbest Form</option>
                    </select>
                    <input
                      required
                      placeholder="Araştırma sorusu"
                      value={rcaForm.investigationQuestion}
                      onChange={(e) => setRcaForm({ ...rcaForm, investigationQuestion: e.target.value })}
                    />
                    <input
                      placeholder="Belirlenen kök neden"
                      value={rcaForm.rootCause}
                      onChange={(e) => setRcaForm({ ...rcaForm, rootCause: e.target.value })}
                    />
                    <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={rcaForm.completeImmediately}
                        onChange={(e) => setRcaForm({ ...rcaForm, completeImmediately: e.target.checked })}
                      />
                      Tamamlandı olarak kilitle (değiştirilemez)
                    </label>
                    <button type="submit" className="btn-primary">
                      Kök Neden Ekle
                    </button>
                  </form>
                )}
                {selectedEventDetail.rootCauses.map((rc) => (
                  <div key={rc.id} style={{ fontSize: '0.9rem', padding: '0.35rem 0' }}>
                    [{rc.method}] <strong>{rc.investigationQuestion}</strong> — Kök neden: {rc.rootCause ?? '—'} ({rc.status})
                  </div>
                ))}
              </div>

              <div>
                <h4>CAPA Aksiyonları ({selectedEventDetail.capas.length})</h4>
                {canWrite && (
                  <form
                    onSubmit={(e) => void handleAddCapa(e, selectedEventDetail.event.id)}
                    style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}
                  >
                    <input
                      required
                      placeholder="CAPA Kodu"
                      value={capaForm.capaCode}
                      onChange={(e) => setCapaForm({ ...capaForm, capaCode: e.target.value })}
                    />
                    <select
                      value={capaForm.actionType}
                      onChange={(e) => setCapaForm({ ...capaForm, actionType: e.target.value as QualityCapaActionType })}
                    >
                      <option value="corrective">Düzeltici (CA)</option>
                      <option value="preventive">Önleyici (PA)</option>
                      <option value="containment">Sınırlandırma</option>
                      <option value="immediate_correction">Anlık Düzeltme</option>
                    </select>
                    <input
                      required
                      placeholder="Aksiyon açıklaması"
                      value={capaForm.description}
                      onChange={(e) => setCapaForm({ ...capaForm, description: e.target.value })}
                    />
                    <input
                      required
                      type="date"
                      value={capaForm.targetDueDate}
                      onChange={(e) => setCapaForm({ ...capaForm, targetDueDate: e.target.value })}
                    />
                    <button type="submit" className="btn-primary">
                      CAPA Ekle
                    </button>
                  </form>
                )}
                {selectedEventDetail.capas.map((c) => (
                  <div key={c.id} className="ui-feed-row ui-toolbar-row">
                    <div>
                      <strong>{c.capaCode}</strong> ({c.actionType}) — {c.description} · Termin: {c.targetDueDate} ·{' '}
                      <span>{CAPA_STATUS_LABELS[c.status] ?? c.status}</span>
                      {c.isOverdue && <span className="text-danger eln-inline-badge">(GECİKMİŞ)</span>}
                    </div>
                    {canWrite && (
                      <div style={{ display: 'flex', gap: '0.35rem' }}>
                        {c.status === 'planned' && (
                          <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'in_progress')}>
                            Başlat
                          </button>
                        )}
                        {(c.status === 'planned' || c.status === 'in_progress') && (
                          <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'completed')}>
                            Tamamla
                          </button>
                        )}
                        {c.status === 'completed' && canApprove && (
                          <>
                            <button type="button" className="btn-primary" onClick={() => void handleCapaTransition(c.id, 'verified')}>
                              Doğrula
                            </button>
                            <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'ineffective')}>
                              Etkin Değil
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'capas' && (
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={overdueOnly}
              onChange={(e) => setOverdueOnly(e.target.checked)}
            />
            Sadece gecikmiş CAPA aksiyonlarını göster
          </label>
          <table className="data-table">
            <thead>
              <tr>
                <th>CAPA Kodu</th>
                <th>İlişkili Olay</th>
                <th>Tür</th>
                <th>Açıklama</th>
                <th>Termin</th>
                <th>Durum</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {capas.map((c) => (
                <tr key={c.id}>
                  <td>{c.capaCode}</td>
                  <td>{c.qualityEventCode}</td>
                  <td>{c.actionType}</td>
                  <td>{c.description}</td>
                  <td>
                    {c.targetDueDate} {c.isOverdue ? '(GECİKMİŞ)' : ''}
                  </td>
                  <td>{CAPA_STATUS_LABELS[c.status] ?? c.status}</td>
                  <td>
                    {canWrite && c.status === 'in_progress' && (
                      <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'completed')}>
                        Tamamla
                      </button>
                    )}
                    {canApprove && c.status === 'completed' && (
                      <button type="button" className="btn-primary" onClick={() => void handleCapaTransition(c.id, 'verified')}>
                        Doğrula
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'changes' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <div>
              <button type="button" className="btn-primary" onClick={() => setShowNewChangeForm((p) => !p)}>
                {showNewChangeForm ? 'Formu Kapat' : '+ Yeni Değişiklik Talebi'}
              </button>
            </div>
          )}

          {showNewChangeForm && canWrite && (
            <form onSubmit={(e) => void handleCreateChangeControl(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder="Değişiklik Kodu (örn. CC-2026-001)"
                value={newChangeForm.changeCode}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, changeCode: e.target.value })}
              />
              <select
                value={newChangeForm.changeType}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, changeType: e.target.value as QualityChangeControlType })}
              >
                <option value="sop_protocol">SOP / Protokol</option>
                <option value="equipment">Cihaz</option>
                <option value="method">Metot</option>
                <option value="material">Materyal</option>
                <option value="software_system">Yazılım / Sistem</option>
                <option value="process">Süreç</option>
                <option value="storage_condition">Depolama Koşulu</option>
                <option value="other">Diğer</option>
              </select>
              <input
                required
                placeholder="Başlık"
                value={newChangeForm.title}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, title: e.target.value })}
              />
              <textarea
                required
                placeholder="Gerekçe"
                value={newChangeForm.justification}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, justification: e.target.value })}
              />
              <textarea
                required
                placeholder="Mevcut Durum"
                value={newChangeForm.currentState}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, currentState: e.target.value })}
              />
              <textarea
                required
                placeholder="Önerilen Durum"
                value={newChangeForm.proposedState}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, proposedState: e.target.value })}
              />
              <button type="submit" className="btn-primary">
                Değişiklik Talebi Oluştur
              </button>
            </form>
          )}

          <table className="data-table">
            <thead>
              <tr>
                <th>Kod</th>
                <th>Başlık</th>
                <th>Tür</th>
                <th>Durum</th>
                <th>İşlemler</th>
              </tr>
            </thead>
            <tbody>
              {changeControls.map((cc) => (
                <tr key={cc.id}>
                  <td>{cc.changeCode}</td>
                  <td>{cc.title}</td>
                  <td>{cc.changeType}</td>
                  <td>{CHANGE_STATUS_LABELS[cc.status] ?? cc.status}</td>
                  <td style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    {canWrite && cc.status === 'draft' && (
                      <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'submitted')}>
                        Gönder
                      </button>
                    )}
                    {canApprove && (cc.status === 'submitted' || cc.status === 'under_review') && (
                      <>
                        <button type="button" className="btn-primary" onClick={() => void handleChangeTransition(cc.id, 'approved')}>
                          Onayla
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'rejected')}>
                          Reddet
                        </button>
                      </>
                    )}
                    {canWrite && cc.status === 'approved' && (
                      <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'implementing')}>
                        Uygula
                      </button>
                    )}
                    {canWrite && cc.status === 'implementing' && (
                      <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'verification')}>
                        Doğrula
                      </button>
                    )}
                    {canApprove && cc.status === 'verification' && (
                      <button type="button" className="btn-primary" onClick={() => void handleChangeTransition(cc.id, 'closed')}>
                        Kapat
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'audits' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <div>
              <button type="button" className="btn-primary" onClick={() => setShowNewAuditForm((p) => !p)}>
                {showNewAuditForm ? 'Formu Kapat' : '+ Yeni İç Denetim Planla'}
              </button>
            </div>
          )}

          {showNewAuditForm && canWrite && (
            <form onSubmit={(e) => void handleCreateAudit(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder="Denetim Kodu (örn. AUD-2026-01)"
                value={newAuditForm.auditCode}
                onChange={(e) => setNewAuditForm({ ...newAuditForm, auditCode: e.target.value })}
              />
              <input
                required
                placeholder="Başlık"
                value={newAuditForm.title}
                onChange={(e) => setNewAuditForm({ ...newAuditForm, title: e.target.value })}
              />
              <input
                required
                placeholder="Kapsam"
                value={newAuditForm.scope}
                onChange={(e) => setNewAuditForm({ ...newAuditForm, scope: e.target.value })}
              />
              <input
                required
                type="date"
                value={newAuditForm.plannedDate}
                onChange={(e) => setNewAuditForm({ ...newAuditForm, plannedDate: e.target.value })}
              />
              <button type="submit" className="btn-primary">
                Denetim Oluştur
              </button>
            </form>
          )}

          <table className="data-table">
            <thead>
              <tr>
                <th>Kod</th>
                <th>Başlık</th>
                <th>Planlanan Tarih</th>
                <th>Bulgu Sayısı</th>
                <th>Durum</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {audits.map((a) => (
                <tr key={a.id}>
                  <td>{a.auditCode}</td>
                  <td>{a.title}</td>
                  <td>{a.plannedDate}</td>
                  <td>{a.findingCount}</td>
                  <td>{a.status}</td>
                  <td style={{ display: 'flex', gap: '0.35rem' }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setSelectedAuditId(a.id);
                        void loadAuditFindings(a.id);
                      }}
                    >
                      Bulgular
                    </button>
                    {canApprove && a.status !== 'completed' && a.status !== 'archived' && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={async () => {
                          await completeInternalAuditApi(a.id, {
                            auditResult: 'Koşullu Uygun',
                            reportSummary: 'Denetim tamamlandı ve bulgular raporlandı.',
                          });
                          await loadAudits();
                          setNotice('İç denetim tamamlandı ve kilitlendi.');
                        }}
                      >
                        Tamamla
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {selectedAuditId && (
            <div className="ui-subcard ui-card-stack">
              <h4 style={{ margin: 0 }}>Denetim Bulguları ({auditFindings.length})</h4>
              {canWrite && (
                <form onSubmit={(e) => void handleAddFinding(e, selectedAuditId)} style={{ display: 'grid', gap: '0.45rem' }}>
                  <input
                    required
                    placeholder="Bulgu Kodu (örn. FND-001)"
                    value={newFindingForm.findingCode}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, findingCode: e.target.value })}
                  />
                  <input
                    required
                    placeholder="Bulgu Başlığı"
                    value={newFindingForm.title}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, title: e.target.value })}
                  />
                  <select
                    value={newFindingForm.severity}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, severity: e.target.value as QualityAuditFindingSeverity })}
                  >
                    <option value="observation">Gözlem</option>
                    <option value="minor">Minör</option>
                    <option value="major">Majör</option>
                    <option value="critical">Kritik</option>
                  </select>
                  <textarea
                    required
                    placeholder="Bulgu açıklaması"
                    value={newFindingForm.description}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, description: e.target.value })}
                  />
                  <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={newFindingForm.convertToQualityEvent}
                      onChange={(e) => setNewFindingForm({ ...newFindingForm, convertToQualityEvent: e.target.checked })}
                    />
                    Otomatik olarak Kalite Olayı oluştur
                  </label>
                  <button type="submit" className="btn-primary">
                    Bulgu Ekle
                  </button>
                </form>
              )}
              {auditFindings.map((f) => (
                <div key={f.id} className="ui-feed-row">
                  <strong>{f.findingCode}</strong> [{f.severity}] — {f.title}
                  {f.linkedQualityEventCode && (
                    <span className="link-button-info eln-inline-badge">
                      (Olay: {f.linkedQualityEventCode})
                    </span>
                  )}
                  <div className="small-text muted-text">{f.description}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'documents' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <div>
              <button type="button" className="btn-primary" onClick={() => setShowNewDocForm((p) => !p)}>
                {showNewDocForm ? 'Formu Kapat' : '+ Yeni Kontrollü Doküman'}
              </button>
            </div>
          )}

          {showNewDocForm && canWrite && (
            <form onSubmit={(e) => void handleCreateDoc(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder="Doküman Kodu (örn. SOP-LAB-001)"
                value={newDocForm.documentCode}
                onChange={(e) => setNewDocForm({ ...newDocForm, documentCode: e.target.value })}
              />
              <input
                required
                placeholder="Doküman Başlığı"
                value={newDocForm.title}
                onChange={(e) => setNewDocForm({ ...newDocForm, title: e.target.value })}
              />
              <select
                value={newDocForm.documentType}
                onChange={(e) => setNewDocForm({ ...newDocForm, documentType: e.target.value as ControlledDocumentType })}
              >
                <option value="sop">SOP</option>
                <option value="work_instruction">İş Talimatı</option>
                <option value="form">Form</option>
                <option value="policy">Politika</option>
                <option value="guideline">Kılavuz</option>
                <option value="template">Şablon</option>
                <option value="other">Diğer</option>
              </select>
              <input
                type="date"
                placeholder="Gözden Geçirme Tarihi"
                value={newDocForm.reviewDueDate}
                onChange={(e) => setNewDocForm({ ...newDocForm, reviewDueDate: e.target.value })}
              />
              <textarea
                required
                placeholder="İçerik özeti"
                value={newDocForm.contentSummary}
                onChange={(e) => setNewDocForm({ ...newDocForm, contentSummary: e.target.value })}
              />
              <button type="submit" className="btn-primary">
                Doküman Oluştur
              </button>
            </form>
          )}

          <table className="data-table">
            <thead>
              <tr>
                <th>Kod</th>
                <th>Başlık</th>
                <th>Tür</th>
                <th>Güncel Versiyon</th>
                <th>Durum</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((d) => (
                <tr key={d.id}>
                  <td>{d.documentCode}</td>
                  <td>{d.title}</td>
                  <td>{d.documentType}</td>
                  <td>v{d.currentVersionNumber}</td>
                  <td>{DOC_STATUS_LABELS[d.status] ?? d.status}</td>
                  <td>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setSelectedDocId(d.id);
                        void loadDocVersions(d.id);
                      }}
                    >
                      Versiyonlar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {selectedDocId && (
            <div className="ui-subcard ui-card-stack">
              <h4 style={{ margin: 0 }}>Doküman Versiyon Geçmişi</h4>
              {canWrite && (
                <form onSubmit={(e) => void handleAddDocVersion(e, selectedDocId)} style={{ display: 'grid', gap: '0.45rem' }}>
                  <input
                    required
                    placeholder="Değişiklik açıklaması"
                    value={newDocVerForm.changeDescription}
                    onChange={(e) => setNewDocVerForm({ ...newDocVerForm, changeDescription: e.target.value })}
                  />
                  <textarea
                    required
                    placeholder="Yeni versiyon içerik özeti"
                    value={newDocVerForm.contentSummary}
                    onChange={(e) => setNewDocVerForm({ ...newDocVerForm, contentSummary: e.target.value })}
                  />
                  <button type="submit" className="btn-primary">
                    Yeni Versiyon Oluştur
                  </button>
                </form>
              )}
              {docVersions.map((v) => (
                <div key={v.id} className="ui-feed-row ui-toolbar-row">
                  <div>
                    <strong>v{v.versionNumber}</strong> — {DOC_STATUS_LABELS[v.status] ?? v.status}
                    <div className="small-text muted-text">{v.contentSummary}</div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem' }}>
                    {canWrite && v.status === 'draft' && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await transitionControlledDocumentVersionApi(selectedDocId, v.versionNumber, { toStatus: 'under_review' });
                          await Promise.all([loadDocVersions(selectedDocId), loadDocuments()]);
                        }}
                      >
                        İncelemeye Gönder
                      </button>
                    )}
                    {canApprove && (v.status === 'draft' || v.status === 'under_review') && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={async () => {
                          await transitionControlledDocumentVersionApi(selectedDocId, v.versionNumber, { toStatus: 'approved' });
                          await Promise.all([loadDocVersions(selectedDocId), loadDocuments()]);
                        }}
                      >
                        Onayla
                      </button>
                    )}
                    {canApprove && v.status === 'approved' && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={async () => {
                          await transitionControlledDocumentVersionApi(selectedDocId, v.versionNumber, { toStatus: 'effective' });
                          await Promise.all([loadDocVersions(selectedDocId), loadDocuments()]);
                        }}
                      >
                        Yürürlüğe Al
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

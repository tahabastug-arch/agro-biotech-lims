import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiClientError,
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
  deleteChangeControlApi,
  deleteControlledDocumentApi,
  deleteInternalAuditApi,
  deleteQualityCapaApi,
  deleteQualityEventApi,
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
  updateControlledDocumentApi,
  updateQualityCapaApi,
  updateQualityEventApi,
} from '../api/client.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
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
  QualityInternalAuditStatus,
  QualityNotificationItem,
  QualityPriority,
  QualityRootCauseItem,
  QualityRootCauseMethod,
  QualitySeverity,
  QualitySuggestionItem,
} from '../types/api.js';
import { useI18n } from '../i18n/index.js';
import type { trQuality } from '../i18n/locales/tr/quality.js';
import { ElectronicSignatureModal } from './ElectronicSignatureModal.js';
import { AnimatedNumber } from './ui/AnimatedNumber.js';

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
  'quality_manager',
]);

const APPROVER_ROLES: ReadonlySet<LabRole> = new Set([
  'lab_admin',
  'principal_investigator',
  'quality_manager',
]);

type QualityTranslationKey = keyof typeof trQuality;

const EVENT_TYPE_KEYS: Record<QualityEventType, QualityTranslationKey> = {
  nonconformity: 'quality.eventType.nonconformity',
  deviation: 'quality.eventType.deviation',
  incident: 'quality.eventType.incident',
  contamination: 'quality.eventType.contamination',
  equipment_failure: 'quality.eventType.equipment_failure',
  storage_excursion: 'quality.eventType.storage_excursion',
  documentation_error: 'quality.eventType.documentation_error',
  data_integrity_issue: 'quality.eventType.data_integrity_issue',
  other: 'quality.eventType.other',
};

const EVENT_STATUS_KEYS: Record<QualityEventStatus, QualityTranslationKey> = {
  open: 'quality.eventStatus.open',
  under_review: 'quality.eventStatus.under_review',
  investigation: 'quality.eventStatus.investigation',
  action_required: 'quality.eventStatus.action_required',
  verification: 'quality.eventStatus.verification',
  closed: 'quality.eventStatus.closed',
  rejected: 'quality.eventStatus.rejected',
};

const SEVERITY_KEYS: Record<QualitySeverity, QualityTranslationKey> = {
  low: 'quality.severity.low',
  medium: 'quality.severity.medium',
  high: 'quality.severity.high',
  critical: 'quality.severity.critical',
};

const RCA_METHOD_KEYS: Record<QualityRootCauseMethod, QualityTranslationKey> = {
  '5_why': 'quality.rcaMethod.5_why',
  fishbone: 'quality.rcaMethod.fishbone',
  root_cause_classification: 'quality.rcaMethod.root_cause_classification',
  free_form: 'quality.rcaMethod.free_form',
};

const RCA_STATUS_KEYS: Record<QualityRootCauseItem['status'], QualityTranslationKey> = {
  in_progress: 'quality.rcaStatus.in_progress',
  completed: 'quality.rcaStatus.completed',
};

const CAPA_ACTION_TYPE_KEYS: Record<QualityCapaActionType, QualityTranslationKey> = {
  corrective: 'quality.capaActionType.corrective',
  preventive: 'quality.capaActionType.preventive',
  containment: 'quality.capaActionType.containment',
  immediate_correction: 'quality.capaActionType.immediate_correction',
};

const CAPA_STATUS_KEYS: Record<string, QualityTranslationKey> = {
  planned: 'quality.capaStatus.planned',
  in_progress: 'quality.capaStatus.in_progress',
  completed: 'quality.capaStatus.completed',
  verified: 'quality.capaStatus.verified',
  ineffective: 'quality.capaStatus.ineffective',
  cancelled: 'quality.capaStatus.cancelled',
};

const CHANGE_TYPE_KEYS: Record<QualityChangeControlType, QualityTranslationKey> = {
  sop_protocol: 'quality.changeType.sop_protocol',
  equipment: 'quality.changeType.equipment',
  method: 'quality.changeType.method',
  material: 'quality.changeType.material',
  software_system: 'quality.changeType.software_system',
  process: 'quality.changeType.process',
  storage_condition: 'quality.changeType.storage_condition',
  other: 'quality.changeType.other',
};

const CHANGE_STATUS_KEYS: Record<string, QualityTranslationKey> = {
  draft: 'quality.changeStatus.draft',
  submitted: 'quality.changeStatus.submitted',
  under_review: 'quality.changeStatus.under_review',
  approved: 'quality.changeStatus.approved',
  rejected: 'quality.changeStatus.rejected',
  implementing: 'quality.changeStatus.implementing',
  verification: 'quality.changeStatus.verification',
  closed: 'quality.changeStatus.closed',
  cancelled: 'quality.changeStatus.cancelled',
};

const AUDIT_STATUS_KEYS: Record<QualityInternalAuditStatus, QualityTranslationKey> = {
  planned: 'quality.auditStatus.planned',
  in_progress: 'quality.auditStatus.in_progress',
  completed: 'quality.auditStatus.completed',
  archived: 'quality.auditStatus.archived',
};

const AUDIT_FINDING_SEVERITY_KEYS: Record<QualityAuditFindingSeverity, QualityTranslationKey> = {
  observation: 'quality.findingSeverity.observation',
  minor: 'quality.findingSeverity.minor',
  major: 'quality.findingSeverity.major',
  critical: 'quality.findingSeverity.critical',
};

const DOC_TYPE_KEYS: Record<ControlledDocumentType, QualityTranslationKey> = {
  sop: 'quality.docType.sop',
  work_instruction: 'quality.docType.work_instruction',
  form: 'quality.docType.form',
  policy: 'quality.docType.policy',
  guideline: 'quality.docType.guideline',
  template: 'quality.docType.template',
  other: 'quality.docType.other',
};

const DOC_STATUS_KEYS: Record<string, QualityTranslationKey> = {
  draft: 'quality.docStatus.draft',
  under_review: 'quality.docStatus.under_review',
  approved: 'quality.docStatus.approved',
  effective: 'quality.docStatus.effective',
  obsolete: 'quality.docStatus.obsolete',
  archived: 'quality.docStatus.archived',
};

export function QualitySection({
  labId,
  userRole,
  projects,
}: QualitySectionProps): React.JSX.Element {
  const { t } = useI18n();
  const canWrite = WRITE_ROLES.has(userRole);
  const canApprove = APPROVER_ROLES.has(userRole);
  const isLabAdmin = userRole === 'lab_admin';
  const [adminEditTarget, setAdminEditTarget] = useState<
    | { kind: 'event'; id: string; code: string; title: string; description: string; severity: QualitySeverity; priority: QualityPriority }
    | { kind: 'capa'; id: string; code: string; description: string; targetDueDate: string }
    | { kind: 'document'; id: string; code: string; title: string; documentType: ControlledDocumentType }
    | null
  >(null);
  const [adminEditSaving, setAdminEditSaving] = useState(false);
  const [adminDeleteTarget, setAdminDeleteTarget] = useState<
    | { kind: 'event'; id: string; label: string }
    | { kind: 'capa'; id: string; label: string }
    | { kind: 'document'; id: string; label: string }
    | { kind: 'change'; id: string; label: string }
    | { kind: 'audit'; id: string; label: string }
    | null
  >(null);

  const resolveLabel = useCallback(
    (map: Record<string, QualityTranslationKey>, value: string): string => {
      const key = map[value];
      return key ? t(key) : value;
    },
    [t]
  );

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
    auditType: '',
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
  const [esignDocTarget, setEsignDocTarget] = useState<{
    docId: string;
    versionId: string;
    versionNumber: number;
    label: string;
    forApprove: boolean;
  } | null>(null);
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
      setError(err instanceof Error ? err.message : t('quality.error.loadDashboard'));
    } finally {
      setLoading(false);
    }
  }, [t]);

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
      setError(err instanceof Error ? err.message : t('quality.error.loadEvents'));
    } finally {
      setLoading(false);
    }
  }, [eventSearch, eventStatusFilter, eventTypeFilter, t]);

  const loadEventDetail = useCallback(async (eventId: string) => {
    try {
      const detail = await fetchQualityEventDetailApi(eventId);
      setSelectedEventDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.loadEventDetail'));
    }
  }, [t]);

  const loadCapas = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchQualityCapasApi({ overdueOnly });
      setCapas(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.loadCapas'));
    } finally {
      setLoading(false);
    }
  }, [overdueOnly, t]);

  const loadChangeControls = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchChangeControlsApi();
      setChangeControls(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.loadChangeControls'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadAudits = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchInternalAuditsApi();
      setAudits(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.loadAudits'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadAuditFindings = useCallback(async (auditId: string) => {
    try {
      const res = await fetchAuditFindingsApi(auditId);
      setAuditFindings(res.findings);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.loadAuditFindings'));
    }
  }, [t]);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchControlledDocumentsApi();
      setDocuments(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.loadDocuments'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadDocVersions = useCallback(async (docId: string) => {
    try {
      const res = await fetchControlledDocumentVersionsApi(docId);
      setDocVersions(res.versions);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.loadDocVersions'));
    }
  }, [t]);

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
      a.download = t('quality.export.csvFilename', {
        date: new Date().toISOString().slice(0, 10),
      });
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.exportCsv'));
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
      setNotice(t('quality.notice.eventCreatedFromSuggestion', { code }));
      await loadDashboardData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.createEventFromSuggestion'));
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
      setNotice(t('quality.notice.eventCreated'));
      await loadEvents();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.createEvent'));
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
      setNotice(
        t('quality.notice.eventStatusUpdated', {
          status: t(EVENT_STATUS_KEYS[toStatus]),
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.eventTransition'));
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
      setNotice(t('quality.notice.riskAssessmentSaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.riskAssessmentSave'));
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
      setNotice(t('quality.notice.rcaSaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.rcaSave'));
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
      setNotice(t('quality.notice.capaCreated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.capaCreate'));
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
        payload.completionEvidence = t('quality.capa.defaultCompletionEvidence');
      }
      if (toStatus === 'verified' || toStatus === 'ineffective') {
        payload.effectivenessEvaluation =
          toStatus === 'verified'
            ? t('quality.capa.defaultEffectivenessVerified')
            : t('quality.capa.defaultEffectivenessIneffective');
      }
      await transitionQualityCapaApi(capaId, payload);
      if (selectedEventDetail) {
        await loadEventDetail(selectedEventDetail.event.id);
      }
      if (subTab === 'capas') {
        await loadCapas();
      }
      setNotice(
        t('quality.notice.capaStatusUpdated', {
          status: resolveLabel(CAPA_STATUS_KEYS, toStatus),
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.capaTransition'));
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
      setNotice(t('quality.notice.changeControlCreated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.changeControlCreate'));
    }
  }

  async function handleChangeTransition(id: string, toStatus: string) {
    setError(null);
    try {
      await transitionChangeControlApi(id, {
        toStatus,
        verificationResult:
          toStatus === 'verification' ? t('quality.changes.defaultVerificationResult') : undefined,
      });
      await loadChangeControls();
      setNotice(
        t('quality.notice.changeStatusUpdated', {
          status: resolveLabel(CHANGE_STATUS_KEYS, toStatus),
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.changeTransition'));
    }
  }

  async function handleCreateAudit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await createInternalAuditApi({
        auditCode: newAuditForm.auditCode,
        title: newAuditForm.title,
        auditType: newAuditForm.auditType || t('quality.audits.defaultAuditType'),
        scope: newAuditForm.scope,
        plannedDate: newAuditForm.plannedDate,
      });
      setShowNewAuditForm(false);
      setNewAuditForm({ auditCode: '', title: '', auditType: '', scope: '', plannedDate: '' });
      await loadAudits();
      setNotice(t('quality.notice.auditCreated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.auditCreate'));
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
      setNotice(t('quality.notice.findingAdded'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.findingAdd'));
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
      setNotice(t('quality.notice.documentCreated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.documentCreate'));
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
      setNotice(t('quality.notice.docVersionCreated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quality.error.docVersionCreate'));
    }
  }

  return (
    <section className="module-section quality-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('quality.title')}</h2>
          <p className="section-desc">
            {t('quality.subtitle')}
          </p>
        </div>
        <div className="section-actions">
          <button type="button" className="btn-secondary" onClick={() => void handleExportCsv()}>
            {t('quality.actions.exportCsv')}
          </button>
        </div>
      </div>

      <div className="tab-row">
        {(
          [
            ['dashboard', 'quality.tabs.dashboard'],
            ['events', 'quality.tabs.events'],
            ['capas', 'quality.tabs.capas'],
            ['changes', 'quality.tabs.changes'],
            ['audits', 'quality.tabs.audits'],
            ['documents', 'quality.tabs.documents'],
          ] as Array<[QualitySubTab, QualityTranslationKey]>
        ).map(([key, labelKey]) => (
          <button
            key={key}
            type="button"
            className={`tab-btn ${subTab === key ? 'active' : ''}`}
            onClick={() => setSubTab(key)}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>

      {error && (
        <div className="error-banner quality-error-banner">
          {error}
        </div>
      )}
      {notice && (
        <div className="ui-notice-success">
          {notice}
        </div>
      )}
      {loading && <p>{t('quality.loading')}</p>}

      {subTab === 'dashboard' && dashboard && (
        <div className="quality-stack">
          <div className="quality-kpi-grid">
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.openEvents')}</div>
              <div className="metric-value"><AnimatedNumber value={dashboard.openEventsCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.highRiskEvents')}</div>
              <div className="metric-value"><AnimatedNumber value={dashboard.highRiskEventsCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.overdueCapa')}</div>
              <div className="metric-value"><AnimatedNumber value={dashboard.overdueCapaCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.pendingChanges')}</div>
              <div className="metric-value"><AnimatedNumber value={dashboard.pendingChangeControlsCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.upcomingDocReviews')}</div>
              <div className="metric-value"><AnimatedNumber value={dashboard.upcomingDocumentReviewsCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.openAudits')}</div>
              <div className="metric-value"><AnimatedNumber value={dashboard.openAuditsCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.capaCompletionRate')}</div>
              <div className="metric-value">
                {(() => {
                  const pctParts = t('quality.dashboard.percentValue', { value: '__N__' }).split('__N__');
                  return (
                    <AnimatedNumber
                      value={dashboard.capaCompletionRatePercent}
                      prefix={pctParts[0] || undefined}
                      suffix={pctParts[1] || undefined}
                    />
                  );
                })()}
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('quality.dashboard.avgClosureTime')}</div>
              <div className="metric-value">
                {dashboard.averageClosureDays !== null
                  ? t('quality.dashboard.closureDays', { days: dashboard.averageClosureDays })
                  : '—'}
              </div>
            </div>
          </div>

          <div>
            <h3 className="quality-subheading">{t('quality.dashboard.suggestionsTitle', { count: suggestions.length })}</h3>
            {suggestions.length === 0 ? (
              <p className="muted-text">{t('quality.dashboard.noSuggestions')}</p>
            ) : (
              <div className="quality-list">
                {suggestions.map((s) => (
                  <div key={s.sourceEventKey} className="ui-list-row">
                    <div>
                      <strong>{s.title}</strong>{' '}
                      <span className="small-text muted-text">
                        [{s.sourceModule} · {t(SEVERITY_KEYS[s.suggestedSeverity])}]
                      </span>
                      <div className="small-text muted-text">{s.description}</div>
                    </div>
                    {canWrite && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => void handleCreateEventFromSuggestion(s)}
                      >
                        {t('quality.dashboard.convertSuggestion')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h3 className="quality-subheading">
              {t('quality.dashboard.notificationsTitle', {
                count: notifications.filter((n) => !n.isRead).length,
              })}
            </h3>
            {notifications.length === 0 ? (
              <p className="muted-text">{t('quality.dashboard.noNotifications')}</p>
            ) : (
              <div className="quality-list">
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
                        {t('quality.dashboard.markAsRead')}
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
        <div className="quality-stack">
          <div className="quality-filter-bar">
            <input
              type="text"
              placeholder={t('quality.events.searchPlaceholder')}
              value={eventSearch}
              onChange={(e) => setEventSearch(e.target.value)}
            />
            <select value={eventTypeFilter} onChange={(e) => setEventTypeFilter(e.target.value)}>
              <option value="">{t('quality.events.allTypes')}</option>
              {Object.entries(EVENT_TYPE_KEYS).map(([k, key]) => (
                <option key={k} value={k}>
                  {t(key)}
                </option>
              ))}
            </select>
            <select value={eventStatusFilter} onChange={(e) => setEventStatusFilter(e.target.value)}>
              <option value="">{t('quality.events.allStatuses')}</option>
              {Object.entries(EVENT_STATUS_KEYS).map(([k, key]) => (
                <option key={k} value={k}>
                  {t(key)}
                </option>
              ))}
            </select>
            <button type="button" className="btn-secondary" onClick={() => void loadEvents()}>
              {t('quality.events.filter')}
            </button>
            {canWrite && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowNewEventForm((prev) => !prev)}
              >
                {showNewEventForm ? t('quality.common.closeForm') : t('quality.events.newEvent')}
              </button>
            )}
          </div>

          {showNewEventForm && canWrite && (
            <form onSubmit={(e) => void handleCreateEvent(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder={t('quality.events.form.codePlaceholder')}
                value={newEventForm.eventCode}
                onChange={(e) => setNewEventForm({ ...newEventForm, eventCode: e.target.value })}
              />
              <input
                required
                placeholder={t('quality.common.titlePlaceholder')}
                value={newEventForm.title}
                onChange={(e) => setNewEventForm({ ...newEventForm, title: e.target.value })}
              />
              <select
                value={newEventForm.eventType}
                onChange={(e) => setNewEventForm({ ...newEventForm, eventType: e.target.value as QualityEventType })}
              >
                {Object.entries(EVENT_TYPE_KEYS).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
              <select
                value={newEventForm.severity}
                onChange={(e) => setNewEventForm({ ...newEventForm, severity: e.target.value as QualitySeverity })}
              >
                {Object.entries(SEVERITY_KEYS).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t('quality.events.form.severityOption', { label: t(key) })}
                  </option>
                ))}
              </select>
              <select
                value={newEventForm.projectId}
                onChange={(e) => setNewEventForm({ ...newEventForm, projectId: e.target.value })}
              >
                <option value="">{t('quality.events.form.projectOptional')}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} - {p.title}
                  </option>
                ))}
              </select>
              <input
                placeholder={t('quality.events.form.impactAreaPlaceholder')}
                value={newEventForm.impactArea}
                onChange={(e) => setNewEventForm({ ...newEventForm, impactArea: e.target.value })}
              />
              <textarea
                required
                placeholder={t('quality.events.form.descriptionPlaceholder')}
                value={newEventForm.description}
                onChange={(e) => setNewEventForm({ ...newEventForm, description: e.target.value })}
              />
              <button type="submit" className="btn-primary">
                {t('quality.events.form.submit')}
              </button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('quality.common.colCode')}</th>
                  <th>{t('quality.common.colTitle')}</th>
                  <th>{t('quality.common.colType')}</th>
                  <th>{t('quality.events.colSeverity')}</th>
                  <th className="col-numeric">{t('quality.events.colRisk')}</th>
                  <th>{t('quality.common.colStatus')}</th>
                  <th className="col-actions">{t('quality.common.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="mono-code">{ev.eventCode}</td>
                    <td>{ev.title}</td>
                    <td>{t(EVENT_TYPE_KEYS[ev.eventType])}</td>
                    <td>{t(SEVERITY_KEYS[ev.severity])}</td>
                    <td className="col-numeric">
                      {ev.latestRiskScore !== null
                        ? `${ev.latestRiskScore} (${ev.latestRiskLevel ? t(SEVERITY_KEYS[ev.latestRiskLevel]) : '—'})`
                        : '—'}
                    </td>
                    <td>{t(EVENT_STATUS_KEYS[ev.status])}</td>
                    <td className="col-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => void loadEventDetail(ev.id)}
                      >
                        {t('quality.events.detail')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {selectedEventDetail && (
            <div className="panel quality-detail-card">
              <div className="quality-between-row">
                <h3 className="quality-detail-title">
                  <span className="mono-code">{selectedEventDetail.event.eventCode}</span> — {selectedEventDetail.event.title}
                </h3>
                <div className="quality-row-actions">
                  {isLabAdmin && (
                    <>
                      <button
                        type="button"
                        className="btn-secondary"
                        data-testid="quality-event-edit-btn"
                        onClick={() =>
                          setAdminEditTarget({
                            kind: 'event',
                            id: selectedEventDetail.event.id,
                            code: selectedEventDetail.event.eventCode,
                            title: selectedEventDetail.event.title,
                            description: selectedEventDetail.event.description,
                            severity: selectedEventDetail.event.severity,
                            priority: selectedEventDetail.event.priority,
                          })
                        }
                      >
                        {t('adminCrud.actions.edit')}
                      </button>
                      {(selectedEventDetail.event.status === 'closed' || selectedEventDetail.event.status === 'rejected') && (
                        <button
                          type="button"
                          className="btn-secondary"
                          data-testid="quality-event-reopen-btn"
                          onClick={() => void handleEventTransition(selectedEventDetail.event.id, 'open')}
                        >
                          {t('adminCrud.actions.reopenActive')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="ui-btn-danger"
                        data-testid="quality-event-delete-btn"
                        onClick={() =>
                          setAdminDeleteTarget({
                            kind: 'event',
                            id: selectedEventDetail.event.id,
                            label: `${selectedEventDetail.event.eventCode} — ${selectedEventDetail.event.title}`,
                          })
                        }
                      >
                        {t('adminCrud.actions.delete')}
                      </button>
                    </>
                  )}
                  <button type="button" className="btn-secondary" onClick={() => setSelectedEventDetail(null)}>
                    {t('quality.common.close')}
                  </button>
                </div>
              </div>
              <p className="quality-desc-text">{selectedEventDetail.event.description}</p>

              {canWrite && (
                <div className="quality-inline-row">
                  <input
                    placeholder={t('quality.events.transitionNotesPlaceholder')}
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
                        {t(EVENT_STATUS_KEYS[st])}
                      </button>
                    )
                  )}
                </div>
              )}

              <div>
                <h4 className="quality-subheading">{t('quality.fmea.title', { count: selectedEventDetail.riskAssessments.length })}</h4>
                {canWrite && (
                  <form
                    onSubmit={(e) => void handleAddRiskAssessment(e, selectedEventDetail.event.id)}
                    className="quality-inline-form"
                  >
                    <label>
                      {t('quality.fmea.likelihoodLabel')}
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={riskForm.likelihood}
                        onChange={(e) => setRiskForm({ ...riskForm, likelihood: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      {t('quality.fmea.impactLabel')}
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={riskForm.impact}
                        onChange={(e) => setRiskForm({ ...riskForm, impact: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      {t('quality.fmea.detectabilityLabel')}
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={riskForm.detectability}
                        onChange={(e) => setRiskForm({ ...riskForm, detectability: Number(e.target.value) })}
                      />
                    </label>
                    <input
                      placeholder={t('quality.fmea.rationalePlaceholder')}
                      value={riskForm.rationale}
                      onChange={(e) => setRiskForm({ ...riskForm, rationale: e.target.value })}
                    />
                    <button type="submit" className="btn-primary">
                      {t('quality.fmea.addRisk')}
                    </button>
                  </form>
                )}
                {selectedEventDetail.riskAssessments.map((r) => (
                  <div key={r.id} className="quality-detail-item">
                    {t('quality.fmea.abbrLikelihood')}:{r.likelihood} × {t('quality.fmea.abbrImpact')}:{r.impact} × {t('quality.fmea.abbrDetectability')}:{r.detectability} = <strong>{r.riskScore}</strong> ({t(SEVERITY_KEYS[r.riskLevel])}) — {r.assessedByName}
                  </div>
                ))}
              </div>

              <div>
                <h4 className="quality-subheading">{t('quality.rca.title', { count: selectedEventDetail.rootCauses.length })}</h4>
                {canWrite && (
                  <form
                    onSubmit={(e) => void handleAddRca(e, selectedEventDetail.event.id)}
                    className="quality-form-stack"
                  >
                    <select
                      value={rcaForm.method}
                      onChange={(e) => setRcaForm({ ...rcaForm, method: e.target.value as QualityRootCauseMethod })}
                    >
                      {Object.entries(RCA_METHOD_KEYS).map(([k, key]) => (
                        <option key={k} value={k}>
                          {t(key)}
                        </option>
                      ))}
                    </select>
                    <input
                      required
                      placeholder={t('quality.rca.questionPlaceholder')}
                      value={rcaForm.investigationQuestion}
                      onChange={(e) => setRcaForm({ ...rcaForm, investigationQuestion: e.target.value })}
                    />
                    <input
                      placeholder={t('quality.rca.rootCausePlaceholder')}
                      value={rcaForm.rootCause}
                      onChange={(e) => setRcaForm({ ...rcaForm, rootCause: e.target.value })}
                    />
                    <label className="quality-check-label">
                      <input
                        type="checkbox"
                        checked={rcaForm.completeImmediately}
                        onChange={(e) => setRcaForm({ ...rcaForm, completeImmediately: e.target.checked })}
                      />
                      {t('quality.rca.lockCompleteLabel')}
                    </label>
                    <button type="submit" className="btn-primary">
                      {t('quality.rca.addRca')}
                    </button>
                  </form>
                )}
                {selectedEventDetail.rootCauses.map((rc) => (
                  <div key={rc.id} className="quality-detail-item">
                    [{t(RCA_METHOD_KEYS[rc.method])}] <strong>{rc.investigationQuestion}</strong> — {t('quality.rca.rootCausePrefix')} {rc.rootCause ?? '—'} ({t(RCA_STATUS_KEYS[rc.status])})
                  </div>
                ))}
              </div>

              <div>
                <h4 className="quality-subheading">{t('quality.capa.title', { count: selectedEventDetail.capas.length })}</h4>
                {canWrite && (
                  <form
                    onSubmit={(e) => void handleAddCapa(e, selectedEventDetail.event.id)}
                    className="quality-inline-form"
                  >
                    <input
                      required
                      placeholder={t('quality.capa.codePlaceholder')}
                      value={capaForm.capaCode}
                      onChange={(e) => setCapaForm({ ...capaForm, capaCode: e.target.value })}
                    />
                    <select
                      value={capaForm.actionType}
                      onChange={(e) => setCapaForm({ ...capaForm, actionType: e.target.value as QualityCapaActionType })}
                    >
                      {Object.entries(CAPA_ACTION_TYPE_KEYS).map(([k, key]) => (
                        <option key={k} value={k}>
                          {t(key)}
                        </option>
                      ))}
                    </select>
                    <input
                      required
                      placeholder={t('quality.capa.descriptionPlaceholder')}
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
                      {t('quality.capa.addCapa')}
                    </button>
                  </form>
                )}
                {selectedEventDetail.capas.map((c) => (
                  <div key={c.id} className="ui-feed-row ui-toolbar-row">
                    <div>
                      <strong className="mono-code">{c.capaCode}</strong> ({t(CAPA_ACTION_TYPE_KEYS[c.actionType])}) — {c.description} · {t('quality.capa.dueLabel')} <span className="tabular-nums">{c.targetDueDate}</span> ·{' '}
                      <span>{resolveLabel(CAPA_STATUS_KEYS, c.status)}</span>
                      {c.isOverdue && <span className="text-danger eln-inline-badge">{t('quality.capa.overdueBadge')}</span>}
                    </div>
                    {canWrite && (
                      <div className="quality-row-actions">
                        {c.status === 'planned' && (
                          <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'in_progress')}>
                            {t('quality.capa.actions.start')}
                          </button>
                        )}
                        {(c.status === 'planned' || c.status === 'in_progress') && (
                          <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'completed')}>
                            {t('quality.common.complete')}
                          </button>
                        )}
                        {c.status === 'completed' && canApprove && (
                          <>
                            <button type="button" className="btn-primary" onClick={() => void handleCapaTransition(c.id, 'verified')}>
                              {t('quality.common.verify')}
                            </button>
                            <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'ineffective')}>
                              {t('quality.capaStatus.ineffective')}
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
        <div className="quality-stack">
          <label className="quality-check-label">
            <input
              type="checkbox"
              checked={overdueOnly}
              onChange={(e) => setOverdueOnly(e.target.checked)}
            />
            {t('quality.capa.overdueOnlyLabel')}
          </label>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('quality.capa.colCode')}</th>
                  <th>{t('quality.capa.colLinkedEvent')}</th>
                  <th>{t('quality.common.colType')}</th>
                  <th>{t('quality.capa.colDescription')}</th>
                  <th className="col-numeric">{t('quality.capa.colDueDate')}</th>
                  <th>{t('quality.common.colStatus')}</th>
                  <th className="col-actions">{t('quality.common.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {capas.map((c) => (
                  <tr key={c.id}>
                    <td className="mono-code">{c.capaCode}</td>
                    <td className="mono-code">{c.qualityEventCode}</td>
                    <td>{t(CAPA_ACTION_TYPE_KEYS[c.actionType])}</td>
                    <td>{c.description}</td>
                    <td className="col-numeric">
                      {c.targetDueDate} {c.isOverdue ? t('quality.capa.overdueBadge') : ''}
                    </td>
                    <td>{resolveLabel(CAPA_STATUS_KEYS, c.status)}</td>
                    <td className="col-actions">
                      <div className="quality-row-actions">
                        {canWrite && c.status === 'in_progress' && (
                          <button type="button" className="btn-secondary" onClick={() => void handleCapaTransition(c.id, 'completed')}>
                            {t('quality.common.complete')}
                          </button>
                        )}
                        {canApprove && c.status === 'completed' && (
                          <button type="button" className="btn-primary" onClick={() => void handleCapaTransition(c.id, 'verified')}>
                            {t('quality.common.verify')}
                          </button>
                        )}
                        {isLabAdmin && (
                          <>
                            <button
                              type="button"
                              className="btn-secondary"
                              data-testid={`quality-capa-edit-${c.capaCode}`}
                              onClick={() =>
                                setAdminEditTarget({
                                  kind: 'capa',
                                  id: c.id,
                                  code: c.capaCode,
                                  description: c.description,
                                  targetDueDate: c.targetDueDate,
                                })
                              }
                            >
                              {t('adminCrud.actions.edit')}
                            </button>
                            <button
                              type="button"
                              className="ui-btn-danger"
                              data-testid={`quality-capa-delete-${c.capaCode}`}
                              onClick={() =>
                                setAdminDeleteTarget({
                                  kind: 'capa',
                                  id: c.id,
                                  label: c.capaCode,
                                })
                              }
                            >
                              {t('adminCrud.actions.delete')}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'changes' && (
        <div className="quality-stack">
          {canWrite && (
            <div className="quality-inline-row">
              <button type="button" className="btn-primary" onClick={() => setShowNewChangeForm((p) => !p)}>
                {showNewChangeForm ? t('quality.common.closeForm') : t('quality.changes.newRequest')}
              </button>
            </div>
          )}

          {showNewChangeForm && canWrite && (
            <form onSubmit={(e) => void handleCreateChangeControl(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder={t('quality.changes.form.codePlaceholder')}
                value={newChangeForm.changeCode}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, changeCode: e.target.value })}
              />
              <select
                value={newChangeForm.changeType}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, changeType: e.target.value as QualityChangeControlType })}
              >
                {Object.entries(CHANGE_TYPE_KEYS).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
              <input
                required
                placeholder={t('quality.common.titlePlaceholder')}
                value={newChangeForm.title}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, title: e.target.value })}
              />
              <textarea
                required
                placeholder={t('quality.changes.form.justificationPlaceholder')}
                value={newChangeForm.justification}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, justification: e.target.value })}
              />
              <textarea
                required
                placeholder={t('quality.changes.form.currentStatePlaceholder')}
                value={newChangeForm.currentState}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, currentState: e.target.value })}
              />
              <textarea
                required
                placeholder={t('quality.changes.form.proposedStatePlaceholder')}
                value={newChangeForm.proposedState}
                onChange={(e) => setNewChangeForm({ ...newChangeForm, proposedState: e.target.value })}
              />
              <button type="submit" className="btn-primary">
                {t('quality.changes.form.submit')}
              </button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('quality.common.colCode')}</th>
                  <th>{t('quality.common.colTitle')}</th>
                  <th>{t('quality.common.colType')}</th>
                  <th>{t('quality.common.colStatus')}</th>
                  <th className="col-actions">{t('quality.common.colActions')}</th>
                </tr>
              </thead>
              <tbody>
                {changeControls.map((cc) => (
                  <tr key={cc.id}>
                    <td className="mono-code">{cc.changeCode}</td>
                    <td>{cc.title}</td>
                    <td>{t(CHANGE_TYPE_KEYS[cc.changeType])}</td>
                    <td>{resolveLabel(CHANGE_STATUS_KEYS, cc.status)}</td>
                    <td className="col-actions">
                      <div className="quality-row-actions">
                        {canWrite && cc.status === 'draft' && (
                          <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'submitted')}>
                            {t('quality.changes.actions.submit')}
                          </button>
                        )}
                        {canApprove && (cc.status === 'submitted' || cc.status === 'under_review') && (
                          <>
                            <button type="button" className="btn-primary" onClick={() => void handleChangeTransition(cc.id, 'approved')}>
                              {t('quality.common.approve')}
                            </button>
                            <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'rejected')}>
                              {t('quality.changes.actions.reject')}
                            </button>
                          </>
                        )}
                        {canWrite && cc.status === 'approved' && (
                          <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'implementing')}>
                            {t('quality.changes.actions.implement')}
                          </button>
                        )}
                        {canWrite && cc.status === 'implementing' && (
                          <button type="button" className="btn-secondary" onClick={() => void handleChangeTransition(cc.id, 'verification')}>
                            {t('quality.common.verify')}
                          </button>
                        )}
                        {canApprove && cc.status === 'verification' && (
                          <button type="button" className="btn-primary" onClick={() => void handleChangeTransition(cc.id, 'closed')}>
                            {t('quality.common.close')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'audits' && (
        <div className="quality-stack">
          {canWrite && (
            <div className="quality-inline-row">
              <button type="button" className="btn-primary" onClick={() => setShowNewAuditForm((p) => !p)}>
                {showNewAuditForm ? t('quality.common.closeForm') : t('quality.audits.newAudit')}
              </button>
            </div>
          )}

          {showNewAuditForm && canWrite && (
            <form onSubmit={(e) => void handleCreateAudit(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder={t('quality.audits.form.codePlaceholder')}
                value={newAuditForm.auditCode}
                onChange={(e) => setNewAuditForm({ ...newAuditForm, auditCode: e.target.value })}
              />
              <input
                required
                placeholder={t('quality.common.titlePlaceholder')}
                value={newAuditForm.title}
                onChange={(e) => setNewAuditForm({ ...newAuditForm, title: e.target.value })}
              />
              <input
                required
                placeholder={t('quality.audits.form.scopePlaceholder')}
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
                {t('quality.audits.form.submit')}
              </button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('quality.common.colCode')}</th>
                  <th>{t('quality.common.colTitle')}</th>
                  <th className="col-numeric">{t('quality.audits.colPlannedDate')}</th>
                  <th className="col-numeric">{t('quality.audits.colFindingCount')}</th>
                  <th>{t('quality.common.colStatus')}</th>
                  <th className="col-actions">{t('quality.common.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {audits.map((a) => (
                  <tr key={a.id}>
                    <td className="mono-code">{a.auditCode}</td>
                    <td>{a.title}</td>
                    <td className="col-numeric">{a.plannedDate}</td>
                    <td className="col-numeric">{a.findingCount}</td>
                    <td>{t(AUDIT_STATUS_KEYS[a.status])}</td>
                    <td className="col-actions">
                      <div className="quality-row-actions">
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            setSelectedAuditId(a.id);
                            void loadAuditFindings(a.id);
                          }}
                        >
                          {t('quality.audits.actions.findings')}
                        </button>
                        {canApprove && a.status !== 'completed' && a.status !== 'archived' && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={async () => {
                              await completeInternalAuditApi(a.id, {
                                auditResult: t('quality.audits.defaultAuditResult'),
                                reportSummary: t('quality.audits.defaultReportSummary'),
                              });
                              await loadAudits();
                              setNotice(t('quality.notice.auditCompleted'));
                            }}
                          >
                            {t('quality.common.complete')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {selectedAuditId && (
            <div className="panel quality-detail-card">
              <h4 className="quality-heading-reset">{t('quality.audits.findingsTitle', { count: auditFindings.length })}</h4>
              {canWrite && (
                <form onSubmit={(e) => void handleAddFinding(e, selectedAuditId)} className="quality-form-stack">
                  <input
                    required
                    placeholder={t('quality.audits.findingForm.codePlaceholder')}
                    value={newFindingForm.findingCode}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, findingCode: e.target.value })}
                  />
                  <input
                    required
                    placeholder={t('quality.audits.findingForm.titlePlaceholder')}
                    value={newFindingForm.title}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, title: e.target.value })}
                  />
                  <select
                    value={newFindingForm.severity}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, severity: e.target.value as QualityAuditFindingSeverity })}
                  >
                    {Object.entries(AUDIT_FINDING_SEVERITY_KEYS).map(([k, key]) => (
                      <option key={k} value={k}>
                        {t(key)}
                      </option>
                    ))}
                  </select>
                  <textarea
                    required
                    placeholder={t('quality.audits.findingForm.descriptionPlaceholder')}
                    value={newFindingForm.description}
                    onChange={(e) => setNewFindingForm({ ...newFindingForm, description: e.target.value })}
                  />
                  <label className="quality-check-label">
                    <input
                      type="checkbox"
                      checked={newFindingForm.convertToQualityEvent}
                      onChange={(e) => setNewFindingForm({ ...newFindingForm, convertToQualityEvent: e.target.checked })}
                    />
                    {t('quality.audits.findingForm.convertToEvent')}
                  </label>
                  <button type="submit" className="btn-primary">
                    {t('quality.audits.findingForm.submit')}
                  </button>
                </form>
              )}
              {auditFindings.map((f) => (
                <div key={f.id} className="ui-feed-row">
                  <strong className="mono-code">{f.findingCode}</strong> [{t(AUDIT_FINDING_SEVERITY_KEYS[f.severity])}] — {f.title}
                  {f.linkedQualityEventCode && (
                    <span className="link-button-info eln-inline-badge">
                      {t('quality.audits.linkedEventBadge', { code: f.linkedQualityEventCode })}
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
        <div className="quality-stack">
          {canWrite && (
            <div className="quality-inline-row">
              <button type="button" className="btn-primary" onClick={() => setShowNewDocForm((p) => !p)}>
                {showNewDocForm ? t('quality.common.closeForm') : t('quality.documents.newDocument')}
              </button>
            </div>
          )}

          {showNewDocForm && canWrite && (
            <form onSubmit={(e) => void handleCreateDoc(e)} className="form-grid ui-subcard">
              <input
                required
                placeholder={t('quality.documents.form.codePlaceholder')}
                value={newDocForm.documentCode}
                onChange={(e) => setNewDocForm({ ...newDocForm, documentCode: e.target.value })}
              />
              <input
                required
                placeholder={t('quality.documents.form.titlePlaceholder')}
                value={newDocForm.title}
                onChange={(e) => setNewDocForm({ ...newDocForm, title: e.target.value })}
              />
              <select
                value={newDocForm.documentType}
                onChange={(e) => setNewDocForm({ ...newDocForm, documentType: e.target.value as ControlledDocumentType })}
              >
                {Object.entries(DOC_TYPE_KEYS).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
              <input
                type="date"
                placeholder={t('quality.documents.form.reviewDueDatePlaceholder')}
                value={newDocForm.reviewDueDate}
                onChange={(e) => setNewDocForm({ ...newDocForm, reviewDueDate: e.target.value })}
              />
              <textarea
                required
                placeholder={t('quality.documents.form.contentSummaryPlaceholder')}
                value={newDocForm.contentSummary}
                onChange={(e) => setNewDocForm({ ...newDocForm, contentSummary: e.target.value })}
              />
              <button type="submit" className="btn-primary">
                {t('quality.documents.form.submit')}
              </button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('quality.common.colCode')}</th>
                  <th>{t('quality.common.colTitle')}</th>
                  <th>{t('quality.common.colType')}</th>
                  <th className="col-numeric">{t('quality.documents.colCurrentVersion')}</th>
                  <th>{t('quality.common.colStatus')}</th>
                  <th className="col-actions">{t('quality.common.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {documents.map((d) => (
                  <tr key={d.id}>
                    <td className="mono-code">{d.documentCode}</td>
                    <td>{d.title}</td>
                    <td>{t(DOC_TYPE_KEYS[d.documentType])}</td>
                    <td className="col-numeric mono-code">v{d.currentVersionNumber}</td>
                    <td>{resolveLabel(DOC_STATUS_KEYS, d.status)}</td>
                    <td className="col-actions">
                      <div className="quality-row-actions">
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            setSelectedDocId(d.id);
                            void loadDocVersions(d.id);
                          }}
                        >
                          {t('quality.documents.actions.versions')}
                        </button>
                        {isLabAdmin && (
                          <>
                            <button
                              type="button"
                              className="btn-secondary"
                              data-testid={`quality-doc-edit-${d.documentCode}`}
                              onClick={() =>
                                setAdminEditTarget({
                                  kind: 'document',
                                  id: d.id,
                                  code: d.documentCode,
                                  title: d.title,
                                  documentType: d.documentType,
                                })
                              }
                            >
                              {t('adminCrud.actions.edit')}
                            </button>
                            <button
                              type="button"
                              className="ui-btn-danger"
                              data-testid={`quality-doc-delete-${d.documentCode}`}
                              onClick={() =>
                                setAdminDeleteTarget({
                                  kind: 'document',
                                  id: d.id,
                                  label: `${d.documentCode} — ${d.title}`,
                                })
                              }
                            >
                              {t('adminCrud.actions.delete')}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {selectedDocId && (
            <div className="panel quality-detail-card">
              <h4 className="quality-heading-reset">{t('quality.documents.versionHistoryTitle')}</h4>
              {canWrite && (
                <form onSubmit={(e) => void handleAddDocVersion(e, selectedDocId)} className="quality-form-stack">
                  <input
                    required
                    placeholder={t('quality.documents.versionForm.changeDescriptionPlaceholder')}
                    value={newDocVerForm.changeDescription}
                    onChange={(e) => setNewDocVerForm({ ...newDocVerForm, changeDescription: e.target.value })}
                  />
                  <textarea
                    required
                    placeholder={t('quality.documents.versionForm.contentSummaryPlaceholder')}
                    value={newDocVerForm.contentSummary}
                    onChange={(e) => setNewDocVerForm({ ...newDocVerForm, contentSummary: e.target.value })}
                  />
                  <button type="submit" className="btn-primary">
                    {t('quality.documents.versionForm.submit')}
                  </button>
                </form>
              )}
              {docVersions.map((v) => (
                <div key={v.id} className="ui-feed-row ui-toolbar-row">
                  <div>
                    <strong className="mono-code">v{v.versionNumber}</strong> — {resolveLabel(DOC_STATUS_KEYS, v.status)}
                    <div className="small-text muted-text">{v.contentSummary}</div>
                  </div>
                  <div className="quality-row-actions">
                    {canWrite && v.status === 'draft' && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await transitionControlledDocumentVersionApi(selectedDocId, v.versionNumber, { toStatus: 'under_review' });
                          await Promise.all([loadDocVersions(selectedDocId), loadDocuments()]);
                        }}
                      >
                        {t('quality.documents.actions.submitForReview')}
                      </button>
                    )}
                    {canApprove && (v.status === 'draft' || v.status === 'under_review') && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={async () => {
                          try {
                            await transitionControlledDocumentVersionApi(selectedDocId, v.versionNumber, { toStatus: 'approved' });
                            await Promise.all([loadDocVersions(selectedDocId), loadDocuments()]);
                          } catch (err) {
                            if (
                              err instanceof ApiClientError &&
                              (err.statusCode === 428 || err.code === 'ELECTRONIC_SIGNATURE_REQUIRED')
                            ) {
                              setEsignDocTarget({
                                docId: selectedDocId,
                                versionId: v.id,
                                versionNumber: v.versionNumber,
                                label: `${v.titleSnapshot} (v${v.versionNumber})`,
                                forApprove: true,
                              });
                              return;
                            }
                            setError(err instanceof Error ? err.message : t('quality.error.documentApprove'));
                          }
                        }}
                      >
                        {t('quality.common.approve')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() =>
                        setEsignDocTarget({
                          docId: selectedDocId,
                          versionId: v.id,
                          versionNumber: v.versionNumber,
                          label: `${v.titleSnapshot} (v${v.versionNumber})`,
                          forApprove: false,
                        })
                      }
                    >
                      {t('quality.documents.actions.esign')}
                    </button>
                    {canApprove && v.status === 'approved' && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={async () => {
                          await transitionControlledDocumentVersionApi(selectedDocId, v.versionNumber, { toStatus: 'effective' });
                          await Promise.all([loadDocVersions(selectedDocId), loadDocuments()]);
                        }}
                      >
                        {t('quality.documents.actions.makeEffective')}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <Drawer
        open={Boolean(adminEditTarget)}
        onClose={() => setAdminEditTarget(null)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setAdminEditTarget(null)}
              disabled={adminEditSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="quality-edit-save-btn"
              disabled={adminEditSaving || !adminEditTarget}
              onClick={async () => {
                if (!adminEditTarget) return;
                setAdminEditSaving(true);
                setError(null);
                try {
                  if (adminEditTarget.kind === 'event') {
                    await updateQualityEventApi(adminEditTarget.id, {
                      title: adminEditTarget.title.trim(),
                      description: adminEditTarget.description.trim(),
                      severity: adminEditTarget.severity,
                      priority: adminEditTarget.priority,
                    });
                    await Promise.all([loadEvents(), loadEventDetail(adminEditTarget.id)]);
                  } else if (adminEditTarget.kind === 'capa') {
                    await updateQualityCapaApi(adminEditTarget.id, {
                      description: adminEditTarget.description.trim(),
                      targetDueDate: adminEditTarget.targetDueDate,
                    });
                    await loadCapas();
                  } else {
                    await updateControlledDocumentApi(adminEditTarget.id, {
                      title: adminEditTarget.title.trim(),
                      documentType: adminEditTarget.documentType,
                    });
                    await loadDocuments();
                  }
                  setNotice(t('adminCrud.feedback.updated', { label: adminEditTarget.code }));
                  setAdminEditTarget(null);
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('api.error.requestFailed'));
                } finally {
                  setAdminEditSaving(false);
                }
              }}
            >
              {adminEditSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
            </button>
          </div>
        }
      >
        {adminEditTarget && (
          <div className="phase2-drawer-body">
            {adminEditTarget.kind === 'event' && (
              <>
                <label className="field-label">
                  <span>{t('adminCrud.fields.title')}</span>
                  <input
                    type="text"
                    className="ui-input"
                    value={adminEditTarget.title}
                    onChange={(e) => setAdminEditTarget({ ...adminEditTarget, title: e.target.value })}
                  />
                </label>
                <label className="field-label">
                  <span>{t('adminCrud.fields.description')}</span>
                  <textarea
                    className="ui-textarea"
                    rows={3}
                    value={adminEditTarget.description}
                    onChange={(e) => setAdminEditTarget({ ...adminEditTarget, description: e.target.value })}
                  />
                </label>
              </>
            )}
            {adminEditTarget.kind === 'capa' && (
              <>
                <label className="field-label">
                  <span>{t('adminCrud.fields.description')}</span>
                  <textarea
                    className="ui-textarea"
                    rows={3}
                    value={adminEditTarget.description}
                    onChange={(e) => setAdminEditTarget({ ...adminEditTarget, description: e.target.value })}
                  />
                </label>
                <label className="field-label">
                  <span>{t('adminCrud.fields.targetDate')}</span>
                  <input
                    type="date"
                    className="ui-input"
                    value={adminEditTarget.targetDueDate}
                    onChange={(e) => setAdminEditTarget({ ...adminEditTarget, targetDueDate: e.target.value })}
                  />
                </label>
              </>
            )}
            {adminEditTarget.kind === 'document' && (
              <label className="field-label">
                <span>{t('adminCrud.fields.title')}</span>
                <input
                  type="text"
                  className="ui-input"
                  value={adminEditTarget.title}
                  onChange={(e) => setAdminEditTarget({ ...adminEditTarget, title: e.target.value })}
                />
              </label>
            )}
          </div>
        )}
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={Boolean(adminDeleteTarget)}
        onClose={() => setAdminDeleteTarget(null)}
        itemLabel={adminDeleteTarget?.label ?? ''}
        testIdPrefix="quality"
        onConfirmDelete={async (force) => {
          if (!adminDeleteTarget) return;
          if (adminDeleteTarget.kind === 'event') {
            await deleteQualityEventApi(adminDeleteTarget.id, force);
            setSelectedEventDetail(null);
            await Promise.all([loadEvents(), loadDashboardData()]);
          } else if (adminDeleteTarget.kind === 'capa') {
            await deleteQualityCapaApi(adminDeleteTarget.id, force);
            await Promise.all([loadCapas(), loadDashboardData()]);
          } else if (adminDeleteTarget.kind === 'document') {
            await deleteControlledDocumentApi(adminDeleteTarget.id, force);
            if (selectedDocId === adminDeleteTarget.id) setSelectedDocId(null);
            await loadDocuments();
          } else if (adminDeleteTarget.kind === 'change') {
            await deleteChangeControlApi(adminDeleteTarget.id);
            await loadChangeControls();
          } else {
            await deleteInternalAuditApi(adminDeleteTarget.id, force);
            await loadAudits();
          }
          setNotice(t('adminCrud.feedback.deleted', { label: adminDeleteTarget.label }));
        }}
        onArchiveInstead={
          adminDeleteTarget?.kind === 'document'
            ? async () => {
                await updateControlledDocumentApi(adminDeleteTarget.id, { isActive: false });
                setNotice(t('adminCrud.feedback.archived', { label: adminDeleteTarget.label }));
                await loadDocuments();
              }
            : undefined
        }
      />

      <ElectronicSignatureModal
        open={Boolean(esignDocTarget)}
        onClose={() => setEsignDocTarget(null)}
        entityType="controlled_document_version"
        entityId={esignDocTarget?.versionId ?? ''}
        entityLabel={esignDocTarget?.label ?? ''}
        defaultMeaning="approved"
        onSubmitInline={
          esignDocTarget?.forApprove
            ? async (sig) => {
                await transitionControlledDocumentVersionApi(
                  esignDocTarget.docId,
                  esignDocTarget.versionNumber,
                  { toStatus: 'approved', signature: sig }
                );
                await Promise.all([loadDocVersions(esignDocTarget.docId), loadDocuments()]);
              }
            : undefined
        }
      />
    </section>
  );
}

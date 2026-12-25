import type { LabRole } from '../labs/labs.types.js';

export type QualityEventType =
  | 'nonconformity'
  | 'deviation'
  | 'incident'
  | 'contamination'
  | 'equipment_failure'
  | 'storage_excursion'
  | 'documentation_error'
  | 'data_integrity_issue'
  | 'other';

export type QualityEventStatus =
  | 'open'
  | 'under_review'
  | 'investigation'
  | 'action_required'
  | 'verification'
  | 'closed'
  | 'rejected';

export type QualitySeverity = 'low' | 'medium' | 'high' | 'critical';
export type QualityPriority = 'low' | 'medium' | 'high' | 'urgent';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface RiskScoringConfig {
  scoringMethod: 'fmea_5x5x5';
  thresholds: {
    lowMax: number;
    mediumMax: number;
    highMax: number;
  };
}

export const DEFAULT_RISK_SCORING_CONFIG: RiskScoringConfig = {
  scoringMethod: 'fmea_5x5x5',
  thresholds: {
    lowMax: 15,
    mediumMax: 40,
    highMax: 75,
  },
};

export type RootCauseMethod = '5_why' | 'fishbone' | 'root_cause_classification' | 'free_form';

export type CapaActionType = 'corrective' | 'preventive' | 'containment' | 'immediate_correction';
export type CapaStatus = 'planned' | 'in_progress' | 'completed' | 'verified' | 'ineffective' | 'cancelled';

export type ChangeControlType =
  | 'sop_protocol'
  | 'equipment'
  | 'method'
  | 'material'
  | 'software_system'
  | 'process'
  | 'storage_condition'
  | 'other';

export type ChangeControlStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'implementing'
  | 'verification'
  | 'closed'
  | 'cancelled';

export type InternalAuditStatus = 'planned' | 'in_progress' | 'completed' | 'archived';
export type AuditFindingSeverity = 'observation' | 'minor' | 'major' | 'critical';

export type ControlledDocumentType =
  | 'sop'
  | 'work_instruction'
  | 'form'
  | 'policy'
  | 'guideline'
  | 'template'
  | 'other';

export type ControlledDocumentStatus =
  | 'draft'
  | 'under_review'
  | 'approved'
  | 'effective'
  | 'obsolete'
  | 'archived';

export interface QualityActor {
  userId: string;
  labId: string;
  sessionTokenHash: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface QualityEventItem {
  id: string;
  labId: string;
  eventCode: string;
  projectId: string | null;
  projectCode: string | null;
  eventType: QualityEventType;
  title: string;
  description: string;
  detectedAt: string;
  occurredAt: string | null;
  reportedByUserId: string;
  reportedByName: string;
  responsibleUserId: string | null;
  responsibleUserName: string | null;
  sampleId: string | null;
  sampleCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  equipmentId: string | null;
  equipmentCode: string | null;
  inventoryLotId: string | null;
  inventoryLotCode: string | null;
  plantMaterialId: string | null;
  plantMaterialCode: string | null;
  cultureId: string | null;
  cultureCode: string | null;
  datasetId: string | null;
  datasetCode: string | null;
  analysisId: string | null;
  sourceModule: string | null;
  sourceRecordType: string | null;
  sourceRecordId: string | null;
  sourceEventKey: string | null;
  eventSource: string | null;
  impactArea: string | null;
  severity: QualitySeverity;
  priority: QualityPriority;
  status: QualityEventStatus;
  initialAssessment: string | null;
  attachments: Array<{ name: string; reference: string }>;
  closedAt: string | null;
  closedByUserId: string | null;
  latestRiskScore: number | null;
  latestRiskLevel: RiskLevel | null;
  createdAt: string;
  updatedAt: string;
}

export interface QualityEventStatusHistoryItem {
  id: string;
  qualityEventId: string;
  fromStatus: string | null;
  toStatus: string;
  changedByUserId: string;
  changedByName: string;
  notes: string | null;
  changedAt: string;
}

export interface QualityRiskAssessmentItem {
  id: string;
  qualityEventId: string;
  likelihood: number;
  impact: number;
  detectability: number;
  riskScore: number;
  riskLevel: RiskLevel;
  scoringMethod: string;
  thresholdsSnapshot: Record<string, unknown>;
  rationale: string | null;
  mitigationRecommendation: string | null;
  reassessmentDate: string | null;
  residualRiskScore: number | null;
  residualRiskLevel: RiskLevel | null;
  assessedByUserId: string;
  assessedByName: string;
  assessedAt: string;
}

export interface QualityRootCauseItem {
  id: string;
  qualityEventId: string;
  method: RootCauseMethod;
  investigationQuestion: string;
  causeEffectData: Record<string, unknown>;
  rootCause: string | null;
  evidenceAndNotes: string | null;
  conclusion: string | null;
  status: 'in_progress' | 'completed';
  completedAt: string | null;
  investigatedByUserId: string;
  investigatedByName: string;
  investigatedAt: string;
}

export interface QualityCapaItem {
  id: string;
  capaCode: string;
  qualityEventId: string;
  qualityEventCode: string;
  actionType: CapaActionType;
  description: string;
  responsibleUserId: string;
  responsibleUserName: string;
  startDate: string;
  targetDueDate: string;
  completedAt: string | null;
  status: CapaStatus;
  completionEvidence: string | null;
  effectivenessEvaluation: string | null;
  verifiedByUserId: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  replacesCapaId: string | null;
  isOverdue: boolean;
  createdAt: string;
}

export interface QualityChangeControlItem {
  id: string;
  changeCode: string;
  changeType: ChangeControlType;
  title: string;
  requestedByUserId: string;
  requestedByName: string;
  requestedAt: string;
  justification: string;
  currentState: string;
  proposedState: string;
  impactAnalysis: string | null;
  riskAssessmentSummary: string | null;
  projectId: string | null;
  projectCode: string | null;
  affectedModules: string[];
  implementationPlan: string | null;
  implementationDate: string | null;
  verificationResult: string | null;
  status: ChangeControlStatus;
  approvedByUserId: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  verifiedByUserId: string | null;
  verifiedAt: string | null;
  closedAt: string | null;
}

export interface QualityInternalAuditItem {
  id: string;
  auditCode: string;
  title: string;
  auditType: string;
  scope: string;
  leadAuditorId: string;
  leadAuditorName: string;
  plannedDate: string;
  actualDate: string | null;
  checklist: Array<{ item: string; checked: boolean; note?: string }>;
  attachments: Array<{ name: string; reference: string }>;
  auditResult: string | null;
  reportSummary: string | null;
  status: InternalAuditStatus;
  completedAt: string | null;
  findingCount: number;
  createdAt: string;
}

export interface QualityAuditFindingItem {
  id: string;
  auditId: string;
  findingCode: string;
  title: string;
  severity: AuditFindingSeverity;
  description: string;
  evidence: string | null;
  linkedQualityEventId: string | null;
  linkedQualityEventCode: string | null;
  followUpAction: string | null;
  isAddendum: boolean;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface ControlledDocumentItem {
  id: string;
  documentCode: string;
  title: string;
  documentType: ControlledDocumentType;
  currentVersionNumber: number;
  status: ControlledDocumentStatus;
  linkedProtocolId: string | null;
  linkedProtocolCode: string | null;
  preparedByUserId: string;
  preparedByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ControlledDocumentVersionItem {
  id: string;
  documentId: string;
  versionNumber: number;
  titleSnapshot: string;
  contentSummary: string;
  fileReference: string | null;
  changeDescription: string | null;
  status: ControlledDocumentStatus;
  preparedByUserId: string;
  preparedByName: string;
  reviewedByUserId: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  approvedByUserId: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  effectiveDate: string | null;
  reviewDueDate: string | null;
  linkedProtocolVersionId: string | null;
  createdAt: string;
}

export interface QualityNotificationItem {
  id: string;
  notificationType: string;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  severity: 'info' | 'warning' | 'high' | 'critical';
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface QualityDashboardSummary {
  openEventsCount: number;
  highRiskEventsCount: number;
  overdueCapaCount: number;
  pendingChangeControlsCount: number;
  upcomingDocumentReviewsCount: number;
  openAuditsCount: number;
  capaCompletionRatePercent: number;
  averageClosureDays: number | null;
  eventsByType: Array<{ eventType: string; count: number }>;
  monthlyTrend: Array<{ month: string; count: number }>;
}

export interface QualitySuggestionItem {
  sourceModule: string;
  sourceRecordType: string;
  sourceRecordId: string;
  sourceEventKey: string;
  suggestedEventType: QualityEventType;
  suggestedSeverity: QualitySeverity;
  title: string;
  description: string;
}

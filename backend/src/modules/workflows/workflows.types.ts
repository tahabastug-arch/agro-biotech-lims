export type WorkflowStatus = 'draft' | 'active' | 'on_hold' | 'completed' | 'cancelled';
export type StageStatus = 'pending' | 'in_progress' | 'completed' | 'skipped' | 'blocked';
export type WorkflowLinkEntityType =
  | 'plant_material'
  | 'seed_lot'
  | 'in_vitro_culture'
  | 'sample'
  | 'experiment'
  | 'experiment_group'
  | 'experiment_replicate'
  | 'protocol_version'
  | 'eln_entry'
  | 'inventory_lot'
  | 'equipment'
  | 'dataset'
  | 'dataset_revision'
  | 'analysis'
  | 'analysis_run'
  | 'stored_file';

export type WorkflowLinkRole = 'primary' | 'input' | 'output' | 'reference' | 'attachment';
export type ObservationDataType = 'numeric' | 'integer' | 'categorical' | 'boolean' | 'text';
export type ObservationValidityStatus = 'valid' | 'suspect' | 'invalid';
export type ReportExportFormat = 'pdf' | 'docx';

export interface ResearchWorkflow {
  id: string;
  labId: string;
  projectId: string;
  projectCode: string;
  projectTitle: string;
  workflowCode: string;
  title: string;
  description: string | null;
  templateKey: string | null;
  status: WorkflowStatus;
  enforceStageOrder: boolean;
  leadUserId: string;
  leadUserName: string;
  createdByUserId: string;
  startedAt: string | null;
  targetEndDate: string | null;
  completedAt: string | null;
  notes: string | null;
  version: number;
  totalStages: number;
  completedStages: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchWorkflowStage {
  id: string;
  workflowId: string;
  labId: string;
  stageOrder: number;
  stageKey: string;
  title: string;
  description: string | null;
  requiredRecordTypes: string[];
  completionCriteria: string | null;
  responsibleUserId: string | null;
  responsibleUserName: string | null;
  status: StageStatus;
  startedAt: string | null;
  completedAt: string | null;
  completedByUserId: string | null;
  notes: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchWorkflowLink {
  id: string;
  workflowId: string;
  stageId: string | null;
  labId: string;
  entityType: WorkflowLinkEntityType;
  entityId: string;
  entityLabel: string | null;
  linkRole: WorkflowLinkRole;
  notes: string | null;
  linkedByUserId: string;
  linkedByUserName: string;
  createdAt: string;
}

export interface ResearchWorkflowHistoryItem {
  id: string;
  workflowId: string;
  stageId: string | null;
  eventType: string;
  previousStatus: string | null;
  newStatus: string | null;
  actorUserId: string;
  actorUserName: string;
  reason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WorkflowDetail {
  workflow: ResearchWorkflow;
  stages: ResearchWorkflowStage[];
  links: ResearchWorkflowLink[];
  history: ResearchWorkflowHistoryItem[];
}

export interface ExperimentObservation {
  id: string;
  labId: string;
  experimentId: string;
  experimentCode: string;
  experimentGroupId: string | null;
  experimentReplicateId: string | null;
  sampleId: string | null;
  plantMaterialId: string | null;
  workflowId: string | null;
  observedAt: string;
  observedByUserId: string;
  observedByUserName: string;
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
  validityStatus: ObservationValidityStatus;
  notes: string | null;
  storedFileId: string | null;
  syncedDatasetId: string | null;
  syncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProvenanceChain {
  analysis: {
    id: string;
    analysisCode: string;
    title: string;
    analysisMethod: string;
    status: string;
    datasetId: string;
    datasetRevisionNumber: number;
    createdByUserId: string;
    createdByUserName: string;
    createdAt: string;
  };
  analysisRun: {
    id: string;
    runNumber: number;
    status: string;
    rVersion: string | null;
    summaryStats: Record<string, unknown> | null;
    parametersSnapshot: Record<string, unknown> | null;
    startedAt: string | null;
    completedAt: string | null;
  } | null;
  artifacts: Array<{
    id: string;
    artifactType: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    sha256Checksum: string | null;
  }>;
  dataset: {
    id: string;
    datasetCode: string;
    title: string;
    currentRevisionNumber: number;
    pinnedRevisionNumber: number;
    observationCount: number;
    measurementCount: number;
    pinnedRevisionSummary: Record<string, unknown> | null;
  };
  experiments: Array<{
    id: string;
    experimentCode: string;
    title: string;
    status: string;
    leadResearcherName: string;
  }>;
  experimentGroups: Array<{
    id: string;
    groupCode: string;
    name: string;
    treatmentDescription: string | null;
  }>;
  experimentReplicates: Array<{
    id: string;
    replicateCode: string;
    replicateNumber: number;
  }>;
  samples: Array<{
    id: string;
    sampleCode: string;
    sampleType: string;
    status: string;
  }>;
  plantMaterials: Array<{
    id: string;
    materialCode: string;
    materialName: string;
    materialType: string;
    species: string;
    genotypeName: string | null;
  }>;
  protocols: Array<{
    protocolId: string;
    protocolCode: string;
    title: string;
    versionId: string;
    versionNumber: number;
  }>;
  elnEntries: Array<{
    id: string;
    entryCode: string;
    title: string;
    status: string;
    authorName: string;
    finalizedAt: string | null;
  }>;
  workflows: Array<{
    id: string;
    workflowCode: string;
    title: string;
    status: string;
  }>;
  moduleContributions?: Record<string, unknown>;
}

export interface ScientificReportVersion {
  id: string;
  reportId: string;
  versionNumber: number;
  exportFormat: ReportExportFormat;
  datasetId: string;
  datasetRevisionNumber: number;
  storedFileId: string;
  sha256Checksum: string;
  generatedByUserId: string;
  generatedByUserName: string;
  createdAt: string;
}

export interface ScientificReport {
  id: string;
  labId: string;
  projectId: string;
  workflowId: string | null;
  analysisId: string;
  analysisRunId: string | null;
  reportCode: string;
  title: string;
  currentVersion: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  versions: ScientificReportVersion[];
}

export interface WorkflowStageTemplate {
  stageOrder: number;
  stageKey: string;
  title: string;
  description: string;
  requiredRecordTypes: WorkflowLinkEntityType[];
  completionCriteria: string;
}

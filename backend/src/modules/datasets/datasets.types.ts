import type { LabRole } from '../labs/labs.types.js';

export type DatasetStatus = 'draft' | 'validated' | 'finalized' | 'archived';
export type DatasetDataSource = 'manual' | 'csv_import' | 'system_integration';
export type VariableDataType =
  | 'integer'
  | 'decimal'
  | 'text'
  | 'boolean'
  | 'date'
  | 'categorical';
export type MeasurementDataOrigin = 'raw' | 'csv_import' | 'derived' | 'system';

export type DerivedOperation =
  | 'ratio'
  | 'sum'
  | 'avg'
  | 'diff'
  | 'product'
  | 'percent'
  | 'scale';

export interface DerivationFormulaSpec {
  operation: DerivedOperation;
  sourceVariableCodes: string[];
  factor?: number | null;
  offset?: number | null;
  description: string;
}

export interface DatasetWriteActorParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress: string;
}

export interface DatasetSummaryItem {
  id: string;
  labId: string;
  datasetCode: string;
  title: string;
  description: string | null;
  projectId: string | null;
  projectCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  experimentTitle: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  datasetType: string;
  dataSource: DatasetDataSource;
  status: DatasetStatus;
  tags: string[];
  metadata: Record<string, unknown>;
  revisionNumber: number;
  parentDatasetId: string | null;
  rootDatasetId: string | null;
  revisionReason: string | null;
  finalizedAt: string | null;
  finalizedByUserId: string | null;
  finalizedByName: string | null;
  archivedAt: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  variableCount: number;
  observationCount: number;
}

export interface DatasetVariableItem {
  id: string;
  labId: string;
  datasetId: string;
  variableCode: string;
  name: string;
  description: string | null;
  dataType: VariableDataType;
  unit: string | null;
  minValue: number | null;
  maxValue: number | null;
  allowedCategories: string[] | null;
  decimalPrecision: number | null;
  isRequired: boolean;
  measurementMethod: string | null;
  protocolId: string | null;
  protocolCode: string | null;
  protocolReference: string | null;
  isDerived: boolean;
  derivationFormula: DerivationFormulaSpec | null;
  sortOrder: number;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetMeasurementItem {
  id: string;
  labId: string;
  datasetId: string;
  observationId: string;
  variableId: string;
  variableCode: string;
  isMissing: boolean;
  valueInteger: number | null;
  valueNumeric: number | null;
  valueText: string | null;
  valueBoolean: boolean | null;
  valueDate: string | null;
  valueCategorical: string | null;
  measuredAt: string;
  measuredByUserId: string;
  measuredByName: string;
  notes: string | null;
  dataOrigin: MeasurementDataOrigin;
  transformationDescription: string | null;
  sourceVariableIds: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetObservationItem {
  id: string;
  labId: string;
  datasetId: string;
  observationCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  experimentGroupId: string | null;
  experimentGroupName: string | null;
  experimentReplicateId: string | null;
  replicateNumber: number | null;
  sampleId: string | null;
  sampleCode: string | null;
  sampleName: string | null;
  equipmentUsageLogId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  observedAt: string;
  observedByUserId: string;
  observedByName: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  measurements: DatasetMeasurementItem[];
}

export interface DatasetRevisionItem {
  id: string;
  labId: string;
  rootDatasetId: string;
  parentDatasetId: string;
  newDatasetId: string;
  newDatasetCode: string;
  newDatasetStatus: DatasetStatus;
  revisionNumber: number;
  reason: string;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface DatasetImportBatchItem {
  id: string;
  labId: string;
  datasetId: string;
  fileName: string;
  delimiter: string;
  decimalSeparator: string;
  totalRows: number;
  successRows: number;
  errorRows: number;
  status: 'preview' | 'committed' | 'failed';
  importedByUserId: string;
  importedByName: string;
  createdAt: string;
}

export interface DatasetImportErrorItem {
  id: string;
  batchId: string;
  rowNumber: number;
  columnName: string | null;
  rawValue: string | null;
  errorCode: string;
  errorMessage: string;
}

export interface DatasetDetailItem extends DatasetSummaryItem {
  variables: DatasetVariableItem[];
  revisions: DatasetRevisionItem[];
  importBatches: DatasetImportBatchItem[];
}

export interface ValidationIssueItem {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  observationId?: string | null;
  observationCode?: string | null;
  variableId?: string | null;
  variableCode?: string | null;
}

export interface DatasetValidationReport {
  datasetId: string;
  isValid: boolean;
  errorCount: number;
  warningCount: number;
  errors: ValidationIssueItem[];
  warnings: ValidationIssueItem[];
  checkedAt: string;
}

export interface CsvColumnMappingInput {
  csvColumn: string;
  targetType: 'variable' | 'observationCode' | 'observedAt' | 'sampleCode' | 'notes' | 'ignore';
  variableId?: string | null;
  newVariable?: {
    variableCode: string;
    name: string;
    dataType: VariableDataType;
    unit?: string | null;
    minValue?: number | null;
    maxValue?: number | null;
    allowedCategories?: string[] | null;
    decimalPrecision?: number | null;
    isRequired?: boolean;
  } | null;
}

export interface CsvImportPreviewResult {
  fileName: string;
  detectedDelimiter: ',' | ';';
  detectedDecimalSeparator: '.' | ',';
  delimiterAmbiguous: boolean;
  decimalAmbiguous: boolean;
  headers: string[];
  duplicateHeaders: string[];
  totalRows: number;
  validRows: number;
  errorRows: number;
  sampleRows: Array<Record<string, string>>;
  errors: Array<{
    rowNumber: number;
    columnName: string | null;
    rawValue: string | null;
    errorCode: string;
    errorMessage: string;
  }>;
}

export interface DescriptiveStatsResult {
  n: number;
  missingCount: number;
  mean: number | null;
  sd: number | null;
  se: number | null;
  median: number | null;
  q1: number | null;
  q3: number | null;
  iqr: number | null;
  min: number | null;
  max: number | null;
  cvPercent: number | null;
  outOfRangeCount: number;
}

export interface GroupDescriptiveStats extends DescriptiveStatsResult {
  groupLabel: string;
  values: number[];
  valuesTruncated: boolean;
}

export interface DatasetSummaryTimePoint {
  observedAt: string;
  value: number;
  groupLabel: string;
  observationCode: string | null;
  sampleCode: string | null;
  outOfRange: boolean;
}

export interface DatasetSummaryGroupByOption {
  key: string;
  label: string;
  kind: 'builtin' | 'variable';
}

export interface DatasetVariableSummary {
  variableId: string;
  variableCode: string;
  name: string;
  dataType: 'integer' | 'decimal';
  unit: string | null;
  appliedLowerBound: number | null;
  appliedUpperBound: number | null;
  overall: DescriptiveStatsResult;
  groups: GroupDescriptiveStats[];
  timeSeries: DatasetSummaryTimePoint[];
  timeSeriesTruncated: boolean;
}

export interface DatasetSummaryResponse {
  datasetId: string;
  datasetCode: string;
  datasetTitle: string;
  experimentCode: string | null;
  observationCount: number;
  groupBy: string | null;
  groupByLabel: string | null;
  lowerBound: number | null;
  upperBound: number | null;
  hasTimeSeries: boolean;
  availableGroupByOptions: DatasetSummaryGroupByOption[];
  variables: DatasetVariableSummary[];
}

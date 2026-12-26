export type SpatialEnvironmentType =
  | 'greenhouse_bench'
  | 'growth_chamber'
  | 'field_plot'
  | 'tissue_culture_shelf';

export type SpatialDesignType =
  | 'rcbd'
  | 'crd'
  | 'split_plot'
  | 'latin_square'
  | 'custom';

export type SpatialCellStatus =
  | 'empty'
  | 'planted'
  | 'active'
  | 'harvested'
  | 'lost';

export interface SpatialCellLatestObservation {
  id: string;
  variableKey: string;
  variableName: string;
  unit: string | null;
  dataType: 'numeric' | 'integer' | 'categorical' | 'boolean' | 'text';
  isMissing: boolean;
  valueNumeric: number | null;
  valueInteger: number | null;
  valueText: string | null;
  valueBoolean: boolean | null;
  valueCategorical: string | null;
  observedAt: string;
  observedByName: string;
}

export interface SpatialCellItem {
  id: string;
  layoutId: string;
  rowIndex: number;
  colIndex: number;
  cellLabel: string;
  blockNumber: number | null;
  experimentGroupId: string | null;
  groupCode: string | null;
  groupName: string | null;
  groupType: string | null;
  treatmentName: string | null;
  experimentReplicateId: string | null;
  replicateCode: string | null;
  replicateNumber: number | null;
  sampleId: string | null;
  sampleCode: string | null;
  sampleName: string | null;
  plantMaterialId: string | null;
  plantMaterialCode: string | null;
  plantMaterialName: string | null;
  status: SpatialCellStatus;
  notes: string | null;
  updatedBy: string | null;
  updatedByName: string | null;
  updatedAt: string;
  observationCount: number;
  latestObservation: SpatialCellLatestObservation | null;
}

export interface SpatialLayoutSummary {
  id: string;
  experimentId: string;
  code: string;
  name: string;
  environmentType: SpatialEnvironmentType;
  designType: SpatialDesignType;
  rows: number;
  cols: number;
  blockCount: number;
  locationId: string | null;
  locationCode: string | null;
  locationName: string | null;
  randomizationSeed: string | null;
  metadata: Record<string, unknown>;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  totalSlots: number;
  assignedCellCount: number;
  activeCellCount: number;
  harvestedCellCount: number;
  lostCellCount: number;
}

export interface SpatialLayoutDetail extends SpatialLayoutSummary {
  cells: SpatialCellItem[];
}

export interface CreateSpatialLayoutInput {
  code: string;
  name: string;
  environmentType?: SpatialEnvironmentType;
  designType?: SpatialDesignType;
  rows: number;
  cols: number;
  blockCount?: number;
  locationId?: string | null;
  randomizationSeed?: string | null;
  metadata?: Record<string, unknown>;
  initializeCells?: boolean;
}

export interface UpdateSpatialLayoutInput {
  code?: string;
  name?: string;
  environmentType?: SpatialEnvironmentType;
  designType?: SpatialDesignType;
  rows?: number;
  cols?: number;
  blockCount?: number;
  locationId?: string | null;
  randomizationSeed?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UpsertSpatialCellInput {
  rowIndex: number;
  colIndex: number;
  cellLabel?: string | null;
  blockNumber?: number | null;
  experimentGroupId?: string | null;
  experimentReplicateId?: string | null;
  sampleId?: string | null;
  plantMaterialId?: string | null;
  status?: SpatialCellStatus;
  notes?: string | null;
}

export interface RandomizeSpatialLayoutInput {
  designType?: SpatialDesignType;
  seed?: string;
  blockCount?: number;
  groupIds?: string[];
  preserveNonEmptyStatus?: boolean;
}

export interface CreateSpatialCellObservationInput {
  variableKey: string;
  variableName: string;
  unit?: string | null;
  dataType: 'numeric' | 'integer' | 'categorical' | 'boolean' | 'text';
  isMissing?: boolean;
  valueNumeric?: number | null;
  valueInteger?: number | null;
  valueText?: string | null;
  valueBoolean?: boolean | null;
  valueCategorical?: string | null;
  validityStatus?: 'valid' | 'suspect' | 'invalid';
  observedAt?: string | null;
  notes?: string | null;
}

import type { ActiveLabContext } from '../auth/auth.types.js';
import type { StorageSlotAssignmentItem } from '../inventory/storage-containers.types.js';
import type { LabRole } from '../labs/labs.types.js';
import type { ProjectAccessLevel, ProjectStatus } from '../projects/projects.types.js';

export type SampleStatus =
  | 'registered'
  | 'in_analysis'
  | 'stored'
  | 'depleted'
  | 'contaminated'
  | 'archived';

export type SampleType =
  | 'plant_tissue'
  | 'seed'
  | 'dna_extract'
  | 'rna_extract'
  | 'protein_extract'
  | 'tissue_culture'
  | 'soil'
  | 'microbial_culture'
  | 'water'
  | 'other'
  | (string & {});

export type SampleSortBy =
  | 'createdAt'
  | 'updatedAt'
  | 'sampleCode'
  | 'name'
  | 'collectionDate'
  | 'status';

export type SortOrder = 'asc' | 'desc';

export type SampleMetadataValue = string | number | boolean | null;
export type SampleMetadata = Record<string, SampleMetadataValue>;

export interface SampleProjectSummary {
  id: string;
  code: string;
  title: string;
  accessLevel: ProjectAccessLevel;
  status: ProjectStatus;
}

export interface SampleUserSummary {
  id: string;
  fullName: string;
  email: string;
  title: string | null;
}

export interface LabResearcherOption {
  id: string;
  fullName: string;
  email: string;
  title: string | null;
  role: LabRole;
}

export type ExperimentSampleUsageRole =
  | 'source_material'
  | 'input_material'
  | 'treatment_sample'
  | 'replicate_sample'
  | 'output_sample'
  | 'quality_control';

export interface SampleExperimentLinkItem {
  linkId: string;
  experimentId: string;
  experimentCode: string;
  experimentTitle: string;
  experimentStatus: string;
  projectCode: string;
  usageRole: ExperimentSampleUsageRole;
  groupId: string | null;
  groupCode: string | null;
  groupName: string | null;
  replicateId: string | null;
  replicateCode: string | null;
  notes: string | null;
  isActive: boolean;
  linkedAt: string;
  linkedByFullName: string;
  unlinkedAt: string | null;
  unlinkedByFullName: string | null;
  unlinkReason: string | null;
}

export interface SampleElnLinkItem {
  id: string;
  elnEntryId: string;
  entryCode: string;
  title: string;
  entryType: string;
  status: string;
  experimentId: string;
  experimentCode: string;
  recordedAt: string;
  linkedAt: string;
}

export type SampleRelationshipType =
  | 'aliquot'
  | 'dilution'
  | 'extract'
  | 'pool_input'
  | 'split';

export interface SampleStoragePlacementItem {
  assignmentId: string;
  containerId: string;
  containerCode: string;
  containerName: string;
  containerType: string;
  locationName: string | null;
  rowIndex: number;
  colIndex: number;
  slotLabel: string;
  assignedAt: string;
}

export interface SampleItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  sampleCode: string;
  name: string;
  sampleType: SampleType;
  source: string | null;
  organismSpecies: string | null;
  genotypeCultivar: string | null;
  materialType: string | null;
  collectionDate: string | null;
  status: SampleStatus;
  storageCondition: string | null;
  storageLocation: string | null;
  quantity: number | null;
  unitId: string | null;
  unitSymbol: string | null;
  unitName: string | null;
  parentSampleId: string | null;
  storagePlacements: SampleStoragePlacementItem[];
  description: string | null;
  notes: string | null;
  metadata: SampleMetadata;
  project: SampleProjectSummary | null;
  responsibleResearcher: SampleUserSummary;
  createdBy: SampleUserSummary;
  linkedExperiments: SampleExperimentLinkItem[];
  experimentLinkHistory: SampleExperimentLinkItem[];
  linkedElnEntries: SampleElnLinkItem[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SampleRelationshipItem {
  id: string;
  labId: string;
  parentSampleId: string;
  parentSampleCode: string;
  parentSampleName: string;
  childSampleId: string;
  childSampleCode: string;
  childSampleName: string;
  relationshipType: SampleRelationshipType;
  ratioOrVolume: string | null;
  notes: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface SampleLineageNode {
  id: string;
  sampleCode: string;
  name: string;
  sampleType: string;
  status: SampleStatus;
  quantity: number | null;
  unitSymbol: string | null;
  storageLocation: string | null;
  depth: number;
  isRoot: boolean;
}

export interface SampleLineageEdge {
  id: string;
  parentSampleId: string;
  parentSampleCode: string;
  childSampleId: string;
  childSampleCode: string;
  relationshipType: SampleRelationshipType;
  ratioOrVolume: string | null;
  notes: string | null;
  createdByName: string;
  createdAt: string;
}

export interface SampleLineageResponse {
  rootSampleId: string;
  maxDepth: number;
  nodes: SampleLineageNode[];
  edges: SampleLineageEdge[];
}

export interface AliquotSampleInput {
  count: number;
  relationshipType?: Exclude<SampleRelationshipType, 'pool_input'> | undefined;
  codePrefix?: string | undefined;
  namePrefix?: string | undefined;
  sampleType?: SampleType | undefined;
  quantityPerAliquot?: number | null | undefined;
  unitId?: string | null | undefined;
  deductFromParent?: boolean | undefined;
  ratioOrVolume?: string | null | undefined;
  notes?: string | null | undefined;
  storageCondition?: string | null | undefined;
  storageLocation?: string | null | undefined;
  status?: Exclude<SampleStatus, 'archived'> | undefined;
  responsibleResearcherId?: string | undefined;
  autoPlaceContainerId?: string | null | undefined;
  startRowIndex?: number | undefined;
  startColIndex?: number | undefined;
  fillOrder?: 'row_major' | 'col_major' | undefined;
}

export interface AliquotSampleResult {
  parentSample: SampleItem;
  aliquots: SampleItem[];
  relationships: SampleRelationshipItem[];
  placements: StorageSlotAssignmentItem[];
}

export interface PoolSamplesInput {
  sourceSampleIds: string[];
  sampleCode: string;
  name: string;
  sampleType?: SampleType | undefined;
  projectId?: string | null | undefined;
  quantity?: number | null | undefined;
  unitId?: string | null | undefined;
  ratioOrVolume?: string | null | undefined;
  sourceContributions?: Record<string, string> | undefined;
  storageCondition?: string | null | undefined;
  storageLocation?: string | null | undefined;
  status?: Exclude<SampleStatus, 'archived'> | undefined;
  responsibleResearcherId?: string | undefined;
  notes?: string | null | undefined;
  autoPlaceContainerId?: string | null | undefined;
  rowIndex?: number | undefined;
  colIndex?: number | undefined;
}

export interface PoolSamplesResult {
  sample: SampleItem;
  relationships: SampleRelationshipItem[];
  placement: StorageSlotAssignmentItem | null;
}

export interface CreateSampleRelationshipInput {
  childSampleId: string;
  relationshipType: SampleRelationshipType;
  ratioOrVolume?: string | null | undefined;
  notes?: string | null | undefined;
}

export interface SamplesPagination {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
}

export interface SamplesListResponse {
  lab: ActiveLabContext;
  items: SampleItem[];
  pagination: SamplesPagination;
  labMembers: LabResearcherOption[];
}

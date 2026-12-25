import type { ActiveLabContext } from '../auth/auth.types.js';
import type { LabRole } from '../labs/labs.types.js';
import type { ProjectAccessLevel, ProjectStatus } from '../projects/projects.types.js';
import type {
  ExperimentSampleUsageRole,
  LabResearcherOption,
  SampleStatus,
  SampleType,
} from '../samples/samples.types.js';

export type ExperimentStatus =
  | 'planned'
  | 'active'
  | 'on_hold'
  | 'completed'
  | 'archived';

export type ExperimentType =
  | 'tissue_culture'
  | 'molecular_assay'
  | 'stress_tolerance'
  | 'transformation'
  | 'field_trial'
  | 'pathogen_challenge'
  | 'seed_viability'
  | 'other'
  | (string & {});

export type ExperimentDesignType =
  | 'completely_randomized'
  | 'randomized_complete_block'
  | 'full_factorial'
  | 'split_plot'
  | 'latin_square'
  | 'dose_response'
  | 'custom'
  | (string & {});

export type ExperimentGroupType =
  | 'control'
  | 'positive_control'
  | 'negative_control'
  | 'treatment';

export type ExperimentReplicateStatus =
  | 'planned'
  | 'in_progress'
  | 'completed'
  | 'excluded';

export type ExperimentSortBy =
  | 'createdAt'
  | 'updatedAt'
  | 'experimentCode'
  | 'title'
  | 'startDate'
  | 'endDate'
  | 'status';

export type SortOrder = 'asc' | 'desc';

export type JsonScalar = string | number | boolean | null;
export type JsonObject = Record<string, JsonScalar | unknown>;

export interface ExperimentProjectSummary {
  id: string;
  code: string;
  title: string;
  accessLevel: ProjectAccessLevel;
  status: ProjectStatus;
}

export interface ExperimentUserSummary {
  id: string;
  fullName: string;
  email: string;
  title: string | null;
}

export interface ExperimentGroupItem {
  id: string;
  experimentId: string;
  labId: string;
  groupCode: string;
  name: string;
  groupType: ExperimentGroupType;
  treatmentName: string;
  treatmentDose: number | null;
  treatmentUnit: string | null;
  experimentalUnit: string | null;
  replicateCount: number;
  blockLabel: string | null;
  description: string | null;
  factors: Record<string, unknown>;
  displayOrder: number;
  isActive: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExperimentReplicateItem {
  id: string;
  experimentId: string;
  groupId: string;
  groupCode: string;
  groupName: string;
  labId: string;
  replicateNumber: number;
  replicateCode: string;
  experimentalUnitLabel: string | null;
  blockNumber: number | null;
  sampleId: string | null;
  sampleCode: string | null;
  sampleName: string | null;
  status: ExperimentReplicateStatus;
  outcomeNotes: string | null;
  measurements: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExperimentSampleLinkItem {
  linkId: string;
  experimentId: string;
  sampleId: string;
  sampleCode: string;
  sampleName: string;
  sampleType: SampleType;
  sampleStatus: SampleStatus;
  organismSpecies: string | null;
  genotypeCultivar: string | null;
  groupId: string | null;
  groupCode: string | null;
  groupName: string | null;
  replicateId: string | null;
  replicateCode: string | null;
  usageRole: ExperimentSampleUsageRole;
  notes: string | null;
  isActive: boolean;
  linkedAt: string;
  linkedByFullName: string;
  unlinkedAt: string | null;
  unlinkedByFullName: string | null;
  unlinkReason: string | null;
}

export interface ExperimentSummaryItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  experimentCode: string;
  title: string;
  objective: string | null;
  description: string | null;
  experimentType: ExperimentType;
  designType: ExperimentDesignType;
  designConfig: Record<string, unknown>;
  organismSpecies: string | null;
  genotypeCultivar: string | null;
  experimentalMaterial: string | null;
  experimentalUnit: string | null;
  treatmentSummary: string | null;
  plannedReplicatesPerGroup: number;
  startDate: string | null;
  endDate: string | null;
  status: ExperimentStatus;
  notes: string | null;
  metadata: Record<string, unknown>;
  project: ExperimentProjectSummary;
  leadResearcher: ExperimentUserSummary;
  createdBy: ExperimentUserSummary;
  groupCount: number;
  replicateCount: number;
  linkedSampleCount: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExperimentDetailItem extends ExperimentSummaryItem {
  groups: ExperimentGroupItem[];
  replicates: ExperimentReplicateItem[];
  linkedSamples: ExperimentSampleLinkItem[];
  sampleLinkHistory: ExperimentSampleLinkItem[];
}

export interface ExperimentsPagination {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
}

export interface ExperimentsListResponse {
  lab: ActiveLabContext;
  items: ExperimentSummaryItem[];
  pagination: ExperimentsPagination;
  labMembers: LabResearcherOption[];
}

export type ExperimentWriteRole = Exclude<LabRole, 'viewer'>;

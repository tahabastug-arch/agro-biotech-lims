import type { ActiveLabContext } from '../auth/auth.types.js';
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

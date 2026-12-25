import type { LabRole } from '../labs/labs.types.js';

export type ProtocolStatus = 'draft' | 'active' | 'archived';

export type ProtocolCategory =
  | 'tissue_culture'
  | 'molecular_biology'
  | 'microbiology'
  | 'biochemistry'
  | 'phenotyping'
  | 'sample_prep'
  | 'other'
  | (string & {});

export type ElnEntryType =
  | 'experiment_prep'
  | 'materials_methods'
  | 'procedure_log'
  | 'observation'
  | 'measurement'
  | 'result'
  | 'protocol_deviation'
  | 'general_note';

export type ElnEntryStatus = 'draft' | 'finalized' | 'archived';

export interface ProtocolStepItem {
  stepNumber: number;
  title: string;
  instruction: string;
  durationMinutes?: number | null;
  temperatureC?: number | null;
  notes?: string | null;
}

export interface ProtocolMaterialItem {
  name: string;
  quantity?: string | null;
  unit?: string | null;
  notes?: string | null;
}

export interface ProtocolChemicalItem {
  name: string;
  concentration?: string | null;
  volume?: string | null;
  supplier?: string | null;
  notes?: string | null;
}

export interface ProtocolEquipmentItem {
  name: string;
  settings?: string | null;
  notes?: string | null;
}

export interface ProtocolVersionItem {
  id: string;
  protocolId: string;
  labId: string;
  versionNumber: number;
  titleSnapshot: string;
  changeSummary: string | null;
  steps: ProtocolStepItem[];
  materials: ProtocolMaterialItem[];
  chemicals: ProtocolChemicalItem[];
  equipment: ProtocolEquipmentItem[];
  parameters: Record<string, unknown>;
  notes: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface ProtocolItem {
  id: string;
  labId: string;
  protocolCode: string;
  title: string;
  description: string | null;
  purpose: string | null;
  category: ProtocolCategory;
  organismOrMaterial: string | null;
  status: ProtocolStatus;
  currentVersionNumber: number;
  createdByUserId: string;
  createdByName: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProtocolDetailItem extends ProtocolItem {
  versions: ProtocolVersionItem[];
}

export interface ElnMeasurementItem {
  parameterName: string;
  value: string;
  unit?: string | null;
  notes?: string | null;
}

export interface ElnEntrySampleLinkItem {
  id: string;
  sampleId: string;
  sampleCode: string;
  sampleName: string;
  sampleType: string;
  notes: string | null;
  linkedAt: string;
  linkedByUserId: string;
  linkedByName: string;
}

export interface ElnCorrectionSummaryItem {
  id: string;
  entryCode: string;
  title: string;
  status: ElnEntryStatus;
  correctionReason: string | null;
  createdByUserId: string;
  createdByName: string;
  recordedAt: string;
  finalizedAt: string | null;
}

export interface ElnEntryItem {
  id: string;
  labId: string;
  experimentId: string;
  experimentCode: string;
  experimentTitle: string;
  projectId: string;
  projectCode: string;
  entryCode: string;
  title: string;
  entryType: ElnEntryType;
  content: string;
  recordedAt: string;
  protocolId: string | null;
  protocolCode: string | null;
  protocolTitle: string | null;
  protocolVersionId: string | null;
  protocolVersionNumber: number | null;
  materialsAndEquipment: string | null;
  observationsAndResults: string | null;
  measurements: ElnMeasurementItem[];
  tags: string[];
  status: ElnEntryStatus;
  isCorrection: boolean;
  correctsEntryId: string | null;
  correctsEntryCode: string | null;
  correctsEntryTitle: string | null;
  correctionReason: string | null;
  finalizedAt: string | null;
  finalizedByUserId: string | null;
  finalizedByName: string | null;
  archivedAt: string | null;
  archivedByUserId: string | null;
  archiveReason: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  linkedSamples: ElnEntrySampleLinkItem[];
  correctionCount: number;
}

export interface ElnEntryDetailItem extends ElnEntryItem {
  corrections: ElnCorrectionSummaryItem[];
}

export interface ElnPaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ListProtocolsParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  search?: string | undefined;
  category?: string | undefined;
  status?: ProtocolStatus | undefined;
  sortBy?: 'createdAt' | 'updatedAt' | 'protocolCode' | 'title' | undefined;
  sortOrder?: 'asc' | 'desc' | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export interface ListElnEntriesParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  search?: string | undefined;
  experimentId?: string | undefined;
  sampleId?: string | undefined;
  entryType?: ElnEntryType | undefined;
  status?: ElnEntryStatus | undefined;
  createdByUserId?: string | undefined;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
  sortBy?: 'recordedAt' | 'createdAt' | 'updatedAt' | 'entryCode' | 'title' | undefined;
  sortOrder?: 'asc' | 'desc' | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export interface CreateProtocolInput {
  protocolCode: string;
  title: string;
  description?: string | null | undefined;
  purpose?: string | null | undefined;
  category: ProtocolCategory;
  organismOrMaterial?: string | null | undefined;
  status?: 'draft' | 'active' | undefined;
  initialVersion?: {
    changeSummary?: string | null | undefined;
    steps?: ProtocolStepItem[] | undefined;
    materials?: ProtocolMaterialItem[] | undefined;
    chemicals?: ProtocolChemicalItem[] | undefined;
    equipment?: ProtocolEquipmentItem[] | undefined;
    parameters?: Record<string, unknown> | undefined;
    notes?: string | null | undefined;
  } | undefined;
}

export interface UpdateProtocolInput {
  title?: string | undefined;
  description?: string | null | undefined;
  purpose?: string | null | undefined;
  category?: ProtocolCategory | undefined;
  organismOrMaterial?: string | null | undefined;
  status?: ProtocolStatus | undefined;
}

export interface CreateProtocolVersionInput {
  changeSummary?: string | null | undefined;
  steps?: ProtocolStepItem[] | undefined;
  materials?: ProtocolMaterialItem[] | undefined;
  chemicals?: ProtocolChemicalItem[] | undefined;
  equipment?: ProtocolEquipmentItem[] | undefined;
  parameters?: Record<string, unknown> | undefined;
  notes?: string | null | undefined;
  activateProtocol?: boolean | undefined;
}

export interface CreateElnEntryInput {
  experimentId: string;
  entryCode: string;
  title: string;
  entryType: ElnEntryType;
  content: string;
  recordedAt?: string | undefined;
  protocolId?: string | null | undefined;
  protocolVersionId?: string | null | undefined;
  materialsAndEquipment?: string | null | undefined;
  observationsAndResults?: string | null | undefined;
  measurements?: ElnMeasurementItem[] | undefined;
  tags?: string[] | undefined;
  sampleIds?: string[] | undefined;
  finalizeImmediately?: boolean | undefined;
}

export interface UpdateElnEntryInput {
  title?: string | undefined;
  entryType?: ElnEntryType | undefined;
  content?: string | undefined;
  recordedAt?: string | undefined;
  protocolId?: string | null | undefined;
  protocolVersionId?: string | null | undefined;
  materialsAndEquipment?: string | null | undefined;
  observationsAndResults?: string | null | undefined;
  measurements?: ElnMeasurementItem[] | undefined;
  tags?: string[] | undefined;
  sampleIds?: string[] | undefined;
}

export interface CreateElnCorrectionInput {
  entryCode: string;
  title: string;
  entryType?: ElnEntryType | undefined;
  content: string;
  recordedAt?: string | undefined;
  correctionReason: string;
  materialsAndEquipment?: string | null | undefined;
  observationsAndResults?: string | null | undefined;
  measurements?: ElnMeasurementItem[] | undefined;
  tags?: string[] | undefined;
  sampleIds?: string[] | undefined;
  finalizeImmediately?: boolean | undefined;
}

export interface ElnWriteActorParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  userRole: LabRole;
  ipAddress?: string | null | undefined;
}

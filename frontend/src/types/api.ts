export type LabRole =
  | 'lab_admin'
  | 'principal_investigator'
  | 'researcher'
  | 'analyst'
  | 'technician'
  | 'quality_manager'
  | 'viewer';

export interface UserLabMembership {
  labId: string;
  labCode: string;
  labName: string;
  department: string;
  role: LabRole;
  isPrimary: boolean;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  title: string | null;
}

export interface ActiveLabContext {
  id: string;
  code: string;
  name: string;
  department: string;
  role: LabRole;
}

export interface AuthSessionPayload {
  user: AuthenticatedUser;
  activeLab: ActiveLabContext;
  memberships: UserLabMembership[];
  session: {
    id: string;
    expiresAt: string;
  };
  csrfToken: string | null;
}

export type ProjectStatus = 'planning' | 'active' | 'on_hold' | 'completed' | 'archived';
export type ProjectAccessLevel = 'lab_members' | 'restricted';
export type ProjectMemberRole = 'project_lead' | 'researcher' | 'analyst' | 'observer';

export interface ProjectSummaryItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  code: string;
  title: string;
  summary: string | null;
  cropSpecies: string | null;
  researchArea: string;
  status: ProjectStatus;
  accessLevel: ProjectAccessLevel;
  startDate: string | null;
  targetEndDate: string | null;
  leadResearcher: {
    id: string;
    fullName: string;
    title: string | null;
  };
  myProjectRole: ProjectMemberRole | null;
  updatedAt: string;
}

export interface ProjectsListResponse {
  lab: ActiveLabContext;
  count: number;
  projects: ProjectSummaryItem[];
}

export interface CreateProjectRequest {
  code: string;
  title: string;
  summary?: string | null;
  cropSpecies?: string | null;
  researchArea: string;
  status?: ProjectStatus;
  accessLevel?: ProjectAccessLevel;
  leadResearcherId?: string;
  startDate?: string | null;
  targetEndDate?: string | null;
}

export interface UpdateProjectRequest {
  title?: string;
  summary?: string | null;
  cropSpecies?: string | null;
  researchArea?: string;
  status?: ProjectStatus;
  accessLevel?: ProjectAccessLevel;
  leadResearcherId?: string;
  startDate?: string | null;
  targetEndDate?: string | null;
}

export interface ProjectMutationResponse {
  project: ProjectSummaryItem;
}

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
  quantity?: number | null;
  unitId?: string | null;
  unitSymbol?: string | null;
  unitName?: string | null;
  parentSampleId?: string | null;
  storagePlacements?: SampleStoragePlacementItem[];
  description: string | null;
  notes: string | null;
  metadata: SampleMetadata;
  project: SampleProjectSummary | null;
  responsibleResearcher: SampleUserSummary;
  createdBy: SampleUserSummary;
  linkedExperiments: SampleExperimentLinkItem[];
  experimentLinkHistory: SampleExperimentLinkItem[];
  linkedElnEntries?: SampleElnLinkItem[];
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

export interface CreateSamplePayload {
  sampleCode: string;
  name: string;
  sampleType: SampleType;
  projectId?: string | null;
  source?: string | null;
  organismSpecies?: string | null;
  genotypeCultivar?: string | null;
  materialType?: string | null;
  collectionDate?: string | null;
  responsibleResearcherId?: string;
  status?: Exclude<SampleStatus, 'archived'>;
  storageCondition?: string | null;
  storageLocation?: string | null;
  quantity?: number | null;
  unitId?: string | null;
  parentSampleId?: string | null;
  description?: string | null;
  notes?: string | null;
  metadata?: SampleMetadata;
}

export type UpdateSamplePayload = Partial<CreateSamplePayload>;

// Experiment Management Types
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
  project: SampleProjectSummary;
  leadResearcher: SampleUserSummary;
  createdBy: SampleUserSummary;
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

export interface ExperimentsListResponse {
  lab: ActiveLabContext;
  items: ExperimentSummaryItem[];
  pagination: SamplesPagination;
  labMembers: LabResearcherOption[];
}

export interface CreateExperimentPayload {
  experimentCode: string;
  title: string;
  projectId: string;
  objective?: string | null;
  description?: string | null;
  leadResearcherId?: string;
  experimentType: ExperimentType;
  designType?: ExperimentDesignType;
  designConfig?: Record<string, unknown>;
  organismSpecies?: string | null;
  genotypeCultivar?: string | null;
  experimentalMaterial?: string | null;
  experimentalUnit?: string | null;
  treatmentSummary?: string | null;
  plannedReplicatesPerGroup?: number;
  startDate?: string | null;
  endDate?: string | null;
  status?: Exclude<ExperimentStatus, 'archived'>;
  notes?: string | null;
  metadata?: Record<string, unknown>;
}

export type UpdateExperimentPayload = Partial<Omit<CreateExperimentPayload, 'projectId'>>;

export interface CreateExperimentGroupPayload {
  groupCode: string;
  name: string;
  groupType: ExperimentGroupType;
  treatmentName: string;
  treatmentDose?: number | null;
  treatmentUnit?: string | null;
  experimentalUnit?: string | null;
  replicateCount?: number;
  blockLabel?: string | null;
  description?: string | null;
  factors?: Record<string, unknown>;
  displayOrder?: number;
  autoGenerateReplicates?: boolean;
}

export type UpdateExperimentGroupPayload = Partial<
  Omit<CreateExperimentGroupPayload, 'autoGenerateReplicates'>
>;

export interface CreateExperimentReplicatePayload {
  groupId: string;
  replicateNumber: number;
  replicateCode: string;
  experimentalUnitLabel?: string | null;
  blockNumber?: number | null;
  sampleId?: string | null;
  status?: ExperimentReplicateStatus;
  outcomeNotes?: string | null;
  measurements?: Record<string, unknown>;
}

export type UpdateExperimentReplicatePayload = Partial<
  Omit<CreateExperimentReplicatePayload, 'groupId'>
>;

export interface LinkSampleToExperimentPayload {
  sampleId: string;
  groupId?: string | null;
  replicateId?: string | null;
  usageRole?: ExperimentSampleUsageRole;
  notes?: string | null;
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

export type ProtocolStatus = 'draft' | 'active' | 'archived';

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
  category: string;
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

export interface ProtocolsListResponse {
  lab: ActiveLabContext;
  items: ProtocolItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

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

export interface ElnEntriesListResponse {
  lab: ActiveLabContext;
  items: ElnEntryItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  labMembers: LabResearcherOption[];
}

export interface CreateProtocolPayload {
  protocolCode: string;
  title: string;
  description?: string | null;
  purpose?: string | null;
  category: string;
  organismOrMaterial?: string | null;
  status?: 'draft' | 'active';
  initialVersion?: {
    changeSummary?: string | null;
    steps?: ProtocolStepItem[];
    materials?: ProtocolMaterialItem[];
    chemicals?: ProtocolChemicalItem[];
    equipment?: ProtocolEquipmentItem[];
    parameters?: Record<string, unknown>;
    notes?: string | null;
  };
}

export interface CreateProtocolVersionPayload {
  changeSummary?: string | null;
  steps?: ProtocolStepItem[];
  materials?: ProtocolMaterialItem[];
  chemicals?: ProtocolChemicalItem[];
  equipment?: ProtocolEquipmentItem[];
  parameters?: Record<string, unknown>;
  notes?: string | null;
  activateProtocol?: boolean;
}

export interface CreateElnEntryPayload {
  experimentId: string;
  entryCode: string;
  title: string;
  entryType: ElnEntryType;
  content: string;
  recordedAt?: string;
  protocolId?: string | null;
  protocolVersionId?: string | null;
  materialsAndEquipment?: string | null;
  observationsAndResults?: string | null;
  measurements?: ElnMeasurementItem[];
  tags?: string[];
  sampleIds?: string[];
  finalizeImmediately?: boolean;
}

export type UpdateElnEntryPayload = Partial<
  Omit<CreateElnEntryPayload, 'experimentId' | 'entryCode' | 'finalizeImmediately'>
>;

export interface CreateElnCorrectionPayload {
  entryCode: string;
  title: string;
  entryType?: ElnEntryType;
  content: string;
  recordedAt?: string;
  correctionReason: string;
  materialsAndEquipment?: string | null;
  observationsAndResults?: string | null;
  measurements?: ElnMeasurementItem[];
  tags?: string[];
  sampleIds?: string[];
  finalizeImmediately?: boolean;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  database: string;
  timestamp: string;
}

// ============================================================================
// Y6: Laboratory Inventory & Consumables Types
// ============================================================================

export type StorageLocationType =
  | 'room'
  | 'cabinet'
  | 'shelf'
  | 'drawer'
  | 'refrigerator'
  | 'freezer'
  | 'other';

export type InventoryMaterialType =
  | 'chemical'
  | 'consumable'
  | 'media_component'
  | 'biological_material'
  | 'lab_ware'
  | 'other';

export type InventoryItemStatus = 'active' | 'archived';

export type InventoryLotStatus =
  | 'active'
  | 'quarantined'
  | 'depleted'
  | 'expired'
  | 'archived';

export type StockMovementType =
  | 'initial_stock'
  | 'purchase_receipt'
  | 'lab_use'
  | 'experiment_use'
  | 'eln_use'
  | 'return_in'
  | 'loss_waste'
  | 'disposal'
  | 'count_adjustment'
  | 'transfer_out'
  | 'transfer_in'
  | 'reversal';

export interface StorageLocationItem {
  id: string;
  labId: string;
  parentLocationId: string | null;
  parentLocationName: string | null;
  locationCode: string;
  name: string;
  locationType: StorageLocationType;
  temperatureCondition: string | null;
  description: string | null;
  isActive: boolean;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryItemSummary {
  id: string;
  labId: string;
  itemCode: string;
  name: string;
  category: string;
  materialType: InventoryMaterialType;
  manufacturer: string | null;
  supplier: string | null;
  catalogNumber: string | null;
  casNumber: string | null;
  molecularFormula: string | null;
  molecularWeight: string | null;
  purityOrConcentration: string | null;
  baseUnit: string;
  criticalStockLevel: number;
  storageConditions: string | null;
  hazardInfo: string | null;
  description: string | null;
  status: InventoryItemStatus;
  archivedAt: string | null;
  totalCurrentQuantity: number;
  activeLotCount: number;
  nearestExpirationDate: string | null;
  isBelowCritical: boolean;
  hasExpiringSoonLot: boolean;
  hasExpiredLot: boolean;
  hasDepletedLot: boolean;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryLotItem {
  id: string;
  labId: string;
  inventoryItemId: string;
  itemCode: string;
  itemName: string;
  lotNumber: string;
  manufacturer: string | null;
  supplier: string | null;
  purchaseDate: string | null;
  receivedDate: string | null;
  expirationDate: string | null;
  openedDate: string | null;
  initialQuantity: number;
  currentQuantity: number;
  unit: string;
  purityOrConcentration: string | null;
  storageLocationId: string | null;
  storageLocationCode: string | null;
  storageLocationName: string | null;
  status: InventoryLotStatus;
  isExpiringSoon: boolean;
  isExpired: boolean;
  documentReference: string | null;
  notes: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface LotLocationHistoryItem {
  id: string;
  labId: string;
  lotId: string;
  fromLocationId: string | null;
  fromLocationName: string | null;
  toLocationId: string | null;
  toLocationName: string | null;
  movedByUserId: string;
  movedByName: string;
  movedAt: string;
  reason: string | null;
}

export interface StockMovementItem {
  id: string;
  labId: string;
  inventoryItemId: string;
  itemCode: string;
  itemName: string;
  lotId: string;
  lotNumber: string;
  movementType: StockMovementType;
  direction: 1 | -1;
  quantity: number;
  unit: string;
  occurredAt: string;
  performedByUserId: string;
  performedByName: string;
  notes: string | null;
  projectId: string | null;
  projectCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  experimentTitle: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  elnEntryTitle: string | null;
  reversesMovementId: string | null;
  isReversed: boolean;
  transferPeerLabId: string | null;
  quantityBefore: number;
  quantityAfter: number;
  createdAt: string;
}

export interface LinkedExperimentUsageSummary {
  experimentId: string;
  experimentCode: string;
  experimentTitle: string;
  totalUsedQuantity: number;
  unit: string;
  movementCount: number;
  lastUsedAt: string;
}

export interface LinkedElnUsageSummary {
  elnEntryId: string;
  elnEntryCode: string;
  elnEntryTitle: string;
  experimentId: string;
  experimentCode: string;
  totalUsedQuantity: number;
  unit: string;
  movementCount: number;
  lastUsedAt: string;
}

export interface InventoryItemDetail extends InventoryItemSummary {
  lots: InventoryLotItem[];
  recentMovements: StockMovementItem[];
  linkedExperiments: LinkedExperimentUsageSummary[];
  linkedElnEntries: LinkedElnUsageSummary[];
}

export interface InventoryLotDetail extends InventoryLotItem {
  locationHistory: LotLocationHistoryItem[];
  movements: StockMovementItem[];
}

export interface InventoryAlertsSummary {
  lab: ActiveLabContext;
  expiringWindowDays: number;
  criticalItems: InventoryItemSummary[];
  expiringSoonLots: InventoryLotItem[];
  expiredLots: InventoryLotItem[];
  depletedLots: InventoryLotItem[];
}

export interface InventoryItemsListResponse {
  lab: ActiveLabContext;
  items: InventoryItemSummary[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface StockMovementsListResponse {
  lab: ActiveLabContext;
  items: StockMovementItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface CreateStorageLocationPayload {
  parentLocationId?: string | null;
  locationCode: string;
  name: string;
  locationType: StorageLocationType;
  temperatureCondition?: string | null;
  description?: string | null;
}

export interface CreateInventoryItemPayload {
  itemCode: string;
  name: string;
  category: string;
  materialType: InventoryMaterialType;
  manufacturer?: string | null;
  supplier?: string | null;
  catalogNumber?: string | null;
  casNumber?: string | null;
  molecularFormula?: string | null;
  molecularWeight?: string | null;
  purityOrConcentration?: string | null;
  baseUnit: string;
  criticalStockLevel?: number;
  storageConditions?: string | null;
  hazardInfo?: string | null;
  description?: string | null;
}

export type UpdateInventoryItemPayload = Partial<Omit<CreateInventoryItemPayload, 'itemCode'>>;

export interface CreateInventoryLotPayload {
  inventoryItemId: string;
  lotNumber: string;
  manufacturer?: string | null;
  supplier?: string | null;
  purchaseDate?: string | null;
  receivedDate?: string | null;
  expirationDate?: string | null;
  openedDate?: string | null;
  initialQuantity: number;
  unit?: string;
  purityOrConcentration?: string | null;
  storageLocationId?: string | null;
  status?: InventoryLotStatus;
  documentReference?: string | null;
  notes?: string | null;
}

export interface RecordStockMovementPayload {
  inventoryItemId: string;
  lotId: string;
  movementType: StockMovementType;
  direction?: 1 | -1;
  quantity: number;
  unit: string;
  occurredAt?: string;
  notes?: string | null;
  projectId?: string | null;
  experimentId?: string | null;
  elnEntryId?: string | null;
}

// ============================================================================
// Y7: Equipment & Instruments Management Types
// ============================================================================

export type EquipmentStatus =
  | 'active'
  | 'out_of_service'
  | 'maintenance'
  | 'calibration'
  | 'out_of_order'
  | 'retired';

export type ReservationStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'completed';

export type MaintenanceType =
  | 'periodic'
  | 'breakdown'
  | 'preventive'
  | 'part_replacement'
  | 'cleaning_check'
  | 'other';

export type CalibrationAcceptanceStatus = 'passed' | 'failed' | 'conditional';

export type ComputedCalibrationStatus =
  | 'valid'
  | 'expiring_soon'
  | 'expired'
  | 'failed'
  | 'not_required';

export type EquipmentUsageStatus = 'in_progress' | 'completed';

export interface EquipmentSummaryItem {
  id: string;
  labId: string;
  equipmentCode: string;
  name: string;
  category: string;
  brand: string | null;
  model: string | null;
  serialNumber: string | null;
  manufacturer: string | null;
  supplier: string | null;
  purchaseDate: string | null;
  installationDate: string | null;
  warrantyEndDate: string | null;
  storageLocationId: string | null;
  storageLocationName: string | null;
  physicalLocation: string | null;
  responsibleUserId: string | null;
  responsibleUserName: string | null;
  technicalSpecs: string | null;
  usageInstructions: string | null;
  description: string | null;
  metadata: Record<string, unknown>;
  requiresCalibration: boolean;
  calibrationIntervalDays: number | null;
  maintenanceIntervalDays: number | null;
  status: EquipmentStatus;
  isArchived: boolean;
  archivedAt: string | null;
  calibrationStatus: ComputedCalibrationStatus;
  nextCalibrationDate: string | null;
  nextMaintenanceDate: string | null;
  isMaintenanceDueSoon: boolean;
  isMaintenanceOverdue: boolean;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface EquipmentReservationItem {
  id: string;
  labId: string;
  equipmentId: string;
  equipmentCode: string;
  equipmentName: string;
  reservedByUserId: string;
  reservedByName: string;
  startTime: string;
  endTime: string;
  purpose: string;
  projectId: string | null;
  projectCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  experimentTitle: string | null;
  notes: string | null;
  status: ReservationStatus;
  reviewedByUserId: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EquipmentMaintenanceItem {
  id: string;
  labId: string;
  equipmentId: string;
  equipmentCode: string;
  equipmentName: string;
  maintenanceType: MaintenanceType;
  reason: string;
  startDate: string;
  endDate: string | null;
  performedBy: string;
  actionsTaken: string;
  replacedParts: string | null;
  cost: number | null;
  outcome: string;
  nextMaintenanceDate: string | null;
  notes: string | null;
  stockMovementId: string | null;
  stockItemCode: string | null;
  stockItemName: string | null;
  stockLotNumber: string | null;
  stockQuantity: number | null;
  stockUnit: string | null;
  isCorrection: boolean;
  correctsRecordId: string | null;
  correctionReason: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface EquipmentCalibrationItem {
  id: string;
  labId: string;
  equipmentId: string;
  equipmentCode: string;
  equipmentName: string;
  calibrationDate: string;
  performedBy: string;
  method: string;
  referenceStandard: string;
  result: string;
  acceptanceStatus: CalibrationAcceptanceStatus;
  certificateReference: string | null;
  validUntil: string | null;
  nextCalibrationDate: string | null;
  notes: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface EquipmentUsageLogItem {
  id: string;
  labId: string;
  equipmentId: string;
  equipmentCode: string;
  equipmentName: string;
  userId: string;
  userName: string;
  reservationId: string | null;
  projectId: string | null;
  projectCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  experimentTitle: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  elnEntryTitle: string | null;
  startedAt: string;
  endedAt: string | null;
  purpose: string;
  preUseCondition: string | null;
  postUseCondition: string | null;
  notes: string | null;
  status: EquipmentUsageStatus;
  createdAt: string;
}

export interface EquipmentDetailItem extends EquipmentSummaryItem {
  reservations: EquipmentReservationItem[];
  maintenanceRecords: EquipmentMaintenanceItem[];
  calibrationRecords: EquipmentCalibrationItem[];
  usageLogs: EquipmentUsageLogItem[];
}

export interface EquipmentAlertsSummary {
  windowDays: number;
  upcomingMaintenance: EquipmentSummaryItem[];
  overdueMaintenance: EquipmentSummaryItem[];
  expiringCalibration: EquipmentSummaryItem[];
  expiredOrFailedCalibration: EquipmentSummaryItem[];
}

export interface EquipmentListResponse {
  items: EquipmentSummaryItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface CreateEquipmentPayload {
  equipmentCode: string;
  name: string;
  category: string;
  brand?: string | null;
  model?: string | null;
  serialNumber?: string | null;
  manufacturer?: string | null;
  supplier?: string | null;
  purchaseDate?: string | null;
  installationDate?: string | null;
  warrantyEndDate?: string | null;
  storageLocationId?: string | null;
  physicalLocation?: string | null;
  responsibleUserId?: string | null;
  technicalSpecs?: string | null;
  usageInstructions?: string | null;
  description?: string | null;
  metadata?: Record<string, unknown>;
  requiresCalibration?: boolean;
  calibrationIntervalDays?: number | null;
  maintenanceIntervalDays?: number | null;
  status?: EquipmentStatus;
}

export type UpdateEquipmentPayload = Partial<Omit<CreateEquipmentPayload, 'equipmentCode'>>;

export interface CreateReservationPayload {
  equipmentId: string;
  startTime: string;
  endTime: string;
  purpose: string;
  projectId?: string | null;
  experimentId?: string | null;
  notes?: string | null;
}

export interface CreateMaintenancePayload {
  equipmentId: string;
  maintenanceType: MaintenanceType;
  reason: string;
  startDate: string;
  endDate?: string | null;
  performedBy: string;
  actionsTaken: string;
  replacedParts?: string | null;
  cost?: number | null;
  outcome: string;
  nextMaintenanceDate?: string | null;
  notes?: string | null;
  setEquipmentStatus?: EquipmentStatus | null;
  sparePart?: {
    inventoryItemId: string;
    lotId: string;
    quantity: number;
    unit: string;
  } | null;
  isCorrection?: boolean;
  correctsRecordId?: string | null;
  correctionReason?: string | null;
}

export interface CreateCalibrationPayload {
  equipmentId: string;
  calibrationDate: string;
  performedBy: string;
  method: string;
  referenceStandard: string;
  result: string;
  acceptanceStatus: CalibrationAcceptanceStatus;
  certificateReference?: string | null;
  validUntil?: string | null;
  nextCalibrationDate?: string | null;
  notes?: string | null;
}

export interface StartEquipmentUsagePayload {
  equipmentId: string;
  reservationId?: string | null;
  projectId?: string | null;
  experimentId?: string | null;
  elnEntryId?: string | null;
  purpose: string;
  preUseCondition?: string | null;
  notes?: string | null;
}

export interface CompleteEquipmentUsagePayload {
  postUseCondition?: string | null;
  notes?: string | null;
}

// ============================================================================
// Y8: Scientific Data & Measurements Management Types
// ============================================================================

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

export interface DatasetsListResponse {
  items: DatasetSummaryItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface DatasetObservationsListResponse {
  items: DatasetObservationItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

// ============================================================================
// Y9: Statistical Analysis & R Integration Types
// ============================================================================

export type AnalysisStatus =
  | 'draft'
  | 'ready'
  | 'running'
  | 'completed'
  | 'failed'
  | 'archived';

export type AnalysisCategory =
  | 'descriptive'
  | 'assumption_check'
  | 'comparative'
  | 'correlation'
  | 'pca'
  | 'regression'
  | 'survival'
  | 'custom';

export type KnownAnalysisMethod =
  | 'descriptive_stats'
  | 'assumption_suite'
  | 'student_t_test'
  | 'welch_t_test'
  | 'paired_t_test'
  | 'one_way_anova'
  | 'two_way_anova'
  | 'welch_anova'
  | 'tukey_hsd'
  | 'games_howell'
  | 'kruskal_wallis'
  | 'dunn_test'
  | 'mann_whitney_u'
  | 'wilcoxon_signed_rank'
  | 'repeated_measures_anova'
  | 'friedman_test'
  | 'pearson_correlation'
  | 'spearman_correlation'
  | 'kendall_correlation'
  | 'pca'
  | 'ancova'
  | 'split_plot_anova'
  | 'glm_analysis'
  | 'analytical_calibration_regression'
  | 'analytical_qc_control_chart';

export type AnalysisMethod = KnownAnalysisMethod | (string & {});

export type ExperimentalDesign =
  | 'crd'
  | 'rcbd'
  | 'factorial'
  | 'split_plot'
  | 'one_factor'
  | 'two_factor'
  | 'observational';

export type MissingDataPolicy =
  | 'exclude_listwise'
  | 'exclude_pairwise'
  | 'flag_only';

export type MultipleComparisonAdjustment =
  | 'tukey'
  | 'holm'
  | 'bonferroni'
  | 'bh'
  | 'none';

export type VariableTransformation = 'none' | 'log10' | 'ln' | 'sqrt' | 'scale';

export interface AnalysisFilterRule {
  variableCode: string;
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'not_missing';
  value?: string | number | null;
}

export interface AnalysisConfigurationItem {
  id: string;
  analysisId: string;
  experimentalDesign: ExperimentalDesign;
  dependentVariableId: string | null;
  independentVariableIds: string[];
  groupingFactorIds: string[];
  blockVariableId: string | null;
  replicateVariableId: string | null;
  selectedVariableIds: string[];
  isPaired: boolean;
  pairingIdentifier: string | null;
  excludedObservationIds: string[];
  exclusionReasons: Record<string, string>;
  missingDataPolicy: MissingDataPolicy;
  filters: AnalysisFilterRule[];
  transformations: Record<string, VariableTransformation>;
  multipleComparisonAdjustment: MultipleComparisonAdjustment;
  confidenceLevel: number;
  pcaCenter: boolean;
  pcaScale: boolean;
  methodParameters?: Record<string, unknown>;
  updatedAt: string;
}

export interface AnalysisSummaryItem {
  id: string;
  labId: string;
  analysisCode: string;
  title: string;
  description: string | null;
  projectId: string | null;
  projectCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  datasetId: string;
  datasetCode: string;
  datasetTitle: string;
  datasetRevisionNumber: number;
  status: AnalysisStatus;
  analysisCategory: AnalysisCategory;
  analysisMethod: AnalysisMethod;
  methodDefinitionId?: string | null;
  methodVersionId?: string | null;
  methodVersion?: number | null;
  templateId?: string | null;
  templateVersionId?: string | null;
  templateVersion?: number | null;
  engineKey?: string | null;
  rVersion: string | null;
  rPackages: Record<string, string>;
  lastRunAt: string | null;
  archivedAt: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  runCount: number;
}

export interface AnalysisRunItem {
  id: string;
  analysisId: string;
  runNumber: number;
  datasetId: string;
  datasetRevisionNumber: number;
  analysisMethod: AnalysisMethod;
  status: 'running' | 'completed' | 'failed';
  parametersSnapshot: Record<string, unknown>;
  dataPrepSnapshot: Record<string, unknown>;
  excludedObservationsSnapshot: Array<{ observationId: string; observationCode: string | null; reason: string }>;
  assumptionResults: Record<string, unknown> | null;
  rVersion: string | null;
  rPackages: Record<string, string>;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  executedByUserId: string;
  executedByName: string;
  errorCode: string | null;
  errorMessage: string | null;
  stdoutLog?: string;
  stderrLog?: string;
  exitCode?: number | null;
}

export interface AnalysisResultItem {
  id: string;
  analysisId: string;
  runId: string;
  summaryMetrics: Record<string, unknown>;
  tables: Record<string, unknown[]>;
  recommendedMethod: { method: string; rationale: string } | null;
  warnings: string[];
  createdAt: string;
}

export interface AnalysisArtifactMetaItem {
  id: string;
  analysisId: string;
  runId: string | null;
  artifactType: 'r_script' | 'plot_png' | 'data_csv' | 'dictionary_csv' | 'result_json' | 'report_html';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  createdAt: string;
}

export interface AnalysisDetailItem extends AnalysisSummaryItem {
  configuration: AnalysisConfigurationItem;
  runs: AnalysisRunItem[];
  latestResult: AnalysisResultItem | null;
  artifacts: AnalysisArtifactMetaItem[];
}

export interface AnalysisDataPreviewResult {
  totalObservations: number;
  includedCount: number;
  excludedCount: number;
  missingSummary: Record<string, number>;
  variables: Array<{
    id: string;
    variableCode: string;
    name: string;
    dataType: string;
    unit: string | null;
  }>;
  excludedObservations: Array<{
    observationId: string;
    observationCode: string | null;
    reason: string;
  }>;
  previewRows: Array<Record<string, unknown>>;
}

export interface AnalysesListResponse {
  items: AnalysisSummaryItem[];
  rWorkerAvailable: boolean;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}


// ============================================================================
// Y10 – Plant Genetic Material & Germplasm Management
// ============================================================================

export type PlantMaterialStatus =
  | 'active'
  | 'in_culture'
  | 'regenerating'
  | 'stored'
  | 'depleted'
  | 'archived';

export type PlantMaterialRelationshipType =
  | 'maternal_parent'
  | 'paternal_parent'
  | 'cross_progeny'
  | 'selfing_progeny'
  | 'selection'
  | 'mutation_or_transformation'
  | 'tissue_culture_derived'
  | 'regeneration_derived'
  | 'subculture_or_propagation';

export type SeedLotViabilityStatus = 'viable' | 'low_viability' | 'non_viable' | 'untested' | 'archived';

export type SeedLotMovementType =
  | 'initial_stock'
  | 'addition'
  | 'usage'
  | 'sowing'
  | 'transfer'
  | 'disposal'
  | 'loss'
  | 'germination_test';

export type InVitroCultureType =
  | 'callus'
  | 'shoot'
  | 'root'
  | 'embryo'
  | 'somatic_embryogenesis'
  | 'organogenesis'
  | 'other';

export type InVitroCultureStatus =
  | 'active'
  | 'developing'
  | 'contaminated'
  | 'necrotic'
  | 'ready_for_regeneration'
  | 'terminated'
  | 'archived';

export type MaterialStorageType =
  | 'room_temperature'
  | 'cold_storage'
  | 'controlled_temperature'
  | 'deep_freezer'
  | 'cryogenic'
  | 'in_vitro_slow_growth'
  | 'other';

export type MaterialStorageStatus = 'active' | 'transferred' | 'depleted' | 'discarded' | 'archived';

export type PloidyTestType =
  | 'chromosome_count'
  | 'flow_cytometry'
  | 'molecular_marker'
  | 'pcr_verification'
  | 'phenotypic'
  | 'other';

export type PloidyVerificationStatus = 'verified' | 'inconclusive' | 'failed' | 'pending';

export interface PlantMaterialSummaryItem {
  id: string;
  labId: string;
  materialCode: string;
  name: string;
  materialType: string;
  scientificName: string | null;
  genus: string | null;
  species: string | null;
  subspecies: string | null;
  cultivarOrLine: string | null;
  genotype: string | null;
  ploidy: string | null;
  geneticSource: string | null;
  providerInstitutionOrPerson: string | null;
  acquisitionDate: string | null;
  labEntryDate: string | null;
  responsibleResearcherId: string;
  responsibleResearcherName: string;
  projectId: string | null;
  projectCode: string | null;
  projectTitle: string | null;
  primarySampleId: string | null;
  primarySampleCode: string | null;
  description: string | null;
  metadata: Record<string, unknown>;
  status: PlantMaterialStatus;
  archivedAt: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  seedLotCount: number;
  explantCount: number;
  cultureCount: number;
  regenerationCount: number;
  syntheticSeedCount: number;
  storageCount: number;
}

export interface PlantMaterialSampleLinkItem {
  id: string;
  materialId: string;
  sampleId: string;
  sampleCode: string;
  sampleName: string;
  sampleStatus: string;
  relationshipNote: string | null;
  linkedByUserId: string;
  linkedByName: string;
  linkedAt: string;
}

export interface PlantMaterialRelationshipItem {
  id: string;
  sourceMaterialId: string;
  sourceMaterialCode: string;
  sourceMaterialName: string;
  derivedMaterialId: string;
  derivedMaterialCode: string;
  derivedMaterialName: string;
  relationshipType: PlantMaterialRelationshipType;
  operationDate: string;
  performedByUserId: string;
  performedByName: string;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  description: string | null;
  createdAt: string;
}

export interface SeedLotItem {
  id: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  lotCode: string;
  harvestDate: string | null;
  productionYear: number | null;
  quantity: number;
  unit: string;
  storageLocationId: string | null;
  storageLocationCode: string | null;
  storageLocationText: string | null;
  storageTemperature: string | null;
  humidityPercent: number | null;
  germinationRate: number | null;
  germinationTestDate: string | null;
  viabilityStatus: SeedLotViabilityStatus;
  responsibleUserId: string;
  responsibleUserName: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SeedLotMovementItem {
  id: string;
  seedLotId: string;
  movementType: SeedLotMovementType;
  quantityDelta: number;
  quantityBefore: number;
  quantityAfter: number;
  germinationRateRecorded: number | null;
  germinationTestDate: string | null;
  viabilityStatusRecorded: SeedLotViabilityStatus | null;
  experimentId: string | null;
  experimentCode: string | null;
  sampleId: string | null;
  sampleCode: string | null;
  performedByUserId: string;
  performedByName: string;
  notes: string | null;
  occurredAt: string;
}

export interface PlantExplantItem {
  id: string;
  explantCode: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  seedLotId: string | null;
  seedLotCode: string | null;
  sampleId: string | null;
  sampleCode: string | null;
  explantType: string;
  collectionDate: string;
  donorPlantStage: string | null;
  explantAgeOrStage: string | null;
  sterilizationMethod: string | null;
  sterilizationDate: string | null;
  sterilizationMaterials: string | null;
  performedByUserId: string;
  performedByName: string;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  description: string | null;
  createdAt: string;
}

export interface InVitroCultureItem {
  id: string;
  cultureCode: string;
  explantId: string | null;
  explantCode: string | null;
  materialId: string;
  materialCode: string;
  materialName: string;
  parentCultureId: string | null;
  parentCultureCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  mediaName: string;
  mediaCode: string | null;
  mediaBatchId?: string | null;
  mediaBatchCode?: string | null;
  plantGrowthRegulators: string | null;
  pgrConcentrations: string | null;
  initiationDate: string;
  cultureType: InVitroCultureType;
  cultureConditions: string | null;
  temperatureC: number | null;
  lightConditions: string | null;
  photoperiod: string | null;
  subcultureCount: number;
  status: InVitroCultureStatus;
  contaminationStatus: string;
  contaminationAgent?: ContaminationAgent;
  contaminationDetectedAt?: string | null;
  contaminationNotes?: string | null;
  observationNotes: string | null;
  inventoryItemId: string | null;
  inventoryItemCode: string | null;
  inventoryStockMovementId: string | null;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentUsageLogId: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface SubcultureEventItem {
  id: string;
  previousCultureId: string;
  previousCultureCode: string;
  newCultureId: string;
  newCultureCode: string;
  subcultureDate: string;
  transferredAmount: string | null;
  newMediaName: string;
  newMediaCode: string | null;
  performedByUserId: string;
  performedByName: string;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  inventoryStockMovementId: string | null;
  notes: string | null;
  createdAt: string;
}

export interface PlantRegenerationItem {
  id: string;
  regenerantCode: string;
  sourceCultureId: string;
  sourceCultureCode: string;
  sourceExplantId: string | null;
  sourceExplantCode: string | null;
  materialId: string;
  materialCode: string;
  materialName: string;
  regenerantMaterialId: string | null;
  regenerantMaterialCode: string | null;
  regenerationDate: string;
  regenerationMethod: string | null;
  shootCount: number | null;
  rootingStatus: string | null;
  acclimatizationStatus: string | null;
  survivalStatus: string | null;
  ploidy: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  description: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface SyntheticSeedBatchItem {
  id: string;
  batchCode: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  sourceExplantId: string | null;
  sourceExplantCode: string | null;
  sourceCultureId: string | null;
  sourceCultureCode: string | null;
  encapsulationDate: string;
  encapsulationMethod: string | null;
  capsuleMatrix: string;
  sodiumAlginateConcentration: string | null;
  calciumChlorideConcentration: string | null;
  hardeningDuration: string | null;
  additives: string | null;
  storageConditions: string | null;
  storageTemperature: string | null;
  storageDuration: string | null;
  batchQuantity: number;
  capsuleIntegrity: string | null;
  viabilityStatus: string | null;
  conversionStatus: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  inventoryStockMovementId: string | null;
  equipmentUsageLogId: string | null;
  description: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface SyntheticSeedTestItem {
  id: string;
  batchId: string;
  testDate: string;
  sampleSize: number | null;
  viabilityPercent: number | null;
  conversionPercent: number | null;
  capsuleIntegrity: string | null;
  convertedRegenerationId: string | null;
  convertedRegenerantCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  notes: string | null;
  performedByUserId: string;
  performedByName: string;
  createdAt: string;
}

export interface MaterialStorageRecordItem {
  id: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  storageType: MaterialStorageType;
  storageLocationId: string | null;
  storageLocationCode: string | null;
  storageLocationText: string | null;
  cryoTank: string | null;
  cryoRack: string | null;
  cryoBox: string | null;
  cryoTube: string | null;
  temperatureC: number | null;
  startDate: string;
  nextCheckDate: string | null;
  lastCheckedAt: string | null;
  responsibleUserId: string;
  responsibleUserName: string;
  containerOrTubeCode: string | null;
  quantity: number;
  unit: string | null;
  status: MaterialStorageStatus;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MaterialStorageMovementItem {
  id: string;
  storageRecordId: string;
  movementType: string;
  fromLocationText: string | null;
  toLocationText: string | null;
  quantityDelta: number;
  performedByUserId: string;
  performedByName: string;
  notes: string | null;
  occurredAt: string;
}

export interface PlantPloidyVerificationItem {
  id: string;
  materialId: string;
  testType: PloidyTestType;
  testDate: string;
  methodUsed: string | null;
  resultSummary: string;
  ploidyResult: string | null;
  verificationStatus: PloidyVerificationStatus;
  datasetId: string | null;
  datasetCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  elnEntryId: string | null;
  elnEntryCode: string | null;
  documentName: string | null;
  documentUrlOrPath: string | null;
  performedByUserId: string;
  performedByName: string;
  createdAt: string;
}

export interface PlantMaterialExperimentLinkItem {
  id: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  experimentId: string;
  experimentCode: string;
  experimentTitle: string;
  experimentStatus: string;
  seedLotId: string | null;
  seedLotCode: string | null;
  explantId: string | null;
  explantCode: string | null;
  cultureId: string | null;
  cultureCode: string | null;
  roleInExperiment: string;
  notes: string | null;
  linkedAt: string;
}

export interface PlantMaterialDatasetLinkItem {
  id: string;
  materialId: string;
  datasetId: string;
  datasetCode: string;
  datasetTitle: string;
  datasetStatus: string;
  cultureStage: string | null;
  treatmentNote: string | null;
  linkedAt: string;
}

export interface PlantMaterialEquipmentLinkItem {
  id: string;
  materialId: string;
  equipmentId: string;
  equipmentCode: string;
  equipmentName: string;
  equipmentUsageLogId: string | null;
  processStage: string | null;
  notes: string | null;
  linkedAt: string;
}

export interface PlantMaterialDetailItem extends PlantMaterialSummaryItem {
  linkedSamples: PlantMaterialSampleLinkItem[];
  ancestors: PlantMaterialRelationshipItem[];
  descendants: PlantMaterialRelationshipItem[];
  seedLots: SeedLotItem[];
  explants: PlantExplantItem[];
  cultures: InVitroCultureItem[];
  subcultureEvents: SubcultureEventItem[];
  regenerations: PlantRegenerationItem[];
  syntheticSeedBatches: SyntheticSeedBatchItem[];
  storageRecords: MaterialStorageRecordItem[];
  ploidyVerifications: PlantPloidyVerificationItem[];
  experimentLinks: PlantMaterialExperimentLinkItem[];
  datasetLinks: PlantMaterialDatasetLinkItem[];
  equipmentLinks: PlantMaterialEquipmentLinkItem[];
}

export interface StorageAlertItem {
  storageRecordId: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  storageType: MaterialStorageType;
  storageLocationText: string | null;
  nextCheckDate: string;
  daysUntilDue: number;
  alertSeverity: 'overdue' | 'due_soon';
}

export interface PedigreeTreeResponse {
  rootMaterialId: string;
  maxDepth: number;
  nodes: Array<{
    id: string;
    materialCode: string;
    name: string;
    materialType: string;
    genotype: string | null;
    ploidy: string | null;
    direction: 'root' | 'ancestor' | 'descendant';
    depth: number;
  }>;
  edges: PlantMaterialRelationshipItem[];
}

// --- Y11: Kalite Yönetimi (QMS) ---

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
export type QualityRiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type QualityRootCauseMethod = '5_why' | 'fishbone' | 'root_cause_classification' | 'free_form';
export type QualityCapaActionType = 'corrective' | 'preventive' | 'containment' | 'immediate_correction';
export type QualityCapaStatus = 'planned' | 'in_progress' | 'completed' | 'verified' | 'ineffective' | 'cancelled';
export type QualityChangeControlType =
  | 'sop_protocol'
  | 'equipment'
  | 'method'
  | 'material'
  | 'software_system'
  | 'process'
  | 'storage_condition'
  | 'other';
export type QualityChangeControlStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'implementing'
  | 'verification'
  | 'closed'
  | 'cancelled';
export type QualityInternalAuditStatus = 'planned' | 'in_progress' | 'completed' | 'archived';
export type QualityAuditFindingSeverity = 'observation' | 'minor' | 'major' | 'critical';
export type ControlledDocumentType = 'sop' | 'work_instruction' | 'form' | 'policy' | 'guideline' | 'template' | 'other';
export type ControlledDocumentStatus = 'draft' | 'under_review' | 'approved' | 'effective' | 'obsolete' | 'archived';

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
  latestRiskLevel: QualityRiskLevel | null;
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
  riskLevel: QualityRiskLevel;
  scoringMethod: string;
  thresholdsSnapshot: Record<string, unknown>;
  rationale: string | null;
  mitigationRecommendation: string | null;
  reassessmentDate: string | null;
  residualRiskScore: number | null;
  residualRiskLevel: QualityRiskLevel | null;
  assessedByUserId: string;
  assessedByName: string;
  assessedAt: string;
}

export interface QualityRootCauseItem {
  id: string;
  qualityEventId: string;
  method: QualityRootCauseMethod;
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
  actionType: QualityCapaActionType;
  description: string;
  responsibleUserId: string;
  responsibleUserName: string;
  startDate: string;
  targetDueDate: string;
  completedAt: string | null;
  status: QualityCapaStatus;
  completionEvidence: string | null;
  effectivenessEvaluation: string | null;
  verifiedByUserId: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  replacesCapaId: string | null;
  isOverdue: boolean;
  createdAt: string;
}

export interface QualityEventDetailResponse {
  event: QualityEventItem;
  statusHistory: QualityEventStatusHistoryItem[];
  riskAssessments: QualityRiskAssessmentItem[];
  rootCauses: QualityRootCauseItem[];
  capas: QualityCapaItem[];
}

export interface QualityChangeControlItem {
  id: string;
  changeCode: string;
  changeType: QualityChangeControlType;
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
  status: QualityChangeControlStatus;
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
  status: QualityInternalAuditStatus;
  completedAt: string | null;
  findingCount: number;
  createdAt: string;
}

export interface QualityAuditFindingItem {
  id: string;
  auditId: string;
  findingCode: string;
  title: string;
  severity: QualityAuditFindingSeverity;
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

// --- Y12: Sistem Yönetimi ve Erişim Yönetişimi ---

export type GovernanceRoleKey =
  | 'platform_admin'
  | 'lab_admin'
  | 'principal_investigator'
  | 'researcher'
  | 'analyst'
  | 'technician'
  | 'quality_manager'
  | 'viewer';

export type GovernanceModuleKey =
  | 'dashboard'
  | 'projects'
  | 'samples'
  | 'experiments'
  | 'eln'
  | 'protocols'
  | 'inventory'
  | 'equipment'
  | 'datasets'
  | 'analyses'
  | 'plant_materials'
  | 'quality'
  | 'controlled_documents'
  | 'user_management'
  | 'lab_management'
  | 'audit_logs'
  | 'system_settings';

export interface AdminCapabilities {
  isPlatformAdmin: boolean;
  activeLabId: string;
  activeLabRole: LabRole;
  canAccessAdminPanel: boolean;
  canManageUsers: boolean;
  canManageLabs: boolean;
  canManageMemberships: boolean;
  canManageRoles: boolean;
  canManageProjectAccess: boolean;
  canManageSessions: boolean;
  canViewAuditLogs: boolean;
  canManageSystemSettings: boolean;
  canManageLabSettings: boolean;
}

export interface AdminOverviewSummary {
  totalUsersCount: number;
  activeUsersCount: number;
  totalLabsCount: number;
  activeLabsCount: number;
  activeSessionsCount: number;
  pendingInvitationsCount: number;
  recentAuditCount24h: number;
  unreadNotificationsCount: number;
}

export interface AdminUserItem {
  id: string;
  email: string;
  fullName: string;
  title: string | null;
  isActive: boolean;
  isPlatformAdmin: boolean;
  lastLoginAt: string | null;
  lastActivityAt: string | null;
  createdAt: string;
  updatedAt: string;
  labCount: number;
}

export interface AdminUserDetail {
  user: AdminUserItem;
  labMemberships: Array<{
    id: string;
    labId: string;
    labCode: string;
    labName: string;
    role: LabRole;
    isPrimary: boolean;
    isActive: boolean;
    joinedAt: string;
  }>;
  projectMemberships: Array<{
    id: string;
    projectId: string;
    projectCode: string;
    projectTitle: string;
    labId: string;
    projectRole: string;
    assignedAt: string;
  }>;
}

export interface AdminLabItem {
  id: string;
  code: string;
  name: string;
  department: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  memberCount: number;
  projectCount: number;
  adminNames: string[];
}

export interface AdminLabMembershipItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  userId: string;
  email: string;
  fullName: string;
  role: LabRole;
  isPrimary: boolean;
  isActive: boolean;
  joinedAt: string;
}

export interface AdminInvitationItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  email: string;
  fullName: string | null;
  role: LabRole;
  invitedByUserId: string;
  invitedByName: string;
  status: 'pending' | 'accepted' | 'declined' | 'revoked' | 'expired';
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface MembershipHistoryItem {
  id: string;
  labId: string;
  userId: string;
  userName: string;
  userEmail: string;
  action: string;
  previousRole: string | null;
  newRole: string | null;
  actorUserId: string;
  actorName: string;
  notes: string | null;
  createdAt: string;
}

export interface RolePermissionEntry {
  roleKey: GovernanceRoleKey;
  moduleKey: GovernanceModuleKey;
  canRead: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canArchive: boolean;
  canApprove: boolean;
  canManage: boolean;
  canExport: boolean;
  updatedAt: string;
}

export interface AdminProjectAccessItem {
  id: string;
  projectId: string;
  projectCode: string;
  projectTitle: string;
  accessLevel: string;
  labId: string;
  userId: string;
  userEmail: string;
  userName: string;
  projectRole: 'project_lead' | 'researcher' | 'analyst' | 'observer';
  assignedAt: string;
}

export interface ProjectAccessHistoryItem {
  id: string;
  projectId: string;
  projectCode: string;
  labId: string;
  userId: string;
  userName: string;
  action: string;
  previousRole: string | null;
  newRole: string | null;
  actorUserId: string;
  actorName: string;
  notes: string | null;
  createdAt: string;
}

export interface AdminSessionItem {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  activeLabId: string;
  activeLabCode: string;
  activeLabName: string;
  ipAddress: string | null;
  userAgent: string | null;
  expiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string;
  createdAt: string;
  status: 'active' | 'expired' | 'revoked';
}

export interface AdminAuditLogItem {
  id: string;
  labId: string | null;
  labCode: string | null;
  actorUserId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  eventType: string;
  entityType: string;
  entityId: string | null;
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SystemSettingItem {
  settingKey: string;
  settingValue: unknown;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  scope: 'platform';
  description: string;
  minValue: number | null;
  maxValue: number | null;
  allowedValues: unknown[] | null;
  isSecurityCritical: boolean;
  updatedAt: string;
}

export interface LabSettingItem {
  id: string;
  labId: string;
  settingKey: string;
  settingValue: unknown;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  description: string;
  updatedAt: string;
}

export interface AdminNotificationItem {
  id: string;
  labId: string | null;
  notificationType: string;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}


// ============================================================================
// Y13 – Platform Operations & Reliability Types
// ============================================================================

export type StoredFileEntityType =
  | 'project'
  | 'sample'
  | 'experiment'
  | 'eln_entry'
  | 'protocol'
  | 'plant_material'
  | 'analysis'
  | 'quality_event'
  | 'controlled_document'
  | 'molecular_plasmid'
  | 'molecular_construct'
  | 'system'
  | 'other';

export interface StoredFileItem {
  id: string;
  labId: string;
  ownerUserId: string;
  ownerName: string;
  uploadedByUserId: string;
  uploadedByName: string;
  entityType: StoredFileEntityType;
  entityId: string | null;
  originalFilename: string;
  mimeType: string;
  detectedMimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  storageProvider: 'local_fs' | 's3_compatible';
  currentVersion: number;
  retentionPolicy: 'standard' | 'regulatory_long_term' | 'temporary';
  retentionUntil: string | null;
  status: 'active' | 'archived' | 'retention_flagged';
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredFileVersionItem {
  id: string;
  fileId: string;
  versionNumber: number;
  originalFilename: string;
  mimeType: string;
  detectedMimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  uploadedByUserId: string;
  uploadedByName: string;
  notes: string | null;
  createdAt: string;
}

export type BackgroundJobType =
  | 'r_analysis_execution'
  | 'csv_export'
  | 'csv_import'
  | 'report_generation'
  | 'file_integrity_check'
  | 'expired_invitations_cleanup'
  | 'notification_dispatch'
  | 'retention_policy_check';

export type BackgroundJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface BackgroundJobItem {
  id: string;
  labId: string | null;
  createdByUserId: string;
  createdByName: string;
  jobType: BackgroundJobType;
  status: BackgroundJobStatus;
  progressPercent: number;
  progressMessage: string | null;
  idempotencyKey: string | null;
  attemptCount: number;
  maxAttempts: number;
  timeoutMs: number;
  startedAt: string | null;
  completedAt: string | null;
  nextRunAt: string;
  errorCode: string | null;
  errorMessage: string | null;
  resultSummary: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackgroundJobEventItem {
  id: string;
  jobId: string;
  labId: string | null;
  eventType: string;
  previousStatus: string | null;
  newStatus: string | null;
  attemptNumber: number;
  message: string | null;
  createdAt: string;
}

export interface SystemLogItem {
  id: string;
  labId: string | null;
  userId: string | null;
  requestId: string | null;
  level: 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  module: string;
  action: string;
  errorCode: string | null;
  durationMs: number | null;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface BackupRecordItem {
  id: string;
  initiatedByUserId: string;
  initiatedByName: string;
  backupType: 'full_logical_and_storage' | 'pg_dump_and_storage' | 'storage_only';
  status: 'running' | 'completed' | 'failed' | 'verified';
  storageTarget: string;
  externalTargetConfigured: boolean;
  manifestPath: string | null;
  dbArtifactPath: string | null;
  storageArtifactPath: string | null;
  sha256Checksum: string | null;
  sizeBytes: number | null;
  migrationVersion: string | null;
  verifiedAt: string | null;
  verifiedDbName: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SystemDiagnosticsReport {
  timestamp: string;
  liveness: { status: 'alive'; uptimeSeconds: number; nodeVersion: string; pid: number };
  readiness: {
    status: 'ready' | 'degraded';
    databaseConnected: boolean;
    migrationsAppliedCount: number;
    latestMigrationVersion: string | null;
    storageWritable: boolean;
  };
  storage: {
    provider: 'local_fs' | 's3_compatible';
    rootConfigured: boolean;
    writable: boolean;
    s3Configured: boolean;
    diskFreeBytes: number | null;
    diskTotalBytes: number | null;
    activeFileCount: number;
    totalStoredBytes: number;
  };
  worker: {
    running: boolean;
    pollIntervalMs: number;
    pendingJobs: number;
    runningJobs: number;
    failedJobs24h: number;
    recentSucceededJobs: Array<{ id: string; jobType: string; completedAt: string | null }>;
    recentFailedJobs: Array<{ id: string; jobType: string; errorCode: string | null; errorMessage: string | null; updatedAt: string }>;
  };
  backup: {
    pgDumpAvailable: boolean;
    pgRestoreAvailable: boolean;
    externalTargetConfigured: boolean;
    latestBackup: BackupRecordItem | null;
  };
}


// ============================================================================
// Y14: Scientific Workflow Orchestration, Observations, Provenance & Reports
// ============================================================================

export type WorkflowStatus = 'draft' | 'active' | 'on_hold' | 'completed' | 'cancelled';
export type WorkflowStageStatus = 'pending' | 'in_progress' | 'completed' | 'skipped' | 'blocked';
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

export interface ResearchWorkflowItem {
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

export interface ResearchWorkflowStageItem {
  id: string;
  workflowId: string;
  stageOrder: number;
  stageKey: string;
  title: string;
  description: string | null;
  requiredRecordTypes: string[];
  completionCriteria: string | null;
  responsibleUserId: string | null;
  responsibleUserName: string | null;
  status: WorkflowStageStatus;
  startedAt: string | null;
  completedAt: string | null;
  notes: string | null;
  version: number;
}

export interface ResearchWorkflowLinkItem {
  id: string;
  workflowId: string;
  stageId: string | null;
  entityType: WorkflowLinkEntityType;
  entityId: string;
  entityLabel: string | null;
  linkRole: 'primary' | 'input' | 'output' | 'reference' | 'attachment';
  notes: string | null;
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
  actorUserName: string;
  reason: string | null;
  createdAt: string;
}

export interface WorkflowDetailResponse {
  workflow: ResearchWorkflowItem;
  stages: ResearchWorkflowStageItem[];
  links: ResearchWorkflowLinkItem[];
  history: ResearchWorkflowHistoryItem[];
}

export interface ExperimentObservationItem {
  id: string;
  experimentId: string;
  experimentCode: string;
  experimentGroupId: string | null;
  experimentReplicateId: string | null;
  sampleId: string | null;
  plantMaterialId: string | null;
  workflowId: string | null;
  observedAt: string;
  observedByUserName: string;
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
  validityStatus: 'valid' | 'suspect' | 'invalid';
  notes: string | null;
  syncedDatasetId: string | null;
  syncedAt: string | null;
}

export interface AnalysisProvenanceChain {
  analysis: {
    id: string;
    analysisCode: string;
    title: string;
    analysisMethod: string;
    status: string;
    datasetId: string;
    datasetRevisionNumber: number;
    createdByUserName: string;
    createdAt: string;
  };
  analysisRun: {
    id: string;
    runNumber: number;
    status: string;
    rVersion: string | null;
    summaryStats: Record<string, unknown> | null;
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
  };
  experiments: Array<{ id: string; experimentCode: string; title: string; status: string; leadResearcherName: string }>;
  experimentGroups: Array<{ id: string; groupCode: string; name: string }>;
  experimentReplicates: Array<{ id: string; replicateCode: string; replicateNumber: number }>;
  samples: Array<{ id: string; sampleCode: string; sampleType: string; status: string }>;
  plantMaterials: Array<{ id: string; materialCode: string; materialName: string; species: string; genotypeName: string | null }>;
  protocols: Array<{ protocolId: string; protocolCode: string; title: string; versionNumber: number }>;
  elnEntries: Array<{ id: string; entryCode: string; title: string; status: string; authorName: string }>;
  workflows: Array<{ id: string; workflowCode: string; title: string; status: string }>;
}

export interface ScientificReportItem {
  id: string;
  projectId: string;
  workflowId: string | null;
  analysisId: string;
  reportCode: string;
  title: string;
  currentVersion: number;
  createdAt: string;
  versions: Array<{
    id: string;
    versionNumber: number;
    exportFormat: 'pdf' | 'docx';
    datasetRevisionNumber: number;
    storedFileId: string;
    sha256Checksum: string;
    generatedByUserName: string;
    createdAt: string;
  }>;
}

export type ModuleLifecycleStatus =
  | 'uninitialized'
  | 'enabled'
  | 'disabled_readonly'
  | 'deprecated_readonly'
  | 'upgrade_required'
  | 'incompatible_version';

export type ManagedModuleLifecycleStatus = Exclude<ModuleLifecycleStatus, 'uninitialized'>;

export interface LabDisciplineItem {
  disciplineKey: string;
  displayName: string;
  category: string;
  description: string;
  isSystem: boolean;
  isActiveInLab: boolean;
  activatedAt: string | null;
}

export interface LabModuleDependencyItem {
  dependsOnModuleKey: string;
  isRequired: boolean;
  isSatisfied: boolean;
}

export interface LabModuleCompatibleDisciplineItem {
  disciplineKey: string;
  displayName: string;
  isRecommended: boolean;
  isActiveInLab: boolean;
}

export interface LabModuleRegistryItem {
  moduleKey: string;
  displayName: string;
  description: string;
  currentVersion: string;
  minimumPlatformVersion: string;
  isCore: boolean;
  lifecycleStatus: ModuleLifecycleStatus;
  installedVersion: string | null;
  enabledAt: string | null;
  disabledAt: string | null;
  disabledReason: string | null;
  dependencies: LabModuleDependencyItem[];
  compatibleDisciplines: LabModuleCompatibleDisciplineItem[];
  activeDependents: string[];
  canEnable: boolean;
  canDisable: boolean;
  enableBlockers: string[];
  disableBlockers: string[];
}

export interface LabRegistryResponse {
  labId: string;
  canManageModules: boolean;
  disciplines: LabDisciplineItem[];
  modules: LabModuleRegistryItem[];
}

export interface UnitDimensionItem {
  id: string;
  labId: string | null;
  dimensionKey: string;
  displayName: string;
  description: string;
  baseUnitKey: string;
  isSystem: boolean;
  isActive: boolean;
}

export interface UnitDefinitionItem {
  id: string;
  labId: string | null;
  dimensionId: string;
  dimensionKey: string;
  dimensionName: string;
  unitKey: string;
  displayName: string;
  symbol: string;
  conversionFactor: string;
  conversionOffset: string;
  isBaseUnit: boolean;
  isSystem: boolean;
  isActive: boolean;
  precision: number;
}

export interface UnitConversionResult {
  originalValue: string;
  convertedValue: string;
  baseValue: string;
  dimensionKey: string;
  fromUnit: { id: string; unitKey: string; symbol: string; displayName: string };
  toUnit: { id: string; unitKey: string; symbol: string; displayName: string; precision: number };
}

export type FieldEntityType = 'sample' | 'experiment' | 'plant_material' | 'dataset';
export type FieldDataType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'enum'
  | 'multi_select';

export interface FieldDefinitionItem {
  id: string;
  labId: string | null;
  entityType: FieldEntityType;
  fieldKey: string;
  displayName: string;
  description: string;
  dataType: FieldDataType;
  isRequired: boolean;
  isActive: boolean;
  sortOrder: number;
  validationRules: Record<string, unknown>;
  unitDimensionId: string | null;
  unitDimensionKey: string | null;
  defaultUnitId: string | null;
  defaultUnitSymbol: string | null;
  allowedValues: string[] | null;
  version: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EntityFieldValueItem {
  id: string;
  fieldDefinitionId: string;
  fieldKey: string;
  displayName: string;
  dataType: FieldDataType;
  fieldVersion: number;
  isArchived: boolean;
  value: unknown;
  unitId: string | null;
  unitSymbol: string | null;
  unitFactorSnapshot: string | null;
  unitOffsetSnapshot: string | null;
  normalizedBaseValue: string | null;
  updatedAt: string;
}

export interface SaveEntityFieldValueInput {
  fieldDefinitionId: string;
  value: unknown;
  unitId?: string | null;
}

export interface AnalysisEngineItem {
  id: string;
  engineKey: string;
  displayName: string;
  engineType: string;
  adapterKey: string;
  engineVersion: string;
  capabilities: Record<string, unknown>;
  isActive: boolean;
  isSystem: boolean;
}

export interface AnalysisMethodVersionItem {
  id: string;
  methodDefinitionId: string;
  labId: string | null;
  version: number;
  engineKey: string;
  inputSchema: Record<string, unknown>;
  parameterSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  validationRules: Record<string, unknown>;
  compatibilityRequirements: Record<string, unknown>;
  status: 'active' | 'deprecated' | 'archived';
  createdByUserId: string | null;
  createdAt: string;
}

export interface AnalysisTemplateVersionItem {
  id: string;
  templateId: string;
  labId: string | null;
  version: number;
  methodVersionId: string;
  engineKey: string;
  rScriptMethodKey: string | null;
  defaultParameters: Record<string, unknown>;
  inputOverrides: Record<string, unknown>;
  validationOverrides: Record<string, unknown>;
  outputExpectations: Record<string, unknown>;
  status: 'active' | 'archived';
  createdByUserId: string | null;
  createdAt: string;
}

export interface AnalysisMethodTemplateItem {
  id: string;
  labId: string | null;
  methodDefinitionId: string;
  templateKey: string;
  displayName: string;
  description: string;
  moduleKey: string | null;
  isDefault: boolean;
  isSystem: boolean;
  status: 'active' | 'archived';
  currentVersion: number;
  latestVersion: AnalysisTemplateVersionItem | null;
  versions?: AnalysisTemplateVersionItem[];
  createdAt: string;
  updatedAt: string;
}

export interface AnalysisMethodRegistryItem {
  id: string;
  labId: string | null;
  methodKey: string;
  methodName: string;
  description: string;
  category: AnalysisCategory;
  moduleKey: string | null;
  moduleLifecycleStatus: string | null;
  isSystem: boolean;
  status: 'active' | 'deprecated' | 'archived';
  currentVersion: number;
  disciplineKeys: string[];
  latestVersion: AnalysisMethodVersionItem | null;
  defaultTemplate: AnalysisMethodTemplateItem | null;
  versions?: AnalysisMethodVersionItem[];
  templates?: AnalysisMethodTemplateItem[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ValidateAnalysisCompatibilityResult {
  compatible: boolean;
  errors: string[];
  warnings: string[];
  resolvedMethodVersionId: string;
  resolvedMethodVersion: number;
  resolvedTemplateVersionId: string;
  resolvedTemplateVersion: number;
  resolvedEngineKey: string;
  resolvedRScriptMethodKey: string | null;
}

export interface AssignedDisciplineItem {
  disciplineKey: string;
  displayName: string;
  isPrimary: boolean;
  assignedAt: string;
}

export interface ProjectDisciplinesResponse {
  projectId: string;
  disciplines: AssignedDisciplineItem[];
}

export interface ActivityDisciplinesResponse {
  activityId: string;
  primaryDisciplineKey: string | null;
  disciplines: AssignedDisciplineItem[];
}

export type DisciplineManageAction = 'add' | 'remove' | 'set_primary';

export type ActivityStatus =
  | 'planned'
  | 'active'
  | 'on_hold'
  | 'completed'
  | 'archived'
  | 'cancelled';

export type ActivityMemberRole = 'activity_lead' | 'contributor' | 'viewer';

export interface LaboratoryActivityItem {
  id: string;
  labId: string;
  projectId: string | null;
  projectCode: string | null;
  projectTitle: string | null;
  activityCode: string;
  title: string;
  description: string | null;
  activityType: string;
  disciplineKey: string | null;
  accessLevel: 'lab' | 'restricted';
  status: ActivityStatus | string;
  responsibleUserId: string;
  responsibleUserName: string;
  canEdit?: boolean;
  canManageDisciplines: boolean;
  canManageMembers?: boolean;
  canManageAccess?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateActivityPayload {
  title?: string;
  description?: string | null;
  activityType?: string;
  status?: ActivityStatus;
  accessLevel?: 'lab' | 'restricted';
  responsibleUserId?: string;
}

export interface ActivityMemberItem {
  id: string;
  activityId: string;
  userId: string;
  fullName: string;
  email: string;
  role: ActivityMemberRole;
  labMemberActive: boolean;
  grantedAt: string;
}

export interface AvailableLabMemberItem {
  userId: string;
  fullName: string;
  email: string;
  labRole: string;
}

export interface ActivityMembersResponse {
  activityId: string;
  canManageMembers: boolean;
  activeLeadCount: number;
  members: ActivityMemberItem[];
  availableLabMembers: AvailableLabMemberItem[];
}

export interface ActivitiesListResponse {
  lab: { id: string; code: string; name: string };
  count: number;
  activities: LaboratoryActivityItem[];
}

export interface CreateActivityPayload {
  projectId?: string | null;
  activityCode: string;
  title: string;
  description?: string | null;
  activityType: string;
  accessLevel?: 'lab' | 'restricted';
  disciplineKey?: string | null;
}

export interface SetupDisciplineOption {
  disciplineKey: string;
  displayName: string;
  category: string;
  description: string;
}

export interface SetupStatusResponse {
  setupRequired: boolean;
  desktopLocalMode: boolean;
  systemReady: {
    databaseConnected: boolean;
    migrationsAppliedCount: number;
    latestMigrationVersion: string | null;
    storageWritable: boolean;
    backupToolsAvailable: boolean;
  };
  availableDisciplines: SetupDisciplineOption[];
}

export interface InitialSetupPayload {
  labName: string;
  labCode: string;
  labDepartment: string;
  labDescription?: string | null;
  disciplineKeys?: string[];
  adminFullName: string;
  adminEmail: string;
  adminTitle?: string | null;
  adminPassword: string;
}

export interface InitialSetupResponse {
  setupCompleted: true;
  lab: {
    id: string;
    code: string;
    name: string;
    department: string;
  };
  enabledDisciplines: string[];
  enabledModules: string[];
  session: AuthSessionPayload;
}

export interface BackupRestorePreflightReport {
  compatible: boolean;
  backupId: string;
  backupDir: string;
  backupFormat: string;
  createdAt: string | null;
  pgVersion: string | null;
  latestMigrationVersion: string | null;
  currentSystemMigrationVersion: string | null;
  dbSizeBytes: number;
  storageFileCount: number;
  totalStorageBytes: number;
  expectedDbSha256: string | null;
  actualDbSha256: string | null;
  dbDumpSha256Verified: boolean;
  storageFilesSha256Verified: boolean;
  pgRestoreTocVerified: boolean;
  sufficientDiskSpace: boolean;
  issues: string[];
}

export interface BackupRestoreResult {
  restored: boolean;
  backupId: string;
  backupFormat: 'pg_dump_custom';
  restoredFilesCount: number;
  safetyBackupId: string | null;
  sessionInvalidated?: boolean;
}

// ============================================================================
// Open-Source License, Legal Notices & Desktop IPC Bridge Types
// ============================================================================

export interface OpenSourceLicenseInfo {
  license: 'AGPL-3.0-only';
  licenseName: string;
  copyright: string;
  openSource: true;
  unrestricted: true;
  version: string;
}

export interface LegalNoticesPayload {
  licenseText: string;
  thirdPartyNoticesSummary: string;
  thirdPartyNoticesText: string;
  packageCount: number;
}

export interface DesktopOfflineUpdateReport {
  canceled?: boolean;
  ok: boolean;
  reasonCode: string;
  message?: string;
  targetVersion: string | null;
  currentVersion: string;
  artifactName: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  downgradeBlocked: boolean;
  warnings: string[];
}

export interface AgroDesktopBridge {
  platform?: string;
  getStatus: () => Promise<{
    phase: string;
    message: string;
    errorCode: string | null;
    canRetry: boolean;
  }>;
  retryStartup: () => Promise<{
    phase: string;
    message: string;
    errorCode: string | null;
    canRetry: boolean;
  }>;
  onStatusChanged: (
    callback: (snapshot: {
      phase: string;
      message: string;
      errorCode: string | null;
      canRetry: boolean;
    }) => void
  ) => () => void;
  verifyOfflineUpdate?: () => Promise<DesktopOfflineUpdateReport>;
}

declare global {
  interface Window {
    agroDesktop?: AgroDesktopBridge;
  }
}

// ============================================================================
// Phase 1: Storage Containers / Visual Plate Maps & Sample Lineage / Aliquots
// ============================================================================

export type StorageContainerType =
  | 'cryo_box_81'
  | 'cryo_box_100'
  | 'plate_96'
  | 'plate_384'
  | 'rack_grid'
  | 'custom';

export type StorageLabelScheme = 'alpha_numeric' | 'numeric';

export type StorageSlotTargetType =
  | 'sample'
  | 'inventory_lot'
  | 'plant_material_storage';

export interface StorageContainerSummary {
  id: string;
  labId: string;
  locationId: string | null;
  locationCode: string | null;
  locationName: string | null;
  code: string;
  name: string;
  containerType: StorageContainerType;
  rows: number;
  cols: number;
  totalSlots: number;
  occupiedSlots: number;
  availableSlots: number;
  occupancyRate: number;
  labelScheme: StorageLabelScheme;
  description: string | null;
  metadata: Record<string, unknown>;
  isActive: boolean;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface StorageSlotAssignmentItem {
  id: string;
  labId: string;
  containerId: string;
  containerCode: string;
  containerName: string;
  rowIndex: number;
  colIndex: number;
  slotLabel: string;
  targetType: StorageSlotTargetType;
  targetId: string;
  targetCode: string | null;
  targetName: string | null;
  targetStatus: string | null;
  targetSubLabel: string | null;
  label: string | null;
  notes: string | null;
  assignedByUserId: string;
  assignedByName: string;
  assignedAt: string;
  removedByUserId: string | null;
  removedByName: string | null;
  removedAt: string | null;
}

export interface StorageContainerDetail extends StorageContainerSummary {
  slots: StorageSlotAssignmentItem[];
  history?: StorageSlotAssignmentItem[];
}

export interface StorageOccupancyByType {
  containerType: StorageContainerType;
  containerCount: number;
  totalSlots: number;
  occupiedSlots: number;
  availableSlots: number;
  occupancyRate: number;
}

export interface StorageOccupancyOverview {
  totalContainers: number;
  activeContainers: number;
  totalSlots: number;
  occupiedSlots: number;
  availableSlots: number;
  occupancyRate: number;
  byContainerType: StorageOccupancyByType[];
}

export interface CreateStorageContainerPayload {
  locationId?: string | null;
  code: string;
  name: string;
  containerType: StorageContainerType;
  rows?: number;
  cols?: number;
  labelScheme?: StorageLabelScheme;
  description?: string | null;
}

export interface AssignStorageSlotPayload {
  rowIndex: number;
  colIndex: number;
  targetType: StorageSlotTargetType;
  targetId: string;
  label?: string | null;
  notes?: string | null;
}

export interface MoveStorageSlotPayload {
  targetContainerId?: string | null;
  toRowIndex: number;
  toColIndex: number;
  notes?: string | null;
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

export interface AliquotSamplePayload {
  count: number;
  relationshipType?: Exclude<SampleRelationshipType, 'pool_input'>;
  codePrefix?: string;
  namePrefix?: string;
  sampleType?: SampleType;
  quantityPerAliquot?: number | null;
  unitId?: string | null;
  deductFromParent?: boolean;
  ratioOrVolume?: string | null;
  notes?: string | null;
  storageCondition?: string | null;
  storageLocation?: string | null;
  status?: Exclude<SampleStatus, 'archived'>;
  autoPlaceContainerId?: string | null;
  startRowIndex?: number;
  startColIndex?: number;
  fillOrder?: 'row_major' | 'col_major';
}

export interface AliquotSampleResponse {
  parentSample: SampleItem;
  aliquots: SampleItem[];
  relationships: SampleRelationshipItem[];
  placements: StorageSlotAssignmentItem[];
}

export interface PoolSamplesPayload {
  sourceSampleIds: string[];
  sampleCode: string;
  name: string;
  sampleType?: SampleType;
  projectId?: string | null;
  quantity?: number | null;
  unitId?: string | null;
  ratioOrVolume?: string | null;
  storageCondition?: string | null;
  storageLocation?: string | null;
  notes?: string | null;
  autoPlaceContainerId?: string | null;
  rowIndex?: number;
  colIndex?: number;
}

export interface PoolSamplesResponse {
  sample: SampleItem;
  relationships: SampleRelationshipItem[];
  placement: StorageSlotAssignmentItem | null;
}

// ============================================================================
// Phase 2 — Labels, Quick Scan, Compliance/E-Signatures, Notifications & Bulk CSV
// ============================================================================

export type LabelTargetType =
  | 'sample'
  | 'inventory_lot'
  | 'in_vitro_culture'
  | 'equipment'
  | 'storage_container';

export type LabelFormat = 'pdf_a4' | 'zpl';
export type LabelBarcodeType = 'code128' | 'qr' | 'datamatrix';

export interface LabelTemplateItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  targetType: LabelTargetType;
  format: LabelFormat;
  barcodeType: LabelBarcodeType;
  widthMm: number;
  heightMm: number;
  columnsPerRow: number;
  layoutConfig: Record<string, unknown>;
  isDefault: boolean;
  isActive: boolean;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScanResolvedMatch {
  entityType: LabelTargetType;
  entityId: string;
  code: string;
  title: string;
  subtitle: string | null;
  moduleTab: 'samples' | 'inventory' | 'plant_materials' | 'equipment';
  parentEntityId?: string | null;
  metadata: Record<string, unknown>;
}

export interface ScanResolveResponse {
  found: boolean;
  normalizedCode: string;
  match: ScanResolvedMatch | null;
  matches: ScanResolvedMatch[];
}

export type SignatureEntityType =
  | 'eln_entry'
  | 'analytical_result'
  | 'controlled_document_version'
  | 'coa_report'
  | 'worklist';

export type SignatureMeaning = 'authored' | 'reviewed' | 'approved' | 'verified';

export interface InlineSignaturePayload {
  password: string;
  reason?: string | null;
  meaning?: SignatureMeaning;
}

export interface LabComplianceSettings {
  labId: string;
  iso17025StrictMode: boolean;
  requireReauthForApproval: boolean;
  requireSignatureReason: boolean;
  coaHeaderText: string | null;
  coaFooterText: string | null;
  updatedByUserId: string | null;
  updatedAt: string | null;
}

export interface ElectronicSignatureItem {
  id: string;
  labId: string;
  entityType: SignatureEntityType;
  entityId: string;
  meaning: SignatureMeaning;
  reason: string | null;
  contentSha256: string;
  signedByUserId: string;
  signedByName: string;
  reauthVerified: boolean;
  signedAt: string;
}

export interface ElectronicSignatureVerificationResult {
  signatureId: string;
  valid: boolean;
  entityType: SignatureEntityType;
  entityId: string;
  meaning: SignatureMeaning;
  signedByName: string;
  signedAt: string;
  reauthVerified: boolean;
  signedContentSha256: string;
  currentContentSha256: string;
}

export type NotificationCategory =
  | 'inventory'
  | 'equipment'
  | 'plant_storage'
  | 'quality'
  | 'admin'
  | 'system';

export type NotificationSeverity = 'info' | 'warning' | 'critical';

export interface UnifiedNotificationItem {
  id: string;
  source: 'user_notification' | 'quality_notification' | 'admin_notification' | 'live_alert';
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  moduleTab: string;
  dedupKey: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationCenterResponse {
  unreadCount: number;
  totalCount: number;
  countsByCategory: Record<NotificationCategory, number>;
  items: UnifiedNotificationItem[];
}

export type BulkImportEntity = 'samples' | 'inventory_items' | 'plant_materials' | 'equipment';

export interface BulkCsvRowError {
  rowNumber: number;
  field: string;
  code: string;
  message: string;
}

export interface BulkCsvPreviewRow {
  rowNumber: number;
  code: string;
  name: string;
  summary: string;
  valid: boolean;
}

export interface BulkCsvImportResult {
  entity: BulkImportEntity;
  dryRun: boolean;
  delimiter: ',' | ';';
  totalRows: number;
  validRows: number;
  errorCount: number;
  importedCount: number;
  createdIds: string[];
  preview: BulkCsvPreviewRow[];
  errors: BulkCsvRowError[];
}

// ============================================================================
// Phase 3A: Worklists (96/384-Well Plate & Batch Result Entry) & Instrument File Parsers
// ============================================================================

export type WorklistType = 'analytical_batch' | 'plate_96' | 'plate_384' | 'general_batch';
export type WorklistStatus = 'draft' | 'in_progress' | 'completed' | 'approved' | 'cancelled';
export type WellRole = 'sample' | 'blank' | 'standard' | 'control' | 'duplicate';
export type WorklistItemStatus = 'pending' | 'measured' | 'verified' | 'rejected';
export type WorklistQcFlag = 'pass' | 'warn' | 'fail' | 'not_evaluated';

export interface WorklistSummaryItem {
  id: string;
  labId: string;
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  activityId: string | null;
  code: string;
  title: string;
  worklistType: WorklistType;
  status: WorklistStatus;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  analyticalMethodId: string | null;
  analyticalMethodCode: string | null;
  analyticalMethodName: string | null;
  analyticalRunId: string | null;
  plateRows: number | null;
  plateCols: number | null;
  assignedTo: string | null;
  assignedToName: string | null;
  notes: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  totalItems: number;
  measuredCount: number;
  verifiedCount: number;
  failedQcCount: number;
}

export interface WorklistItemRecord {
  id: string;
  labId: string;
  worklistId: string;
  sequenceNo: number;
  plateRow: number | null;
  plateCol: number | null;
  plateLabel: string | null;
  wellRole: WellRole;
  sampleId: string | null;
  sampleCode: string | null;
  sampleName: string | null;
  analyteName: string | null;
  expectedValue: number | null;
  measuredValue: number | null;
  unitId: string | null;
  unitSymbol: string | null;
  unitText: string | null;
  status: WorklistItemStatus;
  qcFlag: WorklistQcFlag;
  analyticalResultId: string | null;
  notes: string | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface WorklistDetailResponse {
  worklist: WorklistSummaryItem;
  items: WorklistItemRecord[];
}

export interface CreateWorklistPayload {
  code: string;
  title: string;
  worklistType?: WorklistType;
  projectId?: string | null;
  activityId?: string | null;
  equipmentId?: string | null;
  analyticalMethodId?: string | null;
  analyticalRunId?: string | null;
  plateRows?: number | null;
  plateCols?: number | null;
  assignedTo?: string | null;
  notes?: string | null;
}

export interface BulkAddWorklistItemInput {
  sampleId?: string | null;
  wellRole?: WellRole;
  plateRow?: number | null;
  plateCol?: number | null;
  plateLabel?: string | null;
  analyteName?: string | null;
  expectedValue?: number | null;
  measuredValue?: number | null;
  unitId?: string | null;
  unitText?: string | null;
  notes?: string | null;
}

export interface BulkResultUpdateItemInput {
  itemId?: string;
  plateLabel?: string;
  plateRow?: number;
  plateCol?: number;
  measuredValue?: number | null;
  expectedValue?: number | null;
  analyteName?: string | null;
  unitId?: string | null;
  unitText?: string | null;
  status?: WorklistItemStatus;
  qcFlag?: WorklistQcFlag;
  wellRole?: WellRole;
  sampleId?: string | null;
  notes?: string | null;
}

export type InstrumentType =
  | 'qpcr'
  | 'spectrophotometer'
  | 'plate_reader'
  | 'hplc_gc'
  | 'balance'
  | 'general';
export type ParserFormat = 'delimited_table' | 'matrix_96' | 'key_value_txt' | 'json_path';
export type ParserDelimiter = ',' | ';' | '\t' | 'auto';
export type InstrumentImportTargetType = 'worklist' | 'dataset' | 'analytical_run';

export interface ParserValueTransform {
  decimalSeparator?: '.' | ',' | 'auto';
  multiplier?: number;
  offset?: number;
  roundDecimals?: number;
  defaultAnalyte?: string;
  defaultUnit?: string;
  recordsPath?: string;
}

export interface ParserConfigSpec {
  format: ParserFormat;
  delimiter?: ParserDelimiter;
  skipRows?: number;
  headerRowIndex?: number;
  sampleCodeColumn?: string | null;
  valueColumn?: string | null;
  analyteColumn?: string | null;
  unitColumn?: string | null;
  wellColumn?: string | null;
  columnMap?: Record<string, string>;
  valueTransform?: ParserValueTransform;
}

export interface InstrumentParserProfileItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  instrumentType: InstrumentType;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  analyticalMethodId: string | null;
  analyticalMethodCode: string | null;
  analyticalMethodName: string | null;
  format: ParserFormat;
  delimiter: ParserDelimiter;
  skipRows: number;
  headerRowIndex: number;
  sampleCodeColumn: string | null;
  valueColumn: string | null;
  analyteColumn: string | null;
  unitColumn: string | null;
  wellColumn: string | null;
  columnMap: Record<string, string>;
  valueTransform: ParserValueTransform;
  isActive: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface BuiltInInstrumentPreset {
  presetCode: string;
  name: string;
  description: string;
  instrumentType: InstrumentType;
  sampleFileName: string;
  sampleContent: string;
  config: ParserConfigSpec;
}

export interface InstrumentImportWarning {
  rowIndex: number;
  code: string;
  message: string;
}

export interface PreviewInstrumentRow {
  rowIndex: number;
  sampleCode: string | null;
  plateRow: number | null;
  plateCol: number | null;
  plateLabel: string | null;
  analyteName: string | null;
  rawValue: string | null;
  numericValue: number | null;
  unitText: string | null;
  warnings: string[];
  matchedSampleId: string | null;
  matchedSampleName: string | null;
  matchedWorklistItemId: string | null;
  matchStatus: 'matched' | 'unmatched' | 'well_only' | 'invalid';
}

export interface InstrumentImportPreviewResponse {
  fileName: string;
  fileSha256: string;
  format: ParserFormat;
  detectedDelimiter: string | null;
  parsedRowCount: number;
  validRowCount: number;
  matchedSampleCount: number;
  unmatchedSampleCount: number;
  rows: PreviewInstrumentRow[];
  warnings: InstrumentImportWarning[];
}

export interface InstrumentImportLogItem {
  id: string;
  labId: string;
  profileId: string | null;
  profileCode: string | null;
  profileName: string | null;
  targetType: InstrumentImportTargetType;
  targetId: string;
  rawFileId: string | null;
  fileName: string;
  fileSha256: string;
  parsedRowCount: number;
  importedRowCount: number;
  skippedRowCount: number;
  warnings: InstrumentImportWarning[];
  importedBy: string;
  importedByName: string;
  importedAt: string;
}

export interface InstrumentImportCommitResponse {
  importLog: InstrumentImportLogItem;
  rawFileId: string;
  fileSha256: string;
  parsedRowCount: number;
  importedRowCount: number;
  skippedRowCount: number;
  warnings: InstrumentImportWarning[];
}

// ============================================================================
// Phase 3B: Media Recipes, Preparation Batches & Contamination Analytics
// ============================================================================

export type MediaBaseFormula = 'MS' | 'WPM' | 'B5' | 'DKW' | 'N6' | 'custom';

export type MediaIngredientRole =
  | 'basal_salt'
  | 'sugar'
  | 'gelling_agent'
  | 'pgr'
  | 'vitamin'
  | 'antibiotic'
  | 'antioxidant'
  | 'other';

export type MediaAddTiming = 'pre_autoclave' | 'post_autoclave_filter_sterile';

export type MediaBatchStatus =
  | 'prepared'
  | 'in_use'
  | 'exhausted'
  | 'contaminated'
  | 'discarded';

export type ContaminationAgent =
  | 'none'
  | 'bacterial'
  | 'fungal'
  | 'endophytic'
  | 'yeast'
  | 'mixed'
  | 'unknown';

export interface MediaRecipeIngredientInput {
  inventoryItemId?: string | null;
  ingredientName: string;
  role: MediaIngredientRole;
  amountPerLiter: number;
  unitId?: string | null;
  unitText: string;
  stockConcentration?: string | null;
  addTiming?: MediaAddTiming;
  sortOrder?: number;
}

export interface MediaRecipeIngredientItem {
  id: string;
  recipeId: string;
  inventoryItemId: string | null;
  inventoryItemCode: string | null;
  inventoryItemName: string | null;
  ingredientName: string;
  role: MediaIngredientRole;
  amountPerLiter: number;
  unitId: string | null;
  unitText: string;
  stockConcentration: string | null;
  addTiming: MediaAddTiming;
  sortOrder: number;
}

export interface MediaRecipeItem {
  id: string;
  code: string;
  name: string;
  baseFormula: MediaBaseFormula;
  referenceVolumeMl: number;
  targetPh: number | null;
  autoclaveTempC: number;
  autoclaveDurationMin: number;
  gellingAgent: string | null;
  notes: string | null;
  isActive: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  batchCount: number;
  ingredients: MediaRecipeIngredientItem[];
}

export interface MediaRecipePreset {
  key: 'MS' | 'WPM' | 'B5';
  suggestedCode: string;
  name: string;
  baseFormula: MediaBaseFormula;
  referenceVolumeMl: number;
  targetPh: number;
  autoclaveTempC: number;
  autoclaveDurationMin: number;
  gellingAgent: string;
  notes: string;
  ingredients: MediaRecipeIngredientInput[];
}

export interface ScaledMediaIngredient {
  ingredientName: string;
  role: MediaIngredientRole;
  inventoryItemId: string | null;
  amountPerLiter: number;
  scaledAmount: number;
  unitId: string | null;
  unitText: string;
  stockConcentration: string | null;
  addTiming: MediaAddTiming;
  sortOrder: number;
}

export interface MediaRecipeScalePreview {
  recipeId: string;
  recipeCode: string;
  recipeName: string;
  baseFormula: MediaBaseFormula;
  referenceVolumeMl: number;
  targetVolumeMl: number;
  scaleFactor: number;
  targetPh: number | null;
  autoclaveTempC: number;
  autoclaveDurationMin: number;
  scaledIngredients: ScaledMediaIngredient[];
}

export interface MediaBatchStockUsageItem {
  id: string;
  mediaBatchId: string;
  inventoryLotId: string;
  lotNumber: string;
  inventoryItemId: string;
  inventoryItemCode: string;
  inventoryItemName: string;
  stockMovementId: string;
  deductedQuantity: number;
  unitText: string;
  createdAt: string;
}

export interface MediaBatchItem {
  id: string;
  batchCode: string;
  recipeId: string;
  recipeCode: string;
  recipeName: string;
  baseFormula: MediaBaseFormula;
  preparedVolumeMl: number;
  scaledIngredients: ScaledMediaIngredient[];
  measuredPh: number | null;
  autoclaveTempC: number | null;
  autoclaveDurationMin: number | null;
  autoclaveCycleCode: string | null;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  preparedBy: string;
  preparedByName: string;
  preparedAt: string;
  expiresAt: string | null;
  status: MediaBatchStatus;
  notes: string | null;
  updatedAt: string;
  cultureCount: number;
  contaminatedCultureCount: number;
  stockUsages: MediaBatchStockUsageItem[];
}

export interface ContaminationAnalyticsReport {
  summary: {
    totalCultures: number;
    contaminatedCultures: number;
    cleanCultures: number;
    contaminationRatePct: number;
  };
  byAgent: Array<{
    agent: ContaminationAgent;
    count: number;
    shareOfContaminatedPct: number;
    rateOfTotalPct: number;
  }>;
  byRecipe: Array<{
    recipeId: string | null;
    recipeCode: string;
    recipeName: string;
    baseFormula: string;
    totalCultures: number;
    contaminatedCultures: number;
    contaminationRatePct: number;
  }>;
  byBatch: Array<{
    batchId: string | null;
    batchCode: string;
    recipeName: string;
    autoclaveCycleCode: string | null;
    totalCultures: number;
    contaminatedCultures: number;
    contaminationRatePct: number;
  }>;
  byAutoclaveCycle: Array<{
    cycleCode: string;
    batchCount: number;
    totalCultures: number;
    contaminatedCultures: number;
    contaminationRatePct: number;
  }>;
  byOperator: Array<{
    userId: string;
    operatorName: string;
    totalCultures: number;
    contaminatedCultures: number;
    contaminationRatePct: number;
  }>;
  bySubcultureCount: Array<{
    subcultureCount: number;
    label: string;
    totalCultures: number;
    contaminatedCultures: number;
    contaminationRatePct: number;
  }>;
}

// ============================================================================
// Phase 3B: Greenhouse / Growth Chamber / Field Spatial Layouts
// ============================================================================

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

// ============================================================================
// Phase 4A: API Tokens (PAT), OpenAPI, Outgoing Webhooks, SMTP & Scheduled Jobs
// ============================================================================

export interface ApiTokenScopeDefinition {
  key: string;
  label: string;
  category: string;
}

export interface ApiTokenItem {
  id: string;
  labId: string;
  userId: string;
  userFullName: string;
  userEmail: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface WebhookEventOption {
  key: string;
  label: string;
}

export interface WebhookSubscriptionItem {
  id: string;
  labId: string;
  name: string;
  targetUrl: string;
  eventTypes: string[];
  isActive: boolean;
  hasSecret: boolean;
  lastTriggeredAt: string | null;
  lastStatusCode: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryItem {
  id: string;
  labId: string;
  subscriptionId: string;
  eventType: string;
  payload: Record<string, unknown>;
  attemptCount: number;
  status: 'queued' | 'delivered' | 'failed';
  httpStatus: number | null;
  responseExcerpt: string | null;
  errorMessage: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface LabSmtpSettingsItem {
  labId: string;
  enabled: boolean;
  host: string | null;
  port: number;
  secure: boolean;
  username: string | null;
  hasPassword: boolean;
  fromEmail: string | null;
  fromName: string | null;
  recipientEmails: string[];
  updatedBy: string | null;
  updatedAt: string | null;
}

export type ScheduledJobType =
  | 'alert_digest'
  | 'qms_summary_report'
  | 'inventory_expiry_report'
  | 'calibration_due_report';

export type ScheduleIntervalUnit = 'hourly' | 'daily' | 'weekly' | 'monthly';

export interface ScheduledJobTypeOption {
  key: ScheduledJobType;
  label: string;
  description: string;
}

export interface ScheduledJobItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  jobType: ScheduledJobType;
  intervalUnit: ScheduleIntervalUnit;
  intervalValue: number;
  runHourUtc: number;
  runDayOfWeek: number | null;
  config: Record<string, unknown>;
  isActive: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: 'idle' | 'success' | 'failed';
  lastError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledJobRunItem {
  id: string;
  labId: string;
  scheduledJobId: string;
  status: 'running' | 'success' | 'failed';
  summary: Record<string, unknown>;
  generatedFileId: string | null;
  generatedFilename?: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

// ============================================================================
// Phase 4B – Bookable Resources, Recurring Reservations & Molecular Biology
// ============================================================================

export type BookableResourceType =
  | 'laminar_hood'
  | 'growth_chamber'
  | 'greenhouse_zone'
  | 'autoclave_room'
  | 'clean_room'
  | 'lab_bench'
  | 'other';

export type BookableResourceStatus = 'available' | 'maintenance' | 'out_of_service';
export type RecurrenceRule = 'daily' | 'weekly' | 'biweekly' | 'monthly';
export type ResourceReservationStatus = 'confirmed' | 'cancelled' | 'completed';

export interface BookableResourceItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  resourceType: BookableResourceType;
  locationId: string | null;
  locationName: string | null;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  capacity: number | null;
  status: BookableResourceStatus;
  bookingNotes: string | null;
  isActive: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  upcomingReservationCount: number;
}

export interface ResourceReservationItem {
  id: string;
  labId: string;
  resourceId: string;
  resourceCode: string;
  resourceName: string;
  resourceType: BookableResourceType;
  seriesId: string | null;
  reservedByUserId: string;
  reservedByName: string;
  projectId: string | null;
  projectCode: string | null;
  title: string;
  purpose: string;
  startsAt: string;
  endsAt: string;
  status: ResourceReservationStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationSeriesItem {
  id: string;
  labId: string;
  targetType: 'resource' | 'equipment';
  resourceId: string | null;
  equipmentId: string | null;
  title: string;
  purpose: string;
  projectId: string | null;
  recurrenceRule: RecurrenceRule;
  intervalValue: number;
  daysOfWeek: number[] | null;
  seriesStartDate: string;
  seriesEndDate: string | null;
  occurrenceCount: number | null;
  startTimeLocal: string;
  endTimeLocal: string;
  createdBy: string;
  createdAt: string;
}

export interface RecurringConflictItem {
  date: string;
  startsAt: string;
  endsAt: string;
  conflictingReservationId: string;
  conflictingTitle: string;
}

export interface RecurringReservationResponse<TReservation = ResourceReservationItem> {
  series: ReservationSeriesItem | null;
  reservations: TReservation[];
  createdCount: number;
  skippedCount: number;
  skippedConflicts: RecurringConflictItem[];
}

export type PrimerOrientation = 'forward' | 'reverse' | 'probe' | 'sgrna' | 'oligo';
export type PlasmidVectorType =
  | 'cloning'
  | 'expression'
  | 'binary_agrobacterium'
  | 'crispr_cas'
  | 'viral'
  | 'other';
export type SequenceFormat = 'fasta' | 'genbank' | 'raw';
export type ConstructType =
  | 'crispr_edit'
  | 'overexpression'
  | 'rnai'
  | 'reporter'
  | 'pcr_amplicon'
  | 'marker_panel'
  | 'other';
export type ConstructVerificationStatus =
  | 'designed'
  | 'cloned'
  | 'sequenced'
  | 'validated'
  | 'retired';
export type MolecularLinkTargetType = 'plant_material' | 'sample' | 'experiment';
export type MolecularLinkRole = 'transformation' | 'genotyping' | 'qpcr_assay' | 'validation';

export interface MolecularPrimerItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  sequence5To3: string;
  orientation: PrimerOrientation;
  targetGene: string | null;
  lengthBp: number;
  gcPercent: number;
  tmCelsius: number | null;
  modification5: string | null;
  modification3: string | null;
  concentrationUm: number | null;
  storageLocationId: string | null;
  storageLocationName: string | null;
  inventoryLotId: string | null;
  inventoryLotNumber: string | null;
  projectId: string | null;
  projectCode: string | null;
  notes: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MolecularPlasmidItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  backbone: string | null;
  vectorType: PlasmidVectorType;
  sizeBp: number | null;
  resistanceMarkers: string[];
  promoter: string | null;
  insertName: string | null;
  hostStrain: string | null;
  sequenceText: string | null;
  sequenceFormat: SequenceFormat | null;
  sequenceFileId: string | null;
  isCircular: boolean;
  projectId: string | null;
  projectCode: string | null;
  notes: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MolecularConstructItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  constructType: ConstructType;
  plasmidId: string | null;
  plasmidCode: string | null;
  plasmidName: string | null;
  forwardPrimerId: string | null;
  forwardPrimerCode: string | null;
  reversePrimerId: string | null;
  reversePrimerCode: string | null;
  targetSpecies: string | null;
  targetLocus: string | null;
  expectedAmpliconBp: number | null;
  verificationStatus: ConstructVerificationStatus;
  sequenceFileId: string | null;
  projectId: string | null;
  projectCode: string | null;
  notes: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  linkCount: number;
}

export interface MolecularEntityLinkItem {
  id: string;
  labId: string;
  constructId: string;
  targetType: MolecularLinkTargetType;
  targetId: string;
  targetCode: string | null;
  targetLabel: string | null;
  linkRole: MolecularLinkRole;
  notes: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
}

export interface ParsedSequencePreview {
  format: SequenceFormat;
  header: string | null;
  suggestedCode: string | null;
  suggestedName: string | null;
  definition: string | null;
  accession: string | null;
  isCircular: boolean;
  sequence: string;
  sizeBp: number;
  gcPercent: number;
  detectedMarkers: string[];
  storedFileId?: string | null;
}

import type { LabRole } from '../labs/labs.types.js';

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

export type SeedLotViabilityStatus =
  | 'viable'
  | 'low_viability'
  | 'non_viable'
  | 'untested'
  | 'archived';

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

export type MaterialStorageStatus =
  | 'active'
  | 'transferred'
  | 'depleted'
  | 'discarded'
  | 'archived';

export type PloidyTestType =
  | 'chromosome_count'
  | 'flow_cytometry'
  | 'molecular_marker'
  | 'pcr_verification'
  | 'phenotypic'
  | 'other';

export type PloidyVerificationStatus = 'verified' | 'inconclusive' | 'failed' | 'pending';

export interface PlantMaterialActor {
  userId: string;
  labId: string;
  sessionTokenHash: string;
  role: LabRole;
  ipAddress?: string | null;
  userAgent?: string | null;
}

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
  mediaBatchId: string | null;
  mediaBatchCode: string | null;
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
  contaminationAgent: 'none' | 'bacterial' | 'fungal' | 'endophytic' | 'yeast' | 'mixed' | 'unknown';
  contaminationDetectedAt: string | null;
  contaminationNotes: string | null;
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

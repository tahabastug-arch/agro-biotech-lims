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

export interface CreatePrimerInput {
  code: string;
  name: string;
  sequence5To3: string;
  orientation?: PrimerOrientation;
  targetGene?: string | null;
  modification5?: string | null;
  modification3?: string | null;
  concentrationUm?: number | null;
  storageLocationId?: string | null;
  inventoryLotId?: string | null;
  projectId?: string | null;
  notes?: string | null;
}

export interface UpdatePrimerInput {
  name?: string;
  sequence5To3?: string;
  orientation?: PrimerOrientation;
  targetGene?: string | null;
  modification5?: string | null;
  modification3?: string | null;
  concentrationUm?: number | null;
  storageLocationId?: string | null;
  inventoryLotId?: string | null;
  projectId?: string | null;
  notes?: string | null;
}

export interface CreatePlasmidInput {
  code: string;
  name: string;
  backbone?: string | null;
  vectorType?: PlasmidVectorType;
  sizeBp?: number | null;
  resistanceMarkers?: string[];
  promoter?: string | null;
  insertName?: string | null;
  hostStrain?: string | null;
  sequenceText?: string | null;
  sequenceFormat?: SequenceFormat | null;
  sequenceFileId?: string | null;
  isCircular?: boolean;
  projectId?: string | null;
  notes?: string | null;
}

export interface UpdatePlasmidInput {
  name?: string;
  backbone?: string | null;
  vectorType?: PlasmidVectorType;
  sizeBp?: number | null;
  resistanceMarkers?: string[];
  promoter?: string | null;
  insertName?: string | null;
  hostStrain?: string | null;
  sequenceText?: string | null;
  sequenceFormat?: SequenceFormat | null;
  sequenceFileId?: string | null;
  isCircular?: boolean;
  projectId?: string | null;
  notes?: string | null;
}

export interface CreateConstructInput {
  code: string;
  name: string;
  constructType?: ConstructType;
  plasmidId?: string | null;
  forwardPrimerId?: string | null;
  reversePrimerId?: string | null;
  targetSpecies?: string | null;
  targetLocus?: string | null;
  expectedAmpliconBp?: number | null;
  verificationStatus?: ConstructVerificationStatus;
  sequenceFileId?: string | null;
  projectId?: string | null;
  notes?: string | null;
}

export interface UpdateConstructInput {
  name?: string;
  constructType?: ConstructType;
  plasmidId?: string | null;
  forwardPrimerId?: string | null;
  reversePrimerId?: string | null;
  targetSpecies?: string | null;
  targetLocus?: string | null;
  expectedAmpliconBp?: number | null;
  verificationStatus?: ConstructVerificationStatus;
  sequenceFileId?: string | null;
  projectId?: string | null;
  notes?: string | null;
}

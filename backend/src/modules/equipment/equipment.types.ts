import type { LabRole } from '../labs/labs.types.js';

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

export interface EquipmentWriteActorParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress: string;
}

export interface EquipmentPaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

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

export interface CreateEquipmentInput {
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

export type UpdateEquipmentInput = Partial<Omit<CreateEquipmentInput, 'equipmentCode'>>;

export interface CreateReservationInput {
  equipmentId: string;
  startTime: string;
  endTime: string;
  purpose: string;
  projectId?: string | null;
  experimentId?: string | null;
  notes?: string | null;
}

export interface CreateMaintenanceInput {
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
  // Optional Inventory spare-part consumption in the same atomic transaction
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

export interface CreateCalibrationInput {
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

export interface StartEquipmentUsageInput {
  equipmentId: string;
  reservationId?: string | null;
  projectId?: string | null;
  experimentId?: string | null;
  elnEntryId?: string | null;
  purpose: string;
  preUseCondition?: string | null;
  notes?: string | null;
}

export interface CompleteEquipmentUsageInput {
  postUseCondition?: string | null;
  notes?: string | null;
}

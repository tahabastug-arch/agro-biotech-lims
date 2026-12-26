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

export interface CreateStorageContainerInput {
  locationId?: string | null;
  code: string;
  name: string;
  containerType: StorageContainerType;
  rows?: number;
  cols?: number;
  labelScheme?: StorageLabelScheme;
  description?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UpdateStorageContainerInput {
  locationId?: string | null;
  name?: string;
  rows?: number;
  cols?: number;
  labelScheme?: StorageLabelScheme;
  description?: string | null;
  metadata?: Record<string, unknown>;
  isActive?: boolean;
}

export interface AssignStorageSlotInput {
  rowIndex: number;
  colIndex: number;
  targetType: StorageSlotTargetType;
  targetId: string;
  label?: string | null;
  notes?: string | null;
}

export interface MoveStorageSlotInput {
  targetContainerId?: string | null;
  toRowIndex: number;
  toColIndex: number;
  notes?: string | null;
}

export interface RemoveStorageSlotInput {
  notes?: string | null;
}

import type { LabRole } from '../labs/labs.types.js';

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

export interface InventoryWriteActorParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress: string;
  userAgent: string;
}

export interface InventoryPaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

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

export interface CreateStorageLocationInput {
  parentLocationId?: string | null;
  locationCode: string;
  name: string;
  locationType: StorageLocationType;
  temperatureCondition?: string | null;
  description?: string | null;
  isActive?: boolean;
}

export interface UpdateStorageLocationInput {
  parentLocationId?: string | null;
  name?: string;
  locationType?: StorageLocationType;
  temperatureCondition?: string | null;
  description?: string | null;
  isActive?: boolean;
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
  expiringWindowDays: number;
  criticalItems: InventoryItemSummary[];
  expiringSoonLots: InventoryLotItem[];
  expiredLots: InventoryLotItem[];
  depletedLots: InventoryLotItem[];
}

export interface CreateInventoryItemInput {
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

export interface UpdateInventoryItemInput {
  name?: string;
  category?: string;
  materialType?: InventoryMaterialType;
  manufacturer?: string | null;
  supplier?: string | null;
  catalogNumber?: string | null;
  casNumber?: string | null;
  molecularFormula?: string | null;
  molecularWeight?: string | null;
  purityOrConcentration?: string | null;
  baseUnit?: string;
  criticalStockLevel?: number;
  storageConditions?: string | null;
  hazardInfo?: string | null;
  description?: string | null;
}

export interface CreateInventoryLotInput {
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

export interface MoveLotLocationInput {
  toLocationId: string | null;
  reason?: string | null;
}

export interface UpdateLotStatusInput {
  status: InventoryLotStatus;
  openedDate?: string | null;
  notes?: string | null;
}

export interface RecordStockMovementInput {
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
  transferPeerLabId?: string | null;
}

export interface ReverseStockMovementInput {
  reason: string;
}

export interface ListInventoryItemsParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  search?: string;
  category?: string;
  materialType?: InventoryMaterialType;
  status?: InventoryItemStatus;
  criticalOnly?: boolean;
  expiringSoonOnly?: boolean;
  depletedOnly?: boolean;
  sortBy?: 'name' | 'itemCode' | 'totalQuantity' | 'createdAt';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ListInventoryMovementsParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  inventoryItemId?: string;
  lotId?: string;
  experimentId?: string;
  elnEntryId?: string;
  movementType?: StockMovementType;
  page?: number;
  pageSize?: number;
}

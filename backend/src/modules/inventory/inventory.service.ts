import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import type {
  CreateInventoryItemInput,
  CreateInventoryLotInput,
  CreateStorageLocationInput,
  InventoryAlertsSummary,
  InventoryItemDetail,
  InventoryItemStatus,
  InventoryItemSummary,
  InventoryLotDetail,
  InventoryLotItem,
  InventoryLotStatus,
  InventoryMaterialType,
  InventoryPaginationMeta,
  InventoryWriteActorParams,
  LinkedElnUsageSummary,
  LinkedExperimentUsageSummary,
  ListInventoryItemsParams,
  ListInventoryMovementsParams,
  LotLocationHistoryItem,
  MoveLotLocationInput,
  RecordStockMovementInput,
  ReverseStockMovementInput,
  StockMovementItem,
  StockMovementType,
  StorageLocationItem,
  StorageLocationType,
  UpdateInventoryItemInput,
  UpdateLotStatusInput,
  UpdateStorageLocationInput,
} from './inventory.types.js';

const EXPIRING_SOON_WINDOW_DAYS = 30;

interface StorageLocationRow {
  id: string;
  lab_id: string;
  parent_location_id: string | null;
  parent_location_name: string | null;
  location_code: string;
  name: string;
  location_type: StorageLocationType;
  temperature_condition: string | null;
  description: string | null;
  is_active: boolean;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface InventoryItemRow {
  id: string;
  lab_id: string;
  item_code: string;
  name: string;
  category: string;
  material_type: InventoryMaterialType;
  manufacturer: string | null;
  supplier: string | null;
  catalog_number: string | null;
  cas_number: string | null;
  molecular_formula: string | null;
  molecular_weight: string | null;
  purity_or_concentration: string | null;
  base_unit: string;
  critical_stock_level: string | number;
  storage_conditions: string | null;
  hazard_info: string | null;
  description: string | null;
  status: InventoryItemStatus;
  archived_at: Date | string | null;
  total_current_quantity: string | number;
  active_lot_count: string | number;
  nearest_expiration_date: Date | string | null;
  is_below_critical: boolean;
  has_expiring_soon_lot: boolean;
  has_expired_lot: boolean;
  has_depleted_lot: boolean;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface InventoryLotRow {
  id: string;
  lab_id: string;
  inventory_item_id: string;
  item_code: string;
  item_name: string;
  lot_number: string;
  manufacturer: string | null;
  supplier: string | null;
  purchase_date: Date | string | null;
  received_date: Date | string | null;
  expiration_date: Date | string | null;
  opened_date: Date | string | null;
  initial_quantity: string | number;
  current_quantity: string | number;
  unit: string;
  purity_or_concentration: string | null;
  storage_location_id: string | null;
  storage_location_code: string | null;
  storage_location_name: string | null;
  status: InventoryLotStatus;
  is_expiring_soon: boolean;
  is_expired: boolean;
  document_reference: string | null;
  notes: string | null;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface LotLocationHistoryRow {
  id: string;
  lab_id: string;
  lot_id: string;
  from_location_id: string | null;
  from_location_name: string | null;
  to_location_id: string | null;
  to_location_name: string | null;
  moved_by_user_id: string;
  moved_by_name: string;
  moved_at: Date | string;
  reason: string | null;
}

interface StockMovementRow {
  id: string;
  lab_id: string;
  inventory_item_id: string;
  item_code: string;
  item_name: string;
  lot_id: string;
  lot_number: string;
  movement_type: StockMovementType;
  direction: number;
  quantity: string | number;
  unit: string;
  occurred_at: Date | string;
  performed_by_user_id: string;
  performed_by_name: string;
  notes: string | null;
  project_id: string | null;
  project_code: string | null;
  experiment_id: string | null;
  experiment_code: string | null;
  experiment_title: string | null;
  eln_entry_id: string | null;
  eln_entry_code: string | null;
  eln_entry_title: string | null;
  reverses_movement_id: string | null;
  is_reversed: boolean;
  transfer_peer_lab_id: string | null;
  quantity_before: string | number;
  quantity_after: string | number;
  created_at: Date | string;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toOptionalIsoString(value: Date | string | null): string | null {
  if (value === null) return null;
  return toIsoString(value);
}

function toOptionalDateString(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

function toNumber(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function assertCanWriteInventory(role: LabRole): void {
  if (role === 'viewer') {
    throw new AppError(
      403,
      'FORBIDDEN_INVENTORY_WRITE',
      'İzleyici (viewer) rolü stok veya depo kaydı üzerinde değişiklik yapamaz.'
    );
  }
}

function assertCanDeleteInventory(role: LabRole): void {
  if (role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_INVENTORY_DELETE',
      'Stok kalemini kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
}

function resolveMovementDirection(
  movementType: StockMovementType,
  requestedDirection?: 1 | -1
): 1 | -1 {
  switch (movementType) {
    case 'initial_stock':
    case 'purchase_receipt':
    case 'return_in':
    case 'transfer_in':
      return 1;
    case 'lab_use':
    case 'experiment_use':
    case 'eln_use':
    case 'loss_waste':
    case 'disposal':
    case 'transfer_out':
      return -1;
    case 'count_adjustment':
      return requestedDirection === -1 ? -1 : 1;
    case 'reversal':
      throw new AppError(
        400,
        'USE_REVERSAL_ENDPOINT',
        'Ters kayıt işlemi için ilgili hareketin ters kayıt uç noktasını kullanın.'
      );
  }
}

function mapPgError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  const pgErr = error as { code?: string; constraint?: string; message?: string };
  const msg = pgErr?.message ?? '';

  if (pgErr?.code === '23505') {
    if (pgErr.constraint === 'uq_storage_locations_lab_code') {
      throw new AppError(409, 'STORAGE_LOCATION_CODE_EXISTS', 'Bu laboratuvarda aynı konum kodu zaten mevcut.');
    }
    if (pgErr.constraint === 'uq_inventory_items_lab_code') {
      throw new AppError(409, 'INVENTORY_ITEM_CODE_EXISTS', 'Bu laboratuvarda aynı stok kodu zaten mevcut.');
    }
    if (pgErr.constraint === 'uq_inventory_lots_lab_item_lot_number') {
      throw new AppError(409, 'INVENTORY_LOT_NUMBER_EXISTS', 'Bu stok kalemi için aynı lot numarası zaten mevcut.');
    }
    if (pgErr.constraint === 'uq_inventory_stock_movements_reverses_id') {
      throw new AppError(409, 'MOVEMENT_ALREADY_REVERSED', 'Bu stok hareketi için daha önce ters kayıt oluşturulmuş.');
    }
  }

  if (msg.includes('INSUFFICIENT_STOCK')) {
    throw new AppError(409, 'INSUFFICIENT_STOCK', 'Lot stoğu yetersiz; stok miktarı sıfırın altına düşemez.');
  }
  if (msg.includes('LOT_NOT_AVAILABLE_FOR_ISSUE')) {
    throw new AppError(409, 'LOT_NOT_AVAILABLE', 'Karantinada veya süresi dolmuş lottan kullanım çıkışı yapılamaz.');
  }
  if (msg.includes('LOT_ARCHIVED')) {
    throw new AppError(409, 'LOT_ARCHIVED', 'Arşivlenmiş lot üzerinde stok hareketi yapılamaz.');
  }
  if (msg.includes('MOVEMENT_UNIT_MISMATCH')) {
    throw new AppError(400, 'MOVEMENT_UNIT_MISMATCH', 'Stok hareketi birimi lot ölçü birimi ile eşleşmiyor.');
  }
  if (pgErr?.code === '23503') {
    throw new AppError(400, 'INVALID_INVENTORY_REFERENCE', 'Belirtilen stok kalemi, lot, konum, deney veya ELN referansı geçersiz.');
  }

  throw error;
}

function mapStorageLocationRow(row: StorageLocationRow): StorageLocationItem {
  return {
    id: row.id,
    labId: row.lab_id,
    parentLocationId: row.parent_location_id,
    parentLocationName: row.parent_location_name,
    locationCode: row.location_code,
    name: row.name,
    locationType: row.location_type,
    temperatureCondition: row.temperature_condition,
    description: row.description,
    isActive: row.is_active,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapInventoryItemRow(row: InventoryItemRow): InventoryItemSummary {
  return {
    id: row.id,
    labId: row.lab_id,
    itemCode: row.item_code,
    name: row.name,
    category: row.category,
    materialType: row.material_type,
    manufacturer: row.manufacturer,
    supplier: row.supplier,
    catalogNumber: row.catalog_number,
    casNumber: row.cas_number,
    molecularFormula: row.molecular_formula,
    molecularWeight: row.molecular_weight,
    purityOrConcentration: row.purity_or_concentration,
    baseUnit: row.base_unit,
    criticalStockLevel: toNumber(row.critical_stock_level),
    storageConditions: row.storage_conditions,
    hazardInfo: row.hazard_info,
    description: row.description,
    status: row.status,
    archivedAt: toOptionalIsoString(row.archived_at),
    totalCurrentQuantity: toNumber(row.total_current_quantity),
    activeLotCount: Number(row.active_lot_count ?? 0),
    nearestExpirationDate: toOptionalDateString(row.nearest_expiration_date),
    isBelowCritical: Boolean(row.is_below_critical),
    hasExpiringSoonLot: Boolean(row.has_expiring_soon_lot),
    hasExpiredLot: Boolean(row.has_expired_lot),
    hasDepletedLot: Boolean(row.has_depleted_lot),
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapInventoryLotRow(row: InventoryLotRow): InventoryLotItem {
  return {
    id: row.id,
    labId: row.lab_id,
    inventoryItemId: row.inventory_item_id,
    itemCode: row.item_code,
    itemName: row.item_name,
    lotNumber: row.lot_number,
    manufacturer: row.manufacturer,
    supplier: row.supplier,
    purchaseDate: toOptionalDateString(row.purchase_date),
    receivedDate: toOptionalDateString(row.received_date),
    expirationDate: toOptionalDateString(row.expiration_date),
    openedDate: toOptionalDateString(row.opened_date),
    initialQuantity: toNumber(row.initial_quantity),
    currentQuantity: toNumber(row.current_quantity),
    unit: row.unit,
    purityOrConcentration: row.purity_or_concentration,
    storageLocationId: row.storage_location_id,
    storageLocationCode: row.storage_location_code,
    storageLocationName: row.storage_location_name,
    status: row.status,
    isExpiringSoon: Boolean(row.is_expiring_soon),
    isExpired: Boolean(row.is_expired),
    documentReference: row.document_reference,
    notes: row.notes,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapStockMovementRow(row: StockMovementRow): StockMovementItem {
  return {
    id: row.id,
    labId: row.lab_id,
    inventoryItemId: row.inventory_item_id,
    itemCode: row.item_code,
    itemName: row.item_name,
    lotId: row.lot_id,
    lotNumber: row.lot_number,
    movementType: row.movement_type,
    direction: row.direction === -1 ? -1 : 1,
    quantity: toNumber(row.quantity),
    unit: row.unit,
    occurredAt: toIsoString(row.occurred_at),
    performedByUserId: row.performed_by_user_id,
    performedByName: row.performed_by_name,
    notes: row.notes,
    projectId: row.project_id,
    projectCode: row.project_code,
    experimentId: row.experiment_id,
    experimentCode: row.experiment_code,
    experimentTitle: row.experiment_title,
    elnEntryId: row.eln_entry_id,
    elnEntryCode: row.eln_entry_code,
    elnEntryTitle: row.eln_entry_title,
    reversesMovementId: row.reverses_movement_id,
    isReversed: Boolean(row.is_reversed),
    transferPeerLabId: row.transfer_peer_lab_id,
    quantityBefore: toNumber(row.quantity_before),
    quantityAfter: toNumber(row.quantity_after),
    createdAt: toIsoString(row.created_at),
  };
}

const INVENTORY_ITEM_SUMMARY_SELECT = `
  SELECT
    i.id,
    i.lab_id,
    i.item_code,
    i.name,
    i.category,
    i.material_type,
    i.manufacturer,
    i.supplier,
    i.catalog_number,
    i.cas_number,
    i.molecular_formula,
    i.molecular_weight,
    i.purity_or_concentration,
    i.base_unit,
    i.critical_stock_level,
    i.storage_conditions,
    i.hazard_info,
    i.description,
    i.status,
    i.archived_at,
    COALESCE(lot_agg.total_current_quantity, 0) AS total_current_quantity,
    COALESCE(lot_agg.active_lot_count, 0) AS active_lot_count,
    lot_agg.nearest_expiration_date,
    (
      i.status = 'active'
      AND i.critical_stock_level > 0
      AND COALESCE(lot_agg.total_current_quantity, 0) <= i.critical_stock_level
    ) AS is_below_critical,
    COALESCE(lot_agg.has_expiring_soon_lot, false) AS has_expiring_soon_lot,
    COALESCE(lot_agg.has_expired_lot, false) AS has_expired_lot,
    COALESCE(lot_agg.has_depleted_lot, false) AS has_depleted_lot,
    i.created_by_user_id,
    u.full_name AS created_by_name,
    i.created_at,
    i.updated_at
  FROM public.inventory_items i
  JOIN public.users u ON u.id = i.created_by_user_id
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(SUM(l.current_quantity) FILTER (WHERE l.status IN ('active', 'depleted')), 0) AS total_current_quantity,
      COUNT(*) FILTER (WHERE l.status = 'active' AND l.current_quantity > 0) AS active_lot_count,
      MIN(l.expiration_date) FILTER (WHERE l.status = 'active' AND l.current_quantity > 0 AND l.expiration_date IS NOT NULL) AS nearest_expiration_date,
      BOOL_OR(
        l.status = 'active'
        AND l.current_quantity > 0
        AND l.expiration_date IS NOT NULL
        AND l.expiration_date >= CURRENT_DATE
        AND l.expiration_date <= (CURRENT_DATE + ${EXPIRING_SOON_WINDOW_DAYS} * INTERVAL '1 day')::date
      ) AS has_expiring_soon_lot,
      BOOL_OR(
        l.status = 'expired'
        OR (
          l.status IN ('active', 'quarantined')
          AND l.current_quantity > 0
          AND l.expiration_date IS NOT NULL
          AND l.expiration_date < CURRENT_DATE
        )
      ) AS has_expired_lot,
      BOOL_OR(l.status = 'depleted' OR (l.status = 'active' AND l.current_quantity = 0)) AS has_depleted_lot
    FROM public.inventory_lots l
    WHERE l.inventory_item_id = i.id AND l.lab_id = i.lab_id
  ) lot_agg ON true
`;

const INVENTORY_LOT_SELECT = `
  SELECT
    l.id,
    l.lab_id,
    l.inventory_item_id,
    i.item_code,
    i.name AS item_name,
    l.lot_number,
    l.manufacturer,
    l.supplier,
    l.purchase_date,
    l.received_date,
    l.expiration_date,
    l.opened_date,
    l.initial_quantity,
    l.current_quantity,
    l.unit,
    l.purity_or_concentration,
    l.storage_location_id,
    sl.location_code AS storage_location_code,
    sl.name AS storage_location_name,
    l.status,
    (
      l.status = 'active'
      AND l.current_quantity > 0
      AND l.expiration_date IS NOT NULL
      AND l.expiration_date >= CURRENT_DATE
      AND l.expiration_date <= (CURRENT_DATE + ${EXPIRING_SOON_WINDOW_DAYS} * INTERVAL '1 day')::date
    ) AS is_expiring_soon,
    (
      l.status = 'expired'
      OR (
        l.status IN ('active', 'quarantined')
        AND l.current_quantity > 0
        AND l.expiration_date IS NOT NULL
        AND l.expiration_date < CURRENT_DATE
      )
    ) AS is_expired,
    l.document_reference,
    l.notes,
    l.created_by_user_id,
    u.full_name AS created_by_name,
    l.created_at,
    l.updated_at
  FROM public.inventory_lots l
  JOIN public.inventory_items i ON i.id = l.inventory_item_id AND i.lab_id = l.lab_id
  JOIN public.users u ON u.id = l.created_by_user_id
  LEFT JOIN public.storage_locations sl ON sl.id = l.storage_location_id AND sl.lab_id = l.lab_id
`;

const STOCK_MOVEMENT_SELECT = `
  SELECT
    m.id,
    m.lab_id,
    m.inventory_item_id,
    i.item_code,
    i.name AS item_name,
    m.lot_id,
    l.lot_number,
    m.movement_type,
    m.direction,
    m.quantity,
    m.unit,
    m.occurred_at,
    m.performed_by_user_id,
    u.full_name AS performed_by_name,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN m.notes ELSE NULL END AS notes,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN m.project_id ELSE NULL END AS project_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN p.code ELSE NULL END AS project_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN m.experiment_id ELSE NULL END AS experiment_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN e.experiment_code ELSE NULL END AS experiment_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN e.title ELSE NULL END AS experiment_title,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN m.eln_entry_id ELSE NULL END AS eln_entry_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN eln.entry_code ELSE NULL END AS eln_entry_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(m.lab_id, m.project_id, m.activity_id, m.experiment_id, m.eln_entry_id)
      THEN eln.title ELSE NULL END AS eln_entry_title,
    m.reverses_movement_id,
    EXISTS (
      SELECT 1
      FROM public.inventory_stock_movements rev
      WHERE rev.reverses_movement_id = m.id AND rev.lab_id = m.lab_id
    ) AS is_reversed,
    m.transfer_peer_lab_id,
    m.quantity_before,
    m.quantity_after,
    m.created_at
  FROM public.inventory_stock_movements m
  JOIN public.inventory_items i ON i.id = m.inventory_item_id AND i.lab_id = m.lab_id
  JOIN public.inventory_lots l ON l.id = m.lot_id AND l.lab_id = m.lab_id
  JOIN public.users u ON u.id = m.performed_by_user_id
  LEFT JOIN public.projects p ON p.id = m.project_id AND p.lab_id = m.lab_id
  LEFT JOIN public.experiments e ON e.id = m.experiment_id AND e.lab_id = m.lab_id
  LEFT JOIN public.eln_entries eln ON eln.id = m.eln_entry_id AND eln.lab_id = m.lab_id
`;

// ============================================================================
// Storage Locations
// ============================================================================

export async function listAuthorizedStorageLocations(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string; activeOnly?: boolean }
): Promise<StorageLocationItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions = ['sl.lab_id = $1'];
      if (params.activeOnly) {
        conditions.push('sl.is_active = true');
      }
      const res = await client.query<StorageLocationRow>(
        `SELECT
           sl.id,
           sl.lab_id,
           sl.parent_location_id,
           parent_sl.name AS parent_location_name,
           sl.location_code,
           sl.name,
           sl.location_type,
           sl.temperature_condition,
           sl.description,
           sl.is_active,
           sl.created_by_user_id,
           u.full_name AS created_by_name,
           sl.created_at,
           sl.updated_at
         FROM public.storage_locations sl
         JOIN public.users u ON u.id = sl.created_by_user_id
         LEFT JOIN public.storage_locations parent_sl
           ON parent_sl.id = sl.parent_location_id AND parent_sl.lab_id = sl.lab_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY sl.is_active DESC, sl.location_type ASC, sl.name ASC`,
        [params.labId]
      );
      return res.rows.map(mapStorageLocationRow);
    }
  );
}

export async function createAuthorizedStorageLocation(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  input: CreateStorageLocationInput
): Promise<StorageLocationItem> {
  assertCanWriteInventory(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.storage_locations (
             lab_id, parent_location_id, location_code, name, location_type,
             temperature_condition, description, is_active, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id`,
          [
            actor.labId,
            input.parentLocationId ?? null,
            input.locationCode.trim(),
            input.name.trim(),
            input.locationType,
            input.temperatureCondition?.trim() ?? null,
            input.description?.trim() ?? null,
            input.isActive ?? true,
            actor.userId,
          ]
        );
        const locationId = inserted.rows[0]!.id;
        const loaded = await client.query<StorageLocationRow>(
          `SELECT
             sl.id, sl.lab_id, sl.parent_location_id,
             parent_sl.name AS parent_location_name,
             sl.location_code, sl.name, sl.location_type,
             sl.temperature_condition, sl.description, sl.is_active,
             sl.created_by_user_id, u.full_name AS created_by_name,
             sl.created_at, sl.updated_at
           FROM public.storage_locations sl
           JOIN public.users u ON u.id = sl.created_by_user_id
           LEFT JOIN public.storage_locations parent_sl
             ON parent_sl.id = sl.parent_location_id AND parent_sl.lab_id = sl.lab_id
           WHERE sl.id = $1 AND sl.lab_id = $2`,
          [locationId, actor.labId]
        );
        const item = mapStorageLocationRow(loaded.rows[0]!);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.location.created',
          entityType: 'storage_location',
          entityId: item.id,
          ipAddress: actor.ipAddress,
          metadata: { locationCode: item.locationCode, name: item.name, locationType: item.locationType },
        });
        return item;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateAuthorizedStorageLocation(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  locationId: string,
  input: UpdateStorageLocationInput
): Promise<StorageLocationItem> {
  assertCanWriteInventory(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (input.parentLocationId !== undefined) {
          sets.push(`parent_location_id = $${idx++}`);
          values.push(input.parentLocationId);
        }
        if (input.name !== undefined) {
          sets.push(`name = $${idx++}`);
          values.push(input.name.trim());
        }
        if (input.locationType !== undefined) {
          sets.push(`location_type = $${idx++}`);
          values.push(input.locationType);
        }
        if (input.temperatureCondition !== undefined) {
          sets.push(`temperature_condition = $${idx++}`);
          values.push(input.temperatureCondition?.trim() ?? null);
        }
        if (input.description !== undefined) {
          sets.push(`description = $${idx++}`);
          values.push(input.description?.trim() ?? null);
        }
        if (input.isActive !== undefined) {
          sets.push(`is_active = $${idx++}`);
          values.push(input.isActive);
        }

        if (sets.length === 0) {
          throw new AppError(400, 'NO_LOCATION_UPDATES', 'Güncellenecek depolama konumu alanı belirtilmedi.');
        }

        values.push(locationId, actor.labId);
        const updated = await client.query<{ id: string }>(
          `UPDATE public.storage_locations
           SET ${sets.join(', ')}
           WHERE id = $${idx++} AND lab_id = $${idx}
           RETURNING id`,
          values
        );
        if (updated.rowCount === 0) {
          throw new AppError(404, 'STORAGE_LOCATION_NOT_FOUND', 'Depolama konumu bulunamadı.');
        }

        const loaded = await client.query<StorageLocationRow>(
          `SELECT
             sl.id, sl.lab_id, sl.parent_location_id,
             parent_sl.name AS parent_location_name,
             sl.location_code, sl.name, sl.location_type,
             sl.temperature_condition, sl.description, sl.is_active,
             sl.created_by_user_id, u.full_name AS created_by_name,
             sl.created_at, sl.updated_at
           FROM public.storage_locations sl
           JOIN public.users u ON u.id = sl.created_by_user_id
           LEFT JOIN public.storage_locations parent_sl
             ON parent_sl.id = sl.parent_location_id AND parent_sl.lab_id = sl.lab_id
           WHERE sl.id = $1 AND sl.lab_id = $2`,
          [locationId, actor.labId]
        );
        const item = mapStorageLocationRow(loaded.rows[0]!);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.location.updated',
          entityType: 'storage_location',
          entityId: item.id,
          ipAddress: actor.ipAddress,
          metadata: { locationCode: item.locationCode, name: item.name, isActive: item.isActive },
        });
        return item;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

// ============================================================================
// Inventory Items
// ============================================================================

export async function listAuthorizedInventoryItems(
  pool: DbPool,
  params: ListInventoryItemsParams
): Promise<{ items: InventoryItemSummary[]; pagination: InventoryPaginationMeta }> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions: string[] = ['base.lab_id = $1'];
      const values: unknown[] = [params.labId];
      let idx = 2;

      if (params.search && params.search.trim().length > 0) {
        const pattern = `%${params.search.trim()}%`;
        conditions.push(
          `(base.name ILIKE $${idx} OR base.item_code ILIKE $${idx} OR COALESCE(base.cas_number, '') ILIKE $${idx} OR COALESCE(base.catalog_number, '') ILIKE $${idx})`
        );
        values.push(pattern);
        idx++;
      }
      if (params.category && params.category.trim().length > 0) {
        conditions.push(`base.category = $${idx++}`);
        values.push(params.category.trim());
      }
      if (params.materialType) {
        conditions.push(`base.material_type = $${idx++}`);
        values.push(params.materialType);
      }
      if (params.status) {
        conditions.push(`base.status = $${idx++}`);
        values.push(params.status);
      } else {
        conditions.push(`base.status = 'active'`);
      }
      if (params.criticalOnly) {
        conditions.push(`base.is_below_critical = true`);
      }
      if (params.expiringSoonOnly) {
        conditions.push(`base.has_expiring_soon_lot = true`);
      }
      if (params.depletedOnly) {
        conditions.push(`(base.has_depleted_lot = true OR base.total_current_quantity = 0)`);
      }

      const sortColumnMap: Record<NonNullable<ListInventoryItemsParams['sortBy']>, string> = {
        name: 'base.name',
        itemCode: 'base.item_code',
        totalQuantity: 'base.total_current_quantity',
        createdAt: 'base.created_at',
      };
      const sortCol = sortColumnMap[params.sortBy ?? 'name'] ?? 'base.name';
      const sortDir = params.sortDir === 'desc' ? 'DESC' : 'ASC';

      const whereClause = conditions.join(' AND ');
      const countRes = await client.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM (${INVENTORY_ITEM_SUMMARY_SELECT}) base WHERE ${whereClause}`,
        values
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const listValues = [...values, pageSize, offset];
      const rowsRes = await client.query<InventoryItemRow>(
        `SELECT * FROM (${INVENTORY_ITEM_SUMMARY_SELECT}) base
         WHERE ${whereClause}
         ORDER BY ${sortCol} ${sortDir}, base.item_code ASC
         LIMIT $${idx++} OFFSET $${idx}`,
        listValues
      );

      return {
        items: rowsRes.rows.map(mapInventoryItemRow),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
      };
    }
  );
}

async function fetchInventoryItemSummaryById(
  client: DbClient,
  labId: string,
  itemId: string
): Promise<InventoryItemSummary | null> {
  const res = await client.query<InventoryItemRow>(
    `${INVENTORY_ITEM_SUMMARY_SELECT} WHERE i.id = $1 AND i.lab_id = $2`,
    [itemId, labId]
  );
  return res.rows[0] ? mapInventoryItemRow(res.rows[0]) : null;
}

export async function getAuthorizedInventoryItemById(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string; itemId: string }
): Promise<InventoryItemDetail> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const summary = await fetchInventoryItemSummaryById(client, params.labId, params.itemId);
      if (!summary) {
        throw new AppError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Stok kalemi bulunamadı.');
      }

      const lotsRes = await client.query<InventoryLotRow>(
        `${INVENTORY_LOT_SELECT}
         WHERE l.inventory_item_id = $1 AND l.lab_id = $2
         ORDER BY l.expiration_date ASC NULLS LAST, l.created_at DESC`,
        [params.itemId, params.labId]
      );

      const movementsRes = await client.query<StockMovementRow>(
        `${STOCK_MOVEMENT_SELECT}
         WHERE m.inventory_item_id = $1 AND m.lab_id = $2
         ORDER BY m.occurred_at DESC, m.created_at DESC
         LIMIT 50`,
        [params.itemId, params.labId]
      );

      const expUsageRes = await client.query<{
        experiment_id: string;
        experiment_code: string;
        experiment_title: string;
        total_used_quantity: string;
        unit: string;
        movement_count: string;
        last_used_at: Date | string;
      }>(
        `SELECT
           e.id AS experiment_id,
           e.experiment_code,
           e.title AS experiment_title,
           SUM(m.quantity)::text AS total_used_quantity,
           m.unit,
           COUNT(*)::text AS movement_count,
           MAX(m.occurred_at) AS last_used_at
         FROM public.inventory_stock_movements m
         JOIN public.experiments e ON e.id = m.experiment_id AND e.lab_id = m.lab_id
         WHERE m.inventory_item_id = $1
           AND m.lab_id = $2
           AND m.direction = -1
           AND NOT EXISTS (
             SELECT 1 FROM public.inventory_stock_movements rev
             WHERE rev.reverses_movement_id = m.id AND rev.lab_id = m.lab_id
           )
         GROUP BY e.id, e.experiment_code, e.title, m.unit
         ORDER BY MAX(m.occurred_at) DESC`,
        [params.itemId, params.labId]
      );

      const elnUsageRes = await client.query<{
        eln_entry_id: string;
        eln_entry_code: string;
        eln_entry_title: string;
        experiment_id: string;
        experiment_code: string;
        total_used_quantity: string;
        unit: string;
        movement_count: string;
        last_used_at: Date | string;
      }>(
        `SELECT
           eln.id AS eln_entry_id,
           eln.entry_code AS eln_entry_code,
           eln.title AS eln_entry_title,
           e.id AS experiment_id,
           e.experiment_code,
           SUM(m.quantity)::text AS total_used_quantity,
           m.unit,
           COUNT(*)::text AS movement_count,
           MAX(m.occurred_at) AS last_used_at
         FROM public.inventory_stock_movements m
         JOIN public.eln_entries eln ON eln.id = m.eln_entry_id AND eln.lab_id = m.lab_id
         JOIN public.experiments e ON e.id = eln.experiment_id AND e.lab_id = eln.lab_id
         WHERE m.inventory_item_id = $1
           AND m.lab_id = $2
           AND m.direction = -1
           AND NOT EXISTS (
             SELECT 1 FROM public.inventory_stock_movements rev
             WHERE rev.reverses_movement_id = m.id AND rev.lab_id = m.lab_id
           )
         GROUP BY eln.id, eln.entry_code, eln.title, e.id, e.experiment_code, m.unit
         ORDER BY MAX(m.occurred_at) DESC`,
        [params.itemId, params.labId]
      );

      const linkedExperiments: LinkedExperimentUsageSummary[] = expUsageRes.rows.map((r) => ({
        experimentId: r.experiment_id,
        experimentCode: r.experiment_code,
        experimentTitle: r.experiment_title,
        totalUsedQuantity: toNumber(r.total_used_quantity),
        unit: r.unit,
        movementCount: Number(r.movement_count),
        lastUsedAt: toIsoString(r.last_used_at),
      }));

      const linkedElnEntries: LinkedElnUsageSummary[] = elnUsageRes.rows.map((r) => ({
        elnEntryId: r.eln_entry_id,
        elnEntryCode: r.eln_entry_code,
        elnEntryTitle: r.eln_entry_title,
        experimentId: r.experiment_id,
        experimentCode: r.experiment_code,
        totalUsedQuantity: toNumber(r.total_used_quantity),
        unit: r.unit,
        movementCount: Number(r.movement_count),
        lastUsedAt: toIsoString(r.last_used_at),
      }));

      return {
        ...summary,
        lots: lotsRes.rows.map(mapInventoryLotRow),
        recentMovements: movementsRes.rows.map(mapStockMovementRow),
        linkedExperiments,
        linkedElnEntries,
      };
    }
  );
}

export async function createAuthorizedInventoryItem(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  input: CreateInventoryItemInput
): Promise<InventoryItemSummary> {
  assertCanWriteInventory(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.inventory_items (
             lab_id, item_code, name, category, material_type, manufacturer, supplier,
             catalog_number, cas_number, molecular_formula, molecular_weight,
             purity_or_concentration, base_unit, critical_stock_level,
             storage_conditions, hazard_info, description, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
           RETURNING id`,
          [
            actor.labId,
            input.itemCode.trim(),
            input.name.trim(),
            input.category.trim(),
            input.materialType,
            input.manufacturer?.trim() ?? null,
            input.supplier?.trim() ?? null,
            input.catalogNumber?.trim() ?? null,
            input.casNumber?.trim() ?? null,
            input.molecularFormula?.trim() ?? null,
            input.molecularWeight?.trim() ?? null,
            input.purityOrConcentration?.trim() ?? null,
            input.baseUnit.trim(),
            input.criticalStockLevel ?? 0,
            input.storageConditions?.trim() ?? null,
            input.hazardInfo?.trim() ?? null,
            input.description?.trim() ?? null,
            actor.userId,
          ]
        );
        const item = (await fetchInventoryItemSummaryById(client, actor.labId, res.rows[0]!.id))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.item.created',
          entityType: 'inventory_item',
          entityId: item.id,
          ipAddress: actor.ipAddress,
          metadata: { itemCode: item.itemCode, name: item.name, materialType: item.materialType },
        });
        return item;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateAuthorizedInventoryItem(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  itemId: string,
  input: UpdateInventoryItemInput
): Promise<InventoryItemSummary> {
  assertCanWriteInventory(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (input.name !== undefined) {
          sets.push(`name = $${idx++}`);
          values.push(input.name.trim());
        }
        if (input.category !== undefined) {
          sets.push(`category = $${idx++}`);
          values.push(input.category.trim());
        }
        if (input.materialType !== undefined) {
          sets.push(`material_type = $${idx++}`);
          values.push(input.materialType);
        }
        if (input.manufacturer !== undefined) {
          sets.push(`manufacturer = $${idx++}`);
          values.push(input.manufacturer?.trim() ?? null);
        }
        if (input.supplier !== undefined) {
          sets.push(`supplier = $${idx++}`);
          values.push(input.supplier?.trim() ?? null);
        }
        if (input.catalogNumber !== undefined) {
          sets.push(`catalog_number = $${idx++}`);
          values.push(input.catalogNumber?.trim() ?? null);
        }
        if (input.casNumber !== undefined) {
          sets.push(`cas_number = $${idx++}`);
          values.push(input.casNumber?.trim() ?? null);
        }
        if (input.molecularFormula !== undefined) {
          sets.push(`molecular_formula = $${idx++}`);
          values.push(input.molecularFormula?.trim() ?? null);
        }
        if (input.molecularWeight !== undefined) {
          sets.push(`molecular_weight = $${idx++}`);
          values.push(input.molecularWeight?.trim() ?? null);
        }
        if (input.purityOrConcentration !== undefined) {
          sets.push(`purity_or_concentration = $${idx++}`);
          values.push(input.purityOrConcentration?.trim() ?? null);
        }
        if (input.baseUnit !== undefined) {
          sets.push(`base_unit = $${idx++}`);
          values.push(input.baseUnit.trim());
        }
        if (input.criticalStockLevel !== undefined) {
          sets.push(`critical_stock_level = $${idx++}`);
          values.push(input.criticalStockLevel);
        }
        if (input.storageConditions !== undefined) {
          sets.push(`storage_conditions = $${idx++}`);
          values.push(input.storageConditions?.trim() ?? null);
        }
        if (input.hazardInfo !== undefined) {
          sets.push(`hazard_info = $${idx++}`);
          values.push(input.hazardInfo?.trim() ?? null);
        }
        if (input.description !== undefined) {
          sets.push(`description = $${idx++}`);
          values.push(input.description?.trim() ?? null);
        }

        if (sets.length === 0) {
          throw new AppError(400, 'NO_INVENTORY_ITEM_UPDATES', 'Güncellenecek stok kalemi alanı belirtilmedi.');
        }

        values.push(itemId, actor.labId);
        const res = await client.query<{ id: string }>(
          `UPDATE public.inventory_items
           SET ${sets.join(', ')}
           WHERE id = $${idx++} AND lab_id = $${idx}
           RETURNING id`,
          values
        );
        if (res.rowCount === 0) {
          throw new AppError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Stok kalemi bulunamadı.');
        }

        const item = (await fetchInventoryItemSummaryById(client, actor.labId, itemId))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.item.updated',
          entityType: 'inventory_item',
          entityId: item.id,
          ipAddress: actor.ipAddress,
          metadata: { itemCode: item.itemCode, name: item.name },
        });
        return item;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function archiveAuthorizedInventoryItem(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  itemId: string
): Promise<InventoryItemSummary> {
  assertCanWriteInventory(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE public.inventory_items
         SET status = 'archived', archived_at = COALESCE(archived_at, now())
         WHERE id = $1 AND lab_id = $2
         RETURNING id`,
        [itemId, actor.labId]
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Stok kalemi bulunamadı.');
      }
      const item = (await fetchInventoryItemSummaryById(client, actor.labId, itemId))!;
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'inventory.item.archived',
        entityType: 'inventory_item',
        entityId: item.id,
        ipAddress: actor.ipAddress,
        metadata: { itemCode: item.itemCode },
      });
      return item;
    }
  );
}

export async function deleteAuthorizedInventoryItem(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  itemId: string
): Promise<{ deletedId: string; itemCode: string }> {
  assertCanDeleteInventory(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const existingRes = await client.query<{
        id: string;
        item_code: string;
        name: string;
        material_type: InventoryMaterialType;
      }>(
        `SELECT id, item_code, name, material_type
         FROM public.inventory_items
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [itemId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Stok kalemi bulunamadı.');
      }

      const depRes = await client.query<{ lot_count: number; movement_count: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.inventory_lots WHERE inventory_item_id = $1 AND lab_id = $2) AS lot_count,
           (SELECT COUNT(*)::int FROM public.inventory_stock_movements WHERE inventory_item_id = $1 AND lab_id = $2) AS movement_count`,
        [itemId, actor.labId]
      );
      const lotCount = depRes.rows[0]?.lot_count ?? 0;
      const movementCount = depRes.rows[0]?.movement_count ?? 0;

      if (lotCount > 0 || movementCount > 0) {
        throw new AppError(
          409,
          'INVENTORY_ITEM_HAS_DEPENDENCIES',
          `Bu stok kalemine bağlı ${lotCount} lot ve ${movementCount} stok hareketi bulunuyor. Denetim izini korumak için kalıcı silme yerine "Arşivle" aksiyonunu kullanın.`
        );
      }

      try {
        await client.query(
          `DELETE FROM public.inventory_items WHERE id = $1 AND lab_id = $2`,
          [itemId, actor.labId]
        );
      } catch (error) {
        const pgErr = error as { code?: string };
        if (pgErr?.code === '23503') {
          throw new AppError(
            409,
            'INVENTORY_ITEM_HAS_DEPENDENCIES',
            'Bu stok kalemi besi ortamı reçetesi veya diğer laboratuvar kayıtlarıyla ilişkili olduğu için kalıcı olarak silinemez. Bunun yerine "Arşivle" aksiyonunu kullanın.'
          );
        }
        mapPgError(error);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'inventory.item.deleted',
        entityType: 'inventory_item',
        entityId: itemId,
        ipAddress: actor.ipAddress,
        metadata: {
          itemCode: existing.item_code,
          name: existing.name,
          materialType: existing.material_type,
        },
      });

      return {
        deletedId: itemId,
        itemCode: existing.item_code,
      };
    }
  );
}

// ============================================================================
// Lots & Location History
// ============================================================================

async function fetchLotById(
  client: DbClient,
  labId: string,
  lotId: string
): Promise<InventoryLotItem | null> {
  const res = await client.query<InventoryLotRow>(
    `${INVENTORY_LOT_SELECT} WHERE l.id = $1 AND l.lab_id = $2`,
    [lotId, labId]
  );
  return res.rows[0] ? mapInventoryLotRow(res.rows[0]) : null;
}

export async function getAuthorizedInventoryLotById(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string; lotId: string }
): Promise<InventoryLotDetail> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const lot = await fetchLotById(client, params.labId, params.lotId);
      if (!lot) {
        throw new AppError(404, 'INVENTORY_LOT_NOT_FOUND', 'Stok lotu bulunamadı.');
      }

      const historyRes = await client.query<LotLocationHistoryRow>(
        `SELECT
           h.id,
           h.lab_id,
           h.lot_id,
           h.from_location_id,
           from_sl.name AS from_location_name,
           h.to_location_id,
           to_sl.name AS to_location_name,
           h.moved_by_user_id,
           u.full_name AS moved_by_name,
           h.moved_at,
           h.reason
         FROM public.inventory_lot_location_history h
         JOIN public.users u ON u.id = h.moved_by_user_id
         LEFT JOIN public.storage_locations from_sl
           ON from_sl.id = h.from_location_id AND from_sl.lab_id = h.lab_id
         LEFT JOIN public.storage_locations to_sl
           ON to_sl.id = h.to_location_id AND to_sl.lab_id = h.lab_id
         WHERE h.lot_id = $1 AND h.lab_id = $2
         ORDER BY h.moved_at DESC, h.created_at DESC`,
        [params.lotId, params.labId]
      );

      const movementsRes = await client.query<StockMovementRow>(
        `${STOCK_MOVEMENT_SELECT}
         WHERE m.lot_id = $1 AND m.lab_id = $2
         ORDER BY m.occurred_at DESC, m.created_at DESC
         LIMIT 100`,
        [params.lotId, params.labId]
      );

      const locationHistory: LotLocationHistoryItem[] = historyRes.rows.map((r) => ({
        id: r.id,
        labId: r.lab_id,
        lotId: r.lot_id,
        fromLocationId: r.from_location_id,
        fromLocationName: r.from_location_name,
        toLocationId: r.to_location_id,
        toLocationName: r.to_location_name,
        movedByUserId: r.moved_by_user_id,
        movedByName: r.moved_by_name,
        movedAt: toIsoString(r.moved_at),
        reason: r.reason,
      }));

      return {
        ...lot,
        locationHistory,
        movements: movementsRes.rows.map(mapStockMovementRow),
      };
    }
  );
}

export async function createAuthorizedInventoryLot(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  input: CreateInventoryLotInput
): Promise<InventoryLotItem> {
  assertCanWriteInventory(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const itemRes = await client.query<{ id: string; base_unit: string; status: string }>(
          `SELECT id, base_unit, status
           FROM public.inventory_items
           WHERE id = $1 AND lab_id = $2`,
          [input.inventoryItemId, actor.labId]
        );
        const parentItem = itemRes.rows[0];
        if (!parentItem) {
          throw new AppError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Lot eklenecek stok kalemi bulunamadı.');
        }
        if (parentItem.status === 'archived') {
          throw new AppError(409, 'INVENTORY_ITEM_ARCHIVED', 'Arşivlenmiş stok kalemine yeni lot eklenemez.');
        }

        const unit = input.unit?.trim() || parentItem.base_unit;
        const initialStatus: InventoryLotStatus =
          input.status ?? (input.initialQuantity === 0 ? 'depleted' : 'active');

        const insertedLot = await client.query<{ id: string }>(
          `INSERT INTO public.inventory_lots (
             lab_id, inventory_item_id, lot_number, manufacturer, supplier,
             purchase_date, received_date, expiration_date, opened_date,
             initial_quantity, current_quantity, unit, purity_or_concentration,
             storage_location_id, status, document_reference, notes, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             $10, 0, $11, $12,
             $13, $14, $15, $16, $17
           )
           RETURNING id`,
          [
            actor.labId,
            input.inventoryItemId,
            input.lotNumber.trim(),
            input.manufacturer?.trim() ?? null,
            input.supplier?.trim() ?? null,
            input.purchaseDate ?? null,
            input.receivedDate ?? null,
            input.expirationDate ?? null,
            input.openedDate ?? null,
            input.initialQuantity,
            unit,
            input.purityOrConcentration?.trim() ?? null,
            input.storageLocationId ?? null,
            initialStatus,
            input.documentReference?.trim() ?? null,
            input.notes?.trim() ?? null,
            actor.userId,
          ]
        );
        const lotId = insertedLot.rows[0]!.id;

        if (input.storageLocationId) {
          await client.query(
            `INSERT INTO public.inventory_lot_location_history (
               lab_id, lot_id, from_location_id, to_location_id, moved_by_user_id, reason
             ) VALUES ($1, $2, NULL, $3, $4, $5)`,
            [actor.labId, lotId, input.storageLocationId, actor.userId, 'İlk lot yerleşimi']
          );
        }

        if (input.initialQuantity > 0) {
          await client.query(
            `INSERT INTO public.inventory_stock_movements (
               lab_id, inventory_item_id, lot_id, movement_type, direction,
               quantity, unit, performed_by_user_id, notes
             ) VALUES ($1, $2, $3, 'initial_stock', 1, $4, $5, $6, $7)`,
            [
              actor.labId,
              input.inventoryItemId,
              lotId,
              input.initialQuantity,
              unit,
              actor.userId,
              input.notes?.trim() ?? 'İlk stok girişi',
            ]
          );
        }

        const lot = (await fetchLotById(client, actor.labId, lotId))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.lot.created',
          entityType: 'inventory_lot',
          entityId: lot.id,
          ipAddress: actor.ipAddress,
          metadata: {
            inventoryItemId: lot.inventoryItemId,
            lotNumber: lot.lotNumber,
            initialQuantity: lot.initialQuantity,
            unit: lot.unit,
          },
        });
        return lot;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function moveAuthorizedLotLocation(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  lotId: string,
  input: MoveLotLocationInput
): Promise<InventoryLotDetail> {
  assertCanWriteInventory(actor.role);
  try {
    await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const lotRes = await client.query<{
          id: string;
          storage_location_id: string | null;
        }>(
          `SELECT id, storage_location_id
           FROM public.inventory_lots
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [lotId, actor.labId]
        );
        const existing = lotRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'INVENTORY_LOT_NOT_FOUND', 'Stok lotu bulunamadı.');
        }

        if (existing.storage_location_id === input.toLocationId) {
          throw new AppError(400, 'LOT_ALREADY_AT_LOCATION', 'Lot zaten seçilen depolama konumunda.');
        }

        await client.query(
          `UPDATE public.inventory_lots
           SET storage_location_id = $1
           WHERE id = $2 AND lab_id = $3`,
          [input.toLocationId, lotId, actor.labId]
        );

        await client.query(
          `INSERT INTO public.inventory_lot_location_history (
             lab_id, lot_id, from_location_id, to_location_id, moved_by_user_id, reason
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            actor.labId,
            lotId,
            existing.storage_location_id,
            input.toLocationId,
            actor.userId,
            input.reason?.trim() ?? null,
          ]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.lot.moved',
          entityType: 'inventory_lot',
          entityId: lotId,
          ipAddress: actor.ipAddress,
          metadata: {
            fromLocationId: existing.storage_location_id,
            toLocationId: input.toLocationId,
            reason: input.reason?.trim() ?? null,
          },
        });
      }
    );

    return getAuthorizedInventoryLotById(pool, {
      sessionTokenHash: actor.sessionTokenHash,
      userId: actor.userId,
      labId: actor.labId,
      lotId,
    });
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateAuthorizedLotStatus(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  lotId: string,
  input: UpdateLotStatusInput
): Promise<InventoryLotItem> {
  assertCanWriteInventory(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const sets: string[] = ['status = $1'];
      const values: unknown[] = [input.status];
      let idx = 2;

      if (input.openedDate !== undefined) {
        sets.push(`opened_date = $${idx++}`);
        values.push(input.openedDate);
      }
      if (input.notes !== undefined) {
        sets.push(`notes = $${idx++}`);
        values.push(input.notes?.trim() ?? null);
      }
      values.push(lotId, actor.labId);

      const updated = await client.query<{ id: string }>(
        `UPDATE public.inventory_lots
         SET ${sets.join(', ')}
         WHERE id = $${idx++} AND lab_id = $${idx}
         RETURNING id`,
        values
      );
      if (updated.rowCount === 0) {
        throw new AppError(404, 'INVENTORY_LOT_NOT_FOUND', 'Stok lotu bulunamadı.');
      }

      const lot = (await fetchLotById(client, actor.labId, lotId))!;
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'inventory.lot.status_updated',
        entityType: 'inventory_lot',
        entityId: lot.id,
        ipAddress: actor.ipAddress,
        metadata: { lotNumber: lot.lotNumber, status: lot.status },
      });
      return lot;
    }
  );
}

// ============================================================================
// Stock Movements & Reversals
// ============================================================================

async function fetchMovementById(
  client: DbClient,
  labId: string,
  movementId: string
): Promise<StockMovementItem | null> {
  const res = await client.query<StockMovementRow>(
    `${STOCK_MOVEMENT_SELECT} WHERE m.id = $1 AND m.lab_id = $2`,
    [movementId, labId]
  );
  return res.rows[0] ? mapStockMovementRow(res.rows[0]) : null;
}

export async function recordAuthorizedStockMovement(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  input: RecordStockMovementInput
): Promise<StockMovementItem> {
  assertCanWriteInventory(actor.role);
  const direction = resolveMovementDirection(input.movementType, input.direction);

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        let resolvedExperimentId = input.experimentId ?? null;
        let resolvedProjectId = input.projectId ?? null;

        if (input.elnEntryId) {
          const elnRes = await client.query<{ id: string; experiment_id: string }>(
            `SELECT id, experiment_id
             FROM public.eln_entries
             WHERE id = $1 AND lab_id = $2`,
            [input.elnEntryId, actor.labId]
          );
          const elnRow = elnRes.rows[0];
          if (!elnRow) {
            throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'İlişkilendirilecek ELN kaydı bulunamadı.');
          }
          if (resolvedExperimentId && resolvedExperimentId !== elnRow.experiment_id) {
            throw new AppError(
              400,
              'ELN_EXPERIMENT_MISMATCH',
              'Seçilen ELN kaydı belirtilen deneye ait değil.'
            );
          }
          resolvedExperimentId = elnRow.experiment_id;
        }

        if (resolvedExperimentId) {
          const expRes = await client.query<{ id: string; project_id: string }>(
            `SELECT id, project_id
             FROM public.experiments
             WHERE id = $1 AND lab_id = $2`,
            [resolvedExperimentId, actor.labId]
          );
          const expRow = expRes.rows[0];
          if (!expRow) {
            throw new AppError(404, 'EXPERIMENT_NOT_FOUND', 'İlişkilendirilecek deney bulunamadı.');
          }
          if (resolvedProjectId && resolvedProjectId !== expRow.project_id) {
            throw new AppError(
              400,
              'EXPERIMENT_PROJECT_MISMATCH',
              'Seçilen deney belirtilen projeye ait değil.'
            );
          }
          resolvedProjectId = expRow.project_id;
        }

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.inventory_stock_movements (
             lab_id, inventory_item_id, lot_id, movement_type, direction,
             quantity, unit, occurred_at, performed_by_user_id, notes,
             project_id, experiment_id, eln_entry_id, transfer_peer_lab_id
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, COALESCE($8::timestamptz, now()), $9, $10,
             $11, $12, $13, $14
           )
           RETURNING id`,
          [
            actor.labId,
            input.inventoryItemId,
            input.lotId,
            input.movementType,
            direction,
            input.quantity,
            input.unit.trim(),
            input.occurredAt ?? null,
            actor.userId,
            input.notes?.trim() ?? null,
            resolvedProjectId,
            resolvedExperimentId,
            input.elnEntryId ?? null,
            input.transferPeerLabId ?? null,
          ]
        );

        const movement = (await fetchMovementById(client, actor.labId, inserted.rows[0]!.id))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.movement.recorded',
          entityType: 'inventory_stock_movement',
          entityId: movement.id,
          ipAddress: actor.ipAddress,
          metadata: {
            inventoryItemId: movement.inventoryItemId,
            lotId: movement.lotId,
            movementType: movement.movementType,
            direction: movement.direction,
            quantity: movement.quantity,
            unit: movement.unit,
            quantityBefore: movement.quantityBefore,
            quantityAfter: movement.quantityAfter,
            experimentId: movement.experimentId,
            elnEntryId: movement.elnEntryId,
          },
        });
        return movement;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function reverseAuthorizedStockMovement(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  movementId: string,
  input: ReverseStockMovementInput
): Promise<StockMovementItem> {
  assertCanWriteInventory(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const origRes = await client.query<{
          id: string;
          inventory_item_id: string;
          lot_id: string;
          direction: number;
          quantity: string;
          unit: string;
          project_id: string | null;
          experiment_id: string | null;
          eln_entry_id: string | null;
        }>(
          `SELECT id, inventory_item_id, lot_id, direction, quantity, unit,
                  project_id, experiment_id, eln_entry_id
           FROM public.inventory_stock_movements
           WHERE id = $1 AND lab_id = $2`,
          [movementId, actor.labId]
        );
        const orig = origRes.rows[0];
        if (!orig) {
          throw new AppError(404, 'STOCK_MOVEMENT_NOT_FOUND', 'Ters kayıt yapılacak stok hareketi bulunamadı.');
        }

        const reverseDir = orig.direction === 1 ? -1 : 1;
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.inventory_stock_movements (
             lab_id, inventory_item_id, lot_id, movement_type, direction,
             quantity, unit, performed_by_user_id, notes,
             project_id, experiment_id, eln_entry_id, reverses_movement_id
           ) VALUES (
             $1, $2, $3, 'reversal', $4,
             $5, $6, $7, $8,
             $9, $10, $11, $12
           )
           RETURNING id`,
          [
            actor.labId,
            orig.inventory_item_id,
            orig.lot_id,
            reverseDir,
            orig.quantity,
            orig.unit,
            actor.userId,
            input.reason.trim(),
            orig.project_id,
            orig.experiment_id,
            orig.eln_entry_id,
            orig.id,
          ]
        );

        const reversal = (await fetchMovementById(client, actor.labId, inserted.rows[0]!.id))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.movement.reversed',
          entityType: 'inventory_stock_movement',
          entityId: reversal.id,
          ipAddress: actor.ipAddress,
          metadata: {
            reversesMovementId: orig.id,
            lotId: reversal.lotId,
            direction: reversal.direction,
            quantity: reversal.quantity,
            quantityBefore: reversal.quantityBefore,
            quantityAfter: reversal.quantityAfter,
            reason: input.reason.trim(),
          },
        });
        return reversal;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function listAuthorizedStockMovements(
  pool: DbPool,
  params: ListInventoryMovementsParams
): Promise<{ items: StockMovementItem[]; pagination: InventoryPaginationMeta }> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions = ['m.lab_id = $1'];
      const values: unknown[] = [params.labId];
      let idx = 2;

      if (params.inventoryItemId) {
        conditions.push(`m.inventory_item_id = $${idx++}`);
        values.push(params.inventoryItemId);
      }
      if (params.lotId) {
        conditions.push(`m.lot_id = $${idx++}`);
        values.push(params.lotId);
      }
      if (params.experimentId) {
        conditions.push(`m.experiment_id = $${idx++}`);
        values.push(params.experimentId);
      }
      if (params.elnEntryId) {
        conditions.push(`m.eln_entry_id = $${idx++}`);
        values.push(params.elnEntryId);
      }
      if (params.movementType) {
        conditions.push(`m.movement_type = $${idx++}`);
        values.push(params.movementType);
      }

      const whereClause = conditions.join(' AND ');
      const countRes = await client.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM public.inventory_stock_movements m
         WHERE ${whereClause}`,
        values
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const rowsRes = await client.query<StockMovementRow>(
        `${STOCK_MOVEMENT_SELECT}
         WHERE ${whereClause}
         ORDER BY m.occurred_at DESC, m.created_at DESC
         LIMIT $${idx++} OFFSET $${idx}`,
        [...values, pageSize, offset]
      );

      return {
        items: rowsRes.rows.map(mapStockMovementRow),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
      };
    }
  );
}

// ============================================================================
// Alerts (Critical Stock, Expiring Soon, Expired, Depleted)
// ============================================================================

export async function getAuthorizedInventoryAlerts(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string }
): Promise<InventoryAlertsSummary> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const criticalRes = await client.query<InventoryItemRow>(
        `SELECT * FROM (${INVENTORY_ITEM_SUMMARY_SELECT}) base
         WHERE base.lab_id = $1 AND base.is_below_critical = true
         ORDER BY (base.critical_stock_level - base.total_current_quantity) DESC, base.name ASC`,
        [params.labId]
      );

      const expiringRes = await client.query<InventoryLotRow>(
        `${INVENTORY_LOT_SELECT}
         WHERE l.lab_id = $1
           AND l.status = 'active'
           AND l.current_quantity > 0
           AND l.expiration_date IS NOT NULL
           AND l.expiration_date >= CURRENT_DATE
           AND l.expiration_date <= (CURRENT_DATE + ${EXPIRING_SOON_WINDOW_DAYS} * INTERVAL '1 day')::date
         ORDER BY l.expiration_date ASC`,
        [params.labId]
      );

      const expiredRes = await client.query<InventoryLotRow>(
        `${INVENTORY_LOT_SELECT}
         WHERE l.lab_id = $1
           AND (
             l.status = 'expired'
             OR (
               l.status IN ('active', 'quarantined')
               AND l.current_quantity > 0
               AND l.expiration_date IS NOT NULL
               AND l.expiration_date < CURRENT_DATE
             )
           )
         ORDER BY l.expiration_date ASC NULLS LAST`,
        [params.labId]
      );

      const depletedRes = await client.query<InventoryLotRow>(
        `${INVENTORY_LOT_SELECT}
         WHERE l.lab_id = $1
           AND (l.status = 'depleted' OR (l.status = 'active' AND l.current_quantity = 0))
         ORDER BY l.updated_at DESC`,
        [params.labId]
      );

      return {
        expiringWindowDays: EXPIRING_SOON_WINDOW_DAYS,
        criticalItems: criticalRes.rows.map(mapInventoryItemRow),
        expiringSoonLots: expiringRes.rows.map(mapInventoryLotRow),
        expiredLots: expiredRes.rows.map(mapInventoryLotRow),
        depletedLots: depletedRes.rows.map(mapInventoryLotRow),
      };
    }
  );
}

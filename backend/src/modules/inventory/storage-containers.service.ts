import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import type { InventoryWriteActorParams } from './inventory.types.js';
import type {
  AssignStorageSlotInput,
  CreateStorageContainerInput,
  MoveStorageSlotInput,
  RemoveStorageSlotInput,
  StorageContainerDetail,
  StorageContainerSummary,
  StorageContainerType,
  StorageLabelScheme,
  StorageOccupancyByType,
  StorageOccupancyOverview,
  StorageSlotAssignmentItem,
  StorageSlotTargetType,
  UpdateStorageContainerInput,
} from './storage-containers.types.js';

const DEFAULT_CONTAINER_DIMENSIONS: Record<
  StorageContainerType,
  { rows: number; cols: number } | null
> = {
  cryo_box_81: { rows: 9, cols: 9 },
  cryo_box_100: { rows: 10, cols: 10 },
  plate_96: { rows: 8, cols: 12 },
  plate_384: { rows: 16, cols: 24 },
  rack_grid: { rows: 4, cols: 6 },
  custom: null,
};

interface StorageContainerRow {
  id: string;
  lab_id: string;
  location_id: string | null;
  location_code: string | null;
  location_name: string | null;
  code: string;
  name: string;
  container_type: StorageContainerType;
  rows: number;
  cols: number;
  occupied_slots: string | number;
  label_scheme: StorageLabelScheme;
  description: string | null;
  metadata: Record<string, unknown> | null;
  is_active: boolean;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface StorageSlotRow {
  id: string;
  lab_id: string;
  container_id: string;
  container_code: string;
  container_name: string;
  container_cols: number;
  container_label_scheme: StorageLabelScheme;
  row_index: number;
  col_index: number;
  target_type: StorageSlotTargetType;
  target_id: string;
  target_code: string | null;
  target_name: string | null;
  target_status: string | null;
  target_sub_label: string | null;
  label: string | null;
  notes: string | null;
  assigned_by: string;
  assigned_by_name: string;
  assigned_at: Date | string;
  removed_by: string | null;
  removed_by_name: string | null;
  removed_at: Date | string | null;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function assertCanWriteStorage(role: LabRole): void {
  if (role === 'viewer') {
    throw new AppError(
      403,
      'FORBIDDEN_INVENTORY_WRITE',
      'İzleyici (viewer) rolü depolama kutusu veya plaka gözü üzerinde değişiklik yapamaz.'
    );
  }
}

export function rowIndexToAlpha(rowIndex: number): string {
  let n = rowIndex;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

export function formatSlotLabel(
  rowIndex: number,
  colIndex: number,
  cols: number,
  labelScheme: StorageLabelScheme
): string {
  if (labelScheme === 'numeric') {
    return String((rowIndex - 1) * cols + colIndex);
  }
  return `${rowIndexToAlpha(rowIndex)}${colIndex}`;
}

function mapContainerRow(row: StorageContainerRow): StorageContainerSummary {
  const totalSlots = row.rows * row.cols;
  const occupiedSlots = Number(row.occupied_slots) || 0;
  const availableSlots = Math.max(0, totalSlots - occupiedSlots);
  const occupancyRate =
    totalSlots > 0 ? Math.round((occupiedSlots / totalSlots) * 1000) / 10 : 0;

  return {
    id: row.id,
    labId: row.lab_id,
    locationId: row.location_id,
    locationCode: row.location_code,
    locationName: row.location_name,
    code: row.code,
    name: row.name,
    containerType: row.container_type,
    rows: row.rows,
    cols: row.cols,
    totalSlots,
    occupiedSlots,
    availableSlots,
    occupancyRate,
    labelScheme: row.label_scheme,
    description: row.description,
    metadata: row.metadata ?? {},
    isActive: row.is_active,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSlotRow(row: StorageSlotRow): StorageSlotAssignmentItem {
  return {
    id: row.id,
    labId: row.lab_id,
    containerId: row.container_id,
    containerCode: row.container_code,
    containerName: row.container_name,
    rowIndex: row.row_index,
    colIndex: row.col_index,
    slotLabel: formatSlotLabel(
      row.row_index,
      row.col_index,
      row.container_cols,
      row.container_label_scheme
    ),
    targetType: row.target_type,
    targetId: row.target_id,
    targetCode: row.target_code,
    targetName: row.target_name,
    targetStatus: row.target_status,
    targetSubLabel: row.target_sub_label,
    label: row.label,
    notes: row.notes,
    assignedByUserId: row.assigned_by,
    assignedByName: row.assigned_by_name,
    assignedAt: toIso(row.assigned_at),
    removedByUserId: row.removed_by,
    removedByName: row.removed_by_name,
    removedAt: row.removed_at ? toIso(row.removed_at) : null,
  };
}

function buildOccupancyOverview(
  containers: StorageContainerSummary[]
): StorageOccupancyOverview {
  const byTypeMap = new Map<StorageContainerType, StorageOccupancyByType>();
  let activeContainers = 0;
  let totalSlots = 0;
  let occupiedSlots = 0;

  for (const c of containers) {
    if (c.isActive) activeContainers += 1;
    totalSlots += c.totalSlots;
    occupiedSlots += c.occupiedSlots;

    const prev = byTypeMap.get(c.containerType) ?? {
      containerType: c.containerType,
      containerCount: 0,
      totalSlots: 0,
      occupiedSlots: 0,
      availableSlots: 0,
      occupancyRate: 0,
    };
    prev.containerCount += 1;
    prev.totalSlots += c.totalSlots;
    prev.occupiedSlots += c.occupiedSlots;
    prev.availableSlots = Math.max(0, prev.totalSlots - prev.occupiedSlots);
    prev.occupancyRate =
      prev.totalSlots > 0
        ? Math.round((prev.occupiedSlots / prev.totalSlots) * 1000) / 10
        : 0;
    byTypeMap.set(c.containerType, prev);
  }

  const availableSlots = Math.max(0, totalSlots - occupiedSlots);
  const occupancyRate =
    totalSlots > 0 ? Math.round((occupiedSlots / totalSlots) * 1000) / 10 : 0;

  return {
    totalContainers: containers.length,
    activeContainers,
    totalSlots,
    occupiedSlots,
    availableSlots,
    occupancyRate,
    byContainerType: Array.from(byTypeMap.values()),
  };
}

function mapStoragePgError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  const pgErr = error as { code?: string; constraint?: string; message?: string };
  const msg = pgErr?.message ?? '';

  if (pgErr?.code === '23505') {
    if (
      pgErr.constraint === 'uq_storage_slot_assignments_active_slot' ||
      msg.includes('uq_storage_slot_assignments_active_slot')
    ) {
      throw new AppError(
        409,
        'SLOT_OCCUPIED',
        'Hedef kutu/plaka gözü zaten dolu. Lütfen boş bir göz seçin.'
      );
    }
    if (
      pgErr.constraint === 'uq_storage_containers_lab_code' ||
      pgErr.constraint === 'uq_storage_containers_lab_upper_code'
    ) {
      throw new AppError(
        409,
        'STORAGE_CONTAINER_CODE_EXISTS',
        'Bu laboratuvarda aynı depolama kutusu/plaka kodu zaten mevcut.'
      );
    }
  }

  if (msg.includes('SLOT_OUT_OF_BOUNDS')) {
    throw new AppError(
      400,
      'SLOT_OUT_OF_BOUNDS',
      'Seçilen satır veya sütun indeksi konteyner boyutlarının dışında.'
    );
  }
  if (msg.includes('STORAGE_SLOT_TARGET_NOT_FOUND')) {
    throw new AppError(
      404,
      'STORAGE_SLOT_TARGET_NOT_FOUND',
      'Yerleştirilmek istenen numune, stok lotu veya materyal kaydı aktif laboratuvarda bulunamadı.'
    );
  }
  if (msg.includes('STORAGE_CONTAINER_INACTIVE')) {
    throw new AppError(
      409,
      'STORAGE_CONTAINER_INACTIVE',
      'Pasif durumdaki konteynere yeni göz ataması yapılamaz.'
    );
  }
  if (msg.includes('CONTAINER_SHRINK_OCCUPIED_SLOTS')) {
    throw new AppError(
      409,
      'CONTAINER_SHRINK_OCCUPIED_SLOTS',
      'Dolu gözleri kapsayacak şekilde konteyner boyutları küçültülemez.'
    );
  }
  if (pgErr?.code === '23503') {
    throw new AppError(
      400,
      'INVALID_STORAGE_REFERENCE',
      'Belirtilen depolama konumu, konteyner veya hedef kayıt geçersiz.'
    );
  }

  throw error;
}

const CONTAINER_SELECT_SQL = `
  SELECT
    sc.id,
    sc.lab_id,
    sc.location_id,
    sl.location_code,
    sl.name AS location_name,
    sc.code,
    sc.name,
    sc.container_type,
    sc.rows,
    sc.cols,
    COALESCE(occ.occupied_count, 0) AS occupied_slots,
    sc.label_scheme,
    sc.description,
    sc.metadata,
    sc.is_active,
    sc.created_by_user_id,
    u.full_name AS created_by_name,
    sc.created_at,
    sc.updated_at
  FROM public.storage_containers sc
  JOIN public.users u
    ON u.id = sc.created_by_user_id
  LEFT JOIN public.storage_locations sl
    ON sl.id = sc.location_id
   AND sl.lab_id = sc.lab_id
  LEFT JOIN (
    SELECT container_id, COUNT(*)::integer AS occupied_count
    FROM public.storage_slot_assignments
    WHERE removed_at IS NULL
    GROUP BY container_id
  ) occ
    ON occ.container_id = sc.id
`;

const SLOT_SELECT_SQL = `
  SELECT
    ssa.id,
    ssa.lab_id,
    ssa.container_id,
    sc.code AS container_code,
    sc.name AS container_name,
    sc.cols AS container_cols,
    sc.label_scheme AS container_label_scheme,
    ssa.row_index,
    ssa.col_index,
    ssa.target_type,
    ssa.target_id,
    CASE
      WHEN ssa.target_type = 'sample' THEN s.sample_code
      WHEN ssa.target_type = 'inventory_lot' THEN il.lot_number
      WHEN ssa.target_type = 'plant_material_storage' THEN pm.material_code
      ELSE NULL
    END AS target_code,
    CASE
      WHEN ssa.target_type = 'sample' THEN s.name
      WHEN ssa.target_type = 'inventory_lot' THEN ii.name
      WHEN ssa.target_type = 'plant_material_storage' THEN pm.name
      ELSE NULL
    END AS target_name,
    CASE
      WHEN ssa.target_type = 'sample' THEN s.status
      WHEN ssa.target_type = 'inventory_lot' THEN il.status
      WHEN ssa.target_type = 'plant_material_storage' THEN msr.status
      ELSE NULL
    END AS target_status,
    CASE
      WHEN ssa.target_type = 'sample' THEN s.sample_type
      WHEN ssa.target_type = 'inventory_lot' THEN ii.item_code
      WHEN ssa.target_type = 'plant_material_storage' THEN msr.storage_type
      ELSE NULL
    END AS target_sub_label,
    ssa.label,
    ssa.notes,
    ssa.assigned_by,
    ua.full_name AS assigned_by_name,
    ssa.assigned_at,
    ssa.removed_by,
    ur.full_name AS removed_by_name,
    ssa.removed_at
  FROM public.storage_slot_assignments ssa
  JOIN public.storage_containers sc
    ON sc.id = ssa.container_id
   AND sc.lab_id = ssa.lab_id
  JOIN public.users ua
    ON ua.id = ssa.assigned_by
  LEFT JOIN public.users ur
    ON ur.id = ssa.removed_by
  LEFT JOIN public.samples s
    ON ssa.target_type = 'sample'
   AND s.id = ssa.target_id
   AND s.lab_id = ssa.lab_id
  LEFT JOIN public.inventory_lots il
    ON ssa.target_type = 'inventory_lot'
   AND il.id = ssa.target_id
   AND il.lab_id = ssa.lab_id
  LEFT JOIN public.inventory_items ii
    ON ii.id = il.inventory_item_id
   AND ii.lab_id = il.lab_id
  LEFT JOIN public.material_storage_records msr
    ON ssa.target_type = 'plant_material_storage'
   AND msr.id = ssa.target_id
   AND msr.lab_id = ssa.lab_id
  LEFT JOIN public.plant_materials pm
    ON pm.id = msr.material_id
   AND pm.lab_id = msr.lab_id
`;

async function fetchContainerSummaryByIdWithClient(
  client: DbClient,
  containerId: string,
  labId: string
): Promise<StorageContainerSummary> {
  const res = await client.query<StorageContainerRow>(
    `${CONTAINER_SELECT_SQL}
     WHERE sc.id = $1 AND sc.lab_id = $2
     LIMIT 1`,
    [containerId, labId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      404,
      'STORAGE_CONTAINER_NOT_FOUND',
      'Depolama kutusu veya plaka bulunamadı.'
    );
  }
  return mapContainerRow(row);
}

async function fetchSlotByIdWithClient(
  client: DbClient,
  assignmentId: string,
  labId: string
): Promise<StorageSlotAssignmentItem> {
  const res = await client.query<StorageSlotRow>(
    `${SLOT_SELECT_SQL}
     WHERE ssa.id = $1 AND ssa.lab_id = $2
     LIMIT 1`,
    [assignmentId, labId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      404,
      'STORAGE_SLOT_NOT_FOUND',
      'Depolama gözü ataması bulunamadı.'
    );
  }
  return mapSlotRow(row);
}

export async function listAuthorizedStorageContainers(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    locationId?: string | undefined;
    containerType?: StorageContainerType | undefined;
    activeOnly?: boolean | undefined;
    search?: string | undefined;
  }
): Promise<{
  items: StorageContainerSummary[];
  occupancySummary: StorageOccupancyOverview;
}> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const conditions: string[] = ['sc.lab_id = $1'];
      const values: unknown[] = [params.labId];

      if (params.locationId) {
        values.push(params.locationId);
        conditions.push(`sc.location_id = $${values.length}`);
      }
      if (params.containerType) {
        values.push(params.containerType);
        conditions.push(`sc.container_type = $${values.length}`);
      }
      if (params.activeOnly) {
        conditions.push('sc.is_active = true');
      }
      if (params.search && params.search.trim().length > 0) {
        values.push(`%${params.search.trim()}%`);
        conditions.push(
          `(sc.code ILIKE $${values.length} OR sc.name ILIKE $${values.length})`
        );
      }

      const res = await client.query<StorageContainerRow>(
        `${CONTAINER_SELECT_SQL}
         WHERE ${conditions.join(' AND ')}
         ORDER BY sc.is_active DESC, sc.name ASC, sc.code ASC`,
        values
      );

      const items = res.rows.map(mapContainerRow);
      return {
        items,
        occupancySummary: buildOccupancyOverview(items),
      };
    }
  );
}

export async function getAuthorizedStorageContainerById(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    containerId: string;
    includeHistory?: boolean | undefined;
  }
): Promise<StorageContainerDetail> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const summary = await fetchContainerSummaryByIdWithClient(
        client,
        params.containerId,
        params.labId
      );

      const activeSlotsRes = await client.query<StorageSlotRow>(
        `${SLOT_SELECT_SQL}
         WHERE ssa.container_id = $1
           AND ssa.lab_id = $2
           AND ssa.removed_at IS NULL
         ORDER BY ssa.row_index ASC, ssa.col_index ASC`,
        [params.containerId, params.labId]
      );

      const detail: StorageContainerDetail = {
        ...summary,
        slots: activeSlotsRes.rows.map(mapSlotRow),
      };

      if (params.includeHistory) {
        const historyRes = await client.query<StorageSlotRow>(
          `${SLOT_SELECT_SQL}
           WHERE ssa.container_id = $1
             AND ssa.lab_id = $2
             AND ssa.removed_at IS NOT NULL
           ORDER BY ssa.removed_at DESC
           LIMIT 100`,
          [params.containerId, params.labId]
        );
        detail.history = historyRes.rows.map(mapSlotRow);
      }

      return detail;
    }
  );
}

export async function createAuthorizedStorageContainer(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  input: CreateStorageContainerInput
): Promise<StorageContainerSummary> {
  assertCanWriteStorage(actor.role);

  const preset = DEFAULT_CONTAINER_DIMENSIONS[input.containerType];
  const rows = input.rows ?? preset?.rows;
  const cols = input.cols ?? preset?.cols;

  if (!rows || !cols || rows < 1 || rows > 32 || cols < 1 || cols > 32) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Konteyner satır ve sütun sayıları 1 ile 32 arasında belirtilmelidir.'
    );
  }

  const normalizedCode = input.code.trim().toUpperCase();
  const normalizedName = input.name.trim();
  const labelScheme: StorageLabelScheme = input.labelScheme ?? 'alpha_numeric';

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: actor.sessionTokenHash,
        userId: actor.userId,
        labId: actor.labId,
      },
      async (client) => {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.storage_containers (
             lab_id,
             location_id,
             code,
             name,
             container_type,
             rows,
             cols,
             label_scheme,
             description,
             metadata,
             created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
           RETURNING id`,
          [
            actor.labId,
            input.locationId ?? null,
            normalizedCode,
            normalizedName,
            input.containerType,
            rows,
            cols,
            labelScheme,
            input.description?.trim() || null,
            JSON.stringify(input.metadata ?? {}),
            actor.userId,
          ]
        );

        const created = await fetchContainerSummaryByIdWithClient(
          client,
          insertRes.rows[0]!.id,
          actor.labId
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'storage_container.created',
          entityType: 'storage_container',
          entityId: created.id,
          ipAddress: actor.ipAddress,
          metadata: {
            code: created.code,
            name: created.name,
            containerType: created.containerType,
            rows: created.rows,
            cols: created.cols,
            locationId: created.locationId,
          },
        });

        return created;
      }
    );
  } catch (err) {
    mapStoragePgError(err);
  }
}

export async function updateAuthorizedStorageContainer(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  containerId: string,
  input: UpdateStorageContainerInput
): Promise<StorageContainerSummary> {
  assertCanWriteStorage(actor.role);

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: actor.sessionTokenHash,
        userId: actor.userId,
        labId: actor.labId,
      },
      async (client) => {
        const existingRes = await client.query<{
          id: string;
          location_id: string | null;
          name: string;
          rows: number;
          cols: number;
          label_scheme: StorageLabelScheme;
          description: string | null;
          metadata: Record<string, unknown>;
          is_active: boolean;
        }>(
          `SELECT id, location_id, name, rows, cols, label_scheme, description, metadata, is_active
           FROM public.storage_containers
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [containerId, actor.labId]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(
            404,
            'STORAGE_CONTAINER_NOT_FOUND',
            'Depolama kutusu veya plaka bulunamadı.'
          );
        }

        const nextLocationId =
          input.locationId !== undefined ? input.locationId : existing.location_id;
        const nextName =
          input.name !== undefined ? input.name.trim() : existing.name;
        const nextRows = input.rows !== undefined ? input.rows : existing.rows;
        const nextCols = input.cols !== undefined ? input.cols : existing.cols;
        const nextLabelScheme =
          input.labelScheme !== undefined ? input.labelScheme : existing.label_scheme;
        const nextDescription =
          input.description !== undefined
            ? input.description?.trim() || null
            : existing.description;
        const nextMetadata =
          input.metadata !== undefined ? input.metadata : existing.metadata;
        const nextIsActive =
          input.isActive !== undefined ? input.isActive : existing.is_active;

        await client.query(
          `UPDATE public.storage_containers
           SET location_id = $1,
               name = $2,
               rows = $3,
               cols = $4,
               label_scheme = $5,
               description = $6,
               metadata = $7::jsonb,
               is_active = $8
           WHERE id = $9 AND lab_id = $10`,
          [
            nextLocationId,
            nextName,
            nextRows,
            nextCols,
            nextLabelScheme,
            nextDescription,
            JSON.stringify(nextMetadata ?? {}),
            nextIsActive,
            containerId,
            actor.labId,
          ]
        );

        const updated = await fetchContainerSummaryByIdWithClient(
          client,
          containerId,
          actor.labId
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'storage_container.updated',
          entityType: 'storage_container',
          entityId: updated.id,
          ipAddress: actor.ipAddress,
          metadata: {
            code: updated.code,
            name: updated.name,
            rows: updated.rows,
            cols: updated.cols,
            locationId: updated.locationId,
            isActive: updated.isActive,
          },
        });

        return updated;
      }
    );
  } catch (err) {
    mapStoragePgError(err);
  }
}

export async function assignAuthorizedStorageSlot(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  containerId: string,
  input: AssignStorageSlotInput
): Promise<StorageSlotAssignmentItem> {
  assertCanWriteStorage(actor.role);

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: actor.sessionTokenHash,
        userId: actor.userId,
        labId: actor.labId,
      },
      async (client) => {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.storage_slot_assignments (
             lab_id,
             container_id,
             row_index,
             col_index,
             target_type,
             target_id,
             label,
             notes,
             assigned_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id`,
          [
            actor.labId,
            containerId,
            input.rowIndex,
            input.colIndex,
            input.targetType,
            input.targetId,
            input.label?.trim() || null,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );

        const slot = await fetchSlotByIdWithClient(
          client,
          insertRes.rows[0]!.id,
          actor.labId
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'storage_slot.assigned',
          entityType: 'storage_slot_assignment',
          entityId: slot.id,
          ipAddress: actor.ipAddress,
          metadata: {
            containerId: slot.containerId,
            containerCode: slot.containerCode,
            slotLabel: slot.slotLabel,
            rowIndex: slot.rowIndex,
            colIndex: slot.colIndex,
            targetType: slot.targetType,
            targetId: slot.targetId,
          },
        });

        return slot;
      }
    );
  } catch (err) {
    mapStoragePgError(err);
  }
}

export async function moveAuthorizedStorageSlot(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  containerId: string,
  assignmentId: string,
  input: MoveStorageSlotInput
): Promise<{
  previousAssignment: StorageSlotAssignmentItem;
  newAssignment: StorageSlotAssignmentItem;
}> {
  assertCanWriteStorage(actor.role);

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: actor.sessionTokenHash,
        userId: actor.userId,
        labId: actor.labId,
      },
      async (client) => {
        const currentRes = await client.query<{
          id: string;
          container_id: string;
          row_index: number;
          col_index: number;
          target_type: StorageSlotTargetType;
          target_id: string;
          label: string | null;
          notes: string | null;
          removed_at: Date | null;
        }>(
          `SELECT id, container_id, row_index, col_index, target_type, target_id, label, notes, removed_at
           FROM public.storage_slot_assignments
           WHERE id = $1 AND container_id = $2 AND lab_id = $3
           FOR UPDATE`,
          [assignmentId, containerId, actor.labId]
        );
        const current = currentRes.rows[0];
        if (!current) {
          throw new AppError(
            404,
            'STORAGE_SLOT_NOT_FOUND',
            'Taşınacak göz ataması bulunamadı.'
          );
        }
        if (current.removed_at !== null) {
          throw new AppError(
            409,
            'STORAGE_SLOT_ALREADY_REMOVED',
            'Boşaltılmış bir göz ataması taşınamaz.'
          );
        }

        const nextContainerId = input.targetContainerId ?? current.container_id;
        if (
          nextContainerId === current.container_id &&
          input.toRowIndex === current.row_index &&
          input.toColIndex === current.col_index
        ) {
          throw new AppError(
            400,
            'SLOT_MOVE_NOOP',
            'Hedef göz mevcut konumla aynı.'
          );
        }

        await client.query(
          `UPDATE public.storage_slot_assignments
           SET removed_at = pg_catalog.clock_timestamp(),
               removed_by = $1
           WHERE id = $2 AND lab_id = $3`,
          [actor.userId, current.id, actor.labId]
        );

        const nextNotes =
          input.notes !== undefined ? input.notes?.trim() || null : current.notes;

        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.storage_slot_assignments (
             lab_id,
             container_id,
             row_index,
             col_index,
             target_type,
             target_id,
             label,
             notes,
             assigned_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id`,
          [
            actor.labId,
            nextContainerId,
            input.toRowIndex,
            input.toColIndex,
            current.target_type,
            current.target_id,
            current.label,
            nextNotes,
            actor.userId,
          ]
        );

        const previousAssignment = await fetchSlotByIdWithClient(
          client,
          current.id,
          actor.labId
        );
        const newAssignment = await fetchSlotByIdWithClient(
          client,
          insertRes.rows[0]!.id,
          actor.labId
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'storage_slot.moved',
          entityType: 'storage_slot_assignment',
          entityId: newAssignment.id,
          ipAddress: actor.ipAddress,
          metadata: {
            previousAssignmentId: previousAssignment.id,
            fromContainerId: previousAssignment.containerId,
            fromSlotLabel: previousAssignment.slotLabel,
            toContainerId: newAssignment.containerId,
            toSlotLabel: newAssignment.slotLabel,
            targetType: newAssignment.targetType,
            targetId: newAssignment.targetId,
          },
        });

        return { previousAssignment, newAssignment };
      }
    );
  } catch (err) {
    mapStoragePgError(err);
  }
}

export async function removeAuthorizedStorageSlot(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  containerId: string,
  assignmentId: string,
  input?: RemoveStorageSlotInput
): Promise<StorageSlotAssignmentItem> {
  assertCanWriteStorage(actor.role);

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: actor.sessionTokenHash,
        userId: actor.userId,
        labId: actor.labId,
      },
      async (client) => {
        const existingRes = await client.query<{
          id: string;
          removed_at: Date | null;
          notes: string | null;
        }>(
          `SELECT id, removed_at, notes
           FROM public.storage_slot_assignments
           WHERE id = $1 AND container_id = $2 AND lab_id = $3
           FOR UPDATE`,
          [assignmentId, containerId, actor.labId]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(
            404,
            'STORAGE_SLOT_NOT_FOUND',
            'Boşaltılacak göz ataması bulunamadı.'
          );
        }
        if (existing.removed_at !== null) {
          throw new AppError(
            409,
            'STORAGE_SLOT_ALREADY_REMOVED',
            'Bu göz ataması zaten boşaltılmış.'
          );
        }

        const nextNotes =
          input?.notes !== undefined ? input.notes?.trim() || null : existing.notes;

        await client.query(
          `UPDATE public.storage_slot_assignments
           SET removed_at = pg_catalog.clock_timestamp(),
               removed_by = $1,
               notes = $2
           WHERE id = $3 AND lab_id = $4`,
          [actor.userId, nextNotes, assignmentId, actor.labId]
        );

        const removed = await fetchSlotByIdWithClient(
          client,
          assignmentId,
          actor.labId
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'storage_slot.removed',
          entityType: 'storage_slot_assignment',
          entityId: removed.id,
          ipAddress: actor.ipAddress,
          metadata: {
            containerId: removed.containerId,
            containerCode: removed.containerCode,
            slotLabel: removed.slotLabel,
            targetType: removed.targetType,
            targetId: removed.targetId,
          },
        });

        return removed;
      }
    );
  } catch (err) {
    mapStoragePgError(err);
  }
}

/**
 * Internal transactional helper used by sample aliquoting & pooling to place
 * newly created samples into the next available slots of a storage container.
 */
export async function assignTargetsToNextAvailableSlotsWithClient(
  client: DbClient,
  params: {
    labId: string;
    userId: string;
    containerId: string;
    targets: Array<{
      targetType: StorageSlotTargetType;
      targetId: string;
      label?: string | null;
      notes?: string | null;
    }>;
    startRowIndex?: number | undefined;
    startColIndex?: number | undefined;
    fillOrder?: 'row_major' | 'col_major' | undefined;
  }
): Promise<{
  containerCode: string;
  containerName: string;
  placements: StorageSlotAssignmentItem[];
}> {
  if (params.targets.length === 0) {
    return { containerCode: '', containerName: '', placements: [] };
  }

  const containerRes = await client.query<{
    id: string;
    code: string;
    name: string;
    rows: number;
    cols: number;
    label_scheme: StorageLabelScheme;
    is_active: boolean;
  }>(
    `SELECT id, code, name, rows, cols, label_scheme, is_active
     FROM public.storage_containers
     WHERE id = $1 AND lab_id = $2
     FOR UPDATE`,
    [params.containerId, params.labId]
  );

  const container = containerRes.rows[0];
  if (!container) {
    throw new AppError(
      404,
      'STORAGE_CONTAINER_NOT_FOUND',
      'Otomatik yerleştirme için seçilen depolama kutusu/plaka bulunamadı.'
    );
  }
  if (!container.is_active) {
    throw new AppError(
      409,
      'STORAGE_CONTAINER_INACTIVE',
      'Pasif durumdaki konteynere otomatik yerleştirme yapılamaz.'
    );
  }

  const occupiedRes = await client.query<{ row_index: number; col_index: number }>(
    `SELECT row_index, col_index
     FROM public.storage_slot_assignments
     WHERE container_id = $1 AND lab_id = $2 AND removed_at IS NULL`,
    [container.id, params.labId]
  );
  const occupiedSet = new Set<string>(
    occupiedRes.rows.map((r) => `${r.row_index}:${r.col_index}`)
  );

  const startRow = params.startRowIndex ?? 1;
  const startCol = params.startColIndex ?? 1;
  if (
    startRow < 1 ||
    startRow > container.rows ||
    startCol < 1 ||
    startCol > container.cols
  ) {
    throw new AppError(
      400,
      'SLOT_OUT_OF_BOUNDS',
      'Başlangıç gözü konteyner boyutlarının dışında.'
    );
  }

  const orderedCandidates: Array<{ row: number; col: number }> = [];
  if (params.fillOrder === 'col_major') {
    for (let c = 1; c <= container.cols; c++) {
      for (let r = 1; r <= container.rows; r++) {
        if (c < startCol || (c === startCol && r < startRow)) continue;
        if (!occupiedSet.has(`${r}:${c}`)) {
          orderedCandidates.push({ row: r, col: c });
        }
      }
    }
  } else {
    for (let r = 1; r <= container.rows; r++) {
      for (let c = 1; c <= container.cols; c++) {
        if (r < startRow || (r === startRow && c < startCol)) continue;
        if (!occupiedSet.has(`${r}:${c}`)) {
          orderedCandidates.push({ row: r, col: c });
        }
      }
    }
  }

  if (orderedCandidates.length < params.targets.length) {
    throw new AppError(
      409,
      'INSUFFICIENT_CONTAINER_SLOTS',
      `Seçilen konteynerde (${container.code}) yeterli boş göz bulunmuyor (gerekli: ${params.targets.length}, uygun: ${orderedCandidates.length}).`
    );
  }

  const placements: StorageSlotAssignmentItem[] = [];
  for (let i = 0; i < params.targets.length; i++) {
    const target = params.targets[i]!;
    const coord = orderedCandidates[i]!;
    try {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.storage_slot_assignments (
           lab_id,
           container_id,
           row_index,
           col_index,
           target_type,
           target_id,
           label,
           notes,
           assigned_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          params.labId,
          container.id,
          coord.row,
          coord.col,
          target.targetType,
          target.targetId,
          target.label ?? null,
          target.notes ?? null,
          params.userId,
        ]
      );
      const placement = await fetchSlotByIdWithClient(
        client,
        ins.rows[0]!.id,
        params.labId
      );
      placements.push(placement);
    } catch (err) {
      mapStoragePgError(err);
    }
  }

  return {
    containerCode: container.code,
    containerName: container.name,
    placements,
  };
}

export async function deleteAuthorizedStorageContainer(
  pool: DbPool,
  actor: InventoryWriteActorParams,
  containerId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_STORAGE_CONTAINER_DELETE',
      'Depolama konteynerini kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existingRes = await client.query<{
          id: string;
          code: string;
          name: string;
          is_active: boolean;
        }>(
          `SELECT id, code, name, is_active
           FROM public.storage_containers
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [containerId, actor.labId]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(
            404,
            'STORAGE_CONTAINER_NOT_FOUND',
            'Silinecek depolama kutusu veya plaka bulunamadı.'
          );
        }

        const depRes = await client.query<{
          occupied_slots: number;
          historical_slots: number;
        }>(
          `SELECT
             COUNT(*) FILTER (WHERE removed_at IS NULL)::int AS occupied_slots,
             COUNT(*) FILTER (WHERE removed_at IS NOT NULL)::int AS historical_slots
           FROM public.storage_slot_assignments
           WHERE container_id = $1 AND lab_id = $2`,
          [containerId, actor.labId]
        );
        const c = depRes.rows[0] ?? { occupied_slots: 0, historical_slots: 0 };
        const dependencies: Record<string, number> = {};
        if (c.occupied_slots > 0) dependencies.occupiedSlots = c.occupied_slots;

        if (c.occupied_slots > 0 && !options?.force) {
          throw new AppError(
            409,
            'STORAGE_CONTAINER_HAS_OCCUPIED_SLOTS',
            `Bu konteynerde halen yerleştirilmiş ${c.occupied_slots} aktif numune/lot gözü bulunuyor. Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayarak numuneleri güvenle ayırıp konteyneri silebilir veya konteyneri pasife alabilirsiniz.`,
            {
              totalDependencies: c.occupied_slots,
              dependencies,
              canForceDelete: true,
              canArchive: existing.is_active,
            }
          );
        }

        await client.query(
          `DELETE FROM public.storage_slot_assignments
           WHERE container_id = $1 AND lab_id = $2`,
          [containerId, actor.labId]
        );

        await client.query(
          `DELETE FROM public.storage_containers
           WHERE id = $1 AND lab_id = $2`,
          [containerId, actor.labId]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.storage_container.deleted',
          entityType: 'storage_container',
          entityId: existing.id,
          ipAddress: actor.ipAddress,
          metadata: {
            code: existing.code,
            name: existing.name,
            force: Boolean(options?.force),
            detachedOccupiedSlots: c.occupied_slots,
            cleanedHistoricalSlots: c.historical_slots,
          },
        });

        return {
          deletedId: existing.id,
          code: existing.code,
          cleanedDependencies: dependencies,
        };
      }
    );
  } catch (error) {
    mapStoragePgError(error);
  }
}

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  archiveAuthorizedInventoryItem,
  createAuthorizedInventoryItem,
  createAuthorizedInventoryLot,
  createAuthorizedStorageLocation,
  deleteAuthorizedInventoryItem,
  getAuthorizedInventoryAlerts,
  getAuthorizedInventoryItemById,
  getAuthorizedInventoryLotById,
  listAuthorizedInventoryItems,
  listAuthorizedStockMovements,
  listAuthorizedStorageLocations,
  moveAuthorizedLotLocation,
  recordAuthorizedStockMovement,
  reverseAuthorizedStockMovement,
  updateAuthorizedInventoryItem,
  updateAuthorizedLotStatus,
  updateAuthorizedStorageLocation,
} from './inventory.service.js';
import {
  assignAuthorizedStorageSlot,
  createAuthorizedStorageContainer,
  deleteAuthorizedStorageContainer,
  getAuthorizedStorageContainerById,
  listAuthorizedStorageContainers,
  moveAuthorizedStorageSlot,
  removeAuthorizedStorageSlot,
  updateAuthorizedStorageContainer,
} from './storage-containers.service.js';

const UuidParamSchema = z.object({
  id: z.string().uuid('Geçerli bir UUID kimliği belirtilmelidir.'),
});

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG formatında olmalıdır.');

const StorageLocationTypeSchema = z.enum([
  'room',
  'cabinet',
  'shelf',
  'drawer',
  'refrigerator',
  'freezer',
  'other',
]);

const MaterialTypeSchema = z.enum([
  'chemical',
  'consumable',
  'media_component',
  'biological_material',
  'lab_ware',
  'other',
]);

const ItemStatusSchema = z.enum(['active', 'archived']);
const LotStatusSchema = z.enum(['active', 'quarantined', 'depleted', 'expired', 'archived']);
const MovementTypeSchema = z.enum([
  'initial_stock',
  'purchase_receipt',
  'lab_use',
  'experiment_use',
  'eln_use',
  'return_in',
  'loss_waste',
  'disposal',
  'count_adjustment',
  'transfer_out',
  'transfer_in',
  'reversal',
]);

const CreateStorageLocationSchema = z.object({
  parentLocationId: z.string().uuid().nullable().optional(),
  locationCode: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  locationType: StorageLocationTypeSchema,
  temperatureCondition: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  isActive: z.boolean().optional(),
});

const UpdateStorageLocationSchema = z.object({
  parentLocationId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  locationType: StorageLocationTypeSchema.optional(),
  temperatureCondition: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  isActive: z.boolean().optional(),
});

const ListItemsQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  category: z.string().trim().max(120).optional(),
  materialType: MaterialTypeSchema.optional(),
  status: ItemStatusSchema.optional(),
  criticalOnly: z.enum(['true', 'false']).optional(),
  expiringSoonOnly: z.enum(['true', 'false']).optional(),
  depletedOnly: z.enum(['true', 'false']).optional(),
  sortBy: z.enum(['name', 'itemCode', 'totalQuantity', 'createdAt']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const CreateInventoryItemSchema = z.object({
  itemCode: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(240),
  category: z.string().trim().min(1).max(120),
  materialType: MaterialTypeSchema,
  manufacturer: z.string().trim().max(180).nullable().optional(),
  supplier: z.string().trim().max(180).nullable().optional(),
  catalogNumber: z.string().trim().max(120).nullable().optional(),
  casNumber: z.string().trim().max(64).nullable().optional(),
  molecularFormula: z.string().trim().max(120).nullable().optional(),
  molecularWeight: z.string().trim().max(64).nullable().optional(),
  purityOrConcentration: z.string().trim().max(120).nullable().optional(),
  baseUnit: z.string().trim().min(1).max(40),
  criticalStockLevel: z.coerce.number().min(0).max(1_000_000_000).optional(),
  storageConditions: z.string().trim().max(240).nullable().optional(),
  hazardInfo: z.string().trim().max(4000).nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
});

const UpdateInventoryItemSchema = CreateInventoryItemSchema.omit({ itemCode: true }).partial();

const CreateInventoryLotSchema = z.object({
  inventoryItemId: z.string().uuid(),
  lotNumber: z.string().trim().min(1).max(120),
  manufacturer: z.string().trim().max(180).nullable().optional(),
  supplier: z.string().trim().max(180).nullable().optional(),
  purchaseDate: IsoDateSchema.nullable().optional(),
  receivedDate: IsoDateSchema.nullable().optional(),
  expirationDate: IsoDateSchema.nullable().optional(),
  openedDate: IsoDateSchema.nullable().optional(),
  initialQuantity: z.coerce.number().min(0).max(1_000_000_000),
  unit: z.string().trim().min(1).max(40).optional(),
  purityOrConcentration: z.string().trim().max(120).nullable().optional(),
  storageLocationId: z.string().uuid().nullable().optional(),
  status: LotStatusSchema.optional(),
  documentReference: z.string().trim().max(240).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const MoveLotLocationSchema = z.object({
  toLocationId: z.string().uuid().nullable(),
  reason: z.string().trim().max(1000).nullable().optional(),
});

const UpdateLotStatusSchema = z.object({
  status: LotStatusSchema,
  openedDate: IsoDateSchema.nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const ListMovementsQuerySchema = z.object({
  inventoryItemId: z.string().uuid().optional(),
  lotId: z.string().uuid().optional(),
  experimentId: z.string().uuid().optional(),
  elnEntryId: z.string().uuid().optional(),
  movementType: MovementTypeSchema.optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const RecordStockMovementSchema = z.object({
  inventoryItemId: z.string().uuid(),
  lotId: z.string().uuid(),
  movementType: MovementTypeSchema,
  direction: z.union([z.literal(1), z.literal(-1)]).optional(),
  quantity: z.coerce.number().positive('Miktar sıfırdan büyük olmalıdır.').max(1_000_000_000),
  unit: z.string().trim().min(1).max(40),
  occurredAt: z.string().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  transferPeerLabId: z.string().uuid().nullable().optional(),
});

const ReverseStockMovementSchema = z.object({
  reason: z.string().trim().min(1, 'Ters kayıt gerekçesi zorunludur.').max(1000),
});

const ContainerTypeSchema = z.enum([
  'cryo_box_81',
  'cryo_box_100',
  'plate_96',
  'plate_384',
  'rack_grid',
  'custom',
]);

const LabelSchemeSchema = z.enum(['alpha_numeric', 'numeric']);

const SlotTargetTypeSchema = z.enum([
  'sample',
  'inventory_lot',
  'plant_material_storage',
]);

const ListContainersQuerySchema = z.object({
  locationId: z.string().uuid().optional(),
  containerType: ContainerTypeSchema.optional(),
  activeOnly: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(200).optional(),
});

const CreateContainerSchema = z.object({
  locationId: z.string().uuid().nullable().optional(),
  code: z.string().trim().min(2).max(64),
  name: z.string().trim().min(2).max(200),
  containerType: ContainerTypeSchema,
  rows: z.coerce.number().int().min(1).max(32).optional(),
  cols: z.coerce.number().int().min(1).max(32).optional(),
  labelScheme: LabelSchemeSchema.optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const UpdateContainerSchema = z.object({
  locationId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2).max(200).optional(),
  rows: z.coerce.number().int().min(1).max(32).optional(),
  cols: z.coerce.number().int().min(1).max(32).optional(),
  labelScheme: LabelSchemeSchema.optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});

const AssignSlotSchema = z.object({
  rowIndex: z.coerce.number().int().min(1).max(32),
  colIndex: z.coerce.number().int().min(1).max(32),
  targetType: SlotTargetTypeSchema,
  targetId: z.string().uuid('Geçerli bir hedef UUID belirtilmelidir.'),
  label: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const SlotParamsSchema = z.object({
  id: z.string().uuid('Geçerli bir konteyner UUID belirtilmelidir.'),
  assignmentId: z.string().uuid('Geçerli bir göz ataması UUID belirtilmelidir.'),
});

const MoveSlotSchema = z.object({
  targetContainerId: z.string().uuid().nullable().optional(),
  toRowIndex: z.coerce.number().int().min(1).max(32),
  toColIndex: z.coerce.number().int().min(1).max(32),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const RemoveSlotSchema = z
  .object({
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .optional();

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Geçersiz istek verisi.'
    );
  }
  return parsed.data;
}

export async function registerInventoryRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  // Storage Locations
  app.get('/inventory/locations', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const activeOnly = (request.query as { activeOnly?: string })?.activeOnly === 'true';
    const items = await listAuthorizedStorageLocations(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      activeOnly,
    });
    return { lab: auth.activeLab, items };
  });

  app.post('/inventory/locations', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateStorageLocationSchema, request.body);
    const location = await createAuthorizedStorageLocation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      {
        parentLocationId: body.parentLocationId ?? null,
        locationCode: body.locationCode,
        name: body.name,
        locationType: body.locationType,
        temperatureCondition: body.temperatureCondition ?? null,
        description: body.description ?? null,
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      }
    );
    return reply.status(201).send({ location });
  });

  app.patch('/inventory/locations/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateStorageLocationSchema, request.body);
    const location = await updateAuthorizedStorageLocation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      {
        ...(body.parentLocationId !== undefined ? { parentLocationId: body.parentLocationId } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.locationType !== undefined ? { locationType: body.locationType } : {}),
        ...(body.temperatureCondition !== undefined
          ? { temperatureCondition: body.temperatureCondition }
          : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      }
    );
    return { location };
  });

  // Alerts
  app.get('/inventory/alerts', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const alerts = await getAuthorizedInventoryAlerts(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
    });
    return { lab: auth.activeLab, ...alerts };
  });

  // Inventory Items
  app.get('/inventory/items', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const query = parseOrThrow(ListItemsQuerySchema, request.query);
    const result = await listAuthorizedInventoryItems(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...(query.search !== undefined ? { search: query.search } : {}),
      ...(query.category !== undefined ? { category: query.category } : {}),
      ...(query.materialType !== undefined ? { materialType: query.materialType } : {}),
      ...(query.status !== undefined ? { status: query.status } : {}),
      criticalOnly: query.criticalOnly === 'true',
      expiringSoonOnly: query.expiringSoonOnly === 'true',
      depletedOnly: query.depletedOnly === 'true',
      ...(query.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
      ...(query.page !== undefined ? { page: query.page } : {}),
      ...(query.pageSize !== undefined ? { pageSize: query.pageSize } : {}),
    });
    return { lab: auth.activeLab, ...result };
  });

  app.post('/inventory/items', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateInventoryItemSchema, request.body);
    const item = await createAuthorizedInventoryItem(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      {
        itemCode: body.itemCode,
        name: body.name,
        category: body.category,
        materialType: body.materialType,
        manufacturer: body.manufacturer ?? null,
        supplier: body.supplier ?? null,
        catalogNumber: body.catalogNumber ?? null,
        casNumber: body.casNumber ?? null,
        molecularFormula: body.molecularFormula ?? null,
        molecularWeight: body.molecularWeight ?? null,
        purityOrConcentration: body.purityOrConcentration ?? null,
        baseUnit: body.baseUnit,
        ...(body.criticalStockLevel !== undefined
          ? { criticalStockLevel: body.criticalStockLevel }
          : {}),
        storageConditions: body.storageConditions ?? null,
        hazardInfo: body.hazardInfo ?? null,
        description: body.description ?? null,
      }
    );
    return reply.status(201).send({ item });
  });

  app.get('/inventory/items/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const item = await getAuthorizedInventoryItemById(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      itemId: id,
    });
    return { item };
  });

  app.patch('/inventory/items/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateInventoryItemSchema, request.body);
    const item = await updateAuthorizedInventoryItem(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.category !== undefined ? { category: body.category } : {}),
        ...(body.materialType !== undefined ? { materialType: body.materialType } : {}),
        ...(body.manufacturer !== undefined ? { manufacturer: body.manufacturer } : {}),
        ...(body.supplier !== undefined ? { supplier: body.supplier } : {}),
        ...(body.catalogNumber !== undefined ? { catalogNumber: body.catalogNumber } : {}),
        ...(body.casNumber !== undefined ? { casNumber: body.casNumber } : {}),
        ...(body.molecularFormula !== undefined ? { molecularFormula: body.molecularFormula } : {}),
        ...(body.molecularWeight !== undefined ? { molecularWeight: body.molecularWeight } : {}),
        ...(body.purityOrConcentration !== undefined
          ? { purityOrConcentration: body.purityOrConcentration }
          : {}),
        ...(body.baseUnit !== undefined ? { baseUnit: body.baseUnit } : {}),
        ...(body.criticalStockLevel !== undefined
          ? { criticalStockLevel: body.criticalStockLevel }
          : {}),
        ...(body.storageConditions !== undefined
          ? { storageConditions: body.storageConditions }
          : {}),
        ...(body.hazardInfo !== undefined ? { hazardInfo: body.hazardInfo } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
      }
    );
    return { item };
  });

  app.post('/inventory/items/:id/archive', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const item = await archiveAuthorizedInventoryItem(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id
    );
    return { item };
  });

  app.delete('/inventory/items/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    return deleteAuthorizedInventoryItem(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id
    );
  });

  // Lots
  app.post('/inventory/lots', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateInventoryLotSchema, request.body);
    const lot = await createAuthorizedInventoryLot(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      {
        inventoryItemId: body.inventoryItemId,
        lotNumber: body.lotNumber,
        manufacturer: body.manufacturer ?? null,
        supplier: body.supplier ?? null,
        purchaseDate: body.purchaseDate ?? null,
        receivedDate: body.receivedDate ?? null,
        expirationDate: body.expirationDate ?? null,
        openedDate: body.openedDate ?? null,
        initialQuantity: body.initialQuantity,
        ...(body.unit !== undefined ? { unit: body.unit } : {}),
        purityOrConcentration: body.purityOrConcentration ?? null,
        storageLocationId: body.storageLocationId ?? null,
        ...(body.status !== undefined ? { status: body.status } : {}),
        documentReference: body.documentReference ?? null,
        notes: body.notes ?? null,
      }
    );
    return reply.status(201).send({ lot });
  });

  app.get('/inventory/lots/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const lot = await getAuthorizedInventoryLotById(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      lotId: id,
    });
    return { lot };
  });

  app.post('/inventory/lots/:id/move', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(MoveLotLocationSchema, request.body);
    const lot = await moveAuthorizedLotLocation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      {
        toLocationId: body.toLocationId,
        reason: body.reason ?? null,
      }
    );
    return { lot };
  });

  app.patch('/inventory/lots/:id/status', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateLotStatusSchema, request.body);
    const lot = await updateAuthorizedLotStatus(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      {
        status: body.status,
        ...(body.openedDate !== undefined ? { openedDate: body.openedDate } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
      }
    );
    return { lot };
  });

  // Stock Movements
  app.get('/inventory/movements', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const query = parseOrThrow(ListMovementsQuerySchema, request.query);
    const result = await listAuthorizedStockMovements(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...(query.inventoryItemId !== undefined ? { inventoryItemId: query.inventoryItemId } : {}),
      ...(query.lotId !== undefined ? { lotId: query.lotId } : {}),
      ...(query.experimentId !== undefined ? { experimentId: query.experimentId } : {}),
      ...(query.elnEntryId !== undefined ? { elnEntryId: query.elnEntryId } : {}),
      ...(query.movementType !== undefined ? { movementType: query.movementType } : {}),
      ...(query.page !== undefined ? { page: query.page } : {}),
      ...(query.pageSize !== undefined ? { pageSize: query.pageSize } : {}),
    });
    return { lab: auth.activeLab, ...result };
  });

  app.post('/inventory/movements', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(RecordStockMovementSchema, request.body);
    const movement = await recordAuthorizedStockMovement(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      {
        inventoryItemId: body.inventoryItemId,
        lotId: body.lotId,
        movementType: body.movementType,
        ...(body.direction !== undefined ? { direction: body.direction } : {}),
        quantity: body.quantity,
        unit: body.unit,
        ...(body.occurredAt !== undefined ? { occurredAt: body.occurredAt } : {}),
        notes: body.notes ?? null,
        projectId: body.projectId ?? null,
        experimentId: body.experimentId ?? null,
        elnEntryId: body.elnEntryId ?? null,
        transferPeerLabId: body.transferPeerLabId ?? null,
      }
    );
    return reply.status(201).send({ movement });
  });

  app.post('/inventory/movements/:id/reverse', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(ReverseStockMovementSchema, request.body);
    const movement = await reverseAuthorizedStockMovement(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      { reason: body.reason }
    );
    return reply.status(201).send({ movement });
  });

  // Storage Containers & Visual Plate Maps
  app.get('/inventory/containers', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const query = parseOrThrow(ListContainersQuerySchema, request.query);
    const result = await listAuthorizedStorageContainers(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      locationId: query.locationId,
      containerType: query.containerType,
      activeOnly: query.activeOnly === 'true',
      search: query.search,
    });
    return { lab: auth.activeLab, ...result };
  });

  app.get('/inventory/containers/occupancy', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const query = parseOrThrow(ListContainersQuerySchema, request.query);
    const result = await listAuthorizedStorageContainers(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      locationId: query.locationId,
      containerType: query.containerType,
      activeOnly: query.activeOnly === 'true',
      search: query.search,
    });
    return {
      lab: auth.activeLab,
      summary: result.occupancySummary,
      containers: result.items,
    };
  });

  app.get('/inventory/containers/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const includeHistory = (request.query as { includeHistory?: string })?.includeHistory === 'true';
    const container = await getAuthorizedStorageContainerById(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      containerId: id,
      includeHistory,
    });
    return { container };
  });

  app.post('/inventory/containers', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateContainerSchema, request.body);
    const container = await createAuthorizedStorageContainer(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      {
        locationId: body.locationId ?? null,
        code: body.code,
        name: body.name,
        containerType: body.containerType,
        ...(body.rows !== undefined ? { rows: body.rows } : {}),
        ...(body.cols !== undefined ? { cols: body.cols } : {}),
        ...(body.labelScheme !== undefined ? { labelScheme: body.labelScheme } : {}),
        description: body.description ?? null,
        ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
      }
    );
    return reply.status(201).send({ container });
  });

  app.patch('/inventory/containers/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateContainerSchema, request.body);
    const container = await updateAuthorizedStorageContainer(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      {
        ...(body.locationId !== undefined ? { locationId: body.locationId } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.rows !== undefined ? { rows: body.rows } : {}),
        ...(body.cols !== undefined ? { cols: body.cols } : {}),
        ...(body.labelScheme !== undefined ? { labelScheme: body.labelScheme } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      }
    );
    return { container };
  });

  app.post('/inventory/containers/:id/slots', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(AssignSlotSchema, request.body);
    const slot = await assignAuthorizedStorageSlot(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      {
        rowIndex: body.rowIndex,
        colIndex: body.colIndex,
        targetType: body.targetType,
        targetId: body.targetId,
        label: body.label ?? null,
        notes: body.notes ?? null,
      }
    );
    return reply.status(201).send({ slot });
  });

  app.post(
    '/inventory/containers/:id/slots/:assignmentId/move',
    { preHandler: [requireAuth] },
    async (request) => {
      const auth = request.sessionContext!;
      const { id, assignmentId } = parseOrThrow(SlotParamsSchema, request.params);
      const body = parseOrThrow(MoveSlotSchema, request.body);
      const result = await moveAuthorizedStorageSlot(
        deps.pool,
        {
          sessionTokenHash: auth.tokenHash,
          userId: auth.user.id,
          labId: auth.activeLab.id,
          role: auth.activeLab.role,
          ipAddress: request.ip,
          userAgent: request.headers['user-agent'] ?? 'unknown',
        },
        id,
        assignmentId,
        {
          targetContainerId: body.targetContainerId ?? null,
          toRowIndex: body.toRowIndex,
          toColIndex: body.toColIndex,
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
        }
      );
      return result;
    }
  );

  const handleRemoveSlot = async (request: FastifyRequest) => {
    const auth = request.sessionContext!;
    const { id, assignmentId } = parseOrThrow(SlotParamsSchema, request.params);
    const body = parseOrThrow(RemoveSlotSchema, request.body);
    const slot = await removeAuthorizedStorageSlot(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      assignmentId,
      body ? { notes: body.notes ?? null } : undefined
    );
    return { slot };
  };

  app.post(
    '/inventory/containers/:id/slots/:assignmentId/remove',
    { preHandler: [requireAuth] },
    handleRemoveSlot
  );
  app.delete(
    '/inventory/containers/:id/slots/:assignmentId',
    { preHandler: [requireAuth] },
    handleRemoveSlot
  );

  app.delete('/inventory/containers/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedStorageContainer(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? 'unknown',
      },
      id,
      { force }
    );
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  archiveAuthorizedEquipment,
  cancelAuthorizedReservation,
  completeAuthorizedEquipmentUsage,
  createAuthorizedCalibrationRecord,
  createAuthorizedEquipment,
  createAuthorizedMaintenanceRecord,
  createAuthorizedReservation,
  deleteAuthorizedEquipment,
  deleteAuthorizedReservation,
  getAuthorizedEquipmentAlerts,
  getAuthorizedEquipmentById,
  listAuthorizedCalibrationRecords,
  listAuthorizedEquipment,
  listAuthorizedMaintenanceRecords,
  listAuthorizedReservations,
  listAuthorizedUsageLogs,
  reviewAuthorizedReservation,
  startAuthorizedEquipmentUsage,
  unarchiveAuthorizedEquipment,
  updateAuthorizedEquipment,
} from './equipment.service.js';

const UuidParamSchema = z.object({
  id: z.string().uuid('Geçerli bir UUID kimliği belirtilmelidir.'),
});

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG formatında olmalıdır.');

const IsoTimestampSchema = z
  .string()
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Geçerli bir ISO-8601 tarih/saat girilmelidir.');

const EquipmentStatusSchema = z.enum([
  'active',
  'out_of_service',
  'maintenance',
  'calibration',
  'out_of_order',
  'retired',
]);

const ReservationStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'cancelled',
  'completed',
]);

const CalibrationComputedStatusSchema = z.enum([
  'valid',
  'expiring_soon',
  'expired',
  'failed',
  'not_required',
]);

const MaintenanceTypeSchema = z.enum([
  'periodic',
  'breakdown',
  'preventive',
  'part_replacement',
  'cleaning_check',
  'other',
]);

const CalibrationAcceptanceSchema = z.enum(['passed', 'failed', 'conditional']);

const ListEquipmentQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  category: z.string().trim().max(120).optional(),
  status: EquipmentStatusSchema.optional(),
  calibrationStatus: CalibrationComputedStatusSchema.optional(),
  maintenanceAlert: z.enum(['due_soon', 'overdue']).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
  sortBy: z.enum(['name', 'equipmentCode', 'createdAt']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const CreateEquipmentSchema = z.object({
  equipmentCode: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(240),
  category: z.string().trim().min(1).max(120),
  brand: z.string().trim().max(120).nullable().optional(),
  model: z.string().trim().max(120).nullable().optional(),
  serialNumber: z.string().trim().max(120).nullable().optional(),
  manufacturer: z.string().trim().max(180).nullable().optional(),
  supplier: z.string().trim().max(180).nullable().optional(),
  purchaseDate: IsoDateSchema.nullable().optional(),
  installationDate: IsoDateSchema.nullable().optional(),
  warrantyEndDate: IsoDateSchema.nullable().optional(),
  storageLocationId: z.string().uuid().nullable().optional(),
  physicalLocation: z.string().trim().max(240).nullable().optional(),
  responsibleUserId: z.string().uuid().nullable().optional(),
  technicalSpecs: z.string().trim().max(4000).nullable().optional(),
  usageInstructions: z.string().trim().max(4000).nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  requiresCalibration: z.boolean().optional(),
  calibrationIntervalDays: z.coerce.number().int().positive().max(36500).nullable().optional(),
  maintenanceIntervalDays: z.coerce.number().int().positive().max(36500).nullable().optional(),
  status: EquipmentStatusSchema.optional(),
});

const UpdateEquipmentSchema = CreateEquipmentSchema.omit({ equipmentCode: true }).partial();

const ListReservationsQuerySchema = z.object({
  equipmentId: z.string().uuid().optional(),
  from: IsoTimestampSchema.optional(),
  to: IsoTimestampSchema.optional(),
  status: ReservationStatusSchema.optional(),
});

const CreateReservationSchema = z.object({
  equipmentId: z.string().uuid(),
  startTime: IsoTimestampSchema,
  endTime: IsoTimestampSchema,
  purpose: z.string().trim().min(2).max(1000),
  projectId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const RejectReservationSchema = z.object({
  reason: z.string().trim().min(1).max(1000).optional(),
});

const CreateMaintenanceSchema = z.object({
  equipmentId: z.string().uuid(),
  maintenanceType: MaintenanceTypeSchema,
  reason: z.string().trim().min(2).max(2000),
  startDate: IsoDateSchema,
  endDate: IsoDateSchema.nullable().optional(),
  performedBy: z.string().trim().min(1).max(240),
  actionsTaken: z.string().trim().min(2).max(4000),
  replacedParts: z.string().trim().max(1000).nullable().optional(),
  cost: z.coerce.number().min(0).max(100_000_000).nullable().optional(),
  outcome: z.string().trim().min(1).max(1000),
  nextMaintenanceDate: IsoDateSchema.nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  setEquipmentStatus: EquipmentStatusSchema.nullable().optional(),
  sparePart: z
    .object({
      inventoryItemId: z.string().uuid(),
      lotId: z.string().uuid(),
      quantity: z.coerce.number().positive(),
      unit: z.string().trim().min(1).max(40),
    })
    .nullable()
    .optional(),
  isCorrection: z.boolean().optional(),
  correctsRecordId: z.string().uuid().nullable().optional(),
  correctionReason: z.string().trim().max(1000).nullable().optional(),
});

const CreateCalibrationSchema = z.object({
  equipmentId: z.string().uuid(),
  calibrationDate: IsoDateSchema,
  performedBy: z.string().trim().min(1).max(240),
  method: z.string().trim().min(1).max(240),
  referenceStandard: z.string().trim().min(1).max(240),
  result: z.string().trim().min(1).max(2000),
  acceptanceStatus: CalibrationAcceptanceSchema,
  certificateReference: z.string().trim().max(240).nullable().optional(),
  validUntil: IsoDateSchema.nullable().optional(),
  nextCalibrationDate: IsoDateSchema.nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const StartUsageSchema = z.object({
  equipmentId: z.string().uuid(),
  reservationId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  purpose: z.string().trim().min(2).max(1000),
  preUseCondition: z.string().trim().max(1000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const CompleteUsageSchema = z.object({
  postUseCondition: z.string().trim().max(1000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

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

export async function registerEquipmentRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/equipment/alerts', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const alerts = await getAuthorizedEquipmentAlerts(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
    });
    return { lab: auth.activeLab, ...alerts };
  });

  app.get('/equipment/reservations', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const q = parseOrThrow(ListReservationsQuerySchema, request.query);
    const items = await listAuthorizedReservations(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...(q.equipmentId !== undefined ? { equipmentId: q.equipmentId } : {}),
      ...(q.from !== undefined ? { from: q.from } : {}),
      ...(q.to !== undefined ? { to: q.to } : {}),
      ...(q.status !== undefined ? { status: q.status } : {}),
    });
    return { lab: auth.activeLab, items };
  });

  app.post('/equipment/reservations', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateReservationSchema, request.body);
    const reservation = await createAuthorizedReservation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      {
        equipmentId: body.equipmentId,
        startTime: body.startTime,
        endTime: body.endTime,
        purpose: body.purpose,
        projectId: body.projectId ?? null,
        experimentId: body.experimentId ?? null,
        notes: body.notes ?? null,
      }
    );
    return reply.status(201).send({ reservation });
  });

  app.post('/equipment/reservations/:id/approve', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const reservation = await reviewAuthorizedReservation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      'approved'
    );
    return { reservation };
  });

  app.post('/equipment/reservations/:id/reject', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(RejectReservationSchema, request.body ?? {});
    const reservation = await reviewAuthorizedReservation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      'rejected',
      body.reason ?? null
    );
    return { reservation };
  });

  app.post('/equipment/reservations/:id/cancel', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const reservation = await cancelAuthorizedReservation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id
    );
    return { reservation };
  });

  app.get('/equipment/maintenance', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const equipmentId = (request.query as { equipmentId?: string })?.equipmentId;
    const items = await listAuthorizedMaintenanceRecords(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...(equipmentId ? { equipmentId } : {}),
    });
    return { lab: auth.activeLab, items };
  });

  app.post('/equipment/maintenance', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateMaintenanceSchema, request.body);
    const record = await createAuthorizedMaintenanceRecord(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      {
        equipmentId: body.equipmentId,
        maintenanceType: body.maintenanceType,
        reason: body.reason,
        startDate: body.startDate,
        endDate: body.endDate ?? null,
        performedBy: body.performedBy,
        actionsTaken: body.actionsTaken,
        replacedParts: body.replacedParts ?? null,
        cost: body.cost ?? null,
        outcome: body.outcome,
        nextMaintenanceDate: body.nextMaintenanceDate ?? null,
        notes: body.notes ?? null,
        setEquipmentStatus: body.setEquipmentStatus ?? null,
        sparePart: body.sparePart ?? null,
        ...(body.isCorrection !== undefined ? { isCorrection: body.isCorrection } : {}),
        correctsRecordId: body.correctsRecordId ?? null,
        correctionReason: body.correctionReason ?? null,
      }
    );
    return reply.status(201).send({ record });
  });

  app.get('/equipment/calibrations', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const equipmentId = (request.query as { equipmentId?: string })?.equipmentId;
    const items = await listAuthorizedCalibrationRecords(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...(equipmentId ? { equipmentId } : {}),
    });
    return { lab: auth.activeLab, items };
  });

  app.post('/equipment/calibrations', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateCalibrationSchema, request.body);
    const record = await createAuthorizedCalibrationRecord(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      {
        equipmentId: body.equipmentId,
        calibrationDate: body.calibrationDate,
        performedBy: body.performedBy,
        method: body.method,
        referenceStandard: body.referenceStandard,
        result: body.result,
        acceptanceStatus: body.acceptanceStatus,
        certificateReference: body.certificateReference ?? null,
        validUntil: body.validUntil ?? null,
        nextCalibrationDate: body.nextCalibrationDate ?? null,
        notes: body.notes ?? null,
      }
    );
    return reply.status(201).send({ record });
  });

  app.get('/equipment/usage-logs', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const q = request.query as {
      equipmentId?: string;
      experimentId?: string;
      elnEntryId?: string;
    };
    const items = await listAuthorizedUsageLogs(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...(q.equipmentId ? { equipmentId: q.equipmentId } : {}),
      ...(q.experimentId ? { experimentId: q.experimentId } : {}),
      ...(q.elnEntryId ? { elnEntryId: q.elnEntryId } : {}),
    });
    return { lab: auth.activeLab, items };
  });

  app.post('/equipment/usage-logs/start', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(StartUsageSchema, request.body);
    const usageLog = await startAuthorizedEquipmentUsage(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      {
        equipmentId: body.equipmentId,
        reservationId: body.reservationId ?? null,
        projectId: body.projectId ?? null,
        experimentId: body.experimentId ?? null,
        elnEntryId: body.elnEntryId ?? null,
        purpose: body.purpose,
        preUseCondition: body.preUseCondition ?? null,
        notes: body.notes ?? null,
      }
    );
    return reply.status(201).send({ usageLog });
  });

  app.post('/equipment/usage-logs/:id/complete', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CompleteUsageSchema, request.body ?? {});
    const usageLog = await completeAuthorizedEquipmentUsage(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      {
        postUseCondition: body.postUseCondition ?? null,
        notes: body.notes ?? null,
      }
    );
    return { usageLog };
  });

  app.get('/equipment', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const q = parseOrThrow(ListEquipmentQuerySchema, request.query);
    const result = await listAuthorizedEquipment(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      ...(q.search !== undefined ? { search: q.search } : {}),
      ...(q.category !== undefined ? { category: q.category } : {}),
      ...(q.status !== undefined ? { status: q.status } : {}),
      ...(q.calibrationStatus !== undefined ? { calibrationStatus: q.calibrationStatus } : {}),
      ...(q.maintenanceAlert !== undefined ? { maintenanceAlert: q.maintenanceAlert } : {}),
      includeArchived: q.includeArchived === 'true',
      ...(q.sortBy !== undefined ? { sortBy: q.sortBy } : {}),
      ...(q.sortDir !== undefined ? { sortDir: q.sortDir } : {}),
      ...(q.page !== undefined ? { page: q.page } : {}),
      ...(q.pageSize !== undefined ? { pageSize: q.pageSize } : {}),
    });
    return { lab: auth.activeLab, ...result };
  });

  app.post('/equipment', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.sessionContext!;
    const body = parseOrThrow(CreateEquipmentSchema, request.body);
    const equipment = await createAuthorizedEquipment(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      {
        equipmentCode: body.equipmentCode,
        name: body.name,
        category: body.category,
        brand: body.brand ?? null,
        model: body.model ?? null,
        serialNumber: body.serialNumber ?? null,
        manufacturer: body.manufacturer ?? null,
        supplier: body.supplier ?? null,
        purchaseDate: body.purchaseDate ?? null,
        installationDate: body.installationDate ?? null,
        warrantyEndDate: body.warrantyEndDate ?? null,
        storageLocationId: body.storageLocationId ?? null,
        physicalLocation: body.physicalLocation ?? null,
        responsibleUserId: body.responsibleUserId ?? null,
        technicalSpecs: body.technicalSpecs ?? null,
        usageInstructions: body.usageInstructions ?? null,
        description: body.description ?? null,
        ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
        ...(body.requiresCalibration !== undefined
          ? { requiresCalibration: body.requiresCalibration }
          : {}),
        calibrationIntervalDays: body.calibrationIntervalDays ?? null,
        maintenanceIntervalDays: body.maintenanceIntervalDays ?? null,
        ...(body.status !== undefined ? { status: body.status } : {}),
      }
    );
    return reply.status(201).send({ equipment });
  });

  app.get('/equipment/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const equipment = await getAuthorizedEquipmentById(deps.pool, {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      equipmentId: id,
    });
    return { equipment };
  });

  app.patch('/equipment/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateEquipmentSchema, request.body);
    const equipment = await updateAuthorizedEquipment(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.category !== undefined ? { category: body.category } : {}),
        ...(body.brand !== undefined ? { brand: body.brand } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(body.serialNumber !== undefined ? { serialNumber: body.serialNumber } : {}),
        ...(body.manufacturer !== undefined ? { manufacturer: body.manufacturer } : {}),
        ...(body.supplier !== undefined ? { supplier: body.supplier } : {}),
        ...(body.purchaseDate !== undefined ? { purchaseDate: body.purchaseDate } : {}),
        ...(body.installationDate !== undefined ? { installationDate: body.installationDate } : {}),
        ...(body.warrantyEndDate !== undefined ? { warrantyEndDate: body.warrantyEndDate } : {}),
        ...(body.storageLocationId !== undefined ? { storageLocationId: body.storageLocationId } : {}),
        ...(body.physicalLocation !== undefined ? { physicalLocation: body.physicalLocation } : {}),
        ...(body.responsibleUserId !== undefined ? { responsibleUserId: body.responsibleUserId } : {}),
        ...(body.technicalSpecs !== undefined ? { technicalSpecs: body.technicalSpecs } : {}),
        ...(body.usageInstructions !== undefined ? { usageInstructions: body.usageInstructions } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
        ...(body.requiresCalibration !== undefined
          ? { requiresCalibration: body.requiresCalibration }
          : {}),
        ...(body.calibrationIntervalDays !== undefined
          ? { calibrationIntervalDays: body.calibrationIntervalDays }
          : {}),
        ...(body.maintenanceIntervalDays !== undefined
          ? { maintenanceIntervalDays: body.maintenanceIntervalDays }
          : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      }
    );
    return { equipment };
  });

  app.post('/equipment/:id/archive', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const equipment = await archiveAuthorizedEquipment(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id
    );
    return { equipment };
  });

  app.post('/equipment/:id/unarchive', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const equipment = await unarchiveAuthorizedEquipment(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id
    );
    return { equipment };
  });

  app.delete('/equipment/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedEquipment(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id,
      { force }
    );
  });

  app.delete('/equipment/reservations/:id', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.sessionContext!;
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    return deleteAuthorizedReservation(
      deps.pool,
      {
        sessionTokenHash: auth.tokenHash,
        userId: auth.user.id,
        labId: auth.activeLab.id,
        role: auth.activeLab.role,
        ipAddress: request.ip,
      },
      id
    );
  });
}

import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { EquipmentReservationItem } from '../equipment/equipment.types.js';
import type { LabRole } from '../labs/labs.types.js';
import {
  expandRecurrenceSlots,
  generateIcsCalendar,
  type IcsEventInput,
} from './ics-generator.js';
import type {
  BookableResourceItem,
  BookableResourceStatus,
  BookableResourceType,
  CreateBookableResourceInput,
  CreateRecurringReservationInput,
  CreateResourceReservationInput,
  RecurrenceRule,
  RecurringConflictItem,
  RecurringReservationResult,
  ReservationSeriesItem,
  ResourceReservationItem,
  ResourceReservationStatus,
  UpdateBookableResourceInput,
} from './resources.types.js';

export interface ResourceActor {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress?: string | null | undefined;
}

interface ResourceRow {
  id: string;
  lab_id: string;
  code: string;
  name: string;
  resource_type: BookableResourceType;
  location_id: string | null;
  location_name: string | null;
  equipment_id: string | null;
  equipment_code: string | null;
  equipment_name: string | null;
  capacity: number | null;
  status: BookableResourceStatus;
  booking_notes: string | null;
  is_active: boolean;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  upcoming_reservation_count: number | string;
}

interface ResourceReservationRow {
  id: string;
  lab_id: string;
  resource_id: string;
  resource_code: string;
  resource_name: string;
  resource_type: BookableResourceType;
  series_id: string | null;
  reserved_by_user_id: string;
  reserved_by_name: string;
  project_id: string | null;
  project_code: string | null;
  title: string;
  purpose: string;
  starts_at: Date | string;
  ends_at: Date | string;
  status: ResourceReservationStatus;
  notes: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface SeriesRow {
  id: string;
  lab_id: string;
  target_type: 'resource' | 'equipment';
  resource_id: string | null;
  equipment_id: string | null;
  title: string;
  purpose: string;
  project_id: string | null;
  recurrence_rule: RecurrenceRule;
  interval_value: number;
  days_of_week: number[] | null;
  series_start_date: Date | string;
  series_end_date: Date | string | null;
  occurrence_count: number | null;
  start_time_local: string;
  end_time_local: string;
  created_by: string;
  created_at: Date | string;
}

interface EquipmentReservationQueryRow {
  id: string;
  lab_id: string;
  equipment_id: string;
  equipment_code: string;
  equipment_name: string;
  reserved_by_user_id: string;
  reserved_by_name: string;
  start_time: Date | string;
  end_time: Date | string;
  purpose: string;
  project_id: string | null;
  project_code: string | null;
  experiment_id: string | null;
  experiment_code: string | null;
  experiment_title: string | null;
  notes: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'completed';
  reviewed_by_user_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: Date | string | null;
  rejection_reason: string | null;
  cancelled_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  series_id?: string | null;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toOptIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toDateStr(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

function assertCanWriteResources(role: LabRole): void {
  if (role === 'viewer') {
    throw new AppError(
      403,
      'FORBIDDEN_VIEWER_WRITE',
      'İzleyici (viewer) rolü oda/kabin veya rezervasyon kaydı oluşturamaz.'
    );
  }
}

function mapPgError(error: unknown): never {
  if (error instanceof AppError) throw error;
  const pgErr = error as { code?: string; constraint?: string; message?: string };
  const msg = pgErr?.message ?? '';

  if (pgErr?.code === '23505') {
    if (
      pgErr.constraint === 'uq_bookable_resources_lab_code' ||
      pgErr.constraint === 'uq_bookable_resources_lab_upper_code'
    ) {
      throw new AppError(
        409,
        'RESOURCE_CODE_EXISTS',
        'Bu laboratuvarda aynı oda/kabin kodu zaten mevcut.'
      );
    }
  }
  if (msg.includes('RESERVATION_TIME_CONFLICT')) {
    throw new AppError(
      409,
      'RESERVATION_CONFLICT',
      'Seçilen zaman aralığı mevcut bir rezervasyon ile çakışıyor.'
    );
  }
  if (msg.includes('RESOURCE_NOT_BOOKABLE')) {
    throw new AppError(
      409,
      'RESOURCE_NOT_BOOKABLE',
      'Bu kaynak bakımda, kullanım dışı veya pasif olduğu için rezerve edilemez.'
    );
  }
  if (msg.includes('RESOURCE_NOT_FOUND')) {
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Rezerve edilebilir kaynak bulunamadı.');
  }
  if (msg.includes('EQUIPMENT_NOT_RESERVABLE')) {
    throw new AppError(
      409,
      'EQUIPMENT_NOT_RESERVABLE',
      'Cihaz bakımda, arızalı, kalibrasyonda veya kullanım dışı olduğu için rezerve edilemez.'
    );
  }
  if (msg.includes('EQUIPMENT_NOT_FOUND')) {
    throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Cihaz bulunamadı.');
  }
  if (pgErr?.code === '23503') {
    throw new AppError(
      400,
      'INVALID_RESOURCE_REFERENCE',
      'Belirtilen konum, cihaz veya proje referansı bu laboratuvarda bulunamadı.'
    );
  }
  throw error;
}

const RESOURCE_SELECT = `
  SELECT
    br.id,
    br.lab_id,
    br.code,
    br.name,
    br.resource_type,
    br.location_id,
    sl.name AS location_name,
    br.equipment_id,
    eq.equipment_code,
    eq.name AS equipment_name,
    br.capacity,
    br.status,
    br.booking_notes,
    br.is_active,
    br.created_by,
    cu.full_name AS created_by_name,
    br.created_at,
    br.updated_at,
    (
      SELECT count(*)::int
      FROM public.resource_reservations rr
      WHERE rr.resource_id = br.id
        AND rr.lab_id = br.lab_id
        AND rr.status = 'confirmed'
        AND rr.ends_at >= now()
    ) AS upcoming_reservation_count
  FROM public.bookable_resources br
  LEFT JOIN public.storage_locations sl ON sl.id = br.location_id AND sl.lab_id = br.lab_id
  LEFT JOIN public.equipment eq ON eq.id = br.equipment_id AND eq.lab_id = br.lab_id
  JOIN public.users cu ON cu.id = br.created_by
`;

const RESOURCE_RESERVATION_SELECT = `
  SELECT
    rr.id,
    rr.lab_id,
    rr.resource_id,
    br.code AS resource_code,
    br.name AS resource_name,
    br.resource_type,
    rr.series_id,
    rr.reserved_by_user_id,
    ru.full_name AS reserved_by_name,
    rr.project_id,
    p.code AS project_code,
    rr.title,
    rr.purpose,
    rr.starts_at,
    rr.ends_at,
    rr.status,
    rr.notes,
    rr.created_at,
    rr.updated_at
  FROM public.resource_reservations rr
  JOIN public.bookable_resources br ON br.id = rr.resource_id AND br.lab_id = rr.lab_id
  JOIN public.users ru ON ru.id = rr.reserved_by_user_id
  LEFT JOIN public.projects p ON p.id = rr.project_id AND p.lab_id = rr.lab_id
`;

const EQUIPMENT_RESERVATION_SELECT = `
  SELECT
    r.id,
    r.lab_id,
    r.equipment_id,
    e.equipment_code,
    e.name AS equipment_name,
    r.reserved_by_user_id,
    ru.full_name AS reserved_by_name,
    r.start_time,
    r.end_time,
    r.purpose,
    r.project_id,
    p.code AS project_code,
    r.experiment_id,
    exp.experiment_code,
    exp.title AS experiment_title,
    r.notes,
    r.status,
    r.reviewed_by_user_id,
    rev.full_name AS reviewed_by_name,
    r.reviewed_at,
    r.rejection_reason,
    r.cancelled_at,
    r.created_at,
    r.updated_at,
    r.series_id
  FROM public.equipment_reservations r
  JOIN public.equipment e ON e.id = r.equipment_id AND e.lab_id = r.lab_id
  JOIN public.users ru ON ru.id = r.reserved_by_user_id
  LEFT JOIN public.users rev ON rev.id = r.reviewed_by_user_id
  LEFT JOIN public.projects p ON p.id = r.project_id AND p.lab_id = r.lab_id
  LEFT JOIN public.experiments exp ON exp.id = r.experiment_id AND exp.lab_id = r.lab_id
`;

function mapResourceRow(row: ResourceRow): BookableResourceItem {
  return {
    id: row.id,
    labId: row.lab_id,
    code: row.code,
    name: row.name,
    resourceType: row.resource_type,
    locationId: row.location_id,
    locationName: row.location_name,
    equipmentId: row.equipment_id,
    equipmentCode: row.equipment_code,
    equipmentName: row.equipment_name,
    capacity: row.capacity,
    status: row.status,
    bookingNotes: row.booking_notes,
    isActive: row.is_active,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    upcomingReservationCount: Number(row.upcoming_reservation_count ?? 0),
  };
}

function mapResourceReservationRow(row: ResourceReservationRow): ResourceReservationItem {
  return {
    id: row.id,
    labId: row.lab_id,
    resourceId: row.resource_id,
    resourceCode: row.resource_code,
    resourceName: row.resource_name,
    resourceType: row.resource_type,
    seriesId: row.series_id,
    reservedByUserId: row.reserved_by_user_id,
    reservedByName: row.reserved_by_name,
    projectId: row.project_id,
    projectCode: row.project_code,
    title: row.title,
    purpose: row.purpose,
    startsAt: toIso(row.starts_at),
    endsAt: toIso(row.ends_at),
    status: row.status,
    notes: row.notes,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSeriesRow(row: SeriesRow): ReservationSeriesItem {
  return {
    id: row.id,
    labId: row.lab_id,
    targetType: row.target_type,
    resourceId: row.resource_id,
    equipmentId: row.equipment_id,
    title: row.title,
    purpose: row.purpose,
    projectId: row.project_id,
    recurrenceRule: row.recurrence_rule,
    intervalValue: row.interval_value,
    daysOfWeek: row.days_of_week ? row.days_of_week.map(Number) : null,
    seriesStartDate: toDateStr(row.series_start_date)!,
    seriesEndDate: toDateStr(row.series_end_date),
    occurrenceCount: row.occurrence_count,
    startTimeLocal: String(row.start_time_local).slice(0, 8),
    endTimeLocal: String(row.end_time_local).slice(0, 8),
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
  };
}

function mapEquipmentReservationRow(
  row: EquipmentReservationQueryRow
): EquipmentReservationItem & { seriesId?: string | null } {
  return {
    id: row.id,
    labId: row.lab_id,
    equipmentId: row.equipment_id,
    equipmentCode: row.equipment_code,
    equipmentName: row.equipment_name,
    reservedByUserId: row.reserved_by_user_id,
    reservedByName: row.reserved_by_name,
    startTime: toIso(row.start_time),
    endTime: toIso(row.end_time),
    purpose: row.purpose,
    projectId: row.project_id,
    projectCode: row.project_code,
    experimentId: row.experiment_id,
    experimentCode: row.experiment_code,
    experimentTitle: row.experiment_title,
    notes: row.notes,
    status: row.status,
    reviewedByUserId: row.reviewed_by_user_id,
    reviewedByName: row.reviewed_by_name,
    reviewedAt: toOptIso(row.reviewed_at),
    rejectionReason: row.rejection_reason,
    cancelledAt: toOptIso(row.cancelled_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    ...(row.series_id !== undefined ? { seriesId: row.series_id } : {}),
  };
}

async function fetchResourceById(
  client: PoolClient,
  labId: string,
  resourceId: string
): Promise<BookableResourceItem | null> {
  const res = await client.query<ResourceRow>(
    `${RESOURCE_SELECT} WHERE br.id = $1 AND br.lab_id = $2`,
    [resourceId, labId]
  );
  return res.rows[0] ? mapResourceRow(res.rows[0]) : null;
}

async function fetchResourceReservationById(
  client: PoolClient,
  labId: string,
  reservationId: string
): Promise<ResourceReservationItem | null> {
  const res = await client.query<ResourceReservationRow>(
    `${RESOURCE_RESERVATION_SELECT} WHERE rr.id = $1 AND rr.lab_id = $2`,
    [reservationId, labId]
  );
  return res.rows[0] ? mapResourceReservationRow(res.rows[0]) : null;
}

// ============================================================================
// Bookable Resources CRUD
// ============================================================================

export async function listBookableResources(
  pool: DbPool,
  actor: ResourceActor,
  filters?: {
    resourceType?: BookableResourceType | undefined;
    status?: BookableResourceStatus | undefined;
    includeInactive?: boolean | undefined;
    search?: string | undefined;
  }
): Promise<BookableResourceItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const conditions = ['br.lab_id = $1'];
      const values: unknown[] = [actor.labId];
      let idx = 2;

      if (!filters?.includeInactive) {
        conditions.push('br.is_active = true');
      }
      if (filters?.resourceType) {
        conditions.push(`br.resource_type = $${idx++}`);
        values.push(filters.resourceType);
      }
      if (filters?.status) {
        conditions.push(`br.status = $${idx++}`);
        values.push(filters.status);
      }
      if (filters?.search?.trim()) {
        conditions.push(
          `(br.code ILIKE $${idx} OR br.name ILIKE $${idx} OR COALESCE(br.booking_notes, '') ILIKE $${idx})`
        );
        values.push(`%${filters.search.trim()}%`);
        idx++;
      }

      const res = await client.query<ResourceRow>(
        `${RESOURCE_SELECT}
         WHERE ${conditions.join(' AND ')}
         ORDER BY br.is_active DESC, br.code ASC`,
        values
      );
      return res.rows.map(mapResourceRow);
    }
  );
}

export async function createBookableResource(
  pool: DbPool,
  actor: ResourceActor,
  input: CreateBookableResourceInput
): Promise<BookableResourceItem> {
  assertCanWriteResources(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.bookable_resources (
             lab_id, code, name, resource_type, location_id, equipment_id,
             capacity, status, booking_notes, is_active, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id`,
          [
            actor.labId,
            input.code.trim(),
            input.name.trim(),
            input.resourceType,
            input.locationId ?? null,
            input.equipmentId ?? null,
            input.capacity ?? null,
            input.status ?? 'available',
            input.bookingNotes?.trim() || null,
            input.isActive ?? true,
            actor.userId,
          ]
        );
        const created = (await fetchResourceById(client, actor.labId, ins.rows[0]!.id))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'resources.resource.created',
          entityType: 'bookable_resource',
          entityId: created.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            code: created.code,
            name: created.name,
            resourceType: created.resourceType,
          },
        });
        return created;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateBookableResource(
  pool: DbPool,
  actor: ResourceActor,
  resourceId: string,
  input: UpdateBookableResourceInput
): Promise<BookableResourceItem> {
  assertCanWriteResources(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existing = await fetchResourceById(client, actor.labId, resourceId);
        if (!existing) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Rezerve edilebilir kaynak bulunamadı.');
        }

        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (input.name !== undefined) {
          sets.push(`name = $${idx++}`);
          values.push(input.name.trim());
        }
        if (input.resourceType !== undefined) {
          sets.push(`resource_type = $${idx++}`);
          values.push(input.resourceType);
        }
        if (input.locationId !== undefined) {
          sets.push(`location_id = $${idx++}`);
          values.push(input.locationId);
        }
        if (input.equipmentId !== undefined) {
          sets.push(`equipment_id = $${idx++}`);
          values.push(input.equipmentId);
        }
        if (input.capacity !== undefined) {
          sets.push(`capacity = $${idx++}`);
          values.push(input.capacity);
        }
        if (input.status !== undefined) {
          sets.push(`status = $${idx++}`);
          values.push(input.status);
        }
        if (input.bookingNotes !== undefined) {
          sets.push(`booking_notes = $${idx++}`);
          values.push(input.bookingNotes?.trim() || null);
        }
        if (input.isActive !== undefined) {
          sets.push(`is_active = $${idx++}`);
          values.push(input.isActive);
        }

        if (sets.length > 0) {
          values.push(resourceId, actor.labId);
          await client.query(
            `UPDATE public.bookable_resources
             SET ${sets.join(', ')}
             WHERE id = $${idx++} AND lab_id = $${idx++}`,
            values
          );
        }

        const updated = (await fetchResourceById(client, actor.labId, resourceId))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'resources.resource.updated',
          entityType: 'bookable_resource',
          entityId: updated.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: { status: updated.status, isActive: updated.isActive },
        });
        return updated;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

// ============================================================================
// Single Resource Reservations
// ============================================================================

export async function listResourceReservations(
  pool: DbPool,
  actor: ResourceActor,
  resourceId: string,
  filters?: {
    from?: string | undefined;
    to?: string | undefined;
    status?: ResourceReservationStatus | undefined;
  }
): Promise<ResourceReservationItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const resource = await fetchResourceById(client, actor.labId, resourceId);
      if (!resource) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Rezerve edilebilir kaynak bulunamadı.');
      }

      const conditions = ['rr.lab_id = $1', 'rr.resource_id = $2'];
      const values: unknown[] = [actor.labId, resourceId];
      let idx = 3;

      if (filters?.status) {
        conditions.push(`rr.status = $${idx++}`);
        values.push(filters.status);
      }
      if (filters?.from) {
        conditions.push(`rr.ends_at >= $${idx++}::timestamptz`);
        values.push(filters.from);
      }
      if (filters?.to) {
        conditions.push(`rr.starts_at <= $${idx++}::timestamptz`);
        values.push(filters.to);
      }

      const res = await client.query<ResourceReservationRow>(
        `${RESOURCE_RESERVATION_SELECT}
         WHERE ${conditions.join(' AND ')}
         ORDER BY rr.starts_at ASC`,
        values
      );
      return res.rows.map(mapResourceReservationRow);
    }
  );
}

export async function createResourceReservation(
  pool: DbPool,
  actor: ResourceActor,
  resourceId: string,
  input: CreateResourceReservationInput
): Promise<ResourceReservationItem> {
  assertCanWriteResources(actor.role);
  if (new Date(input.endsAt) <= new Date(input.startsAt)) {
    throw new AppError(
      400,
      'INVALID_RESERVATION_RANGE',
      'Bitiş zamanı başlangıç zamanından sonra olmalıdır.'
    );
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.resource_reservations (
             lab_id, resource_id, reserved_by_user_id, project_id,
             title, purpose, starts_at, ends_at, status, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, 'confirmed', $9)
           RETURNING id`,
          [
            actor.labId,
            resourceId,
            actor.userId,
            input.projectId ?? null,
            input.title.trim(),
            input.purpose.trim(),
            input.startsAt,
            input.endsAt,
            input.notes?.trim() || null,
          ]
        );
        const created = (await fetchResourceReservationById(client, actor.labId, ins.rows[0]!.id))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'resources.reservation.created',
          entityType: 'resource_reservation',
          entityId: created.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            resourceId: created.resourceId,
            startsAt: created.startsAt,
            endsAt: created.endsAt,
          },
        });
        return created;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function cancelResourceReservation(
  pool: DbPool,
  actor: ResourceActor,
  reservationId: string
): Promise<ResourceReservationItem> {
  assertCanWriteResources(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const existing = await fetchResourceReservationById(client, actor.labId, reservationId);
      if (!existing) {
        throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Kaynak rezervasyonu bulunamadı.');
      }
      const isManager = actor.role === 'lab_admin' || actor.role === 'principal_investigator';
      if (!isManager && existing.reservedByUserId !== actor.userId) {
        throw new AppError(
          403,
          'FORBIDDEN_RESERVATION_CANCEL',
          'Başka bir kullanıcıya ait rezervasyonu iptal edemezsiniz.'
        );
      }
      if (existing.status !== 'confirmed') {
        throw new AppError(
          409,
          'RESERVATION_CANNOT_BE_CANCELLED',
          'Yalnızca onaylı durumdaki rezervasyonlar iptal edilebilir.'
        );
      }

      await client.query(
        `UPDATE public.resource_reservations
         SET status = 'cancelled'
         WHERE id = $1 AND lab_id = $2`,
        [reservationId, actor.labId]
      );

      const updated = (await fetchResourceReservationById(client, actor.labId, reservationId))!;
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'resources.reservation.cancelled',
        entityType: 'resource_reservation',
        entityId: updated.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { resourceId: updated.resourceId },
      });
      return updated;
    }
  );
}

// ============================================================================
// Recurring Reservations (Resources & Equipment)
// ============================================================================

export async function createRecurringResourceReservations(
  pool: DbPool,
  actor: ResourceActor,
  resourceId: string,
  input: CreateRecurringReservationInput
): Promise<RecurringReservationResult<ResourceReservationItem>> {
  assertCanWriteResources(actor.role);
  const slots = expandRecurrenceSlots({
    recurrenceRule: input.recurrenceRule,
    intervalValue: input.intervalValue,
    daysOfWeek: input.daysOfWeek,
    seriesStartDate: input.seriesStartDate,
    seriesEndDate: input.seriesEndDate,
    occurrenceCount: input.occurrenceCount,
    startTimeLocal: input.startTimeLocal,
    endTimeLocal: input.endTimeLocal,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
  });

  const skipConflicts = input.skipConflicts === true;

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        // Lock target resource row to serialize concurrent bookings
        const resLock = await client.query<{ id: string; status: string; is_active: boolean }>(
          `SELECT id, status, is_active
           FROM public.bookable_resources
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [resourceId, actor.labId]
        );
        const target = resLock.rows[0];
        if (!target) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Rezerve edilebilir kaynak bulunamadı.');
        }
        if (!target.is_active || target.status !== 'available') {
          throw new AppError(
            409,
            'RESOURCE_NOT_BOOKABLE',
            'Kaynak bakımda, kullanım dışı veya pasif olduğu için tekrarlayan rezervasyon açılamaz.'
          );
        }

        const conflicts: RecurringConflictItem[] = [];
        const availableSlots = [];

        for (const slot of slots) {
          const overlap = await client.query<{ id: string; title: string }>(
            `SELECT id, title
             FROM public.resource_reservations
             WHERE lab_id = $1
               AND resource_id = $2
               AND status = 'confirmed'
               AND starts_at < $3::timestamptz
               AND ends_at > $4::timestamptz
             LIMIT 1`,
            [actor.labId, resourceId, slot.endsAt, slot.startsAt]
          );
          if (overlap.rows[0]) {
            conflicts.push({
              date: slot.date,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
              conflictingReservationId: overlap.rows[0].id,
              conflictingTitle: overlap.rows[0].title,
            });
          } else {
            availableSlots.push(slot);
          }
        }

        if (conflicts.length > 0 && !skipConflicts) {
          throw new AppError(
            409,
            'RESERVATION_CONFLICT',
            `Tekrarlayan seri ${conflicts.length} tarih diliminde mevcut rezervasyonlarla çakışıyor.`,
            { conflicts }
          );
        }

        if (availableSlots.length === 0) {
          return {
            series: null,
            reservations: [],
            createdCount: 0,
            skippedCount: conflicts.length,
            skippedConflicts: conflicts,
          };
        }

        const seriesRes = await client.query<SeriesRow>(
          `INSERT INTO public.resource_reservation_series (
             lab_id, target_type, resource_id, equipment_id, title, purpose, project_id,
             recurrence_rule, interval_value, days_of_week, series_start_date, series_end_date,
             occurrence_count, start_time_local, end_time_local, created_by
           ) VALUES (
             $1, 'resource', $2, NULL, $3, $4, $5,
             $6, $7, $8::smallint[], $9::date, $10::date,
             $11, $12::time, $13::time, $14
           )
           RETURNING *`,
          [
            actor.labId,
            resourceId,
            input.title.trim(),
            input.purpose.trim(),
            input.projectId ?? null,
            input.recurrenceRule,
            input.intervalValue ?? 1,
            input.daysOfWeek && input.daysOfWeek.length > 0 ? input.daysOfWeek : null,
            input.seriesStartDate,
            input.seriesEndDate ?? null,
            input.occurrenceCount ?? availableSlots.length,
            input.startTimeLocal,
            input.endTimeLocal,
            actor.userId,
          ]
        );
        const series = mapSeriesRow(seriesRes.rows[0]!);

        const createdIds: string[] = [];
        for (const slot of availableSlots) {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.resource_reservations (
               lab_id, resource_id, series_id, reserved_by_user_id, project_id,
               title, purpose, starts_at, ends_at, status, notes
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, 'confirmed', $10)
             RETURNING id`,
            [
              actor.labId,
              resourceId,
              series.id,
              actor.userId,
              input.projectId ?? null,
              input.title.trim(),
              input.purpose.trim(),
              slot.startsAt,
              slot.endsAt,
              input.notes?.trim() || null,
            ]
          );
          createdIds.push(ins.rows[0]!.id);
        }

        const createdRes = await client.query<ResourceReservationRow>(
          `${RESOURCE_RESERVATION_SELECT}
           WHERE rr.lab_id = $1 AND rr.id = ANY($2::uuid[])
           ORDER BY rr.starts_at ASC`,
          [actor.labId, createdIds]
        );
        const reservations = createdRes.rows.map(mapResourceReservationRow);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'resources.recurring_reservation.created',
          entityType: 'resource_reservation_series',
          entityId: series.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            resourceId,
            recurrenceRule: series.recurrenceRule,
            createdCount: reservations.length,
            skippedCount: conflicts.length,
            skipConflicts,
          },
        });

        return {
          series,
          reservations,
          createdCount: reservations.length,
          skippedCount: conflicts.length,
          skippedConflicts: conflicts,
        };
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function createRecurringEquipmentReservations(
  pool: DbPool,
  actor: ResourceActor,
  equipmentId: string,
  input: CreateRecurringReservationInput
): Promise<RecurringReservationResult<EquipmentReservationItem & { seriesId?: string | null }>> {
  assertCanWriteResources(actor.role);
  const slots = expandRecurrenceSlots({
    recurrenceRule: input.recurrenceRule,
    intervalValue: input.intervalValue,
    daysOfWeek: input.daysOfWeek,
    seriesStartDate: input.seriesStartDate,
    seriesEndDate: input.seriesEndDate,
    occurrenceCount: input.occurrenceCount,
    startTimeLocal: input.startTimeLocal,
    endTimeLocal: input.endTimeLocal,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
  });

  const skipConflicts = input.skipConflicts === true;
  const isReviewer = actor.role === 'lab_admin' || actor.role === 'principal_investigator';
  const targetStatus = isReviewer ? 'approved' : 'pending';

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const eqLock = await client.query<{ id: string; status: string; is_archived: boolean }>(
          `SELECT id, status, is_archived
           FROM public.equipment
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [equipmentId, actor.labId]
        );
        const eq = eqLock.rows[0];
        if (!eq) {
          throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Cihaz bulunamadı.');
        }
        if (eq.is_archived || eq.status !== 'active') {
          throw new AppError(
            409,
            'EQUIPMENT_NOT_RESERVABLE',
            'Cihaz bakımda, arızalı, kalibrasyonda veya kullanım dışı olduğu için tekrarlayan rezervasyon açılamaz.'
          );
        }

        const conflicts: RecurringConflictItem[] = [];
        const availableSlots = [];

        for (const slot of slots) {
          const overlap = await client.query<{ id: string; purpose: string }>(
            `SELECT id, purpose
             FROM public.equipment_reservations
             WHERE lab_id = $1
               AND equipment_id = $2
               AND status IN ('approved', 'pending')
               AND start_time < $3::timestamptz
               AND end_time > $4::timestamptz
             LIMIT 1`,
            [actor.labId, equipmentId, slot.endsAt, slot.startsAt]
          );
          if (overlap.rows[0]) {
            conflicts.push({
              date: slot.date,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
              conflictingReservationId: overlap.rows[0].id,
              conflictingTitle: overlap.rows[0].purpose,
            });
          } else {
            availableSlots.push(slot);
          }
        }

        if (conflicts.length > 0 && !skipConflicts) {
          throw new AppError(
            409,
            'RESERVATION_CONFLICT',
            `Tekrarlayan cihaz rezervasyon serisi ${conflicts.length} tarih diliminde çakışıyor.`,
            { conflicts }
          );
        }

        if (availableSlots.length === 0) {
          return {
            series: null,
            reservations: [],
            createdCount: 0,
            skippedCount: conflicts.length,
            skippedConflicts: conflicts,
          };
        }

        const seriesRes = await client.query<SeriesRow>(
          `INSERT INTO public.resource_reservation_series (
             lab_id, target_type, resource_id, equipment_id, title, purpose, project_id,
             recurrence_rule, interval_value, days_of_week, series_start_date, series_end_date,
             occurrence_count, start_time_local, end_time_local, created_by
           ) VALUES (
             $1, 'equipment', NULL, $2, $3, $4, $5,
             $6, $7, $8::smallint[], $9::date, $10::date,
             $11, $12::time, $13::time, $14
           )
           RETURNING *`,
          [
            actor.labId,
            equipmentId,
            input.title.trim(),
            input.purpose.trim(),
            input.projectId ?? null,
            input.recurrenceRule,
            input.intervalValue ?? 1,
            input.daysOfWeek && input.daysOfWeek.length > 0 ? input.daysOfWeek : null,
            input.seriesStartDate,
            input.seriesEndDate ?? null,
            input.occurrenceCount ?? availableSlots.length,
            input.startTimeLocal,
            input.endTimeLocal,
            actor.userId,
          ]
        );
        const series = mapSeriesRow(seriesRes.rows[0]!);

        const createdIds: string[] = [];
        for (const slot of availableSlots) {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.equipment_reservations (
               lab_id, equipment_id, series_id, reserved_by_user_id, start_time, end_time,
               purpose, project_id, notes, status, reviewed_by_user_id, reviewed_at
             ) VALUES (
               $1, $2, $3, $4, $5::timestamptz, $6::timestamptz,
               $7, $8, $9, $10, $11, $12
             )
             RETURNING id`,
            [
              actor.labId,
              equipmentId,
              series.id,
              actor.userId,
              slot.startsAt,
              slot.endsAt,
              `${input.title.trim()} — ${input.purpose.trim()}`,
              input.projectId ?? null,
              input.notes?.trim() || null,
              targetStatus,
              isReviewer ? actor.userId : null,
              isReviewer ? new Date().toISOString() : null,
            ]
          );
          createdIds.push(ins.rows[0]!.id);
        }

        const createdRes = await client.query<EquipmentReservationQueryRow>(
          `${EQUIPMENT_RESERVATION_SELECT}
           WHERE r.lab_id = $1 AND r.id = ANY($2::uuid[])
           ORDER BY r.start_time ASC`,
          [actor.labId, createdIds]
        );
        const reservations = createdRes.rows.map(mapEquipmentReservationRow);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.recurring_reservation.created',
          entityType: 'resource_reservation_series',
          entityId: series.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            equipmentId,
            recurrenceRule: series.recurrenceRule,
            createdCount: reservations.length,
            skippedCount: conflicts.length,
            skipConflicts,
            status: targetStatus,
          },
        });

        return {
          series,
          reservations,
          createdCount: reservations.length,
          skippedCount: conflicts.length,
          skippedConflicts: conflicts,
        };
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

// ============================================================================
// RFC 5545 .ics Calendar Export
// ============================================================================

export async function exportReservationsCalendarIcs(
  pool: DbPool,
  actor: ResourceActor,
  filters: {
    scope: 'mine' | 'lab';
    resourceId?: string | undefined;
    equipmentId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  }
): Promise<{ icsText: string; eventCount: number; fileName: string }> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const labRes = await client.query<{ code: string; name: string }>(
        `SELECT code, name FROM public.labs WHERE id = $1`,
        [actor.labId]
      );
      const labName = labRes.rows[0]?.name ?? 'Agro-Biotech LIMS';
      const labCode = labRes.rows[0]?.code ?? 'LIMS';

      const includeResources = !filters.equipmentId || Boolean(filters.resourceId);
      const includeEquipment = !filters.resourceId || Boolean(filters.equipmentId);

      const events: IcsEventInput[] = [];

      if (includeResources) {
        const conds = [`rr.lab_id = $1`, `rr.status = 'confirmed'`];
        const vals: unknown[] = [actor.labId];
        let idx = 2;

        if (filters.scope === 'mine') {
          conds.push(`rr.reserved_by_user_id = $${idx++}`);
          vals.push(actor.userId);
        }
        if (filters.resourceId) {
          conds.push(`rr.resource_id = $${idx++}`);
          vals.push(filters.resourceId);
        }
        if (filters.from) {
          conds.push(`rr.ends_at >= $${idx++}::timestamptz`);
          vals.push(filters.from);
        }
        if (filters.to) {
          conds.push(`rr.starts_at <= $${idx++}::timestamptz`);
          vals.push(filters.to);
        }

        const resRows = await client.query<ResourceReservationRow>(
          `${RESOURCE_RESERVATION_SELECT}
           WHERE ${conds.join(' AND ')}
           ORDER BY rr.starts_at ASC`,
          vals
        );

        for (const row of resRows.rows) {
          const descParts = [
            `Amaç: ${row.purpose}`,
            `Rezerve Eden: ${row.reserved_by_name}`,
            ...(row.project_code ? [`Proje: ${row.project_code}`] : []),
            ...(row.notes ? [`Not: ${row.notes}`] : []),
          ];
          events.push({
            uid: `res-${row.id}`,
            startsAt: toIso(row.starts_at),
            endsAt: toIso(row.ends_at),
            summary: `[${row.resource_code}] ${row.title}`,
            description: descParts.join('\n'),
            location: `${row.resource_code} - ${row.resource_name}`,
            status: 'CONFIRMED',
            categories: ['RESOURCE', row.resource_type.toUpperCase()],
            createdAt: toIso(row.created_at),
          });
        }
      }

      if (includeEquipment) {
        const conds = [`r.lab_id = $1`, `r.status IN ('approved', 'pending')`];
        const vals: unknown[] = [actor.labId];
        let idx = 2;

        if (filters.scope === 'mine') {
          conds.push(`r.reserved_by_user_id = $${idx++}`);
          vals.push(actor.userId);
        }
        if (filters.equipmentId) {
          conds.push(`r.equipment_id = $${idx++}`);
          vals.push(filters.equipmentId);
        }
        if (filters.from) {
          conds.push(`r.end_time >= $${idx++}::timestamptz`);
          vals.push(filters.from);
        }
        if (filters.to) {
          conds.push(`r.start_time <= $${idx++}::timestamptz`);
          vals.push(filters.to);
        }

        const eqRows = await client.query<EquipmentReservationQueryRow>(
          `${EQUIPMENT_RESERVATION_SELECT}
           WHERE ${conds.join(' AND ')}
           ORDER BY r.start_time ASC`,
          vals
        );

        for (const row of eqRows.rows) {
          const descParts = [
            `Amaç: ${row.purpose}`,
            `Rezerve Eden: ${row.reserved_by_name}`,
            ...(row.project_code ? [`Proje: ${row.project_code}`] : []),
            ...(row.experiment_code ? [`Deney: ${row.experiment_code}`] : []),
            ...(row.notes ? [`Not: ${row.notes}`] : []),
          ];
          events.push({
            uid: `eq-${row.id}`,
            startsAt: toIso(row.start_time),
            endsAt: toIso(row.end_time),
            summary: `[${row.equipment_code}] ${row.purpose}`,
            description: descParts.join('\n'),
            location: `${row.equipment_code} - ${row.equipment_name}`,
            status: row.status === 'approved' ? 'CONFIRMED' : 'TENTATIVE',
            categories: ['EQUIPMENT'],
            createdAt: toIso(row.created_at),
          });
        }
      }

      events.sort((a, b) => a.startsAt.localeCompare(b.startsAt));

      const icsText = generateIcsCalendar({
        calendarName: `${labName} Rezervasyon Takvimi`,
        events,
      });

      const safeCode = labCode.replace(/[^A-Za-z0-9_-]/g, '_');
      return {
        icsText,
        eventCount: events.length,
        fileName: `${safeCode}-reservations-${filters.scope}.ics`,
      };
    }
  );
}

export async function deleteBookableResource(
  pool: DbPool,
  actor: ResourceActor,
  resourceId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_RESOURCE_DELETE',
      'Rezerve edilebilir kaynağı kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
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
           FROM public.bookable_resources
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [resourceId, actor.labId]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Silinecek kaynak bulunamadı.');
        }

        const depRes = await client.query<{ reservations: number; series: number }>(
          `SELECT
             (SELECT COUNT(*)::int FROM public.resource_reservations WHERE resource_id = $1 AND lab_id = $2) AS reservations,
             (SELECT COUNT(*)::int FROM public.resource_reservation_series WHERE resource_id = $1 AND lab_id = $2) AS series`,
          [resourceId, actor.labId]
        );
        const c = depRes.rows[0] ?? { reservations: 0, series: 0 };
        const dependencies: Record<string, number> = {};
        if (c.reservations > 0) dependencies.reservations = c.reservations;
        if (c.series > 0) dependencies.reservationSeries = c.series;
        const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

        if (totalDependencies > 0 && !options?.force) {
          throw new AppError(
            409,
            'RESOURCE_HAS_DEPENDENCIES',
            `Bu kaynağa bağlı ${totalDependencies} rezervasyon kaydı bulunuyor. Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın veya kaynağı pasif duruma alın.`,
            {
              totalDependencies,
              dependencies,
              canForceDelete: true,
              canArchive: existing.is_active,
            }
          );
        }

        if (options?.force) {
          await client.query(
            `DELETE FROM public.resource_reservations WHERE resource_id = $1 AND lab_id = $2`,
            [resourceId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.resource_reservation_series WHERE resource_id = $1 AND lab_id = $2`,
            [resourceId, actor.labId]
          );
        }

        await client.query(
          `DELETE FROM public.bookable_resources WHERE id = $1 AND lab_id = $2`,
          [resourceId, actor.labId]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'resources.resource.deleted',
          entityType: 'bookable_resource',
          entityId: existing.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            code: existing.code,
            name: existing.name,
            force: Boolean(options?.force),
            cleanedDependencies: dependencies,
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
    mapPgError(error);
  }
}

export async function deleteResourceReservation(
  pool: DbPool,
  actor: ResourceActor,
  reservationId: string
): Promise<{ deletedId: string }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_RESOURCE_RESERVATION_DELETE',
      'Kaynak rezervasyonunu kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const res = await client.query<{ id: string; resource_id: string }>(
          `DELETE FROM public.resource_reservations
           WHERE id = $1 AND lab_id = $2
           RETURNING id, resource_id`,
          [reservationId, actor.labId]
        );
        const deleted = res.rows[0];
        if (!deleted) {
          throw new AppError(404, 'RESOURCE_RESERVATION_NOT_FOUND', 'Silinecek kaynak rezervasyonu bulunamadı.');
        }
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'resources.reservation.deleted',
          entityType: 'resource_reservation',
          entityId: deleted.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: { resourceId: deleted.resource_id },
        });
        return { deletedId: deleted.id };
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import { MAX_RECURRING_OCCURRENCES } from './ics-generator.js';
import {
  cancelResourceReservation,
  createBookableResource,
  createRecurringEquipmentReservations,
  createRecurringResourceReservations,
  createResourceReservation,
  deleteBookableResource,
  deleteResourceReservation,
  exportReservationsCalendarIcs,
  listBookableResources,
  listResourceReservations,
  updateBookableResource,
} from './resources.service.js';

const UuidParamSchema = z.object({
  id: z.string().uuid('Geçerli bir UUID kimliği belirtilmelidir.'),
});

const ReservationIdParamSchema = z.object({
  reservationId: z.string().uuid('Geçerli bir rezervasyon UUID kimliği belirtilmelidir.'),
});

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG formatında olmalıdır.');

const LocalTimeSchema = z
  .string()
  .regex(/^\d{2}:\d{2}(?::\d{2})?$/, 'Saat SS:DD veya SS:DD:sn formatında olmalıdır.');

const IsoTimestampSchema = z
  .string()
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Geçerli bir ISO-8601 tarih/saat girilmelidir.');

const ResourceTypeSchema = z.enum([
  'laminar_hood',
  'growth_chamber',
  'greenhouse_zone',
  'autoclave_room',
  'clean_room',
  'lab_bench',
  'other',
]);

const ResourceStatusSchema = z.enum(['available', 'maintenance', 'out_of_service']);
const ResourceReservationStatusSchema = z.enum(['confirmed', 'cancelled', 'completed']);
const RecurrenceRuleSchema = z.enum(['daily', 'weekly', 'biweekly', 'monthly']);

const ListResourcesQuerySchema = z.object({
  resourceType: ResourceTypeSchema.optional(),
  status: ResourceStatusSchema.optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(200).optional(),
});

const CreateResourceSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(240),
  resourceType: ResourceTypeSchema,
  locationId: z.string().uuid().nullable().optional(),
  equipmentId: z.string().uuid().nullable().optional(),
  capacity: z.coerce.number().int().positive().max(10000).nullable().optional(),
  status: ResourceStatusSchema.optional(),
  bookingNotes: z.string().trim().max(4000).nullable().optional(),
  isActive: z.boolean().optional(),
});

const UpdateResourceSchema = CreateResourceSchema.omit({ code: true }).partial();

const ListResourceReservationsQuerySchema = z.object({
  from: IsoTimestampSchema.optional(),
  to: IsoTimestampSchema.optional(),
  status: ResourceReservationStatusSchema.optional(),
});

const CreateResourceReservationSchema = z.object({
  title: z.string().trim().min(1).max(240),
  purpose: z.string().trim().min(1).max(2000),
  startsAt: IsoTimestampSchema,
  endsAt: IsoTimestampSchema,
  projectId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const BaseRecurringSchema = z.object({
  title: z.string().trim().min(1).max(240),
  purpose: z.string().trim().min(1).max(2000),
  projectId: z.string().uuid().nullable().optional(),
  recurrenceRule: RecurrenceRuleSchema,
  intervalValue: z.coerce.number().int().min(1).max(12).optional(),
  daysOfWeek: z.array(z.coerce.number().int().min(0).max(6)).max(7).nullable().optional(),
  seriesStartDate: IsoDateSchema,
  seriesEndDate: IsoDateSchema.nullable().optional(),
  occurrenceCount: z.coerce.number().int().min(1).max(MAX_RECURRING_OCCURRENCES).nullable().optional(),
  startTimeLocal: LocalTimeSchema,
  endTimeLocal: LocalTimeSchema,
  timezoneOffsetMinutes: z.coerce.number().int().min(-720).max(840).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  skipConflicts: z.boolean().optional(),
});

const CreateRecurringResourceSchema = BaseRecurringSchema.extend({
  resourceId: z.string().uuid(),
});

const CalendarIcsQuerySchema = z.object({
  scope: z.enum(['mine', 'lab']).optional(),
  resourceId: z.string().uuid().optional(),
  equipmentId: z.string().uuid().optional(),
  from: IsoTimestampSchema.optional(),
  to: IsoTimestampSchema.optional(),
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

export async function registerResourceRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  const actorFrom = (request: {
    sessionContext?: {
      tokenHash: string;
      user: { id: string };
      activeLab: { id: string; role: import('../labs/labs.types.js').LabRole };
    };
    ip: string;
  }) => {
    const auth = request.sessionContext;
    if (!auth) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum gerekli.');
    }
    return {
      sessionTokenHash: auth.tokenHash,
      userId: auth.user.id,
      labId: auth.activeLab.id,
      role: auth.activeLab.role,
      ipAddress: request.ip ?? null,
    };
  };

  // List bookable resources
  app.get('/resources', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(ListResourcesQuerySchema, request.query);
    const items = await listBookableResources(deps.pool, actorFrom(request), {
      resourceType: q.resourceType,
      status: q.status,
      includeInactive: q.includeInactive === 'true',
      search: q.search,
    });
    return { lab: request.sessionContext!.activeLab, items };
  });

  // Create bookable resource
  app.post('/resources', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateResourceSchema, request.body);
    const resource = await createBookableResource(deps.pool, actorFrom(request), {
      code: body.code,
      name: body.name,
      resourceType: body.resourceType,
      locationId: body.locationId ?? null,
      equipmentId: body.equipmentId ?? null,
      capacity: body.capacity ?? null,
      ...(body.status !== undefined ? { status: body.status } : {}),
      bookingNotes: body.bookingNotes ?? null,
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
    });
    return reply.status(201).send({ resource });
  });

  // Recurring resource reservations (register static path before :id param routes)
  app.post(
    '/resources/reservations/recurring',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const body = parseOrThrow(CreateRecurringResourceSchema, request.body);
      const result = await createRecurringResourceReservations(
        deps.pool,
        actorFrom(request),
        body.resourceId,
        {
          title: body.title,
          purpose: body.purpose,
          projectId: body.projectId ?? null,
          recurrenceRule: body.recurrenceRule,
          ...(body.intervalValue !== undefined ? { intervalValue: body.intervalValue } : {}),
          daysOfWeek: body.daysOfWeek ?? null,
          seriesStartDate: body.seriesStartDate,
          seriesEndDate: body.seriesEndDate ?? null,
          occurrenceCount: body.occurrenceCount ?? null,
          startTimeLocal: body.startTimeLocal,
          endTimeLocal: body.endTimeLocal,
          ...(body.timezoneOffsetMinutes !== undefined
            ? { timezoneOffsetMinutes: body.timezoneOffsetMinutes }
            : {}),
          notes: body.notes ?? null,
          ...(body.skipConflicts !== undefined ? { skipConflicts: body.skipConflicts } : {}),
        }
      );
      return reply.status(201).send(result);
    }
  );

  // Cancel resource reservation
  app.post(
    '/resources/reservations/:reservationId/cancel',
    { preHandler: [requireAuth] },
    async (request) => {
      const { reservationId } = parseOrThrow(ReservationIdParamSchema, request.params);
      const reservation = await cancelResourceReservation(
        deps.pool,
        actorFrom(request),
        reservationId
      );
      return { reservation };
    }
  );

  // Update bookable resource
  app.patch('/resources/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateResourceSchema, request.body);
    const resource = await updateBookableResource(deps.pool, actorFrom(request), id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.resourceType !== undefined ? { resourceType: body.resourceType } : {}),
      ...(body.locationId !== undefined ? { locationId: body.locationId } : {}),
      ...(body.equipmentId !== undefined ? { equipmentId: body.equipmentId } : {}),
      ...(body.capacity !== undefined ? { capacity: body.capacity } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.bookingNotes !== undefined ? { bookingNotes: body.bookingNotes } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
    });
    return { resource };
  });

  // List reservations for a resource
  app.get('/resources/:id/reservations', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const q = parseOrThrow(ListResourceReservationsQuerySchema, request.query);
    const items = await listResourceReservations(deps.pool, actorFrom(request), id, {
      from: q.from,
      to: q.to,
      status: q.status,
    });
    return { lab: request.sessionContext!.activeLab, items };
  });

  // Create single reservation for a resource
  app.post(
    '/resources/:id/reservations',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const { id } = parseOrThrow(UuidParamSchema, request.params);
      const body = parseOrThrow(CreateResourceReservationSchema, request.body);
      const reservation = await createResourceReservation(deps.pool, actorFrom(request), id, {
        title: body.title,
        purpose: body.purpose,
        startsAt: body.startsAt,
        endsAt: body.endsAt,
        projectId: body.projectId ?? null,
        notes: body.notes ?? null,
      });
      return reply.status(201).send({ reservation });
    }
  );

  // Recurring equipment reservations
  app.post(
    '/equipment/:id/reservations/recurring',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const { id } = parseOrThrow(UuidParamSchema, request.params);
      const body = parseOrThrow(BaseRecurringSchema, request.body);
      const result = await createRecurringEquipmentReservations(
        deps.pool,
        actorFrom(request),
        id,
        {
          title: body.title,
          purpose: body.purpose,
          projectId: body.projectId ?? null,
          recurrenceRule: body.recurrenceRule,
          ...(body.intervalValue !== undefined ? { intervalValue: body.intervalValue } : {}),
          daysOfWeek: body.daysOfWeek ?? null,
          seriesStartDate: body.seriesStartDate,
          seriesEndDate: body.seriesEndDate ?? null,
          occurrenceCount: body.occurrenceCount ?? null,
          startTimeLocal: body.startTimeLocal,
          endTimeLocal: body.endTimeLocal,
          ...(body.timezoneOffsetMinutes !== undefined
            ? { timezoneOffsetMinutes: body.timezoneOffsetMinutes }
            : {}),
          notes: body.notes ?? null,
          ...(body.skipConflicts !== undefined ? { skipConflicts: body.skipConflicts } : {}),
        }
      );
      return reply.status(201).send(result);
    }
  );

  // RFC 5545 .ics calendar export for resources and/or equipment
  app.get('/reservations/calendar.ics', { preHandler: [requireAuth] }, async (request, reply) => {
    const q = parseOrThrow(CalendarIcsQuerySchema, request.query);
    const exported = await exportReservationsCalendarIcs(deps.pool, actorFrom(request), {
      scope: q.scope ?? 'lab',
      resourceId: q.resourceId,
      equipmentId: q.equipmentId,
      from: q.from,
      to: q.to,
    });

    return reply
      .header('Content-Type', 'text/calendar; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${exported.fileName}"`)
      .send(exported.icsText);
  });

  app.delete('/resources/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteBookableResource(deps.pool, actorFrom(request), id, { force });
  });

  app.delete(
    '/resources/reservations/:reservationId',
    { preHandler: [requireAuth] },
    async (request) => {
      const { reservationId } = parseOrThrow(ReservationIdParamSchema, request.params);
      return deleteResourceReservation(deps.pool, actorFrom(request), reservationId);
    }
  );
}

export type BookableResourceType =
  | 'laminar_hood'
  | 'growth_chamber'
  | 'greenhouse_zone'
  | 'autoclave_room'
  | 'clean_room'
  | 'lab_bench'
  | 'other';

export type BookableResourceStatus = 'available' | 'maintenance' | 'out_of_service';

export type RecurrenceRule = 'daily' | 'weekly' | 'biweekly' | 'monthly';

export type ResourceReservationStatus = 'confirmed' | 'cancelled' | 'completed';

export interface BookableResourceItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  resourceType: BookableResourceType;
  locationId: string | null;
  locationName: string | null;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  capacity: number | null;
  status: BookableResourceStatus;
  bookingNotes: string | null;
  isActive: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  upcomingReservationCount: number;
}

export interface ResourceReservationItem {
  id: string;
  labId: string;
  resourceId: string;
  resourceCode: string;
  resourceName: string;
  resourceType: BookableResourceType;
  seriesId: string | null;
  reservedByUserId: string;
  reservedByName: string;
  projectId: string | null;
  projectCode: string | null;
  title: string;
  purpose: string;
  startsAt: string;
  endsAt: string;
  status: ResourceReservationStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationSeriesItem {
  id: string;
  labId: string;
  targetType: 'resource' | 'equipment';
  resourceId: string | null;
  equipmentId: string | null;
  title: string;
  purpose: string;
  projectId: string | null;
  recurrenceRule: RecurrenceRule;
  intervalValue: number;
  daysOfWeek: number[] | null;
  seriesStartDate: string;
  seriesEndDate: string | null;
  occurrenceCount: number | null;
  startTimeLocal: string;
  endTimeLocal: string;
  createdBy: string;
  createdAt: string;
}

export interface RecurringConflictItem {
  date: string;
  startsAt: string;
  endsAt: string;
  conflictingReservationId: string;
  conflictingTitle: string;
}

export interface RecurringReservationResult<TReservation> {
  series: ReservationSeriesItem | null;
  reservations: TReservation[];
  createdCount: number;
  skippedCount: number;
  skippedConflicts: RecurringConflictItem[];
}

export interface CreateBookableResourceInput {
  code: string;
  name: string;
  resourceType: BookableResourceType;
  locationId?: string | null;
  equipmentId?: string | null;
  capacity?: number | null;
  status?: BookableResourceStatus;
  bookingNotes?: string | null;
  isActive?: boolean;
}

export interface UpdateBookableResourceInput {
  name?: string;
  resourceType?: BookableResourceType;
  locationId?: string | null;
  equipmentId?: string | null;
  capacity?: number | null;
  status?: BookableResourceStatus;
  bookingNotes?: string | null;
  isActive?: boolean;
}

export interface CreateResourceReservationInput {
  title: string;
  purpose: string;
  startsAt: string;
  endsAt: string;
  projectId?: string | null;
  notes?: string | null;
}

export interface CreateRecurringReservationInput {
  title: string;
  purpose: string;
  projectId?: string | null;
  recurrenceRule: RecurrenceRule;
  intervalValue?: number;
  daysOfWeek?: number[] | null;
  seriesStartDate: string;
  seriesEndDate?: string | null;
  occurrenceCount?: number | null;
  startTimeLocal: string;
  endTimeLocal: string;
  timezoneOffsetMinutes?: number;
  notes?: string | null;
  skipConflicts?: boolean;
}

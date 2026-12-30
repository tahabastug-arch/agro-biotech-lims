import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import type {
  CalibrationAcceptanceStatus,
  CompleteEquipmentUsageInput,
  ComputedCalibrationStatus,
  CreateCalibrationInput,
  CreateEquipmentInput,
  CreateMaintenanceInput,
  CreateReservationInput,
  EquipmentAlertsSummary,
  EquipmentCalibrationItem,
  EquipmentDetailItem,
  EquipmentMaintenanceItem,
  EquipmentPaginationMeta,
  EquipmentReservationItem,
  EquipmentStatus,
  EquipmentSummaryItem,
  EquipmentUsageLogItem,
  EquipmentUsageStatus,
  EquipmentWriteActorParams,
  MaintenanceType,
  ReservationStatus,
  StartEquipmentUsageInput,
  UpdateEquipmentInput,
} from './equipment.types.js';

const ALERT_WINDOW_DAYS = 30;

interface EquipmentRow {
  id: string;
  lab_id: string;
  equipment_code: string;
  name: string;
  category: string;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  manufacturer: string | null;
  supplier: string | null;
  purchase_date: Date | string | null;
  installation_date: Date | string | null;
  warranty_end_date: Date | string | null;
  storage_location_id: string | null;
  storage_location_name: string | null;
  physical_location: string | null;
  responsible_user_id: string | null;
  responsible_user_name: string | null;
  technical_specs: string | null;
  usage_instructions: string | null;
  description: string | null;
  metadata: Record<string, unknown>;
  requires_calibration: boolean;
  calibration_interval_days: number | null;
  maintenance_interval_days: number | null;
  status: EquipmentStatus;
  is_archived: boolean;
  archived_at: Date | string | null;
  calibration_status: ComputedCalibrationStatus;
  next_calibration_date: Date | string | null;
  next_maintenance_date: Date | string | null;
  is_maintenance_due_soon: boolean;
  is_maintenance_overdue: boolean;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ReservationRow {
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
  status: ReservationStatus;
  reviewed_by_user_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: Date | string | null;
  rejection_reason: string | null;
  cancelled_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface MaintenanceRow {
  id: string;
  lab_id: string;
  equipment_id: string;
  equipment_code: string;
  equipment_name: string;
  maintenance_type: MaintenanceType;
  reason: string;
  start_date: Date | string;
  end_date: Date | string | null;
  performed_by: string;
  actions_taken: string;
  replaced_parts: string | null;
  cost: string | number | null;
  outcome: string;
  next_maintenance_date: Date | string | null;
  notes: string | null;
  stock_movement_id: string | null;
  stock_item_code: string | null;
  stock_item_name: string | null;
  stock_lot_number: string | null;
  stock_quantity: string | number | null;
  stock_unit: string | null;
  is_correction: boolean;
  corrects_record_id: string | null;
  correction_reason: string | null;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
}

interface CalibrationRow {
  id: string;
  lab_id: string;
  equipment_id: string;
  equipment_code: string;
  equipment_name: string;
  calibration_date: Date | string;
  performed_by: string;
  method: string;
  reference_standard: string;
  result: string;
  acceptance_status: CalibrationAcceptanceStatus;
  certificate_reference: string | null;
  valid_until: Date | string | null;
  next_calibration_date: Date | string | null;
  notes: string | null;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
}

interface UsageLogRow {
  id: string;
  lab_id: string;
  equipment_id: string;
  equipment_code: string;
  equipment_name: string;
  user_id: string;
  user_name: string;
  reservation_id: string | null;
  project_id: string | null;
  project_code: string | null;
  experiment_id: string | null;
  experiment_code: string | null;
  experiment_title: string | null;
  eln_entry_id: string | null;
  eln_entry_code: string | null;
  eln_entry_title: string | null;
  started_at: Date | string;
  ended_at: Date | string | null;
  purpose: string;
  pre_use_condition: string | null;
  post_use_condition: string | null;
  notes: string | null;
  status: EquipmentUsageStatus;
  created_at: Date | string;
}

function toIsoString(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toOptionalIsoString(v: Date | string | null): string | null {
  return v === null ? null : toIsoString(v);
}

function toOptionalDateString(v: Date | string | null): string | null {
  if (v === null) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function assertCanWriteEquipment(role: LabRole): void {
  if (role === 'viewer') {
    throw new AppError(
      403,
      'FORBIDDEN_EQUIPMENT_WRITE',
      'İzleyici (viewer) rolü cihaz, rezervasyon, bakım veya kullanım kaydı oluşturamaz.'
    );
  }
}

function assertCanApproveReservation(role: LabRole): void {
  if (role !== 'lab_admin' && role !== 'principal_investigator') {
    throw new AppError(
      403,
      'FORBIDDEN_RESERVATION_REVIEW',
      'Rezervasyon onaylama veya reddetme işlemi yalnızca Laboratuvar Yöneticisi veya Baş Araştırmacı (PI) tarafından yapılabilir.'
    );
  }
}

function mapPgError(error: unknown): never {
  if (error instanceof AppError) throw error;
  const pgErr = error as { code?: string; constraint?: string; message?: string };
  const msg = pgErr?.message ?? '';

  if (pgErr?.code === '23505') {
    if (pgErr.constraint === 'uq_equipment_lab_code') {
      throw new AppError(409, 'EQUIPMENT_CODE_EXISTS', 'Bu laboratuvarda aynı cihaz kodu zaten mevcut.');
    }
    if (pgErr.constraint === 'uq_equipment_lab_serial_number') {
      throw new AppError(409, 'EQUIPMENT_SERIAL_EXISTS', 'Bu laboratuvarda aynı seri numarasına sahip başka bir cihaz mevcut.');
    }
  }
  if (msg.includes('RESERVATION_TIME_CONFLICT')) {
    throw new AppError(409, 'RESERVATION_TIME_CONFLICT', 'Seçilen zaman aralığı mevcut onaylı bir rezervasyon ile çakışıyor.');
  }
  if (msg.includes('EQUIPMENT_NOT_RESERVABLE')) {
    throw new AppError(409, 'EQUIPMENT_NOT_RESERVABLE', 'Cihaz bakımda, arızalı, kalibrasyonda veya kullanım dışı olduğu için rezerve edilemez.');
  }
  if (msg.includes('EQUIPMENT_NOT_AVAILABLE_FOR_USE')) {
    throw new AppError(409, 'EQUIPMENT_NOT_AVAILABLE_FOR_USE', 'Cihaz yalnızca aktif durumdayken kullanıma açılabilir.');
  }
  if (msg.includes('EQUIPMENT_CALIBRATION_INVALID')) {
    throw new AppError(409, 'EQUIPMENT_CALIBRATION_INVALID', 'Kalibrasyonu süresi geçmiş veya başarısız cihaz kullanıma açılamaz.');
  }
  if (msg.includes('INSUFFICIENT_STOCK')) {
    throw new AppError(409, 'INSUFFICIENT_STOCK', 'Seçilen yedek parça veya sarf malzemesi lot stoğu yetersiz.');
  }
  if (msg.includes('COMPLETED_USAGE_LOG_IMMUTABLE')) {
    throw new AppError(409, 'COMPLETED_USAGE_LOG_IMMUTABLE', 'Tamamlanmış kullanım kaydı değiştirilemez.');
  }
  if (pgErr?.code === '23503') {
    throw new AppError(400, 'INVALID_EQUIPMENT_REFERENCE', 'Belirtilen cihaz, konum, proje, deney veya ELN referansı geçersiz.');
  }
  throw error;
}

function mapEquipmentRow(row: EquipmentRow): EquipmentSummaryItem {
  return {
    id: row.id,
    labId: row.lab_id,
    equipmentCode: row.equipment_code,
    name: row.name,
    category: row.category,
    brand: row.brand,
    model: row.model,
    serialNumber: row.serial_number,
    manufacturer: row.manufacturer,
    supplier: row.supplier,
    purchaseDate: toOptionalDateString(row.purchase_date),
    installationDate: toOptionalDateString(row.installation_date),
    warrantyEndDate: toOptionalDateString(row.warranty_end_date),
    storageLocationId: row.storage_location_id,
    storageLocationName: row.storage_location_name,
    physicalLocation: row.physical_location,
    responsibleUserId: row.responsible_user_id,
    responsibleUserName: row.responsible_user_name,
    technicalSpecs: row.technical_specs,
    usageInstructions: row.usage_instructions,
    description: row.description,
    metadata: row.metadata ?? {},
    requiresCalibration: row.requires_calibration,
    calibrationIntervalDays: row.calibration_interval_days,
    maintenanceIntervalDays: row.maintenance_interval_days,
    status: row.status,
    isArchived: row.is_archived,
    archivedAt: toOptionalIsoString(row.archived_at),
    calibrationStatus: row.calibration_status,
    nextCalibrationDate: toOptionalDateString(row.next_calibration_date),
    nextMaintenanceDate: toOptionalDateString(row.next_maintenance_date),
    isMaintenanceDueSoon: Boolean(row.is_maintenance_due_soon),
    isMaintenanceOverdue: Boolean(row.is_maintenance_overdue),
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapReservationRow(row: ReservationRow): EquipmentReservationItem {
  return {
    id: row.id,
    labId: row.lab_id,
    equipmentId: row.equipment_id,
    equipmentCode: row.equipment_code,
    equipmentName: row.equipment_name,
    reservedByUserId: row.reserved_by_user_id,
    reservedByName: row.reserved_by_name,
    startTime: toIsoString(row.start_time),
    endTime: toIsoString(row.end_time),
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
    reviewedAt: toOptionalIsoString(row.reviewed_at),
    rejectionReason: row.rejection_reason,
    cancelledAt: toOptionalIsoString(row.cancelled_at),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapMaintenanceRow(row: MaintenanceRow): EquipmentMaintenanceItem {
  return {
    id: row.id,
    labId: row.lab_id,
    equipmentId: row.equipment_id,
    equipmentCode: row.equipment_code,
    equipmentName: row.equipment_name,
    maintenanceType: row.maintenance_type,
    reason: row.reason,
    startDate: toOptionalDateString(row.start_date)!,
    endDate: toOptionalDateString(row.end_date),
    performedBy: row.performed_by,
    actionsTaken: row.actions_taken,
    replacedParts: row.replaced_parts,
    cost: row.cost === null ? null : Number(row.cost),
    outcome: row.outcome,
    nextMaintenanceDate: toOptionalDateString(row.next_maintenance_date),
    notes: row.notes,
    stockMovementId: row.stock_movement_id,
    stockItemCode: row.stock_item_code,
    stockItemName: row.stock_item_name,
    stockLotNumber: row.stock_lot_number,
    stockQuantity: row.stock_quantity === null ? null : Number(row.stock_quantity),
    stockUnit: row.stock_unit,
    isCorrection: row.is_correction,
    correctsRecordId: row.corrects_record_id,
    correctionReason: row.correction_reason,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIsoString(row.created_at),
  };
}

function mapCalibrationRow(row: CalibrationRow): EquipmentCalibrationItem {
  return {
    id: row.id,
    labId: row.lab_id,
    equipmentId: row.equipment_id,
    equipmentCode: row.equipment_code,
    equipmentName: row.equipment_name,
    calibrationDate: toOptionalDateString(row.calibration_date)!,
    performedBy: row.performed_by,
    method: row.method,
    referenceStandard: row.reference_standard,
    result: row.result,
    acceptanceStatus: row.acceptance_status,
    certificateReference: row.certificate_reference,
    validUntil: toOptionalDateString(row.valid_until),
    nextCalibrationDate: toOptionalDateString(row.next_calibration_date),
    notes: row.notes,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIsoString(row.created_at),
  };
}

function mapUsageLogRow(row: UsageLogRow): EquipmentUsageLogItem {
  return {
    id: row.id,
    labId: row.lab_id,
    equipmentId: row.equipment_id,
    equipmentCode: row.equipment_code,
    equipmentName: row.equipment_name,
    userId: row.user_id,
    userName: row.user_name,
    reservationId: row.reservation_id,
    projectId: row.project_id,
    projectCode: row.project_code,
    experimentId: row.experiment_id,
    experimentCode: row.experiment_code,
    experimentTitle: row.experiment_title,
    elnEntryId: row.eln_entry_id,
    elnEntryCode: row.eln_entry_code,
    elnEntryTitle: row.eln_entry_title,
    startedAt: toIsoString(row.started_at),
    endedAt: toOptionalIsoString(row.ended_at),
    purpose: row.purpose,
    preUseCondition: row.pre_use_condition,
    postUseCondition: row.post_use_condition,
    notes: row.notes,
    status: row.status,
    createdAt: toIsoString(row.created_at),
  };
}

const EQUIPMENT_SUMMARY_SELECT = `
  SELECT
    eq.id,
    eq.lab_id,
    eq.equipment_code,
    eq.name,
    eq.category,
    eq.brand,
    eq.model,
    eq.serial_number,
    eq.manufacturer,
    eq.supplier,
    eq.purchase_date,
    eq.installation_date,
    eq.warranty_end_date,
    eq.storage_location_id,
    sl.name AS storage_location_name,
    eq.physical_location,
    eq.responsible_user_id,
    resp_u.full_name AS responsible_user_name,
    eq.technical_specs,
    eq.usage_instructions,
    eq.description,
    eq.metadata,
    eq.requires_calibration,
    eq.calibration_interval_days,
    eq.maintenance_interval_days,
    eq.status,
    eq.is_archived,
    eq.archived_at,
    CASE
      WHEN eq.requires_calibration = false THEN 'not_required'
      WHEN last_cal.id IS NULL THEN 'expired'
      WHEN last_cal.acceptance_status = 'failed' THEN 'failed'
      WHEN last_cal.valid_until IS NOT NULL AND last_cal.valid_until < CURRENT_DATE THEN 'expired'
      WHEN COALESCE(last_cal.valid_until, last_cal.next_calibration_date) IS NOT NULL
           AND COALESCE(last_cal.valid_until, last_cal.next_calibration_date) <= (CURRENT_DATE + ${ALERT_WINDOW_DAYS} * INTERVAL '1 day')::date THEN 'expiring_soon'
      ELSE 'valid'
    END AS calibration_status,
    COALESCE(last_cal.next_calibration_date, last_cal.valid_until) AS next_calibration_date,
    last_maint.next_maintenance_date,
    (
      eq.is_archived = false
      AND last_maint.next_maintenance_date IS NOT NULL
      AND last_maint.next_maintenance_date >= CURRENT_DATE
      AND last_maint.next_maintenance_date <= (CURRENT_DATE + ${ALERT_WINDOW_DAYS} * INTERVAL '1 day')::date
    ) AS is_maintenance_due_soon,
    (
      eq.is_archived = false
      AND last_maint.next_maintenance_date IS NOT NULL
      AND last_maint.next_maintenance_date < CURRENT_DATE
    ) AS is_maintenance_overdue,
    eq.created_by_user_id,
    cr_u.full_name AS created_by_name,
    eq.created_at,
    eq.updated_at
  FROM public.equipment eq
  JOIN public.users cr_u ON cr_u.id = eq.created_by_user_id
  LEFT JOIN public.users resp_u ON resp_u.id = eq.responsible_user_id
  LEFT JOIN public.storage_locations sl ON sl.id = eq.storage_location_id AND sl.lab_id = eq.lab_id
  LEFT JOIN LATERAL (
    SELECT c.id, c.acceptance_status, c.valid_until, c.next_calibration_date
    FROM public.equipment_calibration_records c
    WHERE c.equipment_id = eq.id AND c.lab_id = eq.lab_id
    ORDER BY c.calibration_date DESC, c.created_at DESC
    LIMIT 1
  ) last_cal ON true
  LEFT JOIN LATERAL (
    SELECT m.next_maintenance_date
    FROM public.equipment_maintenance_records m
    WHERE m.equipment_id = eq.id AND m.lab_id = eq.lab_id AND m.is_correction = false
    ORDER BY m.start_date DESC, m.created_at DESC
    LIMIT 1
  ) last_maint ON true
`;

const RESERVATION_SELECT = `
  SELECT
    r.id, r.lab_id, r.equipment_id, eq.equipment_code, eq.name AS equipment_name,
    r.reserved_by_user_id, res_u.full_name AS reserved_by_name,
    r.start_time, r.end_time,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(r.lab_id, r.project_id, r.activity_id, r.experiment_id, NULL)
      THEN r.purpose ELSE '[Kısıtlı Çalışma]' END AS purpose,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(r.lab_id, r.project_id, r.activity_id, r.experiment_id, NULL)
      THEN r.project_id ELSE NULL END AS project_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(r.lab_id, r.project_id, r.activity_id, r.experiment_id, NULL)
      THEN p.code ELSE NULL END AS project_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(r.lab_id, r.project_id, r.activity_id, r.experiment_id, NULL)
      THEN r.experiment_id ELSE NULL END AS experiment_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(r.lab_id, r.project_id, r.activity_id, r.experiment_id, NULL)
      THEN e.experiment_code ELSE NULL END AS experiment_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(r.lab_id, r.project_id, r.activity_id, r.experiment_id, NULL)
      THEN e.title ELSE NULL END AS experiment_title,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(r.lab_id, r.project_id, r.activity_id, r.experiment_id, NULL)
      THEN r.notes ELSE NULL END AS notes,
    r.status, r.reviewed_by_user_id, rev_u.full_name AS reviewed_by_name,
    r.reviewed_at, r.rejection_reason, r.cancelled_at, r.created_at, r.updated_at
  FROM public.equipment_reservations r
  JOIN public.equipment eq ON eq.id = r.equipment_id AND eq.lab_id = r.lab_id
  JOIN public.users res_u ON res_u.id = r.reserved_by_user_id
  LEFT JOIN public.users rev_u ON rev_u.id = r.reviewed_by_user_id
  LEFT JOIN public.projects p ON p.id = r.project_id AND p.lab_id = r.lab_id
  LEFT JOIN public.experiments e ON e.id = r.experiment_id AND e.lab_id = r.lab_id
`;

const MAINTENANCE_SELECT = `
  SELECT
    m.id, m.lab_id, m.equipment_id, eq.equipment_code, eq.name AS equipment_name,
    m.maintenance_type, m.reason, m.start_date, m.end_date, m.performed_by,
    m.actions_taken, m.replaced_parts, m.cost, m.outcome, m.next_maintenance_date,
    m.notes, m.stock_movement_id,
    inv.item_code AS stock_item_code, inv.name AS stock_item_name,
    lot.lot_number AS stock_lot_number, sm.quantity AS stock_quantity, sm.unit AS stock_unit,
    m.is_correction, m.corrects_record_id, m.correction_reason,
    m.created_by_user_id, u.full_name AS created_by_name, m.created_at
  FROM public.equipment_maintenance_records m
  JOIN public.equipment eq ON eq.id = m.equipment_id AND eq.lab_id = m.lab_id
  JOIN public.users u ON u.id = m.created_by_user_id
  LEFT JOIN public.inventory_stock_movements sm ON sm.id = m.stock_movement_id AND sm.lab_id = m.lab_id
  LEFT JOIN public.inventory_items inv ON inv.id = sm.inventory_item_id AND inv.lab_id = sm.lab_id
  LEFT JOIN public.inventory_lots lot ON lot.id = sm.lot_id AND lot.lab_id = sm.lab_id
`;

const CALIBRATION_SELECT = `
  SELECT
    c.id, c.lab_id, c.equipment_id, eq.equipment_code, eq.name AS equipment_name,
    c.calibration_date, c.performed_by, c.method, c.reference_standard,
    c.result, c.acceptance_status, c.certificate_reference,
    c.valid_until, c.next_calibration_date, c.notes,
    c.created_by_user_id, u.full_name AS created_by_name, c.created_at
  FROM public.equipment_calibration_records c
  JOIN public.equipment eq ON eq.id = c.equipment_id AND eq.lab_id = c.lab_id
  JOIN public.users u ON u.id = c.created_by_user_id
`;

const USAGE_LOG_SELECT = `
  SELECT
    ul.id, ul.lab_id, ul.equipment_id, eq.equipment_code, eq.name AS equipment_name,
    ul.user_id, u.full_name AS user_name, ul.reservation_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN ul.project_id ELSE NULL END AS project_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN p.code ELSE NULL END AS project_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN ul.experiment_id ELSE NULL END AS experiment_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN e.experiment_code ELSE NULL END AS experiment_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN e.title ELSE NULL END AS experiment_title,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN ul.eln_entry_id ELSE NULL END AS eln_entry_id,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN eln.entry_code ELSE NULL END AS eln_entry_code,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN eln.title ELSE NULL END AS eln_entry_title,
    ul.started_at, ul.ended_at,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN ul.purpose ELSE '[Kısıtlı Çalışma]' END AS purpose,
    ul.pre_use_condition, ul.post_use_condition,
    CASE WHEN public.app_can_read_associated_refs_in_current_lab(ul.lab_id, ul.project_id, ul.activity_id, ul.experiment_id, ul.eln_entry_id)
      THEN ul.notes ELSE NULL END AS notes,
    ul.status, ul.created_at
  FROM public.equipment_usage_logs ul
  JOIN public.equipment eq ON eq.id = ul.equipment_id AND eq.lab_id = ul.lab_id
  JOIN public.users u ON u.id = ul.user_id
  LEFT JOIN public.projects p ON p.id = ul.project_id AND p.lab_id = ul.lab_id
  LEFT JOIN public.experiments e ON e.id = ul.experiment_id AND e.lab_id = ul.lab_id
  LEFT JOIN public.eln_entries eln ON eln.id = ul.eln_entry_id AND eln.lab_id = ul.lab_id
`;

async function fetchEquipmentSummaryById(
  client: DbClient,
  labId: string,
  equipmentId: string
): Promise<EquipmentSummaryItem | null> {
  const res = await client.query<EquipmentRow>(
    `${EQUIPMENT_SUMMARY_SELECT} WHERE eq.id = $1 AND eq.lab_id = $2`,
    [equipmentId, labId]
  );
  return res.rows[0] ? mapEquipmentRow(res.rows[0]) : null;
}

export async function listAuthorizedEquipment(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    search?: string;
    category?: string;
    status?: EquipmentStatus;
    calibrationStatus?: ComputedCalibrationStatus;
    maintenanceAlert?: 'due_soon' | 'overdue';
    includeArchived?: boolean;
    sortBy?: 'name' | 'equipmentCode' | 'createdAt';
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }
): Promise<{ items: EquipmentSummaryItem[]; pagination: EquipmentPaginationMeta }> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions = ['base.lab_id = $1'];
      const values: unknown[] = [params.labId];
      let idx = 2;

      if (!params.includeArchived) {
        conditions.push('base.is_archived = false');
      }
      if (params.search && params.search.trim().length > 0) {
        const pattern = `%${params.search.trim()}%`;
        conditions.push(
          `(base.name ILIKE $${idx} OR base.equipment_code ILIKE $${idx} OR COALESCE(base.serial_number, '') ILIKE $${idx} OR COALESCE(base.model, '') ILIKE $${idx})`
        );
        values.push(pattern);
        idx++;
      }
      if (params.category && params.category.trim().length > 0) {
        conditions.push(`base.category = $${idx++}`);
        values.push(params.category.trim());
      }
      if (params.status) {
        conditions.push(`base.status = $${idx++}`);
        values.push(params.status);
      }
      if (params.calibrationStatus) {
        conditions.push(`base.calibration_status = $${idx++}`);
        values.push(params.calibrationStatus);
      }
      if (params.maintenanceAlert === 'due_soon') {
        conditions.push(`base.is_maintenance_due_soon = true`);
      } else if (params.maintenanceAlert === 'overdue') {
        conditions.push(`base.is_maintenance_overdue = true`);
      }

      const sortColumnMap = {
        name: 'base.name',
        equipmentCode: 'base.equipment_code',
        createdAt: 'base.created_at',
      };
      const sortCol = sortColumnMap[params.sortBy ?? 'name'];
      const sortDir = params.sortDir === 'desc' ? 'DESC' : 'ASC';
      const whereClause = conditions.join(' AND ');

      const countRes = await client.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM (${EQUIPMENT_SUMMARY_SELECT}) base WHERE ${whereClause}`,
        values
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const rowsRes = await client.query<EquipmentRow>(
        `SELECT * FROM (${EQUIPMENT_SUMMARY_SELECT}) base
         WHERE ${whereClause}
         ORDER BY ${sortCol} ${sortDir}, base.equipment_code ASC
         LIMIT $${idx++} OFFSET $${idx}`,
        [...values, pageSize, offset]
      );

      return {
        items: rowsRes.rows.map(mapEquipmentRow),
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

export async function getAuthorizedEquipmentById(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string; equipmentId: string }
): Promise<EquipmentDetailItem> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const summary = await fetchEquipmentSummaryById(client, params.labId, params.equipmentId);
      if (!summary) {
        throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Cihaz bulunamadı.');
      }

      const [resRows, maintRows, calRows, usageRows] = await Promise.all([
        client.query<ReservationRow>(
          `${RESERVATION_SELECT}
           WHERE r.equipment_id = $1 AND r.lab_id = $2
           ORDER BY r.start_time DESC
           LIMIT 100`,
          [params.equipmentId, params.labId]
        ),
        client.query<MaintenanceRow>(
          `${MAINTENANCE_SELECT}
           WHERE m.equipment_id = $1 AND m.lab_id = $2
           ORDER BY m.start_date DESC, m.created_at DESC
           LIMIT 100`,
          [params.equipmentId, params.labId]
        ),
        client.query<CalibrationRow>(
          `${CALIBRATION_SELECT}
           WHERE c.equipment_id = $1 AND c.lab_id = $2
           ORDER BY c.calibration_date DESC, c.created_at DESC
           LIMIT 100`,
          [params.equipmentId, params.labId]
        ),
        client.query<UsageLogRow>(
          `${USAGE_LOG_SELECT}
           WHERE ul.equipment_id = $1 AND ul.lab_id = $2
           ORDER BY ul.started_at DESC
           LIMIT 100`,
          [params.equipmentId, params.labId]
        ),
      ]);

      return {
        ...summary,
        reservations: resRows.rows.map(mapReservationRow),
        maintenanceRecords: maintRows.rows.map(mapMaintenanceRow),
        calibrationRecords: calRows.rows.map(mapCalibrationRow),
        usageLogs: usageRows.rows.map(mapUsageLogRow),
      };
    }
  );
}

export async function createAuthorizedEquipment(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  input: CreateEquipmentInput
): Promise<EquipmentSummaryItem> {
  assertCanWriteEquipment(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.equipment (
             lab_id, equipment_code, name, category, brand, model, serial_number,
             manufacturer, supplier, purchase_date, installation_date, warranty_end_date,
             storage_location_id, physical_location, responsible_user_id,
             technical_specs, usage_instructions, description, metadata,
             requires_calibration, calibration_interval_days, maintenance_interval_days,
             status, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12,
             $13, $14, $15,
             $16, $17, $18, $19::jsonb,
             $20, $21, $22,
             $23, $24
           ) RETURNING id`,
          [
            actor.labId,
            input.equipmentCode.trim(),
            input.name.trim(),
            input.category.trim(),
            input.brand?.trim() ?? null,
            input.model?.trim() ?? null,
            input.serialNumber?.trim() ?? null,
            input.manufacturer?.trim() ?? null,
            input.supplier?.trim() ?? null,
            input.purchaseDate ?? null,
            input.installationDate ?? null,
            input.warrantyEndDate ?? null,
            input.storageLocationId ?? null,
            input.physicalLocation?.trim() ?? null,
            input.responsibleUserId ?? null,
            input.technicalSpecs?.trim() ?? null,
            input.usageInstructions?.trim() ?? null,
            input.description?.trim() ?? null,
            JSON.stringify(input.metadata ?? {}),
            input.requiresCalibration ?? false,
            input.calibrationIntervalDays ?? null,
            input.maintenanceIntervalDays ?? null,
            input.status ?? 'active',
            actor.userId,
          ]
        );
        const item = (await fetchEquipmentSummaryById(client, actor.labId, res.rows[0]!.id))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.created',
          entityType: 'equipment',
          entityId: item.id,
          ipAddress: actor.ipAddress,
          metadata: { equipmentCode: item.equipmentCode, name: item.name, status: item.status },
        });
        return item;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateAuthorizedEquipment(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  equipmentId: string,
  input: UpdateEquipmentInput
): Promise<EquipmentSummaryItem> {
  assertCanWriteEquipment(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        const addField = (col: string, val: unknown) => {
          sets.push(`${col} = $${idx++}`);
          values.push(val);
        };

        if (input.name !== undefined) addField('name', input.name.trim());
        if (input.category !== undefined) addField('category', input.category.trim());
        if (input.brand !== undefined) addField('brand', input.brand?.trim() ?? null);
        if (input.model !== undefined) addField('model', input.model?.trim() ?? null);
        if (input.serialNumber !== undefined) addField('serial_number', input.serialNumber?.trim() ?? null);
        if (input.manufacturer !== undefined) addField('manufacturer', input.manufacturer?.trim() ?? null);
        if (input.supplier !== undefined) addField('supplier', input.supplier?.trim() ?? null);
        if (input.purchaseDate !== undefined) addField('purchase_date', input.purchaseDate);
        if (input.installationDate !== undefined) addField('installation_date', input.installationDate);
        if (input.warrantyEndDate !== undefined) addField('warranty_end_date', input.warrantyEndDate);
        if (input.storageLocationId !== undefined) addField('storage_location_id', input.storageLocationId);
        if (input.physicalLocation !== undefined) addField('physical_location', input.physicalLocation?.trim() ?? null);
        if (input.responsibleUserId !== undefined) addField('responsible_user_id', input.responsibleUserId);
        if (input.technicalSpecs !== undefined) addField('technical_specs', input.technicalSpecs?.trim() ?? null);
        if (input.usageInstructions !== undefined) addField('usage_instructions', input.usageInstructions?.trim() ?? null);
        if (input.description !== undefined) addField('description', input.description?.trim() ?? null);
        if (input.metadata !== undefined) {
          sets.push(`metadata = $${idx++}::jsonb`);
          values.push(JSON.stringify(input.metadata));
        }
        if (input.requiresCalibration !== undefined) addField('requires_calibration', input.requiresCalibration);
        if (input.calibrationIntervalDays !== undefined) addField('calibration_interval_days', input.calibrationIntervalDays);
        if (input.maintenanceIntervalDays !== undefined) addField('maintenance_interval_days', input.maintenanceIntervalDays);
        if (input.status !== undefined) addField('status', input.status);

        if (sets.length === 0) {
          throw new AppError(400, 'NO_EQUIPMENT_UPDATES', 'Güncellenecek cihaz alanı belirtilmedi.');
        }

        values.push(equipmentId, actor.labId);
        const updated = await client.query<{ id: string }>(
          `UPDATE public.equipment SET ${sets.join(', ')}
           WHERE id = $${idx++} AND lab_id = $${idx}
           RETURNING id`,
          values
        );
        if (updated.rowCount === 0) {
          throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Cihaz bulunamadı.');
        }

        const item = (await fetchEquipmentSummaryById(client, actor.labId, equipmentId))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: input.status !== undefined ? 'equipment.status_changed' : 'equipment.updated',
          entityType: 'equipment',
          entityId: item.id,
          ipAddress: actor.ipAddress,
          metadata: { equipmentCode: item.equipmentCode, status: item.status },
        });
        return item;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function archiveAuthorizedEquipment(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  equipmentId: string
): Promise<EquipmentSummaryItem> {
  assertCanWriteEquipment(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE public.equipment
         SET is_archived = true, archived_at = COALESCE(archived_at, now()), status = 'retired'
         WHERE id = $1 AND lab_id = $2
         RETURNING id`,
        [equipmentId, actor.labId]
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Cihaz bulunamadı.');
      }
      const item = (await fetchEquipmentSummaryById(client, actor.labId, equipmentId))!;
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'equipment.archived',
        entityType: 'equipment',
        entityId: item.id,
        ipAddress: actor.ipAddress,
        metadata: { equipmentCode: item.equipmentCode },
      });
      return item;
    }
  );
}

export async function unarchiveAuthorizedEquipment(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  equipmentId: string
): Promise<EquipmentSummaryItem> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_EQUIPMENT_UNARCHIVE',
      'Arşivlenmiş cihazı yalnızca laboratuvar yöneticisi (lab_admin) arşivden çıkarabilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE public.equipment
         SET is_archived = false, archived_at = NULL, status = 'active'
         WHERE id = $1 AND lab_id = $2
         RETURNING id`,
        [equipmentId, actor.labId]
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Cihaz bulunamadı.');
      }
      const item = (await fetchEquipmentSummaryById(client, actor.labId, equipmentId))!;
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'equipment.unarchived',
        entityType: 'equipment',
        entityId: item.id,
        ipAddress: actor.ipAddress,
        metadata: { equipmentCode: item.equipmentCode },
      });
      return item;
    }
  );
}

export async function deleteAuthorizedEquipment(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  equipmentId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; equipmentCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_EQUIPMENT_DELETE',
      'Cihaz kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existingRes = await client.query<{
          id: string;
          equipment_code: string;
          name: string;
          is_archived: boolean;
        }>(
          `SELECT id, equipment_code, name, is_archived
           FROM public.equipment
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [equipmentId, actor.labId]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'EQUIPMENT_NOT_FOUND', 'Silinecek cihaz bulunamadı.');
        }

        const depRes = await client.query<{
          reservations: number;
          maintenance: number;
          calibrations: number;
          usage_logs: number;
          bookable_resources: number;
          quality_events: number;
          plant_links: number;
        }>(
          `SELECT
             (SELECT COUNT(*)::int FROM public.equipment_reservations WHERE equipment_id = $1 AND lab_id = $2) AS reservations,
             (SELECT COUNT(*)::int FROM public.equipment_maintenance_records WHERE equipment_id = $1 AND lab_id = $2) AS maintenance,
             (SELECT COUNT(*)::int FROM public.equipment_calibration_records WHERE equipment_id = $1 AND lab_id = $2) AS calibrations,
             (SELECT COUNT(*)::int FROM public.equipment_usage_logs WHERE equipment_id = $1 AND lab_id = $2) AS usage_logs,
             (SELECT COUNT(*)::int FROM public.bookable_resources WHERE equipment_id = $1 AND lab_id = $2) AS bookable_resources,
             (SELECT COUNT(*)::int FROM public.quality_events WHERE equipment_id = $1 AND lab_id = $2) AS quality_events,
             (SELECT COUNT(*)::int FROM public.plant_material_equipment_links WHERE equipment_id = $1 AND lab_id = $2) AS plant_links`,
          [equipmentId, actor.labId]
        );
        const c = depRes.rows[0] ?? {
          reservations: 0,
          maintenance: 0,
          calibrations: 0,
          usage_logs: 0,
          bookable_resources: 0,
          quality_events: 0,
          plant_links: 0,
        };
        const dependencies: Record<string, number> = {};
        if (c.reservations > 0) dependencies.reservations = c.reservations;
        if (c.maintenance > 0) dependencies.maintenanceRecords = c.maintenance;
        if (c.calibrations > 0) dependencies.calibrationRecords = c.calibrations;
        if (c.usage_logs > 0) dependencies.usageLogs = c.usage_logs;
        if (c.bookable_resources > 0) dependencies.bookableResources = c.bookable_resources;
        if (c.quality_events > 0) dependencies.qualityEvents = c.quality_events;
        if (c.plant_links > 0) dependencies.plantMaterialLinks = c.plant_links;

        const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);
        if (totalDependencies > 0 && !options?.force) {
          throw new AppError(
            409,
            'EQUIPMENT_HAS_DEPENDENCIES',
            `Bu cihaza bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
              .map(([k, v]) => `${k}: ${v}`)
              .join(', ')}). Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın veya cihazı arşivleyin.`,
            {
              totalDependencies,
              dependencies,
              canForceDelete: true,
              canArchive: !existing.is_archived,
            }
          );
        }

        if (options?.force) {
          await client.query(
            `UPDATE public.quality_events SET equipment_id = NULL WHERE equipment_id = $1 AND lab_id = $2`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `UPDATE public.bookable_resources SET equipment_id = NULL WHERE equipment_id = $1 AND lab_id = $2`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `UPDATE public.in_vitro_cultures
             SET equipment_id = CASE WHEN equipment_id = $1 THEN NULL ELSE equipment_id END,
                 equipment_usage_log_id = CASE WHEN equipment_usage_log_id IN (SELECT id FROM public.equipment_usage_logs WHERE equipment_id = $1 AND lab_id = $2) THEN NULL ELSE equipment_usage_log_id END
             WHERE lab_id = $2 AND (equipment_id = $1 OR equipment_usage_log_id IN (SELECT id FROM public.equipment_usage_logs WHERE equipment_id = $1 AND lab_id = $2))`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `UPDATE public.synthetic_seed_batches SET equipment_usage_log_id = NULL
             WHERE lab_id = $2 AND equipment_usage_log_id IN (SELECT id FROM public.equipment_usage_logs WHERE equipment_id = $1 AND lab_id = $2)`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `UPDATE public.dataset_observations SET equipment_usage_log_id = NULL
             WHERE lab_id = $2 AND equipment_usage_log_id IN (SELECT id FROM public.equipment_usage_logs WHERE equipment_id = $1 AND lab_id = $2)`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.plant_material_equipment_links WHERE equipment_id = $1 AND lab_id = $2`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.equipment_usage_logs WHERE equipment_id = $1 AND lab_id = $2`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.equipment_reservations WHERE equipment_id = $1 AND lab_id = $2`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.equipment_calibration_records WHERE equipment_id = $1 AND lab_id = $2`,
            [equipmentId, actor.labId]
          );
          await client.query(
            `DELETE FROM public.equipment_maintenance_records WHERE equipment_id = $1 AND lab_id = $2`,
            [equipmentId, actor.labId]
          );
        }

        await client.query(
          `DELETE FROM public.equipment WHERE id = $1 AND lab_id = $2`,
          [equipmentId, actor.labId]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.deleted',
          entityType: 'equipment',
          entityId: existing.id,
          ipAddress: actor.ipAddress,
          metadata: {
            equipmentCode: existing.equipment_code,
            name: existing.name,
            force: Boolean(options?.force),
            cleanedDependencies: dependencies,
          },
        });

        return {
          deletedId: existing.id,
          equipmentCode: existing.equipment_code,
          cleanedDependencies: dependencies,
        };
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function deleteAuthorizedReservation(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  reservationId: string
): Promise<{ deletedId: string }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_RESERVATION_DELETE',
      'Cihaz rezervasyonunu kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existingRes = await client.query<{ id: string; equipment_id: string }>(
          `SELECT id, equipment_id FROM public.equipment_reservations WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
          [reservationId, actor.labId]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Silinecek cihaz rezervasyonu bulunamadı.');
        }
        await client.query(
          `UPDATE public.equipment_usage_logs SET reservation_id = NULL WHERE reservation_id = $1 AND lab_id = $2`,
          [reservationId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.equipment_reservations WHERE id = $1 AND lab_id = $2`,
          [reservationId, actor.labId]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.reservation.deleted',
          entityType: 'equipment_reservation',
          entityId: existing.id,
          ipAddress: actor.ipAddress,
          metadata: { equipmentId: existing.equipment_id },
        });
        return { deletedId: existing.id };
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

// ============================================================================
// Reservations
// ============================================================================

export async function listAuthorizedReservations(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    equipmentId?: string;
    from?: string;
    to?: string;
    status?: ReservationStatus;
  }
): Promise<EquipmentReservationItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions = ['r.lab_id = $1'];
      const values: unknown[] = [params.labId];
      let idx = 2;

      if (params.equipmentId) {
        conditions.push(`r.equipment_id = $${idx++}`);
        values.push(params.equipmentId);
      }
      if (params.status) {
        conditions.push(`r.status = $${idx++}`);
        values.push(params.status);
      }
      if (params.from) {
        conditions.push(`r.end_time >= $${idx++}::timestamptz`);
        values.push(params.from);
      }
      if (params.to) {
        conditions.push(`r.start_time <= $${idx++}::timestamptz`);
        values.push(params.to);
      }

      const res = await client.query<ReservationRow>(
        `${RESERVATION_SELECT}
         WHERE ${conditions.join(' AND ')}
         ORDER BY r.start_time ASC`,
        values
      );
      return res.rows.map(mapReservationRow);
    }
  );
}

async function fetchReservationById(
  client: DbClient,
  labId: string,
  reservationId: string
): Promise<EquipmentReservationItem | null> {
  const res = await client.query<ReservationRow>(
    `${RESERVATION_SELECT} WHERE r.id = $1 AND r.lab_id = $2`,
    [reservationId, labId]
  );
  return res.rows[0] ? mapReservationRow(res.rows[0]) : null;
}

export async function createAuthorizedReservation(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  input: CreateReservationInput
): Promise<EquipmentReservationItem> {
  assertCanWriteEquipment(actor.role);
  if (new Date(input.endTime) <= new Date(input.startTime)) {
    throw new AppError(400, 'INVALID_RESERVATION_RANGE', 'Bitiş zamanı başlangıç zamanından sonra olmalıdır.');
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        let resolvedProjectId = input.projectId ?? null;
        if (input.experimentId) {
          const expRes = await client.query<{ project_id: string }>(
            `SELECT project_id FROM public.experiments WHERE id = $1 AND lab_id = $2`,
            [input.experimentId, actor.labId]
          );
          if (!expRes.rows[0]) {
            throw new AppError(404, 'EXPERIMENT_NOT_FOUND', 'İlişkilendirilecek deney bulunamadı.');
          }
          resolvedProjectId = resolvedProjectId ?? expRes.rows[0].project_id;
        }

        // PI and Lab Admin reservations are auto-approved if no conflict; researchers start as pending (or approved if desired — keeping pending lets approve/reject workflow shine!)
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.equipment_reservations (
             lab_id, equipment_id, reserved_by_user_id, start_time, end_time,
             purpose, project_id, experiment_id, notes, status
           ) VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7, $8, $9, 'pending')
           RETURNING id`,
          [
            actor.labId,
            input.equipmentId,
            actor.userId,
            input.startTime,
            input.endTime,
            input.purpose.trim(),
            resolvedProjectId,
            input.experimentId ?? null,
            input.notes?.trim() ?? null,
          ]
        );

        const reservation = (await fetchReservationById(client, actor.labId, res.rows[0]!.id))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.reservation.created',
          entityType: 'equipment_reservation',
          entityId: reservation.id,
          ipAddress: actor.ipAddress,
          metadata: {
            equipmentId: reservation.equipmentId,
            startTime: reservation.startTime,
            endTime: reservation.endTime,
            status: reservation.status,
          },
        });
        return reservation;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function reviewAuthorizedReservation(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  reservationId: string,
  decision: 'approved' | 'rejected',
  rejectionReason?: string | null
): Promise<EquipmentReservationItem> {
  assertCanApproveReservation(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const existing = await fetchReservationById(client, actor.labId, reservationId);
        if (!existing) {
          throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Rezervasyon bulunamadı.');
        }
        if (existing.status !== 'pending') {
          throw new AppError(409, 'RESERVATION_NOT_PENDING', 'Yalnızca beklemedeki rezervasyonlar onaylanabilir veya reddedilebilir.');
        }

        await client.query(
          `UPDATE public.equipment_reservations
           SET status = $1,
               reviewed_by_user_id = $2,
               reviewed_at = now(),
               rejection_reason = $3
           WHERE id = $4 AND lab_id = $5`,
          [decision, actor.userId, decision === 'rejected' ? (rejectionReason?.trim() ?? null) : null, reservationId, actor.labId]
        );

        const updated = (await fetchReservationById(client, actor.labId, reservationId))!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: decision === 'approved' ? 'equipment.reservation.approved' : 'equipment.reservation.rejected',
          entityType: 'equipment_reservation',
          entityId: updated.id,
          ipAddress: actor.ipAddress,
          metadata: { equipmentId: updated.equipmentId, status: updated.status },
        });
        return updated;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function cancelAuthorizedReservation(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  reservationId: string
): Promise<EquipmentReservationItem> {
  assertCanWriteEquipment(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const existing = await fetchReservationById(client, actor.labId, reservationId);
      if (!existing) {
        throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Rezervasyon bulunamadı.');
      }
      const isReviewer = actor.role === 'lab_admin' || actor.role === 'principal_investigator';
      if (!isReviewer && existing.reservedByUserId !== actor.userId) {
        throw new AppError(403, 'FORBIDDEN_RESERVATION_CANCEL', 'Başka bir kullanıcıya ait rezervasyonu iptal edemezsiniz.');
      }
      if (existing.status !== 'pending' && existing.status !== 'approved') {
        throw new AppError(409, 'RESERVATION_CANNOT_BE_CANCELLED', 'Bu durumdaki rezervasyon iptal edilemez.');
      }

      await client.query(
        `UPDATE public.equipment_reservations
         SET status = 'cancelled', cancelled_at = now()
         WHERE id = $1 AND lab_id = $2`,
        [reservationId, actor.labId]
      );

      const updated = (await fetchReservationById(client, actor.labId, reservationId))!;
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'equipment.reservation.cancelled',
        entityType: 'equipment_reservation',
        entityId: updated.id,
        ipAddress: actor.ipAddress,
        metadata: { equipmentId: updated.equipmentId },
      });
      return updated;
    }
  );
}

// ============================================================================
// Maintenance & Calibration
// ============================================================================

export async function createAuthorizedMaintenanceRecord(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  input: CreateMaintenanceInput
): Promise<EquipmentMaintenanceItem> {
  assertCanWriteEquipment(actor.role);
  if (input.isCorrection && (!input.correctsRecordId || !input.correctionReason?.trim())) {
    throw new AppError(
      400,
      'INVALID_MAINTENANCE_CORRECTION',
      'Düzeltme kaydı için düzeltilen kayıt ID ve düzeltme gerekçesi zorunludur.'
    );
  }
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        let stockMovementId: string | null = null;
        if (input.sparePart) {
          const smRes = await client.query<{ id: string }>(
            `INSERT INTO public.inventory_stock_movements (
               lab_id, inventory_item_id, lot_id, movement_type, direction,
               quantity, unit, performed_by_user_id, notes
             ) VALUES ($1, $2, $3, 'lab_use', -1, $4, $5, $6, $7)
             RETURNING id`,
            [
              actor.labId,
              input.sparePart.inventoryItemId,
              input.sparePart.lotId,
              input.sparePart.quantity,
              input.sparePart.unit.trim(),
              actor.userId,
              `Cihaz bakım tüketimi: ${input.reason.trim()}`,
            ]
          );
          stockMovementId = smRes.rows[0]!.id;
        }

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.equipment_maintenance_records (
             lab_id, equipment_id, maintenance_type, reason, start_date, end_date,
             performed_by, actions_taken, replaced_parts, cost, outcome,
             next_maintenance_date, notes, stock_movement_id,
             is_correction, corrects_record_id, correction_reason, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5::date, $6::date,
             $7, $8, $9, $10, $11,
             $12::date, $13, $14,
             $15, $16, $17, $18
           ) RETURNING id`,
          [
            actor.labId,
            input.equipmentId,
            input.maintenanceType,
            input.reason.trim(),
            input.startDate,
            input.endDate ?? null,
            input.performedBy.trim(),
            input.actionsTaken.trim(),
            input.replacedParts?.trim() ?? null,
            input.cost ?? null,
            input.outcome.trim(),
            input.nextMaintenanceDate ?? null,
            input.notes?.trim() ?? null,
            stockMovementId,
            input.isCorrection ?? false,
            input.correctsRecordId ?? null,
            input.correctionReason?.trim() ?? null,
            actor.userId,
          ]
        );

        if (input.setEquipmentStatus) {
          await client.query(
            `UPDATE public.equipment SET status = $1 WHERE id = $2 AND lab_id = $3`,
            [input.setEquipmentStatus, input.equipmentId, actor.labId]
          );
        }

        const loaded = await client.query<MaintenanceRow>(
          `${MAINTENANCE_SELECT} WHERE m.id = $1 AND m.lab_id = $2`,
          [inserted.rows[0]!.id, actor.labId]
        );
        const record = mapMaintenanceRow(loaded.rows[0]!);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.maintenance.created',
          entityType: 'equipment_maintenance',
          entityId: record.id,
          ipAddress: actor.ipAddress,
          metadata: {
            equipmentId: record.equipmentId,
            maintenanceType: record.maintenanceType,
            stockMovementId: record.stockMovementId,
          },
        });
        return record;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function listAuthorizedMaintenanceRecords(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string; equipmentId?: string }
): Promise<EquipmentMaintenanceItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions = ['m.lab_id = $1'];
      const values: unknown[] = [params.labId];
      if (params.equipmentId) {
        conditions.push('m.equipment_id = $2');
        values.push(params.equipmentId);
      }
      const res = await client.query<MaintenanceRow>(
        `${MAINTENANCE_SELECT} WHERE ${conditions.join(' AND ')} ORDER BY m.start_date DESC, m.created_at DESC LIMIT 100`,
        values
      );
      return res.rows.map(mapMaintenanceRow);
    }
  );
}

export async function createAuthorizedCalibrationRecord(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  input: CreateCalibrationInput
): Promise<EquipmentCalibrationItem> {
  assertCanWriteEquipment(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.equipment_calibration_records (
             lab_id, equipment_id, calibration_date, performed_by, method,
             reference_standard, result, acceptance_status, certificate_reference,
             valid_until, next_calibration_date, notes, created_by_user_id
           ) VALUES (
             $1, $2, $3::date, $4, $5,
             $6, $7, $8, $9,
             $10::date, $11::date, $12, $13
           ) RETURNING id`,
          [
            actor.labId,
            input.equipmentId,
            input.calibrationDate,
            input.performedBy.trim(),
            input.method.trim(),
            input.referenceStandard.trim(),
            input.result.trim(),
            input.acceptanceStatus,
            input.certificateReference?.trim() ?? null,
            input.validUntil ?? null,
            input.nextCalibrationDate ?? null,
            input.notes?.trim() ?? null,
            actor.userId,
          ]
        );

        const loaded = await client.query<CalibrationRow>(
          `${CALIBRATION_SELECT} WHERE c.id = $1 AND c.lab_id = $2`,
          [inserted.rows[0]!.id, actor.labId]
        );
        const record = mapCalibrationRow(loaded.rows[0]!);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.calibration.created',
          entityType: 'equipment_calibration',
          entityId: record.id,
          ipAddress: actor.ipAddress,
          metadata: {
            equipmentId: record.equipmentId,
            acceptanceStatus: record.acceptanceStatus,
            validUntil: record.validUntil,
          },
        });
        return record;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function listAuthorizedCalibrationRecords(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string; equipmentId?: string }
): Promise<EquipmentCalibrationItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions = ['c.lab_id = $1'];
      const values: unknown[] = [params.labId];
      if (params.equipmentId) {
        conditions.push('c.equipment_id = $2');
        values.push(params.equipmentId);
      }
      const res = await client.query<CalibrationRow>(
        `${CALIBRATION_SELECT} WHERE ${conditions.join(' AND ')} ORDER BY c.calibration_date DESC, c.created_at DESC LIMIT 100`,
        values
      );
      return res.rows.map(mapCalibrationRow);
    }
  );
}

// ============================================================================
// Equipment Usage Logs (with Experiment & ELN integration)
// ============================================================================

export async function startAuthorizedEquipmentUsage(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  input: StartEquipmentUsageInput
): Promise<EquipmentUsageLogItem> {
  assertCanWriteEquipment(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        let resolvedExperimentId = input.experimentId ?? null;
        let resolvedProjectId = input.projectId ?? null;

        if (input.elnEntryId) {
          const elnRes = await client.query<{ experiment_id: string }>(
            `SELECT experiment_id FROM public.eln_entries WHERE id = $1 AND lab_id = $2`,
            [input.elnEntryId, actor.labId]
          );
          if (!elnRes.rows[0]) {
            throw new AppError(404, 'ELN_ENTRY_NOT_FOUND', 'İlişkilendirilecek ELN kaydı bulunamadı.');
          }
          if (resolvedExperimentId && resolvedExperimentId !== elnRes.rows[0].experiment_id) {
            throw new AppError(400, 'ELN_EXPERIMENT_MISMATCH', 'ELN kaydı belirtilen deneye ait değil.');
          }
          resolvedExperimentId = elnRes.rows[0].experiment_id;
        }

        if (resolvedExperimentId) {
          const expRes = await client.query<{ project_id: string }>(
            `SELECT project_id FROM public.experiments WHERE id = $1 AND lab_id = $2`,
            [resolvedExperimentId, actor.labId]
          );
          if (!expRes.rows[0]) {
            throw new AppError(404, 'EXPERIMENT_NOT_FOUND', 'İlişkilendirilecek deney bulunamadı.');
          }
          resolvedProjectId = resolvedProjectId ?? expRes.rows[0].project_id;
        }

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.equipment_usage_logs (
             lab_id, equipment_id, user_id, reservation_id,
             project_id, experiment_id, eln_entry_id,
             purpose, pre_use_condition, notes, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'in_progress')
           RETURNING id`,
          [
            actor.labId,
            input.equipmentId,
            actor.userId,
            input.reservationId ?? null,
            resolvedProjectId,
            resolvedExperimentId,
            input.elnEntryId ?? null,
            input.purpose.trim(),
            input.preUseCondition?.trim() ?? null,
            input.notes?.trim() ?? null,
          ]
        );

        const loaded = await client.query<UsageLogRow>(
          `${USAGE_LOG_SELECT} WHERE ul.id = $1 AND ul.lab_id = $2`,
          [inserted.rows[0]!.id, actor.labId]
        );
        const log = mapUsageLogRow(loaded.rows[0]!);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.usage.started',
          entityType: 'equipment_usage_log',
          entityId: log.id,
          ipAddress: actor.ipAddress,
          metadata: {
            equipmentId: log.equipmentId,
            experimentId: log.experimentId,
            elnEntryId: log.elnEntryId,
          },
        });
        return log;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function completeAuthorizedEquipmentUsage(
  pool: DbPool,
  actor: EquipmentWriteActorParams,
  usageLogId: string,
  input: CompleteEquipmentUsageInput
): Promise<EquipmentUsageLogItem> {
  assertCanWriteEquipment(actor.role);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const res = await client.query<{ id: string; reservation_id: string | null }>(
          `UPDATE public.equipment_usage_logs
           SET status = 'completed',
               ended_at = now(),
               post_use_condition = COALESCE($1, post_use_condition),
               notes = COALESCE($2, notes)
           WHERE id = $3 AND lab_id = $4 AND user_id = $5
           RETURNING id, reservation_id`,
          [
            input.postUseCondition?.trim() ?? null,
            input.notes?.trim() ?? null,
            usageLogId,
            actor.labId,
            actor.userId,
          ]
        );
        if (res.rowCount === 0) {
          throw new AppError(404, 'USAGE_LOG_NOT_FOUND', 'Tamamlanacak cihaz kullanım kaydı bulunamadı.');
        }

        if (res.rows[0]!.reservation_id) {
          await client.query(
            `UPDATE public.equipment_reservations
             SET status = 'completed'
             WHERE id = $1 AND lab_id = $2 AND status = 'approved'`,
            [res.rows[0]!.reservation_id, actor.labId]
          );
        }

        const loaded = await client.query<UsageLogRow>(
          `${USAGE_LOG_SELECT} WHERE ul.id = $1 AND ul.lab_id = $2`,
          [usageLogId, actor.labId]
        );
        const log = mapUsageLogRow(loaded.rows[0]!);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'equipment.usage.completed',
          entityType: 'equipment_usage_log',
          entityId: log.id,
          ipAddress: actor.ipAddress,
          metadata: { equipmentId: log.equipmentId, postUseCondition: log.postUseCondition },
        });
        return log;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function listAuthorizedUsageLogs(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    equipmentId?: string;
    experimentId?: string;
    elnEntryId?: string;
  }
): Promise<EquipmentUsageLogItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const conditions = ['ul.lab_id = $1'];
      const values: unknown[] = [params.labId];
      let idx = 2;

      if (params.equipmentId) {
        conditions.push(`ul.equipment_id = $${idx++}`);
        values.push(params.equipmentId);
      }
      if (params.experimentId) {
        conditions.push(`ul.experiment_id = $${idx++}`);
        values.push(params.experimentId);
      }
      if (params.elnEntryId) {
        conditions.push(`ul.eln_entry_id = $${idx++}`);
        values.push(params.elnEntryId);
      }

      const res = await client.query<UsageLogRow>(
        `${USAGE_LOG_SELECT} WHERE ${conditions.join(' AND ')} ORDER BY ul.started_at DESC LIMIT 100`,
        values
      );
      return res.rows.map(mapUsageLogRow);
    }
  );
}

export async function getAuthorizedEquipmentAlerts(
  pool: DbPool,
  params: { sessionTokenHash: string; userId: string; labId: string }
): Promise<EquipmentAlertsSummary> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const res = await client.query<EquipmentRow>(
        `SELECT * FROM (${EQUIPMENT_SUMMARY_SELECT}) base
         WHERE base.lab_id = $1
           AND base.is_archived = false
           AND (
             base.is_maintenance_due_soon = true
             OR base.is_maintenance_overdue = true
             OR base.calibration_status IN ('expiring_soon', 'expired', 'failed')
           )
         ORDER BY base.name ASC`,
        [params.labId]
      );
      const rows = res.rows.map(mapEquipmentRow);
      return {
        windowDays: ALERT_WINDOW_DAYS,
        upcomingMaintenance: rows.filter((r) => r.isMaintenanceDueSoon),
        overdueMaintenance: rows.filter((r) => r.isMaintenanceOverdue),
        expiringCalibration: rows.filter((r) => r.calibrationStatus === 'expiring_soon'),
        expiredOrFailedCalibration: rows.filter(
          (r) => r.calibrationStatus === 'expired' || r.calibrationStatus === 'failed'
        ),
      };
    }
  );
}

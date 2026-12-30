import { useCallback, useEffect, useMemo, useState } from 'react';
import { BulkCsvImportDrawer } from './BulkCsvImportDrawer.js';
import { LabelPrintDrawer } from './LabelPrintDrawer.js';
import {
  RecurringReservationDrawer,
  ResourceReservationsPanel,
} from './ResourceReservationsPanel.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import {
  approveEquipmentReservationApi,
  archiveEquipmentApi,
  cancelEquipmentReservationApi,
  createEquipmentApi,
  createEquipmentCalibrationApi,
  createEquipmentMaintenanceApi,
  createEquipmentReservationApi,
  completeEquipmentUsageApi,
  deleteEquipmentApi,
  deleteEquipmentReservationApi,
  downloadReservationsCalendarIcsApi,
  fetchElnEntries,
  fetchExperiments,
  fetchProjects,
  getEquipmentAlertsApi,
  getEquipmentDetailApi,
  getInventoryItemApi,
  listEquipmentApi,
  listEquipmentReservationsApi,
  listInventoryItemsApi,
  listStorageLocationsApi,
  rejectEquipmentReservationApi,
  startEquipmentUsageApi,
  triggerBrowserDownload,
  unarchiveEquipmentApi,
  updateEquipmentApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  CalibrationAcceptanceStatus,
  ComputedCalibrationStatus,
  ElnEntryItem,
  EquipmentAlertsSummary,
  EquipmentDetailItem,
  EquipmentReservationItem,
  EquipmentStatus,
  EquipmentSummaryItem,
  ExperimentSummaryItem,
  InventoryItemSummary,
  InventoryLotItem,
  MaintenanceType,
  ProjectSummaryItem,
  StorageLocationItem,
} from '../types/api.js';

interface EquipmentSectionProps {
  activeLab: ActiveLabContext;
  initialEquipmentId?: string | undefined;
  onClearInitialFilters?: () => void;
  onNavigateToExperiment?: (experimentId: string) => void;
  onNavigateToEln?: (experimentId: string, entryId: string) => void;
}

const EQUIPMENT_STATUS_KEYS: Record<EquipmentStatus, TranslationKey> = {
  active: 'equipment.status.active',
  out_of_service: 'equipment.status.out_of_service',
  maintenance: 'equipment.status.maintenance',
  calibration: 'equipment.status.calibration',
  out_of_order: 'equipment.status.out_of_order',
  retired: 'equipment.status.retired',
};

const EQUIPMENT_STATUS_COLORS: Record<EquipmentStatus, string> = {
  active: 'badge-success',
  out_of_service: 'badge-neutral',
  maintenance: 'badge-warning',
  calibration: 'badge-info',
  out_of_order: 'badge-danger',
  retired: 'badge-neutral',
};

const CALIBRATION_STATUS_KEYS: Record<ComputedCalibrationStatus, TranslationKey> = {
  valid: 'equipment.calibrationStatus.valid',
  expiring_soon: 'equipment.calibrationStatus.expiring_soon',
  expired: 'equipment.calibrationStatus.expired',
  failed: 'equipment.calibrationStatus.failed',
  not_required: 'equipment.calibrationStatus.not_required',
};

const CALIBRATION_STATUS_COLORS: Record<ComputedCalibrationStatus, string> = {
  valid: 'badge-success',
  expiring_soon: 'badge-warning',
  expired: 'badge-danger',
  failed: 'badge-danger',
  not_required: 'badge-neutral',
};

const RESERVATION_STATUS_KEYS: Record<string, TranslationKey> = {
  pending: 'equipment.reservationStatus.pending',
  approved: 'equipment.reservationStatus.approved',
  rejected: 'equipment.reservationStatus.rejected',
  cancelled: 'equipment.reservationStatus.cancelled',
  completed: 'equipment.reservationStatus.completed',
};

const MAINTENANCE_TYPE_KEYS: Record<MaintenanceType, TranslationKey> = {
  periodic: 'equipment.maintenanceType.periodic',
  breakdown: 'equipment.maintenanceType.breakdown',
  preventive: 'equipment.maintenanceType.preventive',
  part_replacement: 'equipment.maintenanceType.part_replacement',
  cleaning_check: 'equipment.maintenanceType.cleaning_check',
  other: 'equipment.maintenanceType.other',
};

const ACCEPTANCE_KEYS: Record<CalibrationAcceptanceStatus, TranslationKey> = {
  passed: 'equipment.acceptance.passed',
  failed: 'equipment.acceptance.failed',
  conditional: 'equipment.acceptance.conditional',
};

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
};

function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

function toLocalInputDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function EquipmentSection({
  activeLab,
  initialEquipmentId,
  onClearInitialFilters,
  onNavigateToExperiment,
  onNavigateToEln,
}: EquipmentSectionProps) {
  const { t, formatDate } = useI18n();
  const canWrite = activeLab.role !== 'viewer';
  const canApproveReservation =
    activeLab.role === 'lab_admin' || activeLab.role === 'principal_investigator';
  const canArchive =
    activeLab.role === 'lab_admin' || activeLab.role === 'principal_investigator';
  const isLabAdmin = activeLab.role === 'lab_admin';
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'equipment'; id: string; label: string; isArchived: boolean }
    | { kind: 'reservation'; id: string; label: string }
    | null
  >(null);

  const [items, setItems] = useState<EquipmentSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [alerts, setAlerts] = useState<EquipmentAlertsSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sectionTab, setSectionTab] = useState<'equipment' | 'resources'>('equipment');
  const [showRecurringEquipmentDrawer, setShowRecurringEquipmentDrawer] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<EquipmentStatus | ''>('');
  const [calibrationFilter, setCalibrationFilter] = useState<ComputedCalibrationStatus | ''>('');
  const [maintenanceDueOnly, setMaintenanceDueOnly] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sortBy, setSortBy] = useState<'equipmentCode' | 'name' | 'category' | 'status' | 'createdAt'>('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Detail modal
  const [detailEquipment, setDetailEquipment] = useState<EquipmentDetailItem | null>(null);
  const [detailTab, setDetailTab] = useState<'info' | 'calendar' | 'maintenance' | 'calibration' | 'usage'>('info');
  const [detailLoading, setDetailLoading] = useState(false);
  const [labelDrawerOpen, setLabelDrawerOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Calendar state
  const [calendarView, setCalendarView] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [calendarAnchorDate, setCalendarAnchorDate] = useState<string>(
    new Date().toISOString().slice(0, 10)
  );
  const [calendarReservations, setCalendarReservations] = useState<EquipmentReservationItem[]>([]);

  // Lookup lists
  const [projects, setProjects] = useState<ProjectSummaryItem[]>([]);
  const [experiments, setExperiments] = useState<ExperimentSummaryItem[]>([]);
  const [elnEntries, setElnEntries] = useState<ElnEntryItem[]>([]);
  const [storageLocations, setStorageLocations] = useState<StorageLocationItem[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItemSummary[]>([]);
  const [inventoryLots, setInventoryLots] = useState<InventoryLotItem[]>([]);

  // Modals
  const [showCreateEditModal, setShowCreateEditModal] = useState(false);
  const [editingEquipment, setEditingEquipment] = useState<EquipmentSummaryItem | null>(null);
  const [showReserveModal, setShowReserveModal] = useState(false);
  const [showMaintenanceModal, setShowMaintenanceModal] = useState(false);
  const [correctionTargetId, setCorrectionTargetId] = useState<string | null>(null);
  const [showCalibrationModal, setShowCalibrationModal] = useState(false);
  const [showStartUsageModal, setShowStartUsageModal] = useState(false);
  const [completingUsageId, setCompletingUsageId] = useState<string | null>(null);
  const [rejectingReservationId, setRejectingReservationId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');

  // Equipment create/edit form state
  const [eqForm, setEqForm] = useState({
    equipmentCode: '',
    name: '',
    category: '',
    brand: '',
    model: '',
    serialNumber: '',
    manufacturer: '',
    supplier: '',
    purchaseDate: '',
    installationDate: '',
    warrantyEndDate: '',
    storageLocationId: '',
    physicalLocation: '',
    technicalSpecs: '',
    usageInstructions: '',
    description: '',
    requiresCalibration: false,
    calibrationIntervalDays: '',
    maintenanceIntervalDays: '',
    status: 'active' as EquipmentStatus,
  });

  // Reservation form state
  const [resForm, setResForm] = useState({
    startTime: toLocalInputDateTime(new Date(Date.now() + 3600_000)),
    endTime: toLocalInputDateTime(new Date(Date.now() + 7200_000)),
    purpose: '',
    projectId: '',
    experimentId: '',
    notes: '',
  });

  // Maintenance form state
  const [maintForm, setMaintForm] = useState({
    maintenanceType: 'periodic' as MaintenanceType,
    reason: '',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: '',
    performedBy: '',
    actionsTaken: '',
    replacedParts: '',
    cost: '',
    outcome: '',
    nextMaintenanceDate: '',
    notes: '',
    setEquipmentStatus: '' as EquipmentStatus | '',
    useSparePart: false,
    spareInventoryItemId: '',
    spareLotId: '',
    spareQuantity: '1',
    spareUnit: '',
    correctionReason: '',
  });

  // Calibration form state
  const [calForm, setCalForm] = useState({
    calibrationDate: new Date().toISOString().slice(0, 10),
    performedBy: '',
    method: '',
    referenceStandard: '',
    result: '',
    acceptanceStatus: 'passed' as CalibrationAcceptanceStatus,
    certificateReference: '',
    validUntil: '',
    nextCalibrationDate: '',
    notes: '',
  });

  // Usage start/complete state
  const [usageStartForm, setUsageStartForm] = useState({
    reservationId: '',
    projectId: '',
    experimentId: '',
    elnEntryId: '',
    purpose: '',
    preUseCondition: '',
    notes: '',
  });
  const [usageCompleteForm, setUsageCompleteForm] = useState({
    postUseCondition: '',
    notes: '',
  });

  const loadListAndAlerts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [listRes, alertRes] = await Promise.all([
        listEquipmentApi({
          page,
          pageSize: 15,
          q: searchQuery.trim() || undefined,
          category: categoryFilter.trim() || undefined,
          status: statusFilter,
          calibrationStatus: calibrationFilter,
          maintenanceDue: maintenanceDueOnly ? true : undefined,
          includeArchived,
          sortBy,
          sortOrder,
        }),
        getEquipmentAlertsApi(30),
      ]);
      setItems(listRes.items);
      setTotal(listRes.pagination.total);
      setTotalPages(Math.max(1, listRes.pagination.totalPages));
      setAlerts(alertRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('equipment.error.loadList'));
    } finally {
      setLoading(false);
    }
  }, [
    page,
    searchQuery,
    categoryFilter,
    statusFilter,
    calibrationFilter,
    maintenanceDueOnly,
    includeArchived,
    sortBy,
    sortOrder,
    t,
  ]);

  useEffect(() => {
    void loadListAndAlerts();
  }, [loadListAndAlerts, activeLab.id]);

  const loadLookups = useCallback(async () => {
    try {
      const [projRes, expRes, elnRes, locRes, invRes] = await Promise.all([
        fetchProjects(),
        fetchExperiments({ pageSize: 50 }),
        fetchElnEntries({ pageSize: 50 }),
        listStorageLocationsApi(),
        listInventoryItemsApi({ pageSize: 50 }),
      ]);
      setProjects(projRes.projects);
      setExperiments(expRes.items);
      setElnEntries(elnRes.items);
      setStorageLocations(locRes.items);
      setInventoryItems(invRes.items);
    } catch {
      // Non-blocking lookup failure
    }
  }, []);

  useEffect(() => {
    void loadLookups();
  }, [loadLookups, activeLab.id]);

  const openDetail = useCallback(async (equipmentId: string) => {
    setDetailLoading(true);
    setActionMessage(null);
    setActionError(null);
    try {
      const res = await getEquipmentDetailApi(equipmentId);
      setDetailEquipment(res.equipment);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.loadDetail'));
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (initialEquipmentId) {
      void openDetail(initialEquipmentId);
      onClearInitialFilters?.();
    }
  }, [initialEquipmentId, onClearInitialFilters, openDetail]);

  const loadCalendarReservations = useCallback(async () => {
    if (!detailEquipment) return;
    const anchor = new Date(`${calendarAnchorDate}T00:00:00`);
    const from = new Date(anchor);
    const to = new Date(anchor);
    if (calendarView === 'daily') {
      to.setDate(to.getDate() + 1);
    } else if (calendarView === 'weekly') {
      const day = from.getDay() || 7;
      from.setDate(from.getDate() - (day - 1));
      to.setTime(from.getTime());
      to.setDate(to.getDate() + 7);
    } else {
      from.setDate(1);
      to.setTime(from.getTime());
      to.setMonth(to.getMonth() + 1);
    }
    try {
      const res = await listEquipmentReservationsApi({
        equipmentId: detailEquipment.id,
        from: from.toISOString(),
        to: to.toISOString(),
      });
      setCalendarReservations(res.items);
    } catch {
      // ignore
    }
  }, [detailEquipment, calendarView, calendarAnchorDate]);

  useEffect(() => {
    if (detailEquipment && detailTab === 'calendar') {
      void loadCalendarReservations();
    }
  }, [detailEquipment, detailTab, loadCalendarReservations]);

  useEffect(() => {
    if (!maintForm.useSparePart || !maintForm.spareInventoryItemId) {
      setInventoryLots([]);
      return;
    }
    const selectedItem = inventoryItems.find((i) => i.id === maintForm.spareInventoryItemId);
    if (selectedItem && !maintForm.spareUnit) {
      setMaintForm((prev) => ({ ...prev, spareUnit: selectedItem.baseUnit }));
    }
    getInventoryItemApi(maintForm.spareInventoryItemId)
      .then((res) => setInventoryLots(res.item.lots.filter((l) => l.status === 'active')))
      .catch(() => setInventoryLots([]));
  }, [maintForm.useSparePart, maintForm.spareInventoryItemId, maintForm.spareUnit, inventoryItems]);

  const openCreateModal = () => {
    setEditingEquipment(null);
    setEqForm({
      equipmentCode: '',
      name: '',
      category: '',
      brand: '',
      model: '',
      serialNumber: '',
      manufacturer: '',
      supplier: '',
      purchaseDate: '',
      installationDate: '',
      warrantyEndDate: '',
      storageLocationId: '',
      physicalLocation: '',
      technicalSpecs: '',
      usageInstructions: '',
      description: '',
      requiresCalibration: false,
      calibrationIntervalDays: '',
      maintenanceIntervalDays: '',
      status: 'active',
    });
    setShowCreateEditModal(true);
  };

  const openEditModal = (eq: EquipmentSummaryItem) => {
    setEditingEquipment(eq);
    setEqForm({
      equipmentCode: eq.equipmentCode,
      name: eq.name,
      category: eq.category,
      brand: eq.brand ?? '',
      model: eq.model ?? '',
      serialNumber: eq.serialNumber ?? '',
      manufacturer: eq.manufacturer ?? '',
      supplier: eq.supplier ?? '',
      purchaseDate: eq.purchaseDate ? eq.purchaseDate.slice(0, 10) : '',
      installationDate: eq.installationDate ? eq.installationDate.slice(0, 10) : '',
      warrantyEndDate: eq.warrantyEndDate ? eq.warrantyEndDate.slice(0, 10) : '',
      storageLocationId: eq.storageLocationId ?? '',
      physicalLocation: eq.physicalLocation ?? '',
      technicalSpecs: eq.technicalSpecs ?? '',
      usageInstructions: eq.usageInstructions ?? '',
      description: eq.description ?? '',
      requiresCalibration: eq.requiresCalibration,
      calibrationIntervalDays: eq.calibrationIntervalDays ? String(eq.calibrationIntervalDays) : '',
      maintenanceIntervalDays: eq.maintenanceIntervalDays ? String(eq.maintenanceIntervalDays) : '',
      status: eq.status,
    });
    setShowCreateEditModal(true);
  };

  const handleSaveEquipment = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    try {
      const payload = {
        name: eqForm.name.trim(),
        category: eqForm.category.trim(),
        brand: eqForm.brand.trim() || null,
        model: eqForm.model.trim() || null,
        serialNumber: eqForm.serialNumber.trim() || null,
        manufacturer: eqForm.manufacturer.trim() || null,
        supplier: eqForm.supplier.trim() || null,
        purchaseDate: eqForm.purchaseDate || null,
        installationDate: eqForm.installationDate || null,
        warrantyEndDate: eqForm.warrantyEndDate || null,
        storageLocationId: eqForm.storageLocationId || null,
        physicalLocation: eqForm.physicalLocation.trim() || null,
        technicalSpecs: eqForm.technicalSpecs.trim() || null,
        usageInstructions: eqForm.usageInstructions.trim() || null,
        description: eqForm.description.trim() || null,
        requiresCalibration: eqForm.requiresCalibration,
        calibrationIntervalDays: eqForm.calibrationIntervalDays
          ? Number(eqForm.calibrationIntervalDays)
          : null,
        maintenanceIntervalDays: eqForm.maintenanceIntervalDays
          ? Number(eqForm.maintenanceIntervalDays)
          : null,
        status: eqForm.status,
      };
      if (editingEquipment) {
        await updateEquipmentApi(editingEquipment.id, payload);
        setActionMessage(t('equipment.msg.updated'));
        if (detailEquipment?.id === editingEquipment.id) {
          await openDetail(editingEquipment.id);
        }
      } else {
        const res = await createEquipmentApi({
          equipmentCode: eqForm.equipmentCode.trim(),
          ...payload,
        });
        setActionMessage(t('equipment.msg.created', { code: res.equipment.equipmentCode }));
      }
      setShowCreateEditModal(false);
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.save'));
    }
  };

  const handleArchiveEquipment = async (eq: EquipmentSummaryItem) => {
    setActionError(null);
    try {
      await archiveEquipmentApi(eq.id);
      setActionMessage(t('equipment.msg.archived', { code: eq.equipmentCode }));
      if (detailEquipment?.id === eq.id) {
        await openDetail(eq.id);
      }
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.archive'));
    }
  };

  const handleCreateReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await createEquipmentReservationApi({
        equipmentId: detailEquipment.id,
        startTime: new Date(resForm.startTime).toISOString(),
        endTime: new Date(resForm.endTime).toISOString(),
        purpose: resForm.purpose.trim(),
        projectId: resForm.projectId || null,
        experimentId: resForm.experimentId || null,
        notes: resForm.notes.trim() || null,
      });
      setShowReserveModal(false);
      setActionMessage(t('equipment.msg.reservationCreated'));
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.reservationCreate'));
    }
  };

  const handleApproveReservation = async (id: string) => {
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await approveEquipmentReservationApi(id);
      setActionMessage(t('equipment.msg.reservationApproved'));
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.reservationApprove'));
    }
  };

  const handleRejectReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEquipment || !rejectingReservationId) return;
    setActionError(null);
    try {
      await rejectEquipmentReservationApi(rejectingReservationId, rejectionReason.trim());
      setRejectingReservationId(null);
      setRejectionReason('');
      setActionMessage(t('equipment.msg.reservationRejected'));
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.reservationReject'));
    }
  };

  const handleCancelReservation = async (id: string) => {
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await cancelEquipmentReservationApi(id);
      setActionMessage(t('equipment.msg.reservationCancelled'));
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.reservationCancel'));
    }
  };

  const handleCreateMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await createEquipmentMaintenanceApi({
        equipmentId: detailEquipment.id,
        maintenanceType: maintForm.maintenanceType,
        reason: maintForm.reason.trim(),
        startDate: maintForm.startDate,
        endDate: maintForm.endDate || null,
        performedBy: maintForm.performedBy.trim(),
        actionsTaken: maintForm.actionsTaken.trim(),
        replacedParts: maintForm.replacedParts.trim() || null,
        cost: maintForm.cost ? Number(maintForm.cost) : null,
        outcome: maintForm.outcome.trim(),
        nextMaintenanceDate: maintForm.nextMaintenanceDate || null,
        notes: maintForm.notes.trim() || null,
        setEquipmentStatus: maintForm.setEquipmentStatus || null,
        sparePart:
          maintForm.useSparePart && maintForm.spareInventoryItemId && maintForm.spareLotId
            ? {
                inventoryItemId: maintForm.spareInventoryItemId,
                lotId: maintForm.spareLotId,
                quantity: Number(maintForm.spareQuantity),
                unit: maintForm.spareUnit.trim() || t('equipment.maintenance.defaultUnit'),
              }
            : null,
        isCorrection: Boolean(correctionTargetId),
        correctsRecordId: correctionTargetId,
        correctionReason: correctionTargetId ? maintForm.correctionReason.trim() : null,
      });
      setShowMaintenanceModal(false);
      setCorrectionTargetId(null);
      setActionMessage(t('equipment.msg.maintenanceCreated'));
      await openDetail(detailEquipment.id);
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.maintenanceCreate'));
    }
  };

  const handleCreateCalibration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await createEquipmentCalibrationApi({
        equipmentId: detailEquipment.id,
        calibrationDate: calForm.calibrationDate,
        performedBy: calForm.performedBy.trim(),
        method: calForm.method.trim(),
        referenceStandard: calForm.referenceStandard.trim(),
        result: calForm.result.trim(),
        acceptanceStatus: calForm.acceptanceStatus,
        certificateReference: calForm.certificateReference.trim() || null,
        validUntil: calForm.validUntil || null,
        nextCalibrationDate: calForm.nextCalibrationDate || null,
        notes: calForm.notes.trim() || null,
      });
      setShowCalibrationModal(false);
      setActionMessage(t('equipment.msg.calibrationCreated'));
      await openDetail(detailEquipment.id);
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.calibrationCreate'));
    }
  };

  const handleStartUsage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await startEquipmentUsageApi({
        equipmentId: detailEquipment.id,
        reservationId: usageStartForm.reservationId || null,
        projectId: usageStartForm.projectId || null,
        experimentId: usageStartForm.experimentId || null,
        elnEntryId: usageStartForm.elnEntryId || null,
        purpose: usageStartForm.purpose.trim(),
        preUseCondition: usageStartForm.preUseCondition.trim() || null,
        notes: usageStartForm.notes.trim() || null,
      });
      setShowStartUsageModal(false);
      setActionMessage(t('equipment.msg.usageStarted'));
      await openDetail(detailEquipment.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.usageStart'));
    }
  };

  const handleCompleteUsage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEquipment || !completingUsageId) return;
    setActionError(null);
    try {
      await completeEquipmentUsageApi(completingUsageId, {
        postUseCondition: usageCompleteForm.postUseCondition.trim() || null,
        notes: usageCompleteForm.notes.trim() || null,
      });
      setCompletingUsageId(null);
      setUsageCompleteForm({ postUseCondition: '', notes: '' });
      setActionMessage(t('equipment.msg.usageCompleted'));
      await openDetail(detailEquipment.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('equipment.error.usageComplete'));
    }
  };

  const uniqueCategories = useMemo(
    () => Array.from(new Set(items.map((i) => i.category))).sort(),
    [items]
  );

  const alertCount =
    (alerts?.overdueMaintenance.length ?? 0) +
    (alerts?.upcomingMaintenance.length ?? 0) +
    (alerts?.expiredOrFailedCalibration.length ?? 0) +
    (alerts?.expiringCalibration.length ?? 0);

  return (
    <div className="section-stack">
      <div className="section-topbar">
        <div>
          <h2 className="section-title">
            {t('equipment.sectionTitle')}
          </h2>
          <p className="section-desc">
            {t('equipment.sectionDesc')}
          </p>
        </div>
        <div className="ui-action-row">
          <button
            type="button"
            className="btn-secondary"
            data-testid="equipment-export-ics-btn"
            onClick={() => {
              void downloadReservationsCalendarIcsApi({ scope: 'lab' })
                .then(({ blob, fileName }) => triggerBrowserDownload(blob, fileName))
                .catch((err) =>
                  setError(err instanceof Error ? err.message : t('equipment.error.exportIcs'))
                );
            }}
          >
            {t('equipment.exportIcsBtn')}
          </button>
          <button
            type="button"
            className="btn-secondary"
            data-testid="equipment-label-print-btn"
            disabled={items.length === 0}
            onClick={() => setLabelDrawerOpen(true)}
          >
            {t('equipment.printLabelsBtn')}
          </button>
          {canWrite && sectionTab === 'equipment' && (
            <>
              <button
                type="button"
                className="btn-secondary"
                data-testid="equipment-csv-import-btn"
                onClick={() => setCsvImportOpen(true)}
              >
                {t('equipment.csvImportBtn')}
              </button>
              <button
                type="button"
                onClick={openCreateModal}
                className="btn-primary"
              >
                {t('equipment.addEquipmentBtn')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Section Sub-Tabs: Equipment vs Rooms & Hoods */}
      <div className="ui-tab-strip" role="tablist" aria-label={t('equipment.tabsAriaLabel')}>
        <button
          type="button"
          role="tab"
          aria-selected={sectionTab === 'equipment'}
          data-testid="equipment-subtab-devices"
          className={`ui-tab-pill ${sectionTab === 'equipment' ? 'active' : ''}`}
          onClick={() => setSectionTab('equipment')}
        >
          {t('equipment.tab.devices', { total })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sectionTab === 'resources'}
          data-testid="equipment-subtab-resources"
          className={`ui-tab-pill ${sectionTab === 'resources' ? 'active' : ''}`}
          onClick={() => setSectionTab('resources')}
        >
          {t('equipment.tab.resources')}
        </button>
      </div>

      {sectionTab === 'resources' ? (
        <ResourceReservationsPanel
          activeLab={activeLab}
          projects={projects}
          locations={storageLocations}
          equipmentList={items}
        />
      ) : (
        <>

      {/* Alerts banner */}
      {alerts && alertCount > 0 && (
        <div className="alert-warning">
          <strong>{t('equipment.alerts.title')}</strong>
          <div className="ui-action-row small-text eq-alerts-row">
            {alerts.overdueMaintenance.length > 0 && (
              <span className="text-danger">
                {t('equipment.alerts.overdueMaintenance', {
                  codes: alerts.overdueMaintenance.map((e) => e.equipmentCode).join(', '),
                })}
              </span>
            )}
            {alerts.upcomingMaintenance.length > 0 && (
              <span>
                {t('equipment.alerts.upcomingMaintenance', {
                  codes: alerts.upcomingMaintenance.map((e) => e.equipmentCode).join(', '),
                })}
              </span>
            )}
            {alerts.expiredOrFailedCalibration.length > 0 && (
              <span className="text-danger">
                {t('equipment.alerts.expiredCalibration', {
                  codes: alerts.expiredOrFailedCalibration.map((e) => e.equipmentCode).join(', '),
                })}
              </span>
            )}
            {alerts.expiringCalibration.length > 0 && (
              <span>
                {t('equipment.alerts.expiringCalibration', {
                  codes: alerts.expiringCalibration.map((e) => e.equipmentCode).join(', '),
                })}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="filter-grid">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          placeholder={t('equipment.filter.searchPlaceholder')}
          className="ui-input filter-grid-search"
        />
        <select
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value);
            setPage(1);
          }}
          className="ui-select"
        >
          <option value="">{t('equipment.filter.allCategories')}</option>
          {uniqueCategories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as EquipmentStatus | '');
            setPage(1);
          }}
          className="ui-select"
        >
          <option value="">{t('equipment.filter.allStatuses')}</option>
          {(Object.entries(EQUIPMENT_STATUS_KEYS) as Array<[EquipmentStatus, TranslationKey]>).map(
            ([k, labelKey]) => (
              <option key={k} value={k}>
                {t(labelKey)}
              </option>
            )
          )}
        </select>
        <select
          value={calibrationFilter}
          onChange={(e) => {
            setCalibrationFilter(e.target.value as ComputedCalibrationStatus | '');
            setPage(1);
          }}
          className="ui-select"
        >
          <option value="">{t('equipment.filter.allCalibrations')}</option>
          {(
            Object.entries(CALIBRATION_STATUS_KEYS) as Array<
              [ComputedCalibrationStatus, TranslationKey]
            >
          ).map(([k, labelKey]) => (
            <option key={k} value={k}>
              {t(labelKey)}
            </option>
          ))}
        </select>
        <div className="filter-checkbox-group">
          <label className="filter-checkbox-label">
            <input
              type="checkbox"
              checked={maintenanceDueOnly}
              onChange={(e) => {
                setMaintenanceDueOnly(e.target.checked);
                setPage(1);
              }}
            />
            {t('equipment.filter.maintenanceDue')}
          </label>
          <label className="filter-checkbox-label">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => {
                setIncludeArchived(e.target.checked);
                setPage(1);
              }}
            />
            {t('equipment.filter.includeArchived')}
          </label>
        </div>
      </div>

      {error && (
        <div className="error-banner">
          {error}
        </div>
      )}

      {/* Equipment Table */}
      <div className="table-responsive">
        <table className="data-table">
          <thead>
            <tr>
              <th
                className="sortable-th"
                onClick={() => {
                  setSortBy('equipmentCode');
                  setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
                }}
              >
                {t('equipment.table.code')}
              </th>
              <th
                className="sortable-th"
                onClick={() => {
                  setSortBy('name');
                  setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
                }}
              >
                {t('equipment.table.name')}
              </th>
              <th>{t('equipment.table.categoryBrand')}</th>
              <th>{t('equipment.table.status')}</th>
              <th>{t('equipment.table.calibration')}</th>
              <th>{t('equipment.table.nextMaintenance')}</th>
              <th>{t('equipment.table.location')}</th>
              <th className="text-right">{t('equipment.table.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} className="text-center text-muted">
                  {t('equipment.loading')}
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={8} className="text-center text-muted">
                  {t('equipment.empty')}
                </td>
              </tr>
            ) : (
              items.map((eq) => (
                <tr key={eq.id}>
                  <td className="mono-code small-text">
                    <strong>{eq.equipmentCode}</strong>
                  </td>
                  <td>
                    <button
                      type="button"
                      onClick={() => {
                        setDetailTab('info');
                        void openDetail(eq.id);
                      }}
                      className="link-button"
                    >
                      {eq.name}
                    </button>
                    {eq.serialNumber && (
                      <div className="small-text text-muted mono-code">
                        {t('equipment.table.serialPrefix', { serial: eq.serialNumber })}
                      </div>
                    )}
                  </td>
                  <td className="small-text">
                    <div>{eq.category}</div>
                    {(eq.brand || eq.model) && (
                      <div className="text-muted">
                        {[eq.brand, eq.model].filter(Boolean).join(' ')}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${EQUIPMENT_STATUS_COLORS[eq.status]}`}>
                      {t(EQUIPMENT_STATUS_KEYS[eq.status])}
                    </span>
                  </td>
                  <td>
                    <span className={`badge ${CALIBRATION_STATUS_COLORS[eq.calibrationStatus]}`}>
                      {t(CALIBRATION_STATUS_KEYS[eq.calibrationStatus])}
                    </span>
                    {eq.nextCalibrationDate && (
                      <div className="small-text text-muted">
                        {formatDateOnly(eq.nextCalibrationDate)}
                      </div>
                    )}
                  </td>
                  <td className="small-text">
                    {eq.nextMaintenanceDate ? (
                      <span
                        className={
                          eq.isMaintenanceOverdue
                            ? 'text-danger'
                            : eq.isMaintenanceDueSoon
                              ? 'text-warning'
                              : ''
                        }
                      >
                        {formatDateOnly(eq.nextMaintenanceDate)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="small-text text-muted">
                    {eq.physicalLocation || eq.storageLocationName || '—'}
                  </td>
                  <td className="text-right">
                    <div className="ui-action-row-end">
                      <button
                        type="button"
                        onClick={() => {
                          setDetailTab('info');
                          void openDetail(eq.id);
                        }}
                        className="btn-secondary btn-sm"
                      >
                        {t('equipment.btn.detail')}
                      </button>
                      {canWrite && !eq.isArchived && (
                        <button
                          type="button"
                          onClick={() => openEditModal(eq)}
                          className="btn-secondary btn-sm"
                        >
                          {t('common.edit')}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {total > 0 && totalPages > 1 && (
        <div className="pagination-bar">
          <span>{t('equipment.pagination.total', { total })}</span>
          <div className="pagination-controls">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="btn-secondary btn-sm"
            >
              {t('equipment.pagination.prev')}
            </button>
            <span>
              {t('equipment.pagination.pageInfo', { page, totalPages })}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="btn-secondary btn-sm"
            >
              {t('equipment.pagination.next')}
            </button>
          </div>
        </div>
      )}

      {/* Equipment Detail Drawer */}
      {detailEquipment && (
        <Drawer
          open
          onClose={() => setDetailEquipment(null)}
          size="lg"
          headerMeta={
            <>
              <span className="mono-code small-text text-muted">
                {detailEquipment.equipmentCode}
              </span>
              <span className={`badge ${EQUIPMENT_STATUS_COLORS[detailEquipment.status]}`}>
                {t(EQUIPMENT_STATUS_KEYS[detailEquipment.status])}
              </span>
              <span className={`badge ${CALIBRATION_STATUS_COLORS[detailEquipment.calibrationStatus]}`}>
                {t('equipment.detail.calibrationBadge', {
                  status: t(CALIBRATION_STATUS_KEYS[detailEquipment.calibrationStatus]),
                })}
              </span>
            </>
          }
          title={detailEquipment.name}
        >
          <div className="drawer-section-stack">
            <div className="ui-action-row">
              {canWrite && !detailEquipment.isArchived && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowReserveModal(true)}
                    className="ui-btn-info"
                  >
                    {t('equipment.detail.btnReserve')}
                  </button>
                  <button
                    type="button"
                    data-testid="equipment-recurring-reserve-btn"
                    onClick={() => setShowRecurringEquipmentDrawer(true)}
                    className="btn-secondary btn-sm"
                  >
                    {t('equipment.detail.btnRecurringReserve')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCorrectionTargetId(null);
                      setShowMaintenanceModal(true);
                    }}
                    className="ui-btn-warning"
                  >
                    {t('equipment.detail.btnMaintenance')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCalibrationModal(true)}
                    className="ui-btn-indigo"
                  >
                    {t('equipment.detail.btnCalibration')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowStartUsageModal(true)}
                    className="btn-primary btn-sm"
                  >
                    {t('equipment.detail.btnStartUsage')}
                  </button>
                </>
              )}
              {canArchive && !detailEquipment.isArchived && (
                <button
                  type="button"
                  onClick={() => void handleArchiveEquipment(detailEquipment)}
                  className="ui-btn-danger-outline"
                >
                  {t('equipment.detail.btnArchive')}
                </button>
              )}
              {isLabAdmin && detailEquipment.isArchived && (
                <button
                  type="button"
                  className="secondary-btn"
                  data-testid="equipment-unarchive-btn"
                  onClick={() => {
                    setActionError(null);
                    void unarchiveEquipmentApi(detailEquipment.id)
                      .then(async () => {
                        setActionMessage(t('adminCrud.feedback.unarchived', { label: detailEquipment.equipmentCode }));
                        await loadListAndAlerts();
                        await openDetail(detailEquipment.id);
                      })
                      .catch((err) => setActionError(err instanceof Error ? err.message : t('api.error.requestFailed')));
                  }}
                >
                  {t('adminCrud.actions.unarchive')}
                </button>
              )}
              {isLabAdmin && (
                <button
                  type="button"
                  className="ui-btn-danger"
                  data-testid="equipment-delete-btn"
                  onClick={() =>
                    setDeleteTarget({
                      kind: 'equipment',
                      id: detailEquipment.id,
                      label: `${detailEquipment.equipmentCode} — ${detailEquipment.name}`,
                      isArchived: detailEquipment.isArchived,
                    })
                  }
                >
                  {t('adminCrud.actions.delete')}
                </button>
              )}
            </div>

            {actionMessage && (
              <div className="alert-success small-text">
                {actionMessage}
              </div>
            )}
            {actionError && (
              <div className="alert-error small-text">
                {actionError}
              </div>
            )}

            {/* Detail Tabs */}
            <div className="ui-tab-strip">
              {(
                [
                  ['info', t('equipment.detail.tab.info')],
                  [
                    'calendar',
                    t('equipment.detail.tab.calendar', {
                      count: detailEquipment.reservations.length,
                    }),
                  ],
                  [
                    'maintenance',
                    t('equipment.detail.tab.maintenance', {
                      count: detailEquipment.maintenanceRecords.length,
                    }),
                  ],
                  [
                    'calibration',
                    t('equipment.detail.tab.calibration', {
                      count: detailEquipment.calibrationRecords.length,
                    }),
                  ],
                  [
                    'usage',
                    t('equipment.detail.tab.usage', {
                      count: detailEquipment.usageLogs.length,
                    }),
                  ],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setDetailTab(tabKey)}
                  className={`ui-tab-pill ${detailTab === tabKey ? 'active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {detailLoading ? (
              <div className="text-center text-muted eq-detail-loading">
                {t('equipment.loading')}
              </div>
            ) : detailTab === 'info' ? (
              <div className="ui-detail-grid-2">
                <div className="ui-subcard">
                  <h4>{t('equipment.detail.identityLocation')}</h4>
                  <p><span className="text-muted">{t('equipment.detail.categoryLabel')}</span> {detailEquipment.category}</p>
                  <p><span className="text-muted">{t('equipment.detail.brandModelLabel')}</span> {[detailEquipment.brand, detailEquipment.model].filter(Boolean).join(' ') || '—'}</p>
                  <p><span className="text-muted">{t('equipment.detail.serialNoLabel')}</span> {detailEquipment.serialNumber || '—'}</p>
                  <p><span className="text-muted">{t('equipment.detail.manufacturerLabel')}</span> {detailEquipment.manufacturer || '—'}</p>
                  <p><span className="text-muted">{t('equipment.detail.supplierLabel')}</span> {detailEquipment.supplier || '—'}</p>
                  <p><span className="text-muted">{t('equipment.detail.physicalLocationLabel')}</span> {detailEquipment.physicalLocation || detailEquipment.storageLocationName || '—'}</p>
                  <p><span className="text-muted">{t('equipment.detail.responsibleLabel')}</span> {detailEquipment.responsibleUserName || '—'}</p>
                  <p><span className="text-muted">{t('equipment.detail.datesLabel')}</span> {formatDateOnly(detailEquipment.purchaseDate)} / {formatDateOnly(detailEquipment.installationDate)} / {formatDateOnly(detailEquipment.warrantyEndDate)}</p>
                </div>
                <div className="ui-subcard">
                  <h4>{t('equipment.detail.specsInstructions')}</h4>
                  <p>
                    <span className="text-muted">{t('equipment.detail.calibrationRequiredLabel')}</span>{' '}
                    {detailEquipment.requiresCalibration
                      ? t('equipment.detail.yesWithDays', {
                          days: detailEquipment.calibrationIntervalDays ?? '—',
                        })
                      : t('equipment.detail.no')}
                  </p>
                  <p>
                    <span className="text-muted">{t('equipment.detail.maintenancePeriodLabel')}</span>{' '}
                    {detailEquipment.maintenanceIntervalDays
                      ? t('equipment.detail.daysUnit', {
                          days: detailEquipment.maintenanceIntervalDays,
                        })
                      : '—'}
                  </p>
                  <div>
                    <div className="small-text text-muted">{t('equipment.detail.technicalSpecs')}</div>
                    <p className="text-prewrap small-text">{detailEquipment.technicalSpecs || '—'}</p>
                  </div>
                  <div>
                    <div className="small-text text-muted">{t('equipment.detail.usageInstructions')}</div>
                    <p className="text-prewrap small-text">{detailEquipment.usageInstructions || '—'}</p>
                  </div>
                  <div>
                    <div className="small-text text-muted">{t('equipment.detail.description')}</div>
                    <p className="text-prewrap small-text">{detailEquipment.description || '—'}</p>
                  </div>
                </div>
              </div>
            ) : detailTab === 'calendar' ? (
              <div className="section-stack eq-tab-panel">
                <div className="ui-toolbar-row">
                  <div className="ui-action-row">
                    {(['daily', 'weekly', 'monthly'] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setCalendarView(v)}
                        className={`ui-tab-pill ${calendarView === v ? 'active' : ''}`}
                      >
                        {v === 'daily'
                          ? t('equipment.calendar.daily')
                          : v === 'weekly'
                            ? t('equipment.calendar.weekly')
                            : t('equipment.calendar.monthly')}
                      </button>
                    ))}
                  </div>
                  <input
                    type="date"
                    value={calendarAnchorDate}
                    onChange={(e) => setCalendarAnchorDate(e.target.value)}
                    className="ui-input ui-input-sm eq-date-auto"
                  />
                </div>
                <div className="ui-list-stack">
                  {(calendarReservations.length > 0 ? calendarReservations : detailEquipment.reservations).map((r) => {
                    const statusKey = RESERVATION_STATUS_KEYS[r.status];
                    return (
                    <div key={r.id} className="ui-list-row">
                      <div>
                        <strong>
                          {formatDate(r.startTime, DATE_TIME_OPTIONS)} → {formatDate(r.endTime, DATE_TIME_OPTIONS)}{' '}
                          <span className="badge badge-neutral eln-inline-badge">
                            {statusKey ? t(statusKey) : r.status}
                          </span>
                        </strong>
                        <div className="text-muted">
                          {r.purpose} — {r.reservedByName}
                          {r.experimentCode &&
                            t('equipment.calendar.experimentSuffix', { code: r.experimentCode })}
                        </div>
                        {r.rejectionReason && (
                          <div className="text-danger">
                            {t('equipment.calendar.rejectionReason', { reason: r.rejectionReason })}
                          </div>
                        )}
                      </div>
                      <div className="ui-action-row">
                        {canApproveReservation && r.status === 'pending' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleApproveReservation(r.id)}
                              className="btn-primary btn-sm"
                            >
                              {t('equipment.btn.approve')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectingReservationId(r.id)}
                              className="ui-btn-danger"
                            >
                              {t('equipment.btn.reject')}
                            </button>
                          </>
                        )}
                        {canWrite && (r.status === 'pending' || r.status === 'approved') && (
                          <button
                            type="button"
                            onClick={() => void handleCancelReservation(r.id)}
                            className="btn-secondary btn-sm"
                          >
                            {t('equipment.btn.cancelReservation')}
                          </button>
                        )}
                        {isLabAdmin && (
                          <button
                            type="button"
                            className="ui-btn-danger"
                            data-testid={`equipment-reservation-delete-${r.id}`}
                            onClick={() =>
                              setDeleteTarget({
                                kind: 'reservation',
                                id: r.id,
                                label: r.purpose,
                              })
                            }
                          >
                            {t('adminCrud.actions.delete')}
                          </button>
                        )}
                      </div>
                    </div>
                    );
                  })}
                  {detailEquipment.reservations.length === 0 && (
                    <p className="small-text text-muted">{t('equipment.calendar.empty')}</p>
                  )}
                </div>
              </div>
            ) : detailTab === 'maintenance' ? (
              <div className="ui-list-stack eq-tab-panel">
                {detailEquipment.maintenanceRecords.map((m) => (
                  <div key={m.id} className="ui-subcard small-text">
                    <div className="ui-toolbar-row">
                      <strong>
                        {t(MAINTENANCE_TYPE_KEYS[m.maintenanceType])} — {formatDateOnly(m.startDate)}
                        {m.isCorrection && (
                          <span className="badge badge-warning eln-inline-badge">
                            {t('equipment.maintenance.correctionBadge')}
                          </span>
                        )}
                      </strong>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => {
                            setCorrectionTargetId(m.id);
                            setShowMaintenanceModal(true);
                          }}
                          className="btn-secondary btn-sm"
                        >
                          {t('equipment.maintenance.addCorrectionBtn')}
                        </button>
                      )}
                    </div>
                    <p><span className="text-muted">{t('equipment.maintenance.reasonLabel')}</span> {m.reason}</p>
                    <p><span className="text-muted">{t('equipment.maintenance.actionsLabel')}</span> {m.actionsTaken}</p>
                    <p><span className="text-muted">{t('equipment.maintenance.outcomeLabel')}</span> {m.outcome} | <span className="text-muted">{t('equipment.maintenance.performedByLabel')}</span> {m.performedBy}</p>
                    {m.stockMovementId && (
                      <p className="text-success">
                        {t('equipment.maintenance.stockConsumption', {
                          itemCode: m.stockItemCode ?? '',
                          lotNumber: m.stockLotNumber ?? '',
                          quantity: m.stockQuantity ?? '',
                          unit: m.stockUnit ?? '',
                        })}
                      </p>
                    )}
                    {m.correctionReason && (
                      <p className="text-warning">
                        {t('equipment.maintenance.correctionReasonPrefix', {
                          reason: m.correctionReason,
                        })}
                      </p>
                    )}
                  </div>
                ))}
                {detailEquipment.maintenanceRecords.length === 0 && (
                  <p className="small-text text-muted">{t('equipment.maintenance.empty')}</p>
                )}
              </div>
            ) : detailTab === 'calibration' ? (
              <div className="ui-list-stack eq-tab-panel">
                {detailEquipment.calibrationRecords.map((c) => (
                  <div key={c.id} className="ui-subcard small-text">
                    <div className="ui-toolbar-row">
                      <strong>
                        {formatDateOnly(c.calibrationDate)} — {c.method}
                      </strong>
                      <span className="badge badge-neutral">
                        {t(ACCEPTANCE_KEYS[c.acceptanceStatus])}
                      </span>
                    </div>
                    <p><span className="text-muted">{t('equipment.calibration.referenceStandardLabel')}</span> {c.referenceStandard}</p>
                    <p><span className="text-muted">{t('equipment.calibration.resultLabel')}</span> {c.result}</p>
                    <p>
                      <span className="text-muted">{t('equipment.calibration.certificateLabel')}</span> {c.certificateReference || '—'} |{' '}
                      <span className="text-muted">{t('equipment.calibration.validUntilLabel')}</span> {formatDateOnly(c.validUntil)} |{' '}
                      <span className="text-muted">{t('equipment.calibration.nextLabel')}</span> {formatDateOnly(c.nextCalibrationDate)}
                    </p>
                  </div>
                ))}
                {detailEquipment.calibrationRecords.length === 0 && (
                  <p className="small-text text-muted">{t('equipment.calibration.empty')}</p>
                )}
              </div>
            ) : (
              <div className="ui-list-stack eq-tab-panel">
                {detailEquipment.usageLogs.map((u) => (
                  <div key={u.id} className="ui-subcard small-text">
                    <div className="ui-toolbar-row">
                      <strong>
                        {formatDate(u.startedAt, DATE_TIME_OPTIONS)} →{' '}
                        {u.endedAt ? formatDate(u.endedAt, DATE_TIME_OPTIONS) : t('equipment.usage.ongoing')}
                      </strong>
                      <div className="ui-action-row">
                        <span className="badge badge-neutral">
                          {u.status === 'completed'
                            ? t('equipment.usage.statusCompleted')
                            : t('equipment.usage.statusInProgress')}
                        </span>
                        {canWrite && u.status === 'in_progress' && (
                          <button
                            type="button"
                            onClick={() => setCompletingUsageId(u.id)}
                            className="btn-primary btn-sm"
                          >
                            {t('equipment.usage.completeBtn')}
                          </button>
                        )}
                      </div>
                    </div>
                    <p><span className="text-muted">{t('equipment.usage.userLabel')}</span> {u.userName} | <span className="text-muted">{t('equipment.usage.purposeLabel')}</span> {u.purpose}</p>
                    <div className="ui-action-row">
                      {u.experimentId && (
                        <button
                          type="button"
                          onClick={() => onNavigateToExperiment?.(u.experimentId!)}
                          className="link-button"
                        >
                          {t('equipment.usage.experimentLink', { code: u.experimentCode ?? '' })}
                        </button>
                      )}
                      {u.elnEntryId && u.experimentId && (
                        <button
                          type="button"
                          onClick={() => onNavigateToEln?.(u.experimentId!, u.elnEntryId!)}
                          className="link-button link-button-info"
                        >
                          {t('equipment.usage.elnLink', { code: u.elnEntryCode ?? '' })}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {detailEquipment.usageLogs.length === 0 && (
                  <p className="small-text text-muted">{t('equipment.usage.empty')}</p>
                )}
              </div>
            )}
          </div>
        </Drawer>
      )}

      {/* Create/Edit Equipment Drawer */}
      {showCreateEditModal && (
        <Drawer
          open
          onClose={() => setShowCreateEditModal(false)}
          size="lg"
          title={
            editingEquipment
              ? t('equipment.form.editTitle', { code: editingEquipment.equipmentCode })
              : t('equipment.form.createTitle')
          }
        >
          <form onSubmit={handleSaveEquipment} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              {!editingEquipment && (
                <input
                  required
                  placeholder={t('equipment.form.codePlaceholder')}
                  value={eqForm.equipmentCode}
                  onChange={(e) => setEqForm({ ...eqForm, equipmentCode: e.target.value })}
                  className="ui-input"
                />
              )}
              <input
                required
                placeholder={t('equipment.form.namePlaceholder')}
                value={eqForm.name}
                onChange={(e) => setEqForm({ ...eqForm, name: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder={t('equipment.form.categoryPlaceholder')}
                value={eqForm.category}
                onChange={(e) => setEqForm({ ...eqForm, category: e.target.value })}
                className="ui-input"
              />
              <select
                value={eqForm.status}
                onChange={(e) => setEqForm({ ...eqForm, status: e.target.value as EquipmentStatus })}
                className="ui-select"
              >
                {(
                  Object.entries(EQUIPMENT_STATUS_KEYS) as Array<[EquipmentStatus, TranslationKey]>
                ).map(([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                ))}
              </select>
              <input
                placeholder={t('equipment.form.brandPlaceholder')}
                value={eqForm.brand}
                onChange={(e) => setEqForm({ ...eqForm, brand: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder={t('equipment.form.modelPlaceholder')}
                value={eqForm.model}
                onChange={(e) => setEqForm({ ...eqForm, model: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder={t('equipment.form.serialNumberPlaceholder')}
                value={eqForm.serialNumber}
                onChange={(e) => setEqForm({ ...eqForm, serialNumber: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder={t('equipment.form.manufacturerPlaceholder')}
                value={eqForm.manufacturer}
                onChange={(e) => setEqForm({ ...eqForm, manufacturer: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder={t('equipment.form.supplierPlaceholder')}
                value={eqForm.supplier}
                onChange={(e) => setEqForm({ ...eqForm, supplier: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder={t('equipment.form.physicalLocationPlaceholder')}
                value={eqForm.physicalLocation}
                onChange={(e) => setEqForm({ ...eqForm, physicalLocation: e.target.value })}
                className="ui-input"
              />
              <select
                value={eqForm.storageLocationId}
                onChange={(e) => setEqForm({ ...eqForm, storageLocationId: e.target.value })}
                className="ui-select"
              >
                <option value="">{t('equipment.form.storageLocationOptional')}</option>
                {storageLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                placeholder={t('equipment.form.maintenanceIntervalPlaceholder')}
                value={eqForm.maintenanceIntervalDays}
                onChange={(e) => setEqForm({ ...eqForm, maintenanceIntervalDays: e.target.value })}
                className="ui-input"
              />
            </div>
            <div className="ui-action-row">
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={eqForm.requiresCalibration}
                  onChange={(e) => setEqForm({ ...eqForm, requiresCalibration: e.target.checked })}
                />
                {t('equipment.form.requiresCalibration')}
              </label>
              {eqForm.requiresCalibration && (
                <input
                  type="number"
                  min={1}
                  placeholder={t('equipment.form.calibrationIntervalPlaceholder')}
                  value={eqForm.calibrationIntervalDays}
                  onChange={(e) => setEqForm({ ...eqForm, calibrationIntervalDays: e.target.value })}
                  className="ui-input eq-calibration-interval-input"
                />
              )}
            </div>
            <textarea
              rows={2}
              placeholder={t('equipment.form.technicalSpecsPlaceholder')}
              value={eqForm.technicalSpecs}
              onChange={(e) => setEqForm({ ...eqForm, technicalSpecs: e.target.value })}
              className="ui-textarea"
            />
            <textarea
              rows={2}
              placeholder={t('equipment.form.usageInstructionsPlaceholder')}
              value={eqForm.usageInstructions}
              onChange={(e) => setEqForm({ ...eqForm, usageInstructions: e.target.value })}
              className="ui-textarea"
            />
            <div className="ui-action-row-end">
              <button
                type="button"
                onClick={() => setShowCreateEditModal(false)}
                className="btn-secondary"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="btn-primary"
              >
                {t('common.save')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Create Reservation Drawer */}
      {showReserveModal && detailEquipment && (
        <Drawer
          open
          onClose={() => setShowReserveModal(false)}
          size="md"
          title={t('equipment.reserveForm.title', { code: detailEquipment.equipmentCode })}
        >
          <form onSubmit={handleCreateReservation} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              <label className="form-group">
                <span className="small-text">{t('equipment.reserveForm.startLabel')}</span>
                <input
                  required
                  type="datetime-local"
                  value={resForm.startTime}
                  onChange={(e) => setResForm({ ...resForm, startTime: e.target.value })}
                  className="ui-input"
                />
              </label>
              <label className="form-group">
                <span className="small-text">{t('equipment.reserveForm.endLabel')}</span>
                <input
                  required
                  type="datetime-local"
                  value={resForm.endTime}
                  onChange={(e) => setResForm({ ...resForm, endTime: e.target.value })}
                  className="ui-input"
                />
              </label>
            </div>
            <input
              required
              placeholder={t('equipment.reserveForm.purposePlaceholder')}
              value={resForm.purpose}
              onChange={(e) => setResForm({ ...resForm, purpose: e.target.value })}
              className="ui-input"
            />
            <select
              value={resForm.projectId}
              onChange={(e) => setResForm({ ...resForm, projectId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('equipment.reserveForm.projectOptional')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
            <select
              value={resForm.experimentId}
              onChange={(e) => setResForm({ ...resForm, experimentId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('equipment.reserveForm.experimentOptional')}</option>
              {experiments.map((exp) => (
                <option key={exp.id} value={exp.id}>
                  {exp.experimentCode} — {exp.title}
                </option>
              ))}
            </select>
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowReserveModal(false)} className="btn-secondary">
                {t('common.cancel')}
              </button>
              <button type="submit" className="ui-btn-info">
                {t('equipment.reserveForm.submitBtn')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Reject Reservation Modal */}
      {rejectingReservationId && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <form onSubmit={handleRejectReservation} className="modal-panel modal-panel-padded">
            <h3>{t('equipment.rejectModal.title')}</h3>
            <textarea
              required
              rows={3}
              placeholder={t('equipment.rejectModal.reasonPlaceholder')}
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              className="ui-textarea"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setRejectingReservationId(null)} className="btn-secondary">
                {t('common.cancel')}
              </button>
              <button type="submit" className="ui-btn-danger">
                {t('equipment.btn.reject')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Maintenance Drawer */}
      {showMaintenanceModal && detailEquipment && (
        <Drawer
          open
          onClose={() => setShowMaintenanceModal(false)}
          size="md"
          title={
            correctionTargetId
              ? t('equipment.maintForm.correctionTitle', { code: detailEquipment.equipmentCode })
              : t('equipment.maintForm.createTitle', { code: detailEquipment.equipmentCode })
          }
        >
          <form onSubmit={handleCreateMaintenance} className="drawer-form-stack">
            {correctionTargetId && (
              <input
                required
                placeholder={t('equipment.maintForm.correctionReasonPlaceholder')}
                value={maintForm.correctionReason}
                onChange={(e) => setMaintForm({ ...maintForm, correctionReason: e.target.value })}
                className="ui-input"
              />
            )}
            <div className="ui-form-grid-2">
              <select
                value={maintForm.maintenanceType}
                onChange={(e) => setMaintForm({ ...maintForm, maintenanceType: e.target.value as MaintenanceType })}
                className="ui-select"
              >
                {(
                  Object.entries(MAINTENANCE_TYPE_KEYS) as Array<[MaintenanceType, TranslationKey]>
                ).map(([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                ))}
              </select>
              <input
                required
                type="date"
                value={maintForm.startDate}
                onChange={(e) => setMaintForm({ ...maintForm, startDate: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder={t('equipment.maintForm.performedByPlaceholder')}
                value={maintForm.performedBy}
                onChange={(e) => setMaintForm({ ...maintForm, performedBy: e.target.value })}
                className="ui-input"
              />
              <input
                type="date"
                placeholder={t('equipment.maintForm.nextDatePlaceholder')}
                value={maintForm.nextMaintenanceDate}
                onChange={(e) => setMaintForm({ ...maintForm, nextMaintenanceDate: e.target.value })}
                className="ui-input"
              />
            </div>
            <input
              required
              placeholder={t('equipment.maintForm.reasonPlaceholder')}
              value={maintForm.reason}
              onChange={(e) => setMaintForm({ ...maintForm, reason: e.target.value })}
              className="ui-input"
            />
            <textarea
              required
              rows={2}
              placeholder={t('equipment.maintForm.actionsPlaceholder')}
              value={maintForm.actionsTaken}
              onChange={(e) => setMaintForm({ ...maintForm, actionsTaken: e.target.value })}
              className="ui-textarea"
            />
            <input
              required
              placeholder={t('equipment.maintForm.outcomePlaceholder')}
              value={maintForm.outcome}
              onChange={(e) => setMaintForm({ ...maintForm, outcome: e.target.value })}
              className="ui-input"
            />
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={maintForm.useSparePart}
                onChange={(e) => setMaintForm({ ...maintForm, useSparePart: e.target.checked })}
              />
              {t('equipment.maintForm.useSparePartLabel')}
            </label>
            {maintForm.useSparePart && (
              <div className="ui-form-grid-2 ui-subcard">
                <select
                  required
                  value={maintForm.spareInventoryItemId}
                  onChange={(e) =>
                    setMaintForm({ ...maintForm, spareInventoryItemId: e.target.value, spareLotId: '', spareUnit: '' })
                  }
                  className="ui-select ui-select-sm"
                >
                  <option value="">{t('equipment.maintForm.selectInventoryItem')}</option>
                  {inventoryItems.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.itemCode} — {i.name}
                    </option>
                  ))}
                </select>
                <select
                  required
                  value={maintForm.spareLotId}
                  onChange={(e) => setMaintForm({ ...maintForm, spareLotId: e.target.value })}
                  className="ui-select ui-select-sm"
                >
                  <option value="">{t('equipment.maintForm.selectLot')}</option>
                  {inventoryLots.map((l) => (
                    <option key={l.id} value={l.id}>
                      {t('equipment.maintForm.lotOption', {
                        lotNumber: l.lotNumber,
                        quantity: l.currentQuantity,
                        unit: l.unit,
                      })}
                    </option>
                  ))}
                </select>
                <input
                  required
                  type="number"
                  min={0.001}
                  step="any"
                  value={maintForm.spareQuantity}
                  onChange={(e) => setMaintForm({ ...maintForm, spareQuantity: e.target.value })}
                  placeholder={t('equipment.maintForm.quantityPlaceholder')}
                  className="ui-input ui-input-sm"
                />
                <input
                  required
                  value={maintForm.spareUnit}
                  onChange={(e) => setMaintForm({ ...maintForm, spareUnit: e.target.value })}
                  placeholder={t('equipment.maintForm.unitPlaceholder')}
                  className="ui-input ui-input-sm"
                />
              </div>
            )}
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowMaintenanceModal(false)} className="btn-secondary">
                {t('common.cancel')}
              </button>
              <button type="submit" className="ui-btn-warning">
                {t('common.save')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Calibration Drawer */}
      {showCalibrationModal && detailEquipment && (
        <Drawer
          open
          onClose={() => setShowCalibrationModal(false)}
          size="md"
          title={t('equipment.calForm.title', { code: detailEquipment.equipmentCode })}
        >
          <form onSubmit={handleCreateCalibration} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              <input
                required
                type="date"
                value={calForm.calibrationDate}
                onChange={(e) => setCalForm({ ...calForm, calibrationDate: e.target.value })}
                className="ui-input"
              />
              <select
                value={calForm.acceptanceStatus}
                onChange={(e) =>
                  setCalForm({ ...calForm, acceptanceStatus: e.target.value as CalibrationAcceptanceStatus })
                }
                className="ui-select"
              >
                {(['passed', 'conditional', 'failed'] as const).map((status) => (
                  <option key={status} value={status}>
                    {t(ACCEPTANCE_KEYS[status])}
                  </option>
                ))}
              </select>
              <input
                required
                placeholder={t('equipment.calForm.performedByPlaceholder')}
                value={calForm.performedBy}
                onChange={(e) => setCalForm({ ...calForm, performedBy: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder={t('equipment.calForm.certificatePlaceholder')}
                value={calForm.certificateReference}
                onChange={(e) => setCalForm({ ...calForm, certificateReference: e.target.value })}
                className="ui-input"
              />
              <label className="form-group">
                <span className="small-text">{t('equipment.calForm.validUntilLabel')}</span>
                <input
                  type="date"
                  value={calForm.validUntil}
                  onChange={(e) => setCalForm({ ...calForm, validUntil: e.target.value })}
                  className="ui-input ui-input-sm"
                />
              </label>
              <label className="form-group">
                <span className="small-text">{t('equipment.calForm.nextCalibrationLabel')}</span>
                <input
                  type="date"
                  value={calForm.nextCalibrationDate}
                  onChange={(e) => setCalForm({ ...calForm, nextCalibrationDate: e.target.value })}
                  className="ui-input ui-input-sm"
                />
              </label>
            </div>
            <input
              required
              placeholder={t('equipment.calForm.methodPlaceholder')}
              value={calForm.method}
              onChange={(e) => setCalForm({ ...calForm, method: e.target.value })}
              className="ui-input"
            />
            <input
              required
              placeholder={t('equipment.calForm.referenceStandardPlaceholder')}
              value={calForm.referenceStandard}
              onChange={(e) => setCalForm({ ...calForm, referenceStandard: e.target.value })}
              className="ui-input"
            />
            <input
              required
              placeholder={t('equipment.calForm.resultPlaceholder')}
              value={calForm.result}
              onChange={(e) => setCalForm({ ...calForm, result: e.target.value })}
              className="ui-input"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowCalibrationModal(false)} className="btn-secondary">
                {t('common.cancel')}
              </button>
              <button type="submit" className="ui-btn-indigo">
                {t('common.save')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Start Usage Drawer */}
      {showStartUsageModal && detailEquipment && (
        <Drawer
          open
          onClose={() => setShowStartUsageModal(false)}
          size="md"
          title={t('equipment.usageForm.startTitle', { code: detailEquipment.equipmentCode })}
        >
          <form onSubmit={handleStartUsage} className="drawer-form-stack">
            <input
              required
              placeholder={t('equipment.usageForm.purposePlaceholder')}
              value={usageStartForm.purpose}
              onChange={(e) => setUsageStartForm({ ...usageStartForm, purpose: e.target.value })}
              className="ui-input"
            />
            <select
              value={usageStartForm.experimentId}
              onChange={(e) => setUsageStartForm({ ...usageStartForm, experimentId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('equipment.reserveForm.experimentOptional')}</option>
              {experiments.map((exp) => (
                <option key={exp.id} value={exp.id}>
                  {exp.experimentCode} — {exp.title}
                </option>
              ))}
            </select>
            <select
              value={usageStartForm.elnEntryId}
              onChange={(e) => setUsageStartForm({ ...usageStartForm, elnEntryId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('equipment.usageForm.elnOptional')}</option>
              {elnEntries.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.entryCode} — {entry.title}
                </option>
              ))}
            </select>
            <input
              placeholder={t('equipment.usageForm.preUseConditionPlaceholder')}
              value={usageStartForm.preUseCondition}
              onChange={(e) => setUsageStartForm({ ...usageStartForm, preUseCondition: e.target.value })}
              className="ui-input"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowStartUsageModal(false)} className="btn-secondary">
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn-primary">
                {t('equipment.usageForm.startBtn')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Complete Usage Modal */}
      {completingUsageId && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <form onSubmit={handleCompleteUsage} className="modal-panel modal-panel-padded">
            <h3>{t('equipment.usageForm.completeTitle')}</h3>
            <input
              placeholder={t('equipment.usageForm.postUseConditionPlaceholder')}
              value={usageCompleteForm.postUseCondition}
              onChange={(e) => setUsageCompleteForm({ ...usageCompleteForm, postUseCondition: e.target.value })}
              className="ui-input"
            />
            <textarea
              rows={2}
              placeholder={t('equipment.usageForm.notesPlaceholder')}
              value={usageCompleteForm.notes}
              onChange={(e) => setUsageCompleteForm({ ...usageCompleteForm, notes: e.target.value })}
              className="ui-textarea"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setCompletingUsageId(null)} className="btn-secondary">
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn-primary">
                {t('equipment.usage.completeBtn')}
              </button>
            </div>
          </form>
        </div>
      )}
      <LabelPrintDrawer
        open={labelDrawerOpen}
        onClose={() => setLabelDrawerOpen(false)}
        targetType="equipment"
        targetTypeLabel={t('equipment.labels.targetTypeLabel')}
        items={items.map((eq) => ({
          id: eq.id,
          code: eq.equipmentCode,
          label: eq.name,
        }))}
      />

      <BulkCsvImportDrawer
        open={csvImportOpen}
        onClose={() => setCsvImportOpen(false)}
        entity="equipment"
        entityLabel={t('equipment.csv.entityLabel')}
        onImported={() => void loadListAndAlerts()}
      />

      {detailEquipment && (
        <RecurringReservationDrawer
          open={showRecurringEquipmentDrawer}
          onClose={() => setShowRecurringEquipmentDrawer(false)}
          targetType="equipment"
          targetId={detailEquipment.id}
          targetLabel={`${detailEquipment.equipmentCode} — ${detailEquipment.name}`}
          projects={projects}
          onCreated={async ({ createdCount, skippedCount }) => {
            setActionMessage(
              skippedCount > 0
                ? t('equipment.msg.recurringCreatedWithSkipped', { createdCount, skippedCount })
                : t('equipment.msg.recurringCreated', { createdCount })
            );
            await openDetail(detailEquipment.id);
          }}
        />
      )}
      <AdminDeleteConfirmDrawer
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        itemLabel={deleteTarget?.label ?? ''}
        testIdPrefix="equipment"
        onConfirmDelete={async (force) => {
          if (!deleteTarget) return;
          if (deleteTarget.kind === 'equipment') {
            await deleteEquipmentApi(deleteTarget.id, force);
            setActionMessage(t('adminCrud.feedback.deleted', { label: deleteTarget.label }));
            setDetailEquipment(null);
            await loadListAndAlerts();
          } else {
            await deleteEquipmentReservationApi(deleteTarget.id);
            setActionMessage(t('adminCrud.feedback.deleted', { label: deleteTarget.label }));
            if (detailEquipment) await openDetail(detailEquipment.id);
          }
        }}
        onArchiveInstead={
          deleteTarget?.kind === 'equipment' && !deleteTarget.isArchived
            ? async () => {
                await archiveEquipmentApi(deleteTarget.id);
                setActionMessage(t('adminCrud.feedback.archived', { label: deleteTarget.label }));
                await loadListAndAlerts();
                if (detailEquipment?.id === deleteTarget.id) await openDetail(deleteTarget.id);
              }
            : undefined
        }
      />
        </>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Drawer } from './ui/Drawer.js';
import {
  approveEquipmentReservationApi,
  archiveEquipmentApi,
  cancelEquipmentReservationApi,
  createEquipmentApi,
  createEquipmentCalibrationApi,
  createEquipmentMaintenanceApi,
  createEquipmentReservationApi,
  completeEquipmentUsageApi,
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

const EQUIPMENT_STATUS_LABELS: Record<EquipmentStatus, string> = {
  active: 'Aktif / Kullanılabilir',
  out_of_service: 'Kullanım Dışı',
  maintenance: 'Bakımda',
  calibration: 'Kalibrasyonda',
  out_of_order: 'Arızalı',
  retired: 'Hizmetten Çıkarıldı',
};

const EQUIPMENT_STATUS_COLORS: Record<EquipmentStatus, string> = {
  active: 'badge-success',
  out_of_service: 'badge-neutral',
  maintenance: 'badge-warning',
  calibration: 'badge-info',
  out_of_order: 'badge-danger',
  retired: 'badge-neutral',
};

const CALIBRATION_STATUS_LABELS: Record<ComputedCalibrationStatus, string> = {
  valid: 'Geçerli',
  expiring_soon: 'Yaklaşıyor',
  expired: 'Süresi Dolmuş',
  failed: 'Başarısız',
  not_required: 'Gerekmiyor',
};

const CALIBRATION_STATUS_COLORS: Record<ComputedCalibrationStatus, string> = {
  valid: 'badge-success',
  expiring_soon: 'badge-warning',
  expired: 'badge-danger',
  failed: 'badge-danger',
  not_required: 'badge-neutral',
};

const RESERVATION_STATUS_LABELS: Record<string, string> = {
  pending: 'Onay Bekliyor',
  approved: 'Onaylandı',
  rejected: 'Reddedildi',
  cancelled: 'İptal Edildi',
  completed: 'Tamamlandı',
};

const MAINTENANCE_TYPE_LABELS: Record<MaintenanceType, string> = {
  periodic: 'Periyodik Bakım',
  breakdown: 'Arıza Bakımı',
  preventive: 'Önleyici Bakım',
  part_replacement: 'Parça Değişimi',
  cleaning_check: 'Temizlik / Kontrol',
  other: 'Diğer',
};

const ACCEPTANCE_LABELS: Record<CalibrationAcceptanceStatus, string> = {
  passed: 'Geçti',
  failed: 'Başarısız',
  conditional: 'Koşullu',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('tr-TR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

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
  const canWrite = activeLab.role !== 'viewer';
  const canApproveReservation =
    activeLab.role === 'lab_admin' || activeLab.role === 'principal_investigator';
  const canArchive =
    activeLab.role === 'lab_admin' || activeLab.role === 'principal_investigator';

  const [items, setItems] = useState<EquipmentSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [alerts, setAlerts] = useState<EquipmentAlertsSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setError(err instanceof Error ? err.message : 'Cihaz listesi yüklenemedi.');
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
      setActionError(err instanceof Error ? err.message : 'Cihaz detayı yüklenemedi.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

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
        setActionMessage('Cihaz bilgileri güncellendi.');
        if (detailEquipment?.id === editingEquipment.id) {
          await openDetail(editingEquipment.id);
        }
      } else {
        const res = await createEquipmentApi({
          equipmentCode: eqForm.equipmentCode.trim(),
          ...payload,
        });
        setActionMessage(`Yeni cihaz eklendi: ${res.equipment.equipmentCode}`);
      }
      setShowCreateEditModal(false);
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Cihaz kaydedilemedi.');
    }
  };

  const handleArchiveEquipment = async (eq: EquipmentSummaryItem) => {
    setActionError(null);
    try {
      await archiveEquipmentApi(eq.id);
      setActionMessage(`${eq.equipmentCode} arşivlendi.`);
      if (detailEquipment?.id === eq.id) {
        await openDetail(eq.id);
      }
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Arşivleme başarısız.');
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
      setActionMessage('Rezervasyon talebi oluşturuldu.');
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Rezervasyon oluşturulamadı.');
    }
  };

  const handleApproveReservation = async (id: string) => {
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await approveEquipmentReservationApi(id);
      setActionMessage('Rezervasyon onaylandı.');
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Onaylama başarısız.');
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
      setActionMessage('Rezervasyon reddedildi.');
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Reddetme başarısız.');
    }
  };

  const handleCancelReservation = async (id: string) => {
    if (!detailEquipment) return;
    setActionError(null);
    try {
      await cancelEquipmentReservationApi(id);
      setActionMessage('Rezervasyon iptal edildi.');
      await openDetail(detailEquipment.id);
      await loadCalendarReservations();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'İptal işlemi başarısız.');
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
                unit: maintForm.spareUnit.trim() || 'adet',
              }
            : null,
        isCorrection: Boolean(correctionTargetId),
        correctsRecordId: correctionTargetId,
        correctionReason: correctionTargetId ? maintForm.correctionReason.trim() : null,
      });
      setShowMaintenanceModal(false);
      setCorrectionTargetId(null);
      setActionMessage('Bakım kaydı oluşturuldu.');
      await openDetail(detailEquipment.id);
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Bakım kaydı oluşturulamadı.');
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
      setActionMessage('Kalibrasyon kaydı oluşturuldu.');
      await openDetail(detailEquipment.id);
      await loadListAndAlerts();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Kalibrasyon kaydı oluşturulamadı.');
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
      setActionMessage('Cihaz kullanımı başlatıldı.');
      await openDetail(detailEquipment.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Kullanım başlatılamadı.');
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
      setActionMessage('Cihaz kullanımı tamamlandı.');
      await openDetail(detailEquipment.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Kullanım tamamlanamadı.');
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
            Cihaz ve Ekipman Yönetimi
          </h2>
          <p className="section-desc">
            Laboratuvar cihaz envanteri, rezervasyon takvimi, bakım, kalibrasyon ve kullanım kayıtları
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={openCreateModal}
            className="btn-primary"
          >
            + Yeni Cihaz Ekle
          </button>
        )}
      </div>

      {/* Alerts banner */}
      {alerts && alertCount > 0 && (
        <div className="alert-warning">
          <strong>Bakım ve Kalibrasyon Uyarıları (30 Gün)</strong>
          <div className="ui-action-row small-text" style={{ marginTop: '0.25rem' }}>
            {alerts.overdueMaintenance.length > 0 && (
              <span className="text-danger">
                Geciken Bakım: {alerts.overdueMaintenance.map((e) => e.equipmentCode).join(', ')}
              </span>
            )}
            {alerts.upcomingMaintenance.length > 0 && (
              <span>
                Yaklaşan Bakım: {alerts.upcomingMaintenance.map((e) => e.equipmentCode).join(', ')}
              </span>
            )}
            {alerts.expiredOrFailedCalibration.length > 0 && (
              <span className="text-danger">
                Geçersiz/Süresi Dolmuş Kalibrasyon:{' '}
                {alerts.expiredOrFailedCalibration.map((e) => e.equipmentCode).join(', ')}
              </span>
            )}
            {alerts.expiringCalibration.length > 0 && (
              <span>
                Yaklaşan Kalibrasyon:{' '}
                {alerts.expiringCalibration.map((e) => e.equipmentCode).join(', ')}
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
          placeholder="Kod, ad, marka, model, seri no..."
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
          <option value="">Tüm Kategoriler</option>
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
          <option value="">Tüm Durumlar</option>
          {Object.entries(EQUIPMENT_STATUS_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <select
          value={calibrationFilter}
          onChange={(e) => {
            setCalibrationFilter(e.target.value as ComputedCalibrationStatus | '');
            setPage(1);
          }}
          className="ui-select"
        >
          <option value="">Kalibrasyon: Tümü</option>
          {Object.entries(CALIBRATION_STATUS_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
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
            Bakım Gerekli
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
            Arşiv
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
                Kod
              </th>
              <th
                className="sortable-th"
                onClick={() => {
                  setSortBy('name');
                  setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
                }}
              >
                Cihaz Adı
              </th>
              <th>Kategori / Marka</th>
              <th>Durum</th>
              <th>Kalibrasyon</th>
              <th>Sonraki Bakım</th>
              <th>Konum</th>
              <th className="text-right">İşlem</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} className="text-center text-muted">
                  Yükleniyor...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={8} className="text-center text-muted">
                  Kayıtlı cihaz bulunamadı.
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
                      <div className="small-text text-muted mono-code">SN: {eq.serialNumber}</div>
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
                      {EQUIPMENT_STATUS_LABELS[eq.status]}
                    </span>
                  </td>
                  <td>
                    <span className={`badge ${CALIBRATION_STATUS_COLORS[eq.calibrationStatus]}`}>
                      {CALIBRATION_STATUS_LABELS[eq.calibrationStatus]}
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
                        Detay
                      </button>
                      {canWrite && !eq.isArchived && (
                        <button
                          type="button"
                          onClick={() => openEditModal(eq)}
                          className="btn-secondary btn-sm"
                        >
                          Düzenle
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
          <span>Toplam {total} cihaz</span>
          <div className="pagination-controls">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="btn-secondary btn-sm"
            >
              Önceki
            </button>
            <span>
              Sayfa {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="btn-secondary btn-sm"
            >
              Sonraki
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
                {EQUIPMENT_STATUS_LABELS[detailEquipment.status]}
              </span>
              <span className={`badge ${CALIBRATION_STATUS_COLORS[detailEquipment.calibrationStatus]}`}>
                Kalibrasyon: {CALIBRATION_STATUS_LABELS[detailEquipment.calibrationStatus]}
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
                    + Rezervasyon
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCorrectionTargetId(null);
                      setShowMaintenanceModal(true);
                    }}
                    className="ui-btn-warning"
                  >
                    + Bakım Kaydı
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCalibrationModal(true)}
                    className="ui-btn-indigo"
                  >
                    + Kalibrasyon
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowStartUsageModal(true)}
                    className="btn-primary btn-sm"
                  >
                    Kullanımı Başlat
                  </button>
                </>
              )}
              {canArchive && !detailEquipment.isArchived && (
                <button
                  type="button"
                  onClick={() => void handleArchiveEquipment(detailEquipment)}
                  className="ui-btn-danger-outline"
                >
                  Arşivle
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
                  ['info', 'Genel & Teknik Bilgiler'],
                  ['calendar', `Rezervasyon Takvimi (${detailEquipment.reservations.length})`],
                  ['maintenance', `Bakım Geçmişi (${detailEquipment.maintenanceRecords.length})`],
                  ['calibration', `Kalibrasyon Geçmişi (${detailEquipment.calibrationRecords.length})`],
                  ['usage', `Kullanım Logları (${detailEquipment.usageLogs.length})`],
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
              <div className="text-center text-muted" style={{ padding: '2rem 0' }}>Yükleniyor...</div>
            ) : detailTab === 'info' ? (
              <div className="ui-detail-grid-2">
                <div className="ui-subcard">
                  <h4>Kimlik ve Konum</h4>
                  <p><span className="text-muted">Kategori:</span> {detailEquipment.category}</p>
                  <p><span className="text-muted">Marka / Model:</span> {[detailEquipment.brand, detailEquipment.model].filter(Boolean).join(' ') || '—'}</p>
                  <p><span className="text-muted">Seri No:</span> {detailEquipment.serialNumber || '—'}</p>
                  <p><span className="text-muted">Üretici:</span> {detailEquipment.manufacturer || '—'}</p>
                  <p><span className="text-muted">Tedarikçi:</span> {detailEquipment.supplier || '—'}</p>
                  <p><span className="text-muted">Fiziksel Konum:</span> {detailEquipment.physicalLocation || detailEquipment.storageLocationName || '—'}</p>
                  <p><span className="text-muted">Sorumlu:</span> {detailEquipment.responsibleUserName || '—'}</p>
                  <p><span className="text-muted">Satın Alma / Kurulum / Garanti:</span> {formatDateOnly(detailEquipment.purchaseDate)} / {formatDateOnly(detailEquipment.installationDate)} / {formatDateOnly(detailEquipment.warrantyEndDate)}</p>
                </div>
                <div className="ui-subcard">
                  <h4>Teknik Özellikler & Talimatlar</h4>
                  <p><span className="text-muted">Kalibrasyon Zorunlu:</span> {detailEquipment.requiresCalibration ? `Evet (${detailEquipment.calibrationIntervalDays ?? '—'} gün)` : 'Hayır'}</p>
                  <p><span className="text-muted">Bakım Periyodu:</span> {detailEquipment.maintenanceIntervalDays ? `${detailEquipment.maintenanceIntervalDays} gün` : '—'}</p>
                  <div>
                    <div className="small-text text-muted">Teknik Özellikler</div>
                    <p className="text-prewrap small-text">{detailEquipment.technicalSpecs || '—'}</p>
                  </div>
                  <div>
                    <div className="small-text text-muted">Kullanım Talimatları</div>
                    <p className="text-prewrap small-text">{detailEquipment.usageInstructions || '—'}</p>
                  </div>
                  <div>
                    <div className="small-text text-muted">Açıklama</div>
                    <p className="text-prewrap small-text">{detailEquipment.description || '—'}</p>
                  </div>
                </div>
              </div>
            ) : detailTab === 'calendar' ? (
              <div className="section-stack" style={{ marginTop: '1rem' }}>
                <div className="ui-toolbar-row">
                  <div className="ui-action-row">
                    {(['daily', 'weekly', 'monthly'] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setCalendarView(v)}
                        className={`ui-tab-pill ${calendarView === v ? 'active' : ''}`}
                      >
                        {v === 'daily' ? 'Günlük' : v === 'weekly' ? 'Haftalık' : 'Aylık'}
                      </button>
                    ))}
                  </div>
                  <input
                    type="date"
                    value={calendarAnchorDate}
                    onChange={(e) => setCalendarAnchorDate(e.target.value)}
                    className="ui-input ui-input-sm"
                    style={{ width: 'auto' }}
                  />
                </div>
                <div className="ui-list-stack">
                  {(calendarReservations.length > 0 ? calendarReservations : detailEquipment.reservations).map((r) => (
                    <div key={r.id} className="ui-list-row">
                      <div>
                        <strong>
                          {formatDateTime(r.startTime)} → {formatDateTime(r.endTime)}{' '}
                          <span className="badge badge-neutral eln-inline-badge">
                            {RESERVATION_STATUS_LABELS[r.status] ?? r.status}
                          </span>
                        </strong>
                        <div className="text-muted">
                          {r.purpose} — {r.reservedByName}
                          {r.experimentCode && ` (Deney: ${r.experimentCode})`}
                        </div>
                        {r.rejectionReason && (
                          <div className="text-danger">Red gerekçesi: {r.rejectionReason}</div>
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
                              Onayla
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectingReservationId(r.id)}
                              className="ui-btn-danger"
                            >
                              Reddet
                            </button>
                          </>
                        )}
                        {canWrite && (r.status === 'pending' || r.status === 'approved') && (
                          <button
                            type="button"
                            onClick={() => void handleCancelReservation(r.id)}
                            className="btn-secondary btn-sm"
                          >
                            İptal Et
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {detailEquipment.reservations.length === 0 && (
                    <p className="small-text text-muted">Rezervasyon kaydı bulunmuyor.</p>
                  )}
                </div>
              </div>
            ) : detailTab === 'maintenance' ? (
              <div className="ui-list-stack" style={{ marginTop: '1rem' }}>
                {detailEquipment.maintenanceRecords.map((m) => (
                  <div key={m.id} className="ui-subcard small-text">
                    <div className="ui-toolbar-row">
                      <strong>
                        {MAINTENANCE_TYPE_LABELS[m.maintenanceType]} — {formatDateOnly(m.startDate)}
                        {m.isCorrection && (
                          <span className="badge badge-warning eln-inline-badge">
                            Düzeltme Kaydı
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
                          Düzeltme Kaydı Ekle
                        </button>
                      )}
                    </div>
                    <p><span className="text-muted">Neden:</span> {m.reason}</p>
                    <p><span className="text-muted">İşlemler:</span> {m.actionsTaken}</p>
                    <p><span className="text-muted">Sonuç:</span> {m.outcome} | <span className="text-muted">Yapan:</span> {m.performedBy}</p>
                    {m.stockMovementId && (
                      <p className="text-success">
                        Stok Tüketimi: {m.stockItemCode} ({m.stockLotNumber}) — {m.stockQuantity} {m.stockUnit}
                      </p>
                    )}
                    {m.correctionReason && (
                      <p className="text-warning">Düzeltme gerekçesi: {m.correctionReason}</p>
                    )}
                  </div>
                ))}
                {detailEquipment.maintenanceRecords.length === 0 && (
                  <p className="small-text text-muted">Bakım kaydı bulunmuyor.</p>
                )}
              </div>
            ) : detailTab === 'calibration' ? (
              <div className="ui-list-stack" style={{ marginTop: '1rem' }}>
                {detailEquipment.calibrationRecords.map((c) => (
                  <div key={c.id} className="ui-subcard small-text">
                    <div className="ui-toolbar-row">
                      <strong>
                        {formatDateOnly(c.calibrationDate)} — {c.method}
                      </strong>
                      <span className="badge badge-neutral">
                        {ACCEPTANCE_LABELS[c.acceptanceStatus]}
                      </span>
                    </div>
                    <p><span className="text-muted">Referans Standart:</span> {c.referenceStandard}</p>
                    <p><span className="text-muted">Sonuç:</span> {c.result}</p>
                    <p>
                      <span className="text-muted">Sertifika:</span> {c.certificateReference || '—'} |{' '}
                      <span className="text-muted">Geçerlilik:</span> {formatDateOnly(c.validUntil)} |{' '}
                      <span className="text-muted">Sonraki:</span> {formatDateOnly(c.nextCalibrationDate)}
                    </p>
                  </div>
                ))}
                {detailEquipment.calibrationRecords.length === 0 && (
                  <p className="small-text text-muted">Kalibrasyon kaydı bulunmuyor.</p>
                )}
              </div>
            ) : (
              <div className="ui-list-stack" style={{ marginTop: '1rem' }}>
                {detailEquipment.usageLogs.map((u) => (
                  <div key={u.id} className="ui-subcard small-text">
                    <div className="ui-toolbar-row">
                      <strong>
                        {formatDateTime(u.startedAt)} → {u.endedAt ? formatDateTime(u.endedAt) : 'Devam Ediyor'}
                      </strong>
                      <div className="ui-action-row">
                        <span className="badge badge-neutral">
                          {u.status === 'completed' ? 'Tamamlandı' : 'Kullanımda'}
                        </span>
                        {canWrite && u.status === 'in_progress' && (
                          <button
                            type="button"
                            onClick={() => setCompletingUsageId(u.id)}
                            className="btn-primary btn-sm"
                          >
                            Tamamla
                          </button>
                        )}
                      </div>
                    </div>
                    <p><span className="text-muted">Kullanıcı:</span> {u.userName} | <span className="text-muted">Amaç:</span> {u.purpose}</p>
                    <div className="ui-action-row">
                      {u.experimentId && (
                        <button
                          type="button"
                          onClick={() => onNavigateToExperiment?.(u.experimentId!)}
                          className="link-button"
                        >
                          Deney: {u.experimentCode}
                        </button>
                      )}
                      {u.elnEntryId && u.experimentId && (
                        <button
                          type="button"
                          onClick={() => onNavigateToEln?.(u.experimentId!, u.elnEntryId!)}
                          className="link-button link-button-info"
                        >
                          ELN: {u.elnEntryCode}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {detailEquipment.usageLogs.length === 0 && (
                  <p className="small-text text-muted">Kullanım kaydı bulunmuyor.</p>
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
              ? `Cihaz Düzenle (${editingEquipment.equipmentCode})`
              : 'Yeni Cihaz Ekle'
          }
        >
          <form onSubmit={handleSaveEquipment} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              {!editingEquipment && (
                <input
                  required
                  placeholder="Cihaz Kodu (örn. EQ-GEN-01)"
                  value={eqForm.equipmentCode}
                  onChange={(e) => setEqForm({ ...eqForm, equipmentCode: e.target.value })}
                  className="ui-input"
                />
              )}
              <input
                required
                placeholder="Cihaz Adı"
                value={eqForm.name}
                onChange={(e) => setEqForm({ ...eqForm, name: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder="Kategori (örn. PCR, Santrifüj)"
                value={eqForm.category}
                onChange={(e) => setEqForm({ ...eqForm, category: e.target.value })}
                className="ui-input"
              />
              <select
                value={eqForm.status}
                onChange={(e) => setEqForm({ ...eqForm, status: e.target.value as EquipmentStatus })}
                className="ui-select"
              >
                {Object.entries(EQUIPMENT_STATUS_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                placeholder="Marka"
                value={eqForm.brand}
                onChange={(e) => setEqForm({ ...eqForm, brand: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder="Model"
                value={eqForm.model}
                onChange={(e) => setEqForm({ ...eqForm, model: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder="Seri Numarası"
                value={eqForm.serialNumber}
                onChange={(e) => setEqForm({ ...eqForm, serialNumber: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder="Üretici"
                value={eqForm.manufacturer}
                onChange={(e) => setEqForm({ ...eqForm, manufacturer: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder="Tedarikçi"
                value={eqForm.supplier}
                onChange={(e) => setEqForm({ ...eqForm, supplier: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder="Fiziksel Konum"
                value={eqForm.physicalLocation}
                onChange={(e) => setEqForm({ ...eqForm, physicalLocation: e.target.value })}
                className="ui-input"
              />
              <select
                value={eqForm.storageLocationId}
                onChange={(e) => setEqForm({ ...eqForm, storageLocationId: e.target.value })}
                className="ui-select"
              >
                <option value="">Depolama Konumu (Opsiyonel)</option>
                {storageLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                placeholder="Bakım Periyodu (gün)"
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
                Kalibrasyon Zorunlu
              </label>
              {eqForm.requiresCalibration && (
                <input
                  type="number"
                  min={1}
                  placeholder="Kalibrasyon Periyodu (gün)"
                  value={eqForm.calibrationIntervalDays}
                  onChange={(e) => setEqForm({ ...eqForm, calibrationIntervalDays: e.target.value })}
                  className="ui-input"
                  style={{ maxWidth: '220px' }}
                />
              )}
            </div>
            <textarea
              rows={2}
              placeholder="Teknik Özellikler"
              value={eqForm.technicalSpecs}
              onChange={(e) => setEqForm({ ...eqForm, technicalSpecs: e.target.value })}
              className="ui-textarea"
            />
            <textarea
              rows={2}
              placeholder="Kullanım Talimatları"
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
                İptal
              </button>
              <button
                type="submit"
                className="btn-primary"
              >
                Kaydet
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
          title={`Rezervasyon Talebi — ${detailEquipment.equipmentCode}`}
        >
          <form onSubmit={handleCreateReservation} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              <label className="form-group">
                <span className="small-text">Başlangıç</span>
                <input
                  required
                  type="datetime-local"
                  value={resForm.startTime}
                  onChange={(e) => setResForm({ ...resForm, startTime: e.target.value })}
                  className="ui-input"
                />
              </label>
              <label className="form-group">
                <span className="small-text">Bitiş</span>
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
              placeholder="Kullanım Amacı"
              value={resForm.purpose}
              onChange={(e) => setResForm({ ...resForm, purpose: e.target.value })}
              className="ui-input"
            />
            <select
              value={resForm.projectId}
              onChange={(e) => setResForm({ ...resForm, projectId: e.target.value })}
              className="ui-select"
            >
              <option value="">İlişkili Proje (Opsiyonel)</option>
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
              <option value="">İlişkili Deney (Opsiyonel)</option>
              {experiments.map((exp) => (
                <option key={exp.id} value={exp.id}>
                  {exp.experimentCode} — {exp.title}
                </option>
              ))}
            </select>
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowReserveModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="ui-btn-info">
                Talep Oluştur
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Reject Reservation Modal */}
      {rejectingReservationId && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <form onSubmit={handleRejectReservation} className="modal-panel modal-panel-padded">
            <h3>Rezervasyonu Reddet</h3>
            <textarea
              required
              rows={3}
              placeholder="Red gerekçesi"
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              className="ui-textarea"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setRejectingReservationId(null)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="ui-btn-danger">
                Reddet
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
          title={`${correctionTargetId ? 'Bakım Düzeltme Kaydı' : 'Yeni Bakım Kaydı'} — ${detailEquipment.equipmentCode}`}
        >
          <form onSubmit={handleCreateMaintenance} className="drawer-form-stack">
            {correctionTargetId && (
              <input
                required
                placeholder="Düzeltme Gerekçesi"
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
                {Object.entries(MAINTENANCE_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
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
                placeholder="Bakımı Yapan Kişi/Firma"
                value={maintForm.performedBy}
                onChange={(e) => setMaintForm({ ...maintForm, performedBy: e.target.value })}
                className="ui-input"
              />
              <input
                type="date"
                placeholder="Sonraki Bakım Tarihi"
                value={maintForm.nextMaintenanceDate}
                onChange={(e) => setMaintForm({ ...maintForm, nextMaintenanceDate: e.target.value })}
                className="ui-input"
              />
            </div>
            <input
              required
              placeholder="Bakım Nedeni"
              value={maintForm.reason}
              onChange={(e) => setMaintForm({ ...maintForm, reason: e.target.value })}
              className="ui-input"
            />
            <textarea
              required
              rows={2}
              placeholder="Yapılan İşlemler"
              value={maintForm.actionsTaken}
              onChange={(e) => setMaintForm({ ...maintForm, actionsTaken: e.target.value })}
              className="ui-textarea"
            />
            <input
              required
              placeholder="Sonuç"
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
              Stoktan Yedek Parça / Sarf Malzeme Tüketimi Bağla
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
                  <option value="">Stok Kalemi Seç</option>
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
                  <option value="">Lot Seç</option>
                  {inventoryLots.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.lotNumber} (Mevcut: {l.currentQuantity} {l.unit})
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
                  placeholder="Miktar"
                  className="ui-input ui-input-sm"
                />
                <input
                  required
                  value={maintForm.spareUnit}
                  onChange={(e) => setMaintForm({ ...maintForm, spareUnit: e.target.value })}
                  placeholder="Birim"
                  className="ui-input ui-input-sm"
                />
              </div>
            )}
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowMaintenanceModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="ui-btn-warning">
                Kaydet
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
          title={`Yeni Kalibrasyon Kaydı — ${detailEquipment.equipmentCode}`}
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
                <option value="passed">Geçti</option>
                <option value="conditional">Koşullu</option>
                <option value="failed">Başarısız</option>
              </select>
              <input
                required
                placeholder="Kalibrasyonu Yapan"
                value={calForm.performedBy}
                onChange={(e) => setCalForm({ ...calForm, performedBy: e.target.value })}
                className="ui-input"
              />
              <input
                placeholder="Sertifika Referansı"
                value={calForm.certificateReference}
                onChange={(e) => setCalForm({ ...calForm, certificateReference: e.target.value })}
                className="ui-input"
              />
              <label className="form-group">
                <span className="small-text">Geçerlilik Bitiş</span>
                <input
                  type="date"
                  value={calForm.validUntil}
                  onChange={(e) => setCalForm({ ...calForm, validUntil: e.target.value })}
                  className="ui-input ui-input-sm"
                />
              </label>
              <label className="form-group">
                <span className="small-text">Sonraki Kalibrasyon</span>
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
              placeholder="Yöntem"
              value={calForm.method}
              onChange={(e) => setCalForm({ ...calForm, method: e.target.value })}
              className="ui-input"
            />
            <input
              required
              placeholder="Referans Standart"
              value={calForm.referenceStandard}
              onChange={(e) => setCalForm({ ...calForm, referenceStandard: e.target.value })}
              className="ui-input"
            />
            <input
              required
              placeholder="Ölçüm Sonucu"
              value={calForm.result}
              onChange={(e) => setCalForm({ ...calForm, result: e.target.value })}
              className="ui-input"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowCalibrationModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="ui-btn-indigo">
                Kaydet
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
          title={`Cihaz Kullanımı Başlat — ${detailEquipment.equipmentCode}`}
        >
          <form onSubmit={handleStartUsage} className="drawer-form-stack">
            <input
              required
              placeholder="Kullanım Amacı"
              value={usageStartForm.purpose}
              onChange={(e) => setUsageStartForm({ ...usageStartForm, purpose: e.target.value })}
              className="ui-input"
            />
            <select
              value={usageStartForm.experimentId}
              onChange={(e) => setUsageStartForm({ ...usageStartForm, experimentId: e.target.value })}
              className="ui-select"
            >
              <option value="">İlişkili Deney (Opsiyonel)</option>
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
              <option value="">İlişkili ELN Kaydı (Opsiyonel)</option>
              {elnEntries.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.entryCode} — {entry.title}
                </option>
              ))}
            </select>
            <input
              placeholder="Kullanım Öncesi Durum"
              value={usageStartForm.preUseCondition}
              onChange={(e) => setUsageStartForm({ ...usageStartForm, preUseCondition: e.target.value })}
              className="ui-input"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowStartUsageModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="btn-primary">
                Başlat
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Complete Usage Modal */}
      {completingUsageId && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <form onSubmit={handleCompleteUsage} className="modal-panel modal-panel-padded">
            <h3>Kullanımı Tamamla</h3>
            <input
              placeholder="Kullanım Sonrası Durum"
              value={usageCompleteForm.postUseCondition}
              onChange={(e) => setUsageCompleteForm({ ...usageCompleteForm, postUseCondition: e.target.value })}
              className="ui-input"
            />
            <textarea
              rows={2}
              placeholder="Notlar"
              value={usageCompleteForm.notes}
              onChange={(e) => setUsageCompleteForm({ ...usageCompleteForm, notes: e.target.value })}
              className="ui-textarea"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setCompletingUsageId(null)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="btn-primary">
                Tamamla
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

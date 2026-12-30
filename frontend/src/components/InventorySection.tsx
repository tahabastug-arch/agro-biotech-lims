import { useCallback, useEffect, useState } from 'react';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import { BulkCsvImportDrawer } from './BulkCsvImportDrawer.js';
import { LabelPrintDrawer } from './LabelPrintDrawer.js';
import { StoragePlateMapPanel } from './StoragePlateMapPanel.js';
import { AnimatedNumber } from './ui/AnimatedNumber.js';
import { Drawer } from './ui/Drawer.js';
import { UiSelect } from './ui/UiSelect.js';
import {
  ApiClientError,
  archiveInventoryItemApi,
  createInventoryItemApi,
  createInventoryLotApi,
  createStorageLocationApi,
  deleteInventoryItemApi,
  fetchElnEntries,
  fetchExperiments,
  fetchProjects,
  getInventoryAlertsApi,
  getInventoryItemApi,
  getInventoryLotApi,
  listInventoryItemsApi,
  listStockMovementsApi,
  listStorageLocationsApi,
  moveInventoryLotLocationApi,
  recordStockMovementApi,
  reverseStockMovementApi,
  updateInventoryItemApi,
  updateInventoryLotStatusApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  ElnEntryItem,
  ExperimentSummaryItem,
  InventoryAlertsSummary,
  InventoryItemDetail,
  InventoryItemSummary,
  InventoryLotDetail,
  InventoryLotStatus,
  InventoryMaterialType,
  ProjectSummaryItem,
  StockMovementItem,
  StockMovementType,
  StorageLocationItem,
  StorageLocationType,
} from '../types/api.js';

interface InventorySectionProps {
  activeLab: ActiveLabContext;
  initialItemId?: string | undefined;
  onClearInitialFilters?: () => void;
  onNavigateToExperiment?: (experimentId: string) => void;
  onNavigateToEln?: (experimentId: string, entryId: string) => void;
}

const MATERIAL_TYPE_KEYS: Record<InventoryMaterialType, TranslationKey> = {
  chemical: 'inventory.materialType.chemical',
  consumable: 'inventory.materialType.consumable',
  media_component: 'inventory.materialType.media_component',
  biological_material: 'inventory.materialType.biological_material',
  lab_ware: 'inventory.materialType.lab_ware',
  other: 'inventory.materialType.other',
};

const LOT_STATUS_KEYS: Record<InventoryLotStatus, TranslationKey> = {
  active: 'inventory.lotStatus.active',
  quarantined: 'inventory.lotStatus.quarantined',
  depleted: 'inventory.lotStatus.depleted',
  expired: 'inventory.lotStatus.expired',
  archived: 'inventory.lotStatus.archived',
};

const LOCATION_TYPE_KEYS: Record<StorageLocationType, TranslationKey> = {
  room: 'inventory.locationType.room',
  cabinet: 'inventory.locationType.cabinet',
  shelf: 'inventory.locationType.shelf',
  drawer: 'inventory.locationType.drawer',
  refrigerator: 'inventory.locationType.refrigerator',
  freezer: 'inventory.locationType.freezer',
  other: 'inventory.locationType.other',
};

const MOVEMENT_TYPE_KEYS: Record<StockMovementType, TranslationKey> = {
  initial_stock: 'inventory.movementType.initial_stock',
  purchase_receipt: 'inventory.movementType.purchase_receipt',
  lab_use: 'inventory.movementType.lab_use',
  experiment_use: 'inventory.movementType.experiment_use',
  eln_use: 'inventory.movementType.eln_use',
  return_in: 'inventory.movementType.return_in',
  loss_waste: 'inventory.movementType.loss_waste',
  disposal: 'inventory.movementType.disposal',
  count_adjustment: 'inventory.movementType.count_adjustment',
  transfer_out: 'inventory.movementType.transfer_out',
  transfer_in: 'inventory.movementType.transfer_in',
  reversal: 'inventory.movementType.reversal',
};

export function InventorySection({
  activeLab,
  initialItemId,
  onClearInitialFilters,
  onNavigateToExperiment,
  onNavigateToEln,
}: InventorySectionProps) {
  const { t, formatDate } = useI18n();
  const formatDateTime = (iso: string | null) =>
    formatDate(iso, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  const canWrite = activeLab.role !== 'viewer';
  const isAdmin = activeLab.role === 'lab_admin';

  const [subView, setSubView] = useState<'items' | 'movements' | 'locations' | 'containers'>('items');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Alerts
  const [alerts, setAlerts] = useState<InventoryAlertsSummary | null>(null);

  // Reference data
  const [locations, setLocations] = useState<StorageLocationItem[]>([]);
  const [projects, setProjects] = useState<ProjectSummaryItem[]>([]);
  const [experiments, setExperiments] = useState<ExperimentSummaryItem[]>([]);
  const [elnEntries, setElnEntries] = useState<ElnEntryItem[]>([]);

  // Items list & filters
  const [items, setItems] = useState<InventoryItemSummary[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [materialTypeFilter, setMaterialTypeFilter] = useState<InventoryMaterialType | ''>('');
  const [criticalOnly, setCriticalOnly] = useState(false);
  const [expiringSoonOnly, setExpiringSoonOnly] = useState(false);
  const [depletedOnly, setDepletedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'name' | 'itemCode' | 'totalQuantity' | 'createdAt'>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);

  // Movements list
  const [movements, setMovements] = useState<StockMovementItem[]>([]);
  const [movementsLoading, setMovementsLoading] = useState(false);
  const [movementsPage, setMovementsPage] = useState(1);
  const [movementsTotalPages, setMovementsTotalPages] = useState(1);

  // Item Detail modal
  const [selectedItem, setSelectedItem] = useState<InventoryItemDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Lot Detail modal (location history + lot movements)
  const [selectedLotDetail, setSelectedLotDetail] = useState<InventoryLotDetail | null>(null);

  // Create / Edit Item modal
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState({
    itemCode: '',
    name: '',
    category: '',
    materialType: 'chemical' as InventoryMaterialType,
    manufacturer: '',
    supplier: '',
    catalogNumber: '',
    casNumber: '',
    molecularFormula: '',
    molecularWeight: '',
    purityOrConcentration: '',
    baseUnit: 'g',
    criticalStockLevel: '0',
    storageConditions: '',
    hazardInfo: '',
    description: '',
  });

  // Create Lot modal
  const [lotModalOpen, setLotModalOpen] = useState(false);
  const [lotForm, setLotForm] = useState({
    inventoryItemId: '',
    lotNumber: '',
    manufacturer: '',
    supplier: '',
    purchaseDate: '',
    receivedDate: '',
    expirationDate: '',
    openedDate: '',
    initialQuantity: '0',
    unit: '',
    purityOrConcentration: '',
    storageLocationId: '',
    documentReference: '',
    notes: '',
  });

  // Stock Movement modal
  const [movementModalOpen, setMovementModalOpen] = useState(false);
  const [movementModalItem, setMovementModalItem] = useState<InventoryItemDetail | null>(null);
  const [movementForm, setMovementForm] = useState({
    inventoryItemId: '',
    lotId: '',
    movementType: 'experiment_use' as StockMovementType,
    direction: -1 as 1 | -1,
    quantity: '',
    unit: '',
    projectId: '',
    experimentId: '',
    elnEntryId: '',
    notes: '',
  });

  // Move Lot Location modal
  const [moveModalLotId, setMoveModalLotId] = useState<string | null>(null);
  const [moveToLocationId, setMoveToLocationId] = useState<string>('');
  const [moveReason, setMoveReason] = useState('');

  // Create Storage Location modal
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [locationForm, setLocationForm] = useState({
    parentLocationId: '',
    locationCode: '',
    name: '',
    locationType: 'cabinet' as StorageLocationType,
    temperatureCondition: '',
    description: '',
  });

  // Reversal modal
  const [reversalTarget, setReversalTarget] = useState<StockMovementItem | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [labelDrawerOpen, setLabelDrawerOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<InventoryItemSummary | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteDependencyError, setDeleteDependencyError] = useState<string | null>(null);

  const loadAlertsAndRefs = useCallback(async () => {
    try {
      const [alertsRes, locRes, projRes, expRes, elnRes] = await Promise.all([
        getInventoryAlertsApi(),
        listStorageLocationsApi(false),
        fetchProjects(),
        fetchExperiments({ pageSize: 100 }),
        fetchElnEntries({ pageSize: 100 }),
      ]);
      setAlerts(alertsRes);
      setLocations(locRes.items);
      setProjects(projRes.projects);
      setExperiments(expRes.items);
      setElnEntries(elnRes.items);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.loadAlerts'));
    }
  }, [t]);

  const loadItems = useCallback(async () => {
    setItemsLoading(true);
    try {
      const res = await listInventoryItemsApi({
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(categoryFilter.trim() ? { category: categoryFilter.trim() } : {}),
        ...(materialTypeFilter ? { materialType: materialTypeFilter } : {}),
        criticalOnly,
        expiringSoonOnly,
        depletedOnly,
        sortBy,
        sortDir,
        page,
        pageSize: 15,
      });
      setItems(res.items);
      setTotalPages(res.pagination.totalPages);
      setTotalItems(res.pagination.total);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.loadItems'));
    } finally {
      setItemsLoading(false);
    }
  }, [
    search,
    categoryFilter,
    materialTypeFilter,
    criticalOnly,
    expiringSoonOnly,
    depletedOnly,
    sortBy,
    sortDir,
    page,
    t,
  ]);

  const loadMovements = useCallback(async () => {
    setMovementsLoading(true);
    try {
      const res = await listStockMovementsApi({ page: movementsPage, pageSize: 20 });
      setMovements(res.items);
      setMovementsTotalPages(res.pagination.totalPages);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.loadMovements'));
    } finally {
      setMovementsLoading(false);
    }
  }, [movementsPage, t]);

  const openItemDetail = useCallback(async (itemId: string) => {
    setDetailLoading(true);
    setErrorMsg(null);
    try {
      const res = await getInventoryItemApi(itemId);
      setSelectedItem(res.item);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.loadItemDetail'));
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadAlertsAndRefs();
  }, [activeLab.id, loadAlertsAndRefs]);

  useEffect(() => {
    void loadItems();
  }, [activeLab.id, loadItems]);

  useEffect(() => {
    if (subView === 'movements') {
      void loadMovements();
    }
  }, [subView, activeLab.id, loadMovements]);

  useEffect(() => {
    if (initialItemId) {
      void openItemDetail(initialItemId);
      onClearInitialFilters?.();
    }
  }, [initialItemId, openItemDetail, onClearInitialFilters]);

  const refreshAll = async (reopenItemId?: string) => {
    await Promise.all([loadAlertsAndRefs(), loadItems()]);
    if (subView === 'movements') {
      await loadMovements();
    }
    if (reopenItemId) {
      await openItemDetail(reopenItemId);
    }
  };

  // Handlers
  const handleOpenCreateItem = () => {
    setEditingItemId(null);
    setItemForm({
      itemCode: '',
      name: '',
      category: '',
      materialType: 'chemical',
      manufacturer: '',
      supplier: '',
      catalogNumber: '',
      casNumber: '',
      molecularFormula: '',
      molecularWeight: '',
      purityOrConcentration: '',
      baseUnit: 'g',
      criticalStockLevel: '0',
      storageConditions: '',
      hazardInfo: '',
      description: '',
    });
    setItemModalOpen(true);
  };

  const handleOpenEditItem = (item: InventoryItemSummary) => {
    setEditingItemId(item.id);
    setItemForm({
      itemCode: item.itemCode,
      name: item.name,
      category: item.category,
      materialType: item.materialType,
      manufacturer: item.manufacturer ?? '',
      supplier: item.supplier ?? '',
      catalogNumber: item.catalogNumber ?? '',
      casNumber: item.casNumber ?? '',
      molecularFormula: item.molecularFormula ?? '',
      molecularWeight: item.molecularWeight ?? '',
      purityOrConcentration: item.purityOrConcentration ?? '',
      baseUnit: item.baseUnit,
      criticalStockLevel: String(item.criticalStockLevel),
      storageConditions: item.storageConditions ?? '',
      hazardInfo: item.hazardInfo ?? '',
      description: item.description ?? '',
    });
    setItemModalOpen(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      if (editingItemId) {
        await updateInventoryItemApi(editingItemId, {
          name: itemForm.name,
          category: itemForm.category,
          materialType: itemForm.materialType,
          manufacturer: itemForm.manufacturer || null,
          supplier: itemForm.supplier || null,
          catalogNumber: itemForm.catalogNumber || null,
          casNumber: itemForm.casNumber || null,
          molecularFormula: itemForm.molecularFormula || null,
          molecularWeight: itemForm.molecularWeight || null,
          purityOrConcentration: itemForm.purityOrConcentration || null,
          baseUnit: itemForm.baseUnit,
          criticalStockLevel: Number(itemForm.criticalStockLevel || 0),
          storageConditions: itemForm.storageConditions || null,
          hazardInfo: itemForm.hazardInfo || null,
          description: itemForm.description || null,
        });
        setSuccessMsg(t('inventory.success.itemUpdated'));
      } else {
        await createInventoryItemApi({
          itemCode: itemForm.itemCode,
          name: itemForm.name,
          category: itemForm.category,
          materialType: itemForm.materialType,
          manufacturer: itemForm.manufacturer || null,
          supplier: itemForm.supplier || null,
          catalogNumber: itemForm.catalogNumber || null,
          casNumber: itemForm.casNumber || null,
          molecularFormula: itemForm.molecularFormula || null,
          molecularWeight: itemForm.molecularWeight || null,
          purityOrConcentration: itemForm.purityOrConcentration || null,
          baseUnit: itemForm.baseUnit,
          criticalStockLevel: Number(itemForm.criticalStockLevel || 0),
          storageConditions: itemForm.storageConditions || null,
          hazardInfo: itemForm.hazardInfo || null,
          description: itemForm.description || null,
        });
        setSuccessMsg(t('inventory.success.itemCreated'));
      }
      setItemModalOpen(false);
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.saveItem'));
    }
  };

  const handleArchiveItem = async (itemId: string) => {
    setErrorMsg(null);
    try {
      await archiveInventoryItemApi(itemId);
      setSuccessMsg(t('inventory.success.itemArchived'));
      setSelectedItem(null);
      setDeleteTarget(null);
      setDeleteDependencyError(null);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.archiveItem'));
    }
  };

  const handleDeleteItem = async () => {
    if (!deleteTarget) return;
    setDeleteSubmitting(true);
    setDeleteDependencyError(null);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await deleteInventoryItemApi(deleteTarget.id);
      setDeleteTarget(null);
      if (selectedItem?.id === deleteTarget.id) {
        setSelectedItem(null);
      }
      setSuccessMsg(t('inventory.success.itemDeleted', { code: res.itemCode }));
      await refreshAll();
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        (err.statusCode === 409 || err.code === 'INVENTORY_ITEM_HAS_DEPENDENCIES')
      ) {
        setDeleteDependencyError(err.message);
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.deleteItem'));
      setDeleteTarget(null);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const handleOpenCreateLot = (preselectedItem?: InventoryItemSummary) => {
    const targetItem = preselectedItem ?? items[0];
    setLotForm({
      inventoryItemId: targetItem?.id ?? '',
      lotNumber: '',
      manufacturer: targetItem?.manufacturer ?? '',
      supplier: targetItem?.supplier ?? '',
      purchaseDate: '',
      receivedDate: new Date().toISOString().slice(0, 10),
      expirationDate: '',
      openedDate: '',
      initialQuantity: '0',
      unit: targetItem?.baseUnit ?? 'g',
      purityOrConcentration: targetItem?.purityOrConcentration ?? '',
      storageLocationId: '',
      documentReference: '',
      notes: '',
    });
    setLotModalOpen(true);
  };

  const handleSaveLot = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await createInventoryLotApi({
        inventoryItemId: lotForm.inventoryItemId,
        lotNumber: lotForm.lotNumber,
        manufacturer: lotForm.manufacturer || null,
        supplier: lotForm.supplier || null,
        purchaseDate: lotForm.purchaseDate || null,
        receivedDate: lotForm.receivedDate || null,
        expirationDate: lotForm.expirationDate || null,
        openedDate: lotForm.openedDate || null,
        initialQuantity: Number(lotForm.initialQuantity || 0),
        ...(lotForm.unit ? { unit: lotForm.unit } : {}),
        purityOrConcentration: lotForm.purityOrConcentration || null,
        storageLocationId: lotForm.storageLocationId || null,
        documentReference: lotForm.documentReference || null,
        notes: lotForm.notes || null,
      });
      setLotModalOpen(false);
      setSuccessMsg(t('inventory.success.lotCreated'));
      await refreshAll(selectedItem?.id === lotForm.inventoryItemId ? selectedItem.id : undefined);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.saveLot'));
    }
  };

  const handleOpenMovementModal = async (
    itemId?: string,
    preselectedLotId?: string,
    defaultType: StockMovementType = 'experiment_use'
  ) => {
    setErrorMsg(null);
    const targetId = itemId ?? selectedItem?.id ?? items[0]?.id ?? '';
    if (!targetId) {
      setErrorMsg(t('inventory.error.createItemFirst'));
      return;
    }
    try {
      const detailRes = await getInventoryItemApi(targetId);
      const detail = detailRes.item;
      setMovementModalItem(detail);
      const chosenLot =
        detail.lots.find((l) => l.id === preselectedLotId) ??
        detail.lots.find((l) => l.status === 'active') ??
        detail.lots[0];
      setMovementForm({
        inventoryItemId: detail.id,
        lotId: chosenLot?.id ?? '',
        movementType: defaultType,
        direction: defaultType === 'purchase_receipt' || defaultType === 'return_in' ? 1 : -1,
        quantity: '',
        unit: chosenLot?.unit ?? detail.baseUnit,
        projectId: '',
        experimentId: '',
        elnEntryId: '',
        notes: '',
      });
      setMovementModalOpen(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.loadItemLots'));
    }
  };

  const handleMovementItemChange = async (newItemId: string) => {
    try {
      const res = await getInventoryItemApi(newItemId);
      setMovementModalItem(res.item);
      const firstLot = res.item.lots.find((l) => l.status === 'active') ?? res.item.lots[0];
      setMovementForm((prev) => ({
        ...prev,
        inventoryItemId: newItemId,
        lotId: firstLot?.id ?? '',
        unit: firstLot?.unit ?? res.item.baseUnit,
      }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.loadItem'));
    }
  };

  const handleSaveMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await recordStockMovementApi({
        inventoryItemId: movementForm.inventoryItemId,
        lotId: movementForm.lotId,
        movementType: movementForm.movementType,
        ...(movementForm.movementType === 'count_adjustment'
          ? { direction: movementForm.direction }
          : {}),
        quantity: Number(movementForm.quantity),
        unit: movementForm.unit,
        projectId: movementForm.projectId || null,
        experimentId: movementForm.experimentId || null,
        elnEntryId: movementForm.elnEntryId || null,
        notes: movementForm.notes || null,
      });
      setMovementModalOpen(false);
      setSuccessMsg(t('inventory.success.movementRecorded'));
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.saveMovement'));
    }
  };

  const handleReverseMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reversalTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await reverseStockMovementApi(reversalTarget.id, reversalReason);
      setReversalTarget(null);
      setReversalReason('');
      setSuccessMsg(t('inventory.success.reversalCreated'));
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.createReversal'));
    }
  };

  const handleMoveLot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveModalLotId) return;
    setErrorMsg(null);
    try {
      const res = await moveInventoryLotLocationApi(
        moveModalLotId,
        moveToLocationId || null,
        moveReason || null
      );
      setMoveModalLotId(null);
      setMoveReason('');
      setSuccessMsg(t('inventory.success.lotMoved'));
      if (selectedLotDetail?.id === res.lot.id) {
        setSelectedLotDetail(res.lot);
      }
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.moveLot'));
    }
  };

  const handleUpdateLotStatus = async (lotId: string, status: InventoryLotStatus) => {
    setErrorMsg(null);
    try {
      await updateInventoryLotStatusApi(lotId, { status });
      setSuccessMsg(
        t('inventory.success.lotStatusUpdated', { status: t(LOT_STATUS_KEYS[status]) })
      );
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.updateLotStatus'));
    }
  };

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      await createStorageLocationApi({
        parentLocationId: locationForm.parentLocationId || null,
        locationCode: locationForm.locationCode,
        name: locationForm.name,
        locationType: locationForm.locationType,
        temperatureCondition: locationForm.temperatureCondition || null,
        description: locationForm.description || null,
      });
      setLocationModalOpen(false);
      setLocationForm({
        parentLocationId: '',
        locationCode: '',
        name: '',
        locationType: 'cabinet',
        temperatureCondition: '',
        description: '',
      });
      setSuccessMsg(t('inventory.success.locationCreated'));
      await loadAlertsAndRefs();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('inventory.error.saveLocation'));
    }
  };

  const selectedLotInMovement = movementModalItem?.lots.find((l) => l.id === movementForm.lotId);

  return (
    <section className="module-section inventory-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('inventory.title')}</h2>
          <p className="section-subtitle">
            {t('inventory.subtitlePrefix')} <strong>{activeLab.name}</strong> ({activeLab.code}){' '}
            {t('inventory.subtitleSuffix')}
          </p>
        </div>
        <div className="section-actions">
          <button
            type="button"
            className="btn-secondary"
            data-testid="inventory-label-print-btn"
            disabled={!selectedItem || selectedItem.lots.length === 0}
            title={
              selectedItem
                ? t('inventory.action.printLabelsTitleSelected')
                : t('inventory.action.printLabelsTitleEmpty')
            }
            onClick={() => setLabelDrawerOpen(true)}
          >
            {t('inventory.action.printLabels')}
          </button>
          {canWrite ? (
            <>
              <button
                type="button"
                className="btn-secondary"
                data-testid="inventory-csv-import-btn"
                onClick={() => setCsvImportOpen(true)}
              >
                {t('inventory.action.bulkCsvImport')}
              </button>
              <button type="button" className="btn-secondary" onClick={() => setLocationModalOpen(true)}>
                {t('inventory.action.addLocation')}
              </button>
              <button type="button" className="btn-secondary" onClick={() => handleOpenCreateLot()}>
                {t('inventory.action.addLot')}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void handleOpenMovementModal()}
              >
                {t('inventory.action.recordMovement')}
              </button>
              <button type="button" className="btn-primary" onClick={handleOpenCreateItem}>
                {t('inventory.action.newItem')}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {errorMsg ? <div className="error-banner">{errorMsg}</div> : null}
      {successMsg ? <div className="ui-notice-success">{successMsg}</div> : null}

      {/* Uyarı Özeti Kartları */}
      {alerts ? (
        <div className="ui-metrics-grid">
          <button
            type="button"
            className={`metric-card metric-card-btn ${criticalOnly ? 'active' : ''}`}
            onClick={() => {
              setSubView('items');
              setCriticalOnly((v) => !v);
              setPage(1);
            }}
          >
            <span className="metric-label">{t('inventory.alerts.criticalItems')}</span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber value={alerts.criticalItems.length} />
            </strong>
          </button>
          <button
            type="button"
            className={`metric-card metric-card-btn ${expiringSoonOnly ? 'active' : ''}`}
            onClick={() => {
              setSubView('items');
              setExpiringSoonOnly((v) => !v);
              setPage(1);
            }}
          >
            <span className="metric-label">
              {t('inventory.alerts.expiringSoonLots', { days: alerts.expiringWindowDays })}
            </span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber value={alerts.expiringSoonLots.length} />
            </strong>
          </button>
          <button
            type="button"
            className="metric-card metric-card-btn"
            onClick={() => {
              setSubView('items');
              if (alerts.expiredLots[0]) void openItemDetail(alerts.expiredLots[0].inventoryItemId);
            }}
          >
            <span className="metric-label">{t('inventory.alerts.expiredLots')}</span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber value={alerts.expiredLots.length} />
            </strong>
          </button>
          <button
            type="button"
            className={`metric-card metric-card-btn ${depletedOnly ? 'active' : ''}`}
            onClick={() => {
              setSubView('items');
              setDepletedOnly((v) => !v);
              setPage(1);
            }}
          >
            <span className="metric-label">{t('inventory.alerts.depletedLots')}</span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber value={alerts.depletedLots.length} />
            </strong>
          </button>
        </div>
      ) : null}

      {/* Alt Sekmeler */}
      <div className="tab-row">
        <button
          type="button"
          className={`tab-btn ${subView === 'items' ? 'active' : ''}`}
          onClick={() => setSubView('items')}
        >
          {t('inventory.tabs.items', { count: totalItems })}
        </button>
        <button
          type="button"
          className={`tab-btn ${subView === 'movements' ? 'active' : ''}`}
          onClick={() => setSubView('movements')}
        >
          {t('inventory.tabs.movements')}
        </button>
        <button
          type="button"
          className={`tab-btn ${subView === 'locations' ? 'active' : ''}`}
          onClick={() => setSubView('locations')}
        >
          {t('inventory.tabs.locations', { count: locations.length })}
        </button>
        <button
          type="button"
          className={`tab-btn ${subView === 'containers' ? 'active' : ''}`}
          onClick={() => setSubView('containers')}
          data-testid="inventory-tab-containers"
        >
          {t('inventory.tabs.containers')}
        </button>
      </div>

      {/* 1. Stok Kalemleri Listesi */}
      {subView === 'items' ? (
        <>
          <div className="filter-grid">
            <input
              type="search"
              className="ui-input filter-grid-search"
              placeholder={t('inventory.filters.searchPlaceholder')}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            <input
              type="text"
              className="ui-input"
              placeholder={t('inventory.filters.categoryPlaceholder')}
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setPage(1);
              }}
            />
            <UiSelect
              className="ui-select"
              testId="inventory-material-type-filter"
              ariaLabel={t('inventory.filters.allMaterialTypes')}
              value={materialTypeFilter}
              onValueChange={(val) => {
                setMaterialTypeFilter(val as InventoryMaterialType | '');
                setPage(1);
              }}
              options={[
                { value: '', label: t('inventory.filters.allMaterialTypes') },
                ...(Object.keys(MATERIAL_TYPE_KEYS) as InventoryMaterialType[]).map(
                  (materialType) => ({
                    value: materialType,
                    label: t(MATERIAL_TYPE_KEYS[materialType]),
                  })
                ),
              ]}
            />
            <UiSelect
              className="ui-select"
              testId="inventory-sort-filter"
              ariaLabel={t('inventory.sort.nameAsc')}
              value={`${sortBy}:${sortDir}`}
              onValueChange={(val) => {
                const [sb, sd] = val.split(':') as [
                  'name' | 'itemCode' | 'totalQuantity' | 'createdAt',
                  'asc' | 'desc',
                ];
                setSortBy(sb);
                setSortDir(sd);
              }}
              options={[
                { value: 'name:asc', label: t('inventory.sort.nameAsc') },
                { value: 'name:desc', label: t('inventory.sort.nameDesc') },
                { value: 'itemCode:asc', label: t('inventory.sort.itemCodeAsc') },
                { value: 'totalQuantity:asc', label: t('inventory.sort.quantityAsc') },
                { value: 'totalQuantity:desc', label: t('inventory.sort.quantityDesc') },
                { value: 'createdAt:desc', label: t('inventory.sort.newest') },
              ]}
            />
            <div className="filter-checkbox-group">
              <label className="filter-checkbox-label">
                <input
                  type="checkbox"
                  checked={criticalOnly}
                  onChange={(e) => {
                    setCriticalOnly(e.target.checked);
                    setPage(1);
                  }}
                />
                {t('inventory.filters.criticalOnly')}
              </label>
              <label className="filter-checkbox-label">
                <input
                  type="checkbox"
                  checked={expiringSoonOnly}
                  onChange={(e) => {
                    setExpiringSoonOnly(e.target.checked);
                    setPage(1);
                  }}
                />
                {t('inventory.filters.expiringSoonOnly')}
              </label>
              <label className="filter-checkbox-label">
                <input
                  type="checkbox"
                  checked={depletedOnly}
                  onChange={(e) => {
                    setDepletedOnly(e.target.checked);
                    setPage(1);
                  }}
                />
                {t('inventory.filters.depletedOnly')}
              </label>
            </div>
          </div>

          {itemsLoading ? (
            <p className="muted-text">{t('inventory.items.loading')}</p>
          ) : items.length === 0 ? (
            <p className="muted-text">{t('inventory.items.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('inventory.items.col.itemCode')}</th>
                    <th>{t('inventory.items.col.itemName')}</th>
                    <th>{t('inventory.items.col.typeCategory')}</th>
                    <th className="col-numeric">{t('inventory.items.col.totalQuantity')}</th>
                    <th className="col-numeric">{t('inventory.items.col.criticalLevel')}</th>
                    <th className="col-numeric">{t('inventory.items.col.activeLots')}</th>
                    <th className="col-numeric">{t('inventory.items.col.nearestExpiry')}</th>
                    <th>{t('inventory.items.col.alerts')}</th>
                    <th className="col-actions">{t('inventory.items.col.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <code className="mono-code">{item.itemCode}</code>
                      </td>
                      <td className="inventory-cell-text">
                        <strong>{item.name}</strong>
                        {item.casNumber ? (
                          <div className="muted-text small-text">
                            {t('inventory.items.casLabel', { cas: item.casNumber })}
                          </div>
                        ) : null}
                      </td>
                      <td className="inventory-cell-text">
                        <div>{t(MATERIAL_TYPE_KEYS[item.materialType])}</div>
                        <div className="muted-text small-text">
                          {item.category}
                        </div>
                      </td>
                      <td className="col-numeric">
                        <strong>
                          {item.totalCurrentQuantity} {item.baseUnit}
                        </strong>
                      </td>
                      <td className="col-numeric">
                        {item.criticalStockLevel} {item.baseUnit}
                      </td>
                      <td className="col-numeric">{item.activeLotCount}</td>
                      <td className="col-numeric">{formatDate(item.nearestExpirationDate)}</td>
                      <td>
                        <div className="ui-action-row">
                          {item.isBelowCritical ? (
                            <span className="badge badge-warning">{t('inventory.badge.criticalStock')}</span>
                          ) : null}
                          {item.hasExpiringSoonLot ? (
                            <span className="badge badge-warning">{t('inventory.badge.expiringSoon')}</span>
                          ) : null}
                          {item.hasExpiredLot ? (
                            <span className="badge badge-danger">{t('inventory.badge.expired')}</span>
                          ) : null}
                          {item.hasDepletedLot ? (
                            <span className="badge">{t('inventory.badge.depletedLot')}</span>
                          ) : null}
                          {!item.isBelowCritical &&
                          !item.hasExpiringSoonLot &&
                          !item.hasExpiredLot &&
                          !item.hasDepletedLot ? (
                            <span className="badge badge-success">{t('inventory.badge.normal')}</span>
                          ) : null}
                        </div>
                      </td>
                      <td className="col-actions">
                        <div className="inventory-row-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => void openItemDetail(item.id)}
                          >
                            {t('inventory.items.actionDetail')}
                          </button>
                          {canWrite ? (
                            <>
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                onClick={() => void handleOpenMovementModal(item.id)}
                              >
                                {t('inventory.items.actionMovement')}
                              </button>
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                data-testid={`inventory-edit-btn-${item.itemCode}`}
                                onClick={() => handleOpenEditItem(item)}
                              >
                                {t('inventory.items.actionEdit')}
                              </button>
                            </>
                          ) : null}
                          {isAdmin ? (
                            <button
                              type="button"
                              className="ui-btn-danger-outline btn-sm"
                              data-testid={`inventory-delete-btn-${item.itemCode}`}
                              onClick={() => {
                                setDeleteDependencyError(null);
                                setDeleteTarget(item);
                              }}
                            >
                              {t('inventory.items.actionDelete')}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {totalItems > 0 && totalPages > 1 ? (
            <div className="pagination-bar">
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t('inventory.pagination.previous')}
              </button>
              <span className="muted-text">
                {t('inventory.pagination.pageInfo', { page, totalPages })}
              </span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                {t('inventory.pagination.next')}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {/* 2. Stok Hareket Geçmişi */}
      {subView === 'movements' ? (
        <>
          {movementsLoading ? (
            <p className="muted-text">{t('inventory.movements.loading')}</p>
          ) : movements.length === 0 ? (
            <p className="muted-text">{t('inventory.movements.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="col-numeric">{t('inventory.movements.col.date')}</th>
                    <th>{t('inventory.movements.col.item')}</th>
                    <th>{t('inventory.movements.col.lot')}</th>
                    <th>{t('inventory.movements.col.type')}</th>
                    <th className="col-numeric">{t('inventory.movements.col.quantity')}</th>
                    <th className="col-numeric">{t('inventory.movements.col.beforeAfter')}</th>
                    <th>{t('inventory.movements.col.experimentEln')}</th>
                    <th>{t('inventory.movements.col.performedBy')}</th>
                    <th className="col-actions">{t('inventory.movements.col.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m) => (
                    <tr key={m.id}>
                      <td className="col-numeric">{formatDateTime(m.occurredAt)}</td>
                      <td className="inventory-cell-text">
                        <code className="mono-code">{m.itemCode}</code> — {m.itemName}
                      </td>
                      <td>
                        <code className="mono-code">{m.lotNumber}</code>
                      </td>
                      <td>{t(MOVEMENT_TYPE_KEYS[m.movementType])}</td>
                      <td className="col-numeric">
                        <strong className={m.direction === 1 ? 'text-success tabular-nums' : 'text-danger tabular-nums'}>
                          {m.direction === 1 ? '+' : '-'}
                          {m.quantity} {m.unit}
                        </strong>
                      </td>
                      <td className="col-numeric">
                        {m.quantityBefore} → {m.quantityAfter} {m.unit}
                      </td>
                      <td>
                        {m.experimentId ? (
                          <div>
                            <button
                              type="button"
                              className="btn-link"
                              onClick={() => onNavigateToExperiment?.(m.experimentId!)}
                            >
                              {m.experimentCode}
                            </button>
                          </div>
                        ) : null}
                        {m.elnEntryId && m.experimentId ? (
                          <div>
                            <button
                              type="button"
                              className="btn-link"
                              onClick={() => onNavigateToEln?.(m.experimentId!, m.elnEntryId!)}
                            >
                              {m.elnEntryCode}
                            </button>
                          </div>
                        ) : null}
                        {!m.experimentId && !m.elnEntryId ? '—' : null}
                      </td>
                      <td>{m.performedByName}</td>
                      <td className="col-actions">
                        {canWrite && !m.isReversed && m.movementType !== 'reversal' ? (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => {
                              setReversalTarget(m);
                              setReversalReason('');
                            }}
                          >
                            {t('inventory.movements.reverseBtn')}
                          </button>
                        ) : m.isReversed ? (
                          <span className="badge">{t('inventory.movements.reversedBadge')}</span>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {movements.length > 0 && movementsTotalPages > 1 ? (
            <div className="pagination-bar">
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={movementsPage <= 1}
                onClick={() => setMovementsPage((p) => Math.max(1, p - 1))}
              >
                {t('inventory.pagination.previous')}
              </button>
              <span className="muted-text">
                {t('inventory.pagination.pageInfo', {
                  page: movementsPage,
                  totalPages: movementsTotalPages,
                })}
              </span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={movementsPage >= movementsTotalPages}
                onClick={() => setMovementsPage((p) => p + 1)}
              >
                {t('inventory.pagination.next')}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {/* 3. Depolama Konumları */}
      {subView === 'locations' ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('inventory.locations.col.code')}</th>
                <th>{t('inventory.locations.col.name')}</th>
                <th>{t('inventory.locations.col.type')}</th>
                <th>{t('inventory.locations.col.parent')}</th>
                <th className="col-numeric">{t('inventory.locations.col.temperature')}</th>
                <th>{t('inventory.locations.col.status')}</th>
              </tr>
            </thead>
            <tbody>
              {locations.map((loc) => (
                <tr key={loc.id}>
                  <td>
                    <code className="mono-code">{loc.locationCode}</code>
                  </td>
                  <td className="inventory-cell-text">{loc.name}</td>
                  <td>{t(LOCATION_TYPE_KEYS[loc.locationType])}</td>
                  <td className="inventory-cell-text">{loc.parentLocationName ?? '—'}</td>
                  <td className="col-numeric">{loc.temperatureCondition ?? '—'}</td>
                  <td>
                    <span className={`badge ${loc.isActive ? 'badge-success' : ''}`}>
                      {loc.isActive
                        ? t('inventory.locations.statusActive')
                        : t('inventory.locations.statusInactive')}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* 4. Görsel Depolama Kutusu / 96-Well Plaka Haritası */}
      {subView === 'containers' ? (
        <StoragePlateMapPanel
          activeLab={activeLab}
          locations={locations}
          canWrite={canWrite}
        />
      ) : null}

      {/* Stok Detay Çekmecesi */}
      {(selectedItem || detailLoading) ? (
        <Drawer
          open
          onClose={() => setSelectedItem(null)}
          size="lg"
          headerMeta={
            selectedItem ? (
              <>
                <code className="mono-code">{selectedItem.itemCode}</code>
                <span className="badge badge-neutral">
                  {t(MATERIAL_TYPE_KEYS[selectedItem.materialType])}
                </span>
                <span className="badge badge-neutral">{selectedItem.category}</span>
              </>
            ) : undefined
          }
          title={selectedItem ? selectedItem.name : t('inventory.detail.defaultTitle')}
          subtitle={
            selectedItem ? (
              <>
                {t('inventory.detail.totalStockPrefix')}{' '}
                <strong className="tabular-nums">
                  {selectedItem.totalCurrentQuantity} {selectedItem.baseUnit}
                </strong>{' '}
                ({t('inventory.detail.criticalLevelPrefix')}{' '}
                <span className="tabular-nums">
                  {selectedItem.criticalStockLevel} {selectedItem.baseUnit}
                </span>
                )
              </>
            ) : undefined
          }
        >
          {detailLoading && !selectedItem ? (
            <p className="muted">{t('inventory.detail.loading')}</p>
          ) : selectedItem ? (
            <div className="drawer-section-stack">

                {canWrite ? (
                  <div className="action-row inventory-detail-block">
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      onClick={() => void handleOpenMovementModal(selectedItem.id)}
                    >
                      {t('inventory.detail.actionAddMovement')}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => handleOpenCreateLot(selectedItem)}
                    >
                      {t('inventory.detail.actionAddLot')}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => handleOpenEditItem(selectedItem)}
                    >
                      {t('inventory.detail.actionEdit')}
                    </button>
                    {selectedItem.status === 'active' ? (
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => void handleArchiveItem(selectedItem.id)}
                      >
                        {t('inventory.detail.actionArchive')}
                      </button>
                    ) : null}
                    {isAdmin ? (
                      <button
                        type="button"
                        className="ui-btn-danger-outline btn-sm"
                        data-testid="inventory-detail-delete-btn"
                        onClick={() => {
                          setDeleteDependencyError(null);
                          setDeleteTarget(selectedItem);
                        }}
                      >
                        {t('inventory.detail.actionDelete')}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* Genel Ürün Bilgileri */}
                <div className="detail-grid inventory-detail-block">
                  <div>
                    <strong>{t('inventory.detail.manufacturerSupplier')}</strong>{' '}
                    {selectedItem.manufacturer ?? '—'} / {selectedItem.supplier ?? '—'}
                  </div>
                  <div>
                    <strong>{t('inventory.detail.catalogCas')}</strong>{' '}
                    {selectedItem.catalogNumber ?? '—'} / {selectedItem.casNumber ?? '—'}
                  </div>
                  <div>
                    <strong>{t('inventory.detail.formulaMw')}</strong>{' '}
                    {selectedItem.molecularFormula ?? '—'} / {selectedItem.molecularWeight ?? '—'}
                  </div>
                  <div>
                    <strong>{t('inventory.detail.purityConcentration')}</strong>{' '}
                    {selectedItem.purityOrConcentration ?? '—'}
                  </div>
                  <div>
                    <strong>{t('inventory.detail.storageConditions')}</strong>{' '}
                    {selectedItem.storageConditions ?? '—'}
                  </div>
                  <div>
                    <strong>{t('inventory.detail.hazardSafety')}</strong>{' '}
                    {selectedItem.hazardInfo ?? '—'}
                  </div>
                </div>

                {/* Lot Listesi */}
                <h4>{t('inventory.detail.lotsTitle', { count: selectedItem.lots.length })}</h4>
                {selectedItem.lots.length === 0 ? (
                  <p className="muted">{t('inventory.detail.lotsEmpty')}</p>
                ) : (
                  <div className="table-wrap inventory-detail-block">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>{t('inventory.detail.lotsCol.lotNo')}</th>
                          <th className="col-numeric">{t('inventory.detail.lotsCol.currentInitial')}</th>
                          <th className="col-numeric">{t('inventory.detail.lotsCol.expiry')}</th>
                          <th>{t('inventory.detail.lotsCol.location')}</th>
                          <th>{t('inventory.detail.lotsCol.status')}</th>
                          <th className="col-actions">{t('inventory.detail.lotsCol.actions')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedItem.lots.map((lot) => (
                          <tr key={lot.id}>
                            <td>
                              <code className="mono-code">{lot.lotNumber}</code>
                            </td>
                            <td className="col-numeric">
                              <strong>
                                {lot.currentQuantity} / {lot.initialQuantity} {lot.unit}
                              </strong>
                            </td>
                            <td className="col-numeric">
                              {formatDate(lot.expirationDate)}
                              {lot.isExpired ? (
                                <span className="badge badge-danger inventory-lot-badge">
                                  {t('inventory.detail.lotExpiredBadge')}
                                </span>
                              ) : lot.isExpiringSoon ? (
                                <span className="badge badge-warning inventory-lot-badge">
                                  {t('inventory.detail.lotExpiringSoonBadge')}
                                </span>
                              ) : null}
                            </td>
                            <td className="inventory-cell-text">
                              {lot.storageLocationName
                                ? `${lot.storageLocationCode} — ${lot.storageLocationName}`
                                : '—'}
                            </td>
                            <td>
                              <span className="badge">{t(LOT_STATUS_KEYS[lot.status])}</span>
                            </td>
                            <td className="col-actions">
                              <div className="inventory-row-actions">
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  onClick={async () => {
                                    const res = await getInventoryLotApi(lot.id);
                                    setSelectedLotDetail(res.lot);
                                  }}
                                >
                                  {t('inventory.detail.lotHistoryBtn')}
                                </button>
                                {canWrite ? (
                                  <>
                                    <button
                                      type="button"
                                      className="btn-secondary btn-sm"
                                      onClick={() => {
                                        setMoveModalLotId(lot.id);
                                        setMoveToLocationId(lot.storageLocationId ?? '');
                                        setMoveReason('');
                                      }}
                                    >
                                      {t('inventory.detail.lotMoveBtn')}
                                    </button>
                                    {lot.status === 'active' ? (
                                      <button
                                        type="button"
                                        className="btn-secondary btn-sm"
                                        onClick={() =>
                                          void handleUpdateLotStatus(lot.id, 'quarantined')
                                        }
                                      >
                                        {t('inventory.detail.lotQuarantineBtn')}
                                      </button>
                                    ) : lot.status === 'quarantined' ? (
                                      <button
                                        type="button"
                                        className="btn-secondary btn-sm"
                                        onClick={() => void handleUpdateLotStatus(lot.id, 'active')}
                                      >
                                        {t('inventory.detail.lotActivateBtn')}
                                      </button>
                                    ) : null}
                                  </>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* İlişkili Deneyler & ELN */}
                <div className="detail-grid inventory-detail-block">
                  <div>
                    <h4>
                      {t('inventory.detail.linkedExperimentsTitle', {
                        count: selectedItem.linkedExperiments.length,
                      })}
                    </h4>
                    {selectedItem.linkedExperiments.length === 0 ? (
                      <p className="muted">{t('inventory.detail.linkedExperimentsEmpty')}</p>
                    ) : (
                      <ul className="simple-list">
                        {selectedItem.linkedExperiments.map((exp) => (
                          <li key={exp.experimentId}>
                            <button
                              type="button"
                              className="btn-link"
                              onClick={() => onNavigateToExperiment?.(exp.experimentId)}
                            >
                              {exp.experimentCode} — {exp.experimentTitle}
                            </button>{' '}
                            ({exp.totalUsedQuantity} {exp.unit})
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div>
                    <h4>
                      {t('inventory.detail.linkedElnTitle', {
                        count: selectedItem.linkedElnEntries.length,
                      })}
                    </h4>
                    {selectedItem.linkedElnEntries.length === 0 ? (
                      <p className="muted">{t('inventory.detail.linkedElnEmpty')}</p>
                    ) : (
                      <ul className="simple-list">
                        {selectedItem.linkedElnEntries.map((eln) => (
                          <li key={eln.elnEntryId}>
                            <button
                              type="button"
                              className="btn-link"
                              onClick={() =>
                                onNavigateToEln?.(eln.experimentId, eln.elnEntryId)
                              }
                            >
                              {eln.elnEntryCode} — {eln.elnEntryTitle}
                            </button>{' '}
                            ({eln.totalUsedQuantity} {eln.unit})
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Son Hareketler */}
                <h4>
                  {t('inventory.detail.recentMovementsTitle', {
                    count: selectedItem.recentMovements.length,
                  })}
                </h4>
                {selectedItem.recentMovements.length === 0 ? (
                  <p className="muted">{t('inventory.detail.recentMovementsEmpty')}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th className="col-numeric">{t('inventory.movements.col.date')}</th>
                          <th>{t('inventory.movements.col.lot')}</th>
                          <th>{t('inventory.detail.recentCol.type')}</th>
                          <th className="col-numeric">{t('inventory.movements.col.quantity')}</th>
                          <th className="col-numeric">{t('inventory.movements.col.beforeAfter')}</th>
                          <th>{t('inventory.detail.recentCol.user')}</th>
                          <th className="col-actions">{t('inventory.movements.col.action')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedItem.recentMovements.map((m) => (
                          <tr key={m.id}>
                            <td className="col-numeric">{formatDateTime(m.occurredAt)}</td>
                            <td>
                              <code className="mono-code">{m.lotNumber}</code>
                            </td>
                            <td>{t(MOVEMENT_TYPE_KEYS[m.movementType])}</td>
                            <td className="col-numeric">
                              {m.direction === 1 ? '+' : '-'}
                              {m.quantity} {m.unit}
                            </td>
                            <td className="col-numeric">
                              {m.quantityBefore} → {m.quantityAfter} {m.unit}
                            </td>
                            <td>{m.performedByName}</td>
                            <td className="col-actions">
                              {canWrite && !m.isReversed && m.movementType !== 'reversal' ? (
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  onClick={() => {
                                    setReversalTarget(m);
                                    setReversalReason('');
                                  }}
                                >
                                  {t('inventory.movements.reverseBtn')}
                                </button>
                              ) : m.isReversed ? (
                                <span className="badge">
                                  {t('inventory.movements.reversedBadge')}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </div>
          ) : null}
        </Drawer>
      ) : null}

      {/* Lot Detay & Konum Geçmişi Çekmecesi */}
      {selectedLotDetail ? (
        <Drawer
          open
          onClose={() => setSelectedLotDetail(null)}
          size="md"
          headerMeta={<code className="mono-code">{selectedLotDetail.lotNumber}</code>}
          title={t('inventory.lotHistory.drawerTitle')}
        >
            <h4>{t('inventory.lotHistory.sectionTitle')}</h4>
            {selectedLotDetail.locationHistory.length === 0 ? (
              <p className="muted">{t('inventory.lotHistory.empty')}</p>
            ) : (
              <ul className="simple-list">
                {selectedLotDetail.locationHistory.map((h) => (
                  <li key={h.id}>
                    <strong>{formatDateTime(h.movedAt)}</strong>:{' '}
                    {h.fromLocationName ?? t('inventory.lotHistory.initial')} →{' '}
                    <strong>{h.toLocationName ?? t('inventory.lotHistory.unassigned')}</strong> (
                    {h.movedByName})
                    {h.reason ? ` — ${h.reason}` : ''}
                  </li>
                ))}
              </ul>
            )}
        </Drawer>
      ) : null}

      {/* Yeni / Düzenle Stok Kalemi Çekmecesi */}
      {itemModalOpen ? (
        <Drawer
          open
          onClose={() => setItemModalOpen(false)}
          size="lg"
          title={
            editingItemId
              ? t('inventory.itemForm.editTitle')
              : t('inventory.itemForm.createTitle')
          }
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setItemModalOpen(false)}
              >
                {t('inventory.common.cancel')}
              </button>
              <button type="submit" form="inv-item-form" className="btn-primary">
                {t('inventory.common.save')}
              </button>
            </>
          }
        >
            <form id="inv-item-form" onSubmit={(e) => void handleSaveItem(e)} className="form-grid">
              {!editingItemId ? (
                <div className="field-group">
                  <label>{t('inventory.itemForm.itemCode')}</label>
                  <input
                    required
                    value={itemForm.itemCode}
                    onChange={(e) => setItemForm({ ...itemForm, itemCode: e.target.value })}
                    placeholder={t('inventory.itemForm.itemCodePlaceholder')}
                  />
                </div>
              ) : null}
              <div className="field-group">
                <label>{t('inventory.itemForm.name')}</label>
                <input
                  required
                  value={itemForm.name}
                  onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.category')}</label>
                <input
                  required
                  value={itemForm.category}
                  onChange={(e) => setItemForm({ ...itemForm, category: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.materialType')}</label>
                <select
                  value={itemForm.materialType}
                  onChange={(e) =>
                    setItemForm({
                      ...itemForm,
                      materialType: e.target.value as InventoryMaterialType,
                    })
                  }
                >
                  {(Object.keys(MATERIAL_TYPE_KEYS) as InventoryMaterialType[]).map(
                    (materialType) => (
                      <option key={materialType} value={materialType}>
                        {t(MATERIAL_TYPE_KEYS[materialType])}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.baseUnit')}</label>
                <input
                  required
                  value={itemForm.baseUnit}
                  onChange={(e) => setItemForm({ ...itemForm, baseUnit: e.target.value })}
                  placeholder={t('inventory.itemForm.baseUnitPlaceholder')}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.criticalStockLevel')}</label>
                <input
                  type="number"
                  step="0.0001"
                  min="0"
                  value={itemForm.criticalStockLevel}
                  onChange={(e) => setItemForm({ ...itemForm, criticalStockLevel: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.manufacturer')}</label>
                <input
                  value={itemForm.manufacturer}
                  onChange={(e) => setItemForm({ ...itemForm, manufacturer: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.supplier')}</label>
                <input
                  value={itemForm.supplier}
                  onChange={(e) => setItemForm({ ...itemForm, supplier: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.catalogNumber')}</label>
                <input
                  value={itemForm.catalogNumber}
                  onChange={(e) => setItemForm({ ...itemForm, catalogNumber: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.casNumber')}</label>
                <input
                  value={itemForm.casNumber}
                  onChange={(e) => setItemForm({ ...itemForm, casNumber: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.molecularFormula')}</label>
                <input
                  value={itemForm.molecularFormula}
                  onChange={(e) => setItemForm({ ...itemForm, molecularFormula: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.molecularWeight')}</label>
                <input
                  value={itemForm.molecularWeight}
                  onChange={(e) => setItemForm({ ...itemForm, molecularWeight: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.purityOrConcentration')}</label>
                <input
                  value={itemForm.purityOrConcentration}
                  onChange={(e) =>
                    setItemForm({ ...itemForm, purityOrConcentration: e.target.value })
                  }
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.itemForm.storageConditions')}</label>
                <input
                  value={itemForm.storageConditions}
                  onChange={(e) => setItemForm({ ...itemForm, storageConditions: e.target.value })}
                />
              </div>
              <div className="field-group inventory-field-full">
                <label>{t('inventory.itemForm.hazardInfo')}</label>
                <textarea
                  rows={2}
                  value={itemForm.hazardInfo}
                  onChange={(e) => setItemForm({ ...itemForm, hazardInfo: e.target.value })}
                />
              </div>
              <div className="field-group inventory-field-full">
                <label>{t('inventory.itemForm.description')}</label>
                <textarea
                  rows={2}
                  value={itemForm.description}
                  onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })}
                />
              </div>
            </form>
        </Drawer>
      ) : null}

      {/* Yeni Lot Çekmecesi */}
      {lotModalOpen ? (
        <Drawer
          open
          onClose={() => setLotModalOpen(false)}
          size="md"
          title={t('inventory.lotForm.title')}
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setLotModalOpen(false)}
              >
                {t('inventory.common.cancel')}
              </button>
              <button type="submit" form="inv-lot-form" className="btn-primary">
                {t('inventory.lotForm.submit')}
              </button>
            </>
          }
        >
            <form id="inv-lot-form" onSubmit={(e) => void handleSaveLot(e)} className="form-grid">
              <div className="field-group">
                <label>{t('inventory.lotForm.item')}</label>
                <select
                  required
                  value={lotForm.inventoryItemId}
                  onChange={(e) => {
                    const chosen = items.find((i) => i.id === e.target.value);
                    setLotForm({
                      ...lotForm,
                      inventoryItemId: e.target.value,
                      unit: chosen?.baseUnit ?? lotForm.unit,
                    });
                  }}
                >
                  <option value="">{t('inventory.lotForm.selectPlaceholder')}</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.itemCode} — {it.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>{t('inventory.lotForm.lotNumber')}</label>
                <input
                  required
                  value={lotForm.lotNumber}
                  onChange={(e) => setLotForm({ ...lotForm, lotNumber: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.lotForm.initialQuantity')}</label>
                <input
                  type="number"
                  step="0.0001"
                  min="0"
                  required
                  value={lotForm.initialQuantity}
                  onChange={(e) => setLotForm({ ...lotForm, initialQuantity: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.lotForm.unit')}</label>
                <input
                  required
                  value={lotForm.unit}
                  onChange={(e) => setLotForm({ ...lotForm, unit: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.lotForm.expirationDate')}</label>
                <input
                  type="date"
                  value={lotForm.expirationDate}
                  onChange={(e) => setLotForm({ ...lotForm, expirationDate: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.lotForm.receivedDate')}</label>
                <input
                  type="date"
                  value={lotForm.receivedDate}
                  onChange={(e) => setLotForm({ ...lotForm, receivedDate: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.lotForm.storageLocation')}</label>
                <select
                  value={lotForm.storageLocationId}
                  onChange={(e) => setLotForm({ ...lotForm, storageLocationId: e.target.value })}
                >
                  <option value="">{t('inventory.common.notSelected')}</option>
                  {locations
                    .filter((l) => l.isActive)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.locationCode} — {l.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="field-group">
                <label>{t('inventory.lotForm.documentReference')}</label>
                <input
                  value={lotForm.documentReference}
                  onChange={(e) => setLotForm({ ...lotForm, documentReference: e.target.value })}
                />
              </div>
              <div className="field-group inventory-field-full">
                <label>{t('inventory.lotForm.notes')}</label>
                <textarea
                  rows={2}
                  value={lotForm.notes}
                  onChange={(e) => setLotForm({ ...lotForm, notes: e.target.value })}
                />
              </div>
            </form>
        </Drawer>
      ) : null}

      {/* Stok Hareketi Çekmecesi */}
      {movementModalOpen ? (
        <Drawer
          open
          onClose={() => setMovementModalOpen(false)}
          size="lg"
          title={t('inventory.movementForm.title')}
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setMovementModalOpen(false)}
              >
                {t('inventory.common.cancel')}
              </button>
              <button type="submit" form="inv-movement-form" className="btn-primary">
                {t('inventory.movementForm.submit')}
              </button>
            </>
          }
        >
            <form id="inv-movement-form" onSubmit={(e) => void handleSaveMovement(e)} className="form-grid">
              <div className="field-group">
                <label>{t('inventory.lotForm.item')}</label>
                <select
                  required
                  value={movementForm.inventoryItemId}
                  onChange={(e) => void handleMovementItemChange(e.target.value)}
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.itemCode} — {it.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>{t('inventory.movementForm.lotSelect')}</label>
                <select
                  required
                  value={movementForm.lotId}
                  onChange={(e) => {
                    const chosen = movementModalItem?.lots.find((l) => l.id === e.target.value);
                    setMovementForm({
                      ...movementForm,
                      lotId: e.target.value,
                      unit: chosen?.unit ?? movementForm.unit,
                    });
                  }}
                >
                  <option value="">{t('inventory.movementForm.lotPlaceholder')}</option>
                  {(movementModalItem?.lots ?? []).map((l) => (
                    <option key={l.id} value={l.id}>
                      {t('inventory.movementForm.lotOption', {
                        lotNumber: l.lotNumber,
                        quantity: l.currentQuantity,
                        unit: l.unit,
                        status: t(LOT_STATUS_KEYS[l.status]),
                      })}
                    </option>
                  ))}
                </select>
              </div>

              {selectedLotInMovement ? (
                <div className="alert-banner alert-info inventory-field-full">
                  {t('inventory.movementForm.currentLotQtyPrefix')}{' '}
                  <strong>
                    {selectedLotInMovement.currentQuantity} {selectedLotInMovement.unit}
                  </strong>
                  {selectedLotInMovement.expirationDate
                    ? t('inventory.movementForm.currentLotExpiry', {
                        date: formatDate(selectedLotInMovement.expirationDate),
                      })
                    : ''}
                </div>
              ) : null}

              <div className="field-group">
                <label>{t('inventory.movementForm.movementType')}</label>
                <select
                  value={movementForm.movementType}
                  onChange={(e) =>
                    setMovementForm({
                      ...movementForm,
                      movementType: e.target.value as StockMovementType,
                    })
                  }
                >
                  <option value="experiment_use">
                    {t('inventory.movementForm.typeOption.experiment_use')}
                  </option>
                  <option value="eln_use">
                    {t('inventory.movementForm.typeOption.eln_use')}
                  </option>
                  <option value="lab_use">
                    {t('inventory.movementForm.typeOption.lab_use')}
                  </option>
                  <option value="purchase_receipt">
                    {t('inventory.movementForm.typeOption.purchase_receipt')}
                  </option>
                  <option value="return_in">
                    {t('inventory.movementForm.typeOption.return_in')}
                  </option>
                  <option value="loss_waste">
                    {t('inventory.movementForm.typeOption.loss_waste')}
                  </option>
                  <option value="disposal">
                    {t('inventory.movementForm.typeOption.disposal')}
                  </option>
                  <option value="count_adjustment">
                    {t('inventory.movementForm.typeOption.count_adjustment')}
                  </option>
                </select>
              </div>

              {movementForm.movementType === 'count_adjustment' ? (
                <div className="field-group">
                  <label>{t('inventory.movementForm.adjustmentDirection')}</label>
                  <select
                    value={movementForm.direction}
                    onChange={(e) =>
                      setMovementForm({
                        ...movementForm,
                        direction: Number(e.target.value) === 1 ? 1 : -1,
                      })
                    }
                  >
                    <option value={1}>{t('inventory.movementForm.directionIncrease')}</option>
                    <option value={-1}>{t('inventory.movementForm.directionDecrease')}</option>
                  </select>
                </div>
              ) : null}

              <div className="field-group">
                <label>{t('inventory.movementForm.quantity')}</label>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  value={movementForm.quantity}
                  onChange={(e) => setMovementForm({ ...movementForm, quantity: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.movementForm.unit')}</label>
                <input
                  required
                  value={movementForm.unit}
                  onChange={(e) => setMovementForm({ ...movementForm, unit: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.movementForm.project')}</label>
                <select
                  value={movementForm.projectId}
                  onChange={(e) => setMovementForm({ ...movementForm, projectId: e.target.value })}
                >
                  <option value="">{t('inventory.common.notSelected')}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>{t('inventory.movementForm.experiment')}</label>
                <select
                  value={movementForm.experimentId}
                  onChange={(e) =>
                    setMovementForm({ ...movementForm, experimentId: e.target.value })
                  }
                >
                  <option value="">{t('inventory.common.notSelected')}</option>
                  {experiments.map((exp) => (
                    <option key={exp.id} value={exp.id}>
                      {exp.experimentCode} — {exp.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>{t('inventory.movementForm.elnEntry')}</label>
                <select
                  value={movementForm.elnEntryId}
                  onChange={(e) => setMovementForm({ ...movementForm, elnEntryId: e.target.value })}
                >
                  <option value="">{t('inventory.common.notSelected')}</option>
                  {elnEntries.map((eln) => (
                    <option key={eln.id} value={eln.id}>
                      {eln.entryCode} — {eln.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group inventory-field-full">
                <label>{t('inventory.movementForm.notes')}</label>
                <textarea
                  rows={2}
                  value={movementForm.notes}
                  onChange={(e) => setMovementForm({ ...movementForm, notes: e.target.value })}
                />
              </div>
            </form>
        </Drawer>
      ) : null}

      {/* Lot Konum Taşıma Çekmecesi */}
      {moveModalLotId ? (
        <Drawer
          open
          onClose={() => setMoveModalLotId(null)}
          size="md"
          title={t('inventory.moveLot.title')}
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setMoveModalLotId(null)}
              >
                {t('inventory.common.cancel')}
              </button>
              <button type="submit" form="inv-move-lot-form" className="btn-primary">
                {t('inventory.moveLot.submit')}
              </button>
            </>
          }
        >
            <form id="inv-move-lot-form" onSubmit={(e) => void handleMoveLot(e)} className="form-grid">
              <div className="field-group inventory-field-full">
                <label>{t('inventory.moveLot.targetLocation')}</label>
                <select
                  value={moveToLocationId}
                  onChange={(e) => setMoveToLocationId(e.target.value)}
                >
                  <option value="">{t('inventory.lotHistory.unassigned')}</option>
                  {locations
                    .filter((l) => l.isActive)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.locationCode} — {l.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="field-group inventory-field-full">
                <label>{t('inventory.moveLot.reason')}</label>
                <input
                  value={moveReason}
                  onChange={(e) => setMoveReason(e.target.value)}
                  placeholder={t('inventory.moveLot.reasonPlaceholder')}
                />
              </div>
            </form>
        </Drawer>
      ) : null}

      {/* Yeni Depolama Konumu Çekmecesi */}
      {locationModalOpen ? (
        <Drawer
          open
          onClose={() => setLocationModalOpen(false)}
          size="md"
          title={t('inventory.locationForm.title')}
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setLocationModalOpen(false)}
              >
                {t('inventory.common.cancel')}
              </button>
              <button type="submit" form="inv-location-form" className="btn-primary">
                {t('inventory.locationForm.submit')}
              </button>
            </>
          }
        >
            <form id="inv-location-form" onSubmit={(e) => void handleSaveLocation(e)} className="form-grid">
              <div className="field-group">
                <label>{t('inventory.locationForm.code')}</label>
                <input
                  required
                  value={locationForm.locationCode}
                  onChange={(e) =>
                    setLocationForm({ ...locationForm, locationCode: e.target.value })
                  }
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.locationForm.name')}</label>
                <input
                  required
                  value={locationForm.name}
                  onChange={(e) => setLocationForm({ ...locationForm, name: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>{t('inventory.locationForm.type')}</label>
                <select
                  value={locationForm.locationType}
                  onChange={(e) =>
                    setLocationForm({
                      ...locationForm,
                      locationType: e.target.value as StorageLocationType,
                    })
                  }
                >
                  {(Object.keys(LOCATION_TYPE_KEYS) as StorageLocationType[]).map(
                    (locationType) => (
                      <option key={locationType} value={locationType}>
                        {t(LOCATION_TYPE_KEYS[locationType])}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div className="field-group">
                <label>{t('inventory.locationForm.parent')}</label>
                <select
                  value={locationForm.parentLocationId}
                  onChange={(e) =>
                    setLocationForm({ ...locationForm, parentLocationId: e.target.value })
                  }
                >
                  <option value="">{t('inventory.locationForm.rootOption')}</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.locationCode} — {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group inventory-field-full">
                <label>{t('inventory.locationForm.temperature')}</label>
                <input
                  value={locationForm.temperatureCondition}
                  onChange={(e) =>
                    setLocationForm({ ...locationForm, temperatureCondition: e.target.value })
                  }
                  placeholder={t('inventory.locationForm.temperaturePlaceholder')}
                />
              </div>
            </form>
        </Drawer>
      ) : null}

      {/* Ters Kayıt Modalı */}
      {reversalTarget ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <h3>{t('inventory.reversal.title')}</h3>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setReversalTarget(null)}
              >
                {t('inventory.common.cancel')}
              </button>
            </div>
            <p className="muted">
              {t('inventory.reversal.prompt', {
                itemCode: reversalTarget.itemCode,
                lotNumber: reversalTarget.lotNumber,
                signedQuantity: `${reversalTarget.direction === 1 ? '+' : '-'}${reversalTarget.quantity}`,
                unit: reversalTarget.unit,
              })}
            </p>
            <form onSubmit={(e) => void handleReverseMovement(e)} className="form-grid">
              <div className="field-group inventory-field-full">
                <label>{t('inventory.reversal.reasonLabel')}</label>
                <textarea
                  required
                  rows={2}
                  value={reversalReason}
                  onChange={(e) => setReversalReason(e.target.value)}
                />
              </div>
              <div className="action-row inventory-field-full">
                <button type="submit" className="btn-primary">
                  {t('inventory.reversal.submit')}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
      <LabelPrintDrawer
        open={labelDrawerOpen}
        onClose={() => setLabelDrawerOpen(false)}
        targetType="inventory_lot"
        targetTypeLabel={t('inventory.drawer.labelPrintTarget')}
        items={(selectedItem?.lots ?? []).map((l) => ({
          id: l.id,
          code: l.lotNumber,
          label: `${selectedItem?.name ?? ''} (${l.currentQuantity} ${l.unit})`,
        }))}
      />

      <BulkCsvImportDrawer
        open={csvImportOpen}
        onClose={() => setCsvImportOpen(false)}
        entity="inventory_items"
        entityLabel={t('inventory.drawer.csvImportEntity')}
        onImported={() => void loadItems()}
      />

      {deleteTarget ? (
        <Drawer
          open
          onClose={() => {
            setDeleteTarget(null);
            setDeleteDependencyError(null);
          }}
          size="md"
          title={t('inventory.deleteDrawer.title')}
          subtitle={t('inventory.deleteDrawer.subtitle')}
          footer={
            <div className="drawer-footer-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteDependencyError(null);
                }}
              >
                {t('inventory.common.cancel')}
              </button>
              {deleteTarget.status === 'active' &&
              (deleteTarget.activeLotCount > 0 || Boolean(deleteDependencyError)) ? (
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="inventory-delete-archive-fallback-btn"
                  onClick={() => void handleArchiveItem(deleteTarget.id)}
                >
                  {t('inventory.deleteDrawer.archiveInsteadBtn')}
                </button>
              ) : null}
              <button
                type="button"
                className="ui-btn-danger"
                data-testid="inventory-delete-confirm-btn"
                disabled={deleteSubmitting}
                onClick={() => void handleDeleteItem()}
              >
                {deleteSubmitting
                  ? t('inventory.deleteDrawer.deletingBtn')
                  : t('inventory.deleteDrawer.confirmDeleteBtn')}
              </button>
            </div>
          }
        >
          <div className="drawer-section-stack">
            <p>
              {t('inventory.deleteDrawer.confirmText', {
                code: deleteTarget.itemCode,
                name: deleteTarget.name,
              })}
            </p>
            {(deleteTarget.activeLotCount > 0 || deleteDependencyError) ? (
              <div className="warning-banner" role="alert" data-testid="inventory-delete-warning">
                {deleteDependencyError ?? t('inventory.deleteDrawer.hasLotsWarning')}
              </div>
            ) : null}
          </div>
        </Drawer>
      ) : null}
    </section>
  );
}

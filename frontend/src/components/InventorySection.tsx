import { useCallback, useEffect, useState } from 'react';
import { Drawer } from './ui/Drawer.js';
import {
  archiveInventoryItemApi,
  createInventoryItemApi,
  createInventoryLotApi,
  createStorageLocationApi,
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

const MATERIAL_TYPE_LABELS: Record<InventoryMaterialType, string> = {
  chemical: 'Kimyasal',
  consumable: 'Sarf Malzemesi',
  media_component: 'Besiyeri Bileşeni',
  biological_material: 'Biyolojik Materyal',
  lab_ware: 'Laboratuvar Gereci',
  other: 'Diğer',
};

const LOT_STATUS_LABELS: Record<InventoryLotStatus, string> = {
  active: 'Aktif',
  quarantined: 'Karantinada',
  depleted: 'Tükenmiş',
  expired: 'SKT Geçmiş',
  archived: 'Arşivlenmiş',
};

const LOCATION_TYPE_LABELS: Record<StorageLocationType, string> = {
  room: 'Oda',
  cabinet: 'Dolap',
  shelf: 'Raf',
  drawer: 'Çekmece',
  refrigerator: 'Buzdolabı',
  freezer: 'Derin Dondurucu',
  other: 'Diğer',
};

const MOVEMENT_TYPE_LABELS: Record<StockMovementType, string> = {
  initial_stock: 'İlk Stok Girişi',
  purchase_receipt: 'Satın Alma Girişi',
  lab_use: 'Laboratuvar İçi Kullanım',
  experiment_use: 'Deney İçin Kullanım',
  eln_use: 'ELN Kaydıyla Kullanım',
  return_in: 'İade',
  loss_waste: 'Fire / Kayıp',
  disposal: 'İmha',
  count_adjustment: 'Sayım Düzeltmesi',
  transfer_out: 'Transfer Çıkışı',
  transfer_in: 'Transfer Girişi',
  reversal: 'Ters Kayıt',
};

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('tr-TR');
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('tr-TR');
}

export function InventorySection({
  activeLab,
  initialItemId,
  onClearInitialFilters,
  onNavigateToExperiment,
  onNavigateToEln,
}: InventorySectionProps) {
  const canWrite = activeLab.role !== 'viewer';

  const [subView, setSubView] = useState<'items' | 'movements' | 'locations'>('items');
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
      setErrorMsg(err instanceof Error ? err.message : 'Stok uyarıları yüklenemedi.');
    }
  }, []);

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
      setErrorMsg(err instanceof Error ? err.message : 'Stok kalemleri yüklenemedi.');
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
  ]);

  const loadMovements = useCallback(async () => {
    setMovementsLoading(true);
    try {
      const res = await listStockMovementsApi({ page: movementsPage, pageSize: 20 });
      setMovements(res.items);
      setMovementsTotalPages(res.pagination.totalPages);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Stok hareketleri yüklenemedi.');
    } finally {
      setMovementsLoading(false);
    }
  }, [movementsPage]);

  const openItemDetail = useCallback(async (itemId: string) => {
    setDetailLoading(true);
    setErrorMsg(null);
    try {
      const res = await getInventoryItemApi(itemId);
      setSelectedItem(res.item);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Stok detayı yüklenemedi.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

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
        setSuccessMsg('Stok kalemi güncellendi.');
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
        setSuccessMsg('Yeni stok kalemi oluşturuldu.');
      }
      setItemModalOpen(false);
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Stok kalemi kaydedilemedi.');
    }
  };

  const handleArchiveItem = async (itemId: string) => {
    setErrorMsg(null);
    try {
      await archiveInventoryItemApi(itemId);
      setSuccessMsg('Stok kalemi arşivlendi.');
      setSelectedItem(null);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Arşivleme başarısız.');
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
      setSuccessMsg('Yeni lot kaydedildi.');
      await refreshAll(selectedItem?.id === lotForm.inventoryItemId ? selectedItem.id : undefined);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lot kaydedilemedi.');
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
      setErrorMsg('Önce bir stok kalemi oluşturmalısınız.');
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
      setErrorMsg(err instanceof Error ? err.message : 'Stok kalemi lotları yüklenemedi.');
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
      setErrorMsg(err instanceof Error ? err.message : 'Stok kalemi yüklenemedi.');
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
      setSuccessMsg('Stok hareketi atomik olarak kaydedildi.');
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Stok hareketi kaydedilemedi.');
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
      setSuccessMsg('Ters kayıt başarıyla oluşturuldu ve stok miktarı güncellendi.');
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Ters kayıt oluşturulamadı.');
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
      setSuccessMsg('Lot konumu güncellendi ve konum geçmişine işlendi.');
      if (selectedLotDetail?.id === res.lot.id) {
        setSelectedLotDetail(res.lot);
      }
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lot taşınamadı.');
    }
  };

  const handleUpdateLotStatus = async (lotId: string, status: InventoryLotStatus) => {
    setErrorMsg(null);
    try {
      await updateInventoryLotStatusApi(lotId, { status });
      setSuccessMsg(`Lot durumu "${LOT_STATUS_LABELS[status]}" olarak güncellendi.`);
      await refreshAll(selectedItem?.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lot durumu güncellenemedi.');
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
      setSuccessMsg('Depolama konumu eklendi.');
      await loadAlertsAndRefs();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Depolama konumu kaydedilemedi.');
    }
  };

  const selectedLotInMovement = movementModalItem?.lots.find((l) => l.id === movementForm.lotId);

  return (
    <section className="section-stack">
      <div className="section-topbar">
        <div>
          <h2 className="section-title">Laboratuvar Stok ve Sarf Malzeme Yönetimi</h2>
          <p className="section-desc">
            Aktif Laboratuvar: <strong>{activeLab.name}</strong> ({activeLab.code}) — Lot bazlı
            izleme, atomik stok hareketleri ve depolama konumları.
          </p>
        </div>
        {canWrite ? (
          <div className="ui-action-row">
            <button type="button" className="btn-secondary" onClick={() => setLocationModalOpen(true)}>
              + Konum Ekle
            </button>
            <button type="button" className="btn-secondary" onClick={() => handleOpenCreateLot()}>
              + Lot Ekle
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void handleOpenMovementModal()}
            >
              Stok Hareketi Kaydet
            </button>
            <button type="button" className="btn-primary" onClick={handleOpenCreateItem}>
              + Yeni Stok Kalemi
            </button>
          </div>
        ) : null}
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
            <span className="metric-label">Kritik Stok Altı Ürün</span>
            <strong className="metric-value tabular-nums">{alerts.criticalItems.length}</strong>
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
            <span className="metric-label">SKT Yaklaşan Lot ({alerts.expiringWindowDays} gün)</span>
            <strong className="metric-value tabular-nums">{alerts.expiringSoonLots.length}</strong>
          </button>
          <button
            type="button"
            className="metric-card metric-card-btn"
            onClick={() => {
              setSubView('items');
              if (alerts.expiredLots[0]) void openItemDetail(alerts.expiredLots[0].inventoryItemId);
            }}
          >
            <span className="metric-label">SKT Geçmiş Lot</span>
            <strong className="metric-value tabular-nums">{alerts.expiredLots.length}</strong>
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
            <span className="metric-label">Tükenmiş Lot</span>
            <strong className="metric-value tabular-nums">{alerts.depletedLots.length}</strong>
          </button>
        </div>
      ) : null}

      {/* Alt Sekmeler */}
      <div className="ui-tab-strip">
        <button
          type="button"
          className={`ui-tab-pill ${subView === 'items' ? 'active' : ''}`}
          onClick={() => setSubView('items')}
        >
          Stok Kalemleri ({totalItems})
        </button>
        <button
          type="button"
          className={`ui-tab-pill ${subView === 'movements' ? 'active' : ''}`}
          onClick={() => setSubView('movements')}
        >
          Stok Hareket Geçmişi
        </button>
        <button
          type="button"
          className={`ui-tab-pill ${subView === 'locations' ? 'active' : ''}`}
          onClick={() => setSubView('locations')}
        >
          Depolama Konumları ({locations.length})
        </button>
      </div>

      {/* 1. Stok Kalemleri Listesi */}
      {subView === 'items' ? (
        <>
          <div className="filter-grid">
            <input
              type="search"
              className="ui-input filter-grid-search"
              placeholder="Ürün adı, stok kodu, CAS veya katalog no ara..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            <input
              type="text"
              className="ui-input"
              placeholder="Kategori..."
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setPage(1);
              }}
            />
            <select
              className="ui-select"
              value={materialTypeFilter}
              onChange={(e) => {
                setMaterialTypeFilter(e.target.value as InventoryMaterialType | '');
                setPage(1);
              }}
            >
              <option value="">Tüm Malzeme Türleri</option>
              {(Object.keys(MATERIAL_TYPE_LABELS) as InventoryMaterialType[]).map((t) => (
                <option key={t} value={t}>
                  {MATERIAL_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
            <select
              className="ui-select"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [sb, sd] = e.target.value.split(':') as [
                  'name' | 'itemCode' | 'totalQuantity' | 'createdAt',
                  'asc' | 'desc',
                ];
                setSortBy(sb);
                setSortDir(sd);
              }}
            >
              <option value="name:asc">Ad (A-Z)</option>
              <option value="name:desc">Ad (Z-A)</option>
              <option value="itemCode:asc">Stok Kodu (A-Z)</option>
              <option value="totalQuantity:asc">Miktar (Artan)</option>
              <option value="totalQuantity:desc">Miktar (Azalan)</option>
              <option value="createdAt:desc">En Yeni</option>
            </select>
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
                Kritik Stok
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
                SKT Yaklaşan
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
                Tükenmiş
              </label>
            </div>
          </div>

          {itemsLoading ? (
            <p className="muted-text">Stok kalemleri yükleniyor...</p>
          ) : items.length === 0 ? (
            <p className="muted-text">Seçilen kriterlere uygun stok kalemi bulunamadı.</p>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Stok Kodu</th>
                    <th>Ürün / Malzeme</th>
                    <th>Tür / Kategori</th>
                    <th>Toplam Miktar</th>
                    <th>Kritik Seviye</th>
                    <th>Aktif Lot</th>
                    <th>En Yakın SKT</th>
                    <th>Uyarılar</th>
                    <th>İşlemler</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <code className="mono-code">{item.itemCode}</code>
                      </td>
                      <td>
                        <strong>{item.name}</strong>
                        {item.casNumber ? (
                          <div className="muted-text small-text">
                            CAS: {item.casNumber}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <div>{MATERIAL_TYPE_LABELS[item.materialType]}</div>
                        <div className="muted-text small-text">
                          {item.category}
                        </div>
                      </td>
                      <td className="tabular-nums">
                        <strong>
                          {item.totalCurrentQuantity} {item.baseUnit}
                        </strong>
                      </td>
                      <td className="tabular-nums">
                        {item.criticalStockLevel} {item.baseUnit}
                      </td>
                      <td className="tabular-nums">{item.activeLotCount}</td>
                      <td className="tabular-nums">{formatDate(item.nearestExpirationDate)}</td>
                      <td>
                        <div className="ui-action-row">
                          {item.isBelowCritical ? (
                            <span className="badge badge-warning">Kritik Stok</span>
                          ) : null}
                          {item.hasExpiringSoonLot ? (
                            <span className="badge badge-warning">SKT Yakın</span>
                          ) : null}
                          {item.hasExpiredLot ? (
                            <span className="badge badge-danger">SKT Geçmiş</span>
                          ) : null}
                          {item.hasDepletedLot ? (
                            <span className="badge">Tükenmiş Lot</span>
                          ) : null}
                          {!item.isBelowCritical &&
                          !item.hasExpiringSoonLot &&
                          !item.hasExpiredLot &&
                          !item.hasDepletedLot ? (
                            <span className="badge badge-success">Normal</span>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        <div className="ui-action-row">
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => void openItemDetail(item.id)}
                          >
                            Detay
                          </button>
                          {canWrite ? (
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={() => void handleOpenMovementModal(item.id)}
                            >
                              Hareket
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
                Önceki
              </button>
              <span className="muted-text">
                Sayfa {page} / {totalPages}
              </span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Sonraki
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {/* 2. Stok Hareket Geçmişi */}
      {subView === 'movements' ? (
        <>
          {movementsLoading ? (
            <p className="muted-text">Stok hareketleri yükleniyor...</p>
          ) : movements.length === 0 ? (
            <p className="muted-text">Henüz stok hareketi kaydı yok.</p>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Tarih</th>
                    <th>Stok Kalemi</th>
                    <th>Lot</th>
                    <th>Hareket Türü</th>
                    <th>Miktar</th>
                    <th>Önce → Sonra</th>
                    <th>Deney / ELN</th>
                    <th>İşlemi Yapan</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m) => (
                    <tr key={m.id}>
                      <td>{formatDateTime(m.occurredAt)}</td>
                      <td>
                        <code>{m.itemCode}</code> — {m.itemName}
                      </td>
                      <td>
                        <code>{m.lotNumber}</code>
                      </td>
                      <td>{MOVEMENT_TYPE_LABELS[m.movementType]}</td>
                      <td>
                        <strong className={m.direction === 1 ? 'text-success tabular-nums' : 'text-danger tabular-nums'}>
                          {m.direction === 1 ? '+' : '-'}
                          {m.quantity} {m.unit}
                        </strong>
                      </td>
                      <td>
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
                      <td>
                        {canWrite && !m.isReversed && m.movementType !== 'reversal' ? (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => {
                              setReversalTarget(m);
                              setReversalReason('');
                            }}
                          >
                            Ters Kayıt
                          </button>
                        ) : m.isReversed ? (
                          <span className="badge">Terslendi</span>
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
                Önceki
              </button>
              <span className="muted-text">
                Sayfa {movementsPage} / {movementsTotalPages}
              </span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={movementsPage >= movementsTotalPages}
                onClick={() => setMovementsPage((p) => p + 1)}
              >
                Sonraki
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {/* 3. Depolama Konumları */}
      {subView === 'locations' ? (
        <div className="table-responsive">
          <table className="data-table">
            <thead>
              <tr>
                <th>Konum Kodu</th>
                <th>Konum Adı</th>
                <th>Tür</th>
                <th>Üst Konum</th>
                <th>Sıcaklık / Koşul</th>
                <th>Durum</th>
              </tr>
            </thead>
            <tbody>
              {locations.map((loc) => (
                <tr key={loc.id}>
                  <td>
                    <code className="mono-code">{loc.locationCode}</code>
                  </td>
                  <td>{loc.name}</td>
                  <td>{LOCATION_TYPE_LABELS[loc.locationType]}</td>
                  <td>{loc.parentLocationName ?? '—'}</td>
                  <td>{loc.temperatureCondition ?? '—'}</td>
                  <td>
                    <span className={`badge ${loc.isActive ? 'badge-success' : ''}`}>
                      {loc.isActive ? 'Aktif' : 'Pasif'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
                  {MATERIAL_TYPE_LABELS[selectedItem.materialType]}
                </span>
                <span className="badge badge-neutral">{selectedItem.category}</span>
              </>
            ) : undefined
          }
          title={selectedItem ? selectedItem.name : 'Stok Detayı'}
          subtitle={
            selectedItem ? (
              <>
                Toplam Stok:{' '}
                <strong className="tabular-nums">
                  {selectedItem.totalCurrentQuantity} {selectedItem.baseUnit}
                </strong>{' '}
                (Kritik Seviye:{' '}
                <span className="tabular-nums">
                  {selectedItem.criticalStockLevel} {selectedItem.baseUnit}
                </span>
                )
              </>
            ) : undefined
          }
        >
          {detailLoading && !selectedItem ? (
            <p className="muted">Stok detayı yükleniyor...</p>
          ) : selectedItem ? (
            <div className="drawer-section-stack">

                {canWrite ? (
                  <div className="action-row" style={{ marginBottom: '1rem' }}>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      onClick={() => void handleOpenMovementModal(selectedItem.id)}
                    >
                      + Stok Hareketi
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => handleOpenCreateLot(selectedItem)}
                    >
                      + Yeni Lot Ekle
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => handleOpenEditItem(selectedItem)}
                    >
                      Düzenle
                    </button>
                    {selectedItem.status === 'active' ? (
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => void handleArchiveItem(selectedItem.id)}
                      >
                        Arşivle
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* Genel Ürün Bilgileri */}
                <div className="detail-grid" style={{ marginBottom: '1rem' }}>
                  <div>
                    <strong>Üretici / Tedarikçi:</strong> {selectedItem.manufacturer ?? '—'} /{' '}
                    {selectedItem.supplier ?? '—'}
                  </div>
                  <div>
                    <strong>Katalog No / CAS:</strong> {selectedItem.catalogNumber ?? '—'} /{' '}
                    {selectedItem.casNumber ?? '—'}
                  </div>
                  <div>
                    <strong>Formül / Molekül Ağırlığı:</strong>{' '}
                    {selectedItem.molecularFormula ?? '—'} / {selectedItem.molecularWeight ?? '—'}
                  </div>
                  <div>
                    <strong>Saflık / Konsantrasyon:</strong>{' '}
                    {selectedItem.purityOrConcentration ?? '—'}
                  </div>
                  <div>
                    <strong>Depolama Koşulları:</strong> {selectedItem.storageConditions ?? '—'}
                  </div>
                  <div>
                    <strong>Tehlike / Güvenlik:</strong> {selectedItem.hazardInfo ?? '—'}
                  </div>
                </div>

                {/* Lot Listesi */}
                <h4>Lotlar ({selectedItem.lots.length})</h4>
                {selectedItem.lots.length === 0 ? (
                  <p className="muted">Bu stok kalemine ait lot kaydı bulunmuyor.</p>
                ) : (
                  <div className="table-wrap" style={{ marginBottom: '1rem' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Lot No</th>
                          <th>Güncel / İlk Miktar</th>
                          <th>SKT</th>
                          <th>Konum</th>
                          <th>Durum</th>
                          <th>İşlemler</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedItem.lots.map((lot) => (
                          <tr key={lot.id}>
                            <td>
                              <code>{lot.lotNumber}</code>
                            </td>
                            <td>
                              <strong>
                                {lot.currentQuantity} / {lot.initialQuantity} {lot.unit}
                              </strong>
                            </td>
                            <td>
                              {formatDate(lot.expirationDate)}
                              {lot.isExpired ? (
                                <span className="badge badge-danger" style={{ marginLeft: '0.4rem' }}>
                                  Süresi Dolmuş
                                </span>
                              ) : lot.isExpiringSoon ? (
                                <span className="badge badge-warn" style={{ marginLeft: '0.4rem' }}>
                                  Yaklaşıyor
                                </span>
                              ) : null}
                            </td>
                            <td>
                              {lot.storageLocationName
                                ? `${lot.storageLocationCode} — ${lot.storageLocationName}`
                                : '—'}
                            </td>
                            <td>
                              <span className="badge">{LOT_STATUS_LABELS[lot.status]}</span>
                            </td>
                            <td>
                              <div className="action-row">
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  onClick={async () => {
                                    const res = await getInventoryLotApi(lot.id);
                                    setSelectedLotDetail(res.lot);
                                  }}
                                >
                                  Geçmiş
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
                                      Taşı
                                    </button>
                                    {lot.status === 'active' ? (
                                      <button
                                        type="button"
                                        className="btn-secondary btn-sm"
                                        onClick={() =>
                                          void handleUpdateLotStatus(lot.id, 'quarantined')
                                        }
                                      >
                                        Karantina
                                      </button>
                                    ) : lot.status === 'quarantined' ? (
                                      <button
                                        type="button"
                                        className="btn-secondary btn-sm"
                                        onClick={() => void handleUpdateLotStatus(lot.id, 'active')}
                                      >
                                        Aktifleştir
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
                <div className="detail-grid" style={{ marginBottom: '1rem' }}>
                  <div>
                    <h4>İlişkili Deneyler ({selectedItem.linkedExperiments.length})</h4>
                    {selectedItem.linkedExperiments.length === 0 ? (
                      <p className="muted">Deney kullanımı yok.</p>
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
                    <h4>İlişkili ELN Kayıtları ({selectedItem.linkedElnEntries.length})</h4>
                    {selectedItem.linkedElnEntries.length === 0 ? (
                      <p className="muted">ELN bağlantılı kullanım yok.</p>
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
                <h4>Son Stok Hareketleri ({selectedItem.recentMovements.length})</h4>
                {selectedItem.recentMovements.length === 0 ? (
                  <p className="muted">Hareket kaydı yok.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Tarih</th>
                          <th>Lot</th>
                          <th>Tür</th>
                          <th>Miktar</th>
                          <th>Önce → Sonra</th>
                          <th>Kullanıcı</th>
                          <th>İşlem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedItem.recentMovements.map((m) => (
                          <tr key={m.id}>
                            <td>{formatDateTime(m.occurredAt)}</td>
                            <td>
                              <code>{m.lotNumber}</code>
                            </td>
                            <td>{MOVEMENT_TYPE_LABELS[m.movementType]}</td>
                            <td>
                              {m.direction === 1 ? '+' : '-'}
                              {m.quantity} {m.unit}
                            </td>
                            <td>
                              {m.quantityBefore} → {m.quantityAfter} {m.unit}
                            </td>
                            <td>{m.performedByName}</td>
                            <td>
                              {canWrite && !m.isReversed && m.movementType !== 'reversal' ? (
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  onClick={() => {
                                    setReversalTarget(m);
                                    setReversalReason('');
                                  }}
                                >
                                  Ters Kayıt
                                </button>
                              ) : m.isReversed ? (
                                <span className="badge">Terslendi</span>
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
          title="Lot Konum Geçmişi"
        >
            <h4>Depolama Konum Değişiklik Geçmişi</h4>
            {selectedLotDetail.locationHistory.length === 0 ? (
              <p className="muted">Konum geçmişi kaydı yok.</p>
            ) : (
              <ul className="simple-list">
                {selectedLotDetail.locationHistory.map((h) => (
                  <li key={h.id}>
                    <strong>{formatDateTime(h.movedAt)}</strong>: {h.fromLocationName ?? 'Başlangıç'}{' '}
                    → <strong>{h.toLocationName ?? 'Konumsuz'}</strong> ({h.movedByName})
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
          title={editingItemId ? 'Stok Kalemini Düzenle' : 'Yeni Stok Kalemi'}
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setItemModalOpen(false)}
              >
                İptal
              </button>
              <button type="submit" form="inv-item-form" className="btn-primary">
                Kaydet
              </button>
            </>
          }
        >
            <form id="inv-item-form" onSubmit={(e) => void handleSaveItem(e)} className="form-grid">
              {!editingItemId ? (
                <div className="field-group">
                  <label>Stok Kodu *</label>
                  <input
                    required
                    value={itemForm.itemCode}
                    onChange={(e) => setItemForm({ ...itemForm, itemCode: e.target.value })}
                    placeholder="Örn: INV-GEN-PEG6000"
                  />
                </div>
              ) : null}
              <div className="field-group">
                <label>Ürün / Malzeme Adı *</label>
                <input
                  required
                  value={itemForm.name}
                  onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Kategori *</label>
                <input
                  required
                  value={itemForm.category}
                  onChange={(e) => setItemForm({ ...itemForm, category: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Malzeme Türü *</label>
                <select
                  value={itemForm.materialType}
                  onChange={(e) =>
                    setItemForm({
                      ...itemForm,
                      materialType: e.target.value as InventoryMaterialType,
                    })
                  }
                >
                  {(Object.keys(MATERIAL_TYPE_LABELS) as InventoryMaterialType[]).map((t) => (
                    <option key={t} value={t}>
                      {MATERIAL_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>Temel Ölçü Birimi *</label>
                <input
                  required
                  value={itemForm.baseUnit}
                  onChange={(e) => setItemForm({ ...itemForm, baseUnit: e.target.value })}
                  placeholder="g, mL, L, adet, kutu..."
                />
              </div>
              <div className="field-group">
                <label>Kritik Stok Seviyesi</label>
                <input
                  type="number"
                  step="0.0001"
                  min="0"
                  value={itemForm.criticalStockLevel}
                  onChange={(e) => setItemForm({ ...itemForm, criticalStockLevel: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Üretici</label>
                <input
                  value={itemForm.manufacturer}
                  onChange={(e) => setItemForm({ ...itemForm, manufacturer: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Tedarikçi</label>
                <input
                  value={itemForm.supplier}
                  onChange={(e) => setItemForm({ ...itemForm, supplier: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Katalog / Ürün No</label>
                <input
                  value={itemForm.catalogNumber}
                  onChange={(e) => setItemForm({ ...itemForm, catalogNumber: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>CAS Numarası</label>
                <input
                  value={itemForm.casNumber}
                  onChange={(e) => setItemForm({ ...itemForm, casNumber: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Molekül Formülü</label>
                <input
                  value={itemForm.molecularFormula}
                  onChange={(e) => setItemForm({ ...itemForm, molecularFormula: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Molekül Ağırlığı</label>
                <input
                  value={itemForm.molecularWeight}
                  onChange={(e) => setItemForm({ ...itemForm, molecularWeight: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Saflık / Konsantrasyon</label>
                <input
                  value={itemForm.purityOrConcentration}
                  onChange={(e) =>
                    setItemForm({ ...itemForm, purityOrConcentration: e.target.value })
                  }
                />
              </div>
              <div className="field-group">
                <label>Depolama Koşulları</label>
                <input
                  value={itemForm.storageConditions}
                  onChange={(e) => setItemForm({ ...itemForm, storageConditions: e.target.value })}
                />
              </div>
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Tehlike ve Güvenlik Bilgileri</label>
                <textarea
                  rows={2}
                  value={itemForm.hazardInfo}
                  onChange={(e) => setItemForm({ ...itemForm, hazardInfo: e.target.value })}
                />
              </div>
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Açıklama</label>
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
          title="Yeni Lot / Parti Kaydı"
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setLotModalOpen(false)}
              >
                İptal
              </button>
              <button type="submit" form="inv-lot-form" className="btn-primary">
                Lotu Kaydet
              </button>
            </>
          }
        >
            <form id="inv-lot-form" onSubmit={(e) => void handleSaveLot(e)} className="form-grid">
              <div className="field-group">
                <label>Stok Kalemi *</label>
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
                  <option value="">Seçiniz...</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.itemCode} — {it.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>Lot / Parti Numarası *</label>
                <input
                  required
                  value={lotForm.lotNumber}
                  onChange={(e) => setLotForm({ ...lotForm, lotNumber: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>İlk Miktar *</label>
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
                <label>Ölçü Birimi *</label>
                <input
                  required
                  value={lotForm.unit}
                  onChange={(e) => setLotForm({ ...lotForm, unit: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Son Kullanma Tarihi</label>
                <input
                  type="date"
                  value={lotForm.expirationDate}
                  onChange={(e) => setLotForm({ ...lotForm, expirationDate: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Teslim Alma Tarihi</label>
                <input
                  type="date"
                  value={lotForm.receivedDate}
                  onChange={(e) => setLotForm({ ...lotForm, receivedDate: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Depolama Konumu</label>
                <select
                  value={lotForm.storageLocationId}
                  onChange={(e) => setLotForm({ ...lotForm, storageLocationId: e.target.value })}
                >
                  <option value="">Seçilmedi</option>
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
                <label>Belge / COA Referansı</label>
                <input
                  value={lotForm.documentReference}
                  onChange={(e) => setLotForm({ ...lotForm, documentReference: e.target.value })}
                />
              </div>
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Notlar</label>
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
          title="Stok Hareketi Kaydet"
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setMovementModalOpen(false)}
              >
                İptal
              </button>
              <button type="submit" form="inv-movement-form" className="btn-primary">
                Hareketi Kaydet
              </button>
            </>
          }
        >
            <form id="inv-movement-form" onSubmit={(e) => void handleSaveMovement(e)} className="form-grid">
              <div className="field-group">
                <label>Stok Kalemi *</label>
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
                <label>Lot Seçimi *</label>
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
                  <option value="">Lot seçiniz...</option>
                  {(movementModalItem?.lots ?? []).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.lotNumber} (Mevcut: {l.currentQuantity} {l.unit}, {LOT_STATUS_LABELS[l.status]})
                    </option>
                  ))}
                </select>
              </div>

              {selectedLotInMovement ? (
                <div className="alert-banner alert-info" style={{ gridColumn: '1 / -1' }}>
                  İşlem Öncesi Güncel Lot Miktarı:{' '}
                  <strong>
                    {selectedLotInMovement.currentQuantity} {selectedLotInMovement.unit}
                  </strong>
                  {selectedLotInMovement.expirationDate
                    ? ` · SKT: ${formatDate(selectedLotInMovement.expirationDate)}`
                    : ''}
                </div>
              ) : null}

              <div className="field-group">
                <label>Hareket Türü *</label>
                <select
                  value={movementForm.movementType}
                  onChange={(e) =>
                    setMovementForm({
                      ...movementForm,
                      movementType: e.target.value as StockMovementType,
                    })
                  }
                >
                  <option value="experiment_use">Deney İçin Kullanım (-)</option>
                  <option value="eln_use">ELN Kaydıyla Kullanım (-)</option>
                  <option value="lab_use">Laboratuvar İçi Kullanım (-)</option>
                  <option value="purchase_receipt">Satın Alma Girişi (+)</option>
                  <option value="return_in">İade (+)</option>
                  <option value="loss_waste">Fire / Kayıp (-)</option>
                  <option value="disposal">İmha (-)</option>
                  <option value="count_adjustment">Sayım Düzeltmesi (+/-)</option>
                </select>
              </div>

              {movementForm.movementType === 'count_adjustment' ? (
                <div className="field-group">
                  <label>Düzeltme Yönü</label>
                  <select
                    value={movementForm.direction}
                    onChange={(e) =>
                      setMovementForm({
                        ...movementForm,
                        direction: Number(e.target.value) === 1 ? 1 : -1,
                      })
                    }
                  >
                    <option value={1}>Artış (+)</option>
                    <option value={-1}>Azalış (-)</option>
                  </select>
                </div>
              ) : null}

              <div className="field-group">
                <label>Miktar *</label>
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
                <label>Birim *</label>
                <input
                  required
                  value={movementForm.unit}
                  onChange={(e) => setMovementForm({ ...movementForm, unit: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>İlgili Proje</label>
                <select
                  value={movementForm.projectId}
                  onChange={(e) => setMovementForm({ ...movementForm, projectId: e.target.value })}
                >
                  <option value="">Seçilmedi</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>İlişkili Deney</label>
                <select
                  value={movementForm.experimentId}
                  onChange={(e) =>
                    setMovementForm({ ...movementForm, experimentId: e.target.value })
                  }
                >
                  <option value="">Seçilmedi</option>
                  {experiments.map((exp) => (
                    <option key={exp.id} value={exp.id}>
                      {exp.experimentCode} — {exp.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>İlişkili ELN Kaydı</label>
                <select
                  value={movementForm.elnEntryId}
                  onChange={(e) => setMovementForm({ ...movementForm, elnEntryId: e.target.value })}
                >
                  <option value="">Seçilmedi</option>
                  {elnEntries.map((eln) => (
                    <option key={eln.id} value={eln.id}>
                      {eln.entryCode} — {eln.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Açıklama</label>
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
          title="Lot Depolama Konumunu Değiştir"
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setMoveModalLotId(null)}
              >
                İptal
              </button>
              <button type="submit" form="inv-move-lot-form" className="btn-primary">
                Konumu Güncelle
              </button>
            </>
          }
        >
            <form id="inv-move-lot-form" onSubmit={(e) => void handleMoveLot(e)} className="form-grid">
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Hedef Konum</label>
                <select
                  value={moveToLocationId}
                  onChange={(e) => setMoveToLocationId(e.target.value)}
                >
                  <option value="">Konumsuz</option>
                  {locations
                    .filter((l) => l.isActive)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.locationCode} — {l.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Taşıma Gerekçesi</label>
                <input
                  value={moveReason}
                  onChange={(e) => setMoveReason(e.target.value)}
                  placeholder="Örn: Soğuk zincir transferi"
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
          title="Yeni Depolama Konumu"
          footer={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setLocationModalOpen(false)}
              >
                İptal
              </button>
              <button type="submit" form="inv-location-form" className="btn-primary">
                Konumu Kaydet
              </button>
            </>
          }
        >
            <form id="inv-location-form" onSubmit={(e) => void handleSaveLocation(e)} className="form-grid">
              <div className="field-group">
                <label>Konum Kodu *</label>
                <input
                  required
                  value={locationForm.locationCode}
                  onChange={(e) =>
                    setLocationForm({ ...locationForm, locationCode: e.target.value })
                  }
                />
              </div>
              <div className="field-group">
                <label>Konum Adı *</label>
                <input
                  required
                  value={locationForm.name}
                  onChange={(e) => setLocationForm({ ...locationForm, name: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label>Konum Türü *</label>
                <select
                  value={locationForm.locationType}
                  onChange={(e) =>
                    setLocationForm({
                      ...locationForm,
                      locationType: e.target.value as StorageLocationType,
                    })
                  }
                >
                  {(Object.keys(LOCATION_TYPE_LABELS) as StorageLocationType[]).map((t) => (
                    <option key={t} value={t}>
                      {LOCATION_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label>Üst Konum</label>
                <select
                  value={locationForm.parentLocationId}
                  onChange={(e) =>
                    setLocationForm({ ...locationForm, parentLocationId: e.target.value })
                  }
                >
                  <option value="">Ana Konum (Yok)</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.locationCode} — {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Sıcaklık / Koşul</label>
                <input
                  value={locationForm.temperatureCondition}
                  onChange={(e) =>
                    setLocationForm({ ...locationForm, temperatureCondition: e.target.value })
                  }
                  placeholder="-20 °C, 4 °C, Oda Sıcaklığı..."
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
              <h3>Stok Hareketi Ters Kaydı</h3>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setReversalTarget(null)}
              >
                İptal
              </button>
            </div>
            <p className="muted">
              <code>{reversalTarget.itemCode}</code> ({reversalTarget.lotNumber}) —{' '}
              {reversalTarget.direction === 1 ? '+' : '-'}
              {reversalTarget.quantity} {reversalTarget.unit} hareketini terslemek için gerekçe
              girin.
            </p>
            <form onSubmit={(e) => void handleReverseMovement(e)} className="form-grid">
              <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                <label>Ters Kayıt Gerekçesi *</label>
                <textarea
                  required
                  rows={2}
                  value={reversalReason}
                  onChange={(e) => setReversalReason(e.target.value)}
                />
              </div>
              <div className="action-row" style={{ gridColumn: '1 / -1' }}>
                <button type="submit" className="btn-primary">
                  Ters Kayıt Oluştur
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </section>
  );
}

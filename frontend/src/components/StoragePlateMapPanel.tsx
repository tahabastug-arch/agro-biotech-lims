import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import {
  assignStorageSlotApi,
  createStorageContainerApi,
  deleteStorageContainerApi,
  fetchSamples,
  getStorageContainerDetailApi,
  listInventoryItemsApi,
  listStorageContainersApi,
  moveStorageSlotApi,
  removeStorageSlotApi,
  updateStorageContainerApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  SampleItem,
  StorageContainerDetail,
  StorageContainerSummary,
  StorageContainerType,
  StorageLabelScheme,
  StorageLocationItem,
  StorageOccupancyOverview,
  StorageSlotAssignmentItem,
  StorageSlotTargetType,
} from '../types/api.js';
import { LabelPrintDrawer } from './LabelPrintDrawer.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { AnimatedNumber } from './ui/AnimatedNumber.js';
import { Drawer } from './ui/Drawer.js';

interface StoragePlateMapPanelProps {
  activeLab: ActiveLabContext;
  locations: StorageLocationItem[];
  canWrite: boolean;
}

const CONTAINER_TYPE_KEYS: Record<StorageContainerType, TranslationKey> = {
  plate_96: 'plateMap.containerType.plate_96',
  plate_384: 'plateMap.containerType.plate_384',
  cryo_box_81: 'plateMap.containerType.cryo_box_81',
  cryo_box_100: 'plateMap.containerType.cryo_box_100',
  rack_grid: 'plateMap.containerType.rack_grid',
  custom: 'plateMap.containerType.custom',
};

const CONTAINER_PRESET_DIMENSIONS: Record<
  StorageContainerType,
  { rows: number; cols: number } | null
> = {
  plate_96: { rows: 8, cols: 12 },
  plate_384: { rows: 16, cols: 24 },
  cryo_box_81: { rows: 9, cols: 9 },
  cryo_box_100: { rows: 10, cols: 10 },
  rack_grid: { rows: 4, cols: 6 },
  custom: null,
};

const TARGET_TYPE_KEYS: Record<StorageSlotTargetType, TranslationKey> = {
  sample: 'plateMap.targetType.sample',
  inventory_lot: 'plateMap.targetType.inventory_lot',
  plant_material_storage: 'plateMap.targetType.plant_material_storage',
};

function rowIndexToAlpha(rowIndex: number): string {
  let n = rowIndex;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

function formatSlotCoord(
  rowIndex: number,
  colIndex: number,
  cols: number,
  scheme: StorageLabelScheme
): string {
  if (scheme === 'numeric') {
    return String((rowIndex - 1) * cols + colIndex);
  }
  return `${rowIndexToAlpha(rowIndex)}${colIndex}`;
}

export const StoragePlateMapPanel: React.FC<StoragePlateMapPanelProps> = ({
  activeLab,
  locations,
  canWrite,
}) => {
  const { t } = useI18n();
  const isLabAdmin = activeLab.role === 'lab_admin';
  const [editOpen, setEditOpen] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editForm, setEditForm] = useState({
    name: '',
    locationId: '',
    description: '',
    isActive: true,
  });
  const [deleteContainerOpen, setDeleteContainerOpen] = useState(false);
  const [containers, setContainers] = useState<StorageContainerSummary[]>([]);
  const [occupancy, setOccupancy] = useState<StorageOccupancyOverview | null>(null);
  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null);
  const [detail, setDetail] = useState<StorageContainerDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Filters
  const [locationFilter, setLocationFilter] = useState('');
  const [wellSearch, setWellSearch] = useState('');

  // Selected slot coordinate
  const [selectedCoord, setSelectedCoord] = useState<{
    rowIndex: number;
    colIndex: number;
  } | null>(null);

  // Move mode state
  const [movingAssignment, setMovingAssignment] =
    useState<StorageSlotAssignmentItem | null>(null);
  const [moveTargetContainerId, setMoveTargetContainerId] = useState<string>('');
  const [moveTargetRow, setMoveTargetRow] = useState<string>('1');
  const [moveTargetCol, setMoveTargetCol] = useState<string>('1');

  // Assign form state
  const [assignTargetType, setAssignTargetType] =
    useState<StorageSlotTargetType>('sample');
  const [assignTargetId, setAssignTargetId] = useState('');
  const [assignLabel, setAssignLabel] = useState('');
  const [assignNotes, setAssignNotes] = useState('');
  const [assignSubmitting, setAssignSubmitting] = useState(false);

  // Reference candidates for placement
  const [sampleOptions, setSampleOptions] = useState<SampleItem[]>([]);
  const [inventorySummaryCount, setInventorySummaryCount] = useState(0);

  // Create container drawer
  const [createOpen, setCreateOpen] = useState(false);
  const [labelDrawerOpen, setLabelDrawerOpen] = useState(false);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createForm, setCreateForm] = useState({
    code: '',
    name: '',
    containerType: 'plate_96' as StorageContainerType,
    locationId: '',
    rows: '8',
    cols: '12',
    labelScheme: 'alpha_numeric' as StorageLabelScheme,
    description: '',
  });

  const loadContainers = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await listStorageContainersApi({
        locationId: locationFilter || undefined,
      });
      setContainers(res.items);
      setOccupancy(res.occupancySummary);
      setSelectedContainerId((prev) => {
        if (prev && res.items.some((c) => c.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : t('plateMap.error.loadContainers')
      );
    } finally {
      setLoading(false);
    }
  }, [locationFilter, t]);

  const loadContainerDetail = useCallback(async (containerId: string) => {
    setDetailLoading(true);
    setErrorMsg(null);
    try {
      const res = await getStorageContainerDetailApi(containerId);
      setDetail(res.container);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : t('plateMap.error.loadDetail')
      );
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadContainers();
  }, [activeLab.id, loadContainers]);

  useEffect(() => {
    if (selectedContainerId) {
      void loadContainerDetail(selectedContainerId);
      setSelectedCoord(null);
      setMovingAssignment(null);
    } else {
      setDetail(null);
    }
  }, [selectedContainerId, loadContainerDetail]);

  useEffect(() => {
    if (!canWrite) return;
    void fetchSamples({ pageSize: 100 })
      .then((res) => setSampleOptions(res.items.filter((s) => s.status !== 'archived')))
      .catch(() => setSampleOptions([]));
    void listInventoryItemsApi({ pageSize: 20 })
      .then((res) => setInventorySummaryCount(res.items.length))
      .catch(() => setInventorySummaryCount(0));
  }, [activeLab.id, canWrite]);

  const slotByCoord = useMemo(() => {
    const map = new Map<string, StorageSlotAssignmentItem>();
    for (const slot of detail?.slots ?? []) {
      map.set(`${slot.rowIndex}:${slot.colIndex}`, slot);
    }
    return map;
  }, [detail]);

  const selectedSlot = useMemo(() => {
    if (!selectedCoord) return null;
    return slotByCoord.get(`${selectedCoord.rowIndex}:${selectedCoord.colIndex}`) ?? null;
  }, [selectedCoord, slotByCoord]);

  const handleContainerTypeChange = (nextType: StorageContainerType) => {
    const preset = CONTAINER_PRESET_DIMENSIONS[nextType];
    setCreateForm((prev) => ({
      ...prev,
      containerType: nextType,
      rows: preset ? String(preset.rows) : prev.rows,
      cols: preset ? String(preset.cols) : prev.cols,
    }));
  };

  const handleCreateContainer = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await createStorageContainerApi({
        code: createForm.code.trim(),
        name: createForm.name.trim(),
        containerType: createForm.containerType,
        locationId: createForm.locationId || null,
        rows: Number(createForm.rows),
        cols: Number(createForm.cols),
        labelScheme: createForm.labelScheme,
        description: createForm.description.trim() || null,
      });
      setCreateOpen(false);
      setCreateForm({
        code: '',
        name: '',
        containerType: 'plate_96',
        locationId: '',
        rows: '8',
        cols: '12',
        labelScheme: 'alpha_numeric',
        description: '',
      });
      setSuccessMsg(
        t('plateMap.success.containerCreated', { code: res.container.code })
      );
      await loadContainers();
      setSelectedContainerId(res.container.id);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : t('plateMap.error.createContainer')
      );
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleWellClick = async (rowIndex: number, colIndex: number) => {
    if (!detail) return;
    const existing = slotByCoord.get(`${rowIndex}:${colIndex}`);

    // If user is in interactive click-to-move mode and clicked an empty well, move immediately!
    if (movingAssignment && !existing && canWrite) {
      setAssignSubmitting(true);
      setErrorMsg(null);
      setSuccessMsg(null);
      try {
        const moved = await moveStorageSlotApi(detail.id, movingAssignment.id, {
          targetContainerId: detail.id,
          toRowIndex: rowIndex,
          toColIndex: colIndex,
        });
        setMovingAssignment(null);
        setSelectedCoord({ rowIndex, colIndex });
        setSuccessMsg(
          t('plateMap.success.slotMovedSameContainer', {
            from: moved.previousAssignment.slotLabel,
            to: moved.newAssignment.slotLabel,
          })
        );
        await Promise.all([loadContainerDetail(detail.id), loadContainers()]);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : t('plateMap.error.moveSlot'));
      } finally {
        setAssignSubmitting(false);
      }
      return;
    }

    setSelectedCoord({ rowIndex, colIndex });
    setAssignLabel('');
    setAssignNotes('');
    if (existing) {
      setMoveTargetContainerId(detail.id);
      setMoveTargetRow(String(rowIndex));
      setMoveTargetCol(String(colIndex));
    }
  };

  const handleAssignSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !selectedCoord || !assignTargetId.trim()) return;
    setAssignSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await assignStorageSlotApi(detail.id, {
        rowIndex: selectedCoord.rowIndex,
        colIndex: selectedCoord.colIndex,
        targetType: assignTargetType,
        targetId: assignTargetId.trim(),
        label: assignLabel.trim() || null,
        notes: assignNotes.trim() || null,
      });
      setSuccessMsg(
        t('plateMap.success.slotAssigned', {
          slotLabel: res.slot.slotLabel,
          target: res.slot.targetCode ?? res.slot.targetId,
        })
      );
      setAssignTargetId('');
      setAssignLabel('');
      setAssignNotes('');
      await Promise.all([loadContainerDetail(detail.id), loadContainers()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('plateMap.error.assignSlot'));
    } finally {
      setAssignSubmitting(false);
    }
  };

  const handleManualMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !selectedSlot) return;
    setAssignSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const moved = await moveStorageSlotApi(detail.id, selectedSlot.id, {
        targetContainerId: moveTargetContainerId || detail.id,
        toRowIndex: Number(moveTargetRow),
        toColIndex: Number(moveTargetCol),
      });
      setMovingAssignment(null);
      setSuccessMsg(
        t('plateMap.success.slotMovedCrossContainer', {
          from: moved.previousAssignment.slotLabel,
          containerCode: moved.newAssignment.containerCode,
          to: moved.newAssignment.slotLabel,
        })
      );
      await Promise.all([loadContainerDetail(detail.id), loadContainers()]);
      if (moved.newAssignment.containerId === detail.id) {
        setSelectedCoord({
          rowIndex: moved.newAssignment.rowIndex,
          colIndex: moved.newAssignment.colIndex,
        });
      } else {
        setSelectedCoord(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('plateMap.error.moveSlot'));
    } finally {
      setAssignSubmitting(false);
    }
  };

  const handleRemoveSlot = async (slot: StorageSlotAssignmentItem) => {
    if (!detail) return;
    setAssignSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await removeStorageSlotApi(detail.id, slot.id);
      setMovingAssignment(null);
      setSuccessMsg(t('plateMap.success.slotRemoved', { slotLabel: slot.slotLabel }));
      await Promise.all([loadContainerDetail(detail.id), loadContainers()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('plateMap.error.removeSlot'));
    } finally {
      setAssignSubmitting(false);
    }
  };

  const normalizedSearch = wellSearch.trim().toLowerCase();
  const isPlateRound =
    detail?.containerType === 'plate_96' || detail?.containerType === 'plate_384';
  const isCompactGrid = (detail?.cols ?? 0) > 12 || (detail?.rows ?? 0) > 12;

  return (
    <div className="plate-map-root" data-testid="storage-plate-map-panel">
      {/* KPI Doluluk Özeti */}
      {occupancy && (() => {
        const rateParts = t('plateMap.kpi.rateFormat', { rate: '__N__' }).split('__N__');
        return (
        <div className="plate-occupancy-grid">
          <div className="plate-occupancy-card">
            <span className="metric-label">{t('plateMap.kpi.activeContainers')}</span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber value={occupancy.activeContainers} /> / <AnimatedNumber value={occupancy.totalContainers} />
            </strong>
          </div>
          <div className="plate-occupancy-card">
            <span className="metric-label">{t('plateMap.kpi.occupiedSlots')}</span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber value={occupancy.occupiedSlots} />
            </strong>
          </div>
          <div className="plate-occupancy-card">
            <span className="metric-label">{t('plateMap.kpi.availableSlots')}</span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber value={occupancy.availableSlots} />
            </strong>
          </div>
          <div className="plate-occupancy-card">
            <span className="metric-label">{t('plateMap.kpi.occupancyRate')}</span>
            <strong className="metric-value tabular-nums">
              <AnimatedNumber
                value={occupancy.occupancyRate}
                prefix={rateParts[0] || undefined}
                suffix={rateParts[1] || undefined}
              />
            </strong>
            <div className="plate-occupancy-bar" aria-hidden="true">
              <div
                className="plate-occupancy-bar-fill"
                style={{ width: `${Math.min(100, occupancy.occupancyRate)}%` }}
              />
            </div>
          </div>
        </div>
        );
      })()}

      {errorMsg && (
        <div className="error-banner" role="alert">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="success-banner" role="status">
          <span>{successMsg}</span>
          <button
            type="button"
            className="banner-close-btn"
            aria-label={t('plateMap.dismissNotification')}
            onClick={() => setSuccessMsg(null)}
          >
            ✕
          </button>
        </div>
      )}

      <div className="plate-map-workspace">
        {/* Sol: Konteyner Listesi */}
        <aside className="plate-container-sidebar">
          <div className="plate-slot-inspector-header">
            <strong>{t('plateMap.sidebar.title', { count: containers.length })}</strong>
            <div className="plate-sidebar-actions">
              <button
                type="button"
                className="secondary-btn small-btn"
                data-testid="containers-label-print-btn"
                disabled={containers.length === 0}
                onClick={() => setLabelDrawerOpen(true)}
              >
                {t('plateMap.sidebar.printLabels')}
              </button>
              {canWrite && (
                <button
                  type="button"
                  className="primary-btn small-btn"
                  onClick={() => setCreateOpen(true)}
                  data-testid="open-create-container-btn"
                >
                  {t('plateMap.sidebar.newContainer')}
                </button>
              )}
            </div>
          </div>

          <select
            aria-label={t('plateMap.sidebar.filterByLocationAria')}
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
          >
            <option value="">{t('plateMap.sidebar.allLocations')}</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.locationCode} — {loc.name}
              </option>
            ))}
          </select>

          {loading ? (
            <p className="muted-text">{t('plateMap.sidebar.loading')}</p>
          ) : containers.length === 0 ? (
            <p className="muted-text">
              {t('plateMap.sidebar.empty')}
            </p>
          ) : (
            <div className="plate-container-list">
              {containers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`plate-container-item ${
                    selectedContainerId === c.id ? 'active' : ''
                  }`}
                  onClick={() => setSelectedContainerId(c.id)}
                  data-testid={`container-item-${c.code}`}
                >
                  <div className="plate-container-item-top">
                    <code className="mono-code">{c.code}</code>
                    <span className="badge badge-neutral tabular-nums">
                      {t('plateMap.sidebar.occupancyBadge', {
                        occupied: c.occupiedSlots,
                        total: c.totalSlots,
                        rate: c.occupancyRate,
                      })}
                    </span>
                  </div>
                  <strong>{c.name}</strong>
                  <span className="sample-submeta">
                    {t(CONTAINER_TYPE_KEYS[c.containerType])}
                    {c.locationName ? ` • ${c.locationName}` : ''}
                  </span>
                  <div className="plate-occupancy-bar" aria-hidden="true">
                    <div
                      className="plate-occupancy-bar-fill"
                      style={{ width: `${Math.min(100, c.occupancyRate)}%` }}
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* Sağ: Etkileşimli Plaka / Kutu Izgarası */}
        <section className="plate-board-surface">
          {detailLoading ? (
            <p className="muted-text">{t('plateMap.board.loading')}</p>
          ) : !detail ? (
            <div className="eln-doc-placeholder">
              <p className="muted-text">
                {t('plateMap.board.emptySelect')}
              </p>
            </div>
          ) : (
            <>
              <div className="plate-board-header">
                <div>
                  <div className="plate-board-badges">
                    <code className="mono-code">{detail.code}</code>
                    <span className="badge badge-neutral">
                      {t(CONTAINER_TYPE_KEYS[detail.containerType])}
                    </span>
                    <span className="badge badge-success tabular-nums">
                      {t('plateMap.board.occupancyBadge', {
                        occupied: detail.occupiedSlots,
                        total: detail.totalSlots,
                        rate: detail.occupancyRate,
                      })}
                    </span>
                  </div>
                  <h4 className="plate-board-title">{detail.name}</h4>
                  <p className="sample-submeta plate-board-meta tabular-nums">
                    {t('plateMap.board.metaLine', {
                      location: detail.locationName
                        ? `${detail.locationCode} — ${detail.locationName}`
                        : t('plateMap.board.locationNotSpecified'),
                      rows: detail.rows,
                      cols: detail.cols,
                      scheme:
                        detail.labelScheme === 'alpha_numeric'
                          ? t('plateMap.board.labelSchemeAlphaNumeric')
                          : t('plateMap.board.labelSchemeNumeric'),
                    })}
                  </p>
                </div>

                <div className="plate-board-search">
                  <input
                    type="search"
                    className="ui-input"
                    aria-label={t('plateMap.board.searchAria')}
                    placeholder={t('plateMap.board.searchPlaceholder')}
                    value={wellSearch}
                    onChange={(e) => setWellSearch(e.target.value)}
                  />
                  {isLabAdmin && (
                    <>
                      <button
                        type="button"
                        className="secondary-btn"
                        data-testid="storage-container-edit-btn"
                        onClick={() => {
                          setEditForm({
                            name: detail.name,
                            locationId: detail.locationId ?? '',
                            description: detail.description ?? '',
                            isActive: detail.isActive,
                          });
                          setEditOpen(true);
                        }}
                      >
                        {t('adminCrud.actions.edit')}
                      </button>
                      <button
                        type="button"
                        className="ui-btn-danger"
                        data-testid="storage-container-delete-btn"
                        onClick={() => setDeleteContainerOpen(true)}
                      >
                        {t('adminCrud.actions.delete')}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="plate-legend-row">
                <span className="plate-legend-chip">
                  <span className="plate-legend-dot empty" /> {t('plateMap.legend.empty')}
                </span>
                <span className="plate-legend-chip">
                  <span className="plate-legend-dot sample" /> {t('plateMap.legend.sample')}
                </span>
                <span className="plate-legend-chip">
                  <span className="plate-legend-dot inventory_lot" /> {t('plateMap.legend.inventoryLot')}
                </span>
                <span className="plate-legend-chip">
                  <span className="plate-legend-dot plant_material_storage" /> {t('plateMap.legend.plantMaterial')}
                </span>
              </div>

              {movingAssignment && (
                <div className="plate-move-banner" role="status">
                  <span>
                    <strong>{t('plateMap.moveBanner.title')}</strong>{' '}
                    <code>{movingAssignment.slotLabel}</code>{' '}
                    {t('plateMap.moveBanner.instruction', {
                      target: movingAssignment.targetCode ?? movingAssignment.targetId,
                    })}
                  </span>
                  <button
                    type="button"
                    className="secondary-btn small-btn"
                    onClick={() => setMovingAssignment(null)}
                  >
                    {t('plateMap.moveBanner.cancel')}
                  </button>
                </div>
              )}

              {/* Grid / 96-Well Matrix */}
              <div className="plate-grid-scroll">
                <div
                  className="plate-grid-table"
                  data-testid="plate-map-grid"
                  style={{
                    gridTemplateColumns: `28px repeat(${detail.cols}, auto)`,
                  }}
                >
                  {/* Top-left corner */}
                  <div className="plate-axis-label" />
                  {/* Column headers */}
                  {Array.from({ length: detail.cols }, (_, ci) => (
                    <div key={`col-${ci + 1}`} className="plate-axis-label">
                      {ci + 1}
                    </div>
                  ))}

                  {/* Rows */}
                  {Array.from({ length: detail.rows }, (_, ri) => {
                    const rowIndex = ri + 1;
                    const rowLabel =
                      detail.labelScheme === 'alpha_numeric'
                        ? rowIndexToAlpha(rowIndex)
                        : String(rowIndex);

                    return (
                      <React.Fragment key={`row-${rowIndex}`}>
                        <div className="plate-axis-label">{rowLabel}</div>
                        {Array.from({ length: detail.cols }, (_, ci) => {
                          const colIndex = ci + 1;
                          const slot = slotByCoord.get(`${rowIndex}:${colIndex}`);
                          const coordLabel = formatSlotCoord(
                            rowIndex,
                            colIndex,
                            detail.cols,
                            detail.labelScheme
                          );
                          const isSelected =
                            selectedCoord?.rowIndex === rowIndex &&
                            selectedCoord?.colIndex === colIndex;
                          const isMoveCandidate = Boolean(movingAssignment && !slot);
                          const isSearchHit =
                            Boolean(normalizedSearch) &&
                            Boolean(
                              slot &&
                                (coordLabel.toLowerCase().includes(normalizedSearch) ||
                                  (slot.targetCode ?? '')
                                    .toLowerCase()
                                    .includes(normalizedSearch) ||
                                  (slot.targetName ?? '')
                                    .toLowerCase()
                                    .includes(normalizedSearch) ||
                                  (slot.label ?? '')
                                    .toLowerCase()
                                    .includes(normalizedSearch))
                            );

                          const cellClasses = [
                            'storage-well-cell',
                            isPlateRound ? 'is-round' : '',
                            isCompactGrid ? 'is-compact' : '',
                            slot ? `occupied target-${slot.targetType}` : '',
                            isSelected ? 'selected' : '',
                            isMoveCandidate ? 'move-candidate' : '',
                            isSearchHit ? 'search-hit' : '',
                          ]
                            .filter(Boolean)
                            .join(' ');

                          const tooltip = slot
                            ? `${coordLabel} — ${slot.targetCode ?? slot.targetId}${
                                slot.targetName ? ` (${slot.targetName})` : ''
                              }`
                            : t('plateMap.well.emptyTooltip', { coord: coordLabel });

                          return (
                            <button
                              key={`${rowIndex}-${colIndex}`}
                              type="button"
                              className={cellClasses}
                              title={tooltip}
                              aria-label={tooltip}
                              data-testid={`well-${coordLabel}`}
                              onClick={() => void handleWellClick(rowIndex, colIndex)}
                            >
                              <span>{coordLabel}</span>
                              {slot && !isCompactGrid && (
                                <span className="storage-well-code">
                                  {slot.label || slot.targetCode || '●'}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>

              {/* Seçili Göz Denetleyici / Yerleştir-Taşı-Boşalt Paneli */}
              {selectedCoord && (
                <div className="plate-slot-inspector" data-testid="plate-slot-inspector">
                  <div className="plate-slot-inspector-header">
                    <div>
                      <strong>
                        {t('plateMap.inspector.selectedWell')}{' '}
                        <code>
                          {formatSlotCoord(
                            selectedCoord.rowIndex,
                            selectedCoord.colIndex,
                            detail.cols,
                            detail.labelScheme
                          )}
                        </code>
                      </strong>{' '}
                      <span className="sample-submeta">
                        {t('plateMap.inspector.rowCol', {
                          row: selectedCoord.rowIndex,
                          col: selectedCoord.colIndex,
                        })}
                      </span>
                    </div>
                    <span
                      className={`badge ${
                        selectedSlot ? 'badge-success' : 'badge-neutral'
                      }`}
                    >
                      {selectedSlot
                        ? t('plateMap.inspector.statusOccupied')
                        : t('plateMap.inspector.statusEmpty')}
                    </span>
                  </div>

                  {selectedSlot ? (
                    <>
                      <dl className="sample-detail-grid">
                        <div>
                          <dt>{t('plateMap.inspector.targetType')}</dt>
                          <dd>{t(TARGET_TYPE_KEYS[selectedSlot.targetType])}</dd>
                        </div>
                        <div>
                          <dt>{t('plateMap.inspector.codeLabel')}</dt>
                          <dd>
                            <code>{selectedSlot.targetCode ?? selectedSlot.targetId}</code>
                            {selectedSlot.label ? ` (${selectedSlot.label})` : ''}
                          </dd>
                        </div>
                        <div>
                          <dt>{t('plateMap.inspector.name')}</dt>
                          <dd>{selectedSlot.targetName ?? '—'}</dd>
                        </div>
                        <div>
                          <dt>{t('plateMap.inspector.assignedBy')}</dt>
                          <dd>{selectedSlot.assignedByName}</dd>
                        </div>
                      </dl>

                      {canWrite && (
                        <div className="plate-inspector-actions-stack">
                          <div className="plate-inspector-actions">
                            <button
                              type="button"
                              className="secondary-btn"
                              disabled={assignSubmitting}
                              onClick={() => setMovingAssignment(selectedSlot)}
                              data-testid="slot-start-move-btn"
                            >
                              {t('plateMap.inspector.startMoveBtn')}
                            </button>
                            <button
                              type="button"
                              className="danger-btn"
                              disabled={assignSubmitting}
                              onClick={() => void handleRemoveSlot(selectedSlot)}
                              data-testid="slot-remove-btn"
                            >
                              {t('plateMap.inspector.removeBtn')}
                            </button>
                          </div>

                          {/* Farklı konteynere veya koordinata taşıma */}
                          <form
                            onSubmit={handleManualMove}
                            className="plate-move-form"
                          >
                            <label className="form-field">
                              <span>{t('plateMap.inspector.targetContainer')}</span>
                              <select
                                value={moveTargetContainerId}
                                onChange={(e) => setMoveTargetContainerId(e.target.value)}
                              >
                                {containers
                                  .filter((c) => c.isActive)
                                  .map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.code} — {c.name}
                                    </option>
                                  ))}
                              </select>
                            </label>
                            <label className="form-field">
                              <span>{t('plateMap.inspector.targetRow')}</span>
                              <input
                                type="number"
                                min={1}
                                max={32}
                                value={moveTargetRow}
                                onChange={(e) => setMoveTargetRow(e.target.value)}
                              />
                            </label>
                            <label className="form-field">
                              <span>{t('plateMap.inspector.targetCol')}</span>
                              <input
                                type="number"
                                min={1}
                                max={32}
                                value={moveTargetCol}
                                onChange={(e) => setMoveTargetCol(e.target.value)}
                              />
                            </label>
                            <button
                              type="submit"
                              className="secondary-btn"
                              disabled={assignSubmitting}
                            >
                              {t('plateMap.inspector.moveToCoordBtn')}
                            </button>
                          </form>
                        </div>
                      )}
                    </>
                  ) : canWrite ? (
                    <form onSubmit={handleAssignSlot} className="drawer-form-stack">
                      <div className="form-grid-2">
                        <label className="form-field">
                          <span>{t('plateMap.assign.targetTypeLabel')}</span>
                          <select
                            aria-label={t('plateMap.assign.targetTypeLabel')}
                            value={assignTargetType}
                            onChange={(e) => {
                              setAssignTargetType(
                                e.target.value as StorageSlotTargetType
                              );
                              setAssignTargetId('');
                            }}
                          >
                            <option value="sample">
                              {t('plateMap.assign.sampleOption', { count: sampleOptions.length })}
                            </option>
                            <option value="inventory_lot">
                              {t('plateMap.assign.inventoryLotOption', {
                                count: inventorySummaryCount,
                              })}
                            </option>
                            <option value="plant_material_storage">
                              {t('plateMap.assign.plantMaterialOption')}
                            </option>
                          </select>
                        </label>

                        {assignTargetType === 'sample' ? (
                          <label className="form-field">
                            <span>{t('plateMap.assign.selectSampleLabel')}</span>
                            <select
                              aria-label={t('plateMap.assign.selectSampleAria')}
                              value={assignTargetId}
                              onChange={(e) => setAssignTargetId(e.target.value)}
                              required
                            >
                              <option value="">{t('plateMap.assign.selectSamplePlaceholder')}</option>
                              {sampleOptions.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.sampleCode} — {s.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : (
                          <label className="form-field">
                            <span>{t('plateMap.assign.targetUuidLabel')}</span>
                            <input
                              type="text"
                              value={assignTargetId}
                              onChange={(e) => setAssignTargetId(e.target.value)}
                              placeholder={t('plateMap.assign.targetUuidPlaceholder')}
                              required
                            />
                          </label>
                        )}
                      </div>

                      <div className="form-grid-2">
                        <label className="form-field">
                          <span>{t('plateMap.assign.shortLabel')}</span>
                          <input
                            type="text"
                            maxLength={120}
                            value={assignLabel}
                            onChange={(e) => setAssignLabel(e.target.value)}
                            placeholder={t('plateMap.assign.shortLabelPlaceholder')}
                          />
                        </label>
                        <label className="form-field">
                          <span>{t('plateMap.assign.notesLabel')}</span>
                          <input
                            type="text"
                            maxLength={1000}
                            value={assignNotes}
                            onChange={(e) => setAssignNotes(e.target.value)}
                            placeholder={t('plateMap.assign.notesPlaceholder')}
                          />
                        </label>
                      </div>

                      <div>
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={assignSubmitting || !assignTargetId}
                          data-testid="slot-assign-submit-btn"
                        >
                          {assignSubmitting
                            ? t('plateMap.assign.submitting')
                            : t('plateMap.assign.submit')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="muted-text">
                      {t('plateMap.inspector.viewerEmptyNotice')}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Yeni Depolama Kutusu / Plaka Oluşturma Çekmecesi */}
      <Drawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('plateMap.create.title')}
        subtitle={t('plateMap.create.subtitle')}
      >
        <form onSubmit={handleCreateContainer} className="drawer-form-stack">
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('plateMap.create.codeLabel')}</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={64}
                placeholder={t('plateMap.create.codePlaceholder')}
                value={createForm.code}
                onChange={(e) =>
                  setCreateForm((p) => ({ ...p, code: e.target.value }))
                }
              />
            </label>
            <label className="form-field">
              <span>{t('plateMap.create.nameLabel')}</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={200}
                placeholder={t('plateMap.create.namePlaceholder')}
                value={createForm.name}
                onChange={(e) =>
                  setCreateForm((p) => ({ ...p, name: e.target.value }))
                }
              />
            </label>
          </div>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('plateMap.create.typeLabel')}</span>
              <select
                value={createForm.containerType}
                onChange={(e) =>
                  handleContainerTypeChange(e.target.value as StorageContainerType)
                }
              >
                {(Object.keys(CONTAINER_TYPE_KEYS) as StorageContainerType[]).map(
                  (containerType) => (
                    <option key={containerType} value={containerType}>
                      {t(CONTAINER_TYPE_KEYS[containerType])}
                    </option>
                  )
                )}
              </select>
            </label>
            <label className="form-field">
              <span>{t('plateMap.create.labelSchemeLabel')}</span>
              <select
                value={createForm.labelScheme}
                onChange={(e) =>
                  setCreateForm((p) => ({
                    ...p,
                    labelScheme: e.target.value as StorageLabelScheme,
                  }))
                }
              >
                <option value="alpha_numeric">
                  {t('plateMap.board.labelSchemeAlphaNumeric')}
                </option>
                <option value="numeric">
                  {t('plateMap.board.labelSchemeNumeric')}
                </option>
              </select>
            </label>
          </div>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('plateMap.create.rowsLabel')}</span>
              <input
                type="number"
                min={1}
                max={32}
                required
                value={createForm.rows}
                onChange={(e) =>
                  setCreateForm((p) => ({ ...p, rows: e.target.value }))
                }
              />
            </label>
            <label className="form-field">
              <span>{t('plateMap.create.colsLabel')}</span>
              <input
                type="number"
                min={1}
                max={32}
                required
                value={createForm.cols}
                onChange={(e) =>
                  setCreateForm((p) => ({ ...p, cols: e.target.value }))
                }
              />
            </label>
          </div>

          <label className="form-field">
            <span>{t('plateMap.create.locationLabel')}</span>
            <select
              value={createForm.locationId}
              onChange={(e) =>
                setCreateForm((p) => ({ ...p, locationId: e.target.value }))
              }
            >
              <option value="">{t('plateMap.create.locationPlaceholder')}</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.locationCode} — {loc.name}
                </option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>{t('plateMap.create.descriptionLabel')}</span>
            <textarea
              rows={2}
              value={createForm.description}
              onChange={(e) =>
                setCreateForm((p) => ({ ...p, description: e.target.value }))
              }
            />
          </label>

          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setCreateOpen(false)}
            >
              {t('plateMap.create.cancel')}
            </button>
            <button
              type="submit"
              className="primary-btn"
              disabled={createSubmitting}
              data-testid="create-container-submit-btn"
            >
              {createSubmitting
                ? t('plateMap.create.submitting')
                : t('plateMap.create.submit')}
            </button>
          </div>
        </form>
      </Drawer>
      <Drawer
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setEditOpen(false)}
              disabled={editSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="storage-container-edit-save-btn"
              disabled={editSaving || !detail || !editForm.name.trim()}
              onClick={async () => {
                if (!detail) return;
                setEditSaving(true);
                setErrorMsg(null);
                try {
                  await updateStorageContainerApi(detail.id, {
                    name: editForm.name.trim(),
                    locationId: editForm.locationId || null,
                    description: editForm.description.trim() || null,
                    isActive: editForm.isActive,
                  });
                  setSuccessMsg(t('adminCrud.feedback.updated', { label: detail.code }));
                  setEditOpen(false);
                  await loadContainers();
                  await loadContainerDetail(detail.id);
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : t('api.error.requestFailed'));
                } finally {
                  setEditSaving(false);
                }
              }}
            >
              {editSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
            </button>
          </div>
        }
      >
        <div className="phase2-drawer-body">
          <label className="field-label">
            <span>{t('adminCrud.fields.name')}</span>
            <input
              type="text"
              className="ui-input"
              value={editForm.name}
              onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('plateMap.sidebar.filterByLocationAria')}</span>
            <select
              className="ui-select"
              value={editForm.locationId}
              onChange={(e) => setEditForm((prev) => ({ ...prev, locationId: e.target.value }))}
            >
              <option value="">{t('plateMap.board.locationNotSpecified')}</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.locationCode} — {loc.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            <span>{t('adminCrud.fields.description')}</span>
            <textarea
              className="ui-textarea"
              rows={3}
              value={editForm.description}
              onChange={(e) => setEditForm((prev) => ({ ...prev, description: e.target.value }))}
            />
          </label>
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={editForm.isActive}
              onChange={(e) => setEditForm((prev) => ({ ...prev, isActive: e.target.checked }))}
            />
            <span>{t('adminCrud.actions.activate')}</span>
          </label>
        </div>
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={deleteContainerOpen && Boolean(detail)}
        onClose={() => setDeleteContainerOpen(false)}
        itemLabel={detail ? `${detail.code} — ${detail.name}` : ''}
        testIdPrefix="storage-container"
        onConfirmDelete={async (force) => {
          if (!detail) return;
          const label = `${detail.code} — ${detail.name}`;
          await deleteStorageContainerApi(detail.id, force);
          setSuccessMsg(t('adminCrud.feedback.deleted', { label }));
          setSelectedContainerId(null);
          setDetail(null);
          await loadContainers();
        }}
        onArchiveInstead={
          detail && detail.isActive
            ? async () => {
                await updateStorageContainerApi(detail.id, { isActive: false });
                setSuccessMsg(t('adminCrud.feedback.archived', { label: detail.code }));
                await loadContainers();
                await loadContainerDetail(detail.id);
              }
            : undefined
        }
      />

      <LabelPrintDrawer
        open={labelDrawerOpen}
        onClose={() => setLabelDrawerOpen(false)}
        targetType="storage_container"
        targetTypeLabel={t('plateMap.drawer.labelPrintTarget')}
        items={containers.map((c) => ({
          id: c.id,
          code: c.code,
          label: `${c.name} (${c.rows}×${c.cols})`,
        }))}
      />
    </div>
  );
};

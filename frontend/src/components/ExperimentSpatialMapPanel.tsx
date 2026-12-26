import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createExperimentSpatialLayoutApi,
  fetchPlantMaterialsApi,
  fetchSamples,
  getExperimentSpatialLayoutApi,
  listExperimentSpatialLayoutsApi,
  listStorageLocationsApi,
  randomizeExperimentSpatialLayoutApi,
  recordSpatialCellObservationApi,
  upsertExperimentSpatialCellsApi,
} from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type {
  ExperimentDetailItem,
  PlantMaterialSummaryItem,
  SampleItem,
  SpatialCellItem,
  SpatialCellStatus,
  SpatialDesignType,
  SpatialEnvironmentType,
  SpatialLayoutDetail,
  SpatialLayoutSummary,
  StorageLocationItem,
} from '../types/api.js';
import { Drawer } from './ui/Drawer.js';

export interface ExperimentSpatialMapPanelProps {
  experiment: ExperimentDetailItem;
  canWrite: boolean;
  onObservationRecorded?: () => void;
}

const ENV_TYPE_KEYS: Record<SpatialEnvironmentType, TranslationKey> = {
  greenhouse_bench: 'spatialMap.envType.greenhouse_bench',
  growth_chamber: 'spatialMap.envType.growth_chamber',
  field_plot: 'spatialMap.envType.field_plot',
  tissue_culture_shelf: 'spatialMap.envType.tissue_culture_shelf',
};

const DESIGN_TYPE_KEYS: Record<SpatialDesignType, TranslationKey> = {
  rcbd: 'spatialMap.designType.rcbd',
  crd: 'spatialMap.designType.crd',
  split_plot: 'spatialMap.designType.split_plot',
  latin_square: 'spatialMap.designType.latin_square',
  custom: 'spatialMap.designType.custom',
};

const CELL_STATUS_KEYS: Record<SpatialCellStatus, TranslationKey> = {
  empty: 'spatialMap.cellStatus.empty',
  planted: 'spatialMap.cellStatus.planted',
  active: 'spatialMap.cellStatus.active',
  harvested: 'spatialMap.cellStatus.harvested',
  lost: 'spatialMap.cellStatus.lost',
};

const GROUP_COLOR_TOKENS = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)',
  'var(--chart-series-5)',
  'var(--chart-series-6)',
  'var(--chart-series-7)',
  'var(--chart-series-8)',
];

function rowToAlpha(rowIndex: number): string {
  if (rowIndex <= 26) return String.fromCharCode(64 + rowIndex);
  const first = String.fromCharCode(64 + Math.floor((rowIndex - 1) / 26));
  const second = String.fromCharCode(65 + ((rowIndex - 1) % 26));
  return `${first}${second}`;
}

export const ExperimentSpatialMapPanel: React.FC<ExperimentSpatialMapPanelProps> = ({
  experiment,
  canWrite,
  onObservationRecorded,
}) => {
  const { t } = useI18n();
  const [layouts, setLayouts] = useState<SpatialLayoutSummary[]>([]);
  const [selectedLayoutId, setSelectedLayoutId] = useState<string | null>(null);
  const [layoutDetail, setLayoutDetail] = useState<SpatialLayoutDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Reference options for drawer selectors
  const [locations, setLocations] = useState<StorageLocationItem[]>([]);
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [plantMaterials, setPlantMaterials] = useState<PlantMaterialSummaryItem[]>([]);

  // Create layout drawer
  const [createOpen, setCreateOpen] = useState(false);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createForm, setCreateForm] = useState({
    code: '',
    name: '',
    environmentType: 'greenhouse_bench' as SpatialEnvironmentType,
    designType: 'rcbd' as SpatialDesignType,
    rows: '4',
    cols: '6',
    blockCount: '4',
    locationId: '',
  });

  // Randomize controls
  const [randDesign, setRandDesign] = useState<SpatialDesignType>('rcbd');
  const [randSeed, setRandSeed] = useState<string>('SEED-2026-01');
  const [randomizing, setRandomizing] = useState(false);

  // Selected cell drawer
  const [selectedCellCoord, setSelectedCellCoord] = useState<{
    rowIndex: number;
    colIndex: number;
  } | null>(null);
  const [cellDrawerTab, setCellDrawerTab] = useState<'assign' | 'observe'>('assign');
  const [cellSaving, setCellSaving] = useState(false);
  const [cellForm, setCellForm] = useState({
    experimentGroupId: '',
    experimentReplicateId: '',
    sampleId: '',
    plantMaterialId: '',
    blockNumber: '',
    status: 'active' as SpatialCellStatus,
    notes: '',
  });

  // Direct observation form from cell
  const [obsSubmitting, setObsSubmitting] = useState(false);
  const [obsForm, setObsForm] = useState(() => ({
    variableKey: 'plant_height_cm',
    variableName: t('spatialMap.obs.defaultVariableName'),
    unit: 'cm',
    dataType: 'numeric' as 'numeric' | 'integer' | 'categorical' | 'boolean' | 'text',
    valueNumeric: '',
    valueInteger: '',
    valueText: '',
    valueCategorical: '',
    valueBoolean: 'true',
    notes: '',
  }));

  const loadLayouts = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await listExperimentSpatialLayoutsApi(experiment.id);
      setLayouts(res.items);
      setSelectedLayoutId((prev) => {
        if (prev && res.items.some((l) => l.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('spatialMap.error.loadLayouts'));
    } finally {
      setLoading(false);
    }
  }, [experiment.id, t]);

  const loadLayoutDetail = useCallback(
    async (layoutId: string) => {
      setDetailLoading(true);
      setErrorMsg(null);
      try {
        const res = await getExperimentSpatialLayoutApi(experiment.id, layoutId);
        setLayoutDetail(res.layout);
        setRandDesign(res.layout.designType);
        if (res.layout.randomizationSeed) {
          setRandSeed(res.layout.randomizationSeed);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : t('spatialMap.error.loadDetail'));
      } finally {
        setDetailLoading(false);
      }
    },
    [experiment.id, t]
  );

  useEffect(() => {
    void loadLayouts();
  }, [loadLayouts]);

  useEffect(() => {
    if (selectedLayoutId) {
      void loadLayoutDetail(selectedLayoutId);
    } else {
      setLayoutDetail(null);
    }
  }, [selectedLayoutId, loadLayoutDetail]);

  useEffect(() => {
    if (!canWrite) return;
    void listStorageLocationsApi()
      .then((res) => setLocations(res.items))
      .catch(() => setLocations([]));
    void fetchSamples({ pageSize: 100 })
      .then((res) => setSamples(res.items.filter((s) => s.status !== 'archived')))
      .catch(() => setSamples([]));
    void fetchPlantMaterialsApi({ pageSize: 100 })
      .then((res) => setPlantMaterials(res.items))
      .catch(() => setPlantMaterials([]));
  }, [canWrite, experiment.id]);

  const groupColorMap = useMemo(() => {
    const map = new Map<string, string>();
    experiment.groups.forEach((g, idx) => {
      map.set(g.id, GROUP_COLOR_TOKENS[idx % GROUP_COLOR_TOKENS.length]!);
    });
    return map;
  }, [experiment.groups]);

  const cellMap = useMemo(() => {
    const map = new Map<string, SpatialCellItem>();
    for (const c of layoutDetail?.cells ?? []) {
      map.set(`${c.rowIndex}:${c.colIndex}`, c);
    }
    return map;
  }, [layoutDetail]);

  const selectedCell: SpatialCellItem | null = useMemo(() => {
    if (!selectedCellCoord) return null;
    return cellMap.get(`${selectedCellCoord.rowIndex}:${selectedCellCoord.colIndex}`) ?? null;
  }, [cellMap, selectedCellCoord]);

  const openCellDrawer = (rowIndex: number, colIndex: number) => {
    const existing = cellMap.get(`${rowIndex}:${colIndex}`) ?? null;
    setSelectedCellCoord({ rowIndex, colIndex });
    setCellDrawerTab('assign');
    setCellForm({
      experimentGroupId: existing?.experimentGroupId ?? '',
      experimentReplicateId: existing?.experimentReplicateId ?? '',
      sampleId: existing?.sampleId ?? '',
      plantMaterialId: existing?.plantMaterialId ?? '',
      blockNumber: existing?.blockNumber != null ? String(existing.blockNumber) : String(rowIndex),
      status: existing?.status ?? 'planted',
      notes: existing?.notes ?? '',
    });
  };

  const handleCreateLayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const rows = Number(createForm.rows);
      const cols = Number(createForm.cols);
      const blockCount = Number(createForm.blockCount) || (createForm.designType === 'rcbd' ? rows : 1);
      const res = await createExperimentSpatialLayoutApi(experiment.id, {
        code: createForm.code.trim(),
        name: createForm.name.trim(),
        environmentType: createForm.environmentType,
        designType: createForm.designType,
        rows,
        cols,
        blockCount,
        locationId: createForm.locationId || null,
        initializeCells: true,
      });
      setCreateOpen(false);
      setCreateForm({
        code: '',
        name: '',
        environmentType: 'greenhouse_bench',
        designType: 'rcbd',
        rows: '4',
        cols: '6',
        blockCount: '4',
        locationId: '',
      });
      setSuccessMsg(
        t('spatialMap.success.layoutCreated', {
          code: res.layout.code,
          rows: res.layout.rows,
          cols: res.layout.cols,
        })
      );
      await loadLayouts();
      setSelectedLayoutId(res.layout.id);
      setLayoutDetail(res.layout);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('spatialMap.error.createLayout'));
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleRandomize = async () => {
    if (!layoutDetail) return;
    setRandomizing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await randomizeExperimentSpatialLayoutApi(experiment.id, layoutDetail.id, {
        designType: randDesign,
        seed: randSeed.trim() || undefined,
      });
      setLayoutDetail(res.layout);
      setSuccessMsg(
        t('spatialMap.success.randomized', {
          design: t(DESIGN_TYPE_KEYS[res.layout.designType]),
          count: res.layout.cells.length,
          seed: res.layout.randomizationSeed ?? '',
        })
      );
      await loadLayouts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('spatialMap.error.randomize'));
    } finally {
      setRandomizing(false);
    }
  };

  const handleSaveCell = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!layoutDetail || !selectedCellCoord) return;
    setCellSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await upsertExperimentSpatialCellsApi(experiment.id, layoutDetail.id, [
        {
          rowIndex: selectedCellCoord.rowIndex,
          colIndex: selectedCellCoord.colIndex,
          blockNumber: cellForm.blockNumber ? Number(cellForm.blockNumber) : null,
          experimentGroupId: cellForm.experimentGroupId || null,
          experimentReplicateId: cellForm.experimentReplicateId || null,
          sampleId: cellForm.sampleId || null,
          plantMaterialId: cellForm.plantMaterialId || null,
          status: cellForm.status,
          notes: cellForm.notes.trim() || null,
        },
      ]);
      setLayoutDetail(res.layout);
      setSuccessMsg(
        t('spatialMap.success.cellUpdated', {
          coord: `${rowToAlpha(selectedCellCoord.rowIndex)}${selectedCellCoord.colIndex}`,
        })
      );
      await loadLayouts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('spatialMap.error.cellUpdate'));
    } finally {
      setCellSaving(false);
    }
  };

  const handleRecordObservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!layoutDetail || !selectedCell) return;
    setObsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await recordSpatialCellObservationApi(experiment.id, layoutDetail.id, selectedCell.id, {
        variableKey: obsForm.variableKey.trim(),
        variableName: obsForm.variableName.trim(),
        unit: obsForm.unit.trim() || null,
        dataType: obsForm.dataType,
        valueNumeric: obsForm.dataType === 'numeric' ? Number(obsForm.valueNumeric) : null,
        valueInteger: obsForm.dataType === 'integer' ? Number(obsForm.valueInteger) : null,
        valueText: obsForm.dataType === 'text' ? obsForm.valueText.trim() : null,
        valueCategorical: obsForm.dataType === 'categorical' ? obsForm.valueCategorical.trim() : null,
        valueBoolean: obsForm.dataType === 'boolean' ? obsForm.valueBoolean === 'true' : null,
        notes: obsForm.notes.trim() || null,
      });
      setSuccessMsg(t('spatialMap.success.obsRecorded', { cellLabel: selectedCell.cellLabel }));
      setObsForm((prev) => ({ ...prev, valueNumeric: '', valueInteger: '', valueText: '', notes: '' }));
      await loadLayoutDetail(layoutDetail.id);
      onObservationRecorded?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('spatialMap.error.obsRecord'));
    } finally {
      setObsSubmitting(false);
    }
  };

  const formatObsValue = (obs: SpatialCellItem['latestObservation']): string => {
    if (!obs) return '';
    if (obs.isMissing) return t('spatialMap.obs.missing');
    if (obs.valueNumeric != null) return `${obs.valueNumeric}${obs.unit ? ` ${obs.unit}` : ''}`;
    if (obs.valueInteger != null) return `${obs.valueInteger}${obs.unit ? ` ${obs.unit}` : ''}`;
    if (obs.valueCategorical) return obs.valueCategorical;
    if (obs.valueText) return obs.valueText;
    if (obs.valueBoolean != null) {
      return obs.valueBoolean ? t('spatialMap.obs.yes') : t('spatialMap.obs.no');
    }
    return '—';
  };

  const filteredReplicates = useMemo(() => {
    if (!cellForm.experimentGroupId) return experiment.replicates;
    return experiment.replicates.filter((r) => r.groupId === cellForm.experimentGroupId);
  }, [experiment.replicates, cellForm.experimentGroupId]);

  return (
    <div className="spatial-map-panel" data-testid="experiment-spatial-map-panel">
      <div className="spatial-toolbar">
        <div className="spatial-toolbar-group">
          <select
            aria-label={t('spatialMap.toolbar.selectAria')}
            data-testid="spatial-layout-select"
            value={selectedLayoutId ?? ''}
            onChange={(e) => setSelectedLayoutId(e.target.value || null)}
            disabled={loading || layouts.length === 0}
          >
            {layouts.length === 0 ? (
              <option value="">{t('spatialMap.toolbar.noLayoutsOption')}</option>
            ) : (
              layouts.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} — {l.name} ({l.rows}×{l.cols}, {t(ENV_TYPE_KEYS[l.environmentType])})
                </option>
              ))
            )}
          </select>

          {canWrite && (
            <button
              type="button"
              className="primary-btn"
              data-testid="new-spatial-layout-btn"
              onClick={() => setCreateOpen(true)}
            >
              {t('spatialMap.toolbar.newLayoutBtn')}
            </button>
          )}
        </div>

        {canWrite && layoutDetail && (
          <div className="spatial-toolbar-group">
            <select
              aria-label={t('spatialMap.toolbar.randDesignAria')}
              data-testid="randomize-design-select"
              value={randDesign}
              onChange={(e) => setRandDesign(e.target.value as SpatialDesignType)}
            >
              <option value="rcbd">{t('spatialMap.toolbar.randOptionRcbd')}</option>
              <option value="crd">{t('spatialMap.toolbar.randOptionCrd')}</option>
              <option value="latin_square">{t('spatialMap.toolbar.randOptionLatinSquare')}</option>
            </select>
            <input
              type="text"
              aria-label={t('spatialMap.toolbar.randSeedAria')}
              data-testid="randomize-seed-input"
              placeholder={t('spatialMap.toolbar.randSeedPlaceholder')}
              style={{ width: '150px' }}
              value={randSeed}
              onChange={(e) => setRandSeed(e.target.value)}
            />
            <button
              type="button"
              className="secondary-btn"
              data-testid="randomize-layout-btn"
              disabled={randomizing || experiment.groups.length === 0}
              onClick={() => void handleRandomize()}
            >
              {randomizing
                ? t('spatialMap.toolbar.randomizingBtn')
                : t('spatialMap.toolbar.randomizeBtn')}
            </button>
          </div>
        )}
      </div>

      {errorMsg && <div className="error-banner">{errorMsg}</div>}
      {successMsg && <div className="success-banner">{successMsg}</div>}

      {/* Legend */}
      {experiment.groups.length > 0 && (
        <div className="spatial-legend" data-testid="spatial-group-legend">
          <span>{t('spatialMap.legend.title')}</span>
          {experiment.groups.map((g) => (
            <span key={g.id} className="spatial-legend-chip">
              <span
                className="spatial-legend-swatch"
                style={{ backgroundColor: groupColorMap.get(g.id) ?? 'var(--accent)' }}
              />
              <strong className="mono-code">{g.groupCode}</strong> {g.name}
            </span>
          ))}
        </div>
      )}

      {detailLoading ? (
        <p className="muted">{t('spatialMap.loading')}</p>
      ) : layoutDetail ? (
        <>
          <div className="small-text muted" style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
            <span><strong>{t('spatialMap.meta.environment')}</strong> {t(ENV_TYPE_KEYS[layoutDetail.environmentType])}</span>
            <span><strong>{t('spatialMap.meta.design')}</strong> {t(DESIGN_TYPE_KEYS[layoutDetail.designType])}</span>
            <span><strong>{t('spatialMap.meta.blocks')}</strong> {layoutDetail.blockCount}</span>
            <span><strong>{t('spatialMap.meta.occupancy')}</strong> {layoutDetail.assignedCellCount} / {layoutDetail.totalSlots}</span>
            {layoutDetail.randomizationSeed && (
              <span><strong>{t('spatialMap.meta.seed')}</strong> <code className="mono-code">{layoutDetail.randomizationSeed}</code></span>
            )}
          </div>

          <div className="spatial-grid-scroll">
            <table className="spatial-grid-table" data-testid="spatial-grid-table">
              <thead>
                <tr>
                  <th className="spatial-row-header">{t('spatialMap.grid.rowBlockHeader')}</th>
                  {Array.from({ length: layoutDetail.cols }, (_, ci) => (
                    <th key={ci}>{t('spatialMap.grid.colHeader', { index: ci + 1 })}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: layoutDetail.rows }, (_, ri) => {
                  const rowIndex = ri + 1;
                  const firstInRow = cellMap.get(`${rowIndex}:1`);
                  return (
                    <tr key={rowIndex}>
                      <th className="spatial-row-header">
                        {rowToAlpha(rowIndex)}
                        {firstInRow?.blockNumber ? ` (B${firstInRow.blockNumber})` : ''}
                      </th>
                      {Array.from({ length: layoutDetail.cols }, (_, ci) => {
                        const colIndex = ci + 1;
                        const cell = cellMap.get(`${rowIndex}:${colIndex}`);
                        const coord = cell?.cellLabel || `${rowToAlpha(rowIndex)}${colIndex}`;
                        const groupColor = cell?.experimentGroupId
                          ? groupColorMap.get(cell.experimentGroupId) ?? 'var(--accent)'
                          : undefined;
                        const isSelected =
                          selectedCellCoord?.rowIndex === rowIndex &&
                          selectedCellCoord?.colIndex === colIndex;
                        return (
                          <td key={colIndex}>
                            <button
                              type="button"
                              className={`spatial-cell-btn status-${cell?.status ?? 'empty'} ${isSelected ? 'selected' : ''}`}
                              data-testid={`spatial-cell-${coord}`}
                              style={
                                groupColor
                                  ? { borderLeftWidth: '4px', borderLeftColor: groupColor }
                                  : undefined
                              }
                              onClick={() => openCellDrawer(rowIndex, colIndex)}
                            >
                              <div className="spatial-cell-top">
                                <span className="spatial-cell-coord">{coord}</span>
                                <span className="spatial-cell-status-dot">
                                  {t(CELL_STATUS_KEYS[cell?.status ?? 'empty'])}
                                </span>
                              </div>
                              <div className="spatial-cell-group" style={groupColor ? { color: groupColor } : undefined}>
                                {cell?.groupCode
                                  ? `${cell.groupCode} · ${cell.groupName}`
                                  : t('spatialMap.grid.unassignedGroup')}
                              </div>
                              <div className="spatial-cell-meta">
                                {cell?.sampleCode || cell?.plantMaterialCode || (cell?.replicateCode ?? '—')}
                              </div>
                              {cell?.latestObservation && (
                                <div className="spatial-cell-obs-pill">
                                  {cell.latestObservation.variableKey}: {formatObsValue(cell.latestObservation)}
                                </div>
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="ui-subcard">
          <p className="muted" style={{ margin: 0 }}>
            {t('spatialMap.empty.base')}
            {canWrite ? ` ${t('spatialMap.empty.writeHint')}` : ''}
          </p>
        </div>
      )}

      {/* Create Spatial Layout Drawer */}
      <Drawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('spatialMap.create.title')}
        subtitle={t('spatialMap.create.subtitle')}
        size="md"
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
            <button type="button" className="secondary-btn" onClick={() => setCreateOpen(false)}>
              {t('spatialMap.create.cancelBtn')}
            </button>
            <button
              type="submit"
              form="create-spatial-layout-form"
              className="primary-btn"
              data-testid="submit-spatial-layout-btn"
              disabled={createSubmitting || !createForm.code.trim() || !createForm.name.trim()}
            >
              {createSubmitting
                ? t('spatialMap.create.submittingBtn')
                : t('spatialMap.create.submitBtn')}
            </button>
          </div>
        }
      >
        <form id="create-spatial-layout-form" onSubmit={(e) => void handleCreateLayout(e)} style={{ display: 'grid', gap: '0.75rem' }}>
          <label>
            {t('spatialMap.create.codeLabel')}
            <input
              type="text"
              required
              data-testid="layout-code-input"
              placeholder={t('spatialMap.create.codePlaceholder')}
              value={createForm.code}
              onChange={(e) => setCreateForm((f) => ({ ...f, code: e.target.value }))}
            />
          </label>
          <label>
            {t('spatialMap.create.nameLabel')}
            <input
              type="text"
              required
              data-testid="layout-name-input"
              placeholder={t('spatialMap.create.namePlaceholder')}
              value={createForm.name}
              onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))}
            />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <label>
              {t('spatialMap.create.envTypeLabel')}
              <select
                value={createForm.environmentType}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, environmentType: e.target.value as SpatialEnvironmentType }))
                }
              >
                {(Object.entries(ENV_TYPE_KEYS) as Array<[SpatialEnvironmentType, TranslationKey]>).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('spatialMap.create.designTypeLabel')}
              <select
                value={createForm.designType}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, designType: e.target.value as SpatialDesignType }))
                }
              >
                {(Object.entries(DESIGN_TYPE_KEYS) as Array<[SpatialDesignType, TranslationKey]>).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.5rem' }}>
            <label>
              {t('spatialMap.create.rowsLabel')}
              <input
                type="number"
                min={1}
                max={64}
                required
                data-testid="layout-rows-input"
                value={createForm.rows}
                onChange={(e) => setCreateForm((f) => ({ ...f, rows: e.target.value }))}
              />
            </label>
            <label>
              {t('spatialMap.create.colsLabel')}
              <input
                type="number"
                min={1}
                max={64}
                required
                data-testid="layout-cols-input"
                value={createForm.cols}
                onChange={(e) => setCreateForm((f) => ({ ...f, cols: e.target.value }))}
              />
            </label>
            <label>
              {t('spatialMap.create.blockCountLabel')}
              <input
                type="number"
                min={1}
                max={64}
                value={createForm.blockCount}
                onChange={(e) => setCreateForm((f) => ({ ...f, blockCount: e.target.value }))}
              />
            </label>
          </div>
          <label>
            {t('spatialMap.create.locationLabel')}
            <select
              value={createForm.locationId}
              onChange={(e) => setCreateForm((f) => ({ ...f, locationId: e.target.value }))}
            >
              <option value="">{t('spatialMap.create.locationPlaceholder')}</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.locationCode} — {loc.name}
                </option>
              ))}
            </select>
          </label>
        </form>
      </Drawer>

      {/* Cell Assignment & Direct Observation Drawer */}
      <Drawer
        open={Boolean(selectedCellCoord && layoutDetail)}
        onClose={() => setSelectedCellCoord(null)}
        title={
          selectedCellCoord
            ? t('spatialMap.cell.drawerTitle', {
                label:
                  selectedCell?.cellLabel ||
                  `${rowToAlpha(selectedCellCoord.rowIndex)}${selectedCellCoord.colIndex}`,
              })
            : t('spatialMap.cell.drawerDefaultTitle')
        }
        subtitle={layoutDetail ? `${layoutDetail.code} — ${layoutDetail.name}` : undefined}
        size="md"
        footer={
          canWrite ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="secondary-btn" onClick={() => setSelectedCellCoord(null)}>
                {t('spatialMap.cell.closeBtn')}
              </button>
              {cellDrawerTab === 'assign' ? (
                <button
                  type="submit"
                  form="spatial-cell-assign-form"
                  className="primary-btn"
                  data-testid="save-spatial-cell-btn"
                  disabled={cellSaving}
                >
                  {cellSaving ? t('spatialMap.cell.savingBtn') : t('spatialMap.cell.saveCellBtn')}
                </button>
              ) : (
                <button
                  type="submit"
                  form="spatial-cell-obs-form"
                  className="primary-btn"
                  data-testid="save-spatial-obs-btn"
                  disabled={obsSubmitting || !selectedCell}
                >
                  {obsSubmitting ? t('spatialMap.cell.savingBtn') : t('spatialMap.cell.saveObsBtn')}
                </button>
              )}
            </div>
          ) : undefined
        }
      >
        <div className="phase3b-top-tabs" style={{ marginBottom: '0.75rem' }}>
          <button
            type="button"
            className={`detail-subtab-btn ${cellDrawerTab === 'assign' ? 'active' : ''}`}
            data-testid="cell-drawer-tab-assign"
            onClick={() => setCellDrawerTab('assign')}
          >
            {t('spatialMap.cell.tabAssign')}
          </button>
          <button
            type="button"
            className={`detail-subtab-btn ${cellDrawerTab === 'observe' ? 'active' : ''}`}
            data-testid="cell-drawer-tab-observe"
            onClick={() => setCellDrawerTab('observe')}
          >
            {t('spatialMap.cell.tabObserve', { count: selectedCell?.observationCount ?? 0 })}
          </button>
        </div>

        {cellDrawerTab === 'assign' ? (
          <form id="spatial-cell-assign-form" onSubmit={(e) => void handleSaveCell(e)} style={{ display: 'grid', gap: '0.65rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
              <label>
                {t('spatialMap.cell.statusLabel')}
                <select
                  disabled={!canWrite}
                  value={cellForm.status}
                  onChange={(e) => setCellForm((f) => ({ ...f, status: e.target.value as SpatialCellStatus }))}
                >
                  {(Object.entries(CELL_STATUS_KEYS) as Array<[SpatialCellStatus, TranslationKey]>).map(([k, key]) => (
                    <option key={k} value={k}>
                      {t(key)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('spatialMap.cell.blockNoLabel')}
                <input
                  type="number"
                  min={1}
                  disabled={!canWrite}
                  value={cellForm.blockNumber}
                  onChange={(e) => setCellForm((f) => ({ ...f, blockNumber: e.target.value }))}
                />
              </label>
            </div>

            <label>
              {t('spatialMap.cell.groupLabel')}
              <select
                disabled={!canWrite}
                value={cellForm.experimentGroupId}
                onChange={(e) =>
                  setCellForm((f) => ({
                    ...f,
                    experimentGroupId: e.target.value,
                    experimentReplicateId: '',
                  }))
                }
              >
                <option value="">{t('spatialMap.cell.unassigned')}</option>
                {experiment.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.groupCode} — {g.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              {t('spatialMap.cell.replicateLabel')}
              <select
                disabled={!canWrite}
                value={cellForm.experimentReplicateId}
                onChange={(e) => setCellForm((f) => ({ ...f, experimentReplicateId: e.target.value }))}
              >
                <option value="">{t('spatialMap.cell.unassigned')}</option>
                {filteredReplicates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {t('spatialMap.cell.replicateOption', {
                      code: r.replicateCode,
                      number: r.replicateNumber,
                    })}
                  </option>
                ))}
              </select>
            </label>

            <label>
              {t('spatialMap.cell.sampleLabel')}
              <select
                disabled={!canWrite}
                value={cellForm.sampleId}
                onChange={(e) => setCellForm((f) => ({ ...f, sampleId: e.target.value }))}
              >
                <option value="">{t('spatialMap.cell.unassigned')}</option>
                {samples.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.sampleCode} — {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              {t('spatialMap.cell.plantMaterialLabel')}
              <select
                disabled={!canWrite}
                value={cellForm.plantMaterialId}
                onChange={(e) => setCellForm((f) => ({ ...f, plantMaterialId: e.target.value }))}
              >
                <option value="">{t('spatialMap.cell.unassigned')}</option>
                {plantMaterials.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.materialCode} — {pm.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              {t('spatialMap.cell.notesLabel')}
              <textarea
                rows={2}
                disabled={!canWrite}
                value={cellForm.notes}
                onChange={(e) => setCellForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </label>
          </form>
        ) : (
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {selectedCell?.latestObservation && (
              <div className="ui-subcard" data-testid="cell-latest-observation">
                <div className="small-text muted">
                  {t('spatialMap.obs.latestHeading', {
                    observer: selectedCell.latestObservation.observedByName,
                  })}
                </div>
                <strong>
                  {selectedCell.latestObservation.variableName} ({selectedCell.latestObservation.variableKey}):{' '}
                  <span className="mono-code">{formatObsValue(selectedCell.latestObservation)}</span>
                </strong>
              </div>
            )}

            {!selectedCell ? (
              <p className="muted small-text">{t('spatialMap.obs.saveCellFirstHint')}</p>
            ) : (
              <form id="spatial-cell-obs-form" onSubmit={(e) => void handleRecordObservation(e)} style={{ display: 'grid', gap: '0.65rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                  <label>
                    {t('spatialMap.obs.variableKeyLabel')}
                    <input
                      type="text"
                      required
                      data-testid="obs-variable-key-input"
                      value={obsForm.variableKey}
                      onChange={(e) => setObsForm((f) => ({ ...f, variableKey: e.target.value }))}
                    />
                  </label>
                  <label>
                    {t('spatialMap.obs.variableNameLabel')}
                    <input
                      type="text"
                      required
                      data-testid="obs-variable-name-input"
                      value={obsForm.variableName}
                      onChange={(e) => setObsForm((f) => ({ ...f, variableName: e.target.value }))}
                    />
                  </label>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                  <label>
                    {t('spatialMap.obs.dataTypeLabel')}
                    <select
                      value={obsForm.dataType}
                      onChange={(e) =>
                        setObsForm((f) => ({
                          ...f,
                          dataType: e.target.value as typeof obsForm.dataType,
                        }))
                      }
                    >
                      <option value="numeric">{t('spatialMap.obs.dataType.numeric')}</option>
                      <option value="integer">{t('spatialMap.obs.dataType.integer')}</option>
                      <option value="categorical">{t('spatialMap.obs.dataType.categorical')}</option>
                      <option value="boolean">{t('spatialMap.obs.dataType.boolean')}</option>
                      <option value="text">{t('spatialMap.obs.dataType.text')}</option>
                    </select>
                  </label>
                  <label>
                    {t('spatialMap.obs.unitLabel')}
                    <input
                      type="text"
                      placeholder={t('spatialMap.obs.unitPlaceholder')}
                      value={obsForm.unit}
                      onChange={(e) => setObsForm((f) => ({ ...f, unit: e.target.value }))}
                    />
                  </label>
                </div>

                {obsForm.dataType === 'numeric' && (
                  <label>
                    {t('spatialMap.obs.valueNumericLabel')}
                    <input
                      type="number"
                      step="any"
                      required
                      data-testid="obs-value-numeric-input"
                      value={obsForm.valueNumeric}
                      onChange={(e) => setObsForm((f) => ({ ...f, valueNumeric: e.target.value }))}
                    />
                  </label>
                )}
                {obsForm.dataType === 'integer' && (
                  <label>
                    {t('spatialMap.obs.valueIntegerLabel')}
                    <input
                      type="number"
                      step={1}
                      required
                      value={obsForm.valueInteger}
                      onChange={(e) => setObsForm((f) => ({ ...f, valueInteger: e.target.value }))}
                    />
                  </label>
                )}
                {obsForm.dataType === 'categorical' && (
                  <label>
                    {t('spatialMap.obs.valueCategoricalLabel')}
                    <input
                      type="text"
                      required
                      value={obsForm.valueCategorical}
                      onChange={(e) => setObsForm((f) => ({ ...f, valueCategorical: e.target.value }))}
                    />
                  </label>
                )}
                {obsForm.dataType === 'text' && (
                  <label>
                    {t('spatialMap.obs.valueTextLabel')}
                    <input
                      type="text"
                      required
                      value={obsForm.valueText}
                      onChange={(e) => setObsForm((f) => ({ ...f, valueText: e.target.value }))}
                    />
                  </label>
                )}
                {obsForm.dataType === 'boolean' && (
                  <label>
                    {t('spatialMap.obs.valueBooleanLabel')}
                    <select
                      value={obsForm.valueBoolean}
                      onChange={(e) => setObsForm((f) => ({ ...f, valueBoolean: e.target.value }))}
                    >
                      <option value="true">{t('spatialMap.obs.yes')}</option>
                      <option value="false">{t('spatialMap.obs.no')}</option>
                    </select>
                  </label>
                )}

                <label>
                  {t('spatialMap.obs.notesLabel')}
                  <textarea
                    rows={2}
                    value={obsForm.notes}
                    onChange={(e) => setObsForm((f) => ({ ...f, notes: e.target.value }))}
                  />
                </label>
              </form>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
};

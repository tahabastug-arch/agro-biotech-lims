import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createMediaBatchApi,
  createMediaRecipeApi,
  deleteMediaBatchApi,
  deleteMediaRecipeApi,
  getContaminationAnalyticsApi,
  getInventoryItemApi,
  listEquipmentApi,
  listInventoryItemsApi,
  listMediaBatchesApi,
  listMediaPresetsApi,
  listMediaRecipesApi,
  scaleMediaRecipeApi,
  updateMediaBatchApi,
  updateMediaRecipeApi,
} from '../api/client.js';
import type {
  ContaminationAgent,
  ContaminationAnalyticsReport,
  EquipmentSummaryItem,
  InventoryLotItem,
  MediaAddTiming,
  MediaBaseFormula,
  MediaBatchItem,
  MediaBatchStatus,
  MediaIngredientRole,
  MediaRecipeIngredientInput,
  MediaRecipeItem,
  MediaRecipePreset,
  MediaRecipeScalePreview,
} from '../types/api.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { EChartView, type EChartSize } from './ui/EChartView.js';
import {
  escapeTooltipHtml,
  resolveChartTokenColor,
  type EChartOptionFactory,
} from './ui/echartTheme.js';
import { useI18n } from '../i18n/index.js';
import type { trPlantMaterials } from '../i18n/locales/tr/plantMaterials.js';

type PlantMaterialsKey = keyof typeof trPlantMaterials;

export interface MediaRecipesPanelProps {
  labId: string;
  canWrite: boolean;
  isLabAdmin?: boolean;
  initialSubView?: 'recipes' | 'contamination';
  onBatchesChanged?: (batches: MediaBatchItem[]) => void;
}

const FORMULA_KEYS: Record<MediaBaseFormula, PlantMaterialsKey> = {
  MS: 'mediaRecipes.formula.MS',
  WPM: 'mediaRecipes.formula.WPM',
  B5: 'mediaRecipes.formula.B5',
  DKW: 'mediaRecipes.formula.DKW',
  N6: 'mediaRecipes.formula.N6',
  custom: 'mediaRecipes.formula.custom',
};

const ROLE_KEYS: Record<MediaIngredientRole, PlantMaterialsKey> = {
  basal_salt: 'mediaRecipes.role.basal_salt',
  sugar: 'mediaRecipes.role.sugar',
  gelling_agent: 'mediaRecipes.role.gelling_agent',
  pgr: 'mediaRecipes.role.pgr',
  vitamin: 'mediaRecipes.role.vitamin',
  antibiotic: 'mediaRecipes.role.antibiotic',
  antioxidant: 'mediaRecipes.role.antioxidant',
  other: 'mediaRecipes.role.other',
};

const TIMING_KEYS: Record<MediaAddTiming, PlantMaterialsKey> = {
  pre_autoclave: 'mediaRecipes.timing.pre_autoclave',
  post_autoclave_filter_sterile: 'mediaRecipes.timing.post_autoclave_filter_sterile',
};

const BATCH_STATUS_KEYS: Record<MediaBatchStatus, PlantMaterialsKey> = {
  prepared: 'mediaRecipes.batchStatus.prepared',
  in_use: 'mediaRecipes.batchStatus.in_use',
  exhausted: 'mediaRecipes.batchStatus.exhausted',
  contaminated: 'mediaRecipes.batchStatus.contaminated',
  discarded: 'mediaRecipes.batchStatus.discarded',
};

export const CONTAMINATION_AGENT_KEYS: Record<ContaminationAgent, PlantMaterialsKey> = {
  none: 'mediaRecipes.contaminationAgent.none',
  bacterial: 'mediaRecipes.contaminationAgent.bacterial',
  fungal: 'mediaRecipes.contaminationAgent.fungal',
  endophytic: 'mediaRecipes.contaminationAgent.endophytic',
  yeast: 'mediaRecipes.contaminationAgent.yeast',
  mixed: 'mediaRecipes.contaminationAgent.mixed',
  unknown: 'mediaRecipes.contaminationAgent.unknown',
};

interface BarDatum {
  label: string;
  value: number;
  maxValue: number;
  meta: string;
  color: string;
}

const InlineHorizontalBarChart: React.FC<{
  title: string;
  data: BarDatum[];
  emptyText: string;
  testId: string;
}> = ({ title, data, emptyText, testId }) => {
  const rowHeight = 32;
  const topPad = 8;
  const labelWidth = 148;
  const barAreaWidth = 190;
  const metaWidth = 92;
  const svgWidth = labelWidth + barAreaWidth + metaWidth + 16;
  const svgHeight = Math.max(48, topPad * 2 + data.length * rowHeight);

  const chartSize: EChartSize =
    data.length <= 2 ? 'compact' : data.length <= 5 ? 'sm' : 'md';

  const buildBarOption = useCallback<EChartOptionFactory>(
    (tokens) => {
      const reversed = [...data].reverse();
      const maxDomain = Math.max(...reversed.map((d) => d.maxValue), 1);
      return {
        grid: { top: 8, right: 86, bottom: 8, left: 10, containLabel: true },
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'none' },
          formatter: (params: unknown) => {
            const arr = Array.isArray(params) ? params : [params];
            const first = arr[0] as { dataIndex?: number } | undefined;
            const item = typeof first?.dataIndex === 'number' ? reversed[first.dataIndex] : undefined;
            if (!item) return '';
            return [
              `<div style="font-weight:600;margin-bottom:2px">${escapeTooltipHtml(item.label)}</div>`,
              `<div style="font-family:${tokens.fontMono}">${escapeTooltipHtml(item.meta)}</div>`,
            ].join('');
          },
        },
        xAxis: {
          type: 'value',
          min: 0,
          max: maxDomain,
          show: false,
        },
        yAxis: {
          type: 'category',
          data: reversed.map((item) =>
            item.label.length > 22 ? `${item.label.slice(0, 21)}…` : item.label
          ),
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: tokens.textPrimary,
            fontFamily: tokens.fontSans,
            fontSize: 11,
          },
        },
        series: [
          {
            type: 'bar',
            barWidth: 14,
            showBackground: true,
            backgroundStyle: {
              color: tokens.bgSubtle,
              borderRadius: 4,
            },
            label: {
              show: true,
              position: 'right',
              distance: 8,
              color: tokens.textSecondary,
              fontFamily: tokens.fontMono,
              fontSize: 11,
              formatter: (p: unknown) => {
                const idx = (p as { dataIndex?: number }).dataIndex;
                return typeof idx === 'number' ? (reversed[idx]?.meta ?? '') : '';
              },
            },
            data: reversed.map((item) => ({
              value: item.value,
              itemStyle: {
                color: resolveChartTokenColor(item.color, tokens),
                borderRadius: 4,
              },
            })),
          },
        ],
      };
    },
    [data]
  );

  return (
    <div className="contamination-chart-card" data-testid={testId}>
      <h5>{title}</h5>
      {data.length === 0 ? (
        <p className="muted small-text media-empty-text">
          {emptyText}
        </p>
      ) : (
        <EChartView
          buildOption={buildBarOption}
          ariaLabel={title}
          size={chartSize}
          className="contamination-echart"
          fallback={
            <svg
              className="contamination-bar-svg"
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              role="img"
              aria-label={title}
            >
              {data.map((item, idx) => {
                const y = topPad + idx * rowHeight;
                const ratio = item.maxValue > 0 ? Math.min(1, Math.max(0, item.value / item.maxValue)) : 0;
                const barWidth = Math.max(ratio > 0 ? 4 : 0, Math.round(ratio * barAreaWidth));
                const truncatedLabel = item.label.length > 21 ? `${item.label.slice(0, 20)}…` : item.label;
                return (
                  <g key={`${item.label}-${idx}`} transform={`translate(0, ${y})`}>
                    <text
                      x={0}
                      y={16}
                      fontSize="11"
                      fill="var(--text-primary)"
                      fontFamily="var(--font-sans)"
                    >
                      {truncatedLabel}
                    </text>
                    <rect
                      x={labelWidth}
                      y={5}
                      width={barAreaWidth}
                      height={15}
                      rx={4}
                      fill="var(--bg-subtle)"
                      stroke="var(--border-subtle)"
                      strokeWidth={1}
                    />
                    {barWidth > 0 && (
                      <rect
                        x={labelWidth}
                        y={5}
                        width={barWidth}
                        height={15}
                        rx={4}
                        fill={item.color}
                      />
                    )}
                    <text
                      x={labelWidth + barAreaWidth + 8}
                      y={16}
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                      fill="var(--text-secondary)"
                    >
                      {item.meta}
                    </text>
                  </g>
                );
              })}
            </svg>
          }
        />
      )}
    </div>
  );
};

export const MediaRecipesPanel: React.FC<MediaRecipesPanelProps> = ({
  labId,
  canWrite,
  isLabAdmin = false,
  initialSubView = 'recipes',
  onBatchesChanged,
}) => {
  const { t } = useI18n();
  const [editRecipeOpen, setEditRecipeOpen] = useState(false);
  const [editRecipeSaving, setEditRecipeSaving] = useState(false);
  const [editRecipeForm, setEditRecipeForm] = useState({
    name: '',
    targetPh: '',
    gellingAgent: '',
    notes: '',
  });
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'recipe'; id: string; label: string; isActive: boolean }
    | { kind: 'batch'; id: string; label: string; status: MediaBatchStatus }
    | null
  >(null);

  const [subView, setSubView] = useState<'recipes' | 'contamination'>(initialSubView);
  const [presets, setPresets] = useState<MediaRecipePreset[]>([]);
  const [recipes, setRecipes] = useState<MediaRecipeItem[]>([]);
  const [batches, setBatches] = useState<MediaBatchItem[]>([]);
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null);
  const [scaleVolumeMl, setScaleVolumeMl] = useState<string>('500');
  const [serverPreview, setServerPreview] = useState<MediaRecipeScalePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Reference options for batch creation
  const [equipmentList, setEquipmentList] = useState<EquipmentSummaryItem[]>([]);
  const [availableLots, setAvailableLots] = useState<
    Array<{ lot: InventoryLotItem; itemCode: string; itemName: string }>
  >([]);

  // Create recipe drawer
  const [recipeDrawerOpen, setRecipeDrawerOpen] = useState(false);
  const [recipeSubmitting, setRecipeSubmitting] = useState(false);
  const [recipeForm, setRecipeForm] = useState(() => ({
    code: '',
    name: '',
    baseFormula: 'MS' as MediaBaseFormula,
    referenceVolumeMl: '1000',
    targetPh: '5.8',
    autoclaveTempC: '121',
    autoclaveDurationMin: '20',
    gellingAgent: t('mediaRecipes.recipeForm.defaultGellingAgent'),
    notes: '',
  }));
  const [recipeIngredients, setRecipeIngredients] = useState<MediaRecipeIngredientInput[]>(() => [
    {
      ingredientName: t('mediaRecipes.recipeForm.defaultIngredientName'),
      role: 'basal_salt',
      amountPerLiter: 4.43,
      unitText: 'g',
      addTiming: 'pre_autoclave',
      sortOrder: 1,
    },
  ]);

  // Create media batch drawer
  const [batchDrawerOpen, setBatchDrawerOpen] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchForm, setBatchForm] = useState({
    batchCode: '',
    recipeId: '',
    preparedVolumeMl: '500',
    measuredPh: '5.8',
    autoclaveTempC: '121',
    autoclaveDurationMin: '20',
    autoclaveCycleCode: '',
    equipmentId: '',
    expiresAt: '',
    notes: '',
  });
  const [batchDeductions, setBatchDeductions] = useState<
    Array<{ inventoryLotId: string; quantity: string; unitText: string }>
  >([]);

  // Contamination analytics state
  const [analytics, setAnalytics] = useState<ContaminationAnalyticsReport | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [filterRecipeId, setFilterRecipeId] = useState('');
  const [filterBatchId, setFilterBatchId] = useState('');
  const [filterAgent, setFilterAgent] = useState<string>('');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');

  const loadCoreData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [presetRes, recipeRes, batchRes] = await Promise.all([
        listMediaPresetsApi(),
        listMediaRecipesApi(),
        listMediaBatchesApi(),
      ]);
      setPresets(presetRes.presets);
      setRecipes(recipeRes.items);
      setBatches(batchRes.items);
      onBatchesChanged?.(batchRes.items);
      setSelectedRecipeId((prev) => {
        if (prev && recipeRes.items.some((r) => r.id === prev)) return prev;
        return recipeRes.items[0]?.id ?? null;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('mediaRecipes.error.loadCore'));
    } finally {
      setLoading(false);
    }
  }, [onBatchesChanged, t]);

  const loadContaminationAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    try {
      const res = await getContaminationAnalyticsApi({
        recipeId: filterRecipeId || undefined,
        mediaBatchId: filterBatchId || undefined,
        contaminationAgent: (filterAgent as ContaminationAgent) || undefined,
        dateFrom: filterDateFrom || undefined,
        dateTo: filterDateTo || undefined,
      });
      setAnalytics(res.analytics);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('mediaRecipes.error.loadAnalytics'));
    } finally {
      setAnalyticsLoading(false);
    }
  }, [filterRecipeId, filterBatchId, filterAgent, filterDateFrom, filterDateTo, t]);

  const loadReferenceOptions = useCallback(async () => {
    if (!canWrite) return;
    try {
      const [eqRes, invRes] = await Promise.all([
        listEquipmentApi({ pageSize: 50 }).catch(() => ({ items: [] as EquipmentSummaryItem[] })),
        listInventoryItemsApi({ pageSize: 25 }).catch(() => ({ items: [] })),
      ]);
      setEquipmentList(eqRes.items);
      const lotResults: Array<{ lot: InventoryLotItem; itemCode: string; itemName: string }> = [];
      for (const item of invRes.items.slice(0, 12)) {
        try {
          const detail = await getInventoryItemApi(item.id);
          for (const lot of detail.item.lots) {
            if (lot.status === 'active' && lot.currentQuantity > 0) {
              lotResults.push({ lot, itemCode: item.itemCode, itemName: item.name });
            }
          }
        } catch {
          // skip individual item errors
        }
      }
      setAvailableLots(lotResults);
    } catch {
      // ignore reference lookup errors
    }
  }, [canWrite]);

  useEffect(() => {
    void loadCoreData();
    void loadReferenceOptions();
  }, [labId, loadCoreData, loadReferenceOptions]);

  useEffect(() => {
    if (subView === 'contamination') {
      void loadContaminationAnalytics();
    }
  }, [subView, labId, loadContaminationAnalytics]);

  const selectedRecipe = useMemo(
    () => recipes.find((r) => r.id === selectedRecipeId) ?? null,
    [recipes, selectedRecipeId]
  );

  const parsedScaleVol = useMemo(() => {
    const n = Number(scaleVolumeMl);
    return Number.isFinite(n) && n > 0 ? n : 1000;
  }, [scaleVolumeMl]);

  const liveScaledIngredients = useMemo(() => {
    if (!selectedRecipe) return [];
    const factor = parsedScaleVol / 1000;
    return selectedRecipe.ingredients.map((ing) => ({
      ...ing,
      scaledAmount: Math.round((ing.amountPerLiter * factor + Number.EPSILON) * 10000) / 10000,
    }));
  }, [selectedRecipe, parsedScaleVol]);

  const handleCreateFromPreset = async (preset: MediaRecipePreset) => {
    if (!canWrite) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    const existingCodes = new Set(recipes.map((r) => r.code.toUpperCase()));
    let candidateCode = preset.suggestedCode;
    let suffix = 2;
    while (existingCodes.has(candidateCode.toUpperCase())) {
      candidateCode = `${preset.key}-STD-${String(suffix).padStart(2, '0')}`;
      suffix++;
    }
    try {
      const res = await createMediaRecipeApi({
        code: candidateCode,
        name: preset.name,
        baseFormula: preset.baseFormula,
        referenceVolumeMl: preset.referenceVolumeMl,
        targetPh: preset.targetPh,
        autoclaveTempC: preset.autoclaveTempC,
        autoclaveDurationMin: preset.autoclaveDurationMin,
        gellingAgent: preset.gellingAgent,
        notes: preset.notes,
        ingredients: preset.ingredients,
      });
      setSuccessMsg(
        t('mediaRecipes.success.createdFromPreset', {
          code: res.recipe.code,
          presetKey: preset.key,
        })
      );
      await loadCoreData();
      setSelectedRecipeId(res.recipe.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('mediaRecipes.error.createFromPreset'));
    }
  };

  const handleServerScale = async () => {
    if (!selectedRecipe) return;
    setErrorMsg(null);
    try {
      const res = await scaleMediaRecipeApi(selectedRecipe.id, parsedScaleVol);
      setServerPreview(res.preview);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('mediaRecipes.error.scaleFailed'));
    }
  };

  const handleCreateCustomRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecipeSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const cleanIngredients = recipeIngredients
        .filter((i) => i.ingredientName.trim() && Number(i.amountPerLiter) > 0 && i.unitText.trim())
        .map((i, idx) => ({
          ...i,
          ingredientName: i.ingredientName.trim(),
          amountPerLiter: Number(i.amountPerLiter),
          unitText: i.unitText.trim(),
          sortOrder: idx + 1,
        }));
      const res = await createMediaRecipeApi({
        code: recipeForm.code.trim(),
        name: recipeForm.name.trim(),
        baseFormula: recipeForm.baseFormula,
        referenceVolumeMl: Number(recipeForm.referenceVolumeMl) || 1000,
        targetPh: recipeForm.targetPh ? Number(recipeForm.targetPh) : null,
        autoclaveTempC: Number(recipeForm.autoclaveTempC) || 121,
        autoclaveDurationMin: Number(recipeForm.autoclaveDurationMin) || 20,
        gellingAgent: recipeForm.gellingAgent.trim() || null,
        notes: recipeForm.notes.trim() || null,
        ingredients: cleanIngredients,
      });
      setRecipeDrawerOpen(false);
      setSuccessMsg(t('mediaRecipes.success.recipeSaved', { code: res.recipe.code }));
      await loadCoreData();
      setSelectedRecipeId(res.recipe.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('mediaRecipes.error.recipeSaveFailed'));
    } finally {
      setRecipeSubmitting(false);
    }
  };

  const openPrepareBatchDrawer = (recipe?: MediaRecipeItem | null) => {
    const target = recipe ?? selectedRecipe ?? recipes[0] ?? null;
    const nowTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    setBatchForm({
      batchCode: target ? `MB-${target.baseFormula}-${nowTag}-${String(batches.length + 1).padStart(2, '0')}` : '',
      recipeId: target?.id ?? '',
      preparedVolumeMl: scaleVolumeMl || '500',
      measuredPh: target?.targetPh != null ? String(target.targetPh) : '5.8',
      autoclaveTempC: target ? String(target.autoclaveTempC) : '121',
      autoclaveDurationMin: target ? String(target.autoclaveDurationMin) : '20',
      autoclaveCycleCode: `AC-${nowTag}-01`,
      equipmentId: '',
      expiresAt: '',
      notes: '',
    });
    setBatchDeductions([]);
    setBatchDrawerOpen(true);
  };

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setBatchSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const stockDeductions = batchDeductions
        .filter((d) => d.inventoryLotId && Number(d.quantity) > 0)
        .map((d) => ({
          inventoryLotId: d.inventoryLotId,
          quantity: Number(d.quantity),
          unitText: d.unitText.trim() || undefined,
        }));
      const res = await createMediaBatchApi({
        batchCode: batchForm.batchCode.trim(),
        recipeId: batchForm.recipeId,
        preparedVolumeMl: Number(batchForm.preparedVolumeMl),
        measuredPh: batchForm.measuredPh ? Number(batchForm.measuredPh) : null,
        autoclaveTempC: batchForm.autoclaveTempC ? Number(batchForm.autoclaveTempC) : null,
        autoclaveDurationMin: batchForm.autoclaveDurationMin
          ? Number(batchForm.autoclaveDurationMin)
          : null,
        autoclaveCycleCode: batchForm.autoclaveCycleCode.trim() || null,
        equipmentId: batchForm.equipmentId || null,
        expiresAt: batchForm.expiresAt ? new Date(batchForm.expiresAt).toISOString() : null,
        notes: batchForm.notes.trim() || null,
        stockDeductions,
      });
      setBatchDrawerOpen(false);
      setSuccessMsg(
        t('mediaRecipes.success.batchCreated', {
          code: res.batch.batchCode,
          volume: res.batch.preparedVolumeMl,
          stockSuffix:
            res.batch.stockUsages.length > 0
              ? t('mediaRecipes.success.stockDeductionSuffix', {
                  count: res.batch.stockUsages.length,
                })
              : '',
        })
      );
      await loadCoreData();
      await loadReferenceOptions();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('mediaRecipes.error.batchCreateFailed'));
    } finally {
      setBatchSubmitting(false);
    }
  };

  const batchFormRecipe = useMemo(
    () => recipes.find((r) => r.id === batchForm.recipeId) ?? null,
    [recipes, batchForm.recipeId]
  );

  const batchPreviewScaled = useMemo(() => {
    if (!batchFormRecipe) return [];
    const vol = Number(batchForm.preparedVolumeMl);
    if (!Number.isFinite(vol) || vol <= 0) return [];
    const factor = vol / 1000;
    return batchFormRecipe.ingredients.map((i) => ({
      ...i,
      scaledAmount: Math.round((i.amountPerLiter * factor + Number.EPSILON) * 10000) / 10000,
    }));
  }, [batchFormRecipe, batchForm.preparedVolumeMl]);

  return (
    <div data-testid="media-recipes-panel" className="media-recipes-panel">
      <div className="phase3b-top-tabs">
        <button
          type="button"
          className={`detail-subtab-btn ${subView === 'recipes' ? 'active' : ''}`}
          data-testid="media-subtab-recipes"
          onClick={() => setSubView('recipes')}
        >
          {t('mediaRecipes.subtab.recipes', {
            recipes: recipes.length,
            batches: batches.length,
          })}
        </button>
        <button
          type="button"
          className={`detail-subtab-btn ${subView === 'contamination' ? 'active' : ''}`}
          data-testid="media-subtab-contamination"
          onClick={() => setSubView('contamination')}
        >
          {t('mediaRecipes.subtab.contamination')}
        </button>
        {canWrite && subView === 'recipes' && (
          <div className="media-top-actions">
            <button
              type="button"
              className="secondary-btn"
              data-testid="new-media-recipe-btn"
              onClick={() => setRecipeDrawerOpen(true)}
            >
              {t('mediaRecipes.btn.newCustomRecipe')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="new-media-batch-btn"
              disabled={recipes.length === 0}
              onClick={() => openPrepareBatchDrawer(selectedRecipe)}
            >
              {t('mediaRecipes.btn.prepareBatch')}
            </button>
          </div>
        )}
      </div>

      {errorMsg && <div className="error-banner">{errorMsg}</div>}
      {successMsg && <div className="success-banner">{successMsg}</div>}

      {subView === 'recipes' && (
        <>
          {/* Standard Presets */}
          {presets.length > 0 && (
            <div>
              <h4 className="media-section-heading">{t('mediaRecipes.presets.heading')}</h4>
              <div className="media-preset-grid">
                {presets.map((p) => (
                  <div key={p.key} className="media-preset-card" data-testid={`media-preset-${p.key}`}>
                    <div>
                      <div className="media-preset-top">
                        <strong className="mono-code">{p.key}</strong>
                        <span className="small-text muted tabular-nums">
                          {t('mediaRecipes.presets.params', {
                            ph: p.targetPh.toFixed(2),
                            temp: p.autoclaveTempC,
                            duration: p.autoclaveDurationMin,
                          })}
                        </span>
                      </div>
                      <div className="media-preset-name">{p.name}</div>
                      <div className="small-text muted media-preset-meta">
                        {t('mediaRecipes.presets.ingredientSummary', {
                          count: p.ingredients.length,
                          gellingAgent: p.gellingAgent,
                        })}
                      </div>
                    </div>
                    {canWrite && (
                      <button
                        type="button"
                        className="secondary-btn"
                        data-testid={`apply-preset-${p.key}-btn`}
                        onClick={() => void handleCreateFromPreset(p)}
                      >
                        {t('mediaRecipes.presets.createFromPresetBtn', { key: p.key })}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recipe Library + Live Scaler */}
          <div className="media-split-grid">
            <div className="panel panel-compact">
              <h4 className="media-section-heading">
                {t('mediaRecipes.list.heading', { count: recipes.length })}
              </h4>
              {loading ? (
                <p className="muted small-text">{t('mediaRecipes.loading')}</p>
              ) : recipes.length === 0 ? (
                <p className="muted small-text">{t('mediaRecipes.list.empty')}</p>
              ) : (
                <div className="media-card-list">
                  {recipes.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={`media-recipe-card ${selectedRecipeId === r.id ? 'active' : ''}`}
                      data-testid={`media-recipe-card-${r.code}`}
                      onClick={() => {
                        setSelectedRecipeId(r.id);
                        setServerPreview(null);
                      }}
                    >
                      <div className="media-card-top">
                        <strong className="mono-code">{r.code}</strong>
                        <span className="small-text muted">{r.baseFormula}</span>
                      </div>
                      <div className="media-card-name">{r.name}</div>
                      <div className="small-text muted tabular-nums">
                        {t('mediaRecipes.list.cardMeta', {
                          ph: r.targetPh ?? '-',
                          ingredients: r.ingredients.length,
                          batches: r.batchCount,
                        })}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="panel">
              {selectedRecipe ? (
                <div className="media-detail-stack">
                  <div className="media-detail-header">
                    <div>
                      <div className="small-text muted mono-code">
                        {selectedRecipe.code} • {t(FORMULA_KEYS[selectedRecipe.baseFormula])}
                      </div>
                      <h4 className="media-detail-title">{selectedRecipe.name}</h4>
                    </div>
                    {canWrite && (
                      <div className="sample-row-actions">
                        <button
                          type="button"
                          className="primary-btn"
                          data-testid="prepare-batch-from-recipe-btn"
                          onClick={() => openPrepareBatchDrawer(selectedRecipe)}
                        >
                          {t('mediaRecipes.detail.prepareBatchFromRecipeBtn')}
                        </button>
                        {isLabAdmin && (
                          <>
                            <button
                              type="button"
                              className="secondary-btn"
                              data-testid="media-recipe-edit-btn"
                              onClick={() => {
                                setEditRecipeForm({
                                  name: selectedRecipe.name,
                                  targetPh: selectedRecipe.targetPh !== null ? String(selectedRecipe.targetPh) : '',
                                  gellingAgent: selectedRecipe.gellingAgent ?? '',
                                  notes: selectedRecipe.notes ?? '',
                                });
                                setEditRecipeOpen(true);
                              }}
                            >
                              {t('adminCrud.actions.edit')}
                            </button>
                            <button
                              type="button"
                              className="ui-btn-danger"
                              data-testid="media-recipe-delete-btn"
                              onClick={() =>
                                setDeleteTarget({
                                  kind: 'recipe',
                                  id: selectedRecipe.id,
                                  label: `${selectedRecipe.code} — ${selectedRecipe.name}`,
                                  isActive: selectedRecipe.isActive,
                                })
                              }
                            >
                              {t('adminCrud.actions.delete')}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="media-detail-meta-row">
                    <span>
                      <strong>{t('mediaRecipes.detail.targetPhLabel')}</strong> {selectedRecipe.targetPh ?? '-'}
                    </span>
                    <span>
                      <strong>{t('mediaRecipes.detail.autoclaveLabel')}</strong>{' '}
                      {t('mediaRecipes.detail.autoclaveValue', {
                        temp: selectedRecipe.autoclaveTempC,
                        duration: selectedRecipe.autoclaveDurationMin,
                      })}
                    </span>
                    <span>
                      <strong>{t('mediaRecipes.detail.gellingAgentLabel')}</strong> {selectedRecipe.gellingAgent || '-'}
                    </span>
                  </div>

                  {/* Live Volume Scaler */}
                  <div className="ui-subcard media-scaler-box">
                    <div className="media-scaler-controls">
                      <label htmlFor="media-scale-volume-input" className="media-scaler-label">
                        {t('mediaRecipes.scaler.targetVolumeLabel')}
                      </label>
                      <input
                        id="media-scale-volume-input"
                        data-testid="media-scale-volume-input"
                        type="number"
                        min={1}
                        step={50}
                        className="media-scaler-input"
                        value={scaleVolumeMl}
                        onChange={(e) => {
                          setScaleVolumeMl(e.target.value);
                          setServerPreview(null);
                        }}
                      />
                      <span className="small-text muted tabular-nums">
                        {t('mediaRecipes.scaler.scaleFactor', {
                          factor: (parsedScaleVol / 1000).toFixed(3),
                        })}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="secondary-btn"
                      data-testid="media-scale-verify-btn"
                      onClick={() => void handleServerScale()}
                    >
                      {t('mediaRecipes.scaler.verifyBtn')}
                    </button>
                  </div>

                  {serverPreview && (
                    <div className="small-text media-scaler-verified" data-testid="server-scale-verified">
                      {t('mediaRecipes.scaler.serverVerified', {
                        volume: serverPreview.targetVolumeMl,
                        factor: serverPreview.scaleFactor,
                        count: serverPreview.scaledIngredients.length,
                      })}
                    </div>
                  )}

                  <div className="table-wrap">
                    <table data-testid="scaled-ingredients-table">
                      <thead>
                        <tr>
                          <th>{t('mediaRecipes.scaler.colIngredient')}</th>
                          <th>{t('mediaRecipes.scaler.colRole')}</th>
                          <th className="col-numeric">{t('mediaRecipes.scaler.colPerLiter')}</th>
                          <th className="col-numeric">{t('mediaRecipes.scaler.colScaled', { volume: parsedScaleVol })}</th>
                          <th>{t('mediaRecipes.scaler.colAddTiming')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {liveScaledIngredients.map((ing) => (
                          <tr key={ing.id}>
                            <td>
                              <strong>{ing.ingredientName}</strong>
                              {ing.inventoryItemCode && (
                                <div className="small-text muted mono-code">{ing.inventoryItemCode}</div>
                              )}
                            </td>
                            <td>{ROLE_KEYS[ing.role] ? t(ROLE_KEYS[ing.role]) : ing.role}</td>
                            <td className="mono-code col-numeric">
                              {ing.amountPerLiter} {ing.unitText}/L
                            </td>
                            <td className="mono-code col-numeric media-scaled-amount">
                              {ing.scaledAmount} {ing.unitText}
                            </td>
                            <td>{TIMING_KEYS[ing.addTiming] ? t(TIMING_KEYS[ing.addTiming]) : ing.addTiming}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p className="muted">{t('mediaRecipes.detail.selectPrompt')}</p>
              )}
            </div>
          </div>

          {/* Prepared Media Batches */}
          <div className="panel">
            <h4 className="media-batches-heading">
              {t('mediaRecipes.batches.heading', { count: batches.length })}
            </h4>
            {batches.length === 0 ? (
              <p className="muted small-text">{t('mediaRecipes.batches.empty')}</p>
            ) : (
              <div className="table-wrap">
                <table data-testid="media-batches-table">
                  <thead>
                    <tr>
                      <th>{t('mediaRecipes.batches.colBatchCode')}</th>
                      <th>{t('mediaRecipes.batches.colRecipe')}</th>
                      <th className="col-numeric">{t('mediaRecipes.batches.colVolume')}</th>
                      <th className="col-numeric">{t('mediaRecipes.batches.colMeasuredPh')}</th>
                      <th>{t('mediaRecipes.batches.colAutoclaveCycle')}</th>
                      <th>{t('mediaRecipes.batches.colStockDeduction')}</th>
                      <th className="col-numeric">{t('mediaRecipes.batches.colCultureContaminated')}</th>
                      <th>{t('mediaRecipes.batches.colStatus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batches.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <strong className="mono-code">{b.batchCode}</strong>
                          <div className="small-text muted">{b.preparedByName}</div>
                        </td>
                        <td>
                          <div>{b.recipeName}</div>
                          <div className="small-text muted mono-code">{b.recipeCode}</div>
                        </td>
                        <td className="mono-code col-numeric">{b.preparedVolumeMl}</td>
                        <td className="mono-code col-numeric">{b.measuredPh ?? '-'}</td>
                        <td>
                          <span className="mono-code">{b.autoclaveCycleCode || '-'}</span>
                          <div className="small-text muted tabular-nums">
                            {t('mediaRecipes.batches.autoclaveMeta', {
                              temp: b.autoclaveTempC ?? '-',
                              duration: b.autoclaveDurationMin ?? '-',
                            })}
                          </div>
                        </td>
                        <td>
                          {b.stockUsages.length === 0 ? (
                            <span className="muted small-text">—</span>
                          ) : (
                            b.stockUsages.map((u) => (
                              <div key={u.id} className="small-text mono-code">
                                {u.lotNumber}: -{u.deductedQuantity} {u.unitText}
                              </div>
                            ))
                          )}
                        </td>
                        <td className="mono-code col-numeric">
                          {b.cultureCount} /{' '}
                          <span className={b.contaminatedCultureCount > 0 ? 'media-contam-count-danger' : ''}>
                            {b.contaminatedCultureCount}
                          </span>
                        </td>
                        <td>
                          <div className="sample-row-actions">
                            {canWrite ? (
                              <select
                                aria-label={t('mediaRecipes.batches.statusAria', { batchCode: b.batchCode })}
                                value={b.status}
                                onChange={async (e) => {
                                  await updateMediaBatchApi(b.id, { status: e.target.value as MediaBatchStatus });
                                  await loadCoreData();
                                }}
                              >
                                {Object.entries(BATCH_STATUS_KEYS).map(([k, key]) => (
                                  <option key={k} value={k}>
                                    {t(key)}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              BATCH_STATUS_KEYS[b.status] ? t(BATCH_STATUS_KEYS[b.status]) : b.status
                            )}
                            {isLabAdmin && (
                              <button
                                type="button"
                                className="ui-btn-danger"
                                data-testid={`media-batch-delete-${b.batchCode}`}
                                onClick={() =>
                                  setDeleteTarget({
                                    kind: 'batch',
                                    id: b.id,
                                    label: b.batchCode,
                                    status: b.status,
                                  })
                                }
                              >
                                {t('adminCrud.actions.delete')}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {subView === 'contamination' && (
        <div data-testid="contamination-analytics-view" className="media-contam-view">
          <div className="filter-bar media-contam-filter-bar">
            <select value={filterRecipeId} onChange={(e) => setFilterRecipeId(e.target.value)}>
              <option value="">{t('mediaRecipes.analytics.allRecipes')}</option>
              {recipes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} — {r.name}
                </option>
              ))}
            </select>
            <select value={filterBatchId} onChange={(e) => setFilterBatchId(e.target.value)}>
              <option value="">{t('mediaRecipes.analytics.allBatches')}</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.batchCode}
                </option>
              ))}
            </select>
            <select value={filterAgent} onChange={(e) => setFilterAgent(e.target.value)}>
              <option value="">{t('mediaRecipes.analytics.allAgents')}</option>
              {Object.entries(CONTAMINATION_AGENT_KEYS).map(([k, key]) => (
                <option key={k} value={k}>
                  {t(key)}
                </option>
              ))}
            </select>
            <input type="date" value={filterDateFrom} onChange={(e) => setFilterDateFrom(e.target.value)} aria-label={t('mediaRecipes.analytics.dateFromAria')} />
            <input type="date" value={filterDateTo} onChange={(e) => setFilterDateTo(e.target.value)} aria-label={t('mediaRecipes.analytics.dateToAria')} />
            <button type="button" className="secondary-btn" onClick={() => void loadContaminationAnalytics()}>
              {t('mediaRecipes.analytics.filterBtn')}
            </button>
          </div>

          {analyticsLoading && !analytics ? (
            <p className="muted">{t('mediaRecipes.analytics.loading')}</p>
          ) : analytics ? (
            <>
              <div className="media-kpi-grid">
                <div className="media-kpi-card">
                  <span className="media-kpi-label">{t('mediaRecipes.analytics.kpiTotalCultures')}</span>
                  <span className="media-kpi-value" data-testid="kpi-total-cultures">
                    {analytics.summary.totalCultures}
                  </span>
                </div>
                <div className="media-kpi-card">
                  <span className="media-kpi-label">{t('mediaRecipes.analytics.kpiContaminatedCultures')}</span>
                  <span className="media-kpi-value danger" data-testid="kpi-contaminated-cultures">
                    {analytics.summary.contaminatedCultures}
                  </span>
                </div>
                <div className="media-kpi-card">
                  <span className="media-kpi-label">{t('mediaRecipes.analytics.kpiCleanCultures')}</span>
                  <span className="media-kpi-value success">{analytics.summary.cleanCultures}</span>
                </div>
                <div className="media-kpi-card">
                  <span className="media-kpi-label">{t('mediaRecipes.analytics.kpiContaminationRate')}</span>
                  <span
                    className={`media-kpi-value ${analytics.summary.contaminationRatePct > 10 ? 'danger' : ''}`}
                    data-testid="kpi-contamination-rate"
                  >
                    {t('mediaRecipes.analytics.ratePercent', {
                      rate: analytics.summary.contaminationRatePct.toFixed(1),
                    })}
                  </span>
                </div>
              </div>

              <div className="contamination-charts-grid">
                <InlineHorizontalBarChart
                  title={t('mediaRecipes.analytics.chartByAgentTitle')}
                  testId="chart-by-agent"
                  emptyText={t('mediaRecipes.analytics.chartByAgentEmpty')}
                  data={analytics.byAgent.map((a, idx) => ({
                    label: CONTAMINATION_AGENT_KEYS[a.agent] ? t(CONTAMINATION_AGENT_KEYS[a.agent]) : a.agent,
                    value: a.count,
                    maxValue: Math.max(...analytics.byAgent.map((x) => x.count), 1),
                    meta: t('mediaRecipes.analytics.agentMeta', {
                      count: a.count,
                      share: a.shareOfContaminatedPct.toFixed(0),
                    }),
                    color: `var(--chart-series-${(idx % 8) + 1})`,
                  }))}
                />

                <InlineHorizontalBarChart
                  title={t('mediaRecipes.analytics.chartByBatchTitle')}
                  testId="chart-by-batch"
                  emptyText={t('mediaRecipes.analytics.chartByBatchEmpty')}
                  data={analytics.byBatch.slice(0, 8).map((b) => ({
                    label: b.batchCode,
                    value: b.contaminationRatePct,
                    maxValue: 100,
                    meta: t('mediaRecipes.analytics.rateMeta', {
                      rate: b.contaminationRatePct.toFixed(1),
                      contaminated: b.contaminatedCultures,
                      total: b.totalCultures,
                    }),
                    color: b.contaminationRatePct >= 20 ? 'var(--chart-outlier)' : 'var(--chart-series-2)',
                  }))}
                />

                <InlineHorizontalBarChart
                  title={t('mediaRecipes.analytics.chartByCycleTitle')}
                  testId="chart-by-cycle"
                  emptyText={t('mediaRecipes.analytics.chartByCycleEmpty')}
                  data={analytics.byAutoclaveCycle.slice(0, 8).map((c) => ({
                    label: c.cycleCode,
                    value: c.contaminationRatePct,
                    maxValue: 100,
                    meta: t('mediaRecipes.analytics.rateMeta', {
                      rate: c.contaminationRatePct.toFixed(1),
                      contaminated: c.contaminatedCultures,
                      total: c.totalCultures,
                    }),
                    color: c.contaminationRatePct >= 20 ? 'var(--chart-outlier)' : 'var(--chart-series-4)',
                  }))}
                />

                <InlineHorizontalBarChart
                  title={t('mediaRecipes.analytics.chartBySubcultureTitle')}
                  testId="chart-by-subculture"
                  emptyText={t('mediaRecipes.analytics.chartBySubcultureEmpty')}
                  data={analytics.bySubcultureCount.map((s) => ({
                    label: s.label,
                    value: s.contaminationRatePct,
                    maxValue: 100,
                    meta: t('mediaRecipes.analytics.rateMeta', {
                      rate: s.contaminationRatePct.toFixed(1),
                      contaminated: s.contaminatedCultures,
                      total: s.totalCultures,
                    }),
                    color: 'var(--chart-series-3)',
                  }))}
                />

                <InlineHorizontalBarChart
                  title={t('mediaRecipes.analytics.chartByRecipeTitle')}
                  testId="chart-by-recipe"
                  emptyText={t('mediaRecipes.analytics.chartByRecipeEmpty')}
                  data={analytics.byRecipe.slice(0, 8).map((r) => ({
                    label: r.recipeCode,
                    value: r.contaminationRatePct,
                    maxValue: 100,
                    meta: t('mediaRecipes.analytics.rateMeta', {
                      rate: r.contaminationRatePct.toFixed(1),
                      contaminated: r.contaminatedCultures,
                      total: r.totalCultures,
                    }),
                    color: 'var(--chart-series-1)',
                  }))}
                />

                <InlineHorizontalBarChart
                  title={t('mediaRecipes.analytics.chartByOperatorTitle')}
                  testId="chart-by-operator"
                  emptyText={t('mediaRecipes.analytics.chartByOperatorEmpty')}
                  data={analytics.byOperator.slice(0, 8).map((o) => ({
                    label: o.operatorName,
                    value: o.contaminationRatePct,
                    maxValue: 100,
                    meta: t('mediaRecipes.analytics.rateMeta', {
                      rate: o.contaminationRatePct.toFixed(1),
                      contaminated: o.contaminatedCultures,
                      total: o.totalCultures,
                    }),
                    color: 'var(--chart-series-6)',
                  }))}
                />
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* Custom Recipe Drawer */}
      <Drawer
        open={recipeDrawerOpen}
        onClose={() => setRecipeDrawerOpen(false)}
        title={t('mediaRecipes.recipeDrawer.title')}
        subtitle={t('mediaRecipes.recipeDrawer.subtitle')}
        size="lg"
        footer={
          <div className="media-drawer-footer">
            <button type="button" className="secondary-btn" onClick={() => setRecipeDrawerOpen(false)}>
              {t('mediaRecipes.recipeDrawer.cancelBtn')}
            </button>
            <button
              type="submit"
              form="create-media-recipe-form"
              className="primary-btn"
              disabled={recipeSubmitting || !recipeForm.code.trim() || !recipeForm.name.trim()}
            >
              {recipeSubmitting ? t('mediaRecipes.recipeDrawer.savingBtn') : t('mediaRecipes.recipeDrawer.saveBtn')}
            </button>
          </div>
        }
      >
        <form id="create-media-recipe-form" onSubmit={(e) => void handleCreateCustomRecipe(e)} className="media-drawer-form">
          <div className="media-drawer-row-2">
            <label>
              {t('mediaRecipes.recipeDrawer.codeLabel')}
              <input
                type="text"
                required
                placeholder={t('mediaRecipes.recipeDrawer.codePlaceholder')}
                value={recipeForm.code}
                onChange={(e) => setRecipeForm((f) => ({ ...f, code: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.recipeDrawer.baseFormulaLabel')}
              <select
                value={recipeForm.baseFormula}
                onChange={(e) => setRecipeForm((f) => ({ ...f, baseFormula: e.target.value as MediaBaseFormula }))}
              >
                {Object.entries(FORMULA_KEYS).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {t('mediaRecipes.recipeDrawer.nameLabel')}
            <input
              type="text"
              required
              placeholder={t('mediaRecipes.recipeDrawer.namePlaceholder')}
              value={recipeForm.name}
              onChange={(e) => setRecipeForm((f) => ({ ...f, name: e.target.value }))}
            />
          </label>
          <div className="media-drawer-row-3">
            <label>
              {t('mediaRecipes.recipeDrawer.targetPhLabel')}
              <input
                type="number"
                step="0.05"
                min={0}
                max={14}
                value={recipeForm.targetPh}
                onChange={(e) => setRecipeForm((f) => ({ ...f, targetPh: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.recipeDrawer.autoclaveTempLabel')}
              <input
                type="number"
                value={recipeForm.autoclaveTempC}
                onChange={(e) => setRecipeForm((f) => ({ ...f, autoclaveTempC: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.recipeDrawer.autoclaveDurationLabel')}
              <input
                type="number"
                value={recipeForm.autoclaveDurationMin}
                onChange={(e) => setRecipeForm((f) => ({ ...f, autoclaveDurationMin: e.target.value }))}
              />
            </label>
          </div>
          <label>
            {t('mediaRecipes.recipeDrawer.gellingAgentLabel')}
            <input
              type="text"
              value={recipeForm.gellingAgent}
              onChange={(e) => setRecipeForm((f) => ({ ...f, gellingAgent: e.target.value }))}
            />
          </label>
          <div>
            <div className="media-drawer-section-head">
              <strong>{t('mediaRecipes.recipeDrawer.ingredientsHeading')}</strong>
              <button
                type="button"
                className="secondary-btn"
                onClick={() =>
                  setRecipeIngredients((prev) => [
                    ...prev,
                    {
                      ingredientName: '',
                      role: 'pgr',
                      amountPerLiter: 1,
                      unitText: 'mg',
                      addTiming: 'pre_autoclave',
                      sortOrder: prev.length + 1,
                    },
                  ])
                }
              >
                {t('mediaRecipes.recipeDrawer.addIngredientBtn')}
              </button>
            </div>
            <div className="media-drawer-rows">
              {recipeIngredients.map((ing, idx) => (
                <div key={idx} className="media-ingredient-row">
                  <input
                    type="text"
                    placeholder={t('mediaRecipes.recipeDrawer.ingredientNamePlaceholder')}
                    value={ing.ingredientName}
                    onChange={(e) =>
                      setRecipeIngredients((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, ingredientName: e.target.value } : row))
                      )
                    }
                  />
                  <select
                    value={ing.role}
                    onChange={(e) =>
                      setRecipeIngredients((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, role: e.target.value as MediaIngredientRole } : row))
                      )
                    }
                  >
                    {Object.entries(ROLE_KEYS).map(([k, key]) => (
                      <option key={k} value={k}>
                        {t(key)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    min={0.0001}
                    value={ing.amountPerLiter}
                    onChange={(e) =>
                      setRecipeIngredients((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, amountPerLiter: Number(e.target.value) } : row))
                      )
                    }
                  />
                  <input
                    type="text"
                    placeholder={t('mediaRecipes.recipeDrawer.unitPlaceholder')}
                    value={ing.unitText}
                    onChange={(e) =>
                      setRecipeIngredients((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, unitText: e.target.value } : row))
                      )
                    }
                  />
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => setRecipeIngredients((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </div>
          <label>
            {t('mediaRecipes.recipeDrawer.notesLabel')}
            <textarea
              rows={2}
              value={recipeForm.notes}
              onChange={(e) => setRecipeForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </label>
        </form>
      </Drawer>

      {/* Prepare Media Batch Drawer */}
      <Drawer
        open={batchDrawerOpen}
        onClose={() => setBatchDrawerOpen(false)}
        title={t('mediaRecipes.batchDrawer.title')}
        subtitle={t('mediaRecipes.batchDrawer.subtitle')}
        size="lg"
        footer={
          <div className="media-drawer-footer">
            <button type="button" className="secondary-btn" onClick={() => setBatchDrawerOpen(false)}>
              {t('mediaRecipes.batchDrawer.cancelBtn')}
            </button>
            <button
              type="submit"
              form="create-media-batch-form"
              className="primary-btn"
              data-testid="submit-media-batch-btn"
              disabled={batchSubmitting || !batchForm.batchCode.trim() || !batchForm.recipeId}
            >
              {batchSubmitting ? t('mediaRecipes.batchDrawer.submittingBtn') : t('mediaRecipes.batchDrawer.submitBtn')}
            </button>
          </div>
        }
      >
        <form id="create-media-batch-form" onSubmit={(e) => void handleCreateBatch(e)} className="media-drawer-form">
          <div className="media-drawer-row-2">
            <label>
              {t('mediaRecipes.batchDrawer.batchCodeLabel')}
              <input
                type="text"
                required
                data-testid="batch-code-input"
                value={batchForm.batchCode}
                onChange={(e) => setBatchForm((f) => ({ ...f, batchCode: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.batchDrawer.recipeLabel')}
              <select
                required
                data-testid="batch-recipe-select"
                value={batchForm.recipeId}
                onChange={(e) => setBatchForm((f) => ({ ...f, recipeId: e.target.value }))}
              >
                <option value="">{t('mediaRecipes.batchDrawer.selectRecipe')}</option>
                {recipes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} — {r.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="media-drawer-row-3">
            <label>
              {t('mediaRecipes.batchDrawer.volumeLabel')}
              <input
                type="number"
                required
                min={1}
                step={50}
                data-testid="batch-volume-input"
                value={batchForm.preparedVolumeMl}
                onChange={(e) => setBatchForm((f) => ({ ...f, preparedVolumeMl: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.batchDrawer.measuredPhLabel')}
              <input
                type="number"
                step="0.05"
                min={0}
                max={14}
                value={batchForm.measuredPh}
                onChange={(e) => setBatchForm((f) => ({ ...f, measuredPh: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.batchDrawer.autoclaveCycleLabel')}
              <input
                type="text"
                placeholder={t('mediaRecipes.batchDrawer.autoclaveCyclePlaceholder')}
                data-testid="batch-autoclave-cycle-input"
                value={batchForm.autoclaveCycleCode}
                onChange={(e) => setBatchForm((f) => ({ ...f, autoclaveCycleCode: e.target.value }))}
              />
            </label>
          </div>

          <div className="media-drawer-row-3">
            <label>
              {t('mediaRecipes.batchDrawer.autoclaveTempLabel')}
              <input
                type="number"
                value={batchForm.autoclaveTempC}
                onChange={(e) => setBatchForm((f) => ({ ...f, autoclaveTempC: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.batchDrawer.autoclaveDurationLabel')}
              <input
                type="number"
                value={batchForm.autoclaveDurationMin}
                onChange={(e) => setBatchForm((f) => ({ ...f, autoclaveDurationMin: e.target.value }))}
              />
            </label>
            <label>
              {t('mediaRecipes.batchDrawer.equipmentLabel')}
              <select
                value={batchForm.equipmentId}
                onChange={(e) => setBatchForm((f) => ({ ...f, equipmentId: e.target.value }))}
              >
                <option value="">{t('mediaRecipes.batchDrawer.selectOptional')}</option>
                {equipmentList.map((eq) => (
                  <option key={eq.id} value={eq.id}>
                    {eq.equipmentCode} — {eq.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {batchPreviewScaled.length > 0 && (
            <div className="ui-subcard">
              <strong className="small-text">
                {t('mediaRecipes.batchDrawer.scaledWeightsHeading', {
                  volume: batchForm.preparedVolumeMl,
                })}
              </strong>
              <ul className="media-scaled-list">
                {batchPreviewScaled.map((i) => (
                  <li key={i.id}>
                    {i.ingredientName}: <strong className="mono-code">{i.scaledAmount} {i.unitText}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Atomic inventory lot deductions */}
          <div className="ui-subcard">
            <div className="media-drawer-section-head">
              <strong className="small-text">{t('mediaRecipes.batchDrawer.stockDeductionsHeading')}</strong>
              <button
                type="button"
                className="secondary-btn"
                data-testid="add-stock-deduction-btn"
                onClick={() =>
                  setBatchDeductions((prev) => [
                    ...prev,
                    {
                      inventoryLotId: availableLots[0]?.lot.id ?? '',
                      quantity: '1',
                      unitText: availableLots[0]?.lot.unit ?? 'g',
                    },
                  ])
                }
              >
                {t('mediaRecipes.batchDrawer.addStockLotBtn')}
              </button>
            </div>
            {batchDeductions.length === 0 ? (
              <p className="small-text muted media-empty-text">
                {t('mediaRecipes.batchDrawer.stockDeductionsHint')}
              </p>
            ) : (
              <div className="media-drawer-rows">
                {batchDeductions.map((ded, idx) => (
                  <div key={idx} className="media-deduction-row">
                    <select
                      value={ded.inventoryLotId}
                      onChange={(e) => {
                        const lotInfo = availableLots.find((x) => x.lot.id === e.target.value);
                        setBatchDeductions((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  inventoryLotId: e.target.value,
                                  unitText: lotInfo?.lot.unit ?? row.unitText,
                                }
                              : row
                          )
                        );
                      }}
                    >
                      <option value="">{t('mediaRecipes.batchDrawer.selectInventoryLot')}</option>
                      {availableLots.map((x) => (
                        <option key={x.lot.id} value={x.lot.id}>
                          {t('mediaRecipes.batchDrawer.inventoryLotOption', {
                            itemCode: x.itemCode,
                            lotNumber: x.lot.lotNumber,
                            qty: x.lot.currentQuantity,
                            unit: x.lot.unit,
                          })}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min={0.0001}
                      placeholder={t('mediaRecipes.batchDrawer.quantityPlaceholder')}
                      value={ded.quantity}
                      onChange={(e) =>
                        setBatchDeductions((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row))
                        )
                      }
                    />
                    <input
                      type="text"
                      placeholder={t('mediaRecipes.batchDrawer.unitPlaceholder')}
                      value={ded.unitText}
                      onChange={(e) =>
                        setBatchDeductions((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, unitText: e.target.value } : row))
                        )
                      }
                    />
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => setBatchDeductions((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <label>
            {t('mediaRecipes.batchDrawer.notesLabel')}
            <textarea
              rows={2}
              value={batchForm.notes}
              onChange={(e) => setBatchForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </label>
        </form>
      </Drawer>

      <Drawer
        open={editRecipeOpen && Boolean(selectedRecipe)}
        onClose={() => setEditRecipeOpen(false)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setEditRecipeOpen(false)}
              disabled={editRecipeSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="media-recipe-edit-save-btn"
              disabled={editRecipeSaving || !selectedRecipe || !editRecipeForm.name.trim()}
              onClick={async () => {
                if (!selectedRecipe) return;
                setEditRecipeSaving(true);
                try {
                  await updateMediaRecipeApi(selectedRecipe.id, {
                    name: editRecipeForm.name.trim(),
                    targetPh: editRecipeForm.targetPh.trim() ? Number(editRecipeForm.targetPh) : null,
                    gellingAgent: editRecipeForm.gellingAgent.trim() || null,
                    notes: editRecipeForm.notes.trim() || null,
                  });
                  setEditRecipeOpen(false);
                  await loadCoreData();
                } finally {
                  setEditRecipeSaving(false);
                }
              }}
            >
              {editRecipeSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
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
              value={editRecipeForm.name}
              onChange={(e) => setEditRecipeForm((prev) => ({ ...prev, name: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('mediaRecipes.detail.targetPhLabel')}</span>
            <input
              type="number"
              step="0.1"
              className="ui-input"
              value={editRecipeForm.targetPh}
              onChange={(e) => setEditRecipeForm((prev) => ({ ...prev, targetPh: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('mediaRecipes.detail.gellingAgentLabel')}</span>
            <input
              type="text"
              className="ui-input"
              value={editRecipeForm.gellingAgent}
              onChange={(e) => setEditRecipeForm((prev) => ({ ...prev, gellingAgent: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('adminCrud.fields.notes')}</span>
            <textarea
              className="ui-textarea"
              rows={3}
              value={editRecipeForm.notes}
              onChange={(e) => setEditRecipeForm((prev) => ({ ...prev, notes: e.target.value }))}
            />
          </label>
        </div>
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        itemLabel={deleteTarget?.label ?? ''}
        testIdPrefix="media"
        onConfirmDelete={async (force) => {
          if (!deleteTarget) return;
          if (deleteTarget.kind === 'recipe') {
            await deleteMediaRecipeApi(deleteTarget.id, force);
            setSelectedRecipeId(null);
          } else {
            await deleteMediaBatchApi(deleteTarget.id, force);
          }
          await loadCoreData();
        }}
        onArchiveInstead={
          deleteTarget?.kind === 'recipe' && deleteTarget.isActive
            ? async () => {
                await updateMediaRecipeApi(deleteTarget.id, { isActive: false });
                await loadCoreData();
              }
            : deleteTarget?.kind === 'batch' && deleteTarget.status !== 'discarded'
              ? async () => {
                  await updateMediaBatchApi(deleteTarget.id, { status: 'discarded' });
                  await loadCoreData();
                }
              : undefined
        }
      />
    </div>
  );
};

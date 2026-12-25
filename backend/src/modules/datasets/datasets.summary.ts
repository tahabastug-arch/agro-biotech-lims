import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { sanitizeCsvCell } from './datasets.csv.js';
import type {
  DatasetSummaryGroupByOption,
  DatasetSummaryResponse,
  DatasetSummaryTimePoint,
  DatasetVariableSummary,
  DescriptiveStatsResult,
  GroupDescriptiveStats,
  MeasurementDataOrigin,
  VariableDataType,
} from './datasets.types.js';

export const MAX_PLOT_VALUES_PER_GROUP = 500;
export const MAX_TIME_SERIES_POINTS_PER_VARIABLE = 1000;

/**
 * R Type-7 quantile (linear interpolation, matches R's default quantile(x, p, type = 7)).
 * Expects a non-empty sorted ascending array of finite numbers.
 */
export function computeQuantileType7(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) {
    throw new Error('Cannot compute quantile of empty array');
  }
  if (n === 1) {
    return sorted[0]!;
  }
  const clampedP = Math.max(0, Math.min(1, p));
  const h = (n - 1) * clampedP;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  const frac = h - lo;
  return sorted[lo]! + frac * (sorted[hi]! - sorted[lo]!);
}

/**
 * Pure descriptive statistics calculator for a numeric vector.
 * - Sample SD uses (n - 1) denominator; null when n < 2.
 * - SE = sd / sqrt(n); null when sd is null.
 * - Q1, Median, Q3 use R Type-7 linear interpolation; IQR = Q3 - Q1.
 * - CV% = (sd / |mean|) * 100 when mean !== 0 and sd !== null; else null.
 * - outOfRangeCount counts values strictly below lowerBound or strictly above upperBound.
 */
export function computeDescriptiveStats(
  rawValues: readonly number[],
  missingCount: number,
  bounds?: { lowerBound?: number | null; upperBound?: number | null }
): DescriptiveStatsResult {
  const finite = rawValues.filter((v) => Number.isFinite(v));
  const n = finite.length;
  const lowerBound = bounds?.lowerBound ?? null;
  const upperBound = bounds?.upperBound ?? null;

  if (n === 0) {
    return {
      n: 0,
      missingCount,
      mean: null,
      sd: null,
      se: null,
      median: null,
      q1: null,
      q3: null,
      iqr: null,
      min: null,
      max: null,
      cvPercent: null,
      outOfRangeCount: 0,
    };
  }

  const sorted = [...finite].sort((a, b) => a - b);
  let sum = 0;
  let outOfRangeCount = 0;
  for (const v of sorted) {
    sum += v;
    if (
      (lowerBound !== null && v < lowerBound) ||
      (upperBound !== null && v > upperBound)
    ) {
      outOfRangeCount += 1;
    }
  }

  const mean = sum / n;
  let sd: number | null = null;
  let se: number | null = null;
  if (n >= 2) {
    let sumSqDiff = 0;
    for (const v of sorted) {
      const diff = v - mean;
      sumSqDiff += diff * diff;
    }
    sd = Math.sqrt(sumSqDiff / (n - 1));
    se = sd / Math.sqrt(n);
  }

  const q1 = computeQuantileType7(sorted, 0.25);
  const median = computeQuantileType7(sorted, 0.5);
  const q3 = computeQuantileType7(sorted, 0.75);
  const iqr = q3 - q1;
  const min = sorted[0]!;
  const max = sorted[n - 1]!;
  const cvPercent = mean !== 0 && sd !== null ? (sd / Math.abs(mean)) * 100 : null;

  return {
    n,
    missingCount,
    mean,
    sd,
    se,
    median,
    q1,
    q3,
    iqr,
    min,
    max,
    cvPercent,
    outOfRangeCount,
  };
}

interface RawDatasetMeta {
  id: string;
  datasetCode: string;
  title: string;
  experimentCode: string | null;
}

interface RawVariableRow {
  id: string;
  variableCode: string;
  name: string;
  dataType: VariableDataType;
  unit: string | null;
  minValue: string | null;
  maxValue: string | null;
  sortOrder: number;
}

interface RawObservationRow {
  id: string;
  observationCode: string | null;
  experimentCode: string | null;
  experimentGroupName: string | null;
  groupType: string | null;
  treatmentName: string | null;
  treatmentDose: string | null;
  treatmentUnit: string | null;
  blockLabel: string | null;
  plotUnit: string | null;
  replicateNumber: number | null;
  replicateCode: string | null;
  sampleCode: string | null;
  factors: Record<string, unknown> | null;
  observedAt: string;
}

interface RawMeasurementRow {
  observationId: string;
  variableId: string;
  isMissing: boolean;
  valueInteger: string | null;
  valueNumeric: string | null;
  valueText: string | null;
  valueBoolean: boolean | null;
  valueDate: string | null;
  valueCategorical: string | null;
  measuredAt: string;
  dataOrigin: MeasurementDataOrigin;
}

async function loadDatasetSnapshotForRead(
  client: PoolClient,
  labId: string,
  datasetId: string
): Promise<{
  dataset: RawDatasetMeta;
  variables: RawVariableRow[];
  observations: RawObservationRow[];
  measurements: RawMeasurementRow[];
}> {
  const dsRes = await client.query<RawDatasetMeta>(
    `SELECT
       d.id,
       d.dataset_code AS "datasetCode",
       d.title,
       e.experiment_code AS "experimentCode"
     FROM public.scientific_datasets d
     LEFT JOIN public.experiments e ON e.id = d.experiment_id
     WHERE d.id = $1 AND d.lab_id = $2`,
    [datasetId, labId]
  );
  const dataset = dsRes.rows[0];
  if (!dataset) {
    throw new AppError(404, 'DATASET_NOT_FOUND', 'Veri seti bulunamadı.');
  }

  const varRes = await client.query<RawVariableRow>(
    `SELECT
       dv.id,
       dv.variable_code AS "variableCode",
       dv.name,
       dv.data_type AS "dataType",
       dv.unit,
       dv.min_value AS "minValue",
       dv.max_value AS "maxValue",
       dv.sort_order AS "sortOrder"
     FROM public.dataset_variables dv
     WHERE dv.lab_id = $1 AND dv.dataset_id = $2
     ORDER BY dv.sort_order ASC, dv.created_at ASC`,
    [labId, datasetId]
  );

  const obsRes = await client.query<RawObservationRow>(
    `SELECT
       o.id,
       o.observation_code AS "observationCode",
       e.experiment_code AS "experimentCode",
       eg.name AS "experimentGroupName",
       eg.group_type AS "groupType",
       eg.treatment_name AS "treatmentName",
       eg.treatment_dose::text AS "treatmentDose",
       eg.treatment_unit AS "treatmentUnit",
       COALESCE(eg.block_label, er.block_number::text) AS "blockLabel",
       COALESCE(er.experimental_unit_label, eg.experimental_unit) AS "plotUnit",
       er.replicate_number AS "replicateNumber",
       er.replicate_code AS "replicateCode",
       s.sample_code AS "sampleCode",
       eg.factors AS "factors",
       o.observed_at::text AS "observedAt"
     FROM public.dataset_observations o
     LEFT JOIN public.experiments e ON e.id = o.experiment_id
     LEFT JOIN public.experiment_groups eg ON eg.id = o.experiment_group_id
     LEFT JOIN public.experiment_replicates er ON er.id = o.experiment_replicate_id
     LEFT JOIN public.samples s ON s.id = o.sample_id
     WHERE o.lab_id = $1 AND o.dataset_id = $2 AND o.is_archived = false
     ORDER BY o.observed_at ASC, o.created_at ASC`,
    [labId, datasetId]
  );

  const measRes = await client.query<RawMeasurementRow>(
    `SELECT
       observation_id AS "observationId",
       variable_id AS "variableId",
       is_missing AS "isMissing",
       value_integer::text AS "valueInteger",
       value_numeric::text AS "valueNumeric",
       value_text AS "valueText",
       value_boolean AS "valueBoolean",
       value_date::text AS "valueDate",
       value_categorical AS "valueCategorical",
       measured_at::text AS "measuredAt",
       data_origin AS "dataOrigin"
     FROM public.dataset_measurements
     WHERE lab_id = $1 AND dataset_id = $2 AND is_deleted = false`,
    [labId, datasetId]
  );

  return {
    dataset,
    variables: varRes.rows,
    observations: obsRes.rows,
    measurements: measRes.rows,
  };
}

function extractNumericValue(
  variable: RawVariableRow,
  measurement: RawMeasurementRow | undefined
): number | null {
  if (!measurement || measurement.isMissing) {
    return null;
  }
  if (variable.dataType === 'integer' && measurement.valueInteger !== null) {
    const num = Number(measurement.valueInteger);
    return Number.isFinite(num) ? num : null;
  }
  if (variable.dataType === 'decimal' && measurement.valueNumeric !== null) {
    const num = Number(measurement.valueNumeric);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function extractStringValue(
  variable: RawVariableRow,
  measurement: RawMeasurementRow | undefined
): string | null {
  if (!measurement || measurement.isMissing) {
    return null;
  }
  switch (variable.dataType) {
    case 'categorical':
      return measurement.valueCategorical;
    case 'text':
      return measurement.valueText;
    case 'boolean':
      return measurement.valueBoolean !== null ? String(measurement.valueBoolean) : null;
    case 'date':
      return measurement.valueDate;
    case 'integer':
      return measurement.valueInteger;
    case 'decimal':
      return measurement.valueNumeric !== null ? String(Number(measurement.valueNumeric)) : null;
    default:
      return null;
  }
}

function buildAvailableGroupByOptions(
  observations: readonly RawObservationRow[],
  variables: readonly RawVariableRow[]
): DatasetSummaryGroupByOption[] {
  const options: DatasetSummaryGroupByOption[] = [];

  if (observations.some((o) => Boolean(o.experimentGroupName))) {
    options.push({ key: 'experiment_group', label: 'Deney Grubu', kind: 'builtin' });
  }
  if (observations.some((o) => Boolean(o.treatmentName))) {
    options.push({ key: 'treatment', label: 'İşlem / Uygulama', kind: 'builtin' });
  }
  if (observations.some((o) => Boolean(o.blockLabel))) {
    options.push({ key: 'block', label: 'Blok', kind: 'builtin' });
  }
  if (observations.some((o) => Boolean(o.sampleCode))) {
    options.push({ key: 'sample', label: 'Numune Kodu', kind: 'builtin' });
  }

  for (const v of variables) {
    if (v.dataType === 'categorical' || v.dataType === 'text' || v.dataType === 'boolean') {
      options.push({
        key: v.variableCode,
        label: `${v.name} (${v.variableCode})`,
        kind: 'variable',
      });
    }
  }

  return options;
}

function resolveGroupLabel(
  obs: RawObservationRow,
  groupBy: string | null,
  groupVariable: RawVariableRow | null,
  measLookup: Map<string, RawMeasurementRow>
): string {
  if (!groupBy) {
    return 'Tümü';
  }
  if (groupBy === 'experiment_group') {
    return obs.experimentGroupName?.trim() || 'Belirtilmemiş';
  }
  if (groupBy === 'treatment') {
    return obs.treatmentName?.trim() || 'Belirtilmemiş';
  }
  if (groupBy === 'block') {
    return obs.blockLabel?.trim() || 'Belirtilmemiş';
  }
  if (groupBy === 'sample') {
    return obs.sampleCode?.trim() || 'Belirtilmemiş';
  }
  if (groupVariable) {
    const m = measLookup.get(`${obs.id}:${groupVariable.id}`);
    const val = extractStringValue(groupVariable, m);
    return val?.trim() || 'Belirtilmemiş';
  }
  return 'Tümü';
}

export async function getAuthorizedDatasetSummary(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    datasetId: string;
    groupBy?: string | null;
    lowerBound?: number | null;
    upperBound?: number | null;
  }
): Promise<DatasetSummaryResponse> {
  if (
    params.lowerBound !== undefined &&
    params.lowerBound !== null &&
    params.upperBound !== undefined &&
    params.upperBound !== null &&
    params.lowerBound > params.upperBound
  ) {
    throw new AppError(
      400,
      'INVALID_TOLERANCE_BOUNDS',
      'Alt tolerans sınırı üst tolerans sınırından büyük olamaz.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const { dataset, variables, observations, measurements } =
        await loadDatasetSnapshotForRead(client, params.labId, params.datasetId);

      const measLookup = new Map<string, RawMeasurementRow>();
      for (const m of measurements) {
        measLookup.set(`${m.observationId}:${m.variableId}`, m);
      }

      const rawGroupBy = params.groupBy?.trim() || null;
      const builtinKeys = new Set(['experiment_group', 'treatment', 'block', 'sample']);
      let groupVariable: RawVariableRow | null = null;
      let resolvedGroupBy: string | null = null;
      let resolvedGroupByLabel: string | null = null;

      if (rawGroupBy) {
        if (builtinKeys.has(rawGroupBy)) {
          resolvedGroupBy = rawGroupBy;
          const builtinLabels: Record<string, string> = {
            experiment_group: 'Deney Grubu',
            treatment: 'İşlem / Uygulama',
            block: 'Blok',
            sample: 'Numune Kodu',
          };
          resolvedGroupByLabel = builtinLabels[rawGroupBy] ?? rawGroupBy;
        } else {
          const matchedVar = variables.find(
            (v) => v.variableCode === rawGroupBy || v.id === rawGroupBy
          );
          if (!matchedVar) {
            throw new AppError(
              400,
              'INVALID_GROUP_BY',
              `Gruplama değişkeni bulunamadı: ${rawGroupBy}`
            );
          }
          groupVariable = matchedVar;
          resolvedGroupBy = matchedVar.variableCode;
          resolvedGroupByLabel = `${matchedVar.name} (${matchedVar.variableCode})`;
        }
      }

      const numericVariables = variables.filter(
        (v) => v.dataType === 'integer' || v.dataType === 'decimal'
      );
      const dateVariable = variables.find((v) => v.dataType === 'date') ?? null;

      // Preserve deterministic group ordering
      const groupBuckets = new Map<string, RawObservationRow[]>();
      for (const obs of observations) {
        const label = resolveGroupLabel(obs, resolvedGroupBy, groupVariable, measLookup);
        let bucket = groupBuckets.get(label);
        if (!bucket) {
          bucket = [];
          groupBuckets.set(label, bucket);
        }
        bucket.push(obs);
      }

      const groupLabels = Array.from(groupBuckets.keys());
      const distinctTimestamps = new Set<string>();
      for (const obs of observations) {
        const ts = dateVariable
          ? (extractStringValue(dateVariable, measLookup.get(`${obs.id}:${dateVariable.id}`)) ?? obs.observedAt)
          : obs.observedAt;
        if (ts) distinctTimestamps.add(ts);
      }
      const hasTimeSeries = distinctTimestamps.size >= 2;

      const variableSummaries: DatasetVariableSummary[] = numericVariables.map((v) => {
        const varMin = v.minValue !== null ? Number(v.minValue) : null;
        const varMax = v.maxValue !== null ? Number(v.maxValue) : null;
        const effectiveLower =
          params.lowerBound !== undefined && params.lowerBound !== null
            ? params.lowerBound
            : varMin;
        const effectiveUpper =
          params.upperBound !== undefined && params.upperBound !== null
            ? params.upperBound
            : varMax;

        const allValues: number[] = [];
        let allMissing = 0;

        const groups: GroupDescriptiveStats[] = groupLabels.map((groupLabel) => {
          const groupObs = groupBuckets.get(groupLabel) ?? [];
          const vals: number[] = [];
          let missing = 0;
          for (const obs of groupObs) {
            const m = measLookup.get(`${obs.id}:${v.id}`);
            const num = extractNumericValue(v, m);
            if (num === null) {
              missing += 1;
            } else {
              vals.push(num);
              allValues.push(num);
            }
          }
          allMissing += missing;

          const stats = computeDescriptiveStats(vals, missing, {
            lowerBound: effectiveLower,
            upperBound: effectiveUpper,
          });
          const valuesTruncated = vals.length > MAX_PLOT_VALUES_PER_GROUP;
          const sampledValues = valuesTruncated
            ? vals.slice(0, MAX_PLOT_VALUES_PER_GROUP)
            : vals;

          return {
            groupLabel,
            ...stats,
            values: sampledValues,
            valuesTruncated,
          };
        });

        // If dataset has 0 observations, still compute an empty overall summary
        const overall = computeDescriptiveStats(allValues, allMissing, {
          lowerBound: effectiveLower,
          upperBound: effectiveUpper,
        });

        const timeSeries: DatasetSummaryTimePoint[] = [];
        let timeSeriesTruncated = false;
        for (const obs of observations) {
          const m = measLookup.get(`${obs.id}:${v.id}`);
          const num = extractNumericValue(v, m);
          if (num === null) continue;
          if (timeSeries.length >= MAX_TIME_SERIES_POINTS_PER_VARIABLE) {
            timeSeriesTruncated = true;
            break;
          }
          const dateVal = dateVariable
            ? extractStringValue(dateVariable, measLookup.get(`${obs.id}:${dateVariable.id}`))
            : null;
          const timestamp = dateVal ?? obs.observedAt;
          const outOfRange =
            (effectiveLower !== null && num < effectiveLower) ||
            (effectiveUpper !== null && num > effectiveUpper);
          timeSeries.push({
            observedAt: timestamp,
            value: num,
            groupLabel: resolveGroupLabel(obs, resolvedGroupBy, groupVariable, measLookup),
            observationCode: obs.observationCode,
            sampleCode: obs.sampleCode,
            outOfRange,
          });
        }

        // Ensure chronological order if dateVariable was used
        if (dateVariable && timeSeries.length > 1) {
          timeSeries.sort((a, b) => a.observedAt.localeCompare(b.observedAt));
        }

        return {
          variableId: v.id,
          variableCode: v.variableCode,
          name: v.name,
          dataType: v.dataType as 'integer' | 'decimal',
          unit: v.unit,
          appliedLowerBound: effectiveLower,
          appliedUpperBound: effectiveUpper,
          overall,
          groups,
          timeSeries,
          timeSeriesTruncated,
        };
      });

      return {
        datasetId: dataset.id,
        datasetCode: dataset.datasetCode,
        datasetTitle: dataset.title,
        experimentCode: dataset.experimentCode,
        observationCount: observations.length,
        groupBy: resolvedGroupBy,
        groupByLabel: resolvedGroupByLabel,
        lowerBound: params.lowerBound ?? null,
        upperBound: params.upperBound ?? null,
        hasTimeSeries,
        availableGroupByOptions: buildAvailableGroupByOptions(observations, variables),
        variables: variableSummaries,
      };
    }
  );
}

/**
 * Generates R (tidyverse/readr), SPSS, GraphPad Prism and Python (pandas)
 * compatible long-format (tidy) CSV or TSV export, or a descriptive summary CSV.
 * Uses UTF-8 BOM for Turkish Excel compatibility and RFC 4180 + formula-injection
 * protection while preserving negative numbers intact.
 */
export async function exportAuthorizedDatasetTidy(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    datasetId: string;
    format: 'csv' | 'tsv' | 'summary_csv';
    delimiter?: ',' | ';';
    groupBy?: string | null;
    lowerBound?: number | null;
    upperBound?: number | null;
  }
): Promise<{ fileName: string; contentType: string; content: string }> {
  if (params.format === 'summary_csv') {
    const delimiter: ',' | ';' = params.delimiter ?? ',';
    const summary = await getAuthorizedDatasetSummary(pool, {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
      datasetId: params.datasetId,
      groupBy: params.groupBy,
      lowerBound: params.lowerBound,
      upperBound: params.upperBound,
    });

    const headers = [
      'dataset_code',
      'variable_code',
      'variable_name',
      'unit',
      'group_by',
      'group',
      'n',
      'missing_count',
      'mean',
      'sd',
      'se',
      'median',
      'q1',
      'q3',
      'iqr',
      'min',
      'max',
      'cv_percent',
      'lower_bound',
      'upper_bound',
      'out_of_range_count',
    ];

    const lines: string[] = [
      headers.map((h) => sanitizeCsvCell(h, delimiter)).join(delimiter),
    ];

    for (const v of summary.variables) {
      const rowsToEmit =
        v.groups.length > 0
          ? v.groups
          : [
              {
                groupLabel: 'Tümü',
                ...v.overall,
              },
            ];
      for (const g of rowsToEmit) {
        const row: Array<string | number | boolean | null> = [
          summary.datasetCode,
          v.variableCode,
          v.name,
          v.unit,
          summary.groupBy ?? '',
          g.groupLabel,
          g.n,
          g.missingCount,
          g.mean,
          g.sd,
          g.se,
          g.median,
          g.q1,
          g.q3,
          g.iqr,
          g.min,
          g.max,
          g.cvPercent,
          v.appliedLowerBound,
          v.appliedUpperBound,
          g.outOfRangeCount,
        ];
        lines.push(row.map((c) => sanitizeCsvCell(c, delimiter)).join(delimiter));
      }
    }

    return {
      fileName: `${summary.datasetCode}-summary.csv`,
      contentType: 'text/csv; charset=utf-8',
      content: `\uFEFF${lines.join('\r\n')}`,
    };
  }

  const delimiter: ',' | ';' | '\t' =
    params.format === 'tsv' ? '\t' : (params.delimiter ?? ',');

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const { dataset, variables, observations, measurements } =
        await loadDatasetSnapshotForRead(client, params.labId, params.datasetId);

      const measLookup = new Map<string, RawMeasurementRow>();
      for (const m of measurements) {
        measLookup.set(`${m.observationId}:${m.variableId}`, m);
      }

      // Collect any dynamic experiment_groups.factors keys across observations
      const factorKeySet = new Set<string>();
      for (const obs of observations) {
        if (obs.factors && typeof obs.factors === 'object') {
          for (const key of Object.keys(obs.factors)) {
            factorKeySet.add(key);
          }
        }
      }
      const factorKeys = Array.from(factorKeySet).sort();

      const headers = [
        'dataset_code',
        'experiment_code',
        'observation_code',
        'sample_code',
        'experiment_group',
        'group_type',
        'treatment',
        'treatment_dose',
        'treatment_unit',
        'block',
        'plot_unit',
        'replicate_number',
        'replicate_code',
        ...factorKeys.map((k) => `factor_${k}`),
        'observed_at',
        'measured_at',
        'variable_code',
        'variable_name',
        'data_type',
        'unit',
        'value',
        'is_missing',
        'data_origin',
      ];

      const lines: string[] = [
        headers.map((h) => sanitizeCsvCell(h, delimiter)).join(delimiter),
      ];

      for (const obs of observations) {
        const factorValues = factorKeys.map((k) => {
          const raw = obs.factors?.[k];
          if (raw === null || raw === undefined) return '';
          return typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
        });

        for (const v of variables) {
          const m = measLookup.get(`${obs.id}:${v.id}`);
          const isMissing = !m || m.isMissing;
          let valueCell: string | number | boolean | null = '';

          if (!isMissing && m) {
            if (v.dataType === 'integer') {
              valueCell = m.valueInteger !== null ? Number(m.valueInteger) : '';
            } else if (v.dataType === 'decimal') {
              valueCell = m.valueNumeric !== null ? Number(m.valueNumeric) : '';
            } else if (v.dataType === 'boolean') {
              valueCell = m.valueBoolean;
            } else if (v.dataType === 'date') {
              valueCell = m.valueDate;
            } else if (v.dataType === 'categorical') {
              valueCell = m.valueCategorical;
            } else {
              valueCell = m.valueText;
            }
          }

          const row: Array<string | number | boolean | null> = [
            dataset.datasetCode,
            obs.experimentCode ?? dataset.experimentCode,
            obs.observationCode,
            obs.sampleCode,
            obs.experimentGroupName,
            obs.groupType,
            obs.treatmentName,
            obs.treatmentDose !== null ? Number(obs.treatmentDose) : null,
            obs.treatmentUnit,
            obs.blockLabel,
            obs.plotUnit,
            obs.replicateNumber,
            obs.replicateCode,
            ...factorValues,
            obs.observedAt,
            m?.measuredAt ?? '',
            v.variableCode,
            v.name,
            v.dataType,
            v.unit,
            valueCell,
            isMissing,
            m?.dataOrigin ?? '',
          ];

          lines.push(row.map((c) => sanitizeCsvCell(c, delimiter)).join(delimiter));
        }
      }

      const ext = params.format === 'tsv' ? 'tsv' : 'csv';
      const contentType =
        params.format === 'tsv'
          ? 'text/tab-separated-values; charset=utf-8'
          : 'text/csv; charset=utf-8';

      return {
        fileName: `${dataset.datasetCode}-tidy.${ext}`,
        contentType,
        content: `\uFEFF${lines.join('\r\n')}`,
      };
    }
  );
}

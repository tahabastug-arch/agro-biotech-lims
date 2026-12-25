import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchDatasetSummaryApi,
  getAnalysisArtifactDownloadUrl,
  getAnalysisByIdApi,
  getDatasetTidyExportUrl,
  listAnalysesApi,
  listDatasetsApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  AnalysisDetailItem,
  AnalysisSummaryItem,
  DatasetSummaryItem,
  DatasetSummaryResponse,
  DatasetVariableSummary,
} from '../types/api.js';

interface DataSummaryExportSectionProps {
  activeLab: ActiveLabContext;
  initialAnalysisId?: string;
  initialDatasetId?: string;
  onClearInitialFilters?: () => void;
  onNavigateToDataset?: (datasetId: string) => void;
  onNavigateToExperiment?: (experimentId: string) => void;
}

const SERIES_PALETTE = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)',
  'var(--chart-series-5)',
  'var(--chart-series-6)',
  'var(--chart-series-7)',
  'var(--chart-series-8)',
];

function formatStat(val: number | null | undefined, digits = 3): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (Number.isInteger(val)) return String(val);
  return Number(val.toFixed(digits)).toString();
}

function formatAxisTick(val: number): string {
  if (!Number.isFinite(val)) return '';
  const abs = Math.abs(val);
  if (abs >= 1000) return val.toFixed(0);
  if (abs >= 10) return Number(val.toFixed(1)).toString();
  return Number(val.toFixed(2)).toString();
}

function formatShortDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso.slice(0, 10);
  return new Date(parsed).toLocaleDateString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
  });
}

function deterministicJitter(index: number, spread: number): number {
  const raw = Math.sin((index + 1) * 12.9898) * 43758.5453;
  const frac = raw - Math.floor(raw); // [0, 1)
  return (frac - 0.5) * 2 * spread;
}

function computeYDomain(
  values: number[],
  lowerBound: number | null,
  upperBound: number | null
): [number, number] {
  const all = [...values];
  if (lowerBound !== null && Number.isFinite(lowerBound)) all.push(lowerBound);
  if (upperBound !== null && Number.isFinite(upperBound)) all.push(upperBound);
  if (all.length === 0) return [0, 1];
  let minVal = Math.min(...all);
  let maxVal = Math.max(...all);
  if (minVal === maxVal) {
    const pad = Math.abs(minVal) > 0 ? Math.abs(minVal) * 0.15 : 1;
    minVal -= pad;
    maxVal += pad;
  } else {
    const pad = (maxVal - minVal) * 0.1;
    minVal -= pad;
    maxVal += pad;
  }
  return [minVal, maxVal];
}

interface BoxHoverReadout {
  groupIndex: number;
  groupLabel: string;
  n: number;
  median: number | null;
  mean: number | null;
  iqr: number | null;
  pointValue?: number;
  pointOutOfRange?: boolean;
}

function BoxJitterSvgChart({
  variable,
  hasManualBounds = false,
}: {
  variable: DatasetVariableSummary;
  hasManualBounds?: boolean;
}) {
  const [hovered, setHovered] = useState<BoxHoverReadout | null>(null);
  const [fitTolerance, setFitTolerance] = useState<boolean>(hasManualBounds);

  useEffect(() => {
    setFitTolerance(hasManualBounds);
  }, [hasManualBounds, variable.variableId]);

  const groups = variable.groups;
  const width = 720;
  const height = 320;
  const pad = { top: 24, right: 28, bottom: 58, left: 68 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const allNumeric: number[] = [];
  for (const g of groups) {
    if (g.min !== null) allNumeric.push(g.min);
    if (g.max !== null) allNumeric.push(g.max);
    for (const v of g.values) allNumeric.push(v);
  }

  const lowerBound = variable.appliedLowerBound;
  const upperBound = variable.appliedUpperBound;
  const dataMin = allNumeric.length > 0 ? Math.min(...allNumeric) : 0;
  const dataMax = allNumeric.length > 0 ? Math.max(...allNumeric) : 1;
  const dataSpan = Math.max(dataMax - dataMin, Math.abs(dataMax) * 0.15, 1);

  const lowerNearOrExceeded =
    lowerBound !== null &&
    allNumeric.length > 0 &&
    (dataMin <= lowerBound || dataMin - lowerBound <= dataSpan * 0.6);
  const upperNearOrExceeded =
    upperBound !== null &&
    allNumeric.length > 0 &&
    (dataMax >= upperBound || upperBound - dataMax <= dataSpan * 0.6);

  const includeLower = lowerBound !== null && (fitTolerance || lowerNearOrExceeded);
  const includeUpper = upperBound !== null && (fitTolerance || upperNearOrExceeded);

  const [yMin, yMax] = computeYDomain(
    allNumeric,
    includeLower ? lowerBound : null,
    includeUpper ? upperBound : null
  );

  const lowerVisible = lowerBound !== null && lowerBound >= yMin && lowerBound <= yMax;
  const upperVisible = upperBound !== null && upperBound >= yMin && upperBound <= yMax;
  const upperOffScale = upperBound !== null && upperBound > yMax;
  const lowerOffScale = lowerBound !== null && lowerBound < yMin;
  const hasAnyTolerance = lowerBound !== null || upperBound !== null;

  const yScale = (val: number) =>
    pad.top + plotH - ((val - yMin) / (yMax - yMin)) * plotH;
  const clampPlotY = (y: number) => Math.max(pad.top, Math.min(pad.top + plotH, y));

  const tickCount = 5;
  const yTicks = Array.from({ length: tickCount + 1 }, (_, i) =>
    yMin + ((yMax - yMin) * i) / tickCount
  );

  const groupCount = Math.max(1, groups.length);
  const slotW = plotW / groupCount;
  const boxW = Math.min(48, Math.max(18, slotW * 0.36));
  const jitterSpread = Math.min(18, boxW * 0.38);

  const hasToleranceBand = lowerBound !== null && upperBound !== null;
  const bandTop = hasToleranceBand ? clampPlotY(yScale(upperBound)) : 0;
  const bandBottom = hasToleranceBand ? clampPlotY(yScale(lowerBound)) : 0;
  const unitSuffix = variable.unit ? ` ${variable.unit}` : '';

  return (
    <div className="chart-card">
      <div className="chart-header">
        <div className="chart-title-block">
          <h4 className="chart-title">
            Kutu &amp; Dağılım Grafiği — {variable.name}
            {variable.unit ? <span className="chart-unit"> ({variable.unit})</span> : ''}
          </h4>
          <div className="chart-legend">
            <span className="chart-legend-item chart-legend-primary">▬ Medyan</span>
            <span className="chart-legend-item chart-legend-mean">◆ Ortalama</span>
            <span className="chart-legend-item chart-legend-primary">● Normal</span>
            <span className="chart-legend-item chart-legend-outlier">● Sınır Dışı</span>
            {hasAnyTolerance && (
              <span className="chart-legend-item chart-legend-tolerance">┄ Tolerans</span>
            )}
          </div>
        </div>

        <div className="chart-header-controls">
          {hasAnyTolerance && (
            <label className="chart-scale-toggle" data-testid="box-fit-tolerance-toggle">
              <input
                type="checkbox"
                checked={fitTolerance}
                onChange={(e) => setFitTolerance(e.target.checked)}
              />
              <span>Tolerans ölçeğine sığdır</span>
            </label>
          )}

          <div
            className="chart-readout mono-code"
            data-testid="box-chart-hover-readout"
            aria-live="polite"
          >
          {hovered ? (
            <>
              <span className="chart-readout-label">{hovered.groupLabel}</span>
              <span className="chart-readout-sep">·</span>
              <span>n={hovered.n}</span>
              <span className="chart-readout-sep">·</span>
              <span>Med: {formatStat(hovered.median)}</span>
              <span className="chart-readout-sep">·</span>
              <span>Ort: {formatStat(hovered.mean)}</span>
              <span className="chart-readout-sep">·</span>
              <span>IQR: {formatStat(hovered.iqr)}</span>
              {hovered.pointValue !== undefined && (
                <>
                  <span className="chart-readout-sep">·</span>
                  <span
                    className={
                      hovered.pointOutOfRange
                        ? 'chart-readout-outlier'
                        : 'chart-readout-accent'
                    }
                  >
                    Ölçüm: {formatStat(hovered.pointValue)}
                    {unitSuffix}
                    {hovered.pointOutOfRange ? ' (Sınır Dışı)' : ''}
                  </span>
                </>
              )}
            </>
          ) : (
            <>
              <span className="chart-readout-label">Genel</span>
              <span className="chart-readout-sep">·</span>
              <span>n={variable.overall.n}</span>
              <span className="chart-readout-sep">·</span>
              <span>Med: {formatStat(variable.overall.median)}</span>
              <span className="chart-readout-sep">·</span>
              <span>Ort: {formatStat(variable.overall.mean)}</span>
              <span className="chart-readout-sep">·</span>
              <span>IQR: {formatStat(variable.overall.iqr)}</span>
            </>
          )}
        </div>
        </div>
      </div>

      {allNumeric.length === 0 ? (
        <p className="muted-text small-text">
          Bu değişken için grafik çizilecek geçerli sayısal ölçüm bulunmuyor.
        </p>
      ) : (
        <>
          {upperOffScale && upperBound !== null && (
            <div
              className="chart-bound-indicator chart-bound-indicator-top"
              data-testid="box-upper-bound-offscale"
            >
              <span>
                ↑ Üst Sınır: <strong className="mono-code">{formatAxisTick(upperBound)}</strong>
                {unitSuffix} — tüm değerler sınır içinde
              </span>
            </div>
          )}
          <svg
            data-testid="box-jitter-chart"
            className="chart-svg"
            role="img"
            aria-label={`${variable.name} kutu ve dağılım grafiği`}
            viewBox={`0 0 ${width} ${height}`}
            onMouseLeave={() => setHovered(null)}
          >
          {/* Optional tolerance band */}
          {hasToleranceBand && (
            <rect
              x={pad.left}
              y={Math.min(bandTop, bandBottom)}
              width={plotW}
              height={Math.max(1, Math.abs(bandBottom - bandTop))}
              fill="var(--chart-tolerance-fill)"
            />
          )}

          {/* Y-axis gridlines & labels */}
          {yTicks.map((tick, idx) => {
            const y = yScale(tick);
            return (
              <g key={`ytick-${idx}`}>
                <line
                  x1={pad.left}
                  x2={width - pad.right}
                  y1={y}
                  y2={y}
                  stroke="var(--chart-grid)"
                  strokeWidth={1}
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="var(--chart-axis)"
                  className="chart-axis-text"
                >
                  {formatAxisTick(tick)}
                </text>
              </g>
            );
          })}

          {/* Axes */}
          <line
            x1={pad.left}
            x2={pad.left}
            y1={pad.top}
            y2={pad.top + plotH}
            stroke="var(--chart-axis)"
            strokeWidth={1.1}
          />
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={pad.top + plotH}
            y2={pad.top + plotH}
            stroke="var(--chart-axis)"
            strokeWidth={1.1}
          />

          {/* Tolerance bounds */}
          {lowerVisible && lowerBound !== null && (
            <g data-testid="box-lower-bound-line">
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={yScale(lowerBound)}
                y2={yScale(lowerBound)}
                stroke="var(--chart-tolerance)"
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
              <text
                x={width - pad.right - 4}
                y={yScale(lowerBound) - 5}
                textAnchor="end"
                fontSize="10"
                fontWeight="600"
                fill="var(--chart-tolerance)"
                className="chart-axis-text"
              >
                Alt Sınır ({formatAxisTick(lowerBound)})
              </text>
            </g>
          )}
          {upperVisible && upperBound !== null && (
            <g data-testid="box-upper-bound-line">
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={yScale(upperBound)}
                y2={yScale(upperBound)}
                stroke="var(--chart-tolerance)"
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
              <text
                x={width - pad.right - 4}
                y={yScale(upperBound) - 5}
                textAnchor="end"
                fontSize="10"
                fontWeight="600"
                fill="var(--chart-tolerance)"
                className="chart-axis-text"
              >
                Üst Sınır ({formatAxisTick(upperBound)})
              </text>
            </g>
          )}

          {/* Boxes & jittered points */}
          {groups.map((g, gIdx) => {
            const slotLeft = pad.left + slotW * gIdx;
            const cx = slotLeft + slotW * 0.5;
            const isHoveredGroup = hovered?.groupIndex === gIdx;
            const hasBox =
              g.n > 0 &&
              g.q1 !== null &&
              g.q3 !== null &&
              g.median !== null &&
              g.min !== null &&
              g.max !== null;

            const yQ1 = hasBox ? yScale(g.q1!) : 0;
            const yQ3 = hasBox ? yScale(g.q3!) : 0;
            const yMed = hasBox ? yScale(g.median!) : 0;
            const yMinPt = hasBox ? yScale(g.min!) : 0;
            const yMaxPt = hasBox ? yScale(g.max!) : 0;
            const yMean = g.mean !== null ? yScale(g.mean) : null;
            const labelText =
              g.groupLabel.length > 18 ? `${g.groupLabel.slice(0, 16)}…` : g.groupLabel;

            const setGroupHover = () =>
              setHovered({
                groupIndex: gIdx,
                groupLabel: g.groupLabel,
                n: g.n,
                median: g.median,
                mean: g.mean,
                iqr: g.iqr,
              });

            return (
              <g
                key={`group-${gIdx}`}
                data-testid={`box-group-${gIdx}`}
                onMouseEnter={setGroupHover}
                onFocus={setGroupHover}
                onBlur={() => setHovered(null)}
                tabIndex={0}
                className="chart-interactive-group"
              >
                {/* Hover column highlight & hit zone */}
                <rect
                  x={slotLeft + 4}
                  y={pad.top}
                  width={Math.max(8, slotW - 8)}
                  height={plotH}
                  rx={4}
                  fill={isHoveredGroup ? 'var(--bg-hover)' : 'transparent'}
                />

                {hasBox && (
                  <>
                    {/* Whiskers */}
                    <line
                      x1={cx}
                      x2={cx}
                      y1={yMaxPt}
                      y2={yQ3}
                      stroke="var(--chart-primary)"
                      strokeWidth={1.5}
                    />
                    <line
                      x1={cx}
                      x2={cx}
                      y1={yQ1}
                      y2={yMinPt}
                      stroke="var(--chart-primary)"
                      strokeWidth={1.5}
                    />
                    {/* Whisker caps */}
                    <line
                      x1={cx - boxW * 0.3}
                      x2={cx + boxW * 0.3}
                      y1={yMaxPt}
                      y2={yMaxPt}
                      stroke="var(--chart-primary)"
                      strokeWidth={1.5}
                    />
                    <line
                      x1={cx - boxW * 0.3}
                      x2={cx + boxW * 0.3}
                      y1={yMinPt}
                      y2={yMinPt}
                      stroke="var(--chart-primary)"
                      strokeWidth={1.5}
                    />
                    {/* IQR box */}
                    <rect
                      x={cx - boxW / 2}
                      y={Math.min(yQ3, yQ1)}
                      width={boxW}
                      height={Math.max(2, Math.abs(yQ1 - yQ3))}
                      fill="var(--chart-primary-fill)"
                      stroke="var(--chart-primary)"
                      strokeWidth={isHoveredGroup ? 2 : 1.5}
                      rx={3}
                    />
                    {/* Median line */}
                    <line
                      x1={cx - boxW / 2}
                      x2={cx + boxW / 2}
                      y1={yMed}
                      y2={yMed}
                      stroke="var(--chart-primary)"
                      strokeWidth={2.75}
                    />
                  </>
                )}

                {/* Jitter points */}
                {g.values.map((val, vIdx) => {
                  const px = cx + deterministicJitter(gIdx * 1000 + vIdx, jitterSpread);
                  const py = yScale(val);
                  const isOut =
                    (variable.appliedLowerBound !== null && val < variable.appliedLowerBound) ||
                    (variable.appliedUpperBound !== null && val > variable.appliedUpperBound);
                  return (
                    <circle
                      key={`pt-${gIdx}-${vIdx}`}
                      data-testid={`box-point-${gIdx}-${vIdx}`}
                      cx={px}
                      cy={py}
                      r={isOut ? 4.6 : 3.3}
                      fill={isOut ? 'var(--chart-outlier)' : 'var(--chart-primary)'}
                      fillOpacity={isOut ? 0.96 : 0.78}
                      stroke="var(--bg-surface)"
                      strokeWidth={1.2}
                      onMouseEnter={() =>
                        setHovered({
                          groupIndex: gIdx,
                          groupLabel: g.groupLabel,
                          n: g.n,
                          median: g.median,
                          mean: g.mean,
                          iqr: g.iqr,
                          pointValue: val,
                          pointOutOfRange: isOut,
                        })
                      }
                    >
                      <title>{`${g.groupLabel}: ${val}${unitSuffix}${isOut ? ' (Sınır Dışı)' : ''}`}</title>
                    </circle>
                  );
                })}

                {/* Mean diamond */}
                {yMean !== null && (
                  <polygon
                    points={`${cx},${yMean - 5.2} ${cx + 5.2},${yMean} ${cx},${yMean + 5.2} ${cx - 5.2},${yMean}`}
                    fill="var(--chart-mean)"
                    stroke="var(--bg-surface)"
                    strokeWidth={1.2}
                  >
                    <title>{`Ortalama: ${formatStat(g.mean)}`}</title>
                  </polygon>
                )}

                {/* X-axis label */}
                <text
                  x={cx}
                  y={pad.top + plotH + 18}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="600"
                  fill="var(--text-primary)"
                >
                  {labelText}
                </text>
                <text
                  x={cx}
                  y={pad.top + plotH + 34}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--chart-axis)"
                  className="chart-axis-text"
                >
                  n={g.n}
                </text>
              </g>
            );
          })}
        </svg>
          {lowerOffScale && lowerBound !== null && (
            <div
              className="chart-bound-indicator chart-bound-indicator-bottom"
              data-testid="box-lower-bound-offscale"
            >
              <span>
                ↓ Alt Sınır: <strong className="mono-code">{formatAxisTick(lowerBound)}</strong>
                {unitSuffix} — tüm değerler sınır içinde
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface TimeSeriesHoverReadout {
  observedAt: string;
  groupLabel: string;
  value: number;
  sampleCode: string | null;
  outOfRange: boolean;
}

function TimeSeriesSvgChart({ variable }: { variable: DatasetVariableSummary }) {
  const [hoveredPoint, setHoveredPoint] = useState<TimeSeriesHoverReadout | null>(null);
  const points = variable.timeSeries;
  if (points.length < 2) {
    return null;
  }

  const width = 720;
  const height = 276;
  const pad = { top: 22, right: 28, bottom: 48, left: 68 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const timestamps = points.map((p, idx) => {
    const ms = Date.parse(p.observedAt);
    return Number.isNaN(ms) ? idx : ms;
  });
  const minT = Math.min(...timestamps);
  const maxT = Math.max(...timestamps);
  const spanT = maxT - minT;

  const xScale = (idx: number) => {
    if (spanT <= 0) {
      return pad.left + (plotW * idx) / Math.max(1, points.length - 1);
    }
    return pad.left + ((timestamps[idx]! - minT) / spanT) * plotW;
  };

  const [yMin, yMax] = computeYDomain(
    points.map((p) => p.value),
    variable.appliedLowerBound,
    variable.appliedUpperBound
  );
  const yScale = (val: number) =>
    pad.top + plotH - ((val - yMin) / (yMax - yMin)) * plotH;

  const yTicks = Array.from({ length: 5 }, (_, i) => yMin + ((yMax - yMin) * i) / 4);

  const groupedSeries = new Map<
    string,
    Array<{ x: number; y: number; pt: (typeof points)[number] }>
  >();
  points.forEach((pt, idx) => {
    const arr = groupedSeries.get(pt.groupLabel) ?? [];
    arr.push({ x: xScale(idx), y: yScale(pt.value), pt });
    groupedSeries.set(pt.groupLabel, arr);
  });
  const groupNames = Array.from(groupedSeries.keys());

  const xTickIndices =
    points.length <= 5
      ? points.map((_, i) => i)
      : [
          0,
          Math.floor((points.length - 1) / 3),
          Math.floor(((points.length - 1) * 2) / 3),
          points.length - 1,
        ];

  const unitSuffix = variable.unit ? ` ${variable.unit}` : '';
  const hasToleranceBand =
    variable.appliedLowerBound !== null && variable.appliedUpperBound !== null;
  const bandTop = hasToleranceBand ? yScale(variable.appliedUpperBound!) : 0;
  const bandBottom = hasToleranceBand ? yScale(variable.appliedLowerBound!) : 0;

  return (
    <div className="chart-card">
      <div className="chart-header">
        <div className="chart-title-block">
          <h4 className="chart-title">
            Zamana Bağlı Ölçüm Seyri — {variable.name}
            {variable.unit ? <span className="chart-unit"> ({variable.unit})</span> : ''}
          </h4>
          <div className="chart-legend">
            {groupNames.map((name, idx) => (
              <span
                key={name}
                className="chart-legend-item chart-legend-series"
                style={{ color: SERIES_PALETTE[idx % SERIES_PALETTE.length] }}
              >
                ● {name}
              </span>
            ))}
          </div>
        </div>

        <div
          className="chart-readout mono-code"
          data-testid="timeseries-chart-hover-readout"
          aria-live="polite"
        >
          {hoveredPoint ? (
            <>
              <span className="chart-readout-label">
                {formatShortDate(hoveredPoint.observedAt)}
              </span>
              <span className="chart-readout-sep">·</span>
              <span>{hoveredPoint.groupLabel}</span>
              <span className="chart-readout-sep">·</span>
              <span
                className={
                  hoveredPoint.outOfRange
                    ? 'chart-readout-outlier'
                    : 'chart-readout-accent'
                }
              >
                {formatStat(hoveredPoint.value)}
                {unitSuffix}
                {hoveredPoint.outOfRange ? ' (Sınır Dışı)' : ''}
              </span>
              {hoveredPoint.sampleCode && (
                <>
                  <span className="chart-readout-sep">·</span>
                  <span>{hoveredPoint.sampleCode}</span>
                </>
              )}
            </>
          ) : (
            <span>
              {points.length} gözlem · {groupNames.length} seri
            </span>
          )}
        </div>
      </div>

      <svg
        data-testid="time-series-chart"
        className="chart-svg chart-svg-ts"
        role="img"
        aria-label={`${variable.name} zamana bağlı ölçüm seyri grafiği`}
        viewBox={`0 0 ${width} ${height}`}
        onMouseLeave={() => setHoveredPoint(null)}
      >
        {hasToleranceBand && (
          <rect
            x={pad.left}
            y={Math.min(bandTop, bandBottom)}
            width={plotW}
            height={Math.max(1, Math.abs(bandBottom - bandTop))}
            fill="var(--chart-tolerance-fill)"
          />
        )}

        {yTicks.map((tick, idx) => {
          const y = yScale(tick);
          return (
            <g key={`ts-ytick-${idx}`}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke="var(--chart-grid)"
                strokeWidth={1}
              />
              <text
                x={pad.left - 8}
                y={y + 4}
                textAnchor="end"
                fontSize="11"
                fill="var(--chart-axis)"
                className="chart-axis-text"
              >
                {formatAxisTick(tick)}
              </text>
            </g>
          );
        })}

        <line
          x1={pad.left}
          x2={pad.left}
          y1={pad.top}
          y2={pad.top + plotH}
          stroke="var(--chart-axis)"
          strokeWidth={1.1}
        />
        <line
          x1={pad.left}
          x2={width - pad.right}
          y1={pad.top + plotH}
          y2={pad.top + plotH}
          stroke="var(--chart-axis)"
          strokeWidth={1.1}
        />

        {variable.appliedLowerBound !== null && (
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={yScale(variable.appliedLowerBound)}
            y2={yScale(variable.appliedLowerBound)}
            stroke="var(--chart-tolerance)"
            strokeWidth={1.4}
            strokeDasharray="6 4"
          />
        )}
        {variable.appliedUpperBound !== null && (
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={yScale(variable.appliedUpperBound)}
            y2={yScale(variable.appliedUpperBound)}
            stroke="var(--chart-tolerance)"
            strokeWidth={1.4}
            strokeDasharray="6 4"
          />
        )}

        {groupNames.map((name, gIdx) => {
          const color = SERIES_PALETTE[gIdx % SERIES_PALETTE.length]!;
          const series = groupedSeries.get(name) ?? [];
          const polyPoints = series
            .map((s) => `${s.x.toFixed(1)},${s.y.toFixed(1)}`)
            .join(' ');
          return (
            <g key={`series-${gIdx}`}>
              {series.length > 1 && (
                <polyline
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  points={polyPoints}
                />
              )}
              {series.map((s, pIdx) => {
                const onActivate = () =>
                  setHoveredPoint({
                    observedAt: s.pt.observedAt,
                    groupLabel: s.pt.groupLabel,
                    value: s.pt.value,
                    sampleCode: s.pt.sampleCode ?? null,
                    outOfRange: s.pt.outOfRange,
                  });
                return (
                  <circle
                    key={`ts-pt-${gIdx}-${pIdx}`}
                    data-testid={`ts-point-${gIdx}-${pIdx}`}
                    cx={s.x}
                    cy={s.y}
                    r={s.pt.outOfRange ? 4.8 : 3.6}
                    fill={s.pt.outOfRange ? 'var(--chart-outlier)' : color}
                    stroke="var(--bg-surface)"
                    strokeWidth={1.3}
                    tabIndex={0}
                    className="chart-interactive-point"
                    onMouseEnter={onActivate}
                    onFocus={onActivate}
                    onBlur={() => setHoveredPoint(null)}
                  >
                    <title>
                      {`${formatShortDate(s.pt.observedAt)} · ${s.pt.groupLabel}: ${s.pt.value}${unitSuffix}${s.pt.sampleCode ? ` (${s.pt.sampleCode})` : ''}`}
                    </title>
                  </circle>
                );
              })}
            </g>
          );
        })}

        {xTickIndices.map((idx, i) => (
          <text
            key={`ts-xtick-${i}`}
            x={xScale(idx)}
            y={pad.top + plotH + 20}
            textAnchor="middle"
            fontSize="10"
            fill="var(--chart-axis)"
            className="chart-axis-text"
          >
            {formatShortDate(points[idx]!.observedAt)}
          </text>
        ))}
      </svg>
    </div>
  );
}

export function DataSummaryExportSection({
  activeLab,
  initialAnalysisId,
  initialDatasetId,
  onClearInitialFilters,
  onNavigateToDataset,
  onNavigateToExperiment,
}: DataSummaryExportSectionProps) {
  const [datasets, setDatasets] = useState<DatasetSummaryItem[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>(initialDatasetId ?? '');
  const [groupBy, setGroupBy] = useState<string>('');
  const [lowerBoundInput, setLowerBoundInput] = useState<string>('');
  const [upperBoundInput, setUpperBoundInput] = useState<string>('');
  const [appliedLower, setAppliedLower] = useState<number | null>(null);
  const [appliedUpper, setAppliedUpper] = useState<number | null>(null);
  const [csvDelimiter, setCsvDelimiter] = useState<',' | ';'>(',');

  const [summary, setSummary] = useState<DatasetSummaryResponse | null>(null);
  const [selectedVariableId, setSelectedVariableId] = useState<string>('');
  const [loadingDatasets, setLoadingDatasets] = useState(true);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Secondary read-only historical archive
  const [historicalAnalyses, setHistoricalAnalyses] = useState<AnalysisSummaryItem[]>([]);
  const [selectedArchiveAnalysis, setSelectedArchiveAnalysis] = useState<AnalysisDetailItem | null>(
    null
  );
  const [loadingArchiveDetail, setLoadingArchiveDetail] = useState(false);

  const loadInitialData = useCallback(async () => {
    setLoadingDatasets(true);
    setError(null);
    try {
      const [dsRes, anRes] = await Promise.all([
        listDatasetsApi({ pageSize: 100 }),
        listAnalysesApi({ pageSize: 50 }).catch(() => ({
          items: [] as AnalysisSummaryItem[],
          pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1 },
        })),
      ]);
      setDatasets(dsRes.items);
      setHistoricalAnalyses(anRes.items);

      if (initialDatasetId && dsRes.items.some((d) => d.id === initialDatasetId)) {
        setSelectedDatasetId(initialDatasetId);
      } else if (!selectedDatasetId && dsRes.items.length > 0) {
        setSelectedDatasetId(dsRes.items[0]!.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Veri setleri yüklenemedi.');
    } finally {
      setLoadingDatasets(false);
    }
  }, [activeLab.id, initialDatasetId]);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    if (initialDatasetId) {
      setSelectedDatasetId(initialDatasetId);
      setGroupBy('');
      setLowerBoundInput('');
      setUpperBoundInput('');
      setAppliedLower(null);
      setAppliedUpper(null);
      onClearInitialFilters?.();
    }
  }, [initialDatasetId]);

  useEffect(() => {
    if (!initialAnalysisId) return;
    let active = true;
    setLoadingArchiveDetail(true);
    void getAnalysisByIdApi(initialAnalysisId)
      .then((res) => {
        if (active) setSelectedArchiveAnalysis(res.analysis);
      })
      .catch(() => {
        // Ignore if historical record no longer exists
      })
      .finally(() => {
        if (active) setLoadingArchiveDetail(false);
        onClearInitialFilters?.();
      });
    return () => {
      active = false;
    };
  }, [initialAnalysisId]);

  const loadSummary = useCallback(async () => {
    if (!selectedDatasetId) {
      setSummary(null);
      return;
    }
    setLoadingSummary(true);
    setError(null);
    try {
      const res = await fetchDatasetSummaryApi(selectedDatasetId, {
        groupBy: groupBy || null,
        lowerBound: appliedLower,
        upperBound: appliedUpper,
      });
      setSummary(res.summary);
      setSelectedVariableId((prev) => {
        if (res.summary.variables.some((v) => v.variableId === prev)) {
          return prev;
        }
        return res.summary.variables[0]?.variableId ?? '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Veri özeti hesaplanamadı.');
      setSummary(null);
    } finally {
      setLoadingSummary(false);
    }
  }, [selectedDatasetId, groupBy, appliedLower, appliedUpper]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleApplyBounds = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedLow = lowerBoundInput.trim() === '' ? null : Number(lowerBoundInput);
    const parsedHigh = upperBoundInput.trim() === '' ? null : Number(upperBoundInput);
    if (parsedLow !== null && !Number.isFinite(parsedLow)) {
      setError('Alt tolerans sınırı geçerli bir sayı olmalıdır.');
      return;
    }
    if (parsedHigh !== null && !Number.isFinite(parsedHigh)) {
      setError('Üst tolerans sınırı geçerli bir sayı olmalıdır.');
      return;
    }
    if (parsedLow !== null && parsedHigh !== null && parsedLow > parsedHigh) {
      setError('Alt tolerans sınırı üst tolerans sınırından büyük olamaz.');
      return;
    }
    setError(null);
    setAppliedLower(parsedLow);
    setAppliedUpper(parsedHigh);
  };

  const handleResetBounds = () => {
    setLowerBoundInput('');
    setUpperBoundInput('');
    setAppliedLower(null);
    setAppliedUpper(null);
    setError(null);
  };

  const selectedVariable = useMemo(
    () =>
      summary?.variables.find((v) => v.variableId === selectedVariableId) ??
      summary?.variables[0] ??
      null,
    [summary, selectedVariableId]
  );

  const handleOpenArchiveAnalysis = async (analysisId: string) => {
    setLoadingArchiveDetail(true);
    try {
      const res = await getAnalysisByIdApi(analysisId);
      setSelectedArchiveAnalysis(res.analysis);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Arşiv analiz detayı yüklenemedi.');
    } finally {
      setLoadingArchiveDetail(false);
    }
  };

  return (
    <div className="section-stack" data-testid="data-summary-export-section">
      {/* Header */}
      <div className="card section-topbar summary-topbar">
        <div className="summary-topbar-title">
          <h2 className="section-title">Veri Özeti &amp; Dışa Aktarım</h2>
          <p className="section-desc">
            Tanımlayıcı özet istatistikler, tolerans kontrol grafikleri ve R / SPSS / GraphPad /
            Python uyumlu uzun format (tidy) veri dışa aktarımı.
          </p>
        </div>

        {selectedDatasetId && (
          <div className="ui-action-row summary-export-actions">
            <select
              aria-label="CSV Ayırıcı"
              value={csvDelimiter}
              onChange={(e) => setCsvDelimiter(e.target.value as ',' | ';')}
              className="ui-select ui-select-sm summary-delimiter-select"
            >
              <option value=",">Ayırıcı: Virgül (,)</option>
              <option value=";">Ayırıcı: Noktalı Virgül (;)</option>
            </select>

            <a
              data-testid="export-tidy-csv-link"
              href={getDatasetTidyExportUrl(selectedDatasetId, {
                format: 'csv',
                delimiter: csvDelimiter,
              })}
              className="primary-btn btn-sm"
            >
              Tidy CSV İndir
            </a>

            <a
              data-testid="export-tidy-tsv-link"
              href={getDatasetTidyExportUrl(selectedDatasetId, { format: 'tsv' })}
              className="secondary-btn btn-sm"
            >
              Tidy TSV İndir
            </a>

            <a
              data-testid="export-summary-csv-link"
              href={getDatasetTidyExportUrl(selectedDatasetId, {
                format: 'summary_csv',
                delimiter: csvDelimiter,
                groupBy: groupBy || null,
                lowerBound: appliedLower,
                upperBound: appliedUpper,
              })}
              className="secondary-btn btn-sm"
            >
              Özet Tablosu CSV İndir
            </a>
          </div>
        )}
      </div>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {/* Controls: Dataset, GroupBy, Tolerance Bounds */}
      <form onSubmit={handleApplyBounds} className="card summary-controls-grid">
        <div className="summary-field">
          <label htmlFor="summary-dataset-select" className="summary-field-label">
            Bilimsel Veri Seti
          </label>
          <select
            id="summary-dataset-select"
            value={selectedDatasetId}
            onChange={(e) => {
              setSelectedDatasetId(e.target.value);
              setGroupBy('');
              setSelectedVariableId('');
            }}
            disabled={loadingDatasets}
            className="ui-select"
          >
            {datasets.length === 0 ? (
              <option value="">Veri seti bulunamadı</option>
            ) : (
              datasets.map((ds) => (
                <option key={ds.id} value={ds.id}>
                  {ds.datasetCode} — {ds.title} ({ds.observationCount} gözlem)
                </option>
              ))
            )}
          </select>
        </div>

        <div className="summary-field">
          <label htmlFor="summary-groupby-select" className="summary-field-label">
            Gruplama Faktörü (İsteğe Bağlı)
          </label>
          <select
            id="summary-groupby-select"
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value)}
            disabled={!summary || loadingSummary}
            className="ui-select"
          >
            <option value="">Gruplama Yok (Genel Özet)</option>
            {(summary?.availableGroupByOptions ?? []).map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="summary-field">
          <label htmlFor="summary-lower-bound" className="summary-field-label">
            Alt Tolerans Sınırı
          </label>
          <input
            id="summary-lower-bound"
            type="number"
            step="any"
            placeholder="Örn. 10"
            value={lowerBoundInput}
            onChange={(e) => setLowerBoundInput(e.target.value)}
            className="ui-input tabular-nums"
          />
        </div>

        <div className="summary-field">
          <label htmlFor="summary-upper-bound" className="summary-field-label">
            Üst Tolerans Sınırı
          </label>
          <input
            id="summary-upper-bound"
            type="number"
            step="any"
            placeholder="Örn. 90"
            value={upperBoundInput}
            onChange={(e) => setUpperBoundInput(e.target.value)}
            className="ui-input tabular-nums"
          />
        </div>

        <div className="ui-action-row">
          <button
            type="submit"
            className="primary-btn"
            disabled={!selectedDatasetId || loadingSummary}
          >
            Sınırları Uygula
          </button>
          {(appliedLower !== null || appliedUpper !== null) && (
            <button type="button" className="secondary-btn" onClick={handleResetBounds}>
              Sıfırla
            </button>
          )}
        </div>
      </form>

      {/* Main Summary Content */}
      {loadingDatasets || loadingSummary ? (
        <div className="card text-center muted-text">Veri özeti hesaplanıyor…</div>
      ) : !summary ? (
        <div className="card muted-text">
          Özet istatistikleri ve grafikleri görüntülemek için bir bilimsel veri seti seçin.
        </div>
      ) : summary.variables.length === 0 ? (
        <div className="card muted-text">
          <strong className="mono-code">{summary.datasetCode}</strong> veri setinde özetlenecek
          sayısal değişken (tam sayı veya ondalık) bulunmuyor. Veri setini yine de üstteki{' '}
          <strong>Tidy CSV / TSV</strong> düğmeleriyle dışa aktarabilirsiniz.
        </div>
      ) : (
        <>
          {/* Dataset context bar */}
          <div className="ui-toolbar-row summary-context-bar">
            <div>
              <code className="mono-code">{summary.datasetCode}</code> —{' '}
              <strong>{summary.datasetTitle}</strong> ·{' '}
              <span className="tabular-nums">{summary.observationCount} gözlem</span> ·{' '}
              <span className="tabular-nums">{summary.variables.length} sayısal değişken</span>
              {summary.groupByLabel && (
                <span>
                  {' '}
                  · Gruplama: <strong>{summary.groupByLabel}</strong>
                </span>
              )}
            </div>
            {onNavigateToDataset && (
              <button
                type="button"
                className="secondary-btn btn-sm"
                onClick={() => onNavigateToDataset(summary.datasetId)}
              >
                Veri Setini Aç
              </button>
            )}
          </div>

          {/* Descriptive Summary Table */}
          <div className="card summary-table-card">
            <h3 className="summary-table-heading">Tanımlayıcı Özet Tablosu</h3>
            <div className="table-responsive table-sticky-scroll">
              <table
                data-testid="descriptive-summary-table"
                className="data-table data-table-dense summary-data-table"
              >
                <thead>
                  <tr>
                    <th>Değişken</th>
                    <th>Grup</th>
                    <th className="text-right">n</th>
                    <th className="text-right">Eksik</th>
                    <th className="text-right">Ortalama</th>
                    <th className="text-right">SD</th>
                    <th className="text-right">SE</th>
                    <th className="text-right">Medyan</th>
                    <th className="text-right">IQR (Q1–Q3)</th>
                    <th className="text-right">Min – Maks</th>
                    <th className="text-right">%CV</th>
                    <th className="text-right">Sınır Dışı</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.variables.flatMap((v) => {
                    const rows =
                      v.groups.length > 0
                        ? v.groups
                        : [{ groupLabel: 'Tümü', ...v.overall, values: [], valuesTruncated: false }];
                    const isSelectedVar = v.variableId === selectedVariable?.variableId;
                    return rows.map((g, idx) => (
                      <tr
                        key={`${v.variableId}-${g.groupLabel}-${idx}`}
                        className={isSelectedVar ? 'summary-row-selected' : undefined}
                        onClick={() => setSelectedVariableId(v.variableId)}
                      >
                        <td>
                          <span className="summary-var-cell">
                            <code className="mono-code">{v.variableCode}</code>
                            <strong>{v.name}</strong>
                            {v.unit ? <span className="muted-text">({v.unit})</span> : null}
                          </span>
                        </td>
                        <td>
                          <span className="mono-code">{g.groupLabel}</span>
                        </td>
                        <td className="text-right tabular-nums">{g.n}</td>
                        <td className="text-right tabular-nums">{g.missingCount}</td>
                        <td className="text-right tabular-nums">{formatStat(g.mean)}</td>
                        <td className="text-right tabular-nums">{formatStat(g.sd)}</td>
                        <td className="text-right tabular-nums">{formatStat(g.se)}</td>
                        <td className="text-right tabular-nums">{formatStat(g.median)}</td>
                        <td className="text-right tabular-nums">
                          {g.iqr !== null
                            ? `${formatStat(g.iqr)} (${formatStat(g.q1, 2)}–${formatStat(g.q3, 2)})`
                            : '—'}
                        </td>
                        <td className="text-right tabular-nums">
                          {g.min !== null && g.max !== null
                            ? `${formatStat(g.min)} – ${formatStat(g.max)}`
                            : '—'}
                        </td>
                        <td className="text-right tabular-nums">
                          {g.cvPercent !== null ? `${formatStat(g.cvPercent, 2)}%` : '—'}
                        </td>
                        <td className="text-right tabular-nums">
                          {g.outOfRangeCount > 0 ? (
                            <span className="badge badge-danger tabular-nums">
                              {g.outOfRangeCount}
                            </span>
                          ) : (
                            '0'
                          )}
                        </td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Interactive Variable Tabs + Inline SVG Charts */}
          {selectedVariable && (
            <div className="section-stack">
              {summary.variables.length > 1 && (
                <div className="ui-action-row">
                  <span className="summary-field-label">Grafik Değişkeni:</span>
                  {summary.variables.map((v) => {
                    const active = v.variableId === selectedVariable.variableId;
                    return (
                      <button
                        key={v.variableId}
                        type="button"
                        onClick={() => setSelectedVariableId(v.variableId)}
                        className={`chart-var-pill ${active ? 'active' : ''}`}
                      >
                        <span className="mono-code">{v.variableCode}</span> {v.name}
                        {v.unit ? ` (${v.unit})` : ''}
                      </button>
                    );
                  })}
                </div>
              )}

              <BoxJitterSvgChart
                variable={selectedVariable}
                hasManualBounds={appliedLower !== null || appliedUpper !== null}
              />

              {selectedVariable.timeSeries.length >= 2 && (
                <TimeSeriesSvgChart variable={selectedVariable} />
              )}
            </div>
          )}
        </>
      )}

      {/* Secondary Read-Only Historical Analyses Archive (if any exist) */}
      {(historicalAnalyses.length > 0 || selectedArchiveAnalysis) && (
        <div className="card summary-archive-card" data-testid="historical-analyses-archive">
          <h3 className="summary-table-heading">
            Geçmiş Arşiv Analizleri ({historicalAnalyses.length})
          </h3>
          <p className="muted-text small-text">
            Önceki kurulumlardan kalan tarihsel analiz kayıtları salt-okunur olarak korunur ve
            mevcut çıktıları (artifact) indirilebilir.
          </p>

          {historicalAnalyses.length > 0 && (
            <div className="ui-list-stack">
              {historicalAnalyses.map((an) => (
                <div key={an.id} className="ui-list-row">
                  <div>
                    <code className="mono-code">{an.analysisCode}</code> —{' '}
                    <strong>{an.title}</strong>{' '}
                    <span className="muted-text">
                      ({an.datasetCode} · {an.analysisMethod} · {an.status})
                    </span>
                  </div>
                  <div className="ui-action-row">
                    {an.experimentId && onNavigateToExperiment && (
                      <button
                        type="button"
                        className="secondary-btn btn-sm"
                        onClick={() => onNavigateToExperiment(an.experimentId!)}
                      >
                        Deneye Git
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-btn btn-sm"
                      onClick={() => void handleOpenArchiveAnalysis(an.id)}
                    >
                      Arşiv Detayı
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {loadingArchiveDetail && (
            <p className="muted-text small-text">Arşiv kaydı yükleniyor…</p>
          )}

          {selectedArchiveAnalysis && !loadingArchiveDetail && (
            <div className="ui-subcard summary-archive-detail">
              <div className="ui-toolbar-row">
                <strong>
                  <code className="mono-code">{selectedArchiveAnalysis.analysisCode}</code> —{' '}
                  {selectedArchiveAnalysis.title}
                </strong>
                <button
                  type="button"
                  className="secondary-btn btn-sm"
                  onClick={() => setSelectedArchiveAnalysis(null)}
                >
                  Kapat
                </button>
              </div>
              <div className="muted-text small-text">
                Veri Seti: <span className="mono-code">{selectedArchiveAnalysis.datasetCode}</span>{' '}
                (v{selectedArchiveAnalysis.datasetRevisionNumber}) · Yöntem:{' '}
                {selectedArchiveAnalysis.analysisMethod} · Durum: {selectedArchiveAnalysis.status}
              </div>
              {selectedArchiveAnalysis.artifacts.length > 0 ? (
                <div>
                  <strong>Arşiv Çıktıları:</strong>
                  <ul className="summary-artifact-list">
                    {selectedArchiveAnalysis.artifacts.map((art) => (
                      <li key={art.id}>
                        <a
                          href={getAnalysisArtifactDownloadUrl(selectedArchiveAnalysis.id, art.id)}
                          className="link-button"
                        >
                          {art.fileName}
                        </a>{' '}
                        <span className="muted-text small-text tabular-nums">
                          ({art.artifactType}, {art.sizeBytes} bayt)
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="muted-text small-text">
                  Bu arşiv kaydına bağlı indirilebilir dosya bulunmuyor.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

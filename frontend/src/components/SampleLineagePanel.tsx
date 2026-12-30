import React, { useEffect, useMemo, useState } from 'react';
import { getSampleLineageApi } from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type {
  SampleLineageNode,
  SampleLineageResponse,
  SampleRelationshipType,
} from '../types/api.js';

interface SampleLineagePanelProps {
  sampleId: string;
  canWrite: boolean;
  onSelectSample?: (sampleId: string) => void;
  onOpenAliquot?: () => void;
  refreshKey?: number;
}

const RELATIONSHIP_KEYS: Record<SampleRelationshipType, TranslationKey> = {
  aliquot: 'lineage.rel.aliquot',
  dilution: 'lineage.rel.dilution',
  extract: 'lineage.rel.extract',
  pool_input: 'lineage.rel.pool_input',
  split: 'lineage.rel.split',
};

const NODE_W = 168;
const NODE_H = 56;
const COL_GAP = 86;
const ROW_GAP = 22;
const PAD_X = 24;
const PAD_Y = 24;

export const SampleLineagePanel: React.FC<SampleLineagePanelProps> = ({
  sampleId,
  canWrite,
  onSelectSample,
  onOpenAliquot,
  refreshKey = 0,
}) => {
  const { t, formatNumber } = useI18n();
  const [lineage, setLineage] = useState<SampleLineageResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    void getSampleLineageApi(sampleId, 6)
      .then((res) => {
        if (active) setLineage(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : t('lineage.loadError')
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sampleId, refreshKey]);

  const layout = useMemo(() => {
    if (!lineage || lineage.nodes.length === 0) {
      return {
        width: 480,
        height: 120,
        positions: new Map<string, { x: number; y: number; node: SampleLineageNode }>(),
      };
    }

    const depthGroups = new Map<number, SampleLineageNode[]>();
    for (const node of lineage.nodes) {
      const list = depthGroups.get(node.depth) ?? [];
      list.push(node);
      depthGroups.set(node.depth, list);
    }

    const sortedDepths = Array.from(depthGroups.keys()).sort((a, b) => a - b);
    const maxRows = Math.max(
      1,
      ...sortedDepths.map((d) => depthGroups.get(d)?.length ?? 1)
    );

    const width = Math.max(
      480,
      PAD_X * 2 +
        sortedDepths.length * NODE_W +
        Math.max(0, sortedDepths.length - 1) * COL_GAP
    );
    const height = Math.max(
      140,
      PAD_Y * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP
    );

    const positions = new Map<
      string,
      { x: number; y: number; node: SampleLineageNode }
    >();

    sortedDepths.forEach((depth, colIdx) => {
      const group = depthGroups.get(depth) ?? [];
      const colTotalH =
        group.length * NODE_H + Math.max(0, group.length - 1) * ROW_GAP;
      const startY = (height - colTotalH) / 2;
      const x = PAD_X + colIdx * (NODE_W + COL_GAP);

      group.forEach((node, rowIdx) => {
        const y = startY + rowIdx * (NODE_H + ROW_GAP);
        positions.set(node.id, { x, y, node });
      });
    });

    return { width, height, positions };
  }, [lineage]);

  const markerId = `lineage-arrow-${sampleId.slice(0, 8)}`;

  return (
    <div className="lineage-panel" data-testid="sample-lineage-panel">
      <div className="lineage-panel-header">
        <div>
          <h4 className="lineage-panel-title">
            {t('lineage.title', {
              nodes: lineage?.nodes.length ?? 0,
              edges: lineage?.edges.length ?? 0,
            })}
          </h4>
          <p className="sample-submeta lineage-panel-subtitle">
            {t('lineage.subtitle')}
          </p>
        </div>
        {canWrite && onOpenAliquot && (
          <button
            type="button"
            className="secondary-btn small-btn"
            onClick={onOpenAliquot}
            data-testid="lineage-open-aliquot-btn"
          >
            {t('lineage.aliquotBtn')}
          </button>
        )}
      </div>

      {loading ? (
        <p className="muted-text">{t('lineage.loading')}</p>
      ) : errorMsg ? (
        <p className="error-text">{errorMsg}</p>
      ) : !lineage || lineage.edges.length === 0 ? (
        <p className="sample-submeta">
          {t('lineage.empty')}
        </p>
      ) : (
        <>
          <div className="lineage-svg-frame">
            <svg
              data-testid="sample-lineage-svg"
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="img"
              aria-label={t('lineage.svgAriaLabel')}
            >
              <defs>
                <marker
                  id={markerId}
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--chart-axis)" />
                </marker>
              </defs>

              {/* Directed DAG Edges */}
              {lineage.edges.map((edge) => {
                const from = layout.positions.get(edge.parentSampleId);
                const to = layout.positions.get(edge.childSampleId);
                if (!from || !to) return null;

                const x1 = from.x + NODE_W;
                const y1 = from.y + NODE_H / 2;
                const x2 = to.x;
                const y2 = to.y + NODE_H / 2;
                const cx = (x1 + x2) / 2;
                const midY = (y1 + y2) / 2;
                const relLabel = t(RELATIONSHIP_KEYS[edge.relationshipType]);
                const labelText = edge.ratioOrVolume
                  ? `${relLabel} (${edge.ratioOrVolume})`
                  : relLabel;

                return (
                  <g key={edge.id}>
                    <path
                      d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke="var(--chart-axis)"
                      strokeWidth="1.6"
                      markerEnd={`url(#${markerId})`}
                    />
                    <text
                      x={cx}
                      y={midY - 6}
                      textAnchor="middle"
                      fontSize="10"
                      fontFamily="var(--font-sans)"
                      fill="var(--text-secondary)"
                    >
                      {labelText}
                    </text>
                  </g>
                );
              })}

              {/* Nodes */}
              {lineage.nodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                const shortName =
                  node.name.length > 22
                    ? `${node.name.slice(0, 21)}…`
                    : node.name;
                const qtyLabel =
                  node.quantity !== null
                    ? `${formatNumber(node.quantity)}${node.unitSymbol ? ` ${node.unitSymbol}` : ''}`
                    : node.storageLocation ?? '';

                return (
                  <g
                    key={node.id}
                    className="lineage-svg-node"
                    transform={`translate(${pos.x}, ${pos.y})`}
                    onClick={() => {
                      if (!node.isRoot && onSelectSample) {
                        onSelectSample(node.id);
                      }
                    }}
                  >
                    <rect
                      width={NODE_W}
                      height={NODE_H}
                      rx="8"
                      fill={node.isRoot ? 'var(--accent-tint)' : 'var(--bg-elevated)'}
                      stroke={node.isRoot ? 'var(--accent)' : 'var(--border-strong)'}
                      strokeWidth={node.isRoot ? '2' : '1.2'}
                    />
                    <text
                      x="10"
                      y="19"
                      fontSize="11"
                      fontWeight="700"
                      fontFamily="var(--font-mono)"
                      fill={node.isRoot ? 'var(--accent)' : 'var(--text-primary)'}
                    >
                      {node.sampleCode}
                    </text>
                    <text
                      x="10"
                      y="35"
                      fontSize="11"
                      fontFamily="var(--font-sans)"
                      fill="var(--text-primary)"
                    >
                      {shortName}
                    </text>
                    {qtyLabel && (
                      <text
                        x="10"
                        y="49"
                        fontSize="10"
                        fontFamily="var(--font-mono)"
                        fill="var(--text-muted)"
                      >
                        {qtyLabel.length > 24
                          ? `${qtyLabel.slice(0, 23)}…`
                          : qtyLabel}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('lineage.col.source')}</th>
                  <th>{t('lineage.col.target')}</th>
                  <th>{t('lineage.col.relationship')}</th>
                  <th>{t('lineage.col.ratioOrVolume')}</th>
                  <th>{t('lineage.col.createdBy')}</th>
                </tr>
              </thead>
              <tbody>
                {lineage.edges.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <code className="mono-code">{e.parentSampleCode}</code>
                    </td>
                    <td>
                      <code className="mono-code">{e.childSampleCode}</code>
                    </td>
                    <td>
                      <span className="badge badge-neutral">
                        {t(RELATIONSHIP_KEYS[e.relationshipType])}
                      </span>
                    </td>
                    <td>{e.ratioOrVolume ?? '—'}</td>
                    <td>{e.createdByName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};

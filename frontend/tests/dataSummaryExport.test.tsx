import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { DataSummaryExportSection } from '../src/components/DataSummaryExportSection.js';
import type {
  ActiveLabContext,
  DatasetSummaryItem,
  DatasetSummaryResponse,
} from '../src/types/api.js';

function installMinimalDomShim(): () => void {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  class FakeNode {
    nodeType: number;
    nodeName: string;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    textContentValue = '';
    ownerDocument: FakeDocument | null = null;

    constructor(nodeType: number, nodeName: string) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] ?? null : null;
    }

    get textContent(): string {
      if (this.nodeType === 3 || this.nodeType === 8 || this.childNodes.length === 0) {
        return this.textContentValue;
      }
      return this.childNodes.map((c) => c.textContent).join('');
    }

    set textContent(val: string) {
      this.textContentValue = String(val ?? '');
      this.childNodes = [];
    }

    get nodeValue(): string {
      return this.textContentValue;
    }

    set nodeValue(val: string) {
      this.textContentValue = String(val ?? '');
    }

    appendChild(child: FakeNode): FakeNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore(newNode: FakeNode, refNode: FakeNode | null): FakeNode {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.childNodes.indexOf(refNode);
      if (idx === -1) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.childNodes.splice(idx, 0, newNode);
      return newNode;
    }

    removeChild(child: FakeNode): FakeNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    addEventListener(): void {}
    removeEventListener(): void {}
  }

  class FakeElement extends FakeNode {
    tagName: string;
    attributes = new Map<string, string>();
    style: Record<string, string> = {};
    value = '';
    checked = false;
    disabled = false;
    type = '';
    selected = false;

    constructor(tagName: string) {
      super(1, tagName.toUpperCase());
      this.tagName = tagName.toUpperCase();
    }

    get options(): FakeElement[] {
      return this.childNodes.filter(
        (c): c is FakeElement => c instanceof FakeElement && c.tagName === 'OPTION'
      );
    }

    setAttribute(name: string, value: string): void {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'type') this.type = str;
      if (name === 'disabled') this.disabled = true;
    }

    removeAttribute(name: string): void {
      this.attributes.delete(name);
      if (name === 'disabled') this.disabled = false;
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }

    dispatchEvent(): boolean {
      return true;
    }

    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const walk = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            if (selector === 'svg' && child.tagName === 'SVG') out.push(child);
            else if (selector === 'select' && child.tagName === 'SELECT') out.push(child);
            else if (selector === 'a' && child.tagName === 'A') out.push(child);
            else if (selector.startsWith('#')) {
              if (child.getAttribute('id') === selector.slice(1)) out.push(child);
            } else if (selector.startsWith('[data-testid="')) {
              const wanted = selector.slice(14, -2);
              if (child.getAttribute('data-testid') === wanted) out.push(child);
            }
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    }
  }

  class FakeDocument extends FakeNode {
    defaultView: unknown = null;
    body = new FakeElement('body');
    activeElement: FakeElement | null = null;

    constructor() {
      super(9, '#document');
    }

    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      el.ownerDocument = this;
      return el;
    }

    createElementNS(_ns: string, tag: string): FakeElement {
      return this.createElement(tag);
    }

    createTextNode(text: string): FakeNode {
      const n = new FakeNode(3, '#text');
      n.textContentValue = String(text);
      n.ownerDocument = this;
      return n;
    }

    createComment(text: string): FakeNode {
      const n = new FakeNode(8, '#comment');
      n.textContentValue = String(text);
      n.ownerDocument = this;
      return n;
    }

    createDocumentFragment(): FakeNode {
      const n = new FakeNode(11, '#document-fragment');
      n.ownerDocument = this;
      return n;
    }
  }

  const fakeDoc = new FakeDocument();
  const fakeWin = {
    document: fakeDoc,
    HTMLIFrameElement: FakeElement,
    navigator: { userAgent: 'vitest' },
    location: { hash: '' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  fakeDoc.defaultView = fakeWin;

  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = FakeElement;
  (globalThis as Record<string, unknown>).SVGElement = FakeElement;

  return () => {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).Node = prevNode;
    (globalThis as Record<string, unknown>).Element = prevElement;
    (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  };
}

function triggerReactProp(el: unknown, propName: string): void {
  const rec = el as Record<string, unknown>;
  const propsKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (rec[propsKey] as Record<string, (() => void) | undefined>) : undefined;
  props?.[propName]?.();
}

function collectSvgColorAttrs(node: unknown): string[] {
  const found: string[] = [];
  const walk = (n: { attributes?: Map<string, string>; childNodes?: unknown[] }) => {
    if (n.attributes) {
      for (const attr of ['stroke', 'fill']) {
        const val = n.attributes.get(attr);
        if (val) found.push(val);
      }
    }
    for (const child of n.childNodes ?? []) {
      walk(child as { attributes?: Map<string, string>; childNodes?: unknown[] });
    }
  };
  walk(node as { attributes?: Map<string, string>; childNodes?: unknown[] });
  return found;
}

function changeReactSelect(el: unknown, value: string): void {
  const rec = el as Record<string, unknown>;
  rec.value = value;
  const propsKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (rec[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
  props?.onChange?.({
    target: rec,
    currentTarget: rec,
  });
}

const ACTIVE_LAB: ActiveLabContext = {
  id: 'lab-01',
  code: 'BIOTEK-01',
  name: 'Biyoteknoloji Lab',
  department: 'Tarımsal Biyoteknoloji',
  role: 'researcher',
};

const MOCK_DATASET: DatasetSummaryItem = {
  id: 'ds-001',
  labId: 'lab-01',
  datasetCode: 'DS-PHENO-01',
  title: 'Tuzluluk Stresi Fenotipleme',
  description: null,
  projectId: null,
  projectCode: null,
  experimentId: null,
  experimentCode: 'EXP-01',
  experimentTitle: null,
  elnEntryId: null,
  elnEntryCode: null,
  datasetType: 'phenotyping',
  dataSource: 'manual',
  status: 'validated',
  tags: [],
  metadata: {},
  revisionNumber: 1,
  parentDatasetId: null,
  rootDatasetId: null,
  revisionReason: null,
  finalizedAt: null,
  finalizedByUserId: null,
  finalizedByName: null,
  archivedAt: null,
  createdByUserId: 'u1',
  createdByName: 'Dr. Test',
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z',
  variableCount: 2,
  observationCount: 4,
};

const MOCK_SUMMARY: DatasetSummaryResponse = {
  datasetId: 'ds-001',
  datasetCode: 'DS-PHENO-01',
  datasetTitle: 'Tuzluluk Stresi Fenotipleme',
  experimentCode: 'EXP-01',
  observationCount: 4,
  groupBy: 'experiment_group',
  groupByLabel: 'Deney Grubu',
  lowerBound: 10,
  upperBound: 40,
  hasTimeSeries: true,
  availableGroupByOptions: [
    { key: 'experiment_group', label: 'Deney Grubu', kind: 'builtin' },
    { key: 'treatment', label: 'İşlem / Uygulama', kind: 'builtin' },
  ],
  variables: [
    {
      variableId: 'var-1',
      variableCode: 'PLANT_HT',
      name: 'Bitki Boyu',
      dataType: 'decimal',
      unit: 'cm',
      appliedLowerBound: 10,
      appliedUpperBound: 40,
      overall: {
        n: 4,
        missingCount: 0,
        mean: 26.25,
        sd: 12.5,
        se: 6.25,
        median: 25,
        q1: 18.75,
        q3: 32.5,
        iqr: 13.75,
        min: 12,
        max: 43,
        cvPercent: 47.62,
        outOfRangeCount: 1,
      },
      groups: [
        {
          groupLabel: 'Kontrol',
          n: 2,
          missingCount: 0,
          mean: 36.5,
          sd: 9.192,
          se: 6.5,
          median: 36.5,
          q1: 33.25,
          q3: 39.75,
          iqr: 6.5,
          min: 30,
          max: 43,
          cvPercent: 25.18,
          outOfRangeCount: 1,
          values: [30, 43],
          valuesTruncated: false,
        },
        {
          groupLabel: 'Stres',
          n: 2,
          missingCount: 0,
          mean: 16,
          sd: 5.657,
          se: 4,
          median: 16,
          q1: 14,
          q3: 18,
          iqr: 4,
          min: 12,
          max: 20,
          cvPercent: 35.36,
          outOfRangeCount: 0,
          values: [12, 20],
          valuesTruncated: false,
        },
      ],
      timeSeries: [
        {
          observedAt: '2026-06-01T10:00:00.000Z',
          value: 30,
          groupLabel: 'Kontrol',
          observationCode: 'OBS-1',
          sampleCode: 'SMP-1',
          outOfRange: false,
        },
        {
          observedAt: '2026-06-02T10:00:00.000Z',
          value: 43,
          groupLabel: 'Kontrol',
          observationCode: 'OBS-2',
          sampleCode: 'SMP-2',
          outOfRange: true,
        },
        {
          observedAt: '2026-06-03T10:00:00.000Z',
          value: 12,
          groupLabel: 'Stres',
          observationCode: 'OBS-3',
          sampleCode: 'SMP-3',
          outOfRange: false,
        },
        {
          observedAt: '2026-06-04T10:00:00.000Z',
          value: 20,
          groupLabel: 'Stres',
          observationCode: 'OBS-4',
          sampleCode: 'SMP-4',
          outOfRange: false,
        },
      ],
      timeSeriesTruncated: false,
    },
  ],
};

describe('DataSummaryExportSection — Summary table, inline SVG charts & tidy export', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDomShim();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    restoreDom();
  });

  it('renders descriptive summary table, inline SVG box-jitter & time-series charts, and tidy export URLs', async () => {
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      items: [MOCK_DATASET],
      pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'listAnalysesApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1 },
    });
    const summarySpy = vi
      .spyOn(apiClient, 'fetchDatasetSummaryApi')
      .mockResolvedValue({ summary: MOCK_SUMMARY });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<DataSummaryExportSection activeLab={ACTIVE_LAB} />);
    });

    const q = (s: string) =>
      (container as unknown as { querySelectorAll: (sel: string) => Array<{ getAttribute: (k: string) => string | null; textContent: string }> }).querySelectorAll(s);

    expect(summarySpy).toHaveBeenCalledWith('ds-001', {
      groupBy: null,
      lowerBound: null,
      upperBound: null,
    });

    // Summary table rendered with variable & group stats
    expect(q('[data-testid="descriptive-summary-table"]').length).toBe(1);
    const text = container.textContent ?? '';
    expect(text).toContain('Veri Özeti & Dışa Aktarım');
    expect(text).toContain('Bitki Boyu');
    expect(text).toContain('Kontrol');
    expect(text).toContain('Stres');
    expect(text).toContain('36.5');
    expect(text).toContain('25.18%');

    // Inline SVG charts rendered (zero external charting library)
    const boxChart = q('[data-testid="box-jitter-chart"]');
    const tsChart = q('[data-testid="time-series-chart"]');
    expect(boxChart.length).toBe(1);
    expect(tsChart.length).toBe(1);
    expect(q('[data-testid="box-lower-bound-line"]').length).toBe(1);
    expect(q('[data-testid="box-upper-bound-line"]').length).toBe(1);

    // One-click export links point to /datasets/:id/export-tidy
    const tidyCsvLink = q('[data-testid="export-tidy-csv-link"]')[0];
    const tidyTsvLink = q('[data-testid="export-tidy-tsv-link"]')[0];
    const summaryCsvLink = q('[data-testid="export-summary-csv-link"]')[0];
    expect(tidyCsvLink?.getAttribute('href')).toContain('/datasets/ds-001/export-tidy?format=csv');
    expect(tidyTsvLink?.getAttribute('href')).toContain('/datasets/ds-001/export-tidy?format=tsv');
    expect(summaryCsvLink?.getAttribute('href')).toContain(
      '/datasets/ds-001/export-tidy?format=summary_csv'
    );

    // Changing groupBy triggers a fresh summary request with the selected factor
    const groupSelect = q('#summary-groupby-select')[0];
    await act(async () => {
      changeReactSelect(groupSelect, 'experiment_group');
    });
    expect(summarySpy).toHaveBeenCalledWith('ds-001', {
      groupBy: 'experiment_group',
      lowerBound: null,
      upperBound: null,
    });

    // Historical archive section stays hidden when there are no legacy analyses
    expect(q('[data-testid="historical-analyses-archive"]').length).toBe(0);

    await act(async () => {
      root.unmount();
    });
  });

  it('uses dual-theme CSS chart tokens (var(--chart-*)) and updates hover readout strips immediately', async () => {
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      items: [MOCK_DATASET],
      pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'listAnalysesApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'fetchDatasetSummaryApi').mockResolvedValue({
      summary: MOCK_SUMMARY,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<DataSummaryExportSection activeLab={ACTIVE_LAB} />);
    });

    const q = (s: string) =>
      (
        container as unknown as {
          querySelectorAll: (sel: string) => Array<{
            getAttribute: (k: string) => string | null;
            textContent: string;
          }>;
        }
      ).querySelectorAll(s);

    const boxChart = q('[data-testid="box-jitter-chart"]')[0];
    const tsChart = q('[data-testid="time-series-chart"]')[0];
    expect(boxChart).toBeDefined();
    expect(tsChart).toBeDefined();

    // Verify both SVGs reference var(--chart-*) tokens and zero hardcoded hex colors
    const boxColors = collectSvgColorAttrs(boxChart);
    const tsColors = collectSvgColorAttrs(tsChart);
    const allSvgColors = [...boxColors, ...tsColors];

    expect(allSvgColors.some((c) => c.includes('var(--chart-grid)'))).toBe(true);
    expect(allSvgColors.some((c) => c.includes('var(--chart-axis)'))).toBe(true);
    expect(allSvgColors.some((c) => c.includes('var(--chart-primary)'))).toBe(true);
    expect(allSvgColors.some((c) => c.includes('var(--chart-primary-fill)'))).toBe(true);
    expect(allSvgColors.some((c) => c.includes('var(--chart-mean)'))).toBe(true);
    expect(allSvgColors.some((c) => c.includes('var(--chart-outlier)'))).toBe(true);
    expect(allSvgColors.some((c) => c.includes('var(--chart-tolerance)'))).toBe(true);
    expect(allSvgColors.some((c) => /#[0-9a-fA-F]{3,8}/.test(c))).toBe(false);

    // Box-jitter hover readout: default overall -> group hover -> point hover -> mouse leave
    const boxReadout = q('[data-testid="box-chart-hover-readout"]')[0];
    expect(boxReadout?.textContent).toContain('Genel');
    expect(boxReadout?.textContent).toContain('n=4');

    const firstGroup = q('[data-testid="box-group-0"]')[0];
    await act(async () => {
      triggerReactProp(firstGroup, 'onMouseEnter');
    });
    expect(boxReadout?.textContent).toContain('Kontrol');
    expect(boxReadout?.textContent).toContain('Med: 36.5');
    expect(boxReadout?.textContent).toContain('IQR: 6.5');

    const outlierPoint = q('[data-testid="box-point-0-1"]')[0];
    await act(async () => {
      triggerReactProp(outlierPoint, 'onMouseEnter');
    });
    expect(boxReadout?.textContent).toContain('Ölçüm: 43 cm');
    expect(boxReadout?.textContent).toContain('Sınır Dışı');

    await act(async () => {
      triggerReactProp(boxChart, 'onMouseLeave');
    });
    expect(boxReadout?.textContent).toContain('Genel');

    // Time-series hover readout: default -> point hover -> mouse leave
    const tsReadout = q('[data-testid="timeseries-chart-hover-readout"]')[0];
    expect(tsReadout?.textContent).toContain('4 gözlem');

    const tsOutlierPt = q('[data-testid="ts-point-0-1"]')[0];
    await act(async () => {
      triggerReactProp(tsOutlierPt, 'onMouseEnter');
    });
    expect(tsReadout?.textContent).toContain('Kontrol');
    expect(tsReadout?.textContent).toContain('43 cm');
    expect(tsReadout?.textContent).toContain('SMP-2');
    expect(tsReadout?.textContent).toContain('Sınır Dışı');

    await act(async () => {
      triggerReactProp(tsChart, 'onMouseLeave');
    });
    expect(tsReadout?.textContent).toContain('4 gözlem');

    await act(async () => {
      root.unmount();
    });
  });

  it('scales BoxJitterSvgChart to data range when tolerance bound is far off-scale and allows toggling fit-to-tolerance', async () => {
    const farBoundSummary: DatasetSummaryResponse = {
      ...MOCK_SUMMARY,
      lowerBound: null,
      upperBound: 50,
      variables: [
        {
          ...MOCK_SUMMARY.variables[0]!,
          appliedLowerBound: null,
          appliedUpperBound: 50,
          overall: {
            ...MOCK_SUMMARY.variables[0]!.overall,
            min: 4.95,
            max: 15.7,
            median: 10.2,
            mean: 10.3,
            q1: 7.5,
            q3: 13.1,
            iqr: 5.6,
            outOfRangeCount: 0,
          },
          groups: [
            {
              ...MOCK_SUMMARY.variables[0]!.groups[0]!,
              min: 4.95,
              max: 15.7,
              median: 10.2,
              mean: 10.3,
              q1: 7.5,
              q3: 13.1,
              iqr: 5.6,
              outOfRangeCount: 0,
              values: [4.95, 8.2, 12.1, 15.7],
            },
          ],
        },
      ],
    };

    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      items: [MOCK_DATASET],
      pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'listAnalysesApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'fetchDatasetSummaryApi').mockResolvedValue({
      summary: farBoundSummary,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<DataSummaryExportSection activeLab={ACTIVE_LAB} />);
    });

    const q = (s: string) =>
      (
        container as unknown as {
          querySelectorAll: (sel: string) => Array<{
            getAttribute: (k: string) => string | null;
            textContent: string;
            childNodes: Array<Record<string, unknown>>;
          }>;
        }
      ).querySelectorAll(s);

    // By default, upper bound 50 is far from 4.95–15.7 so off-scale indicator is shown instead of squashing chart
    const offScaleIndicator = q('[data-testid="box-upper-bound-offscale"]')[0];
    expect(offScaleIndicator).toBeDefined();
    expect(offScaleIndicator?.textContent).toContain('Üst Sınır: 50');
    expect(offScaleIndicator?.textContent).toContain('tüm değerler sınır içinde');
    expect(q('[data-testid="box-upper-bound-line"]').length).toBe(0);

    // Toggling "Tolerans ölçeğine sığdır" includes the upper bound line on the Y-axis
    const toggleLabel = q('[data-testid="box-fit-tolerance-toggle"]')[0];
    expect(toggleLabel).toBeDefined();
    const checkbox = toggleLabel!.childNodes.find((c) => c.tagName === 'INPUT');
    expect(checkbox).toBeDefined();

    await act(async () => {
      const rec = checkbox as Record<string, unknown>;
      rec.checked = true;
      const propsKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
      const props = propsKey ? (rec[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
      props?.onChange?.({ target: { checked: true }, currentTarget: { checked: true } });
    });

    expect(q('[data-testid="box-upper-bound-offscale"]').length).toBe(0);
    expect(q('[data-testid="box-upper-bound-line"]').length).toBe(1);

    await act(async () => {
      root.unmount();
    });
  });
});

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { InstrumentParserDrawer } from '../src/components/InstrumentParserDrawer.js';
import { WorklistsSection } from '../src/components/WorklistsSection.js';
import type {
  ActiveLabContext,
  BuiltInInstrumentPreset,
  InstrumentImportCommitResponse,
  InstrumentImportPreviewResponse,
  WorklistDetailResponse,
  WorklistSummaryItem,
} from '../src/types/api.js';

function installDomShim(): () => void {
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
    appendChild(child: FakeNode): FakeNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(newNode: FakeNode, refNode: FakeNode | null): FakeNode {
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      newNode.parentNode = this;
      if (!refNode) {
        this.childNodes.push(newNode);
        return newNode;
      }
      const idx = this.childNodes.indexOf(refNode);
      if (idx === -1) this.childNodes.push(newNode);
      else this.childNodes.splice(idx, 0, newNode);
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
    contains(other: FakeNode | null): boolean {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(): void {}
    removeEventListener(): void {}
  }

  class FakeElement extends FakeNode {
    tagName: string;
    attributes = new Map<string, string>();
    style: Record<string, string> = {};
    disabled = false;
    value = '';
    type = '';
    selected = false;
    checked = false;

    constructor(tagName: string) {
      super(1, tagName.toUpperCase());
      this.tagName = tagName.toUpperCase();
    }
    get options(): FakeElement[] {
      return this.childNodes.filter(
        (c): c is FakeElement => c instanceof FakeElement && c.tagName === 'OPTION'
      );
    }
    setAttribute(name: string, val: string): void {
      this.attributes.set(name, String(val));
    }
    setAttributeNS(_ns: string | null, name: string, val: string): void {
      this.attributes.set(name, String(val));
    }
    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name: string): void {
      this.attributes.delete(name);
    }
    focus(): void {}
    click(): void {}
    remove(): void {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    get children(): FakeElement[] {
      return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
    }
  }

  class FakeDocument extends FakeNode {
    documentElement: FakeElement;
    body: FakeElement;
    head: FakeElement;
    defaultView: unknown;

    constructor() {
      super(9, '#document');
      this.documentElement = new FakeElement('html');
      this.head = new FakeElement('head');
      this.body = new FakeElement('body');
      this.documentElement.ownerDocument = this;
      this.head.ownerDocument = this;
      this.body.ownerDocument = this;
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
    }
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      el.ownerDocument = this;
      return el;
    }
    createElementNS(_ns: string, tag: string): FakeElement {
      const el = new FakeElement(tag);
      el.ownerDocument = this;
      return el;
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
  }

  const fakeDoc = new FakeDocument();
  const fakeWin = {
    document: fakeDoc,
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { href: 'http://localhost:5173' },
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    SVGElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLSelectElement: FakeElement,
    HTMLIFrameElement: FakeElement,
    HTMLButtonElement: FakeElement,
  };
  fakeDoc.defaultView = fakeWin;

  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).SVGElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLInputElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLTextAreaElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLSelectElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return () => {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).Node = prevNode;
    (globalThis as Record<string, unknown>).Element = prevElement;
    (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  };
}

function findElements(
  root: unknown,
  predicate: (el: Record<string, unknown>) => boolean
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const walk = (node: Record<string, unknown> | null | undefined) => {
    if (!node) return;
    if (node.nodeType === 1 && predicate(node)) out.push(node);
    const children = (node.childNodes as Array<Record<string, unknown>>) ?? [];
    for (const child of children) walk(child);
  };
  walk(root as Record<string, unknown>);
  return out;
}

function getByTestId(root: unknown, testId: string): Record<string, unknown> | undefined {
  return findElements(
    root,
    (el) => (el.getAttribute as (k: string) => string | null)('data-testid') === testId
  )[0];
}

function clickReact(el: unknown): void {
  const rec = el as Record<string, unknown>;
  const propsKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (rec[propsKey] as { onClick?: (e: unknown) => void }) : undefined;
  props?.onClick?.({
    preventDefault: () => {},
    stopPropagation: () => {},
    target: rec,
    currentTarget: rec,
  });
}

function changeReactValue(el: unknown, value: string): void {
  const rec = el as Record<string, unknown>;
  rec.value = value;
  const propsKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (rec[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
  props?.onChange?.({ target: rec, currentTarget: rec });
}

const activeLab: ActiveLabContext = {
  id: 'lab-1',
  code: 'GEN-01',
  name: 'Genomik Laboratuvarı',
  department: 'Biyoteknoloji',
  role: 'lab_admin',
};

const sampleWorklist: WorklistSummaryItem = {
  id: 'wl-1',
  labId: 'lab-1',
  projectId: null,
  projectCode: null,
  projectName: null,
  activityId: null,
  code: 'WL-96-001',
  title: 'qPCR 96-Well Plaka 1',
  worklistType: 'plate_96',
  status: 'in_progress',
  equipmentId: null,
  equipmentCode: null,
  equipmentName: null,
  analyticalMethodId: null,
  analyticalMethodCode: null,
  analyticalMethodName: null,
  analyticalRunId: null,
  plateRows: 8,
  plateCols: 12,
  assignedTo: null,
  assignedToName: null,
  notes: null,
  createdBy: 'u-1',
  createdByName: 'Prof. Dr. Aylin Kaya',
  createdAt: '2026-12-25T10:00:00Z',
  updatedAt: '2026-12-25T10:00:00Z',
  totalItems: 2,
  measuredCount: 1,
  verifiedCount: 0,
  failedQcCount: 0,
};

const sampleDetail: WorklistDetailResponse = {
  worklist: sampleWorklist,
  items: [
    {
      id: 'wi-1',
      labId: 'lab-1',
      worklistId: 'wl-1',
      sequenceNo: 1,
      plateRow: 1,
      plateCol: 1,
      plateLabel: 'A1',
      wellRole: 'blank',
      sampleId: null,
      sampleCode: null,
      sampleName: null,
      analyteName: 'ACT1',
      expectedValue: 0,
      measuredValue: 0.01,
      unitId: null,
      unitSymbol: null,
      unitText: 'Ct',
      status: 'measured',
      qcFlag: 'pass',
      analyticalResultId: null,
      notes: null,
      updatedBy: 'u-1',
      updatedAt: '2026-12-25T10:05:00Z',
    },
    {
      id: 'wi-2',
      labId: 'lab-1',
      worklistId: 'wl-1',
      sequenceNo: 2,
      plateRow: 1,
      plateCol: 2,
      plateLabel: 'A2',
      wellRole: 'sample',
      sampleId: 'smp-1',
      sampleCode: 'SMP-001',
      sampleName: 'Buğday Yaprak',
      analyteName: 'ACT1',
      expectedValue: null,
      measuredValue: null,
      unitId: null,
      unitSymbol: null,
      unitText: 'Ct',
      status: 'pending',
      qcFlag: 'not_evaluated',
      analyticalResultId: null,
      notes: null,
      updatedBy: 'u-1',
      updatedAt: '2026-12-25T10:05:00Z',
    },
  ],
};

const samplePresets: BuiltInInstrumentPreset[] = [
  {
    presetCode: 'NANODROP_UVVIS_TSV',
    name: 'NanoDrop / UV-Vis Spektrofotometre (TSV)',
    description: 'Sekme ayrılmış konsantrasyon çıktısı.',
    instrumentType: 'spectrophotometer',
    sampleFileName: 'nanodrop.tsv',
    sampleContent: 'Sample ID\tNucleic Acid(ng/uL)\tUnit\nSMP-001\t142,8\tng/uL',
    config: {
      format: 'delimited_table',
      delimiter: '\t',
      sampleCodeColumn: 'Sample ID',
      valueColumn: 'Nucleic Acid(ng/uL)',
      unitColumn: 'Unit',
    },
  },
];

describe('Phase 3A Frontend — WorklistsSection & InstrumentParserDrawer', () => {
  let cleanupDom: () => void;

  beforeEach(() => {
    cleanupDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupDom();
  });

  it('1. WorklistsSection toggles between Table and 96-Well Plate Map views and saves bulk results atomically', async () => {
    vi.spyOn(apiClient, 'listWorklistsApi').mockResolvedValue({ worklists: [sampleWorklist] });
    vi.spyOn(apiClient, 'getWorklistDetailApi').mockResolvedValue(sampleDetail);
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalMethodsApi').mockResolvedValue({ methods: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalRunsApi').mockResolvedValue({ runs: [] });

    const bulkUpdateSpy = vi.spyOn(apiClient, 'bulkUpdateWorklistResultsApi').mockResolvedValue({
      worklist: { ...sampleWorklist, measuredCount: 2 },
      updatedCount: 1,
      items: [
        sampleDetail.items[0]!,
        { ...sampleDetail.items[1]!, measuredValue: 21.45, status: 'measured' },
      ],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<WorklistsSection activeLab={activeLab} projects={[]} canWrite={true} />);
    });

    // Initially Table View is visible
    expect(getByTestId(container, 'worklist-table-view')).toBeTruthy();
    expect(getByTestId(container, 'worklist-row-A2')).toBeTruthy();

    // Switch to 96-Well Plate Map view
    const plateBtn = getByTestId(container, 'worklist-view-plate-btn');
    expect(plateBtn).toBeTruthy();
    await act(async () => {
      clickReact(plateBtn);
    });

    expect(getByTestId(container, 'worklist-plate-grid')).toBeTruthy();
    const wellA2 = getByTestId(container, 'wl-well-A2');
    expect(wellA2).toBeTruthy();

    // Click well A2 to open well inspector and enter a measured value
    await act(async () => {
      clickReact(wellA2);
    });
    const inspectorInput = getByTestId(container, 'wl-inspector-measured-input');
    expect(inspectorInput).toBeTruthy();

    await act(async () => {
      changeReactValue(inspectorInput, '21,45');
    });

    // Save bulk results
    const saveBtn = getByTestId(container, 'worklist-save-results-btn');
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      clickReact(saveBtn);
    });

    expect(bulkUpdateSpy).toHaveBeenCalledTimes(1);
    expect(bulkUpdateSpy).toHaveBeenCalledWith('wl-1', [
      expect.objectContaining({
        itemId: 'wi-2',
        measuredValue: 21.45,
        status: 'measured',
      }),
    ]);

    const notice = getByTestId(container, 'worklist-notice-banner');
    expect(String(notice?.textContent ?? '')).toContain('1 kuyu sonucu atomik olarak kaydedildi');

    await act(async () => {
      root.unmount();
    });
  });

  it('2. InstrumentParserDrawer loads presets, renders live preview rows, and commits import with SHA-256 evidence', async () => {
    vi.spyOn(apiClient, 'listInstrumentParserPresetsApi').mockResolvedValue({
      presets: samplePresets,
    });
    vi.spyOn(apiClient, 'listInstrumentParserProfilesApi').mockResolvedValue({ profiles: [] });
    vi.spyOn(apiClient, 'listInstrumentImportLogsApi').mockResolvedValue({ logs: [] });

    const mockPreview: InstrumentImportPreviewResponse = {
      fileName: 'nanodrop.tsv',
      fileSha256: 'a'.repeat(64),
      format: 'delimited_table',
      detectedDelimiter: '\t',
      parsedRowCount: 1,
      validRowCount: 1,
      matchedSampleCount: 1,
      unmatchedSampleCount: 0,
      rows: [
        {
          rowIndex: 2,
          sampleCode: 'SMP-001',
          plateRow: null,
          plateCol: null,
          plateLabel: null,
          analyteName: 'Nucleic Acid',
          rawValue: '142,8',
          numericValue: 142.8,
          unitText: 'ng/uL',
          warnings: [],
          matchedSampleId: 'smp-1',
          matchedSampleName: 'Buğday Yaprak',
          matchedWorklistItemId: 'wi-2',
          matchStatus: 'matched',
        },
      ],
      warnings: [],
    };
    const previewSpy = vi
      .spyOn(apiClient, 'previewInstrumentImportApi')
      .mockResolvedValue(mockPreview);

    const mockCommit: InstrumentImportCommitResponse = {
      rawFileId: 'file-ev-001',
      fileSha256: 'a'.repeat(64),
      parsedRowCount: 1,
      importedRowCount: 1,
      skippedRowCount: 0,
      warnings: [],
      importLog: {
        id: 'log-1',
        labId: 'lab-1',
        profileId: null,
        profileCode: null,
        profileName: null,
        targetType: 'worklist',
        targetId: 'wl-1',
        rawFileId: 'file-ev-001',
        fileName: 'nanodrop.tsv',
        fileSha256: 'a'.repeat(64),
        parsedRowCount: 1,
        importedRowCount: 1,
        skippedRowCount: 0,
        warnings: [],
        importedBy: 'u-1',
        importedByName: 'Prof. Dr. Aylin Kaya',
        importedAt: '2026-12-25T10:10:00Z',
      },
    };
    const commitSpy = vi
      .spyOn(apiClient, 'commitInstrumentImportApi')
      .mockResolvedValue(mockCommit);

    const onImported = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <InstrumentParserDrawer
          open={true}
          onClose={() => {}}
          targetType="worklist"
          targetId="wl-1"
          targetLabel="Çalışma Listesi: WL-96-001"
          onImported={onImported}
        />
      );
    });

    // Load sample data from preset
    const loadSampleBtn = getByTestId(container, 'parser-load-sample-btn');
    expect(loadSampleBtn).toBeTruthy();
    await act(async () => {
      clickReact(loadSampleBtn);
    });

    // Trigger live preview
    const previewBtn = getByTestId(container, 'parser-preview-btn');
    await act(async () => {
      clickReact(previewBtn);
    });

    expect(previewSpy).toHaveBeenCalledTimes(1);
    const previewTable = getByTestId(container, 'parser-preview-table');
    expect(previewTable).toBeTruthy();
    expect(String(previewTable?.textContent ?? '')).toContain('SMP-001');
    expect(String(previewTable?.textContent ?? '')).toContain('142.8');

    // Commit import
    const importBtn = getByTestId(container, 'parser-import-btn');
    await act(async () => {
      clickReact(importBtn);
    });

    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith(mockCommit);
    const successBanner = getByTestId(container, 'parser-import-success');
    expect(String(successBanner?.textContent ?? '')).toContain('file-ev-001');

    await act(async () => {
      root.unmount();
    });
  });
});

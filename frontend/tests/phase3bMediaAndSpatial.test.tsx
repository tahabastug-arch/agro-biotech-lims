import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { ExperimentSpatialMapPanel } from '../src/components/ExperimentSpatialMapPanel.js';
import { MediaRecipesPanel } from '../src/components/MediaRecipesPanel.js';
import type {
  ContaminationAnalyticsReport,
  ExperimentDetailItem,
  MediaBatchItem,
  MediaRecipeItem,
  MediaRecipePreset,
  SpatialLayoutDetail,
  SpatialLayoutSummary,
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
      return this.createElement(tag);
    }
    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, '#text');
      node.textContentValue = String(text ?? '');
      node.ownerDocument = this;
      return node;
    }
    createComment(text: string): FakeNode {
      const node = new FakeNode(8, '#comment');
      node.textContentValue = String(text ?? '');
      node.ownerDocument = this;
      return node;
    }
  }

  const doc = new FakeDocument();
  const win = {
    document: doc,
    navigator: { userAgent: 'vitest' },
    location: { href: 'http://localhost:5173/' },
    addEventListener: () => {},
    removeEventListener: () => {},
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
  doc.defaultView = win;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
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

type DomNode = {
  tagName?: string;
  attributes?: Map<string, string>;
  childNodes?: DomNode[];
  textContent?: string;
  [k: string]: unknown;
};

function findAll(root: DomNode, pred: (n: DomNode) => boolean): DomNode[] {
  const out: DomNode[] = [];
  const walk = (n: DomNode) => {
    if (pred(n)) out.push(n);
    for (const c of n.childNodes ?? []) walk(c);
  };
  walk(root);
  return out;
}

function findByTestId(root: DomNode, id: string): DomNode | undefined {
  return findAll(root, (n) => n.attributes?.get('data-testid') === id)[0];
}

function getReactProps(node: DomNode): Record<string, unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  return key ? (node[key] as Record<string, unknown>) : {};
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('Phase 3B Frontend Components — MediaRecipesPanel & ExperimentSpatialMapPanel', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('1. MediaRecipesPanel scales recipe ingredients live, creates media batch, and renders inline SVG contamination charts', async () => {
    const presets: MediaRecipePreset[] = [
      {
        key: 'MS',
        suggestedCode: 'MS-STD-01',
        name: 'Murashige & Skoog (MS)',
        baseFormula: 'MS',
        referenceVolumeMl: 1000,
        targetPh: 5.8,
        autoclaveTempC: 121,
        autoclaveDurationMin: 20,
        gellingAgent: 'Agar (8 g/L)',
        notes: 'Standart MS',
        ingredients: [
          { ingredientName: 'MS Bazal Tuz', role: 'basal_salt', amountPerLiter: 4.43, unitText: 'g', addTiming: 'pre_autoclave', sortOrder: 1 },
          { ingredientName: 'Sükroz', role: 'sugar', amountPerLiter: 30, unitText: 'g', addTiming: 'pre_autoclave', sortOrder: 2 },
        ],
      },
    ];

    const recipe: MediaRecipeItem = {
      id: 'rec-1',
      code: 'MS-STD-01',
      name: 'Murashige & Skoog (MS)',
      baseFormula: 'MS',
      referenceVolumeMl: 1000,
      targetPh: 5.8,
      autoclaveTempC: 121,
      autoclaveDurationMin: 20,
      gellingAgent: 'Agar (8 g/L)',
      notes: 'Standart MS',
      isActive: true,
      createdBy: 'u-1',
      createdByName: 'Dr. Ayşe',
      createdAt: '2026-12-20T09:00:00Z',
      updatedAt: '2026-12-20T09:00:00Z',
      batchCount: 1,
      ingredients: [
        {
          id: 'ing-1',
          recipeId: 'rec-1',
          inventoryItemId: null,
          inventoryItemCode: null,
          inventoryItemName: null,
          ingredientName: 'MS Bazal Tuz',
          role: 'basal_salt',
          amountPerLiter: 4.43,
          unitId: null,
          unitText: 'g',
          stockConcentration: null,
          addTiming: 'pre_autoclave',
          sortOrder: 1,
        },
        {
          id: 'ing-2',
          recipeId: 'rec-1',
          inventoryItemId: null,
          inventoryItemCode: null,
          inventoryItemName: null,
          ingredientName: 'Sükroz',
          role: 'sugar',
          amountPerLiter: 30,
          unitId: null,
          unitText: 'g',
          stockConcentration: null,
          addTiming: 'pre_autoclave',
          sortOrder: 2,
        },
      ],
    };

    const batches: MediaBatchItem[] = [
      {
        id: 'mb-1',
        batchCode: 'MB-MS-001',
        recipeId: 'rec-1',
        recipeCode: 'MS-STD-01',
        recipeName: 'Murashige & Skoog (MS)',
        baseFormula: 'MS',
        preparedVolumeMl: 500,
        scaledIngredients: [],
        measuredPh: 5.79,
        autoclaveTempC: 121,
        autoclaveDurationMin: 20,
        autoclaveCycleCode: 'AC-01',
        equipmentId: null,
        equipmentCode: null,
        equipmentName: null,
        preparedBy: 'u-1',
        preparedByName: 'Dr. Ayşe',
        preparedAt: '2026-12-21T10:00:00Z',
        expiresAt: null,
        status: 'in_use',
        notes: null,
        updatedAt: '2026-12-21T10:00:00Z',
        cultureCount: 4,
        contaminatedCultureCount: 1,
        stockUsages: [],
      },
    ];

    const analytics: ContaminationAnalyticsReport = {
      summary: { totalCultures: 10, contaminatedCultures: 3, cleanCultures: 7, contaminationRatePct: 30 },
      byAgent: [
        { agent: 'bacterial', count: 2, shareOfContaminatedPct: 66.67, rateOfTotalPct: 20 },
        { agent: 'fungal', count: 1, shareOfContaminatedPct: 33.33, rateOfTotalPct: 10 },
      ],
      byRecipe: [
        { recipeId: 'rec-1', recipeCode: 'MS-STD-01', recipeName: 'Murashige & Skoog', baseFormula: 'MS', totalCultures: 10, contaminatedCultures: 3, contaminationRatePct: 30 },
      ],
      byBatch: [
        { batchId: 'mb-1', batchCode: 'MB-MS-001', recipeName: 'Murashige & Skoog', autoclaveCycleCode: 'AC-01', totalCultures: 10, contaminatedCultures: 3, contaminationRatePct: 30 },
      ],
      byAutoclaveCycle: [
        { cycleCode: 'AC-01', batchCount: 1, totalCultures: 10, contaminatedCultures: 3, contaminationRatePct: 30 },
      ],
      byOperator: [
        { userId: 'u-1', operatorName: 'Dr. Ayşe', totalCultures: 10, contaminatedCultures: 3, contaminationRatePct: 30 },
      ],
      bySubcultureCount: [
        { subcultureCount: 0, label: 'Pasaj 0 (Başlangıç)', totalCultures: 6, contaminatedCultures: 1, contaminationRatePct: 16.67 },
        { subcultureCount: 1, label: 'Pasaj 1', totalCultures: 4, contaminatedCultures: 2, contaminationRatePct: 50 },
      ],
    };

    vi.spyOn(apiClient, 'listMediaPresetsApi').mockResolvedValue({ presets });
    vi.spyOn(apiClient, 'listMediaRecipesApi').mockResolvedValue({ items: [recipe] });
    vi.spyOn(apiClient, 'listMediaBatchesApi').mockResolvedValue({ items: batches });
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'listInventoryItemsApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 25, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'getContaminationAnalyticsApi').mockResolvedValue({ analytics });
    const createBatchSpy = vi.spyOn(apiClient, 'createMediaBatchApi').mockResolvedValue({
      batch: { ...batches[0]!, id: 'mb-2', batchCode: 'MB-MS-NEW' },
    });

    const container = document.createElement('div') as unknown as DomNode;
    document.body.appendChild(container as unknown as Node);
    const root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(<MediaRecipesPanel labId="lab-1" canWrite={true} />);
    });
    await flush();

    // Live scaling at default 500 mL -> 4.43 * 0.5 = 2.215 g, 30 * 0.5 = 15 g
    const scaledTable = findByTestId(container, 'scaled-ingredients-table');
    expect(scaledTable?.textContent).toContain('2.215 g');
    expect(scaledTable?.textContent).toContain('15 g');

    // Change volume to 2000 mL -> 8.86 g and 60 g
    const volInput = findByTestId(container, 'media-scale-volume-input')!;
    await act(async () => {
      (getReactProps(volInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: '2000' },
      });
    });
    expect(findByTestId(container, 'scaled-ingredients-table')?.textContent).toContain('8.86 g');
    expect(findByTestId(container, 'scaled-ingredients-table')?.textContent).toContain('60 g');

    // Open Prepare Batch drawer and submit
    const openBatchBtn = findByTestId(container, 'prepare-batch-from-recipe-btn')!;
    await act(async () => {
      (getReactProps(openBatchBtn).onClick as () => void)();
    });
    const batchForm = findAll(container, (n) => n.attributes?.get('id') === 'create-media-batch-form')[0]!;
    await act(async () => {
      (getReactProps(batchForm).onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
    });
    await flush();
    expect(createBatchSpy).toHaveBeenCalledTimes(1);

    // Switch to Contamination Analytics tab and verify KPIs & inline SVGs
    const contamTab = findByTestId(container, 'media-subtab-contamination')!;
    await act(async () => {
      (getReactProps(contamTab).onClick as () => void)();
    });
    await flush();

    expect(findByTestId(container, 'kpi-total-cultures')?.textContent).toBe('10');
    expect(findByTestId(container, 'kpi-contaminated-cultures')?.textContent).toBe('3');
    expect(findByTestId(container, 'kpi-contamination-rate')?.textContent).toContain('30.0');

    const svgs = findAll(container, (n) => n.tagName === 'SVG');
    expect(svgs.length).toBeGreaterThanOrEqual(4);
    expect(findByTestId(container, 'chart-by-agent')?.textContent).toContain('Bakteriyel');
    expect(findByTestId(container, 'chart-by-subculture')?.textContent).toContain('Pasaj 1');

    await act(async () => {
      root.unmount();
    });
  });

  it('2. ExperimentSpatialMapPanel renders 2D grid, randomizes RCBD/CRD with seed, and submits cell observations', async () => {
    const experiment: ExperimentDetailItem = {
      id: 'exp-1',
      experimentCode: 'EXP-GH-01',
      title: 'Sera Kuraklık Deneyi',
      projectId: 'proj-1',
      project: { id: 'proj-1', code: 'PRJ-01', title: 'Buğday Islahı' },
      objective: null,
      description: null,
      leadResearcherId: 'u-1',
      leadResearcher: { id: 'u-1', fullName: 'Dr. Ayşe', email: 'ayse@lab.local' },
      experimentType: 'stress_tolerance',
      designType: 'randomized_complete_block',
      designConfig: {},
      organismSpecies: 'Triticum aestivum',
      genotypeCultivar: 'Bezostaya',
      experimentalMaterial: null,
      experimentalUnit: 'Saksı',
      treatmentSummary: null,
      plannedReplicatesPerGroup: 3,
      startDate: '2026-12-01',
      endDate: null,
      status: 'active',
      notes: null,
      metadata: {},
      archivedAt: null,
      createdByUserId: 'u-1',
      createdAt: '2026-12-01T08:00:00Z',
      updatedAt: '2026-12-01T08:00:00Z',
      groupsCount: 2,
      replicatesCount: 0,
      linkedSamplesCount: 0,
      groups: [
        {
          id: 'grp-1',
          experimentId: 'exp-1',
          groupCode: 'CTRL',
          name: 'Kontrol',
          groupType: 'control',
          treatmentName: 'Normal Sulama',
          treatmentDose: null,
          treatmentUnit: null,
          experimentalUnit: null,
          replicateCount: 2,
          blockLabel: null,
          description: null,
          factors: {},
          displayOrder: 1,
          isActive: true,
          replicatesCount: 0,
          createdAt: '2026-12-01T08:00:00Z',
          updatedAt: '2026-12-01T08:00:00Z',
        },
        {
          id: 'grp-2',
          experimentId: 'exp-1',
          groupCode: 'DRT',
          name: 'Kuraklık',
          groupType: 'treatment',
          treatmentName: '%40 Sulama',
          treatmentDose: 40,
          treatmentUnit: '%',
          experimentalUnit: null,
          replicateCount: 2,
          blockLabel: null,
          description: null,
          factors: {},
          displayOrder: 2,
          isActive: true,
          replicatesCount: 0,
          createdAt: '2026-12-01T08:00:00Z',
          updatedAt: '2026-12-01T08:00:00Z',
        },
      ],
      replicates: [],
      linkedSamples: [],
    };

    const layoutSummary: SpatialLayoutSummary = {
      id: 'lay-1',
      experimentId: 'exp-1',
      code: 'SERA-A1',
      name: 'Sera Tezgâhı 1',
      environmentType: 'greenhouse_bench',
      designType: 'rcbd',
      rows: 2,
      cols: 2,
      blockCount: 2,
      locationId: null,
      locationCode: null,
      locationName: null,
      randomizationSeed: 'SEED-1',
      metadata: {},
      createdBy: 'u-1',
      createdByName: 'Dr. Ayşe',
      createdAt: '2026-12-20T09:00:00Z',
      updatedAt: '2026-12-20T09:00:00Z',
      totalSlots: 4,
      assignedCellCount: 4,
      activeCellCount: 2,
      harvestedCellCount: 0,
      lostCellCount: 0,
    };

    const layoutDetail: SpatialLayoutDetail = {
      ...layoutSummary,
      cells: [
        {
          id: 'cell-a1',
          layoutId: 'lay-1',
          rowIndex: 1,
          colIndex: 1,
          cellLabel: 'A1',
          blockNumber: 1,
          experimentGroupId: 'grp-1',
          groupCode: 'CTRL',
          groupName: 'Kontrol',
          groupType: 'control',
          treatmentName: 'Normal Sulama',
          experimentReplicateId: null,
          replicateCode: null,
          replicateNumber: null,
          sampleId: null,
          sampleCode: null,
          sampleName: null,
          plantMaterialId: null,
          plantMaterialCode: null,
          plantMaterialName: null,
          status: 'active',
          notes: null,
          updatedBy: 'u-1',
          updatedByName: 'Dr. Ayşe',
          updatedAt: '2026-12-20T09:00:00Z',
          observationCount: 0,
          latestObservation: null,
        },
        {
          id: 'cell-a2',
          layoutId: 'lay-1',
          rowIndex: 1,
          colIndex: 2,
          cellLabel: 'A2',
          blockNumber: 1,
          experimentGroupId: 'grp-2',
          groupCode: 'DRT',
          groupName: 'Kuraklık',
          groupType: 'treatment',
          treatmentName: '%40 Sulama',
          experimentReplicateId: null,
          replicateCode: null,
          replicateNumber: null,
          sampleId: null,
          sampleCode: null,
          sampleName: null,
          plantMaterialId: null,
          plantMaterialCode: null,
          plantMaterialName: null,
          status: 'planted',
          notes: null,
          updatedBy: 'u-1',
          updatedByName: 'Dr. Ayşe',
          updatedAt: '2026-12-20T09:00:00Z',
          observationCount: 0,
          latestObservation: null,
        },
      ],
    };

    vi.spyOn(apiClient, 'listExperimentSpatialLayoutsApi').mockResolvedValue({ items: [layoutSummary] });
    vi.spyOn(apiClient, 'getExperimentSpatialLayoutApi').mockResolvedValue({ layout: layoutDetail });
    vi.spyOn(apiClient, 'listStorageLocationsApi').mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'fetchPlantMaterialsApi').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    const randomizeSpy = vi.spyOn(apiClient, 'randomizeExperimentSpatialLayoutApi').mockResolvedValue({
      layout: { ...layoutDetail, randomizationSeed: 'TEST-SEED-77' },
    });
    const obsSpy = vi.spyOn(apiClient, 'recordSpatialCellObservationApi').mockResolvedValue({
      observation: {
        id: 'obs-1',
        experimentId: 'exp-1',
        experimentGroupId: 'grp-1',
        experimentReplicateId: null,
        sampleId: null,
        plantMaterialId: null,
        variableKey: 'plant_height_cm',
        variableName: 'Bitki Boyu',
        unit: 'cm',
        dataType: 'numeric',
        isMissing: false,
        valueNumeric: 38.4,
        valueInteger: null,
        valueText: null,
        valueBoolean: null,
        valueCategorical: null,
        validityStatus: 'valid',
        notes: null,
        observedAt: '2026-12-21T10:00:00Z',
        observedByName: 'Dr. Ayşe',
      },
      cellId: 'cell-a1',
      cellLabel: 'A1',
    });

    const container = document.createElement('div') as unknown as DomNode;
    document.body.appendChild(container as unknown as Node);
    const root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(<ExperimentSpatialMapPanel experiment={experiment} canWrite={true} />);
    });
    await flush();

    // Grid renders A1 and A2 cells
    const cellA1Btn = findByTestId(container, 'spatial-cell-A1');
    expect(cellA1Btn).toBeDefined();
    expect(cellA1Btn?.textContent).toContain('CTRL');

    // Trigger RCBD randomization with custom seed
    const seedInput = findByTestId(container, 'randomize-seed-input')!;
    await act(async () => {
      (getReactProps(seedInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'TEST-SEED-77' },
      });
    });
    const randBtn = findByTestId(container, 'randomize-layout-btn')!;
    await act(async () => {
      (getReactProps(randBtn).onClick as () => void)();
    });
    await flush();
    expect(randomizeSpy).toHaveBeenCalledWith('exp-1', 'lay-1', {
      designType: 'rcbd',
      seed: 'TEST-SEED-77',
    });

    // Click cell A1 -> switch to Fenotipik Gözlem tab -> submit 38.4 cm
    await act(async () => {
      (getReactProps(cellA1Btn!).onClick as () => void)();
    });
    const obsTab = findByTestId(container, 'cell-drawer-tab-observe')!;
    await act(async () => {
      (getReactProps(obsTab).onClick as () => void)();
    });
    const numInput = findByTestId(container, 'obs-value-numeric-input')!;
    await act(async () => {
      (getReactProps(numInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: '38.4' },
      });
    });
    const obsForm = findAll(container, (n) => n.attributes?.get('id') === 'spatial-cell-obs-form')[0]!;
    await act(async () => {
      (getReactProps(obsForm).onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
    });
    await flush();

    expect(obsSpy).toHaveBeenCalledWith(
      'exp-1',
      'lay-1',
      'cell-a1',
      expect.objectContaining({
        variableKey: 'plant_height_cm',
        valueNumeric: 38.4,
      })
    );

    await act(async () => {
      root.unmount();
    });
  });
});

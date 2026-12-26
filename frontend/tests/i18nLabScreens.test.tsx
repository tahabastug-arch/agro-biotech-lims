import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { ActivitiesSection } from '../src/components/ActivitiesSection.js';
import { DisciplineAssignmentPanel } from '../src/components/DisciplineAssignmentPanel.js';
import { ElnSection } from '../src/components/ElnSection.js';
import { EquipmentSection } from '../src/components/EquipmentSection.js';
import { ExperimentManagementSection } from '../src/components/ExperimentManagementSection.js';
import { ExperimentSpatialMapPanel } from '../src/components/ExperimentSpatialMapPanel.js';
import { InventorySection } from '../src/components/InventorySection.js';
import { ResourceReservationsPanel } from '../src/components/ResourceReservationsPanel.js';
import { SampleAliquotPoolDrawer } from '../src/components/SampleAliquotPoolDrawer.js';
import { SampleLineagePanel } from '../src/components/SampleLineagePanel.js';
import { SampleManagementSection } from '../src/components/SampleManagementSection.js';
import { StoragePlateMapPanel } from '../src/components/StoragePlateMapPanel.js';
import { TypedFieldsForm } from '../src/components/TypedFieldsForm.js';
import { UnitSelector } from '../src/components/UnitSelector.js';
import { WorkflowsSection } from '../src/components/WorkflowsSection.js';
import { WorklistsSection } from '../src/components/WorklistsSection.js';
import { en, I18nProvider, tr } from '../src/i18n/index.js';
import type {
  ActiveLabContext,
  AuthSessionPayload,
  ExperimentDetailItem,
  LabDisciplineItem,
  ProjectSummaryItem,
  SampleItem,
  UnitDefinitionItem,
} from '../src/types/api.js';

function installMinimalDomShim() {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  const storage = new Map<string, string>();
  const windowListeners = new Map<string, Set<(e: unknown) => void>>();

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

    contains(target: FakeNode | null): boolean {
      let cur: FakeNode | null = target;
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
    value = '';
    checked = false;
    disabled = false;
    type = '';
    selected = false;
    lang = '';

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
      this.attributes.set(name, String(value));
      if (name === 'lang') this.lang = String(value);
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }

    removeAttribute(name: string): void {
      this.attributes.delete(name);
    }

    focus(): void {}
    dispatchEvent(): boolean {
      return true;
    }
  }

  class FakeDocument extends FakeNode {
    documentElement = new FakeElement('html');
    body = new FakeElement('body');
    defaultView: unknown = null;
    activeElement: FakeElement | null = null;

    constructor() {
      super(9, '#document');
      this.documentElement.ownerDocument = this;
      this.body.ownerDocument = this;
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
      const n = new FakeNode(3, '#text');
      n.textContentValue = String(text ?? '');
      n.ownerDocument = this;
      return n;
    }

    createComment(text: string): FakeNode {
      const n = new FakeNode(8, '#comment');
      n.textContentValue = String(text ?? '');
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
    innerWidth: 1440,
    HTMLIFrameElement: FakeElement,
    navigator: { userAgent: 'Macintosh' },
    location: { hash: '' },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v));
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    },
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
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

  return {
    storage,
    doc: fakeDoc,
    cleanup: () => {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    },
  };
}

const ACTIVE_LAB: ActiveLabContext = {
  id: 'lab-genomics-01',
  code: 'GEN-01',
  name: 'Genomics Research Lab',
  department: 'Biotechnology',
  role: 'lab_admin',
};

const SESSION: AuthSessionPayload = {
  user: {
    id: 'user-1',
    email: 'aylin.kaya@agrobiotech.local',
    fullName: 'Prof. Dr. Aylin Kaya',
    isPlatformAdmin: false,
  },
  activeLab: ACTIVE_LAB,
  memberships: [
    {
      labId: ACTIVE_LAB.id,
      labCode: ACTIVE_LAB.code,
      labName: ACTIVE_LAB.name,
      department: ACTIVE_LAB.department,
      role: 'lab_admin',
      isPrimary: true,
    },
  ],
};

const SAMPLE_PROJECT: ProjectSummaryItem = {
  id: 'prj-1',
  code: 'PRJ-2026-01',
  title: 'Drought Tolerance Screening',
  researchArea: 'Plant Biotechnology',
  cropSpecies: 'Triticum aestivum',
  status: 'active',
  accessLevel: 'lab_members',
  startDate: '2026-01-15',
  targetEndDate: '2026-12-31',
  summary: 'Multi-environment drought screening.',
  leadResearcher: {
    id: 'user-1',
    fullName: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
  },
};

const SAMPLE_RECORD: SampleItem = {
  id: 'smp-1',
  laboratoryId: ACTIVE_LAB.id,
  projectId: SAMPLE_PROJECT.id,
  projectCode: SAMPLE_PROJECT.code,
  projectTitle: SAMPLE_PROJECT.title,
  project: {
    id: SAMPLE_PROJECT.id,
    code: SAMPLE_PROJECT.code,
    title: SAMPLE_PROJECT.title,
  },
  sampleCode: 'SMP-2026-001',
  name: 'Wheat Leaf Tissue #1',
  sampleType: 'plant_tissue',
  status: 'in_analysis',
  species: 'Triticum aestivum',
  genotype: 'Bezostaya-1',
  tissueOrMatrix: 'Leaf',
  sourceOrigin: 'Greenhouse B',
  collectedAt: '2026-02-10T09:00:00Z',
  quantity: 120,
  unit: 'mg',
  unitId: 'u-mg',
  unitSymbol: 'mg',
  storageLocation: 'Freezer -80C Rack 1',
  notes: 'Collected at heading stage',
  createdAt: '2026-02-10T09:00:00Z',
  updatedAt: '2026-02-10T10:00:00Z',
  responsibleResearcher: {
    id: 'user-1',
    fullName: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
  },
  collectedBy: {
    id: 'user-1',
    fullName: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
  },
  metadata: { tags: ['drought'] },
} as unknown as SampleItem;

const SAMPLE_EXPERIMENT_DETAIL: ExperimentDetailItem = {
  id: 'exp-1',
  laboratoryId: ACTIVE_LAB.id,
  projectId: SAMPLE_PROJECT.id,
  projectCode: SAMPLE_PROJECT.code,
  projectTitle: SAMPLE_PROJECT.title,
  project: {
    id: SAMPLE_PROJECT.id,
    code: SAMPLE_PROJECT.code,
    title: SAMPLE_PROJECT.title,
  },
  experimentCode: 'EXP-2026-001',
  title: 'PEG Drought Stress Screening',
  experimentType: 'stress_tolerance',
  designType: 'randomized_complete_block',
  experimentalDesign: 'randomized_complete_block',
  status: 'active',
  hypothesis: 'Line A maintains higher relative water content.',
  objective: 'Screen 4 wheat lines under osmotic stress.',
  methodologySummary: 'RCBD with 3 blocks.',
  protocolReference: 'SOP-STRESS-01',
  startDate: '2026-03-01',
  endDate: '2026-06-01',
  responsibleResearcher: {
    id: 'user-1',
    fullName: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
  },
  leadResearcher: {
    id: 'user-1',
    fullName: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
  },
  counts: {
    groups: 2,
    replicates: 6,
    linkedSamples: 1,
    elnEntries: 0,
  },
  groupsCount: 2,
  replicatesCount: 6,
  linkedSamplesCount: 1,
  elnEntriesCount: 0,
  createdAt: '2026-03-01T08:00:00Z',
  updatedAt: '2026-03-01T08:00:00Z',
  groups: [
    {
      id: 'grp-1',
      experimentId: 'exp-1',
      groupCode: 'CTRL',
      name: 'Control',
      groupType: 'control',
      description: 'Untreated control',
      treatmentDetails: null,
      targetReplicateCount: 3,
      sortOrder: 1,
      replicatesCount: 3,
      createdAt: '2026-03-01T08:00:00Z',
      updatedAt: '2026-03-01T08:00:00Z',
    },
  ],
  replicates: [],
  linkedSamples: [],
  sampleLinkHistory: [],
  elnEntries: [],
} as unknown as ExperimentDetailItem;

const UNITS: UnitDefinitionItem[] = [
  {
    id: 'u-mg',
    dimensionId: 'dim-mass',
    dimensionKey: 'mass',
    unitKey: 'mg',
    symbol: 'mg',
    displayName: 'Milligram',
    toBaseFactor: 0.001,
    toBaseOffset: 0,
    isBaseUnit: false,
  },
];

const DISCIPLINES: LabDisciplineItem[] = [
  {
    disciplineKey: 'plant_biotech',
    displayName: 'Plant Biotechnology',
    description: 'Plant research',
    isActiveInLab: true,
    isPrimary: true,
    assignedAt: '2026-01-01T00:00:00Z',
  },
];

async function renderInEnglish(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<I18nProvider initialLocale="en">{element}</I18nProvider>);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
    },
  };
}

describe('i18n Tur 2 — Modular Dictionaries & Core Lab Screens (EN Render Audit)', () => {
  let dom: ReturnType<typeof installMinimalDomShim>;

  beforeEach(() => {
    dom = installMinimalDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    dom.cleanup();
  });

  it('1. validates 100% key parity, placeholder parity, Tur 2 namespaces, and ISO/IEC 17025 wording between tr and en', () => {
    const trKeys = Object.keys(tr).sort();
    const enKeys = Object.keys(en).sort();

    expect(enKeys).toEqual(trKeys);
    expect(trKeys.length).toBeGreaterThan(2000);

    const requiredNamespaces = [
      'samples.',
      'lineage.',
      'inventory.',
      'plateMap.',
      'equipment.',
      'resources.',
      'worklists.',
      'experiments.',
      'spatialMap.',
      'eln.',
      'workflows.',
      'activities.',
      'fields.',
    ];
    for (const prefix of requiredNamespaces) {
      const count = trKeys.filter((k) => k.startsWith(prefix)).length;
      expect(count, `Expected keys under namespace ${prefix}`).toBeGreaterThan(0);
    }

    const placeholderRegex = /\{[a-zA-Z0-9_]+\}/g;
    for (const key of trKeys) {
      const trVal = tr[key as keyof typeof tr];
      const enVal = en[key as keyof typeof en];
      expect(trVal.trim().length, `Empty TR value for ${key}`).toBeGreaterThan(0);
      expect(enVal.trim().length, `Empty EN value for ${key}`).toBeGreaterThan(0);

      const trParams = (trVal.match(placeholderRegex) ?? []).sort();
      const enParams = (enVal.match(placeholderRegex) ?? []).sort();
      expect(enParams, `Placeholder mismatch for ${key}`).toEqual(trParams);
    }

    const allEnValues = Object.values(en).join('\n');
    expect(allEnValues).not.toMatch(/ISO\s*(?:\/IEC\s*)?17025\s+certified/i);
  });

  it('2. renders SampleManagementSection, SampleLineagePanel, and SampleAliquotPoolDrawer in English without Turkish leaks', async () => {
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      lab: ACTIVE_LAB,
      items: [SAMPLE_RECORD],
      pagination: { page: 1, pageSize: 20, totalCount: 1, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'getSampleLineageApi').mockResolvedValue({
      rootSampleId: SAMPLE_RECORD.id,
      nodes: [
        {
          id: SAMPLE_RECORD.id,
          sampleCode: SAMPLE_RECORD.sampleCode,
          name: SAMPLE_RECORD.name,
          depth: 0,
          isRoot: true,
          quantity: 120,
          unitSymbol: 'mg',
          storageLocation: 'Freezer -80C',
          status: 'in_analysis',
        },
        {
          id: 'smp-2',
          sampleCode: 'SMP-2026-001-ALQ-01',
          name: 'Aliquot 1',
          depth: 1,
          isRoot: false,
          quantity: 20,
          unitSymbol: 'mg',
          storageLocation: 'Freezer -80C',
          status: 'stored',
        },
      ],
      edges: [
        {
          id: 'edge-1',
          parentSampleId: SAMPLE_RECORD.id,
          parentSampleCode: SAMPLE_RECORD.sampleCode,
          childSampleId: 'smp-2',
          childSampleCode: 'SMP-2026-001-ALQ-01',
          relationshipType: 'aliquot',
          ratioOrVolume: '20 mg',
          createdByName: 'Prof. Dr. Aylin Kaya',
          createdAt: '2026-02-11T09:00:00Z',
        },
      ],
    } as Awaited<ReturnType<typeof apiClient.getSampleLineageApi>>);
    vi.spyOn(apiClient, 'listStorageContainersApi').mockResolvedValue({
      items: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.listStorageContainersApi>>);
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: UNITS });

    const { container, unmount } = await renderInEnglish(
      <>
        <SampleManagementSection session={SESSION} projects={[SAMPLE_PROJECT]} />
        <SampleLineagePanel
          sampleId={SAMPLE_RECORD.id}
          canWrite
          onOpenAliquot={() => {}}
        />
        <SampleAliquotPoolDrawer
          open
          mode="aliquot"
          parentSample={SAMPLE_RECORD}
          availableSamples={[SAMPLE_RECORD]}
          onClose={() => {}}
          onSuccess={() => {}}
        />
      </>
    );

    const text = container.textContent;
    expect(text).toContain('Sample Management & Biological Material Inventory (1)');
    expect(text).toContain('+ New Sample');
    expect(text).toContain('+ Pool Samples');
    expect(text).toContain('In Analysis / Processing');
    expect(text).toContain('Sample Lineage (2 nodes, 1 edges)');
    expect(text).toContain('Aliquot (20 mg)');
    expect(text).toContain('Aliquot / Derive — SMP-2026-001');
    expect(text).toContain('Generate Aliquots');

    expect(text).not.toContain('Numune Yönetimi');
    expect(text).not.toContain('+ Yeni Numune');
    expect(text).not.toContain('Numune Soy Ağacı');
    expect(text).not.toContain('Alikotları Üret');

    await unmount();
  });

  it('3. renders InventorySection and StoragePlateMapPanel in English without Turkish leaks', async () => {
    vi.spyOn(apiClient, 'getInventoryAlertsApi').mockResolvedValue({
      lowStockItems: [],
      expiringLots: [],
      expiredLots: [],
      summary: { lowStockCount: 0, expiringCount: 0, expiredCount: 0, totalAlerts: 0 },
    } as unknown as Awaited<ReturnType<typeof apiClient.getInventoryAlertsApi>>);
    vi.spyOn(apiClient, 'listInventoryItemsApi').mockResolvedValue({
      items: [
        {
          id: 'inv-1',
          itemCode: 'CHM-001',
          name: 'Acetonitrile HPLC Grade',
          materialType: 'chemical',
          category: 'Solvent',
          unit: 'L',
          totalActiveQuantity: 4,
          minimumStockLevel: 1,
          activeLotsCount: 1,
          isLowStock: false,
          isArchived: false,
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
    } as unknown as Awaited<ReturnType<typeof apiClient.listInventoryItemsApi>>);
    vi.spyOn(apiClient, 'listStorageLocationsApi').mockResolvedValue({
      items: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.listStorageLocationsApi>>);
    vi.spyOn(apiClient, 'listStockMovementsApi').mockResolvedValue({
      movements: [],
      total: 0,
      page: 1,
      limit: 25,
    } as unknown as Awaited<ReturnType<typeof apiClient.listStockMovementsApi>>);
    vi.spyOn(apiClient, 'listStorageContainersApi').mockResolvedValue({
      items: [
        {
          id: 'ctr-1',
          code: 'BOX-96-01',
          name: 'DNA Plate 01',
          containerType: 'plate_96',
          rows: 8,
          cols: 12,
          totalSlots: 96,
          occupiedSlots: 10,
          availableSlots: 86,
          occupancyPct: 10.4,
          storageLocationName: 'Freezer -80C',
          temperatureC: -80,
          isActive: true,
        },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.listStorageContainersApi>>);
    vi.spyOn(apiClient, 'getStorageContainerDetailApi').mockResolvedValue({
      container: {
        id: 'ctr-1',
        code: 'BOX-96-01',
        name: 'DNA Plate 01',
        containerType: 'plate_96',
        rows: 8,
        cols: 12,
        totalSlots: 96,
        occupiedSlots: 0,
        availableSlots: 96,
        occupancyPct: 0,
        storageLocationName: 'Freezer -80C',
        temperatureC: -80,
        isActive: true,
      },
      slots: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.getStorageContainerDetailApi>>);

    const { container, unmount } = await renderInEnglish(
      <>
        <InventorySection activeLab={ACTIVE_LAB} />
        <StoragePlateMapPanel activeLab={ACTIVE_LAB} locations={[]} canWrite />
      </>
    );

    const text = container.textContent;
    expect(text).toContain('Chemical');
    expect(text).toContain('96-Well Plate (8×12)');
    expect(text).toContain('BOX-96-01');

    expect(text).not.toContain('Stok Kalemleri');
    expect(text).not.toContain('Görsel Depolama');
    expect(text).not.toContain('Yeni Stok Kalemi');
    expect(text).not.toContain('Kimyasal');

    await unmount();
  });

  it('4. renders EquipmentSection and ResourceReservationsPanel in English without Turkish leaks', async () => {
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({
      items: [
        {
          id: 'eq-1',
          equipmentCode: 'EQ-HPLC-01',
          name: 'Agilent 1260 HPLC',
          category: 'Chromatography',
          brand: 'Agilent',
          model: '1260 Infinity II',
          serialNumber: 'SN-1234',
          status: 'active',
          calibrationStatus: 'valid',
          isArchived: false,
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
    } as unknown as Awaited<ReturnType<typeof apiClient.listEquipmentApi>>);
    vi.spyOn(apiClient, 'getEquipmentAlertsApi').mockResolvedValue({
      overdueMaintenance: [],
      upcomingMaintenance: [],
      expiredCalibration: [],
      expiringCalibration: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.getEquipmentAlertsApi>>);
    vi.spyOn(apiClient, 'listStorageLocationsApi').mockResolvedValue({
      items: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.listStorageLocationsApi>>);
    vi.spyOn(apiClient, 'listBookableResourcesApi').mockResolvedValue({
      items: [
        {
          id: 'res-1',
          resourceCode: 'LAM-01',
          name: 'Laminar Hood 1',
          resourceType: 'laminar_hood',
          status: 'available',
          capacity: 2,
          locationName: 'Tissue Culture Room',
          isActive: true,
        },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.listBookableResourcesApi>>);
    vi.spyOn(apiClient, 'listResourceReservationsApi').mockResolvedValue({
      items: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.listResourceReservationsApi>>);

    const { container, unmount } = await renderInEnglish(
      <>
        <EquipmentSection activeLab={ACTIVE_LAB} />
        <ResourceReservationsPanel
          activeLab={ACTIVE_LAB}
          projects={[SAMPLE_PROJECT]}
          locations={[]}
          equipmentList={[]}
        />
      </>
    );

    const text = container.textContent;
    expect(text).toContain('Equipment & Instrument Management');
    expect(text).toContain('+ Add New Equipment');
    expect(text).toContain('Rooms & Cabinets');
    expect(text).toContain('Active / Available');
    expect(text).toContain('Laminar Flow Hood');
    expect(text).toContain('Available');

    expect(text).not.toContain('Cihaz & Enstrüman Yönetimi');
    expect(text).not.toContain('+ Yeni Cihaz Ekle');
    expect(text).not.toContain('Laminer Akış Kabini');

    await unmount();
  });

  it('5. renders WorklistsSection in English without Turkish leaks', async () => {
    vi.spyOn(apiClient, 'listWorklistsApi').mockResolvedValue({
      worklists: [
        {
          id: 'wl-1',
          worklistCode: 'WL-2026-01',
          title: 'qPCR Plate Batch 1',
          worklistType: 'plate_96',
          status: 'draft',
          totalItems: 12,
          measuredItems: 4,
          verifiedItems: 0,
          createdAt: '2026-03-10T09:00:00Z',
        },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.listWorklistsApi>>);
    vi.spyOn(apiClient, 'getWorklistDetailApi').mockResolvedValue({
      worklist: {
        id: 'wl-1',
        worklistCode: 'WL-2026-01',
        title: 'qPCR Plate Batch 1',
        worklistType: 'plate_96',
        status: 'draft',
        rows: 8,
        cols: 12,
        totalItems: 0,
        measuredItems: 0,
        verifiedItems: 0,
        qcFailItems: 0,
      },
      items: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.getWorklistDetailApi>>);
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      lab: ACTIVE_LAB,
      items: [],
      pagination: { page: 1, pageSize: 50, totalCount: 0, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 50,
    } as unknown as Awaited<ReturnType<typeof apiClient.listEquipmentApi>>);
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: UNITS });
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      datasets: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.listDatasetsApi>>);
    vi.spyOn(apiClient, 'fetchAnalyticalMethodsApi').mockResolvedValue({
      methods: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchAnalyticalMethodsApi>>);
    vi.spyOn(apiClient, 'fetchAnalyticalRunsApi').mockResolvedValue({
      runs: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchAnalyticalRunsApi>>);

    const { container, unmount } = await renderInEnglish(
      <WorklistsSection activeLab={ACTIVE_LAB} projects={[SAMPLE_PROJECT]} canWrite />
    );

    const text = container.textContent;
    expect(text).toContain('Worklists & 96-Well Bulk Results');
    expect(text).toContain('+ New Worklist');
    expect(text).toContain('96-Well Plate (8×12)');
    expect(text).toContain('Draft');

    expect(text).not.toContain('Çalışma Listeleri');
    expect(text).not.toContain('+ Yeni Çalışma Listesi');
    expect(text).not.toContain('Taslak');

    await unmount();
  });

  it('6. renders ExperimentManagementSection and ExperimentSpatialMapPanel in English without Turkish leaks', async () => {
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      lab: ACTIVE_LAB,
      items: [SAMPLE_EXPERIMENT_DETAIL],
      pagination: { page: 1, pageSize: 20, totalCount: 1, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'listExperimentSpatialLayoutsApi').mockResolvedValue({
      items: [
        {
          id: 'lay-1',
          experimentId: SAMPLE_EXPERIMENT_DETAIL.id,
          layoutCode: 'GH-BENCH-01',
          name: 'Greenhouse Bench A',
          environmentType: 'greenhouse_bench',
          designType: 'rcbd',
          rows: 3,
          cols: 4,
          totalCells: 12,
          assignedCells: 6,
          observedCells: 2,
          blockCount: 3,
        },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.listExperimentSpatialLayoutsApi>>);
    vi.spyOn(apiClient, 'getExperimentSpatialLayoutApi').mockResolvedValue({
      layout: {
        id: 'lay-1',
        experimentId: SAMPLE_EXPERIMENT_DETAIL.id,
        layoutCode: 'GH-BENCH-01',
        name: 'Greenhouse Bench A',
        environmentType: 'greenhouse_bench',
        designType: 'rcbd',
        rows: 3,
        cols: 4,
        totalCells: 12,
        assignedCells: 0,
        observedCells: 0,
        blockCount: 3,
        cells: [],
      },
    } as unknown as Awaited<ReturnType<typeof apiClient.getExperimentSpatialLayoutApi>>);
    vi.spyOn(apiClient, 'listStorageLocationsApi').mockResolvedValue({
      items: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.listStorageLocationsApi>>);
    vi.spyOn(apiClient, 'fetchPlantMaterialsApi').mockResolvedValue({
      items: [],
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchPlantMaterialsApi>>);

    const { container, unmount } = await renderInEnglish(
      <>
        <ExperimentManagementSection session={SESSION} projects={[SAMPLE_PROJECT]} />
        <ExperimentSpatialMapPanel experiment={SAMPLE_EXPERIMENT_DETAIL} canWrite />
      </>
    );

    const text = container.textContent;
    expect(text).toContain('Abiotic Stress Tolerance');
    expect(text).toContain('Greenhouse Bench');
    expect(text).toContain('RCBD');

    expect(text).not.toContain('Deney Yönetimi');
    expect(text).not.toContain('Sera Tezgahı');
    expect(text).not.toContain('Yeni Deney');

    await unmount();
  });

  it('7. renders ElnSection, WorkflowsSection, ActivitiesSection, UnitSelector, TypedFieldsForm, and DisciplineAssignmentPanel in English without Turkish leaks', async () => {
    vi.spyOn(apiClient, 'fetchElnEntries').mockResolvedValue({
      lab: ACTIVE_LAB,
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'fetchProtocols').mockResolvedValue({
      lab: ACTIVE_LAB,
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      lab: ACTIVE_LAB,
      items: [],
      pagination: { page: 1, pageSize: 50, totalCount: 0, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'fetchWorkflowsApi').mockResolvedValue({ workflows: [] });
    vi.spyOn(apiClient, 'fetchExperimentObservationsApi').mockResolvedValue({ observations: [] });
    vi.spyOn(apiClient, 'fetchScientificReportsApi').mockResolvedValue({ reports: [] });
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      activities: [
        {
          id: 'act-1',
          activityCode: 'ACT-001',
          title: 'Daily Media Prep',
          activityType: 'laboratory_work',
          status: 'active',
          accessLevel: 'lab',
          projectId: null,
          projectCode: null,
          projectTitle: null,
          responsibleUserId: 'user-1',
          responsibleUserName: 'Prof. Dr. Aylin Kaya',
          disciplineKey: 'plant_biotech',
          description: 'Routine preparation',
          canEdit: true,
          canManageDisciplines: true,
          canManageAccess: true,
          canManageMembers: true,
        },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchActivitiesApi>>);
    vi.spyOn(apiClient, 'fetchActivityMembersApi').mockResolvedValue({
      members: [],
      availableLabMembers: [],
      activeLeadCount: 0,
      canManageMembers: true,
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchActivityMembersApi>>);
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      disciplines: [
        {
          disciplineKey: 'plant_biotech',
          displayName: 'Plant Biotechnology',
          isPrimary: true,
          assignedAt: '2026-01-01T00:00:00Z',
        },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchActivityDisciplinesApi>>);
    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi').mockResolvedValue({ fields: [] });
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: UNITS });

    const { container, unmount } = await renderInEnglish(
      <>
        <ElnSection activeLab={ACTIVE_LAB} />
        <WorkflowsSection projects={[SAMPLE_PROJECT]} canMutate />
        <ActivitiesSection
          projects={[SAMPLE_PROJECT]}
          activeLabDisciplines={DISCIPLINES}
          canCreate
        />
        <UnitSelector value={null} onChange={() => {}} searchable units={UNITS} />
        <TypedFieldsForm entityType="sample" entityId={null} canEdit />
        <DisciplineAssignmentPanel
          entityType="activity"
          entityId="act-1"
          entityLabel="Daily Media Prep"
          activeLabDisciplines={DISCIPLINES}
          canEdit
        />
      </>
    );

    const text = container.textContent;
    expect(text).toContain('Electronic Laboratory Notebook (ELN)');
    expect(text).toContain('+ New Notebook Entry');
    expect(text).toContain('End-to-End Scientific Workflows & Provenance (Y14)');
    expect(text).toContain('Laboratory Activities (1)');
    expect(text).toContain('Standalone (Laboratory-Only)');
    expect(text).toContain('Select unit');
    expect(text).toContain('Custom Scientific Fields');
    expect(text).toContain('No active custom fields defined for this record type.');
    expect(text).toContain('Activity Disciplines — Daily Media Prep');
    expect(text).toContain('Primary Discipline');

    expect(text).not.toContain('Elektronik Laboratuvar Defteri');
    expect(text).not.toContain('Laboratuvar Aktiviteleri');
    expect(text).not.toContain('Projesiz (Laboratuvara Özel)');
    expect(text).not.toContain('Özel Bilimsel Alanlar');
    expect(text).not.toContain('Birim seçin');
    expect(text).not.toContain('Aktivite Disiplinleri');

    await unmount();
  });
});

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { SampleAliquotPoolDrawer } from '../src/components/SampleAliquotPoolDrawer.js';
import { SampleLineagePanel } from '../src/components/SampleLineagePanel.js';
import { StoragePlateMapPanel } from '../src/components/StoragePlateMapPanel.js';
import type {
  ActiveLabContext,
  SampleItem,
  SampleLineageResponse,
  StorageContainerDetail,
  StorageContainerSummary,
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
  }

  class FakeDocument extends FakeNode {
    body = new FakeElement('body');
    constructor() {
      super(9, '#document');
      this.body.ownerDocument = this;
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
      const node = new FakeNode(3, '#text');
      node.textContentValue = String(text);
      node.ownerDocument = this;
      return node;
    }
    createComment(text: string): FakeNode {
      const node = new FakeNode(8, '#comment');
      node.textContentValue = String(text);
      node.ownerDocument = this;
      return node;
    }
  }

  const fakeDoc = new FakeDocument();
  const fakeWindow = {
    document: fakeDoc,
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
  (globalThis as Record<string, unknown>).window = fakeWindow;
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

function walkNodes(root: Node, predicate: (node: Node) => boolean): Node[] {
  const out: Node[] = [];
  if (predicate(root)) out.push(root);
  for (const child of Array.from(root.childNodes)) {
    out.push(...walkNodes(child, predicate));
  }
  return out;
}

function findByTestId(root: Node, testId: string): Node {
  const matches = walkNodes(
    root,
    (n) =>
      typeof (n as unknown as { getAttribute?: (k: string) => string | null })
        .getAttribute === 'function' &&
      (n as unknown as { getAttribute: (k: string) => string | null }).getAttribute(
        'data-testid'
      ) === testId
  );
  if (!matches[0]) {
    throw new Error(`Element with data-testid="${testId}" not found.`);
  }
  return matches[0];
}

function getReactProps(node: Node): Record<string, unknown> {
  const rec = node as unknown as Record<string, unknown>;
  const key = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  return key ? (rec[key] as Record<string, unknown>) : {};
}

const activeLab: ActiveLabContext = {
  id: '11111111-1111-1111-1111-111111111111',
  code: 'LAB-BIO',
  name: 'Moleküler Biyoteknoloji Lab',
  department: 'Biyoteknoloji',
  role: 'lab_admin',
};

const sampleA: SampleItem = {
  id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  labId: activeLab.id,
  labCode: activeLab.code,
  labName: activeLab.name,
  sampleCode: 'DNA-001',
  name: 'Buğday DNA Stoğu',
  sampleType: 'dna_extract',
  source: null,
  organismSpecies: 'Triticum aestivum',
  genotypeCultivar: null,
  materialType: null,
  collectionDate: '2026-04-01',
  status: 'stored',
  storageCondition: '-80°C',
  storageLocation: 'PLT-96-01 · A1',
  quantity: 200,
  unitId: null,
  unitSymbol: 'µL',
  unitName: 'Mikrolitre',
  parentSampleId: null,
  storagePlacements: [],
  description: null,
  notes: null,
  metadata: {},
  project: null,
  responsibleResearcher: {
    id: '99999999-9999-9999-9999-999999999999',
    fullName: 'Dr. Ayşe Demir',
    email: 'ayse@agrolims.local',
    title: 'PI',
  },
  createdBy: {
    id: '99999999-9999-9999-9999-999999999999',
    fullName: 'Dr. Ayşe Demir',
    email: 'ayse@agrolims.local',
    title: 'PI',
  },
  linkedExperiments: [],
  experimentLinkHistory: [],
  linkedElnEntries: [],
  archivedAt: null,
  createdAt: '2026-04-01T10:00:00.000Z',
  updatedAt: '2026-04-01T10:00:00.000Z',
};

const sampleB: SampleItem = {
  ...sampleA,
  id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  sampleCode: 'DNA-002',
  name: 'Arpa DNA Stoğu',
};

describe('Phase 1 Frontend — StoragePlateMapPanel, SampleLineagePanel & SampleAliquotPoolDrawer', () => {
  let cleanupDom: () => void;

  beforeEach(() => {
    cleanupDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupDom();
  });

  it('renders 96-well plate map, displays occupancy, and supports click-to-place & click-to-move', async () => {
    const containerSummary: StorageContainerSummary = {
      id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      labId: activeLab.id,
      locationId: null,
      locationCode: 'FRZ-1',
      locationName: '-80°C Dondurucu',
      code: 'PLT-96-01',
      name: 'DNA 96-Well Plaka',
      containerType: 'plate_96',
      rows: 8,
      cols: 12,
      totalSlots: 96,
      occupiedSlots: 1,
      availableSlots: 95,
      occupancyRate: 1,
      labelScheme: 'alpha_numeric',
      description: null,
      metadata: {},
      isActive: true,
      createdByUserId: sampleA.createdBy.id,
      createdByName: sampleA.createdBy.fullName,
      createdAt: '2026-04-01T10:00:00.000Z',
      updatedAt: '2026-04-01T10:00:00.000Z',
    };

    const containerDetail: StorageContainerDetail = {
      ...containerSummary,
      slots: [
        {
          id: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
          labId: activeLab.id,
          containerId: containerSummary.id,
          containerCode: containerSummary.code,
          containerName: containerSummary.name,
          rowIndex: 1,
          colIndex: 1,
          slotLabel: 'A1',
          targetType: 'sample',
          targetId: sampleA.id,
          targetCode: sampleA.sampleCode,
          targetName: sampleA.name,
          targetStatus: 'stored',
          targetSubLabel: 'dna_extract',
          label: 'DNA-1',
          notes: null,
          assignedByUserId: sampleA.createdBy.id,
          assignedByName: sampleA.createdBy.fullName,
          assignedAt: '2026-04-01T10:05:00.000Z',
          removedByUserId: null,
          removedByName: null,
          removedAt: null,
        },
      ],
    };

    vi.spyOn(apiClient, 'listStorageContainersApi').mockResolvedValue({
      items: [containerSummary],
      occupancySummary: {
        totalContainers: 1,
        activeContainers: 1,
        totalSlots: 96,
        occupiedSlots: 1,
        availableSlots: 95,
        occupancyRate: 1,
        byContainerType: [],
      },
    });
    vi.spyOn(apiClient, 'getStorageContainerDetailApi').mockResolvedValue({
      container: containerDetail,
    });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      lab: activeLab,
      items: [sampleA, sampleB],
      pagination: { page: 1, pageSize: 100, totalCount: 2, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'listInventoryItemsApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    });
    const moveSpy = vi.spyOn(apiClient, 'moveStorageSlotApi').mockResolvedValue({
      previousAssignment: {
        ...containerDetail.slots[0]!,
        removedAt: '2026-04-01T11:00:00.000Z',
      },
      newAssignment: {
        ...containerDetail.slots[0]!,
        id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
        rowIndex: 1,
        colIndex: 3,
        slotLabel: 'A3',
      },
    });

    const mount = document.createElement('div');
    const root = createRoot(mount);

    await act(async () => {
      root.render(
        <StoragePlateMapPanel activeLab={activeLab} locations={[]} canWrite />
      );
    });

    // Wait for effects
    await act(async () => {
      await Promise.resolve();
    });

    const grid = findByTestId(mount, 'plate-map-grid');
    const wellButtons = walkNodes(
      grid,
      (n) => (n as unknown as { tagName?: string }).tagName === 'BUTTON'
    );
    expect(wellButtons).toHaveLength(96);

    // Click occupied well A1 -> inspector shows move/remove actions
    const wellA1 = findByTestId(mount, 'well-A1');
    await act(async () => {
      (getReactProps(wellA1).onClick as () => void)();
    });

    const startMoveBtn = findByTestId(mount, 'slot-start-move-btn');
    await act(async () => {
      (getReactProps(startMoveBtn).onClick as () => void)();
    });

    // Click empty well A3 -> triggers moveStorageSlotApi
    const wellA3 = findByTestId(mount, 'well-A3');
    await act(async () => {
      (getReactProps(wellA3).onClick as () => void)();
    });

    expect(moveSpy).toHaveBeenCalledWith(
      containerSummary.id,
      containerDetail.slots[0]!.id,
      {
        targetContainerId: containerSummary.id,
        toRowIndex: 1,
        toColIndex: 3,
      }
    );

    await act(async () => {
      root.unmount();
    });
  });

  it('renders inline SVG sample lineage graph with nodes, directed edges, and click navigation', async () => {
    const lineage: SampleLineageResponse = {
      rootSampleId: sampleA.id,
      maxDepth: 6,
      nodes: [
        {
          id: sampleA.id,
          sampleCode: 'DNA-001',
          name: 'Ana DNA Stoğu',
          sampleType: 'dna_extract',
          status: 'stored',
          quantity: 200,
          unitSymbol: 'µL',
          storageLocation: 'PLT-96-01 · A1',
          depth: 0,
          isRoot: true,
        },
        {
          id: sampleB.id,
          sampleCode: 'DNA-001-ALQ-01',
          name: 'Ana DNA Stoğu (Alikot) #01',
          sampleType: 'dna_extract',
          status: 'stored',
          quantity: 50,
          unitSymbol: 'µL',
          storageLocation: 'PLT-96-01 · A2',
          depth: 1,
          isRoot: false,
        },
      ],
      edges: [
        {
          id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
          parentSampleId: sampleA.id,
          parentSampleCode: 'DNA-001',
          childSampleId: sampleB.id,
          childSampleCode: 'DNA-001-ALQ-01',
          relationshipType: 'aliquot',
          ratioOrVolume: '50 µL',
          notes: null,
          createdByName: 'Dr. Ayşe Demir',
          createdAt: '2026-04-01T10:15:00.000Z',
        },
      ],
    };

    vi.spyOn(apiClient, 'getSampleLineageApi').mockResolvedValue(lineage);
    const onSelectSample = vi.fn();

    const mount = document.createElement('div');
    const root = createRoot(mount);

    await act(async () => {
      root.render(
        <SampleLineagePanel
          sampleId={sampleA.id}
          canWrite
          onSelectSample={onSelectSample}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const svg = findByTestId(mount, 'sample-lineage-svg');
    expect(svg.textContent).toContain('DNA-001');
    expect(svg.textContent).toContain('DNA-001-ALQ-01');
    expect(svg.textContent).toContain('Alikot (50 µL)');

    const gNodes = walkNodes(
      svg,
      (n) =>
        (n as unknown as { getAttribute?: (k: string) => string | null })
          .getAttribute?.('class') === 'lineage-svg-node'
    );
    expect(gNodes).toHaveLength(2);

    // Click child node -> triggers navigation callback
    await act(async () => {
      (getReactProps(gNodes[1]!).onClick as () => void)();
    });
    expect(onSelectSample).toHaveBeenCalledWith(sampleB.id);

    await act(async () => {
      root.unmount();
    });
  });

  it('submits SampleAliquotPoolDrawer in aliquot mode with auto-placement', async () => {
    vi.spyOn(apiClient, 'listStorageContainersApi').mockResolvedValue({
      items: [],
      occupancySummary: {
        totalContainers: 0,
        activeContainers: 0,
        totalSlots: 0,
        occupiedSlots: 0,
        availableSlots: 0,
        occupancyRate: 0,
        byContainerType: [],
      },
    });
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({
      dimensions: [],
      units: [],
    });
    const aliquotSpy = vi.spyOn(apiClient, 'aliquotSampleApi').mockResolvedValue({
      parentSample: sampleA,
      aliquots: [sampleB],
      relationships: [],
      placements: [],
    });
    const onSuccess = vi.fn();

    const mount = document.createElement('div');
    const root = createRoot(mount);

    await act(async () => {
      root.render(
        <SampleAliquotPoolDrawer
          open
          mode="aliquot"
          parentSample={sampleA}
          availableSamples={[sampleA, sampleB]}
          onClose={vi.fn()}
          onSuccess={onSuccess}
        />
      );
    });

    const form = findByTestId(mount, 'sample-aliquot-form');
    await act(async () => {
      await (
        getReactProps(form).onSubmit as (e: { preventDefault: () => void }) => Promise<void>
      )({ preventDefault: () => {} });
    });

    expect(aliquotSpy).toHaveBeenCalledWith(
      sampleA.id,
      expect.objectContaining({
        count: 4,
        relationshipType: 'aliquot',
      })
    );
    expect(onSuccess).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
  });
});

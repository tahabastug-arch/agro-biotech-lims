import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { AnalyticalChemistrySection } from '../src/components/AnalyticalChemistrySection.js';
import { MediaRecipesPanel } from '../src/components/MediaRecipesPanel.js';
import { MolecularBiologySection } from '../src/components/MolecularBiologySection.js';
import { StoragePlateMapPanel } from '../src/components/StoragePlateMapPanel.js';
import type {
  ActiveLabContext,
  MediaBatchItem,
  MediaRecipeItem,
  MolecularPrimerItem,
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
    defaultValue = '';

    constructor(tagName: string) {
      super(1, tagName.toUpperCase());
      this.tagName = tagName.toUpperCase();
    }
    get options(): FakeElement[] {
      return this.querySelectorAll('option');
    }
    get className(): string {
      return this.attributes.get('class') ?? '';
    }
    set className(val: string) {
      this.attributes.set('class', val);
    }
    setAttribute(name: string, value: string): void {
      this.attributes.set(name, String(value));
    }
    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name: string): void {
      this.attributes.delete(name);
    }
    hasAttribute(name: string): boolean {
      return this.attributes.has(name);
    }
    focus(): void {}
    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const attrMatch = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
      const visit = (node: FakeNode) => {
        for (const c of node.childNodes) {
          if (c instanceof FakeElement) {
            if (attrMatch && c.getAttribute(attrMatch[1]!) === attrMatch[2]) {
              out.push(c);
            } else if (!attrMatch && c.tagName.toLowerCase() === selector.toLowerCase()) {
              out.push(c);
            }
          }
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  class FakeDocument extends FakeNode {
    body: FakeElement;
    documentElement: FakeElement;
    activeElement: FakeElement | null = null;
    defaultView: unknown = null;
    constructor() {
      super(9, '#document');
      this.documentElement = new FakeElement('html');
      this.body = new FakeElement('body');
      this.documentElement.ownerDocument = this;
      this.body.ownerDocument = this;
      this.appendChild(this.documentElement);
      this.documentElement.appendChild(this.body);
    }
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      el.ownerDocument = this;
      return el;
    }
    createTextNode(text: string): FakeNode {
      const n = new FakeNode(3, '#text');
      n.textContentValue = text;
      n.ownerDocument = this;
      return n;
    }
    createComment(text: string): FakeNode {
      const n = new FakeNode(8, '#comment');
      n.textContentValue = text;
      n.ownerDocument = this;
      return n;
    }
    querySelector(selector: string): FakeElement | null {
      return this.body.querySelector(selector);
    }
    querySelectorAll(selector: string): FakeElement[] {
      return this.body.querySelectorAll(selector);
    }
  }

  const fakeDoc = new FakeDocument();
  const fakeWindow = {
    document: fakeDoc,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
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
  fakeDoc.defaultView = fakeWindow;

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

function makeLab(role: ActiveLabContext['role']): ActiveLabContext {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    code: 'LAB-1',
    name: 'Biotech Lab',
    department: 'Plant Science',
    role,
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('Round 2 frontend admin CRUD controls & visibility', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('shows Edit and Delete buttons on StoragePlateMapPanel for lab_admin and hides for researcher', async () => {
    const containerSummary: StorageContainerSummary = {
      id: 'c-1',
      labId: 'lab-1',
      locationId: null,
      locationCode: null,
      locationName: null,
      code: 'BOX-01',
      name: 'Cryo Box 1',
      containerType: 'cryo_box_81',
      rows: 9,
      cols: 9,
      totalSlots: 81,
      occupiedSlots: 2,
      occupancyRate: 2.5,
      labelScheme: 'alpha_numeric',
      description: 'Test box',
      metadata: {},
      isActive: true,
      createdByUserId: 'u-1',
      createdByName: 'Admin',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const containerDetail: StorageContainerDetail = {
      ...containerSummary,
      slots: [],
    };

    vi.spyOn(apiClient, 'listStorageContainersApi').mockResolvedValue({
      items: [containerSummary],
      occupancySummary: {
        totalContainers: 1,
        activeContainers: 1,
        totalSlots: 81,
        occupiedSlots: 2,
        freeSlots: 79,
        occupancyRate: 2.5,
        byType: [],
      },
    });
    vi.spyOn(apiClient, 'getStorageContainerDetailApi').mockResolvedValue({ container: containerDetail });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
      lab: makeLab('lab_admin'),
    } as never);
    vi.spyOn(apiClient, 'listInventoryItemsApi').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<StoragePlateMapPanel activeLab={makeLab('lab_admin')} locations={[]} canWrite={true} />);
    });
    await flush();

    expect(host.querySelector('[data-testid="storage-container-edit-btn"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="storage-container-delete-btn"]')).not.toBeNull();

    await act(async () => {
      root.render(<StoragePlateMapPanel activeLab={makeLab('researcher')} locations={[]} canWrite={true} />);
    });
    await flush();

    expect(host.querySelector('[data-testid="storage-container-edit-btn"]')).toBeNull();
    expect(host.querySelector('[data-testid="storage-container-delete-btn"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('shows Edit, Unarchive, and Delete buttons on AnalyticalChemistrySection for lab_admin', async () => {
    vi.spyOn(apiClient, 'fetchAnalyticalMethodsApi').mockResolvedValue({
      methods: [
        {
          id: 'm-1',
          methodCode: 'HPLC-01',
          name: 'Sugar Profile',
          technique: 'hplc',
          analyteName: 'Sucrose',
          version: 1,
          status: 'archived',
        },
      ],
    });
    vi.spyOn(apiClient, 'fetchAnalyticalPrepsApi').mockResolvedValue({ preparations: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalCalibrationsApi').mockResolvedValue({ calibrations: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalRunsApi').mockResolvedValue({ runs: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalResultsApi').mockResolvedValue({ results: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalQcApi').mockResolvedValue({ qcRecords: [] });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: [] } as never);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<AnalyticalChemistrySection labId="lab-1" userRole="lab_admin" moduleWritable={true} />);
    });
    await flush();

    expect(host.querySelector('[data-testid="analytical-method-edit-HPLC-01"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="analytical-method-unarchive-HPLC-01"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="analytical-method-delete-HPLC-01"]')).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('shows Edit and Delete buttons for primers on MolecularBiologySection when lab_admin', async () => {
    const primer: MolecularPrimerItem = {
      id: 'p-1',
      labId: 'lab-1',
      code: 'PRM-01',
      name: 'ACT1 Forward',
      sequence5To3: 'ATGGCTAGCTAGCTAGCTAG',
      orientation: 'forward',
      lengthBp: 20,
      gcPercent: 50,
      tmCelsius: 58.5,
      targetGene: 'ACT1',
      modification5: null,
      modification3: null,
      concentrationUm: 100,
      storageLocationId: null,
      storageLocationCode: null,
      storageLocationName: null,
      inventoryLotId: null,
      inventoryLotNumber: null,
      projectId: null,
      projectCode: null,
      notes: null,
      createdBy: 'u-1',
      createdByName: 'Admin',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    vi.spyOn(apiClient, 'listMolecularPrimersApi').mockResolvedValue({ items: [primer] });
    vi.spyOn(apiClient, 'listMolecularPlasmidsApi').mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, 'listMolecularConstructsApi').mockResolvedValue({ items: [] });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'fetchPlantMaterialsApi').mockResolvedValue({ items: [] } as never);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <MolecularBiologySection
          labId="lab-1"
          userRole="lab_admin"
          projects={[]}
          moduleWritable={true}
        />
      );
    });
    await flush();

    expect(host.querySelector('[data-testid="primer-edit-PRM-01"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="primer-delete-PRM-01"]')).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('shows Edit and Delete buttons on MediaRecipesPanel for recipes and batches when lab_admin', async () => {
    const recipe: MediaRecipeItem = {
      id: 'r-1',
      labId: 'lab-1',
      code: 'MS-01',
      name: 'MS Basal',
      baseFormula: 'MS',
      referenceVolumeMl: 1000,
      targetPh: 5.8,
      gellingAgent: 'Agar',
      autoclaveTempC: 121,
      autoclaveDurationMin: 20,
      notes: null,
      isActive: true,
      createdBy: 'u-1',
      createdByName: 'Admin',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      ingredients: [],
    };
    const batch: MediaBatchItem = {
      id: 'b-1',
      labId: 'lab-1',
      batchCode: 'MB-01',
      recipeId: 'r-1',
      recipeCode: 'MS-01',
      recipeName: 'MS Basal',
      preparedVolumeMl: 1000,
      scaledIngredients: [],
      measuredPh: 5.8,
      autoclaveTempC: 121,
      autoclaveDurationMin: 20,
      autoclaveCycleCode: 'AC-1',
      equipmentId: null,
      equipmentCode: null,
      equipmentName: null,
      preparedBy: 'u-1',
      preparedByName: 'Admin',
      preparedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: null,
      status: 'ready',
      notes: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
      cultureCount: 0,
      contaminatedCultureCount: 0,
      stockUsages: [],
    };

    vi.spyOn(apiClient, 'listMediaRecipesApi').mockResolvedValue({ items: [recipe] });
    vi.spyOn(apiClient, 'listMediaBatchesApi').mockResolvedValue({ items: [batch] });
    vi.spyOn(apiClient, 'listMediaPresetsApi').mockResolvedValue({ presets: [] });
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'listInventoryItemsApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'getContaminationAnalyticsApi').mockResolvedValue({ analytics: null } as never);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<MediaRecipesPanel labId="lab-1" canWrite={true} isLabAdmin={true} />);
    });
    await flush();
    await flush();

    expect(host.querySelector('[data-testid="media-recipe-edit-btn"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="media-recipe-delete-btn"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="media-batch-delete-MB-01"]')).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
  });
});

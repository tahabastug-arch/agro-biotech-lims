import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { InventorySection } from '../src/components/InventorySection.js';
import { WorklistsSection } from '../src/components/WorklistsSection.js';
import type {
  ActiveLabContext,
  InventoryItemSummary,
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
  props?.onClick?.({ preventDefault() {}, stopPropagation() {} });
}

function submitReactForm(el: unknown): void {
  const rec = el as Record<string, unknown>;
  const propsKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (rec[propsKey] as { onSubmit?: (e: unknown) => void }) : undefined;
  props?.onSubmit?.({ preventDefault() {}, stopPropagation() {} });
}

const adminLab: ActiveLabContext = {
  id: 'lab-1',
  code: 'BIO-01',
  name: 'Merkez Biyoteknoloji Lab',
  department: 'Ar-Ge',
  role: 'lab_admin',
};

const researcherLab: ActiveLabContext = {
  ...adminLab,
  role: 'researcher',
};

const baseWorklist: WorklistSummaryItem = {
  id: 'wl-1',
  labId: 'lab-1',
  projectId: null,
  projectCode: null,
  projectName: null,
  activityId: null,
  code: 'WL-2026-100',
  title: 'Boş 96-Kuyu Plakası',
  worklistType: 'plate_96',
  status: 'draft',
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
  createdByName: 'Lab Admin',
  createdAt: '2026-04-01T10:00:00Z',
  updatedAt: '2026-04-01T10:00:00Z',
  totalItems: 0,
  measuredCount: 0,
  verifiedCount: 0,
  failedQcCount: 0,
};

const sampleInventoryItem: InventoryItemSummary = {
  id: 'inv-1',
  labId: 'lab-1',
  itemCode: 'CHM-001',
  name: 'MS Bazal Tuz Karışımı',
  category: 'Besi Ortamı',
  materialType: 'media_component',
  manufacturer: 'Duchefa',
  supplier: 'BioLab',
  catalogNumber: 'M0222',
  casNumber: null,
  molecularFormula: null,
  molecularWeight: null,
  purityOrConcentration: '99%',
  baseUnit: 'g',
  criticalStockLevel: 50,
  storageConditions: '4°C',
  hazardInfo: null,
  description: null,
  status: 'active',
  archivedAt: null,
  totalCurrentQuantity: 0,
  activeLotCount: 0,
  nearestExpirationDate: null,
  isBelowCritical: true,
  hasExpiringSoonLot: false,
  hasExpiredLot: false,
  hasDepletedLot: false,
  createdByUserId: 'u-1',
  createdByName: 'Lab Admin',
  createdAt: '2026-04-01T10:00:00Z',
  updatedAt: '2026-04-01T10:00:00Z',
};

describe('Admin CRUD: Worklists & Inventory flows', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    restoreDom();
  });

  it('allows lab_admin to add a well directly from 96-well plate map and delete a draft worklist', async () => {
    vi.spyOn(apiClient, 'listWorklistsApi').mockResolvedValue({ worklists: [baseWorklist] });
    vi.spyOn(apiClient, 'getWorklistDetailApi').mockResolvedValue({
      worklist: baseWorklist,
      items: [],
    });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalMethodsApi').mockResolvedValue({ methods: [] } as never);
    vi.spyOn(apiClient, 'fetchAnalyticalRunsApi').mockResolvedValue({ runs: [] } as never);

    const bulkAddSpy = vi.spyOn(apiClient, 'bulkAddWorklistItemsApi').mockResolvedValue({
      worklist: { ...baseWorklist, totalItems: 1 },
      addedItems: [],
      items: [],
    });
    const deleteSpy = vi.spyOn(apiClient, 'deleteWorklistApi').mockResolvedValue({
      deletedId: baseWorklist.id,
      code: baseWorklist.code,
      removedItemsCount: 0,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<WorklistsSection activeLab={adminLab} projects={[]} canWrite={true} />);
    });

    // Empty draft worklist shows bulk-add, parser, edit, delete; approve button is disabled at 0 items
    expect(getByTestId(document.body, 'worklist-bulk-add-btn')).toBeDefined();
    expect(getByTestId(document.body, 'worklist-open-parser-btn')).toBeDefined();
    expect(getByTestId(document.body, 'worklist-edit-open-btn')).toBeDefined();
    expect(getByTestId(document.body, 'worklist-delete-open-btn')).toBeDefined();
    const approveBtn = getByTestId(document.body, 'worklist-approve-btn');
    const isApproveDisabled =
      approveBtn?.disabled === true ||
      (approveBtn?.getAttribute as (k: string) => string | null)('disabled') !== null;
    expect(isApproveDisabled).toBe(true);

    // Switch to 96-Well Plate Map and click empty well A1
    await act(async () => {
      clickReact(getByTestId(document.body, 'worklist-view-plate-btn'));
    });
    await act(async () => {
      clickReact(getByTestId(document.body, 'wl-well-A1'));
    });
    const quickAddForm = getByTestId(document.body, 'worklist-well-quick-add-form');
    expect(quickAddForm).toBeDefined();

    await act(async () => {
      submitReactForm(quickAddForm);
    });
    expect(bulkAddSpy).toHaveBeenCalledWith(
      'wl-1',
      expect.objectContaining({
        autoAssignPlate: false,
        items: [
          expect.objectContaining({
            plateRow: 1,
            plateCol: 1,
            plateLabel: 'A1',
          }),
        ],
      })
    );

    // Open delete drawer and confirm
    await act(async () => {
      clickReact(getByTestId(document.body, 'worklist-delete-open-btn'));
    });
    await act(async () => {
      clickReact(getByTestId(document.body, 'worklist-delete-confirm-btn'));
    });
    expect(deleteSpy).toHaveBeenCalledWith('wl-1', { force: false });

    await act(async () => {
      root.unmount();
    });
  });

  it('allows lab_admin to revert an approved worklist back to draft', async () => {
    const approvedWl: WorklistSummaryItem = { ...baseWorklist, status: 'approved' };
    const detail: WorklistDetailResponse = { worklist: approvedWl, items: [] };

    vi.spyOn(apiClient, 'listWorklistsApi').mockResolvedValue({ worklists: [approvedWl] });
    vi.spyOn(apiClient, 'getWorklistDetailApi').mockResolvedValue(detail);
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: [] });
    vi.spyOn(apiClient, 'fetchAnalyticalMethodsApi').mockResolvedValue({ methods: [] } as never);
    vi.spyOn(apiClient, 'fetchAnalyticalRunsApi').mockResolvedValue({ runs: [] } as never);

    const updateSpy = vi.spyOn(apiClient, 'updateWorklistApi').mockResolvedValue({
      worklist: { ...approvedWl, status: 'draft' },
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<WorklistsSection activeLab={adminLab} projects={[]} canWrite={true} />);
    });

    const reopenBtn = getByTestId(document.body, 'worklist-reopen-draft-btn');
    expect(reopenBtn).toBeDefined();
    expect(getByTestId(document.body, 'worklist-delete-open-btn')).toBeDefined();

    await act(async () => {
      clickReact(reopenBtn);
    });
    expect(updateSpy).toHaveBeenCalledWith('wl-1', { status: 'draft' });

    await act(async () => {
      root.unmount();
    });
  });

  it('shows Edit and Delete buttons on InventorySection for lab_admin and handles dependency archive fallback', async () => {
    vi.spyOn(apiClient, 'getInventoryAlertsApi').mockResolvedValue({
      expiringWindowDays: 30,
      criticalItems: [],
      expiringSoonLots: [],
      expiredLots: [],
      depletedLots: [],
    });
    vi.spyOn(apiClient, 'listStorageLocationsApi').mockResolvedValue({
      lab: adminLab,
      items: [],
    });
    vi.spyOn(apiClient, 'fetchProjects').mockResolvedValue({ projects: [] } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchElnEntries').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listInventoryItemsApi').mockResolvedValue({
      lab: adminLab,
      items: [sampleInventoryItem],
      pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1 },
    });

    const deleteSpy = vi
      .spyOn(apiClient, 'deleteInventoryItemApi')
      .mockRejectedValueOnce(
        new apiClient.ApiClientError(
          409,
          'INVENTORY_ITEM_HAS_DEPENDENCIES',
          'Bu stok kalemine bağlı 1 lot bulunuyor.'
        )
      );
    const archiveSpy = vi.spyOn(apiClient, 'archiveInventoryItemApi').mockResolvedValue({
      item: { ...sampleInventoryItem, status: 'archived' },
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    // Researcher does NOT see Delete button
    await act(async () => {
      root.render(<InventorySection activeLab={researcherLab} />);
    });
    expect(getByTestId(document.body, 'inventory-edit-btn-CHM-001')).toBeDefined();
    expect(getByTestId(document.body, 'inventory-delete-btn-CHM-001')).toBeUndefined();

    // Lab Admin DOES see Delete button
    await act(async () => {
      root.render(<InventorySection activeLab={adminLab} />);
    });
    const deleteRowBtn = getByTestId(document.body, 'inventory-delete-btn-CHM-001');
    expect(deleteRowBtn).toBeDefined();

    await act(async () => {
      clickReact(deleteRowBtn);
    });
    await act(async () => {
      clickReact(getByTestId(document.body, 'inventory-delete-confirm-btn'));
    });

    expect(deleteSpy).toHaveBeenCalledWith('inv-1');
    // Dependency warning and archive fallback button appear
    expect(getByTestId(document.body, 'inventory-delete-warning')).toBeDefined();
    const archiveFallbackBtn = getByTestId(document.body, 'inventory-delete-archive-fallback-btn');
    expect(archiveFallbackBtn).toBeDefined();

    await act(async () => {
      clickReact(archiveFallbackBtn);
    });
    expect(archiveSpy).toHaveBeenCalledWith('inv-1');

    await act(async () => {
      root.unmount();
    });
  });
});

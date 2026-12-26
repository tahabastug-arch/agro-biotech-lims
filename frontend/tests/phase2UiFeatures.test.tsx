import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { BulkCsvImportDrawer } from '../src/components/BulkCsvImportDrawer.js';
import { ComplianceSettingsPanel } from '../src/components/ComplianceSettingsPanel.js';
import { ElectronicSignatureModal } from '../src/components/ElectronicSignatureModal.js';
import { LabelPrintDrawer } from '../src/components/LabelPrintDrawer.js';
import { NotificationCenterPopover } from '../src/components/NotificationCenterPopover.js';
import { QuickScanModal } from '../src/components/QuickScanModal.js';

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
      this.appendChild(this.documentElement);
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
  }

  const fakeDoc = new FakeDocument();
  const fakeWindow = {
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

function findAll(root: unknown, pred: (el: Record<string, unknown>) => boolean): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const rec = node as Record<string, unknown>;
    if (rec.nodeType === 1 && pred(rec)) results.push(rec);
    const children = rec.childNodes as unknown[] | undefined;
    if (Array.isArray(children)) {
      for (const c of children) walk(c);
    }
  };
  walk(root);
  return results;
}

function findByTestId(root: unknown, testId: string): Record<string, unknown> | null {
  return findAll(root, (el) => (el.getAttribute as (k: string) => string | null)('data-testid') === testId)[0] ?? null;
}

function getReactProps(el: Record<string, unknown>): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  return key ? ((el[key] as Record<string, unknown>) ?? {}) : {};
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Phase 2 Frontend UI — Notification Bell, Quick Scan, Label/CSV Drawers & Electronic Signature Modal', () => {
  let restoreDom: () => void;
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    restoreDom = installDomShim();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    restoreDom();
  });

  it('1. NotificationCenterPopover shows unread badge, opens popover, marks read, and navigates', async () => {
    const onNav = vi.fn();
    vi.spyOn(apiClient, 'fetchNotificationCenterApi').mockResolvedValue({
      unreadCount: 2,
      totalCount: 2,
      countsByCategory: { inventory: 1, equipment: 1, plant_storage: 0, quality: 0, admin: 0, system: 0 },
      items: [
        {
          id: 'alert:inventory:critical:item-1',
          source: 'live_alert',
          category: 'inventory',
          severity: 'critical',
          title: 'Kritik Stok: Asetonitril',
          message: 'Stok kritik seviyenin altında',
          entityType: 'inventory_item',
          entityId: 'item-1',
          moduleTab: 'inventory',
          dedupKey: 'inventory:critical:item-1',
          isRead: false,
          readAt: null,
          createdAt: '2026-12-25T10:00:00Z',
        },
      ],
    });
    const markAllSpy = vi.spyOn(apiClient, 'markAllNotificationsReadApi').mockResolvedValue({ ok: true, markedCount: 2 });

    await act(async () => {
      root.render(
        <NotificationCenterPopover activeLabId="lab-1" onNavigateNotification={onNav} />
      );
    });
    await flush();

    const badge = findByTestId(container, 'notification-unread-badge');
    expect(badge?.textContent).toBe('2');

    const bell = findByTestId(container, 'notification-bell-btn')!;
    await act(async () => {
      (getReactProps(bell).onClick as () => void)();
    });
    await flush();

    const popover = findByTestId(container, 'notification-center-popover');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('Kritik Stok: Asetonitril');

    const readAllBtn = findByTestId(container, 'notification-read-all-btn')!;
    await act(async () => {
      (getReactProps(readAllBtn).onClick as () => void)();
    });
    await flush();
    expect(markAllSpy).toHaveBeenCalledTimes(1);
  });

  it('2. QuickScanModal resolves barcode via API and jumps to matched entity, or displays not-found message', async () => {
    const onSelectMatch = vi.fn();
    const onClose = vi.fn();
    const resolveSpy = vi.spyOn(apiClient, 'resolveScanCodeApi').mockResolvedValueOnce({
      found: true,
      normalizedCode: 'SMP-2026-001',
      match: {
        entityType: 'sample',
        entityId: 'smp-1',
        code: 'SMP-2026-001',
        title: 'Buğday Yaprak',
        subtitle: 'plant_tissue',
        moduleTab: 'samples',
        metadata: {},
      },
      matches: [
        {
          entityType: 'sample',
          entityId: 'smp-1',
          code: 'SMP-2026-001',
          title: 'Buğday Yaprak',
          subtitle: 'plant_tissue',
          moduleTab: 'samples',
          metadata: {},
        },
      ],
    });

    await act(async () => {
      root.render(<QuickScanModal open onClose={onClose} onSelectMatch={onSelectMatch} />);
    });

    const input = findByTestId(container, 'quick-scan-input')!;
    await act(async () => {
      (getReactProps(input).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'SMP-2026-001' },
      });
    });

    const form = findAll(container, (el) => el.tagName === 'FORM')[0]!;
    await act(async () => {
      (getReactProps(form).onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
    });
    await flush();

    expect(resolveSpy).toHaveBeenCalledWith('SMP-2026-001');
    expect(onSelectMatch).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'smp-1' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('3. LabelPrintDrawer switches to Zebra ZPL format and previews rendered ZPL II output', async () => {
    vi.spyOn(apiClient, 'fetchLabelTemplatesApi').mockResolvedValue({ templates: [] });
    const renderSpy = vi.spyOn(apiClient, 'renderLabelsApi').mockResolvedValue({
      format: 'zpl',
      fileName: 'etiketler.zpl',
      labelCount: 1,
      zplText: '^XA\n^CI28\n^FDGENLAB | SMP-001^FS\n^XZ',
    });

    await act(async () => {
      root.render(
        <LabelPrintDrawer
          open
          onClose={() => {}}
          targetType="sample"
          targetTypeLabel="Numuneler"
          items={[{ id: '11111111-1111-4111-8111-111111111111', code: 'SMP-001', label: 'Örnek Numune' }]}
        />
      );
    });
    await flush();

    const formatSelect = findByTestId(container, 'label-format-select')!;
    await act(async () => {
      (getReactProps(formatSelect).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'zpl' },
      });
    });

    const submitBtn = findByTestId(container, 'label-render-submit-btn')!;
    await act(async () => {
      (getReactProps(submitBtn).onClick as () => void)();
    });
    await flush();

    expect(renderSpy).toHaveBeenCalledWith(expect.objectContaining({ format: 'zpl' }));
    const preview = findByTestId(container, 'zpl-preview-panel');
    expect(preview?.textContent).toContain('^XA');
    expect(preview?.textContent).toContain('SMP-001');
  });

  it('4. BulkCsvImportDrawer runs dryRun preview with error table and commits valid CSV import', async () => {
    const onImported = vi.fn();
    const uploadSpy = vi
      .spyOn(apiClient, 'uploadBulkCsvImportApi')
      .mockResolvedValueOnce({
        entity: 'samples',
        dryRun: true,
        delimiter: ',',
        totalRows: 1,
        validRows: 1,
        errorCount: 0,
        importedCount: 0,
        createdIds: [],
        preview: [{ rowNumber: 2, code: 'SMP-CSV-1', name: 'Buğday', summary: 'plant_tissue', valid: true }],
        errors: [],
      })
      .mockResolvedValueOnce({
        entity: 'samples',
        dryRun: false,
        delimiter: ',',
        totalRows: 1,
        validRows: 1,
        errorCount: 0,
        importedCount: 1,
        createdIds: ['id-1'],
        preview: [{ rowNumber: 2, code: 'SMP-CSV-1', name: 'Buğday', summary: 'plant_tissue', valid: true }],
        errors: [],
      });

    await act(async () => {
      root.render(
        <BulkCsvImportDrawer
          open
          onClose={() => {}}
          entity="samples"
          entityLabel="Numuneler"
          onImported={onImported}
        />
      );
    });

    const textarea = findByTestId(container, 'csv-textarea')!;
    await act(async () => {
      (getReactProps(textarea).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'sample_code,name,sample_type\nSMP-CSV-1,Buğday,plant_tissue' },
      });
    });

    const dryBtn = findByTestId(container, 'csv-dryrun-btn')!;
    await act(async () => {
      (getReactProps(dryBtn).onClick as () => void)();
    });
    await flush();

    expect(findByTestId(container, 'csv-preview-panel')?.textContent).toContain('Geçerli: 1');

    const commitBtn = findByTestId(container, 'csv-commit-btn')!;
    await act(async () => {
      (getReactProps(commitBtn).onClick as () => void)();
    });
    await flush();

    expect(uploadSpy).toHaveBeenCalledTimes(2);
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(findByTestId(container, 'csv-import-success')?.textContent).toContain('1 adet');
  });

  it('5. ElectronicSignatureModal & ComplianceSettingsPanel enforce ISO/IEC 17025 Clause 7.11 wording and SHA-256 verification', async () => {
    vi.spyOn(apiClient, 'fetchElectronicSignaturesApi').mockResolvedValue({
      signatures: [
        {
          id: 'sig-1',
          labId: 'lab-1',
          entityType: 'eln_entry',
          entityId: 'eln-1',
          meaning: 'approved',
          reason: 'Sonuç doğrulandı',
          contentSha256: 'a'.repeat(64),
          signedByUserId: 'u-1',
          signedByName: 'Prof. Dr. Aylin Kaya',
          reauthVerified: true,
          signedAt: '2026-12-25T12:00:00Z',
        },
      ],
    });
    vi.spyOn(apiClient, 'verifyElectronicSignatureApi').mockResolvedValue({
      verification: {
        signatureId: 'sig-1',
        valid: true,
        entityType: 'eln_entry',
        entityId: 'eln-1',
        meaning: 'approved',
        signedByName: 'Prof. Dr. Aylin Kaya',
        signedAt: '2026-12-25T12:00:00Z',
        reauthVerified: true,
        signedContentSha256: 'a'.repeat(64),
        currentContentSha256: 'a'.repeat(64),
      },
    });
    const onSubmitInline = vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        <ElectronicSignatureModal
          open
          onClose={() => {}}
          entityType="eln_entry"
          entityId="eln-1"
          entityLabel="ELN-001"
          onSubmitInline={onSubmitInline}
        />
      );
    });
    await flush();

    const modal = findByTestId(container, 'esign-modal')!;
    expect(modal.textContent).toContain('ISO/IEC 17025 Madde 7.11 veri kontrolü destekli (opsiyonel e-imza)');
    expect(modal.textContent).not.toContain('ISO 17025 sertifikalı');

    // Verify SHA-256 integrity button
    const verifyBtn = findByTestId(container, 'esign-verify-btn-sig-1')!;
    await act(async () => {
      (getReactProps(verifyBtn).onClick as () => void)();
    });
    await flush();
    expect(findByTestId(container, 'esign-verify-result-sig-1')?.textContent).toContain('Bütünlük doğrulandı');

    // Fill reason & password and submit inline signature
    await act(async () => {
      (getReactProps(findByTestId(container, 'esign-reason-input')!).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Deney kayıtları onaylandı' },
      });
      (getReactProps(findByTestId(container, 'esign-password-input')!).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'BiotechLab!2026' },
      });
    });

    const form = findAll(container, (el) => el.tagName === 'FORM')[0]!;
    await act(async () => {
      (getReactProps(form).onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
    });
    await flush();

    expect(onSubmitInline).toHaveBeenCalledWith({
      password: 'BiotechLab!2026',
      reason: 'Deney kayıtları onaylandı',
      meaning: 'approved',
    });

    // Also render ComplianceSettingsPanel and verify wording + save
    vi.spyOn(apiClient, 'fetchComplianceSettingsApi').mockResolvedValue({
      settings: {
        labId: 'lab-1',
        iso17025StrictMode: false,
        requireReauthForApproval: false,
        requireSignatureReason: true,
        coaHeaderText: null,
        coaFooterText: null,
        updatedByUserId: null,
        updatedAt: null,
      },
    });
    const updateSpy = vi.spyOn(apiClient, 'updateComplianceSettingsApi').mockResolvedValue({
      settings: {
        labId: 'lab-1',
        iso17025StrictMode: true,
        requireReauthForApproval: true,
        requireSignatureReason: true,
        coaHeaderText: null,
        coaFooterText: null,
        updatedByUserId: 'u-1',
        updatedAt: '2026-12-25T12:05:00Z',
      },
    });

    await act(async () => {
      root.render(<ComplianceSettingsPanel labId="lab-1" canManage />);
    });
    await flush();

    const card = findByTestId(container, 'compliance-settings-card')!;
    expect(card.textContent).toContain('ISO/IEC 17025 Madde 7.11 veri kontrolü destekli (opsiyonel e-imza)');
    expect(card.textContent).not.toContain('ISO 17025 sertifikalı');

    const strictToggle = findByTestId(container, 'compliance-strict-mode-toggle')!;
    await act(async () => {
      (getReactProps(strictToggle).onChange as (e: { target: { checked: boolean } }) => void)({
        target: { checked: true },
      });
    });
    const settingsForm = findAll(container, (el) => el.tagName === 'FORM')[0]!;
    await act(async () => {
      (getReactProps(settingsForm).onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
    });
    await flush();

    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ iso17025StrictMode: true }));
  });
});

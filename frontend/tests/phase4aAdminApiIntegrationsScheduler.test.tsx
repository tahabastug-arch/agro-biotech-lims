import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { ApiTokensAndDocsPanel } from '../src/components/ApiTokensAndDocsPanel.js';
import { IntegrationsPanel } from '../src/components/IntegrationsPanel.js';
import { ScheduledJobsPanel } from '../src/components/ScheduledJobsPanel.js';
import type {
  ApiTokenItem,
  LabSmtpSettingsItem,
  ScheduledJobItem,
  ScheduledJobRunItem,
  WebhookDeliveryItem,
  WebhookSubscriptionItem,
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

describe('Phase 4A Frontend Admin Panels — ApiTokensAndDocsPanel, IntegrationsPanel, ScheduledJobsPanel', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('1. ApiTokensAndDocsPanel displays OpenAPI links/snippets, creates PAT via Drawer with one-time raw token banner, and revokes token', async () => {
    const existingToken: ApiTokenItem = {
      id: 'tok-1',
      labId: 'lab-1',
      userId: 'u-1',
      userFullName: 'Prof. Dr. Aylin Kaya',
      userEmail: 'aylin@lab.local',
      name: 'Mevcut Analiz Anahtarı',
      tokenPrefix: 'agrolims_Ab1',
      scopes: ['analysis.view'],
      expiresAt: '2027-01-01T00:00:00Z',
      lastUsedAt: null,
      revokedAt: null,
      createdAt: '2026-12-25T10:00:00Z',
    };

    const fetchMock = vi.spyOn(apiClient, 'fetchApiTokensApi').mockResolvedValue({
      items: [existingToken],
      availableScopes: [
        { key: 'analysis.view', label: 'Analiz & Veri Görüntüleme', category: 'Okuma / Analiz' },
        { key: 'data.create', label: 'Kayıt / Veri Oluşturma', category: 'Veri Yönetimi' },
      ],
    });
    const createMock = vi.spyOn(apiClient, 'createApiTokenApi').mockResolvedValue({
      token: {
        ...existingToken,
        id: 'tok-2',
        name: 'Python Pipeline',
        tokenPrefix: 'agrolims_Xy9',
        scopes: ['analysis.view', 'data.create'],
      },
      rawToken: 'agrolims_Xy9SecretOneTimeTokenValue123456',
    });
    const revokeMock = vi.spyOn(apiClient, 'revokeApiTokenApi').mockResolvedValue({
      token: { ...existingToken, revokedAt: '2026-12-26T00:00:00Z' },
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(<ApiTokensAndDocsPanel labId="lab-1" />);
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const docsLink = findByTestId(container as unknown as DomNode, 'openapi-docs-link');
    const jsonLink = findByTestId(container as unknown as DomNode, 'openapi-json-link');
    expect(docsLink?.attributes?.get('href')).toContain('/docs');
    expect(jsonLink?.attributes?.get('href')).toContain('/openapi.json');

    // Open Create PAT Drawer
    const openBtn = findByTestId(container as unknown as DomNode, 'open-create-pat-drawer-btn')!;
    await act(async () => {
      (getReactProps(openBtn).onClick as () => void)();
    });

    const nameInput = findByTestId(container as unknown as DomNode, 'pat-name-input')!;
    await act(async () => {
      (getReactProps(nameInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Python Pipeline' },
      });
    });

    const dataCreateCb = findByTestId(container as unknown as DomNode, 'pat-scope-data.create')!;
    await act(async () => {
      (getReactProps(dataCreateCb).onChange as () => void)();
    });

    const submitBtn = findByTestId(container as unknown as DomNode, 'submit-create-pat-btn')!;
    await act(async () => {
      (getReactProps(submitBtn).onClick as () => void)();
    });
    await flush();

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Python Pipeline',
        scopes: ['analysis.view', 'data.create'],
      })
    );

    // One-time raw token banner rendered
    const rawVal = findByTestId(container as unknown as DomNode, 'pat-raw-token-value');
    expect(rawVal?.textContent).toBe('agrolims_Xy9SecretOneTimeTokenValue123456');

    // Revoke existing token
    const revokeBtn = findByTestId(container as unknown as DomNode, 'revoke-pat-btn-tok-1')!;
    await act(async () => {
      (getReactProps(revokeBtn).onClick as () => void)();
    });
    await flush();
    expect(revokeMock).toHaveBeenCalledWith('tok-1');

    await act(async () => {
      root.unmount();
    });
  });

  it('2. IntegrationsPanel manages webhooks, triggers test delivery & history, and masks SMTP password', async () => {
    const wh: WebhookSubscriptionItem = {
      id: 'wh-1',
      labId: 'lab-1',
      name: 'ERP Stok Hook',
      targetUrl: 'https://erp.example.org/hook',
      eventTypes: ['inventory.low_stock'],
      isActive: false,
      hasSecret: true,
      lastTriggeredAt: null,
      lastStatusCode: null,
      createdBy: 'u-1',
      createdAt: '2026-12-25T10:00:00Z',
      updatedAt: '2026-12-25T10:00:00Z',
    };
    const delivery: WebhookDeliveryItem = {
      id: 'del-1',
      labId: 'lab-1',
      subscriptionId: 'wh-1',
      eventType: 'webhook.test',
      payload: {},
      attemptCount: 1,
      status: 'delivered',
      httpStatus: 200,
      responseExcerpt: 'OK',
      errorMessage: null,
      createdAt: '2026-12-26T00:00:00Z',
      deliveredAt: '2026-12-26T00:00:00Z',
    };
    const smtpSettings: LabSmtpSettingsItem = {
      labId: 'lab-1',
      enabled: false,
      host: 'smtp.kurum.local',
      port: 587,
      secure: false,
      username: 'lims@kurum.local',
      hasPassword: true,
      fromEmail: 'lims@kurum.local',
      fromName: 'Agro LIMS',
      recipientEmails: ['kalite@kurum.local'],
      updatedBy: 'u-1',
      updatedAt: '2026-12-25T10:00:00Z',
    };

    vi.spyOn(apiClient, 'fetchWebhooksApi').mockResolvedValue({
      items: [wh],
      availableEvents: [{ key: 'inventory.low_stock', label: 'Kritik Stok Uyarısı' }],
    });
    vi.spyOn(apiClient, 'fetchSmtpSettingsApi').mockResolvedValue({ settings: smtpSettings });
    const testWhMock = vi.spyOn(apiClient, 'testWebhookApi').mockResolvedValue({ delivery });
    vi.spyOn(apiClient, 'fetchWebhookDeliveriesApi').mockResolvedValue({ items: [delivery] });
    const updateSmtpMock = vi.spyOn(apiClient, 'updateSmtpSettingsApi').mockResolvedValue({
      settings: { ...smtpSettings, enabled: true },
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(<IntegrationsPanel labId="lab-1" canManage={true} />);
    });
    await flush();

    // Test webhook button triggers delivery and shows history
    const testWhBtn = findByTestId(container as unknown as DomNode, 'webhook-test-btn-wh-1')!;
    await act(async () => {
      (getReactProps(testWhBtn).onClick as () => void)();
    });
    await flush();
    expect(testWhMock).toHaveBeenCalledWith('wh-1');
    expect(findByTestId(container as unknown as DomNode, 'webhook-deliveries-section')).toBeDefined();

    // SMTP password field stays empty (masked) when hasPassword=true
    const pwInput = findByTestId(container as unknown as DomNode, 'smtp-password-input')!;
    expect(pwInput.type).toBe('password');
    expect(pwInput.attributes?.get('placeholder')).toContain('••');

    // Toggle SMTP enabled and save
    const smtpToggle = findByTestId(container as unknown as DomNode, 'smtp-enabled-toggle')!;
    await act(async () => {
      (getReactProps(smtpToggle).onChange as (e: { target: { checked: boolean } }) => void)({
        target: { checked: true },
      });
    });

    const smtpCard = findByTestId(container as unknown as DomNode, 'smtp-settings-card')!;
    const formNode = findAll(smtpCard, (n) => n.tagName === 'FORM')[0]!;
    await act(async () => {
      (getReactProps(formNode).onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
    });
    await flush();
    expect(updateSmtpMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));

    await act(async () => {
      root.unmount();
    });
  });

  it('3. ScheduledJobsPanel lists jobs, runs job now, and exposes downloadable generated PDF link', async () => {
    const job: ScheduledJobItem = {
      id: 'sj-1',
      labId: 'lab-1',
      code: 'QMS-WEEKLY',
      name: 'Haftalık QMS Raporu',
      jobType: 'qms_summary_report',
      intervalUnit: 'weekly',
      intervalValue: 1,
      runHourUtc: 8,
      runDayOfWeek: 1,
      config: {},
      isActive: false,
      lastRunAt: null,
      nextRunAt: null,
      lastStatus: 'idle',
      lastError: null,
      createdBy: 'u-1',
      createdAt: '2026-12-25T10:00:00Z',
      updatedAt: '2026-12-25T10:00:00Z',
    };
    const run: ScheduledJobRunItem = {
      id: 'run-1',
      labId: 'lab-1',
      scheduledJobId: 'sj-1',
      status: 'success',
      summary: { openQualityEventsCount: 2 },
      generatedFileId: 'file-pdf-123',
      generatedFilename: 'qms-ozet-raporu-2026-12-26.pdf',
      errorMessage: null,
      startedAt: '2026-12-26T00:00:00Z',
      finishedAt: '2026-12-26T00:00:02Z',
    };

    vi.spyOn(apiClient, 'fetchScheduledJobsApi').mockResolvedValue({
      items: [job],
      jobTypes: [
        { key: 'qms_summary_report', label: 'QMS Özet Raporu (Türkçe PDF)', description: 'QMS PDF' },
      ],
    });
    const runNowMock = vi.spyOn(apiClient, 'runScheduledJobNowApi').mockResolvedValue({
      job: { ...job, lastStatus: 'success' },
      run,
    });
    vi.spyOn(apiClient, 'fetchScheduledJobRunsApi').mockResolvedValue({ items: [run] });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(<ScheduledJobsPanel labId="lab-1" canManage={true} />);
    });
    await flush();

    const runBtn = findByTestId(container as unknown as DomNode, 'run-now-scheduled-job-btn-sj-1')!;
    await act(async () => {
      (getReactProps(runBtn).onClick as () => void)();
    });
    await flush();

    expect(runNowMock).toHaveBeenCalledWith('sj-1');
    const pdfLink = findByTestId(container as unknown as DomNode, 'download-scheduled-pdf-run-1');
    expect(pdfLink).toBeDefined();
    expect(pdfLink?.attributes?.get('href')).toContain('/ops/files/file-pdf-123/download');

    await act(async () => {
      root.unmount();
    });
  });
});

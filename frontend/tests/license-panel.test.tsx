import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { LicenseAndUpdatePanel } from '../src/components/LicenseAndUpdatePanel.js';
import type {
  AgroDesktopBridge,
  DesktopOfflineUpdateReport,
  OpenSourceLicenseInfo,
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
            if (selector === 'button' && child.tagName === 'BUTTON') out.push(child);
            else if (selector.startsWith('[data-testid="')) {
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
  const fakeWin: Record<string, unknown> = {
    document: fakeDoc,
    HTMLIFrameElement: FakeElement,
    navigator: { userAgent: 'vitest' },
    location: { hash: '' },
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

function clickReactElement(el: unknown): void {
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

function makeOpenSourceLicenseInfo(
  overrides: Partial<OpenSourceLicenseInfo> = {}
): OpenSourceLicenseInfo {
  return {
    license: 'AGPL-3.0-only',
    licenseName: 'GNU Affero General Public License v3.0',
    copyright: 'Copyright (C) 2026 Taha Baştuğ',
    openSource: true,
    unrestricted: true,
    version: '1.0.0-rc.7',
    ...overrides,
  };
}

describe('LicenseAndUpdatePanel (Sürüm, Güncelleme ve Açık Kaynak Lisansı)', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('displays GNU AGPL-3.0 summary, application version, and web CLI guidance without commercial license controls', async () => {
    vi.spyOn(apiClient, 'getLicenseStatus').mockResolvedValue(makeOpenSourceLicenseInfo());

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<LicenseAndUpdatePanel isPlatformAdmin={true} />);
    });

    const q = (s: string) =>
      (container as unknown as { querySelectorAll: (sel: string) => unknown[] }).querySelectorAll(s);

    const text = container.textContent ?? '';
    expect(text).toContain('Sürüm, Güncelleme ve Açık Kaynak Lisansı');
    expect(text).toContain('GNU AGPL-3.0');
    expect(text).toContain('GNU Affero General Public License v3.0');
    expect(text).toContain('AGPL-3.0-only');
    expect(text).toContain('Copyright (C) 2026 Taha Baştuğ');
    expect(text).toContain('1.0.0-rc.7');
    expect(text).toContain('Sınırsız Tam Erişim');
    expect(text).toContain('scripts/update-verify-cli.mjs');

    // Commercial controls must be completely absent
    expect(q('[data-testid="license-activation-card"]').length).toBe(0);
    expect(q('[data-testid="license-json-textarea"]').length).toBe(0);
    expect(q('[data-testid="license-installation-id"]').length).toBe(0);
    expect(q('[data-testid="license-entitlements-summary"]').length).toBe(0);
    expect(text).not.toContain('.agrolims-license');
    expect(text).not.toContain('Bireysel (Ücretsiz)');

    await act(async () => {
      root.unmount();
    });
  });

  it('renders successful and downgrade-blocked offline update reports via window.agroDesktop.verifyOfflineUpdate', async () => {
    vi.spyOn(apiClient, 'getLicenseStatus').mockResolvedValue(makeOpenSourceLicenseInfo());

    const successReport: DesktopOfflineUpdateReport = {
      canceled: false,
      ok: true,
      reasonCode: 'OK',
      message: 'Çevrimdışı güncelleme paketi (1.1.0) Ed25519 imza ve SHA-256 doğrulamasından başarıyla geçti.',
      targetVersion: '1.1.0',
      currentVersion: '1.0.0-rc.7',
      artifactName: 'Agro-Biotech-LIMS-1.1.0-arm64.dmg',
      sha256: 'a'.repeat(64),
      sizeBytes: 120 * 1024 * 1024,
      downgradeBlocked: false,
      warnings: ['Güncelleme şema migration yükseltmesi içeriyor (31 → 32); öncesinde tam yedek almanız önerilir.'],
    };

    const downgradeReport: DesktopOfflineUpdateReport = {
      canceled: false,
      ok: false,
      reasonCode: 'VERSION_DOWNGRADE_BLOCKED',
      message: 'Hedef sürüm (0.9.5) kurulu sürümden (1.0.0-rc.7) daha eski; kontrolsüz downgrade engellendi.',
      targetVersion: '0.9.5',
      currentVersion: '1.0.0-rc.7',
      artifactName: 'Agro-Biotech-LIMS-0.9.5-arm64.dmg',
      sha256: null,
      sizeBytes: null,
      downgradeBlocked: true,
      warnings: [],
    };

    const verifyMock = vi
      .fn()
      .mockResolvedValueOnce(successReport)
      .mockResolvedValueOnce(downgradeReport);

    (window as unknown as { agroDesktop: AgroDesktopBridge }).agroDesktop = {
      getStatus: vi.fn(),
      retryStartup: vi.fn(),
      onStatusChanged: vi.fn(() => () => {}),
      verifyOfflineUpdate: verifyMock,
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<LicenseAndUpdatePanel isPlatformAdmin={true} />);
    });

    const q = (s: string) =>
      (container as unknown as { querySelectorAll: (sel: string) => unknown[] }).querySelectorAll(s);

    const verifyBtn = q('[data-testid="desktop-verify-update-btn"]')[0];
    expect(verifyBtn).toBeTruthy();

    await act(async () => {
      clickReactElement(verifyBtn);
    });

    let text = container.textContent ?? '';
    expect(text).toContain('Başarılı (İmza ve SHA-256 Doğrulandı)');
    expect(text).toContain('1.1.0');
    expect(text).toContain('Agro-Biotech-LIMS-1.1.0-arm64.dmg');
    expect(text).toContain('a'.repeat(64));
    expect(q('[data-testid="downgrade-blocked-badge"]').length).toBe(0);

    await act(async () => {
      clickReactElement(verifyBtn);
    });

    text = container.textContent ?? '';
    expect(text).toContain('Doğrulama Başarısız');
    expect(text).toContain('VERSION_DOWNGRADE_BLOCKED');
    expect(q('[data-testid="downgrade-blocked-badge"]').length).toBe(1);
    expect(text).toContain('Downgrade Engellendi');

    await act(async () => {
      root.unmount();
    });
  });

  it('renders collapsible GNU AGPL-3.0 LICENSE and THIRD_PARTY_NOTICES.txt viewer without EULA tab', async () => {
    vi.spyOn(apiClient, 'getLicenseStatus').mockResolvedValue(makeOpenSourceLicenseInfo());
    const legalSpy = vi.spyOn(apiClient, 'getLegalNotices').mockResolvedValue({
      licenseText: 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3, 19 November 2007\nCopyright (C) 2026 Taha Baştuğ',
      thirdPartyNoticesSummary: 'Gömülü bileşenler: PostgreSQL 16 (PostgreSQL License), Node.js (MIT), Electron ve 259 npm paketi.',
      thirdPartyNoticesText: 'PostgreSQL License\n@fontsource/inter@5.3.2 — OFL-1.1\n@fontsource/jetbrains-mono@5.3.1 — OFL-1.1',
      packageCount: 259,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<LicenseAndUpdatePanel isPlatformAdmin={false} />);
    });

    const q = (s: string) =>
      (container as unknown as { querySelectorAll: (sel: string) => unknown[] }).querySelectorAll(s);

    expect(q('[data-testid="legal-notices-card"]').length).toBe(1);
    expect(q('[data-testid="legal-notices-body"]').length).toBe(0);
    expect(legalSpy).not.toHaveBeenCalled();

    await act(async () => {
      clickReactElement(q('[data-testid="toggle-legal-notices-btn"]')[0]);
    });

    expect(legalSpy).toHaveBeenCalledTimes(1);
    expect(q('[data-testid="legal-notices-body"]').length).toBe(1);
    expect(q('[data-testid="legal-tab-eula"]').length).toBe(0);
    expect(q('[data-testid="legal-tab-license"]').length).toBe(1);
    expect(q('[data-testid="legal-tab-notices"]').length).toBe(1);
    expect(q('[data-testid="download-legal-doc-btn"]').length).toBe(1);
    expect(container.textContent ?? '').toContain('GNU AFFERO GENERAL PUBLIC LICENSE');

    await act(async () => {
      clickReactElement(q('[data-testid="legal-tab-notices"]')[0]);
    });
    expect(q('[data-testid="legal-notices-summary"]').length).toBe(1);
    expect(container.textContent ?? '').toContain('PostgreSQL License');
    expect(container.textContent ?? '').toContain('@fontsource/inter@5.3.2');
    expect(container.textContent ?? '').toContain('259');

    await act(async () => {
      root.unmount();
    });
  });
});

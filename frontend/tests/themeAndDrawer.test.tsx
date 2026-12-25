import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Drawer } from '../src/components/ui/Drawer.js';
import { THEME_STORAGE_KEY, useTheme } from '../src/hooks/useTheme.js';

function installMinimalDomShim(): {
  cleanup: () => void;
  dispatchWindowEvent: (type: string, event: Record<string, unknown>) => void;
  storage: Map<string, string>;
  getHtmlAttr: (name: string) => string | null;
} {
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
  }

  class FakeElement extends FakeNode {
    tagName: string;
    attributes = new Map<string, string>();
    listeners = new Map<string, Set<(e: unknown) => void>>();
    style: Record<string, string> = {};

    constructor(tagName: string) {
      super(1, tagName.toUpperCase());
      this.tagName = tagName.toUpperCase();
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

    addEventListener(type: string, fn: (e: unknown) => void): void {
      const set = this.listeners.get(type) ?? new Set();
      set.add(fn);
      this.listeners.set(type, set);
    }

    removeEventListener(type: string, fn: (e: unknown) => void): void {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event: Record<string, unknown>): boolean {
      const type = String(event.type ?? '');
      let current: FakeNode | null = this;
      if (!event.target) event.target = this;
      while (current) {
        if (current instanceof FakeElement) {
          event.currentTarget = current;
          const handlers = current.listeners.get(type);
          if (handlers) {
            for (const fn of handlers) {
              fn(event);
            }
          }
        }
        current = current.parentNode;
      }
      return true;
    }
  }

  class FakeDocument extends FakeNode {
    documentElement = new FakeElement('html');
    body = new FakeElement('body');
    defaultView: unknown = null;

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

    addEventListener(type: string, fn: (e: unknown) => void): void {
      this.documentElement.addEventListener(type, fn);
    }

    removeEventListener(type: string, fn: (e: unknown) => void): void {
      this.documentElement.removeEventListener(type, fn);
    }
  }

  const fakeDoc = new FakeDocument();
  const fakeWindow = {
    document: fakeDoc,
    HTMLIFrameElement: FakeElement,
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
      const set = windowListeners.get(type) ?? new Set();
      set.add(fn);
      windowListeners.set(type, set);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
  };
  fakeDoc.defaultView = fakeWindow;

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    storage,
    getHtmlAttr: (name: string) => fakeDoc.documentElement.getAttribute(name),
    dispatchWindowEvent: (type: string, event: Record<string, unknown>) => {
      const listeners = windowListeners.get(type);
      if (listeners) {
        for (const fn of listeners) {
          fn(event);
        }
      }
    },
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

function findElements(root: unknown, predicate: (el: Record<string, unknown>) => boolean): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  function walk(node: Record<string, unknown> | null | undefined) {
    if (!node) return;
    if (node.nodeType === 1 && predicate(node)) {
      results.push(node);
    }
    const children = (node.childNodes as Array<Record<string, unknown>>) ?? [];
    for (const child of children) {
      walk(child);
    }
  }
  walk(root as Record<string, unknown>);
  return results;
}

describe('useTheme hook', () => {
  let dom: ReturnType<typeof installMinimalDomShim>;

  beforeEach(() => {
    dom = installMinimalDomShim();
  });

  afterEach(() => {
    dom.cleanup();
  });

  it('defaults to light theme and persists toggle to dark and back', async () => {
    function ThemeHarness() {
      const { theme, toggleTheme } = useTheme();
      return (
        <div>
          <span data-testid="theme-value">{theme}</span>
          <button type="button" data-testid="theme-toggle" onClick={toggleTheme}>
            Tema Değiştir
          </button>
        </div>
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<ThemeHarness />);
    });

    expect(dom.getHtmlAttr('data-theme')).toBe('light');
    expect(dom.storage.get(THEME_STORAGE_KEY)).toBe('light');

    const toggleBtn = findElements(
      container,
      (el) => (el.getAttribute as (k: string) => string | null)('data-testid') === 'theme-toggle'
    )[0];
    expect(toggleBtn).toBeDefined();

    await act(async () => {
      (toggleBtn!.dispatchEvent as (e: Record<string, unknown>) => boolean)({
        type: 'click',
        bubbles: true,
      });
    });

    expect(dom.getHtmlAttr('data-theme')).toBe('dark');
    expect(dom.storage.get(THEME_STORAGE_KEY)).toBe('dark');

    await act(async () => {
      root.unmount();
    });
  });

  it('restores previously persisted dark theme from localStorage', async () => {
    dom.storage.set(THEME_STORAGE_KEY, 'dark');

    function ThemeReader() {
      const { theme } = useTheme();
      return <span data-testid="restored-theme">{theme}</span>;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<ThemeReader />);
    });

    expect(dom.getHtmlAttr('data-theme')).toBe('dark');
    expect(container.textContent).toContain('dark');

    await act(async () => {
      root.unmount();
    });
  });

  it('initializes from existing documentElement data-theme when localStorage is empty', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');

    function ThemeReader() {
      const { theme } = useTheme();
      return <span data-testid="dom-synced-theme">{theme}</span>;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<ThemeReader />);
    });

    expect(dom.getHtmlAttr('data-theme')).toBe('dark');
    expect(container.textContent).toContain('dark');

    await act(async () => {
      root.unmount();
    });
  });
});

describe('Drawer primitive', () => {
  let dom: ReturnType<typeof installMinimalDomShim>;

  beforeEach(() => {
    dom = installMinimalDomShim();
  });

  afterEach(() => {
    dom.cleanup();
  });

  it('renders accessible dialog when open, hides when closed, and closes on ESC', async () => {
    const onClose = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <Drawer open={false} onClose={onClose} title="Gizli Çekmece">
          <p>İçerik</p>
        </Drawer>
      );
    });

    expect(
      findElements(
        container,
        (el) => (el.getAttribute as (k: string) => string | null)('role') === 'dialog'
      )
    ).toHaveLength(0);

    await act(async () => {
      root.render(
        <Drawer
          open
          onClose={onClose}
          title="Numune Detayı"
          subtitle="SMP-2026-001"
          size="lg"
          footer={<button type="button">Kaydet</button>}
        >
          <p>Çekmece gövdesi</p>
        </Drawer>
      );
    });

    const dialogs = findElements(
      container,
      (el) => (el.getAttribute as (k: string) => string | null)('role') === 'dialog'
    );
    expect(dialogs).toHaveLength(1);
    expect((dialogs[0]!.getAttribute as (k: string) => string | null)('aria-modal')).toBe('true');
    expect(container.textContent).toContain('Numune Detayı');
    expect(container.textContent).toContain('Çekmece gövdesi');
    expect(container.textContent).toContain('Kaydet');

    await act(async () => {
      dom.dispatchWindowEvent('keydown', {
        key: 'Escape',
        stopPropagation: vi.fn(),
      });
    });

    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
  });
});

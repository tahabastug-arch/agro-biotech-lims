import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EChartView } from '../src/components/ui/EChartView.js';
import {
  escapeTooltipHtml,
  readEChartThemeTokens,
  resolveChartTokenColor,
} from '../src/components/ui/echartTheme.js';
import { UiDropzone } from '../src/components/ui/UiDropzone.js';

function installMinimalDom(): () => void {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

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
    disabled = false;
    type = '';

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

    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const walk = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            if (selector.startsWith('[data-testid="')) {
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
    documentElement = new FakeElement('html');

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
  }

  const fakeDoc = new FakeDocument();
  const fakeWin = {
    document: fakeDoc,
    HTMLIFrameElement: FakeElement,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  fakeDoc.defaultView = fakeWin;

  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return () => {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
  };
}

describe('Phase 4B Frontend — EChartView & UiDropzone primitives', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDom();
  });

  afterEach(() => {
    restoreDom();
  });

  it('EChartView renders safe fallback without crashing in minimal DOM environments', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <EChartView
          buildOption={() => ({})}
          ariaLabel="Test Chart"
          testId="test-echart"
          fallback={<div data-testid="test-echart-fallback">SVG Fallback</div>}
        />
      );
    });

    const fallback = (
      container as unknown as {
        querySelectorAll: (s: string) => Array<{ textContent: string }>;
      }
    ).querySelectorAll('[data-testid="test-echart-fallback"]');
    expect(fallback.length).toBe(1);
    expect(fallback[0]?.textContent).toBe('SVG Fallback');

    await act(async () => {
      root.unmount();
    });
  });

  it('echartTheme helpers resolve CSS vars and escape tooltip HTML safely', () => {
    const tokens = readEChartThemeTokens();
    expect(tokens.series.length).toBe(8);
    expect(escapeTooltipHtml('<script>"a&b"</script>')).toBe(
      '&lt;script&gt;&quot;a&amp;b&quot;&lt;/script&gt;'
    );
    const customTokens = {
      ...tokens,
      series: ['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8'],
      outlier: 'outlier-token',
    };
    expect(resolveChartTokenColor('var(--chart-series-2)', customTokens)).toBe('#2');
    expect(resolveChartTokenColor('var(--chart-outlier)', customTokens)).toBe('outlier-token');
  });

  it('UiDropzone preserves hidden file input testId, accept, and triggers onFileSelect on change', async () => {
    const onFileSelect = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <UiDropzone
          dropzoneTestId="dz-root"
          inputTestId="dz-input"
          inputAccept=".csv,text/csv"
          selectedFileName="samples.csv"
          onFileSelect={onFileSelect}
        />
      );
    });

    const q = (s: string) =>
      (
        container as unknown as {
          querySelectorAll: (sel: string) => Array<
            Record<string, unknown> & {
              getAttribute: (k: string) => string | null;
              textContent: string;
            }
          >;
        }
      ).querySelectorAll(s);

    const dzRoot = q('[data-testid="dz-root"]')[0];
    const dzInput = q('[data-testid="dz-input"]')[0];
    expect(dzRoot).toBeDefined();
    expect(dzInput).toBeDefined();
    expect(dzInput?.getAttribute('accept')).toBe('.csv,text/csv');
    expect(dzRoot?.textContent).toContain('samples.csv');

    const fakeFile = { name: 'upload.csv', text: async () => 'a,b\n1,2' } as unknown as File;
    const propsKey = Object.keys(dzInput!).find((k) => k.startsWith('__reactProps$'));
    const reactProps = propsKey ? (dzInput![propsKey] as { onChange?: (e: unknown) => void }) : undefined;
    expect(reactProps?.onChange).toBeTypeOf('function');

    await act(async () => {
      reactProps?.onChange?.({ target: { files: [fakeFile] } });
    });

    expect(onFileSelect).toHaveBeenCalledTimes(1);
    expect(onFileSelect).toHaveBeenCalledWith(fakeFile);

    await act(async () => {
      root.unmount();
    });
  });
});

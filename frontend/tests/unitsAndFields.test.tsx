import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { TypedFieldsForm } from '../src/components/TypedFieldsForm.js';
import { UnitSelector } from '../src/components/UnitSelector.js';
import type {
  EntityFieldValueItem,
  FieldDefinitionItem,
  SaveEntityFieldValueInput,
  UnitDefinitionItem,
} from '../src/types/api.js';

const MOCK_UNITS: UnitDefinitionItem[] = [
  {
    id: 'u-c',
    labId: null,
    dimensionId: 'dim-temp',
    dimensionKey: 'temperature',
    dimensionName: 'Sıcaklık',
    unitKey: 'degC',
    displayName: 'Santigrat',
    symbol: '°C',
    conversionFactor: '1',
    conversionOffset: '273.15',
    isBaseUnit: false,
    isSystem: true,
    isActive: true,
    precision: 2,
  },
  {
    id: 'u-k',
    labId: null,
    dimensionId: 'dim-temp',
    dimensionKey: 'temperature',
    dimensionName: 'Sıcaklık',
    unitKey: 'K',
    displayName: 'Kelvin',
    symbol: 'K',
    conversionFactor: '1',
    conversionOffset: '0',
    isBaseUnit: true,
    isSystem: true,
    isActive: true,
    precision: 4,
  },
  {
    id: 'u-mg',
    labId: null,
    dimensionId: 'dim-mass',
    dimensionKey: 'mass',
    dimensionName: 'Kütle',
    unitKey: 'mg',
    displayName: 'Miligram',
    symbol: 'mg',
    conversionFactor: '0.000001',
    conversionOffset: '0',
    isBaseUnit: false,
    isSystem: true,
    isActive: true,
    precision: 6,
  },
];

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
      this.textContentValue = val ?? '';
      if (this.nodeType === 1) this.childNodes = [];
    }
    get nodeValue(): string {
      return this.textContentValue;
    }
    set nodeValue(val: string) {
      this.textContentValue = String(val ?? '');
    }
    appendChild(child: FakeNode): FakeNode {
      return this.insertBefore(child, null);
    }
    insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
      if (child.nodeType === 11) {
        for (const g of [...child.childNodes]) this.insertBefore(g, ref);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      if (!ref) this.childNodes.push(child);
      else {
        const idx = this.childNodes.indexOf(ref);
        if (idx >= 0) this.childNodes.splice(idx, 0, child);
        else this.childNodes.push(child);
      }
      return child;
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
    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name: string): void {
      this.attributes.delete(name);
    }
    focus(): void {}
  }

  class FakeDocument extends FakeNode {
    defaultView: unknown = null;
    body = new FakeElement('body');
    activeElement: FakeElement | null = null;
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
  const fakeWin = {
    document: fakeDoc,
    HTMLIFrameElement: FakeElement,
    navigator: { userAgent: 'vitest' },
    location: { hash: '' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  fakeDoc.defaultView = fakeWin;

  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;

  return () => {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).Node = prevNode;
    (globalThis as Record<string, unknown>).Element = prevElement;
    (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  };
}

describe('Y21.4 / Y21.4.1 — Frontend UnitSelector & TypedFieldsForm Integration', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('UnitSelector filters units strictly by dimensionId / dimensionKey and renders accessible select', () => {
    const html = renderToStaticMarkup(
      React.createElement(UnitSelector, {
        dimensionKey: 'temperature',
        units: MOCK_UNITS,
        value: 'u-c',
        onChange: () => {},
        searchable: true,
      })
    );

    expect(html).toContain('aria-label="Ölçüm Birimi Seçimi"');
    expect(html).toContain('°C — Santigrat');
    expect(html).toContain('K — Kelvin');
    expect(html).not.toContain('mg — Miligram');
    expect(html).toContain('placeholder="Birim ara..."');
  });

  it('TypedFieldsForm loads definitions & saved values, renders archived historical values, and isolates entity switches', async () => {
    const defsSample1: FieldDefinitionItem[] = [
      {
        id: 'fd-1',
        labId: 'lab-1',
        entityType: 'sample',
        fieldKey: 'analyte_name',
        displayName: 'Analit Adı',
        description: '',
        dataType: 'text',
        isRequired: true,
        isActive: true,
        sortOrder: 10,
        validationRules: {},
        unitDimensionId: null,
        unitDimensionKey: null,
        defaultUnitId: null,
        defaultUnitSymbol: null,
        allowedValues: null,
        version: 1,
        archivedAt: null,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'fd-2',
        labId: 'lab-1',
        entityType: 'sample',
        fieldKey: 'reaction_temp',
        displayName: 'Reaksiyon Sıcaklığı',
        description: '',
        dataType: 'decimal',
        isRequired: false,
        isActive: true,
        sortOrder: 20,
        validationRules: {},
        unitDimensionId: 'dim-temp',
        unitDimensionKey: 'temperature',
        defaultUnitId: 'u-c',
        defaultUnitSymbol: '°C',
        allowedValues: null,
        version: 1,
        archivedAt: null,
        createdAt: '',
        updatedAt: '',
      },
    ];

    const valsSample1: EntityFieldValueItem[] = [
      {
        id: 'val-1',
        fieldDefinitionId: 'fd-1',
        fieldKey: 'analyte_name',
        displayName: 'Analit Adı',
        dataType: 'text',
        fieldVersion: 1,
        isArchived: false,
        value: 'Chlorophyll-a',
        unitId: null,
        unitSymbol: null,
        unitFactorSnapshot: null,
        unitOffsetSnapshot: null,
        normalizedBaseValue: null,
        updatedAt: '',
      },
      {
        id: 'val-arch',
        fieldDefinitionId: 'fd-old',
        fieldKey: 'legacy_note',
        displayName: 'Eski Not',
        dataType: 'text',
        fieldVersion: 1,
        isArchived: true,
        value: 'Arşivlenmiş değer 123',
        unitId: null,
        unitSymbol: null,
        unitFactorSnapshot: null,
        unitOffsetSnapshot: null,
        normalizedBaseValue: null,
        updatedAt: '',
      },
    ];

    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi')
      .mockResolvedValueOnce({ fields: defsSample1 })
      .mockResolvedValueOnce({ fields: [] });
    vi.spyOn(apiClient, 'fetchEntityFieldValuesApi')
      .mockResolvedValueOnce({ values: valsSample1 })
      .mockResolvedValueOnce({ values: [] });
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: MOCK_UNITS });

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(TypedFieldsForm, {
          entityType: 'sample',
          entityId: 'sample-1',
          canEdit: true,
        })
      );
    });

    expect(container.textContent).toContain('Analit Adı');
    expect(container.textContent).toContain('Reaksiyon Sıcaklığı');
    expect(container.textContent).toContain('°C — Santigrat');
    expect(container.textContent).not.toContain('mg — Miligram');
    expect(container.textContent).toContain('Arşivlenmiş Alanlardan Korunan Geçmiş Değerler');
    expect(container.textContent).toContain('Arşivlenmiş değer 123');

    // Switching entity/lab clears previous lab's field definitions
    await act(async () => {
      root.render(
        React.createElement(TypedFieldsForm, {
          entityType: 'sample',
          entityId: 'sample-2',
          canEdit: true,
        })
      );
    });

    expect(container.textContent).toContain('Bu kayıt türü için tanımlanmış aktif özel alan yok.');
    expect(container.textContent).not.toContain('Analit Adı');
    expect(container.textContent).not.toContain('Arşivlenmiş değer 123');

    await act(async () => {
      root.unmount();
    });
  });

  it('supports creation mode (entityId=null, hideSubmitButton) and emits draft values & validation', async () => {
    const defsCreate: FieldDefinitionItem[] = [
      {
        id: 'fd-req-text',
        labId: 'lab-1',
        entityType: 'experiment',
        fieldKey: 'protocol_ref',
        displayName: 'Protokol Referansı',
        description: null,
        dataType: 'text',
        isRequired: true,
        isActive: true,
        sortOrder: 1,
        validationRules: {},
        unitDimensionId: null,
        unitDimensionKey: null,
        defaultUnitId: null,
        defaultUnitSymbol: null,
        allowedValues: null,
        version: 1,
        archivedAt: null,
        createdAt: '',
        updatedAt: '',
      },
    ];

    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi').mockResolvedValueOnce({ fields: defsCreate });
    const fetchValsSpy = vi.spyOn(apiClient, 'fetchEntityFieldValuesApi');
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValueOnce({ units: MOCK_UNITS });

    let latestValues: SaveEntityFieldValueInput[] = [];
    let latestError: string | null = null;

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(TypedFieldsForm, {
          entityType: 'experiment',
          entityId: null,
          canEdit: true,
          hideSubmitButton: true,
          onDraftValuesChange: (values, err) => {
            latestValues = values;
            latestError = err;
          },
        })
      );
    });

    const findNodeByTag = (rootNode: Node, tagName: string): Node | null => {
      if ((rootNode as unknown as { tagName?: string }).tagName === tagName) {
        return rootNode;
      }
      for (const child of Array.from(rootNode.childNodes)) {
        const found = findNodeByTag(child, tagName);
        if (found) return found;
      }
      return null;
    };

    expect(fetchValsSpy).not.toHaveBeenCalled();
    expect(findNodeByTag(container, 'FORM')).toBeNull();
    expect(container.textContent).not.toContain('Özel Alanları Kaydet');
    expect(latestError).toContain('Protokol Referansı');

    const input = findNodeByTag(container, 'INPUT') as unknown as Record<string, unknown> | null;
    expect(input).not.toBeNull();
    const reactPropsKey = Object.keys(input!).find((k) => k.startsWith('__reactProps$'));
    expect(reactPropsKey).toBeDefined();
    const reactProps = input![reactPropsKey!] as { onChange?: (e: { target: { value: string } }) => void };
    await act(async () => {
      reactProps.onChange?.({ target: { value: 'SOP-2026-01' } });
    });

    expect(latestError).toBeNull();
    expect(latestValues).toEqual([
      {
        fieldDefinitionId: 'fd-req-text',
        value: 'SOP-2026-01',
        unitId: null,
      },
    ]);

    await act(async () => {
      root.unmount();
    });
  });
});

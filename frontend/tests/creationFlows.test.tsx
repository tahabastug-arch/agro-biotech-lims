import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { DatasetsSection } from '../src/components/DatasetsSection.js';
import { ExperimentManagementSection } from '../src/components/ExperimentManagementSection.js';
import { PlantMaterialsSection } from '../src/components/PlantMaterialsSection.js';
import { SampleManagementSection } from '../src/components/SampleManagementSection.js';
import type {
  AuthSessionPayload,
  FieldDefinitionItem,
  FieldEntityType,
  ProjectSummaryItem,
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
    activeElement: FakeNode | null = null;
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
      return this.createElement(tag);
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
    location: { origin: 'http://localhost:5173', href: 'http://localhost:5173' },
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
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

function findAllByTag(rootNode: Node, tagName: string): Node[] {
  const results: Node[] = [];
  if ((rootNode as unknown as { tagName?: string }).tagName === tagName) {
    results.push(rootNode);
  }
  for (const child of Array.from(rootNode.childNodes)) {
    results.push(...findAllByTag(child, tagName));
  }
  return results;
}

function getReactProps(node: Node): Record<string, unknown> {
  const rec = node as unknown as Record<string, unknown>;
  const key = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  return key ? (rec[key] as Record<string, unknown>) : {};
}

function findButtonByText(container: Node, textSubstring: string): Node {
  const buttons = findAllByTag(container, 'BUTTON');
  const match = buttons.find((b) => (b.textContent ?? '').includes(textSubstring));
  if (!match) {
    throw new Error(`Button not found containing "${textSubstring}". Available: ${buttons.map((b) => b.textContent).join(' | ')}`);
  }
  return match;
}

function findInputByPlaceholder(container: Node, placeholderSubstring: string): Node {
  const inputs = findAllByTag(container, 'INPUT');
  const match = inputs.find((inp) => {
    const props = getReactProps(inp);
    const placeholder = String(props.placeholder ?? (inp as unknown as { getAttribute?: (n: string) => string | null }).getAttribute?.('placeholder') ?? '');
    return placeholder.includes(placeholderSubstring);
  });
  if (!match) {
    throw new Error(`Input not found with placeholder "${placeholderSubstring}"`);
  }
  return match;
}

function makeFieldDef(entityType: FieldEntityType, id: string, displayName: string): FieldDefinitionItem {
  return {
    id,
    labId: 'lab-1',
    entityType,
    fieldKey: `custom_${entityType}`,
    displayName,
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
  };
}

const MOCK_SESSION: AuthSessionPayload = {
  user: {
    id: 'user-1',
    email: 'pi@lab.local',
    fullName: 'Dr. PI',
    title: 'PI',
    isActive: true,
  },
  activeLab: {
    id: 'lab-1',
    code: 'LAB-1',
    name: 'Test Lab',
    department: 'Biotech',
    role: 'lab_admin',
    effectivePermissions: ['data.read', 'data.edit', 'data.create'],
  },
  labs: [],
};

const MOCK_PROJECTS: ProjectSummaryItem[] = [
  {
    id: 'proj-1',
    labId: 'lab-1',
    code: 'PRJ-01',
    title: 'Proje 1',
    description: null,
    researchArea: 'Biotech',
    status: 'active',
    leadResearcherId: 'user-1',
    leadResearcherName: 'Dr. PI',
    startDate: null,
    endDate: null,
    createdAt: '',
    updatedAt: '',
    experimentCount: 0,
    sampleCount: 0,
  },
];

describe('Y21.4.3 — Real Creation Flows & Partial Failure Compensation', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
    vi.restoreAllMocks();
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: [] });
  });

  afterEach(() => {
    restoreDom();
  });

  it('1. Sample creation flow: validates custom fields, creates sample once, compensates on field save failure, and resets on retry success', async () => {
    const callOrder: string[] = [];
    const fieldDef = makeFieldDef('sample', 'fd-sample-1', 'Numune Özel Notu');

    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      items: [],
      labMembers: [{ userId: 'user-1', fullName: 'Dr. PI', email: 'pi@lab.local', role: 'lab_admin' }],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi').mockResolvedValue({ fields: [fieldDef] });
    vi.spyOn(apiClient, 'fetchEntityFieldValuesApi').mockResolvedValue({ values: [] });
    const createSpy = vi.spyOn(apiClient, 'createSample').mockImplementation(async () => {
      callOrder.push('createSample');
      return {
        sample: {
          id: 'smp-new-1',
          labId: 'lab-1',
          projectId: 'proj-1',
          projectCode: 'PRJ-01',
          projectTitle: 'Proje 1',
          scopeType: 'project',
          sampleCode: 'SMP-001',
          name: 'Mısır Yaprağı',
          sampleType: 'plant_tissue',
          source: null,
          organismSpecies: null,
          genotypeCultivar: null,
          materialType: null,
          collectionDate: null,
          responsibleResearcherId: 'user-1',
          responsibleResearcherName: 'Dr. PI',
          status: 'registered',
          storageCondition: null,
          storageLocation: null,
          description: null,
          notes: null,
          metadata: {},
          archivedAt: null,
          createdAt: '',
          updatedAt: '',
        },
      };
    });
    const saveFieldsSpy = vi
      .spyOn(apiClient, 'saveEntityFieldValuesApi')
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:fail');
        throw new Error('Alan sunucu doğrulaması reddedildi');
      })
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:ok');
        return { values: [] };
      });

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(SampleManagementSection, {
          session: MOCK_SESSION,
          projects: MOCK_PROJECTS,
        })
      );
    });

    await act(async () => {
      const openBtn = findButtonByText(container, '+ Yeni Numune Kaydı');
      (getReactProps(openBtn).onClick as () => void)();
    });

    expect(container.textContent).toContain('Numune Özel Notu');

    // Fill required sample code & name, leave custom field empty -> validation blocks createSample
    const codeInput = findInputByPlaceholder(container, 'SMP-2026-WHEAT-010');
    const nameInput = findInputByPlaceholder(container, 'DREB2A T2 Kuraklık Stresi Kök Dokusu');
    await act(async () => {
      (getReactProps(codeInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'SMP-001' } });
      (getReactProps(nameInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'Mısır Yaprağı' } });
    });

    const forms = findAllByTag(container, 'FORM');
    const mainForm = forms[0]!;
    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Zorunlu alan eksik: "Numune Özel Notu"');

    // Fill custom field inside TypedFieldsForm
    const allInputs = findAllByTag(container, 'INPUT');
    const customInput = allInputs[allInputs.length - 1]!;
    await act(async () => {
      (getReactProps(customInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Taze doku' },
      });
    });

    // Submit 1: createSample succeeds, saveEntityFieldValuesApi fails
    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenNthCalledWith(1, 'sample', 'smp-new-1', [
      { fieldDefinitionId: 'fd-sample-1', value: 'Taze doku', unitId: null },
    ]);
    expect(container.textContent).toContain('Numune (SMP-001) oluşturuldu, ancak özel alan değerleri kaydedilemedi');
    expect(container.textContent).not.toContain('Numune başarıyla kaydedildi');
    expect(container.textContent).toContain('Özel Alanları Tekrar Kaydet');

    // Retry submit: must NOT call createSample again, only saveEntityFieldValuesApi
    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledTimes(2);
    expect(callOrder).toEqual(['createSample', 'saveFields:fail', 'saveFields:ok']);
    expect(container.textContent).toContain('Numune başarıyla kaydedildi: SMP-001');
    expect(findAllByTag(container, 'FORM')).toHaveLength(0);

    await act(async () => {
      root.unmount();
    });
  });

  it('2. Experiment creation flow: validates custom fields, creates experiment once, compensates on failure, and resets on retry success', async () => {
    const callOrder: string[] = [];
    const fieldDef = makeFieldDef('experiment', 'fd-exp-1', 'Deney Protokol Kodu');

    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      items: [],
      labMembers: [{ userId: 'user-1', fullName: 'Dr. PI', email: 'pi@lab.local', role: 'lab_admin' }],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      items: [],
      labMembers: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi').mockResolvedValue({ fields: [fieldDef] });
    vi.spyOn(apiClient, 'fetchEntityFieldValuesApi').mockResolvedValue({ values: [] });
    const createSpy = vi.spyOn(apiClient, 'createExperiment').mockImplementation(async () => {
      callOrder.push('createExperiment');
      return {
        experiment: {
          id: 'exp-new-1',
          labId: 'lab-1',
          project: { id: 'proj-1', code: 'PRJ-01', title: 'Proje 1' },
          experimentCode: 'EXP-001',
          title: 'Tuz Stresi Deneyi',
          leadResearcher: { id: 'user-1', fullName: 'Dr. PI', email: 'pi@lab.local' },
          experimentType: 'physiological',
          designType: 'crd',
          organismSpecies: null,
          genotypeCultivar: null,
          experimentalMaterial: null,
          experimentalUnit: null,
          treatmentSummary: null,
          plannedReplicatesPerGroup: 3,
          startDate: null,
          endDate: null,
          status: 'planned',
          objective: null,
          description: null,
          notes: null,
          metadata: {},
          archivedAt: null,
          createdAt: '',
          updatedAt: '',
          groups: [],
          replicates: [],
          linkedSamples: [],
        },
      };
    });
    const saveFieldsSpy = vi
      .spyOn(apiClient, 'saveEntityFieldValuesApi')
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:fail');
        throw new Error('Veritabanı hatası');
      })
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:ok');
        return { values: [] };
      });

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(ExperimentManagementSection, {
          session: MOCK_SESSION,
          projects: MOCK_PROJECTS,
        })
      );
    });

    await act(async () => {
      const openBtn = findButtonByText(container, '+ Yeni Deney Oluştur');
      (getReactProps(openBtn).onClick as () => void)();
    });

    expect(container.textContent).toContain('Deney Protokol Kodu');

    const codeInput = findInputByPlaceholder(container, 'EXP-2026-MAIZE-SYN01');
    const titleInput = findInputByPlaceholder(container, 'Mısır Embriyolarında Sentetik Tohum Uygulamaları');
    await act(async () => {
      (getReactProps(codeInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'EXP-001' } });
      (getReactProps(titleInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'Tuz Stresi Deneyi' } });
    });

    const mainForm = findAllByTag(container, 'FORM')[0]!;
    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Zorunlu alan eksik: "Deney Protokol Kodu"');

    const allInputs = findAllByTag(container, 'INPUT');
    const customInput = allInputs[allInputs.length - 1]!;
    await act(async () => {
      (getReactProps(customInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'PRT-77' },
      });
    });

    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledWith('experiment', 'exp-new-1', [
      { fieldDefinitionId: 'fd-exp-1', value: 'PRT-77', unitId: null },
    ]);
    expect(container.textContent).toContain('Deney (EXP-001) oluşturuldu, ancak özel alan değerleri kaydedilemedi');
    expect(container.textContent).not.toContain('Deney oluşturuldu: EXP-001');
    expect(container.textContent).toContain('Özel Alanları Tekrar Kaydet');

    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledTimes(2);
    expect(callOrder).toEqual(['createExperiment', 'saveFields:fail', 'saveFields:ok']);
    expect(container.textContent).toContain('Deney oluşturuldu: EXP-001');

    await act(async () => {
      root.unmount();
    });
  });

  it('3. Plant Material creation flow: validates custom fields, creates material once, compensates on failure, and resets on retry success', async () => {
    const callOrder: string[] = [];
    const fieldDef = makeFieldDef('plant_material', 'fd-pm-1', 'Doku Kökeni');

    vi.spyOn(apiClient, 'fetchPlantMaterialsApi').mockResolvedValue({ materials: [] });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      items: [],
      researchers: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      items: [],
      researchers: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchElnEntries').mockResolvedValue({
      items: [],
      authors: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi').mockResolvedValue({ fields: [fieldDef] });
    vi.spyOn(apiClient, 'fetchEntityFieldValuesApi').mockResolvedValue({ values: [] });
    vi.spyOn(apiClient, 'fetchPlantMaterialDetailApi').mockResolvedValue({
      material: {
        id: 'pm-new-1',
        labId: 'lab-1',
        materialCode: 'KH570',
        name: 'Mısır Hat 570',
        materialType: 'germplasm_accession',
        scientificName: null,
        genus: null,
        species: null,
        cultivarOrLine: null,
        genotype: null,
        ploidy: null,
        geneticSource: null,
        providerInstitutionOrPerson: null,
        projectId: null,
        primarySampleId: null,
        description: null,
        status: 'active',
        metadata: {},
        createdAt: '',
        updatedAt: '',
        relationships: [],
        seedLots: [],
        explants: [],
        cultures: [],
        regenerations: [],
        syntheticSeedBatches: [],
        storageRecords: [],
        ploidyVerifications: [],
        experimentLinks: [],
        datasetLinks: [],
        linkedSamples: [],
      },
    } as never);
    vi.spyOn(apiClient, 'fetchPlantMaterialPedigreeApi').mockResolvedValue({
      rootMaterialId: 'pm-new-1',
      depth: 3,
      nodes: [],
      edges: [],
    });

    const createSpy = vi.spyOn(apiClient, 'createPlantMaterialApi').mockImplementation(async () => {
      callOrder.push('createPlantMaterial');
      return {
        material: {
          id: 'pm-new-1',
          labId: 'lab-1',
          materialCode: 'KH570',
          name: 'Mısır Hat 570',
          materialType: 'germplasm_accession',
          status: 'active',
          scientificName: null,
          genus: null,
          species: null,
          cultivarOrLine: null,
          genotype: null,
          ploidy: null,
          geneticSource: null,
          providerInstitutionOrPerson: null,
          projectId: null,
          primarySampleId: null,
          description: null,
          createdAt: '',
          updatedAt: '',
        },
      };
    });
    const saveFieldsSpy = vi
      .spyOn(apiClient, 'saveEntityFieldValuesApi')
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:fail');
        throw new Error('Geçersiz alan verisi');
      })
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:ok');
        return { values: [] };
      });

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(PlantMaterialsSection, {
          labId: 'lab-1',
          userRole: 'lab_admin',
          moduleWritable: true,
          projects: MOCK_PROJECTS,
        })
      );
    });

    await act(async () => {
      const openBtn = findButtonByText(container, '+ Yeni Bitkisel Materyal');
      (getReactProps(openBtn).onClick as () => void)();
    });

    expect(container.textContent).toContain('Doku Kökeni');

    const codeInput = findInputByPlaceholder(container, 'Materyal Kodu');
    const nameInput = findInputByPlaceholder(container, 'Materyal Adı');
    await act(async () => {
      (getReactProps(codeInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'KH570' } });
      (getReactProps(nameInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'Mısır Hat 570' } });
    });

    const mainForm = findAllByTag(container, 'FORM')[0]!;
    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Zorunlu alan eksik: "Doku Kökeni"');

    const allInputs = findAllByTag(container, 'INPUT');
    const customInput = allInputs[allInputs.length - 1]!;
    await act(async () => {
      (getReactProps(customInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Kallus' },
      });
    });

    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledWith('plant_material', 'pm-new-1', [
      { fieldDefinitionId: 'fd-pm-1', value: 'Kallus', unitId: null },
    ]);
    expect(container.textContent).toContain('Materyal (KH570) oluşturuldu, ancak özel alan değerleri kaydedilemedi');
    expect(container.textContent).toContain('Özel Alanları Tekrar Kaydet');

    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledTimes(2);
    expect(callOrder).toEqual(['createPlantMaterial', 'saveFields:fail', 'saveFields:ok']);
    expect(container.textContent).not.toContain('Yeni Bitkisel Genetik Materyal');

    await act(async () => {
      root.unmount();
    });
  });

  it('4. Dataset creation flow: validates custom fields, creates dataset once, compensates on failure, and resets on retry success', async () => {
    const callOrder: string[] = [];
    const fieldDef = makeFieldDef('dataset', 'fd-ds-1', 'Veri Kalite Etiketi');

    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'fetchProjects').mockResolvedValue({ items: MOCK_PROJECTS } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      items: [],
      researchers: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchElnEntries').mockResolvedValue({
      items: [],
      authors: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi').mockResolvedValue({ fields: [fieldDef] });
    vi.spyOn(apiClient, 'fetchEntityFieldValuesApi').mockResolvedValue({ values: [] });
    vi.spyOn(apiClient, 'getDatasetByIdApi').mockResolvedValue({
      dataset: {
        id: 'ds-new-1',
        labId: 'lab-1',
        datasetCode: 'DS-001',
        title: 'Morfometrik Veri',
        description: null,
        projectId: null,
        projectCode: null,
        experimentId: null,
        experimentCode: null,
        elnEntryId: null,
        datasetType: 'morphometric',
        status: 'draft',
        tags: [],
        currentRevision: 1,
        observationCount: 0,
        variableCount: 0,
        createdAt: '',
        updatedAt: '',
        variables: [],
        importBatches: [],
        revisions: [],
      },
    } as never);
    vi.spyOn(apiClient, 'listDatasetObservationsApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'listAnalysesApi').mockResolvedValue({ items: [] } as never);

    const createSpy = vi.spyOn(apiClient, 'createDatasetApi').mockImplementation(async () => {
      callOrder.push('createDataset');
      return {
        dataset: {
          id: 'ds-new-1',
          labId: 'lab-1',
          datasetCode: 'DS-001',
          title: 'Morfometrik Veri',
          description: null,
          projectId: null,
          projectCode: null,
          experimentId: null,
          experimentCode: null,
          elnEntryId: null,
          datasetType: 'morphometric',
          status: 'draft',
          tags: [],
          currentRevision: 1,
          observationCount: 0,
          variableCount: 0,
          createdAt: '',
          updatedAt: '',
        },
      };
    });
    const saveFieldsSpy = vi
      .spyOn(apiClient, 'saveEntityFieldValuesApi')
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:fail');
        throw new Error('Özel alan servis hatası');
      })
      .mockImplementationOnce(async () => {
        callOrder.push('saveFields:ok');
        return { values: [] };
      });

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(DatasetsSection, {
          activeLab: MOCK_SESSION.activeLab,
        })
      );
    });

    await act(async () => {
      const openBtn = findButtonByText(container, '+ Yeni Veri Seti');
      (getReactProps(openBtn).onClick as () => void)();
    });

    expect(container.textContent).toContain('Veri Kalite Etiketi');

    const codeInput = findInputByPlaceholder(container, 'Veri Seti Kodu');
    const titleInput = findInputByPlaceholder(container, 'Veri Seti Başlığı');
    await act(async () => {
      (getReactProps(codeInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'DS-001' } });
      (getReactProps(titleInput).onChange as (e: { target: { value: string } }) => void)({ target: { value: 'Morfometrik Veri' } });
    });

    const mainForm = findAllByTag(container, 'FORM')[0]!;
    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Zorunlu alan eksik: "Veri Kalite Etiketi"');

    const allInputs = findAllByTag(container, 'INPUT');
    const customInput = allInputs[allInputs.length - 1]!;
    await act(async () => {
      (getReactProps(customInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'QC-PASS' },
      });
    });

    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledWith('dataset', 'ds-new-1', [
      { fieldDefinitionId: 'fd-ds-1', value: 'QC-PASS', unitId: null },
    ]);
    expect(container.textContent).toContain('Veri seti (DS-001) oluşturuldu, ancak özel alan değerleri kaydedilemedi');
    expect(container.textContent).toContain('Özel Alanları Tekrar Kaydet');

    await act(async () => {
      await (getReactProps(mainForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(saveFieldsSpy).toHaveBeenCalledTimes(2);
    expect(callOrder).toEqual(['createDataset', 'saveFields:fail', 'saveFields:ok']);
    expect(container.textContent).not.toContain('Yeni Bilimsel Veri Seti');

    await act(async () => {
      root.unmount();
    });
  });
});

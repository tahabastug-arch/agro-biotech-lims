import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import {
  computeLivePrimerPreview,
  MolecularBiologySection,
} from '../src/components/MolecularBiologySection.js';
import { ResourceReservationsPanel } from '../src/components/ResourceReservationsPanel.js';
import type {
  ActiveLabContext,
  BookableResourceItem,
  MolecularConstructItem,
  MolecularEntityLinkItem,
  MolecularPlasmidItem,
  MolecularPrimerItem,
  ResourceReservationItem,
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
      if (name === 'value') this.value = String(val);
    }
    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name: string): void {
      this.attributes.delete(name);
    }
    get className(): string {
      return this.attributes.get('class') ?? '';
    }
    set className(val: string) {
      this.attributes.set('class', String(val ?? ''));
    }
    focus(): void {}
    blur(): void {}
    click(): void {}
    querySelectorAll(selector: string): FakeElement[] {
      const results: FakeElement[] = [];
      const attrMatch = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
      const walk = (node: FakeNode) => {
        if (node instanceof FakeElement) {
          if (attrMatch) {
            if (node.getAttribute(attrMatch[1]!) === attrMatch[2]) results.push(node);
          } else if (node.tagName === selector.toUpperCase()) {
            results.push(node);
          }
        }
        for (const c of node.childNodes) walk(c);
      };
      walk(this);
      return results;
    }
    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  class FakeDocument extends FakeNode {
    body: FakeElement;
    documentElement: FakeElement;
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
    createElementNS(_ns: string, tag: string): FakeElement {
      return this.createElement(tag);
    }
    createTextNode(text: string): FakeNode {
      const n = new FakeNode(3, '#text');
      n.textContentValue = String(text ?? '');
      n.ownerDocument = this;
      return n;
    }
    createComment(text: string): FakeNode {
      const n = new FakeNode(8, '#comment');
      n.textContentValue = String(text ?? '');
      n.ownerDocument = this;
      return n;
    }
  }

  const fakeDoc = new FakeDocument();
  const fakeWin = {
    document: fakeDoc,
    navigator: { userAgent: 'vitest' },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
    clearTimeout,
    HTMLElement: FakeElement,
    SVGElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLSelectElement: FakeElement,
    HTMLIFrameElement: FakeElement,
    HTMLButtonElement: FakeElement,
    Element: FakeElement,
    Node: FakeNode,
    location: { href: 'http://localhost:5173/' },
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

function getReactProps(el: unknown): Record<string, unknown> {
  const rec = el as Record<string, unknown>;
  const propKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  return propKey ? ((rec[propKey] as Record<string, unknown>) ?? {}) : {};
}

async function clickEl(el: unknown): Promise<void> {
  const props = getReactProps(el);
  const onClick = props.onClick as ((e: unknown) => void) | undefined;
  expect(onClick).toBeTypeOf('function');
  await act(async () => {
    onClick!({ preventDefault: () => {}, stopPropagation: () => {} });
    await Promise.resolve();
  });
}

async function changeVal(el: unknown, value: string): Promise<void> {
  const props = getReactProps(el);
  const onChange = props.onChange as ((e: unknown) => void) | undefined;
  expect(onChange).toBeTypeOf('function');
  (el as { value: string }).value = value;
  await act(async () => {
    onChange!({ target: { value } });
    await Promise.resolve();
  });
}

async function submitForm(formEl: unknown): Promise<void> {
  const props = getReactProps(formEl);
  const onSubmit = props.onSubmit as ((e: unknown) => void) | undefined;
  expect(onSubmit).toBeTypeOf('function');
  await act(async () => {
    onSubmit!({ preventDefault: () => {} });
    await Promise.resolve();
  });
}

describe('Phase 4B Frontend — ResourceReservationsPanel & MolecularBiologySection', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('1. ResourceReservationsPanel lists resources, submits recurring series, and triggers .ics calendar export', async () => {
    const activeLab: ActiveLabContext = {
      id: 'lab-1',
      code: 'GEN-01',
      name: 'Genomics Lab',
      department: 'Biotech',
      role: 'lab_admin',
    };

    const sampleResource: BookableResourceItem = {
      id: 'res-1',
      labId: 'lab-1',
      code: 'LAM-01',
      name: 'Laminer Kabin 1',
      resourceType: 'laminar_hood',
      locationId: null,
      locationName: 'Oda 104',
      equipmentId: null,
      equipmentCode: null,
      equipmentName: null,
      capacity: 2,
      status: 'available',
      bookingNotes: 'UV 15 dk',
      isActive: true,
      createdBy: 'u-1',
      createdByName: 'Prof. Aylin Kaya',
      createdAt: '2026-06-01T08:00:00.000Z',
      updatedAt: '2026-06-01T08:00:00.000Z',
      upcomingReservationCount: 1,
    };

    const sampleReservation: ResourceReservationItem = {
      id: 'rr-1',
      labId: 'lab-1',
      resourceId: 'res-1',
      resourceCode: 'LAM-01',
      resourceName: 'Laminer Kabin 1',
      resourceType: 'laminar_hood',
      seriesId: 'ser-1',
      reservedByUserId: 'u-1',
      reservedByName: 'Prof. Aylin Kaya',
      projectId: null,
      projectCode: null,
      title: 'Haftalık Doku Kültürü',
      purpose: 'Alt kültürleme',
      startsAt: '2026-06-08T09:00:00.000Z',
      endsAt: '2026-06-08T11:00:00.000Z',
      status: 'confirmed',
      notes: null,
      createdAt: '2026-06-01T08:00:00.000Z',
      updatedAt: '2026-06-01T08:00:00.000Z',
    };

    vi.spyOn(apiClient, 'listBookableResourcesApi').mockResolvedValue({ items: [sampleResource] });
    vi.spyOn(apiClient, 'listResourceReservationsApi').mockResolvedValue({
      items: [sampleReservation],
    });
    const recurringSpy = vi
      .spyOn(apiClient, 'createRecurringResourceReservationApi')
      .mockResolvedValue({
        series: {
          id: 'ser-1',
          labId: 'lab-1',
          targetType: 'resource',
          resourceId: 'res-1',
          equipmentId: null,
          title: 'Haftalık Seri',
          purpose: 'Rutin steril çalışma',
          projectId: null,
          recurrenceRule: 'weekly',
          intervalValue: 1,
          daysOfWeek: [1, 3, 5],
          seriesStartDate: '2026-06-01',
          seriesEndDate: null,
          occurrenceCount: 4,
          startTimeLocal: '09:00',
          endTimeLocal: '11:00',
          createdBy: 'u-1',
          createdAt: '2026-06-01T08:00:00.000Z',
        },
        reservations: [sampleReservation],
        createdCount: 4,
        skippedCount: 0,
        skippedConflicts: [],
      });
    const icsSpy = vi
      .spyOn(apiClient, 'downloadReservationsCalendarIcsApi')
      .mockResolvedValue({
        blob: new Blob(['BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'], { type: 'text/calendar' }),
        fileName: 'GEN-01-reservations-lab.ics',
      });
    const downloadSpy = vi
      .spyOn(apiClient, 'triggerBrowserDownload')
      .mockImplementation(() => {});

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        React.createElement(ResourceReservationsPanel, {
          activeLab,
          projects: [],
          locations: [],
          equipmentList: [],
        })
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain('LAM-01');
    expect(container.textContent).toContain('Laminer Kabin 1');

    // Trigger .ics download
    const icsBtn = container.querySelector('[data-testid="resources-export-ics-btn"]');
    await clickEl(icsBtn);
    expect(icsSpy).toHaveBeenCalledWith({ scope: 'lab' });
    expect(downloadSpy).toHaveBeenCalledWith(expect.any(Blob), 'GEN-01-reservations-lab.ics');

    // Select resource & open Recurring Reservation drawer
    const selectBtn = container.querySelector('[data-testid="select-resource-LAM-01"]');
    await clickEl(selectBtn);
    expect(container.textContent).toContain('Haftalık Doku Kültürü');

    const recurringBtn = container.querySelector('[data-testid="resource-recurring-reserve-btn"]');
    await clickEl(recurringBtn);

    const titleInput = container.querySelector('[data-testid="recurring-title-input"]');
    const purposeInput = container.querySelector('[data-testid="recurring-purpose-input"]');
    await changeVal(titleInput, 'Haftalık Seri');
    await changeVal(purposeInput, 'Rutin steril çalışma');

    const form = container.querySelector('[id="recurring-reservation-form"]');
    await submitForm(form);

    expect(recurringSpy).toHaveBeenCalledTimes(1);
    expect(recurringSpy.mock.calls[0]![0]).toMatchObject({
      resourceId: 'res-1',
      title: 'Haftalık Seri',
      purpose: 'Rutin steril çalışma',
      recurrenceRule: 'weekly',
    });

    await act(async () => {
      root.unmount();
    });
  });

  it('2. MolecularBiologySection computes live primer Tm/GC%, parses FASTA plasmids, and links constructs to plant_materials', async () => {
    // Pure unit check on live primer preview helper
    const preview = computeLivePrimerPreview('ATGCATGCATGCATGCATGC');
    expect(preview).toMatchObject({ valid: true, lengthBp: 20, gcPercent: 50 });
    expect(preview!.tmCelsius).toBeCloseTo(50.4, 1);
    expect(computeLivePrimerPreview('ATGZ12')?.valid).toBe(false);

    const samplePrimer: MolecularPrimerItem = {
      id: 'prm-1',
      labId: 'lab-1',
      code: 'PRM-DREB-F',
      name: 'TaDREB2A Forward',
      sequence5To3: 'ATGCATGCATGCATGCATGC',
      orientation: 'forward',
      targetGene: 'TaDREB2A',
      lengthBp: 20,
      gcPercent: 50,
      tmCelsius: 50.4,
      modification5: null,
      modification3: null,
      concentrationUm: 100,
      storageLocationId: null,
      storageLocationName: null,
      inventoryLotId: null,
      inventoryLotNumber: null,
      projectId: null,
      projectCode: null,
      notes: null,
      createdBy: 'u-1',
      createdByName: 'Dr. Aylin Kaya',
      createdAt: '2026-06-01T08:00:00.000Z',
      updatedAt: '2026-06-01T08:00:00.000Z',
    };

    const samplePlasmid: MolecularPlasmidItem = {
      id: 'pl-1',
      labId: 'lab-1',
      code: 'pCAMBIA1301-DREB',
      name: 'Binary Vector',
      backbone: 'pCAMBIA1301',
      vectorType: 'binary_agrobacterium',
      sizeBp: 40,
      resistanceMarkers: ['KanR', 'HygR'],
      promoter: 'CaMV 35S',
      insertName: 'TaDREB2A',
      hostStrain: 'GV3101',
      sequenceText: 'ATGGCTAGCGATCGATCGATCGTAGCTAGCTAGCTAGCTA',
      sequenceFormat: 'fasta',
      sequenceFileId: null,
      isCircular: true,
      projectId: null,
      projectCode: null,
      notes: null,
      createdBy: 'u-1',
      createdByName: 'Dr. Aylin Kaya',
      createdAt: '2026-06-01T08:00:00.000Z',
      updatedAt: '2026-06-01T08:00:00.000Z',
    };

    const sampleConstruct: MolecularConstructItem = {
      id: 'cst-1',
      labId: 'lab-1',
      code: 'CST-DREB-01',
      name: 'DREB2A Overexpression',
      constructType: 'overexpression',
      plasmidId: 'pl-1',
      plasmidCode: 'pCAMBIA1301-DREB',
      plasmidName: 'Binary Vector',
      forwardPrimerId: 'prm-1',
      forwardPrimerCode: 'PRM-DREB-F',
      reversePrimerId: null,
      reversePrimerCode: null,
      targetSpecies: 'Triticum aestivum',
      targetLocus: 'TaDREB2A',
      expectedAmpliconBp: 780,
      verificationStatus: 'sequenced',
      sequenceFileId: null,
      projectId: null,
      projectCode: null,
      notes: null,
      createdBy: 'u-1',
      createdByName: 'Dr. Aylin Kaya',
      createdAt: '2026-06-01T08:00:00.000Z',
      updatedAt: '2026-06-01T08:00:00.000Z',
      linkCount: 0,
    };

    const createdLink: MolecularEntityLinkItem = {
      id: 'lnk-1',
      labId: 'lab-1',
      constructId: 'cst-1',
      targetType: 'plant_material',
      targetId: 'pm-1',
      targetCode: 'PM-WHEAT-T0',
      targetLabel: 'Buğday T0',
      linkRole: 'transformation',
      notes: null,
      createdBy: 'u-1',
      createdByName: 'Dr. Aylin Kaya',
      createdAt: '2026-06-01T08:00:00.000Z',
    };

    vi.spyOn(apiClient, 'listMolecularPrimersApi').mockResolvedValue({ items: [samplePrimer] });
    vi.spyOn(apiClient, 'listMolecularPlasmidsApi').mockResolvedValue({ items: [samplePlasmid] });
    vi.spyOn(apiClient, 'listMolecularConstructsApi').mockResolvedValue({
      items: [sampleConstruct],
    });
    vi.spyOn(apiClient, 'fetchPlantMaterialsApi').mockResolvedValue({
      items: [
        {
          id: 'pm-1',
          labId: 'lab-1',
          materialCode: 'PM-WHEAT-T0',
          name: 'Buğday T0',
          materialType: 'transgenic_line',
          scientificName: 'Triticum aestivum',
          genus: 'Triticum',
          species: 'aestivum',
          subspecies: null,
          cultivarOrLine: null,
          genotype: 'Kızıltan',
          ploidy: '6x',
          geneticSource: null,
          providerInstitutionOrPerson: null,
          acquisitionDate: null,
          labEntryDate: null,
          responsibleResearcherId: 'u-1',
          responsibleResearcherName: 'Dr. Aylin Kaya',
          projectId: null,
          projectCode: null,
          projectTitle: null,
          primarySampleId: null,
          primarySampleCode: null,
          description: null,
          metadata: {},
          status: 'active',
          createdAt: '2026-06-01T08:00:00.000Z',
          updatedAt: '2026-06-01T08:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    } as never);
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({ items: [], total: 0 } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({ items: [], total: 0 } as never);

    const parseSpy = vi
      .spyOn(apiClient, 'parseMolecularPlasmidSequenceApi')
      .mockResolvedValue({
        parsed: {
          format: 'fasta',
          header: 'pTEST_VEC KanR',
          suggestedCode: 'pTEST_VEC',
          suggestedName: 'KanR',
          definition: 'pTEST_VEC KanR',
          accession: null,
          isCircular: true,
          sequence: 'ATGGCTAGCGATCGATCGAT',
          sizeBp: 20,
          gcPercent: 55,
          detectedMarkers: ['KanR'],
        },
      });
    const listLinksSpy = vi
      .spyOn(apiClient, 'listMolecularConstructLinksApi')
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({ items: [createdLink] });
    const createLinkSpy = vi
      .spyOn(apiClient, 'createMolecularConstructLinkApi')
      .mockResolvedValue({ link: createdLink });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        React.createElement(MolecularBiologySection, {
          labId: 'lab-1',
          userRole: 'lab_admin',
          moduleWritable: true,
          projects: [],
        })
      );
      await Promise.resolve();
    });

    // 1. Primer live Tm/GC preview in New Primer drawer
    const newPrimerBtn = container.querySelector('[data-testid="new-primer-btn"]');
    await clickEl(newPrimerBtn);
    const seqInput = container.querySelector('[data-testid="primer-sequence-input"]');
    await changeVal(seqInput, 'ATGCATGCATGCATGCATGC');
    const liveMetrics = container.querySelector('[data-testid="primer-live-metrics"]');
    expect(liveMetrics?.textContent).toContain('20 bp');
    expect(liveMetrics?.textContent).toContain('50.00%');
    expect(liveMetrics?.textContent).toContain('50.40 °C');

    // Close primer drawer & switch to Plasmids tab
    const plasmidsTab = container.querySelector('[data-testid="mol-tab-plasmids"]');
    await clickEl(plasmidsTab);
    expect(container.textContent).toContain('pCAMBIA1301-DREB');
    expect(container.textContent).toContain('KanR');

    // Open New Plasmid drawer & parse FASTA
    const newPlasmidBtn = container.querySelector('[data-testid="new-plasmid-btn"]');
    await clickEl(newPlasmidBtn);
    const rawSeqTextarea = container.querySelector('[data-testid="plasmid-raw-sequence-textarea"]');
    await changeVal(rawSeqTextarea, '>pTEST_VEC KanR\nATGGCTAGCGATCGATCGAT');
    const parseBtn = container.querySelector('[data-testid="parse-plasmid-sequence-btn"]');
    await clickEl(parseBtn);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    const summaryEl = container.querySelector('[data-testid="parsed-sequence-summary"]');
    expect(summaryEl?.textContent).toContain('FASTA');
    expect(summaryEl?.textContent).toContain('20 bp');

    // Switch to Constructs tab & link plant_material
    const constructsTab = container.querySelector('[data-testid="mol-tab-constructs"]');
    await clickEl(constructsTab);
    const selectConstructBtn = container.querySelector('[data-testid="select-construct-CST-DREB-01"]');
    await clickEl(selectConstructBtn);
    expect(listLinksSpy).toHaveBeenCalledWith('cst-1');

    const targetSelect = container.querySelector('[data-testid="link-target-id-select"]');
    await changeVal(targetSelect, 'pm-1');
    const linkForm = container.querySelector('[data-testid="construct-link-form"]');
    await submitForm(linkForm);
    expect(createLinkSpy).toHaveBeenCalledWith('cst-1', {
      targetType: 'plant_material',
      targetId: 'pm-1',
      linkRole: 'transformation',
      notes: null,
    });
    expect(container.textContent).toContain('PM-WHEAT-T0');

    await act(async () => {
      root.unmount();
    });
  });
});

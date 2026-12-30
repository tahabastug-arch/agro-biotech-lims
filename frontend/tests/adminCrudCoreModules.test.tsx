import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { ActivitiesSection } from '../src/components/ActivitiesSection.js';
import { ElnSection } from '../src/components/ElnSection.js';
import { ExperimentManagementSection } from '../src/components/ExperimentManagementSection.js';
import { ProjectsSection } from '../src/components/ProjectsSection.js';
import { SampleManagementSection } from '../src/components/SampleManagementSection.js';
import { AdminDeleteConfirmDrawer } from '../src/components/ui/AdminDeleteConfirmDrawer.js';
import { WorkflowsSection } from '../src/components/WorkflowsSection.js';
import type {
  ActiveLabContext,
  AuthSessionPayload,
  ElnEntryDetailItem,
  ExperimentSummaryItem,
  LaboratoryActivityItem,
  ProjectSummaryItem,
  ResearchWorkflowItem,
  SampleItem,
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

function makeSession(lab: ActiveLabContext): AuthSessionPayload {
  return {
    csrfToken: 'csrf-1',
    user: {
      id: 'u-1',
      email: 'admin@lab.test',
      fullName: 'Lab Admin',
      title: 'Dr.',
      isPlatformAdmin: false,
    },
    activeLab: lab,
    availableLabs: [lab],
  };
}

const sampleProject: ProjectSummaryItem = {
  id: 'prj-1',
  labId: 'lab-1',
  labCode: 'BIO-01',
  labName: 'Merkez Biyoteknoloji Lab',
  code: 'PRJ-WHEAT-01',
  title: 'Buğday Kuraklık Toleransı',
  summary: 'Test özeti',
  cropSpecies: 'Triticum aestivum',
  researchArea: 'Genetik',
  status: 'archived',
  accessLevel: 'lab_members',
  startDate: '2026-01-01',
  targetEndDate: '2026-12-31',
  leadResearcher: { id: 'u-1', fullName: 'Lab Admin', title: 'Dr.' },
  myProjectRole: 'project_lead',
  updatedAt: '2026-04-01T10:00:00Z',
};

const sampleExperiment: ExperimentSummaryItem = {
  id: 'exp-1',
  labId: 'lab-1',
  experimentCode: 'EXP-2026-01',
  title: 'Tuz Stresi Deneyi',
  objective: null,
  description: null,
  experimentType: 'greenhouse_trial',
  designType: 'rcbd',
  designConfig: {},
  organismSpecies: 'Triticum aestivum',
  genotypeCultivar: null,
  experimentalMaterial: null,
  experimentalUnit: null,
  treatmentSummary: null,
  plannedReplicatesPerGroup: 3,
  startDate: '2026-01-10',
  endDate: null,
  status: 'archived',
  notes: null,
  metadata: {},
  project: { id: 'prj-1', code: 'PRJ-WHEAT-01', title: 'Buğday Kuraklık Toleransı' },
  leadResearcher: { id: 'u-1', fullName: 'Lab Admin', title: 'Dr.' },
  createdBy: { id: 'u-1', fullName: 'Lab Admin' },
  groupCount: 2,
  replicateCount: 6,
  linkedSampleCount: 0,
  archivedAt: '2026-04-02T10:00:00Z',
  createdAt: '2026-01-10T10:00:00Z',
  updatedAt: '2026-04-02T10:00:00Z',
};

const sampleRecord: SampleItem = {
  id: 'smp-1',
  labId: 'lab-1',
  sampleCode: 'SMP-2026-01',
  name: 'Yaprak Örneği 1',
  sampleType: 'plant_tissue',
  source: null,
  organismSpecies: 'Triticum aestivum',
  genotypeCultivar: null,
  materialType: null,
  collectionDate: '2026-02-01',
  status: 'archived',
  storageCondition: '-80C',
  storageLocation: 'Freezer A',
  quantity: 10,
  unitId: null,
  unitCode: 'mg',
  unitSymbol: 'mg',
  description: null,
  notes: null,
  metadata: {},
  project: { id: 'prj-1', code: 'PRJ-WHEAT-01', title: 'Buğday Kuraklık Toleransı' },
  responsibleResearcher: { id: 'u-1', fullName: 'Lab Admin', title: 'Dr.' },
  createdBy: { id: 'u-1', fullName: 'Lab Admin' },
  archivedAt: '2026-04-02T10:00:00Z',
  createdAt: '2026-02-01T10:00:00Z',
  updatedAt: '2026-04-02T10:00:00Z',
  linkedExperiments: [],
  linkedElnEntries: [],
};

const sampleElnDetail: ElnEntryDetailItem = {
  id: 'eln-1',
  labId: 'lab-1',
  entryCode: 'ELN-2026-01',
  title: 'RNA İzolasyonu Kaydı',
  entryType: 'observation',
  content: 'Detaylı gözlem notları',
  recordedAt: '2026-03-01T10:00:00Z',
  status: 'finalized',
  experimentId: 'exp-1',
  experimentCode: 'EXP-2026-01',
  experimentTitle: 'Tuz Stresi Deneyi',
  projectId: 'prj-1',
  projectCode: 'PRJ-WHEAT-01',
  projectTitle: 'Buğday Kuraklık Toleransı',
  protocolId: null,
  protocolCode: null,
  protocolTitle: null,
  protocolVersionId: null,
  protocolVersionNumber: null,
  materialsAndEquipment: null,
  observationsAndResults: null,
  measurements: [],
  tags: [],
  isCorrection: false,
  correctsEntryId: null,
  correctsEntryCode: null,
  correctionReason: null,
  createdByUserId: 'u-1',
  createdByName: 'Lab Admin',
  finalizedAt: '2026-03-02T10:00:00Z',
  finalizedByUserId: 'u-1',
  finalizedByName: 'Lab Admin',
  archivedAt: null,
  archivedByUserId: null,
  archiveReason: null,
  createdAt: '2026-03-01T10:00:00Z',
  updatedAt: '2026-03-02T10:00:00Z',
  linkedSamples: [],
  corrections: [],
};

const sampleWorkflow: ResearchWorkflowItem = {
  id: 'wf-1',
  labId: 'lab-1',
  projectId: 'prj-1',
  projectCode: 'PRJ-WHEAT-01',
  projectTitle: 'Buğday Kuraklık Toleransı',
  workflowCode: 'WF-2026-01',
  title: 'Mısır İn Vitro İş Akışı',
  description: 'Açıklama',
  templateKey: 'custom',
  status: 'completed',
  enforceStageOrder: true,
  leadUserId: 'u-1',
  leadUserName: 'Lab Admin',
  createdByUserId: 'u-1',
  startedAt: '2026-01-15T10:00:00Z',
  targetEndDate: '2026-06-01',
  completedAt: '2026-04-01T10:00:00Z',
  notes: null,
  version: 1,
  totalStages: 1,
  completedStages: 1,
  createdAt: '2026-01-15T10:00:00Z',
  updatedAt: '2026-04-01T10:00:00Z',
};

const sampleActivity: LaboratoryActivityItem = {
  id: 'act-1',
  labId: 'lab-1',
  projectId: 'prj-1',
  projectCode: 'PRJ-WHEAT-01',
  projectTitle: 'Buğday Kuraklık Toleransı',
  activityCode: 'ACT-2026-01',
  title: 'Doku Kültürü Hazırlığı',
  description: null,
  activityType: 'laboratory_work',
  disciplineKey: null,
  accessLevel: 'lab',
  status: 'archived',
  responsibleUserId: 'u-1',
  responsibleUserName: 'Lab Admin',
  createdByUserId: 'u-1',
  startDate: null,
  endDate: null,
  archivedAt: '2026-04-01T10:00:00Z',
  createdAt: '2026-01-15T10:00:00Z',
  updatedAt: '2026-04-01T10:00:00Z',
  canEdit: false,
  canManageAccess: true,
  canManageMembers: true,
};

describe('Core 6 Modules Admin CRUD UI (Projects, Experiments, ELN, Samples, Workflows, Activities)', () => {
  let restoreDom: (() => void) | null = null;
  let container: HTMLElement;

  beforeEach(() => {
    restoreDom = installDomShim();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (restoreDom) {
      restoreDom();
      restoreDom = null;
    }
  });

  it('AdminDeleteConfirmDrawer handles 409 dependencies with Archive Instead & Force Delete, and blocks force when signed', async () => {
    const onDelete = vi
      .fn()
      .mockRejectedValueOnce(
        new apiClient.ApiClientError(409, 'HAS_DEPENDENCIES', 'Bağlı kayıtlar var.', {
          totalDependencies: 3,
          dependencies: { experiments: 2, samples: 1 },
          canForceDelete: true,
          canArchive: true,
        })
      )
      .mockResolvedValueOnce(undefined);
    const onArchive = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(AdminDeleteConfirmDrawer, {
          open: true,
          onClose,
          itemLabel: 'PRJ-01 — Test',
          testIdPrefix: 'test',
          onConfirmDelete: onDelete,
          onArchiveInstead: onArchive,
        })
      );
    });

    await act(async () => {
      clickReact(getByTestId(container, 'test-delete-confirm-btn'));
    });

    expect(onDelete).toHaveBeenCalledWith(false);
    expect(getByTestId(container, 'test-delete-conflict-banner')).toBeTruthy();
    expect(getByTestId(container, 'test-archive-instead-btn')).toBeTruthy();
    expect(getByTestId(container, 'test-force-delete-btn')).toBeTruthy();

    await act(async () => {
      clickReact(getByTestId(container, 'test-force-delete-btn'));
    });

    expect(onDelete).toHaveBeenCalledWith(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Signed/protected conflict hides force delete button
    const onSignedDelete = vi.fn().mockRejectedValueOnce(
      new apiClient.ApiClientError(409, 'ELN_ENTRY_SIGNED_IMMUTABLE', 'E-imzalı kayıt silinemez.', {
        signed: true,
        canForceDelete: false,
        canArchive: true,
      })
    );
    await act(async () => {
      root.render(
        React.createElement(AdminDeleteConfirmDrawer, {
          open: true,
          onClose: vi.fn(),
          itemLabel: 'ELN-01 — Signed',
          testIdPrefix: 'signed',
          onConfirmDelete: onSignedDelete,
          onArchiveInstead: onArchive,
        })
      );
    });

    await act(async () => {
      clickReact(getByTestId(container, 'signed-delete-confirm-btn'));
    });

    expect(getByTestId(container, 'signed-delete-conflict-banner')).toBeTruthy();
    expect(getByTestId(container, 'signed-force-delete-btn')).toBeUndefined();
    expect(getByTestId(container, 'signed-archive-instead-btn')).toBeTruthy();

    await act(async () => {
      root.unmount();
    });
  });

  it('ProjectsSection shows Edit, Unarchive, and Delete for lab_admin and hides Delete for researcher', async () => {
    const deleteSpy = vi.spyOn(apiClient, 'deleteProjectApi').mockResolvedValue({
      deletedId: 'prj-1',
      code: 'PRJ-WHEAT-01',
      cleanedDependencies: {},
    });
    const onProjectSaved = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(ProjectsSection, {
          session: makeSession(adminLab),
          projects: [sampleProject],
          loadingProjects: false,
          errorMessage: null,
          statusFilter: '',
          searchText: '',
          activeLabDisciplines: [],
          onStatusFilterChange: vi.fn(),
          onSearchTextChange: vi.fn(),
          onToggleDisciplines: vi.fn(),
          onViewProjectExperiments: vi.fn(),
          onViewProjectSamples: vi.fn(),
          onProjectSaved,
        })
      );
    });

    expect(getByTestId(container, 'project-edit-btn-prj-1')).toBeTruthy();
    expect(getByTestId(container, 'project-unarchive-btn-prj-1')).toBeTruthy();
    expect(getByTestId(container, 'project-delete-btn-prj-1')).toBeTruthy();

    await act(async () => {
      clickReact(getByTestId(container, 'project-delete-btn-prj-1'));
    });
    await act(async () => {
      clickReact(getByTestId(container, 'project-delete-confirm-btn'));
    });
    expect(deleteSpy).toHaveBeenCalledWith('prj-1', { force: false });

    // Non-admin hides delete & unarchive
    await act(async () => {
      root.render(
        React.createElement(ProjectsSection, {
          session: makeSession(researcherLab),
          projects: [sampleProject],
          loadingProjects: false,
          errorMessage: null,
          statusFilter: '',
          searchText: '',
          activeLabDisciplines: [],
          onStatusFilterChange: vi.fn(),
          onSearchTextChange: vi.fn(),
          onToggleDisciplines: vi.fn(),
          onViewProjectExperiments: vi.fn(),
          onViewProjectSamples: vi.fn(),
          onProjectSaved,
        })
      );
    });

    expect(getByTestId(container, 'project-delete-btn-prj-1')).toBeUndefined();
    expect(getByTestId(container, 'project-unarchive-btn-prj-1')).toBeUndefined();

    await act(async () => {
      root.unmount();
    });
  });

  it('ExperimentManagementSection & SampleManagementSection show Unarchive and Delete only for lab_admin', async () => {
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      lab: adminLab,
      items: [sampleExperiment],
      pagination: { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      lab: adminLab,
      items: [sampleRecord],
      pagination: { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 },
      labMembers: [],
    });

    const root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(ExperimentManagementSection, {
          session: makeSession(adminLab),
          projects: [sampleProject],
        })
      );
    });

    expect(getByTestId(container, 'experiment-unarchive-btn-exp-1')).toBeTruthy();
    expect(getByTestId(container, 'experiment-delete-btn-exp-1')).toBeTruthy();

    await act(async () => {
      root.render(
        React.createElement(SampleManagementSection, {
          session: makeSession(adminLab),
          projects: [sampleProject],
        })
      );
    });

    expect(getByTestId(container, 'sample-unarchive-btn-smp-1')).toBeTruthy();
    expect(getByTestId(container, 'sample-delete-btn-smp-1')).toBeTruthy();

    await act(async () => {
      root.render(
        React.createElement(SampleManagementSection, {
          session: makeSession(researcherLab),
          projects: [sampleProject],
        })
      );
    });

    expect(getByTestId(container, 'sample-delete-btn-smp-1')).toBeUndefined();
    expect(getByTestId(container, 'sample-unarchive-btn-smp-1')).toBeUndefined();

    await act(async () => {
      root.unmount();
    });
  });

  it('ElnSection, WorkflowsSection, and ActivitiesSection expose admin Edit, Reopen, and Delete actions', async () => {
    vi.spyOn(apiClient, 'fetchElnEntries').mockResolvedValue({
      lab: adminLab,
      items: [sampleElnDetail],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      labMembers: [],
    } as never);
    vi.spyOn(apiClient, 'fetchElnEntryById').mockResolvedValue({ entry: sampleElnDetail });
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({
      lab: adminLab,
      items: [sampleExperiment],
      pagination: { page: 1, pageSize: 10, totalCount: 1, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 10, totalCount: 0, totalPages: 1 },
      labMembers: [],
    });
    vi.spyOn(apiClient, 'fetchProtocols').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    });
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 10, totalCount: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listAnalysesApi').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 10, totalCount: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listStockMovementsApi').mockResolvedValue({
      lab: adminLab,
      items: [],
      pagination: { page: 1, pageSize: 10, totalCount: 0, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'listEquipmentUsageLogsApi').mockResolvedValue({
      items: [],
    } as never);

    const root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(ElnSection, {
          activeLab: adminLab,
          initialEntryId: 'eln-1',
        })
      );
    });

    expect(getByTestId(container, 'eln-reopen-btn')).toBeTruthy();
    expect(getByTestId(container, 'eln-delete-btn')).toBeTruthy();

    // WorkflowsSection
    vi.spyOn(apiClient, 'fetchWorkflowsApi').mockResolvedValue({ workflows: [sampleWorkflow] });
    vi.spyOn(apiClient, 'fetchWorkflowDetailApi').mockResolvedValue({
      workflow: sampleWorkflow,
      stages: [],
      links: [],
      history: [],
    });
    vi.spyOn(apiClient, 'fetchExperimentObservationsApi').mockResolvedValue({ observations: [] });
    vi.spyOn(apiClient, 'fetchScientificReportsApi').mockResolvedValue({ reports: [] });

    await act(async () => {
      root.render(
        React.createElement(WorkflowsSection, {
          projects: [sampleProject],
          canMutate: true,
          isAdmin: true,
        })
      );
    });

    expect(getByTestId(container, 'workflow-edit-btn')).toBeTruthy();
    expect(getByTestId(container, 'workflow-reopen-btn')).toBeTruthy();
    expect(getByTestId(container, 'workflow-delete-btn')).toBeTruthy();

    // ActivitiesSection
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({ activities: [sampleActivity] });
    vi.spyOn(apiClient, 'fetchActivityMembersApi').mockResolvedValue({
      activityId: 'act-1',
      members: [],
      availableLabMembers: [],
      canManageMembers: true,
    });

    await act(async () => {
      root.render(
        React.createElement(ActivitiesSection, {
          projects: [sampleProject],
          activeLabDisciplines: [],
          canCreate: true,
          isAdmin: true,
        })
      );
    });

    expect(getByTestId(container, 'activity-reopen-btn')).toBeTruthy();
    expect(getByTestId(container, 'activity-delete-btn')).toBeTruthy();

    await act(async () => {
      root.unmount();
    });
  });
});

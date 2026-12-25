import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { ActivitiesSection } from '../src/components/ActivitiesSection.js';
import { DashboardView } from '../src/components/DashboardView.js';
import type {
  AssignedDisciplineItem,
  AuthSessionPayload,
  LabDisciplineItem,
  LabRegistryResponse,
  LaboratoryActivityItem,
  ProjectSummaryItem,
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

    get options(): FakeElement[] {
      return this.childNodes.filter(
        (c): c is FakeElement => c instanceof FakeElement && c.tagName === 'OPTION'
      );
    }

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
            else if (selector === 'input' && child.tagName === 'INPUT') out.push(child);
            else if (selector === 'select' && child.tagName === 'SELECT') out.push(child);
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

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function clickReactButton(button: unknown): void {
  const el = button as Record<string, unknown>;
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (el[propsKey] as { onClick?: (e: unknown) => void }) : undefined;
  props?.onClick?.({ preventDefault: () => {}, stopPropagation: () => {}, target: el, currentTarget: el });
}

function toggleReactCheckbox(input: unknown, nextChecked: boolean): void {
  const el = input as { checked: boolean } & Record<string, unknown>;
  el.checked = nextChecked;
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (el[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
  props?.onChange?.({ target: el, currentTarget: el, preventDefault: () => {}, stopPropagation: () => {} });
}

const LAB_DISCIPLINES: LabDisciplineItem[] = [
  {
    disciplineKey: 'plant_biotech',
    displayName: 'Plant Biotechnology',
    description: 'Plant biotech',
    isActiveInLab: true,
    activatedAt: '2026-01-01T00:00:00Z',
  },
  {
    disciplineKey: 'analytical_chemistry',
    displayName: 'Analytical Chemistry',
    description: 'Analytical chem',
    isActiveInLab: true,
    activatedAt: '2026-01-01T00:00:00Z',
  },
  {
    disciplineKey: 'microbiology',
    displayName: 'Microbiology',
    description: 'Inactive in lab',
    isActiveInLab: false,
    activatedAt: null,
  },
];

const PROJECTS: ProjectSummaryItem[] = [
  {
    id: 'proj-1',
    code: 'PRJ-001',
    title: 'Buğday Projesi',
    researchArea: 'Plant Biotech',
    status: 'active',
    leadResearcher: { id: 'u1', fullName: 'Dr. Lead', email: 'lead@lab.test' },
    sampleCount: 1,
    experimentCount: 1,
    createdAt: '2026-01-01T00:00:00Z',
  } as unknown as ProjectSummaryItem,
];

const PROJECT_ACTIVITY: LaboratoryActivityItem = {
  id: 'act-proj-1',
  labId: 'lab-1',
  projectId: 'proj-1',
  projectCode: 'PRJ-001',
  projectTitle: 'Buğday Projesi',
  activityCode: 'ACT-001',
  title: 'LC-MS Analiz Aktivitesi',
  description: 'Proje içi kimya aktivitesi',
  activityType: 'laboratory_work',
  disciplineKey: 'plant_biotech',
  accessLevel: 'lab',
  status: 'active',
  responsibleUserId: 'u1',
  responsibleUserName: 'Dr. Lead',
  canManageDisciplines: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const STANDALONE_ACTIVITY: LaboratoryActivityItem = {
  id: 'act-standalone-1',
  labId: 'lab-1',
  projectId: null,
  projectCode: null,
  projectTitle: null,
  activityCode: 'ACT-STD-1',
  title: 'Projesiz Kalite Kalibrasyonu',
  description: 'Bağımsız laboratuvar aktivitesi',
  activityType: 'qc_calibration',
  disciplineKey: null,
  accessLevel: 'lab',
  status: 'planned',
  responsibleUserId: 'u1',
  responsibleUserName: 'Dr. Lead',
  canManageDisciplines: true,
  createdAt: '2026-01-02T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

describe('Y21.7.2 ActivitiesSection & DashboardView activity discipline integration', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDomShim();
    vi.spyOn(apiClient, 'fetchActivityMembersApi').mockResolvedValue({
      activityId: 'act-proj-1',
      canManageMembers: true,
      activeLeadCount: 1,
      members: [],
      availableLabMembers: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('1-4 & 7. Aktivite detayinda disiplin paneli gorunur, yuklenir, coklu/birincil disiplin degistirilir ve pasif disiplin gizlenir', async () => {
    const initial: AssignedDisciplineItem[] = [
      {
        disciplineKey: 'plant_biotech',
        displayName: 'Plant Biotechnology',
        isPrimary: true,
        assignedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const withChem: AssignedDisciplineItem[] = [
      ...initial,
      {
        disciplineKey: 'analytical_chemistry',
        displayName: 'Analytical Chemistry',
        isPrimary: false,
        assignedAt: '2026-01-02T00:00:00Z',
      },
    ];
    const chemPrimary: AssignedDisciplineItem[] = [
      { ...initial[0], isPrimary: false },
      { ...withChem[1], isPrimary: true },
    ];

    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 1,
      activities: [PROJECT_ACTIVITY],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      primaryDisciplineKey: 'plant_biotech',
      disciplines: initial,
    });
    const manageSpy = vi
      .spyOn(apiClient, 'manageActivityDisciplineApi')
      .mockResolvedValueOnce({
        activityId: PROJECT_ACTIVITY.id,
        primaryDisciplineKey: 'plant_biotech',
        disciplines: withChem,
      })
      .mockResolvedValueOnce({
        activityId: PROJECT_ACTIVITY.id,
        primaryDisciplineKey: 'analytical_chemistry',
        disciplines: chemPrimary,
      });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={true}
        />
      );
    });

    expect(container.textContent).toContain('Aktivite Disiplinleri — LC-MS Analiz Aktivitesi');
    expect(container.textContent).not.toContain('Microbiology');

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    expect(inputs[0].checked).toBe(true);
    expect(inputs[1].checked).toBe(false);

    await act(async () => {
      toggleReactCheckbox(inputs[1], true);
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    const anaYapBtn = buttons.find((b) => b.textContent === 'Ana Yap');
    expect(anaYapBtn).toBeTruthy();

    await act(async () => {
      clickReactButton(anaYapBtn);
    });

    expect(manageSpy).toHaveBeenNthCalledWith(2, PROJECT_ACTIVITY.id, {
      action: 'set_primary',
      disciplineKey: 'analytical_chemistry',
      isPrimary: true,
    });
    expect(container.textContent).toContain('analytical_chemistry');

    await act(async () => {
      root.unmount();
    });
  });

  it('5-6. Projesiz aktivitede calisir ve proje disiplininden bagimsiz disiplin atanabilir', async () => {
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 2,
      activities: [PROJECT_ACTIVITY, STANDALONE_ACTIVITY],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: STANDALONE_ACTIVITY.id,
      primaryDisciplineKey: null,
      disciplines: [],
    });
    const manageSpy = vi.spyOn(apiClient, 'manageActivityDisciplineApi').mockResolvedValue({
      activityId: STANDALONE_ACTIVITY.id,
      primaryDisciplineKey: 'analytical_chemistry',
      disciplines: [
        {
          disciplineKey: 'analytical_chemistry',
          displayName: 'Analytical Chemistry',
          isPrimary: true,
          assignedAt: '2026-01-03T00:00:00Z',
        },
      ],
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={true}
        />
      );
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    const selectStandaloneBtn = buttons.find((b) => b.textContent === 'Detay ve Disiplinler');
    expect(selectStandaloneBtn).toBeTruthy();

    await act(async () => {
      clickReactButton(selectStandaloneBtn);
    });

    expect(container.textContent).toContain('Aktivite Disiplinleri — Projesiz Kalite Kalibrasyonu');
    expect(container.textContent).toContain('Projesiz (Laboratuvara Özel)');

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    await act(async () => {
      toggleReactCheckbox(inputs[1], true);
    });

    expect(manageSpy).toHaveBeenCalledWith(STANDALONE_ACTIVITY.id, {
      action: 'add',
      disciplineKey: 'analytical_chemistry',
      isPrimary: true,
    });

    await act(async () => {
      root.unmount();
    });
  });

  it('8-9. Yetkisiz kullanici degisiklik yapamaz ve API hatasinda secimler korunur', async () => {
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 1,
      activities: [{ ...PROJECT_ACTIVITY, canManageDisciplines: false }],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      primaryDisciplineKey: 'plant_biotech',
      disciplines: [
        {
          disciplineKey: 'plant_biotech',
          displayName: 'Plant Biotechnology',
          isPrimary: true,
          assignedAt: '2026-01-01T00:00:00Z',
        },
      ],
    });

    const roContainer = document.createElement('div');
    const roRoot = createRoot(roContainer);
    await act(async () => {
      roRoot.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={false}
        />
      );
    });
    const roInputs = (roContainer as unknown as { querySelectorAll: (s: string) => Array<{ disabled: boolean }> }).querySelectorAll('input');
    expect(roInputs.every((i) => i.disabled)).toBe(true);
    await act(async () => {
      roRoot.unmount();
    });

    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 1,
      activities: [PROJECT_ACTIVITY],
    });
    vi.spyOn(apiClient, 'manageActivityDisciplineApi').mockRejectedValue(
      new Error('403 Forbidden: Yetki yok')
    );

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={true}
        />
      );
    });

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    await act(async () => {
      toggleReactCheckbox(inputs[1], true);
    });

    expect(container.textContent).toContain('403 Forbidden: Yetki yok');
    expect(inputs[0].checked).toBe(true);
    expect(inputs[1].checked).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it('10. Hizli aktivite gecislerinde eski API yaniti yeni durumu bozmaz', async () => {
    const req1 = deferred<{ activityId: string; primaryDisciplineKey: string | null; disciplines: AssignedDisciplineItem[] }>();
    const req2 = deferred<{ activityId: string; primaryDisciplineKey: string | null; disciplines: AssignedDisciplineItem[] }>();

    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 2,
      activities: [PROJECT_ACTIVITY, STANDALONE_ACTIVITY],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi')
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={true}
        />
      );
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    const switchBtn = buttons.find((b) => b.textContent === 'Detay ve Disiplinler');
    await act(async () => {
      clickReactButton(switchBtn);
    });

    await act(async () => {
      req2.resolve({
        activityId: STANDALONE_ACTIVITY.id,
        primaryDisciplineKey: 'analytical_chemistry',
        disciplines: [
          {
            disciplineKey: 'analytical_chemistry',
            displayName: 'Analytical Chemistry',
            isPrimary: true,
            assignedAt: '2026-01-02T00:00:00Z',
          },
        ],
      });
    });

    await act(async () => {
      req1.resolve({
        activityId: PROJECT_ACTIVITY.id,
        primaryDisciplineKey: 'plant_biotech',
        disciplines: [
          {
            disciplineKey: 'plant_biotech',
            displayName: 'Plant Biotechnology',
            isPrimary: true,
            assignedAt: '2026-01-01T00:00:00Z',
          },
        ],
      });
    });

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    expect(inputs[0].checked).toBe(false);
    expect(inputs[1].checked).toBe(true);

    await act(async () => {
      root.unmount();
    });
  });

  it('DashboardView icinden Laboratuvar Aktiviteleri sekmesine gecilip aktivite disiplin paneli acilir', async () => {
    const session: AuthSessionPayload = {
      user: { id: 'u1', email: 'admin@lab.test', fullName: 'Admin User' },
      activeLab: {
        id: 'lab-1',
        code: 'LAB1',
        name: 'Multi-Discipline Lab',
        department: 'Biotech',
        role: 'lab_admin',
      },
      memberships: [
        { labId: 'lab-1', labCode: 'LAB1', labName: 'Multi-Discipline Lab', role: 'lab_admin' },
      ],
    };
    const registry: LabRegistryResponse = {
      labId: 'lab-1',
      disciplines: LAB_DISCIPLINES,
      modules: [
        {
          moduleKey: 'core_projects',
          displayName: 'Araştırma Projeleri',
          description: '',
          category: 'core',
          lifecycleStatus: 'enabled',
          isCore: true,
          requiredDisciplineKey: null,
          defaultTabOrder: 10,
          canEnable: true,
          canDisable: false,
          enabledAt: null,
          disabledAt: null,
          disabledReason: null,
          dependencies: [],
        },
      ],
    };

    vi.spyOn(apiClient, 'fetchLabRegistryApi').mockResolvedValue(registry);
    vi.spyOn(apiClient, 'fetchAdminCapabilitiesApi').mockResolvedValue({
      labId: 'lab-1',
      role: 'lab_admin',
      capabilities: {
        canAccessAdminPanel: true,
        canManageUsers: true,
        canViewAuditLogs: true,
        canManageModules: true,
      },
    } as Awaited<ReturnType<typeof apiClient.fetchAdminCapabilitiesApi>>);
    vi.spyOn(apiClient, 'fetchProjects').mockResolvedValue({
      projects: PROJECTS,
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchProjects>>);
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 1,
      activities: [STANDALONE_ACTIVITY],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: STANDALONE_ACTIVITY.id,
      primaryDisciplineKey: null,
      disciplines: [],
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DashboardView session={session} onSwitchLab={async () => {}} onLogout={async () => {}} />
      );
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    const activitiesTab = buttons.find((b) => b.textContent.includes('Laboratuvar Aktiviteleri'));
    expect(activitiesTab).toBeTruthy();

    await act(async () => {
      clickReactButton(activitiesTab);
    });

    expect(container.textContent).toContain('Aktivite Disiplinleri — Projesiz Kalite Kalibrasyonu');

    await act(async () => {
      root.unmount();
    });
  });
});

describe('Y21.8 ActivitiesSection lifecycle editing & membership management', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('Yetkili kullanici aktiviteyi duzenler; API hatasinda form verisi korunur', async () => {
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 1,
      activities: [{ ...PROJECT_ACTIVITY, canEdit: true, canManageAccess: true }],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      primaryDisciplineKey: 'plant_biotech',
      disciplines: [],
    });
    vi.spyOn(apiClient, 'fetchActivityMembersApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      canManageMembers: true,
      activeLeadCount: 1,
      members: [
        {
          id: 'mem-1',
          activityId: PROJECT_ACTIVITY.id,
          userId: 'u1',
          fullName: 'Dr. Lead',
          email: 'lead@lab.test',
          role: 'activity_lead',
          labMemberActive: true,
          grantedAt: '2026-01-01T00:00:00Z',
        },
      ],
      availableLabMembers: [
        { userId: 'u1', fullName: 'Dr. Lead', email: 'lead@lab.test', labRole: 'principal_investigator' },
      ],
    });
    const updateSpy = vi
      .spyOn(apiClient, 'updateActivityApi')
      .mockRejectedValueOnce(new Error('403 Forbidden: Yetki hatasi'))
      .mockResolvedValueOnce({
        activity: {
          ...PROJECT_ACTIVITY,
          title: 'Güncel LC-MS Aktivitesi',
          status: 'on_hold',
          canEdit: true,
          canManageAccess: true,
        },
      });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={true}
        />
      );
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    const editBtn = buttons.find((b) => b.textContent === 'Aktiviteyi Düzenle');
    expect(editBtn).toBeTruthy();

    await act(async () => {
      clickReactButton(editBtn);
    });

    // Change title input in edit form
    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ type: string; value: string }> }).querySelectorAll('input');
    const titleInput = inputs.find((i) => i.type === 'text')!;
    await act(async () => {
      titleInput.value = 'Güncel LC-MS Aktivitesi';
      const propsKey = Object.keys(titleInput).find((k) => k.startsWith('__reactProps$'));
      const props = propsKey ? ((titleInput as unknown as Record<string, unknown>)[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
      props?.onChange?.({ target: titleInput, currentTarget: titleInput });
    });

    const form = (container as unknown as { querySelectorAll: (s: string) => Array<Record<string, unknown>> }).querySelectorAll('[data-testid="activity-edit-form"]')[0];
    const formPropsKey = Object.keys(form).find((k) => k.startsWith('__reactProps$'));
    const formProps = formPropsKey ? (form[formPropsKey] as { onSubmit?: (e: unknown) => void }) : undefined;

    // First submit fails -> form stays open and value preserved
    await act(async () => {
      formProps?.onSubmit?.({ preventDefault: () => {} });
    });
    expect(container.textContent).toContain('403 Forbidden: Yetki hatasi');
    expect(titleInput.value).toBe('Güncel LC-MS Aktivitesi');

    // Second submit succeeds
    await act(async () => {
      formProps?.onSubmit?.({ preventDefault: () => {} });
    });
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Güncel LC-MS Aktivitesi');

    await act(async () => {
      root.unmount();
    });
  });

  it('Aktivite uyeleri listelenir, uye eklenir/cikarilir ve son activity_lead korumasi gosterilir', async () => {
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 1,
      activities: [{ ...PROJECT_ACTIVITY, canEdit: true }],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      primaryDisciplineKey: 'plant_biotech',
      disciplines: [],
    });
    vi.spyOn(apiClient, 'fetchActivityMembersApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      canManageMembers: true,
      activeLeadCount: 1,
      members: [
        {
          id: 'mem-1',
          activityId: PROJECT_ACTIVITY.id,
          userId: 'u1',
          fullName: 'Dr. Lead',
          email: 'lead@lab.test',
          role: 'activity_lead',
          labMemberActive: true,
          grantedAt: '2026-01-01T00:00:00Z',
        },
      ],
      availableLabMembers: [
        { userId: 'u2', fullName: 'Analist Ayşe', email: 'ayse@lab.test', labRole: 'analyst' },
      ],
    });
    const grantSpy = vi.spyOn(apiClient, 'grantActivityMemberApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      canManageMembers: true,
      activeLeadCount: 1,
      members: [
        {
          id: 'mem-1',
          activityId: PROJECT_ACTIVITY.id,
          userId: 'u1',
          fullName: 'Dr. Lead',
          email: 'lead@lab.test',
          role: 'activity_lead',
          labMemberActive: true,
          grantedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'mem-2',
          activityId: PROJECT_ACTIVITY.id,
          userId: 'u2',
          fullName: 'Analist Ayşe',
          email: 'ayse@lab.test',
          role: 'contributor',
          labMemberActive: true,
          grantedAt: '2026-01-02T00:00:00Z',
        },
      ],
      availableLabMembers: [
        { userId: 'u2', fullName: 'Analist Ayşe', email: 'ayse@lab.test', labRole: 'analyst' },
      ],
    });
    const revokeSpy = vi.spyOn(apiClient, 'revokeActivityMemberApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      canManageMembers: true,
      activeLeadCount: 1,
      members: [
        {
          id: 'mem-1',
          activityId: PROJECT_ACTIVITY.id,
          userId: 'u1',
          fullName: 'Dr. Lead',
          email: 'lead@lab.test',
          role: 'activity_lead',
          labMemberActive: true,
          grantedAt: '2026-01-01T00:00:00Z',
        },
      ],
      availableLabMembers: [
        { userId: 'u2', fullName: 'Analist Ayşe', email: 'ayse@lab.test', labRole: 'analyst' },
      ],
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={true}
        />
      );
    });

    // Last activity_lead warning & disabled remove button
    expect(container.textContent).toContain('Son aktif activity_lead çıkarılamaz');
    const removeButtons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string; disabled: boolean }> }).querySelectorAll('button').filter((b) => b.textContent === 'Çıkar');
    expect(removeButtons[0].disabled).toBe(true);

    // Add u2
    const addButtons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button').filter((b) => b.textContent === 'Üye Ekle / Güncelle');
    const addForm = (addButtons[0] as unknown as { parentNode: Record<string, unknown> }).parentNode;
    const addFormPropsKey = Object.keys(addForm).find((k) => k.startsWith('__reactProps$'));
    const addFormProps = addFormPropsKey ? (addForm[addFormPropsKey] as { onSubmit?: (e: unknown) => void }) : undefined;

    await act(async () => {
      addFormProps?.onSubmit?.({ preventDefault: () => {} });
    });
    expect(grantSpy).toHaveBeenCalledWith(PROJECT_ACTIVITY.id, {
      userId: 'u2',
      role: 'contributor',
    });
    expect(container.textContent).toContain('Analist Ayşe');

    // Remove u2 (enabled)
    const removeButtonsAfter = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string; disabled: boolean }> }).querySelectorAll('button').filter((b) => b.textContent === 'Çıkar');
    expect(removeButtonsAfter[0].disabled).toBe(true);
    expect(removeButtonsAfter[1].disabled).toBe(false);

    await act(async () => {
      clickReactButton(removeButtonsAfter[1]);
    });
    expect(revokeSpy).toHaveBeenCalledWith(PROJECT_ACTIVITY.id, 'u2');

    await act(async () => {
      root.unmount();
    });
  });

  it('Salt okunur kullanici duzenleme ve uye yonetim kontrollerini goremez', async () => {
    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 1,
      activities: [{ ...PROJECT_ACTIVITY, canEdit: false, canManageDisciplines: false }],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      primaryDisciplineKey: 'plant_biotech',
      disciplines: [],
    });
    vi.spyOn(apiClient, 'fetchActivityMembersApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      canManageMembers: false,
      activeLeadCount: 1,
      members: [
        {
          id: 'mem-1',
          activityId: PROJECT_ACTIVITY.id,
          userId: 'u1',
          fullName: 'Dr. Lead',
          email: 'lead@lab.test',
          role: 'activity_lead',
          labMemberActive: true,
          grantedAt: '2026-01-01T00:00:00Z',
        },
      ],
      availableLabMembers: [],
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={false}
        />
      );
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    expect(buttons.some((b) => b.textContent === 'Aktiviteyi Düzenle')).toBe(false);
    expect(buttons.some((b) => b.textContent === 'Üye Ekle / Güncelle')).toBe(false);
    expect(buttons.some((b) => b.textContent === 'Çıkar')).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it('Hizli aktivite gecisinde eski uyelik API yaniti guncel aktivite uyelerini ezmez', async () => {
    const memReq1 = deferred<import('../src/types/api.js').ActivityMembersResponse>();
    const memReq2 = deferred<import('../src/types/api.js').ActivityMembersResponse>();

    vi.spyOn(apiClient, 'fetchActivitiesApi').mockResolvedValue({
      count: 2,
      activities: [PROJECT_ACTIVITY, STANDALONE_ACTIVITY],
    });
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: PROJECT_ACTIVITY.id,
      primaryDisciplineKey: null,
      disciplines: [],
    });
    vi.spyOn(apiClient, 'fetchActivityMembersApi')
      .mockReturnValueOnce(memReq1.promise)
      .mockReturnValueOnce(memReq2.promise);

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActivitiesSection
          projects={PROJECTS}
          activeLabDisciplines={LAB_DISCIPLINES}
          canCreate={true}
        />
      );
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    const switchBtn = buttons.find((b) => b.textContent === 'Detay ve Disiplinler');
    await act(async () => {
      clickReactButton(switchBtn);
    });

    await act(async () => {
      memReq2.resolve({
        activityId: STANDALONE_ACTIVITY.id,
        canManageMembers: true,
        activeLeadCount: 1,
        members: [
          {
            id: 'mem-std',
            activityId: STANDALONE_ACTIVITY.id,
            userId: 'u2',
            fullName: 'Standalone Lead',
            email: 'std@lab.test',
            role: 'activity_lead',
            labMemberActive: true,
            grantedAt: '2026-01-02T00:00:00Z',
          },
        ],
        availableLabMembers: [],
      });
    });

    await act(async () => {
      memReq1.resolve({
        activityId: PROJECT_ACTIVITY.id,
        canManageMembers: true,
        activeLeadCount: 1,
        members: [
          {
            id: 'mem-old',
            activityId: PROJECT_ACTIVITY.id,
            userId: 'u1',
            fullName: 'Stale Old Member',
            email: 'old@lab.test',
            role: 'activity_lead',
            labMemberActive: true,
            grantedAt: '2026-01-01T00:00:00Z',
          },
        ],
        availableLabMembers: [],
      });
    });

    expect(container.textContent).toContain('Standalone Lead');
    expect(container.textContent).not.toContain('Stale Old Member');

    await act(async () => {
      root.unmount();
    });
  });
});

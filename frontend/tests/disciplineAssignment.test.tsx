import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { DashboardView } from '../src/components/DashboardView.js';
import { DisciplineAssignmentPanel } from '../src/components/DisciplineAssignmentPanel.js';
import type {
  AssignedDisciplineItem,
  AuthSessionPayload,
  LabDisciplineItem,
  LabRegistryResponse,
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
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore(newNode: FakeNode, refNode: FakeNode | null): FakeNode {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) {
        newNode.parentNode.removeChild(newNode);
      }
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

    addEventListener(_type: string, _fn: (e: unknown) => void): void {}
    removeEventListener(_type: string, _fn: (e: unknown) => void): void {}
  }

  class FakeElement extends FakeNode {
    tagName: string;
    attributes = new Map<string, string>();
    style: Record<string, string> = {};
    listeners = new Map<string, Set<(e: unknown) => void>>();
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

    addEventListener(type: string, fn: (e: unknown) => void): void {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(fn);
    }

    removeEventListener(type: string, fn: (e: unknown) => void): void {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event: { type: string; target?: unknown; currentTarget?: unknown; bubbles?: boolean }): boolean {
      const evt = {
        ...event,
        target: event.target ?? this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
      };
      this.listeners.get(event.type)?.forEach((fn) => fn(evt));
      if (event.bubbles && this.parentNode instanceof FakeElement) {
        this.parentNode.dispatchEvent({ ...event, target: evt.target });
      }
      return true;
    }

    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const walk = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            if (selector === 'button' && child.tagName === 'BUTTON') out.push(child);
            else if (selector === 'input' && child.tagName === 'INPUT') out.push(child);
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
  const el = button as {
    __reactProps?: Record<string, unknown>;
    dispatchEvent: (e: { type: string; bubbles?: boolean }) => void;
  } & Record<string, unknown>;
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (el[propsKey] as { onClick?: (e: unknown) => void }) : undefined;
  if (props?.onClick) {
    props.onClick({ preventDefault: () => {}, stopPropagation: () => {}, target: el, currentTarget: el });
    return;
  }
  el.dispatchEvent({ type: 'click', bubbles: true });
}

function toggleReactCheckbox(input: unknown, nextChecked: boolean): void {
  const el = input as {
    checked: boolean;
    dispatchEvent: (e: { type: string; bubbles?: boolean }) => void;
  } & Record<string, unknown>;
  el.checked = nextChecked;
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (el[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
  if (props?.onChange) {
    props.onChange({
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    return;
  }
  el.dispatchEvent({ type: 'click', bubbles: true });
  el.dispatchEvent({ type: 'change', bubbles: true });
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

describe('Y21.7.1 DisciplineAssignmentPanel & DashboardView project integration', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('1-2. Projeye birden fazla disiplin atanabilir ve mevcut proje disiplinleri dogru yuklenir', async () => {
    const initial: AssignedDisciplineItem[] = [
      {
        id: 'pd-1',
        disciplineKey: 'plant_biotech',
        displayName: 'Plant Biotechnology',
        isPrimary: true,
        assignedAt: '2026-01-02T00:00:00Z',
      },
    ];
    const updated: AssignedDisciplineItem[] = [
      ...initial,
      {
        id: 'pd-2',
        disciplineKey: 'analytical_chemistry',
        displayName: 'Analytical Chemistry',
        isPrimary: false,
        assignedAt: '2026-01-03T00:00:00Z',
      },
    ];

    vi.spyOn(apiClient, 'fetchProjectDisciplinesApi').mockResolvedValue({
      projectId: 'proj-1',
      disciplines: initial,
    });
    const manageSpy = vi.spyOn(apiClient, 'manageProjectDisciplineApi').mockResolvedValue({
      projectId: 'proj-1',
      disciplines: updated,
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DisciplineAssignmentPanel
          entityType="project"
          entityId="proj-1"
          entityLabel="Buğday Kuraklık Projesi"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={true}
        />
      );
    });

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    expect(inputs.length).toBe(2);
    expect(inputs[0].checked).toBe(true);
    expect(inputs[1].checked).toBe(false);
    expect(container.textContent).toContain('1 disiplin seçili');

    await act(async () => {
      toggleReactCheckbox(inputs[1], true);
    });

    expect(manageSpy).toHaveBeenCalledWith('proj-1', {
      action: 'add',
      disciplineKey: 'analytical_chemistry',
      isPrimary: false,
    });
    expect(inputs[1].checked).toBe(true);
    expect(container.textContent).toContain('2 disiplin seçili');

    await act(async () => {
      root.unmount();
    });
  });

  it('3-4. Aktiviteye birden fazla disiplin atanabilir ve isPrimary secimi senkron guncellenir', async () => {
    const afterSecondAdd: AssignedDisciplineItem[] = [
      {
        id: 'ad-1',
        disciplineKey: 'plant_biotech',
        displayName: 'Plant Biotechnology',
        isPrimary: true,
        assignedAt: '2026-01-02T00:00:00Z',
      },
      {
        id: 'ad-2',
        disciplineKey: 'analytical_chemistry',
        displayName: 'Analytical Chemistry',
        isPrimary: false,
        assignedAt: '2026-01-03T00:00:00Z',
      },
    ];
    const afterPrimarySwitch: AssignedDisciplineItem[] = [
      { ...afterSecondAdd[0], isPrimary: false },
      { ...afterSecondAdd[1], isPrimary: true },
    ];

    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: 'act-1',
      disciplines: [afterSecondAdd[0]],
    });
    const manageSpy = vi
      .spyOn(apiClient, 'manageActivityDisciplineApi')
      .mockResolvedValueOnce({ activityId: 'act-1', disciplines: afterSecondAdd })
      .mockResolvedValueOnce({ activityId: 'act-1', disciplines: afterPrimarySwitch });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DisciplineAssignmentPanel
          entityType="activity"
          entityId="act-1"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={true}
        />
      );
    });

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    await act(async () => {
      toggleReactCheckbox(inputs[1], true);
    });

    const buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    const setPrimaryBtn = buttons.find((b) => b.textContent === 'Ana Yap');
    expect(setPrimaryBtn).toBeTruthy();

    await act(async () => {
      clickReactButton(setPrimaryBtn);
    });

    expect(manageSpy).toHaveBeenNthCalledWith(2, 'act-1', {
      action: 'set_primary',
      disciplineKey: 'analytical_chemistry',
      isPrimary: true,
    });
    expect(container.textContent).toContain('Ana Disiplin');

    await act(async () => {
      root.unmount();
    });
  });

  it('5-6. Projesiz (standalone) aktiviteye ve proje disiplininden farkli bir disipline atama yapilabilir', async () => {
    vi.spyOn(apiClient, 'fetchActivityDisciplinesApi').mockResolvedValue({
      activityId: 'standalone-act-99',
      disciplines: [],
    });
    const manageSpy = vi.spyOn(apiClient, 'manageActivityDisciplineApi').mockResolvedValue({
      activityId: 'standalone-act-99',
      disciplines: [
        {
          id: 'ad-99',
          disciplineKey: 'analytical_chemistry',
          displayName: 'Analytical Chemistry',
          isPrimary: true,
          assignedAt: '2026-01-04T00:00:00Z',
        },
      ],
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DisciplineAssignmentPanel
          entityType="activity"
          entityId="standalone-act-99"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={true}
        />
      );
    });

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    await act(async () => {
      toggleReactCheckbox(inputs[1], true);
    });

    expect(manageSpy).toHaveBeenCalledWith('standalone-act-99', {
      action: 'add',
      disciplineKey: 'analytical_chemistry',
      isPrimary: true,
    });
    expect(inputs[1].checked).toBe(true);

    await act(async () => {
      root.unmount();
    });
  });

  it('7. Pasif/etkinlestirilmemis disiplinler secilebilir degildir (gizlenir)', async () => {
    vi.spyOn(apiClient, 'fetchProjectDisciplinesApi').mockResolvedValue({
      projectId: 'proj-1',
      disciplines: [],
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DisciplineAssignmentPanel
          entityType="project"
          entityId="proj-1"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={true}
        />
      );
    });

    expect(container.textContent).not.toContain('Microbiology');
    expect(container.textContent).not.toContain('microbiology');

    await act(async () => {
      root.unmount();
    });
  });

  it('8-9. Yetkisiz kullaniciya duzenleme kapali ve API hatasinda hata mesaji ile secimler korunur', async () => {
    const existing: AssignedDisciplineItem[] = [
      {
        id: 'pd-1',
        disciplineKey: 'plant_biotech',
        displayName: 'Plant Biotechnology',
        isPrimary: true,
        assignedAt: '2026-01-02T00:00:00Z',
      },
    ];
    vi.spyOn(apiClient, 'fetchProjectDisciplinesApi').mockResolvedValue({
      projectId: 'proj-1',
      disciplines: existing,
    });
    vi.spyOn(apiClient, 'manageProjectDisciplineApi').mockRejectedValue(
      new Error('403 Forbidden: Yetkiniz yok')
    );

    const readonlyContainer = document.createElement('div');
    const readonlyRoot = createRoot(readonlyContainer);
    await act(async () => {
      readonlyRoot.render(
        <DisciplineAssignmentPanel
          entityType="project"
          entityId="proj-1"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={false}
        />
      );
    });
    const readonlyInputs = (readonlyContainer as unknown as { querySelectorAll: (s: string) => Array<{ disabled: boolean }> }).querySelectorAll('input');
    expect(readonlyInputs.every((inp) => inp.disabled)).toBe(true);
    await act(async () => {
      readonlyRoot.unmount();
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DisciplineAssignmentPanel
          entityType="project"
          entityId="proj-1"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={true}
        />
      );
    });

    const inputs = (container as unknown as { querySelectorAll: (s: string) => Array<{ checked: boolean }> }).querySelectorAll('input');
    await act(async () => {
      toggleReactCheckbox(inputs[1], true);
    });

    expect(container.textContent).toContain('403 Forbidden: Yetkiniz yok');
    expect(inputs[0].checked).toBe(true);
    expect(inputs[1].checked).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it('10. Gecikmeli eski API yaniti guncel secimi ezmez (race-condition guard)', async () => {
    const req1 = deferred<{ projectId: string; disciplines: AssignedDisciplineItem[] }>();
    const req2 = deferred<{ projectId: string; disciplines: AssignedDisciplineItem[] }>();

    vi.spyOn(apiClient, 'fetchProjectDisciplinesApi')
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <DisciplineAssignmentPanel
          entityType="project"
          entityId="proj-1"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={true}
        />
      );
    });

    await act(async () => {
      root.render(
        <DisciplineAssignmentPanel
          entityType="project"
          entityId="proj-2"
          activeLabDisciplines={LAB_DISCIPLINES}
          canEdit={true}
        />
      );
    });

    await act(async () => {
      req2.resolve({
        projectId: 'proj-2',
        disciplines: [
          {
            id: 'pd-2',
            disciplineKey: 'analytical_chemistry',
            displayName: 'Analytical Chemistry',
            isPrimary: true,
            assignedAt: '2026-01-03T00:00:00Z',
          },
        ],
      });
    });

    await act(async () => {
      req1.resolve({
        projectId: 'proj-1',
        disciplines: [
          {
            id: 'pd-1',
            disciplineKey: 'plant_biotech',
            displayName: 'Plant Biotechnology',
            isPrimary: true,
            assignedAt: '2026-01-02T00:00:00Z',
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

  it('DashboardView proje kartinda Disiplinler dugmesi ile DisciplineAssignmentPanel acilir', async () => {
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
      projects: [
        {
          id: 'proj-1',
          code: 'PRJ-001',
          title: 'Çoklu Disiplin Projesi',
          status: 'active',
          leadResearcher: { id: 'u1', fullName: 'Dr. Test', email: 'dr@lab.test' },
          experimentCount: 0,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.fetchProjects>>);
    vi.spyOn(apiClient, 'fetchProjectDisciplinesApi').mockResolvedValue({
      projectId: 'proj-1',
      disciplines: [],
    });

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DashboardView session={session} onSwitchLab={async () => {}} onLogout={async () => {}} />
      );
    });

    let buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
    let discBtn = buttons.find((b) => b.textContent === 'Disiplinler');
    if (!discBtn) {
      const projectsTabBtn = buttons.find((b) => b.textContent.includes('Projeler'));
      if (projectsTabBtn) {
        await act(async () => {
          clickReactButton(projectsTabBtn);
        });
        buttons = (container as unknown as { querySelectorAll: (s: string) => Array<{ textContent: string }> }).querySelectorAll('button');
        discBtn = buttons.find((b) => b.textContent === 'Disiplinler');
      }
    }
    expect(discBtn).toBeTruthy();

    await act(async () => {
      clickReactButton(discBtn);
    });

    expect(container.textContent).toContain('Proje Disiplinleri — Çoklu Disiplin Projesi');

    await act(async () => {
      root.unmount();
    });
  });
});

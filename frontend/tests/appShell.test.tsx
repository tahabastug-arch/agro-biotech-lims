import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { DashboardView } from '../src/components/DashboardView.js';
import { LoginView } from '../src/components/LoginView.js';
import { SIDEBAR_COLLAPSED_STORAGE_KEY } from '../src/components/ui/SidebarNav.js';
import { THEME_STORAGE_KEY } from '../src/hooks/useTheme.js';
import { registerAnalyticalChemistryModule } from '../src/modules/analyticalChemistryModule.js';
import { registerCoreModules } from '../src/modules/coreModules.js';
import { registerPlantMaterialsModule } from '../src/modules/plantMaterialsModule.js';
import type { AuthSessionPayload, LabRegistryResponse } from '../src/types/api.js';

function installMinimalDomShim() {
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

    contains(target: FakeNode | null): boolean {
      let cur: FakeNode | null = target;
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
    value = '';
    checked = false;
    disabled = false;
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

    setAttribute(name: string, value: string): void {
      this.attributes.set(name, String(value));
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }

    removeAttribute(name: string): void {
      this.attributes.delete(name);
    }

    focus(): void {}
    dispatchEvent(): boolean {
      return true;
    }
  }

  class FakeDocument extends FakeNode {
    documentElement = new FakeElement('html');
    body = new FakeElement('body');
    defaultView: unknown = null;
    activeElement: FakeElement | null = null;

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

    createDocumentFragment(): FakeNode {
      const n = new FakeNode(11, '#document-fragment');
      n.ownerDocument = this;
      return n;
    }
  }

  const fakeDoc = new FakeDocument();
  const fakeWin = {
    document: fakeDoc,
    innerWidth: 1440,
    HTMLIFrameElement: FakeElement,
    navigator: { userAgent: 'Macintosh' },
    location: { hash: '' },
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
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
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

  return {
    storage,
    getHtmlAttr: (name: string) => fakeDoc.documentElement.getAttribute(name),
    dispatchWindowEvent: (type: string, event: Record<string, unknown>) => {
      for (const fn of windowListeners.get(type) ?? []) {
        fn(event);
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

function findElements(
  root: unknown,
  predicate: (el: Record<string, unknown>) => boolean
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const walk = (node: Record<string, unknown> | null | undefined) => {
    if (!node) return;
    if (node.nodeType === 1 && predicate(node)) {
      out.push(node);
    }
    const children = (node.childNodes as Array<Record<string, unknown>>) ?? [];
    for (const child of children) {
      walk(child);
    }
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
  props?.onClick?.({
    preventDefault: () => {},
    stopPropagation: () => {},
    target: rec,
    currentTarget: rec,
  });
}

function changeReactValue(el: unknown, value: string): void {
  const rec = el as Record<string, unknown>;
  rec.value = value;
  const propsKey = Object.keys(rec).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (rec[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
  props?.onChange?.({
    target: rec,
    currentTarget: rec,
  });
}

function makeSession(): AuthSessionPayload {
  return {
    user: {
      id: 'user-1',
      email: 'aylin.kaya@agrobiotech.local',
      fullName: 'Prof. Dr. Aylin Kaya',
      isPlatformAdmin: false,
    },
    activeLab: {
      id: 'lab-genomics-01',
      code: 'GEN-01',
      name: 'Genomik Araştırma Laboratuvarı',
      department: 'Biyoteknoloji',
      role: 'lab_admin',
    },
    memberships: [
      {
        labId: 'lab-genomics-01',
        labCode: 'GEN-01',
        labName: 'Genomik Araştırma Laboratuvarı',
        department: 'Biyoteknoloji',
        role: 'lab_admin',
        isPrimary: true,
      },
      {
        labId: 'lab-phyto-02',
        labCode: 'PHY-02',
        labName: 'Fitopatoloji Laboratuvarı',
        department: 'Bitki Koruma',
        role: 'principal_investigator',
        isPrimary: false,
      },
    ],
  };
}

function makeFullRegistry(labId: string): LabRegistryResponse {
  const coreKeys = [
    'core_projects',
    'core_samples',
    'core_experiments',
    'core_eln',
    'core_datasets',
    'core_analyses',
    'core_quality',
    'core_ops',
  ];
  return {
    labId,
    canManageModules: true,
    disciplines: [],
    modules: [
      ...coreKeys.map((moduleKey) => ({
        moduleKey,
        displayName: moduleKey,
        description: '',
        currentVersion: '1.0.0',
        minimumPlatformVersion: '1.0.0',
        isCore: true,
        lifecycleStatus: 'enabled' as const,
        installedVersion: '1.0.0',
        enabledAt: null,
        disabledAt: null,
        disabledReason: null,
        dependencies: [],
        compatibleDisciplines: [],
        activeDependents: [],
        canEnable: true,
        canDisable: false,
        enableBlockers: [],
        disableBlockers: [],
      })),
      {
        moduleKey: 'plant_materials',
        displayName: 'Bitkisel Materyal',
        description: '',
        currentVersion: '1.0.0',
        minimumPlatformVersion: '1.0.0',
        isCore: false,
        lifecycleStatus: 'enabled' as const,
        installedVersion: '1.0.0',
        enabledAt: null,
        disabledAt: null,
        disabledReason: null,
        dependencies: [],
        compatibleDisciplines: [],
        activeDependents: [],
        canEnable: true,
        canDisable: true,
        enableBlockers: [],
        disableBlockers: [],
      },
    ],
  };
}

describe('UI Faz 2 — Masaüstü Uygulama Kabuğu (SidebarNav, TopBar, CommandPalette, RLS Popover)', () => {
  let dom: ReturnType<typeof installMinimalDomShim>;

  beforeEach(() => {
    registerCoreModules();
    registerPlantMaterialsModule();
    registerAnalyticalChemistryModule();
    dom = installMinimalDomShim();
    vi.spyOn(apiClient, 'fetchProjects').mockResolvedValue({ projects: [] });
    vi.spyOn(apiClient, 'fetchLabRegistryApi').mockResolvedValue(
      makeFullRegistry('lab-genomics-01')
    );
    vi.spyOn(apiClient, 'fetchAdminCapabilitiesApi').mockResolvedValue({
      capabilities: { canAccessAdminPanel: true },
    } as Awaited<ReturnType<typeof apiClient.fetchAdminCapabilitiesApi>>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    dom.cleanup();
  });

  it('renders grouped left sidebar with 4 groups and persists collapse/expand state', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <DashboardView
          session={makeSession()}
          onSwitchLab={async () => {}}
          onLogout={async () => {}}
        />
      );
    });

    const groups = findElements(
      container,
      (el) => (el.getAttribute as (k: string) => string | null)('data-sidebar-group') !== null
    );
    expect(groups.map((g) => (g.getAttribute as (k: string) => string | null)('data-sidebar-group'))).toEqual([
      'research',
      'laboratory',
      'data_quality',
      'disciplines_admin',
    ]);

    const sidebar = getByTestId(container, 'app-sidebar');
    expect(sidebar).toBeDefined();
    expect(getByTestId(container, 'license-status-badge')).toBeUndefined();
    expect(getByTestId(container, 'license-readonly-banner')).toBeUndefined();
    expect((sidebar!.getAttribute as (k: string) => string | null)('data-collapsed')).toBe('false');
    expect(sidebar!.textContent).toContain('Araştırma');
    expect(sidebar!.textContent).toContain('Laboratuvar');
    expect(sidebar!.textContent).toContain('Veri & Kalite');
    expect(sidebar!.textContent).toContain('Disiplinler & Yönetim');

    const toggleBtn = getByTestId(container, 'sidebar-toggle-btn');
    expect(toggleBtn).toBeDefined();

    await act(async () => {
      clickReact(toggleBtn);
    });

    expect((sidebar!.getAttribute as (k: string) => string | null)('data-collapsed')).toBe('true');
    expect(dom.storage.get(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('true');

    await act(async () => {
      clickReact(toggleBtn);
    });

    expect((sidebar!.getAttribute as (k: string) => string | null)('data-collapsed')).toBe('false');
    expect(dom.storage.get(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('false');

    await act(async () => {
      root.unmount();
    });
  });

  it('toggles data-theme between light and dark from TopBar and LoginView', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <DashboardView
          session={makeSession()}
          onSwitchLab={async () => {}}
          onLogout={async () => {}}
        />
      );
    });

    expect(dom.getHtmlAttr('data-theme')).toBe('light');

    const themeBtn = getByTestId(container, 'theme-toggle-btn');
    expect(themeBtn).toBeDefined();
    expect((themeBtn!.getAttribute as (k: string) => string | null)('aria-label')).toBe('Koyu Tema');
    expect(
      findElements(
        themeBtn,
        (el) => (el.getAttribute as (k: string) => string | null)('data-theme-icon') === 'moon'
      )
    ).toHaveLength(1);

    await act(async () => {
      clickReact(themeBtn);
    });
    expect(dom.getHtmlAttr('data-theme')).toBe('dark');
    expect(dom.storage.get(THEME_STORAGE_KEY)).toBe('dark');
    expect((themeBtn!.getAttribute as (k: string) => string | null)('aria-label')).toBe('Açık Tema');
    expect(
      findElements(
        themeBtn,
        (el) => (el.getAttribute as (k: string) => string | null)('data-theme-icon') === 'sun'
      )
    ).toHaveLength(1);

    await act(async () => {
      clickReact(themeBtn);
    });
    expect(dom.getHtmlAttr('data-theme')).toBe('light');
    expect(dom.storage.get(THEME_STORAGE_KEY)).toBe('light');

    // Verify LoginView also exposes a working theme toggle with synced icon & label
    await act(async () => {
      root.render(
        <LoginView
          health={{ status: 'ok', database: 'connected' } as never}
          onLogin={async () => {}}
        />
      );
    });

    const loginThemeBtn = getByTestId(container, 'login-theme-toggle');
    expect(loginThemeBtn).toBeDefined();
    expect(loginThemeBtn!.textContent).toContain('Koyu Tema');
    expect(
      findElements(
        loginThemeBtn,
        (el) => (el.getAttribute as (k: string) => string | null)('data-theme-icon') === 'moon'
      )
    ).toHaveLength(1);

    await act(async () => {
      clickReact(loginThemeBtn);
    });
    expect(dom.getHtmlAttr('data-theme')).toBe('dark');
    expect(loginThemeBtn!.textContent).toContain('Açık Tema');
    expect(
      findElements(
        loginThemeBtn,
        (el) => (el.getAttribute as (k: string) => string | null)('data-theme-icon') === 'sun'
      )
    ).toHaveLength(1);

    await act(async () => {
      root.unmount();
    });
  });

  it('opens CommandPalette via Ctrl+K / Cmd+K, filters modules, and navigates to selected module', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <DashboardView
          session={makeSession()}
          onSwitchLab={async () => {}}
          onLogout={async () => {}}
        />
      );
    });

    expect(getByTestId(container, 'command-palette')).toBeUndefined();

    // Open with Ctrl+K
    await act(async () => {
      dom.dispatchWindowEvent('keydown', {
        key: 'k',
        ctrlKey: true,
        metaKey: false,
        preventDefault: vi.fn(),
      });
    });

    const palette = getByTestId(container, 'command-palette');
    expect(palette).toBeDefined();

    // Module rows should show group name without redundant "Modüller" badge
    const projectItem = findElements(
      palette,
      (el) => (el.getAttribute as (k: string) => string | null)('data-command-id') === 'mod:projects'
    )[0];
    expect(projectItem).toBeDefined();
    expect(projectItem!.textContent).toContain('Araştırma');
    expect(projectItem!.textContent).not.toContain('Modüller');

    // Filter to "Projeleri" and press Enter
    const input = getByTestId(container, 'command-palette-input');
    expect(input).toBeDefined();
    await act(async () => {
      changeReactValue(input, 'Araştırma Projeleri');
    });

    await act(async () => {
      dom.dispatchWindowEvent('keydown', {
        key: 'Enter',
        preventDefault: vi.fn(),
      });
    });

    // Palette closed and active section switched to Araştırma Projeleri
    expect(getByTestId(container, 'command-palette')).toBeUndefined();
    const sectionTitle = getByTestId(container, 'topbar-section-title');
    expect(sectionTitle?.textContent).toBe('Araştırma Projeleri');

    // Re-open with Cmd+K and close with Escape
    await act(async () => {
      dom.dispatchWindowEvent('keydown', {
        key: 'k',
        metaKey: true,
        ctrlKey: false,
        preventDefault: vi.fn(),
      });
    });
    expect(getByTestId(container, 'command-palette')).toBeDefined();

    await act(async () => {
      dom.dispatchWindowEvent('keydown', {
        key: 'Escape',
        preventDefault: vi.fn(),
      });
    });
    expect(getByTestId(container, 'command-palette')).toBeUndefined();

    await act(async () => {
      root.unmount();
    });
  });

  it('opens RLS security popover showing lims_app, FORCE RLS, and active lab ID', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <DashboardView
          session={makeSession()}
          onSwitchLab={async () => {}}
          onLogout={async () => {}}
        />
      );
    });

    expect(getByTestId(container, 'rls-popover')).toBeUndefined();

    const accountTrigger = getByTestId(container, 'sidebar-account-trigger');
    expect(accountTrigger).toBeDefined();
    expect(accountTrigger!.textContent).toContain('RLS Aktif');

    await act(async () => {
      clickReact(accountTrigger);
    });

    const rlsBtn = getByTestId(container, 'rls-status-btn');
    expect(rlsBtn).toBeDefined();
    expect(rlsBtn!.textContent).toContain('RLS Aktif');

    await act(async () => {
      clickReact(rlsBtn);
    });

    const popover = getByTestId(container, 'rls-popover');
    expect(popover).toBeDefined();
    expect(popover!.textContent).toContain('lims_app');
    expect(popover!.textContent).toContain('FORCE RLS');
    expect(popover!.textContent).toContain('lab-genomics-01');

    // Close on Escape
    await act(async () => {
      dom.dispatchWindowEvent('keydown', {
        key: 'Escape',
        preventDefault: vi.fn(),
      });
    });
    expect(getByTestId(container, 'rls-popover')).toBeUndefined();

    await act(async () => {
      root.unmount();
    });
  });
});

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { DashboardView } from '../src/components/DashboardView.js';
import { ElectronicSignatureModal } from '../src/components/ElectronicSignatureModal.js';
import { LoginView } from '../src/components/LoginView.js';
import { ProjectsSection } from '../src/components/ProjectsSection.js';
import { QuickScanModal } from '../src/components/QuickScanModal.js';
import {
  en,
  formatDateForLocale,
  formatNumberForLocale,
  I18nProvider,
  LOCALE_STORAGE_KEY,
  tr,
} from '../src/i18n/index.js';
import { registerAnalyticalChemistryModule } from '../src/modules/analyticalChemistryModule.js';
import { registerCoreModules } from '../src/modules/coreModules.js';
import { registerMolecularBiologyModule } from '../src/modules/molecularBiologyModule.js';
import { registerPlantMaterialsModule } from '../src/modules/plantMaterialsModule.js';
import type { AuthSessionPayload, LabRegistryResponse, ProjectSummaryItem } from '../src/types/api.js';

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
    lang = '';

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
      if (name === 'lang') this.lang = String(value);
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
    doc: fakeDoc,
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
        moduleKey: 'analytical_chemistry',
        displayName: 'Analitik Kimya',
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
      {
        moduleKey: 'molecular_biology',
        displayName: 'Moleküler Biyoloji',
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

const SAMPLE_PROJECT: ProjectSummaryItem = {
  id: 'prj-1',
  code: 'PRJ-2026-01',
  title: 'Drought Tolerance Screening',
  researchArea: 'Plant Biotechnology',
  cropSpecies: 'Triticum aestivum',
  status: 'active',
  accessLevel: 'lab_members',
  startDate: '2026-01-15',
  targetEndDate: '2026-12-31',
  summary: 'Multi-environment drought screening.',
  leadResearcher: {
    id: 'user-1',
    fullName: 'Prof. Dr. Aylin Kaya',
    email: 'aylin.kaya@agrobiotech.local',
  },
};

describe('i18n Tur 1 — Dictionary Integrity, Core Shell & Shared Modals (TR <-> EN)', () => {
  let dom: ReturnType<typeof installMinimalDomShim>;

  beforeEach(() => {
    registerCoreModules();
    registerPlantMaterialsModule();
    registerAnalyticalChemistryModule();
    registerMolecularBiologyModule();
    dom = installMinimalDomShim();
    vi.spyOn(apiClient, 'fetchProjects').mockResolvedValue({ projects: [SAMPLE_PROJECT] });
    vi.spyOn(apiClient, 'fetchLabRegistryApi').mockResolvedValue(
      makeFullRegistry('lab-genomics-01')
    );
    vi.spyOn(apiClient, 'fetchAdminCapabilitiesApi').mockResolvedValue({
      capabilities: { canAccessAdminPanel: true },
    } as Awaited<ReturnType<typeof apiClient.fetchAdminCapabilitiesApi>>);
    vi.spyOn(apiClient, 'fetchNotificationCenterApi').mockResolvedValue({
      items: [],
      unreadCount: 0,
      countsByCategory: {
        inventory: 0,
        equipment: 0,
        plant_storage: 0,
        quality: 0,
        admin: 0,
        system: 0,
      },
    });
    vi.spyOn(apiClient, 'fetchElectronicSignaturesApi').mockResolvedValue({
      signatures: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    dom.cleanup();
  });

  it('1. guarantees exact key parity, non-empty values, placeholder parity, and ISO/IEC 17025 wording between tr.ts and en.ts', () => {
    const trKeys = Object.keys(tr).sort();
    const enKeys = Object.keys(en).sort();

    expect(trKeys.length).toBeGreaterThan(150);
    expect(enKeys).toEqual(trKeys);

    const placeholderRegex = /\{[a-zA-Z0-9_]+\}/g;
    for (const key of trKeys) {
      const trVal = tr[key as keyof typeof tr];
      const enVal = en[key as keyof typeof en];
      expect(trVal.trim().length, `Empty TR value for ${key}`).toBeGreaterThan(0);
      expect(enVal.trim().length, `Empty EN value for ${key}`).toBeGreaterThan(0);

      const trParams = (trVal.match(placeholderRegex) ?? []).sort();
      const enParams = (enVal.match(placeholderRegex) ?? []).sort();
      expect(enParams, `Placeholder mismatch for ${key}`).toEqual(trParams);
    }

    // Strict ISO/IEC 17025 wording rule
    const allEnValues = Object.values(en).join('\n');
    expect(allEnValues).not.toMatch(/ISO\s*(?:\/IEC\s*)?17025\s+certified/i);
    expect(en['signature.subtitleCompliance']).toContain(
      'ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)'
    );

    // Intl formatting sanity check
    expect(formatNumberForLocale('en', 1234.5)).toBe('1,234.5');
    expect(formatNumberForLocale('tr', 1234.5)).toBe('1.234,5');
    expect(formatDateForLocale('en', '2026-05-15T00:00:00Z')).toMatch(/2026/);
    expect(formatDateForLocale('tr', '2026-05-15T00:00:00Z')).toMatch(/2026/);
  });

  it('2. switches LoginView from TR to EN, updating localStorage, document.documentElement.lang, and API URL lang query', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <LoginView
            health={{ status: 'ok', database: 'connected' } as never}
            onLogin={async () => {}}
          />
        </I18nProvider>
      );
    });

    expect(dom.doc.documentElement.lang).toBe('tr');
    expect(container.textContent).toContain('Araştırma Oturumu Açın');
    expect(container.textContent).toContain('Güvenli Oturum Aç');
    expect(apiClient.buildApiUrl('/docs')).toContain('lang=tr');

    const enBtn = getByTestId(container, 'login-lang-switcher-en');
    expect(enBtn).toBeDefined();

    await act(async () => {
      clickReact(enBtn);
    });

    expect(dom.storage.get(LOCALE_STORAGE_KEY)).toBe('en');
    expect(dom.doc.documentElement.lang).toBe('en');
    expect(dom.doc.documentElement.getAttribute('lang')).toBe('en');
    expect(container.textContent).toContain('Sign In to Research Workspace');
    expect(container.textContent).toContain('Sign In Securely');
    expect(apiClient.buildApiUrl('/docs')).toContain('lang=en');

    await act(async () => {
      root.unmount();
    });
  });

  it('3. switches TopBar TR -> EN and updates SidebarNav, ProjectsSection, QuickScanModal, and ElectronicSignatureModal', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const TestHarness: React.FC = () => (
      <I18nProvider>
        <DashboardView
          session={makeSession()}
          onSwitchLab={async () => {}}
          onLogout={async () => {}}
        />
        <ProjectsSection
          session={makeSession()}
          projects={[SAMPLE_PROJECT]}
          loadingProjects={false}
          errorMessage={null}
          statusFilter=""
          searchText=""
          activeLabDisciplines={[]}
          onStatusFilterChange={() => {}}
          onSearchTextChange={() => {}}
          onToggleDisciplines={() => {}}
          onViewProjectExperiments={() => {}}
          onViewProjectSamples={() => {}}
          onProjectSaved={() => {}}
        />
        <QuickScanModal
          open
          onClose={() => {}}
          onSelectMatch={() => {}}
        />
        <ElectronicSignatureModal
          open
          onClose={() => {}}
          entityType="eln_entry"
          entityId="eln-1"
          entityLabel="ELN-001"
        />
      </I18nProvider>
    );

    await act(async () => {
      root.render(<TestHarness />);
    });

    // Default TR assertions
    const sidebar = getByTestId(container, 'app-sidebar')!;
    expect(sidebar.textContent).toContain('Araştırma');
    expect(sidebar.textContent).toContain('Deney Yönetimi');
    expect(sidebar.textContent).toContain('Analitik Kimya');
    expect(sidebar.textContent).toContain('Moleküler Biyoloji');
    expect(container.textContent).toContain('Erişim Yetkiniz Olan Araştırma Projeleri (1)');
    expect(getByTestId(container, 'quick-scan-modal')!.textContent).toContain('Hızlı Barkod / QR Tara');
    expect(getByTestId(container, 'esign-modal')!.textContent).toContain(
      'ISO/IEC 17025 Madde 7.11 veri kontrolü destekli (opsiyonel e-imza)'
    );

    // Open Sidebar Account Menu and switch language TR -> EN
    const accountTrigger = getByTestId(container, 'sidebar-account-trigger');
    expect(accountTrigger).toBeDefined();

    await act(async () => {
      clickReact(accountTrigger);
    });

    const accountLangBtn = getByTestId(container, 'account-menu-lang');
    expect(accountLangBtn).toBeDefined();

    await act(async () => {
      clickReact(accountLangBtn);
    });

    // Assert localStorage & document lang updated
    expect(dom.storage.get(LOCALE_STORAGE_KEY)).toBe('en');
    expect(dom.doc.documentElement.lang).toBe('en');

    // Assert SidebarNav & TopBar switched to EN
    expect(sidebar.textContent).toContain('Research');
    expect(sidebar.textContent).toContain('Laboratory');
    expect(sidebar.textContent).toContain('Data & Quality');
    expect(sidebar.textContent).toContain('Disciplines & Admin');
    expect(sidebar.textContent).toContain('Experiment Management');
    expect(sidebar.textContent).toContain('Analytical Chemistry');
    expect(sidebar.textContent).toContain('Molecular Biology');
    expect(getByTestId(container, 'topbar-section-title')!.textContent).toBe('Experiment Management');

    // Re-open account menu to assert Sign Out label switched to EN
    await act(async () => {
      clickReact(accountTrigger);
    });
    expect(getByTestId(container, 'logout-btn')!.textContent).toContain('Sign Out');

    // Assert ProjectsSection switched to EN
    expect(container.textContent).toContain('Authorized Research Projects (1)');
    expect(container.textContent).toContain('+ New Project');
    expect(container.textContent).toContain('View Project Experiments →');

    // Assert QuickScanModal switched to EN
    const scanModal = getByTestId(container, 'quick-scan-modal')!;
    expect(scanModal.textContent).toContain('Quick Barcode / QR Scan');
    expect(scanModal.textContent).toContain('Go to Record');

    // Assert ElectronicSignatureModal switched to EN with strict ISO/IEC 17025 wording
    const esignModal = getByTestId(container, 'esign-modal')!;
    expect(esignModal.textContent).toContain('Electronic Signature & Integrity Verification');
    expect(esignModal.textContent).toContain(
      'ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)'
    );
    expect(esignModal.textContent).not.toContain('ISO 17025 certified');
    expect(esignModal.textContent).toContain('Sign & Confirm with Password');

    await act(async () => {
      root.unmount();
    });
  });
});

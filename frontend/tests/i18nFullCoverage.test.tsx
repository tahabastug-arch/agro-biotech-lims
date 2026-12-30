import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { AdminSection } from '../src/components/AdminSection.js';
import { AnalyticalChemistrySection } from '../src/components/AnalyticalChemistrySection.js';
import { ApiTokensAndDocsPanel } from '../src/components/ApiTokensAndDocsPanel.js';
import { ComplianceSettingsPanel } from '../src/components/ComplianceSettingsPanel.js';
import { DataSummaryExportSection } from '../src/components/DataSummaryExportSection.js';
import { DatasetsSection } from '../src/components/DatasetsSection.js';
import { FieldDefinitionsPanel } from '../src/components/FieldDefinitionsPanel.js';
import { IntegrationsPanel } from '../src/components/IntegrationsPanel.js';
import { LicenseAndUpdatePanel } from '../src/components/LicenseAndUpdatePanel.js';
import { MediaRecipesPanel } from '../src/components/MediaRecipesPanel.js';
import { ModuleManagementPanel } from '../src/components/ModuleManagementPanel.js';
import { MolecularBiologySection } from '../src/components/MolecularBiologySection.js';
import { OpsSection } from '../src/components/OpsSection.js';
import { PlantMaterialsSection } from '../src/components/PlantMaterialsSection.js';
import { QualitySection } from '../src/components/QualitySection.js';
import { ScheduledJobsPanel } from '../src/components/ScheduledJobsPanel.js';
import { en, I18nProvider, tr } from '../src/i18n/index.js';
import type { ActiveLabContext, AdminCapabilities, ProjectSummaryItem } from '../src/types/api.js';

function installMinimalDomShim() {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevIFrameElement = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  const prevSvgElement = (globalThis as Record<string, unknown>).SVGElement;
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
    doc: fakeDoc,
    cleanup: () => {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = prevIFrameElement;
      (globalThis as Record<string, unknown>).SVGElement = prevSvgElement;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    },
  };
}

const ACTIVE_LAB: ActiveLabContext = {
  id: 'lab-genomics-01',
  code: 'GEN-01',
  name: 'Genomics Research Lab',
  department: 'Biotechnology',
  role: 'lab_admin',
};

const PROJECTS: ProjectSummaryItem[] = [
  {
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
  },
];

const ADMIN_CAPS: AdminCapabilities = {
  isPlatformAdmin: true,
  labRole: 'lab_admin',
  canAccessAdminPanel: true,
  canManageUsers: true,
  canManageLabs: true,
  canManageMemberships: true,
  canManageRoles: true,
  canManageProjectAccess: true,
  canManageSessions: true,
  canViewAuditLogs: true,
  canManageSettings: true,
};

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('i18n Tur 3 Full Coverage — Dictionaries & Component Render Verification', () => {
  let dom: ReturnType<typeof installMinimalDomShim>;
  let roots: Array<ReturnType<typeof createRoot>> = [];

  beforeEach(() => {
    dom = installMinimalDomShim();
    roots = [];
  });

  afterEach(async () => {
    for (const root of roots) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.restoreAllMocks();
    dom.cleanup();
  });

  async function renderInEnglish(element: React.ReactElement): Promise<string> {
    const container = dom.doc.createElement('div');
    dom.doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    roots.push(root);
    await act(async () => {
      root.render(<I18nProvider initialLocale="en">{element}</I18nProvider>);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return container.textContent;
  }

  it('1. guarantees 100% TR/EN key parity, placeholder parity, non-empty values, zero Turkish char leaks, and ISO/IEC 17025 phrasing', () => {
    const trKeys = Object.keys(tr).sort();
    const enKeys = Object.keys(en).sort();
    expect(trKeys).toEqual(enKeys);
    expect(trKeys.length).toBeGreaterThan(2500);

    const intentionalTurkishKeysInEn = new Set(['common.switchToTr']);
    const turkishCharRegex = /[ğĞşŞıİöÖüÜçÇ]/;
    const forbiddenIsoRegex = /iso\s*17025\s*certified/i;
    const internalMilestoneRegex = /\(Y\d+\)/i;

    const emptyValues: string[] = [];
    const placeholderMismatches: string[] = [];
    const turkishLeaksInEn: string[] = [];
    const forbiddenIsoHits: string[] = [];
    const internalMilestoneHits: string[] = [];

    for (const key of trKeys as Array<keyof typeof tr>) {
      const trVal = tr[key];
      const enVal = en[key];

      if (!trVal || trVal.trim().length === 0) emptyValues.push(`tr:${key}`);
      if (!enVal || enVal.trim().length === 0) emptyValues.push(`en:${key}`);

      const trParams = extractPlaceholders(trVal);
      const enParams = extractPlaceholders(enVal);
      if (JSON.stringify(trParams) !== JSON.stringify(enParams)) {
        placeholderMismatches.push(`${key}: tr=${trParams.join(',')} vs en=${enParams.join(',')}`);
      }

      if (!intentionalTurkishKeysInEn.has(key) && turkishCharRegex.test(enVal)) {
        turkishLeaksInEn.push(`${key} => ${enVal}`);
      }

      if (forbiddenIsoRegex.test(enVal)) {
        forbiddenIsoHits.push(`${key} => ${enVal}`);
      }

      if (internalMilestoneRegex.test(trVal)) {
        internalMilestoneHits.push(`tr:${key} => ${trVal}`);
      }
      if (internalMilestoneRegex.test(enVal)) {
        internalMilestoneHits.push(`en:${key} => ${enVal}`);
      }
    }

    expect(emptyValues).toEqual([]);
    expect(placeholderMismatches).toEqual([]);
    expect(turkishLeaksInEn).toEqual([]);
    expect(forbiddenIsoHits).toEqual([]);
    expect(internalMilestoneHits).toEqual([]);

    expect(en['compliance.description']).toContain(
      'ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)'
    );
  });

  it('2. renders DatasetsSection and DataSummaryExportSection in English without Turkish header leaks', async () => {
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      items: [],
      pagination: { total: 0, page: 1, pageSize: 20, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchProjects').mockResolvedValue({ projects: PROJECTS } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({ experiments: [] } as never);
    vi.spyOn(apiClient, 'listAnalysesApi').mockResolvedValue({
      items: [],
      pagination: { total: 0, page: 1, pageSize: 20, totalPages: 1 },
    } as never);

    const datasetsText = await renderInEnglish(<DatasetsSection activeLab={ACTIVE_LAB} />);
    expect(datasetsText).toContain('Scientific Data & Measurement Management');
    expect(datasetsText).toContain('+ New Dataset');
    expect(datasetsText).not.toContain('Bilimsel Veri ve Ölçüm Yönetimi');
    expect(datasetsText).not.toContain('+ Yeni Veri Seti');

    const summaryText = await renderInEnglish(<DataSummaryExportSection activeLab={ACTIVE_LAB} />);
    expect(summaryText).toContain('Data Summary & Export');
    expect(summaryText).not.toContain('Veri Özeti & Dışa Aktarım');
  });

  it('3. renders QualitySection in English without Turkish header leaks', async () => {
    vi.spyOn(apiClient, 'fetchQualityDashboardApi').mockResolvedValue({
      summary: {
        openEvents: 2,
        criticalEvents: 1,
        openCapas: 3,
        overdueCapas: 0,
        openChanges: 1,
        activeAudits: 1,
        effectiveDocuments: 5,
      },
      recentEvents: [],
      overdueCapasList: [],
    } as never);
    vi.spyOn(apiClient, 'fetchQualityEventsApi').mockResolvedValue({ events: [] } as never);
    vi.spyOn(apiClient, 'fetchQualityCapasApi').mockResolvedValue({ capas: [] } as never);
    vi.spyOn(apiClient, 'fetchChangeControlsApi').mockResolvedValue({ changes: [] } as never);
    vi.spyOn(apiClient, 'fetchInternalAuditsApi').mockResolvedValue({ audits: [] } as never);
    vi.spyOn(apiClient, 'fetchControlledDocumentsApi').mockResolvedValue({ documents: [] } as never);

    const text = await renderInEnglish(
      <QualitySection labId={ACTIVE_LAB.id} userRole="lab_admin" projects={PROJECTS} />
    );
    expect(text).toContain('Quality Management (QMS)');
    expect(text).toContain('Quality Dashboard');
    expect(text).not.toContain('Kalite Yönetimi (QMS)');
    expect(text).not.toContain('Kalite Panosu');
  });

  it('4. renders PlantMaterialsSection and MediaRecipesPanel in English without Turkish header leaks', async () => {
    vi.spyOn(apiClient, 'fetchPlantMaterialsApi').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);
    vi.spyOn(apiClient, 'fetchMaterialStorageAlertsApi').mockResolvedValue({ alerts: [] } as never);
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({ samples: [] } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({ experiments: [] } as never);
    vi.spyOn(apiClient, 'listDatasetsApi').mockResolvedValue({
      items: [],
      pagination: { total: 0, page: 1, pageSize: 20, totalPages: 1 },
    } as never);
    vi.spyOn(apiClient, 'fetchElnEntries').mockResolvedValue({ entries: [] } as never);
    vi.spyOn(apiClient, 'listMediaPresetsApi').mockResolvedValue({ presets: [] } as never);
    vi.spyOn(apiClient, 'listMediaRecipesApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'listMediaBatchesApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'listInventoryItemsApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'listEquipmentApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'getContaminationAnalyticsApi').mockResolvedValue({
      summary: { totalCultures: 0, contaminatedCount: 0, contaminationRate: 0 },
      byAgent: [],
      byBatch: [],
      byMonth: [],
    } as never);

    const plantText = await renderInEnglish(
      <PlantMaterialsSection
        labId={ACTIVE_LAB.id}
        userRole="lab_admin"
        moduleWritable
        projects={PROJECTS}
      />
    );
    expect(plantText).toContain('Plant Genetic Material & Germplasm Management');
    expect(plantText).toContain('Germplasm & Cultures');
    expect(plantText).toContain('+ New Plant Material');
    expect(plantText).not.toContain('Bitkisel Genetik Materyal');

    const mediaText = await renderInEnglish(
      <MediaRecipesPanel labId={ACTIVE_LAB.id} canWrite />
    );
    expect(mediaText).toContain('Recipe Library & Preparation Batches');
    expect(mediaText).toContain('+ Custom Recipe');
    expect(mediaText).not.toContain('Besi Reçetesi Kütüphanesi');
  });

  it('5. renders AnalyticalChemistrySection and MolecularBiologySection in English without Turkish header leaks', async () => {
    vi.spyOn(apiClient, 'fetchAnalyticalMethodsApi').mockResolvedValue({ methods: [] } as never);
    vi.spyOn(apiClient, 'fetchAnalyticalPrepsApi').mockResolvedValue({ preparations: [] } as never);
    vi.spyOn(apiClient, 'fetchAnalyticalCalibrationsApi').mockResolvedValue({
      calibrations: [],
    } as never);
    vi.spyOn(apiClient, 'fetchAnalyticalRunsApi').mockResolvedValue({ runs: [] } as never);
    vi.spyOn(apiClient, 'fetchAnalyticalResultsApi').mockResolvedValue({ results: [] } as never);
    vi.spyOn(apiClient, 'fetchAnalyticalQcApi').mockResolvedValue({ qcRecords: [] } as never);
    vi.spyOn(apiClient, 'fetchSamples').mockResolvedValue({ samples: [] } as never);
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: [] } as never);
    vi.spyOn(apiClient, 'listMolecularPrimersApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'listMolecularPlasmidsApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'listMolecularConstructsApi').mockResolvedValue({ items: [] } as never);
    vi.spyOn(apiClient, 'fetchPlantMaterialsApi').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);
    vi.spyOn(apiClient, 'fetchExperiments').mockResolvedValue({ experiments: [] } as never);

    const analyticalText = await renderInEnglish(
      <AnalyticalChemistrySection labId={ACTIVE_LAB.id} userRole="lab_admin" moduleWritable />
    );
    expect(analyticalText).toContain('Analytical Chemistry & Instrumental Analysis');
    expect(analyticalText).toContain('Analytical Methods');
    expect(analyticalText).not.toContain('Analitik Kimya & Enstrümantal Analiz');

    const molecularText = await renderInEnglish(
      <MolecularBiologySection
        labId={ACTIVE_LAB.id}
        userRole="lab_admin"
        moduleWritable
        projects={PROJECTS}
      />
    );
    expect(molecularText).toContain('Molecular Biology & Genetics');
    expect(molecularText).toContain('+ New Primer');
    expect(molecularText).toContain('Primers (0)');
    expect(molecularText).not.toContain('Moleküler Biyoloji ve Genetik');
  });

  it('6. renders AdminSection, ComplianceSettingsPanel, ModuleManagementPanel, FieldDefinitionsPanel, and LicenseAndUpdatePanel in English', async () => {
    vi.spyOn(apiClient, 'fetchAdminCapabilitiesApi').mockResolvedValue(ADMIN_CAPS as never);
    vi.spyOn(apiClient, 'fetchAdminOverviewApi').mockResolvedValue({
      stats: {
        activeUsers: 4,
        totalUsers: 5,
        activeLabs: 2,
        totalLabs: 2,
        activeSessions: 2,
        pendingInvitations: 0,
        recentAuditLogs24h: 12,
        unreadNotifications: 0,
      },
      notifications: [],
    } as never);
    vi.spyOn(apiClient, 'fetchAdminNotificationsApi').mockResolvedValue({
      notifications: [],
    } as never);
    vi.spyOn(apiClient, 'fetchComplianceSettingsApi').mockResolvedValue({
      settings: {
        labId: ACTIVE_LAB.id,
        iso17025StrictMode: false,
        requireReauthForApprovals: false,
        requireReasonForSignature: true,
        coaHeaderText: null,
        coaFooterText: null,
        updatedAt: '2026-03-01T10:00:00Z',
      },
    } as never);
    vi.spyOn(apiClient, 'fetchLabRegistryApi').mockResolvedValue({
      labId: ACTIVE_LAB.id,
      disciplines: [],
      modules: [],
    } as never);
    vi.spyOn(apiClient, 'fetchFieldDefinitionsApi').mockResolvedValue({
      fields: [],
    } as never);
    vi.spyOn(apiClient, 'fetchUnitDimensionsApi').mockResolvedValue({ dimensions: [] } as never);
    vi.spyOn(apiClient, 'fetchUnitsApi').mockResolvedValue({ units: [] } as never);
    vi.spyOn(apiClient, 'getLicenseStatus').mockResolvedValue({
      productName: 'Agro-Biotech LIMS',
      version: '1.0.0',
      licenseSpdx: 'MIT',
      copyright: 'Copyright (C) 2026 Taha Baştuğ',
      distribution: 'Open Source',
    } as never);
    vi.spyOn(apiClient, 'getLegalNotices').mockResolvedValue({
      licenseText: 'MIT License',
      thirdPartyNoticesText: '',
    } as never);

    const adminText = await renderInEnglish(
      <AdminSection labId={ACTIVE_LAB.id} currentUserId="user-1" projects={PROJECTS} />
    );
    expect(adminText).toContain('System Administration & Access Governance');
    expect(adminText).toContain('Overview');
    expect(adminText).toContain('Audit Log');
    expect(adminText).not.toContain('Sistem Yönetimi ve Erişim Yönetişimi');

    const complianceText = await renderInEnglish(
      <ComplianceSettingsPanel labId={ACTIVE_LAB.id} canManage />
    );
    expect(complianceText).toContain('ISO/IEC 17025 Clause 7.11 Data Control / E-Signature Policy');
    expect(complianceText).toContain(
      'ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)'
    );
    expect(complianceText).not.toContain('ISO 17025 certified');
    expect(complianceText).not.toContain('E-İmza Politikası');

    const modulesText = await renderInEnglish(<ModuleManagementPanel labId={ACTIVE_LAB.id} />);
    expect(modulesText).toContain('Discipline');
    expect(modulesText).not.toContain('Disiplin ve Modül Yönetimi');

    const fieldsText = await renderInEnglish(<FieldDefinitionsPanel labId={ACTIVE_LAB.id} />);
    expect(fieldsText).toContain('Custom Field');
    expect(fieldsText).not.toContain('Özel Alan Tanımları');

    const licenseText = await renderInEnglish(<LicenseAndUpdatePanel isPlatformAdmin />);
    expect(licenseText).toContain('Version, Updates & Open-Source License');
    expect(licenseText).toContain('Open-Source License');
    expect(licenseText).not.toContain('Sürüm, Güncelleme ve Açık Kaynak Lisansı');
  });

  it('7. renders ApiTokensAndDocsPanel, IntegrationsPanel, ScheduledJobsPanel, and OpsSection in English without Turkish header leaks', async () => {
    vi.spyOn(apiClient, 'fetchApiTokensApi').mockResolvedValue({
      items: [],
      availableScopes: [],
    } as never);
    vi.spyOn(apiClient, 'fetchWebhooksApi').mockResolvedValue({
      items: [],
      availableEvents: [],
    } as never);
    vi.spyOn(apiClient, 'fetchSmtpSettingsApi').mockResolvedValue({
      settings: {
        enabled: false,
        host: '',
        port: 587,
        secure: false,
        username: '',
        fromAddress: '',
        fromName: '',
        hasPassword: false,
      },
    } as never);
    vi.spyOn(apiClient, 'fetchScheduledJobsApi').mockResolvedValue({
      items: [],
      jobTypes: [],
    } as never);
    vi.spyOn(apiClient, 'fetchOpsJobsApi').mockResolvedValue({ jobs: [] } as never);
    vi.spyOn(apiClient, 'fetchOpsJobEventsApi').mockResolvedValue({ events: [] } as never);
    vi.spyOn(apiClient, 'fetchOpsFilesApi').mockResolvedValue({ files: [] } as never);
    vi.spyOn(apiClient, 'fetchOpsBackupsApi').mockResolvedValue({ backups: [] } as never);
    vi.spyOn(apiClient, 'fetchOpsLogsApi').mockResolvedValue({ logs: [] } as never);
    vi.spyOn(apiClient, 'fetchOpsDiagnosticsApi').mockResolvedValue({
      timestamp: '2026-03-01T10:00:00Z',
      liveness: { status: 'alive', uptimeSeconds: 120, nodeVersion: 'v22.0.0', pid: 1234 },
      readiness: {
        status: 'ready',
        databaseConnected: true,
        migrationsAppliedCount: 41,
        latestMigrationVersion: '041',
        storageWritable: true,
      },
      storage: {
        provider: 'local_fs',
        rootConfigured: true,
        writable: true,
        s3Configured: false,
        diskFreeBytes: 1024 * 1024 * 1024,
        diskTotalBytes: 2 * 1024 * 1024 * 1024,
        activeFileCount: 0,
        totalStoredBytes: 0,
      },
      worker: {
        running: true,
        pollIntervalMs: 5000,
        pendingJobs: 0,
        runningJobs: 0,
        failedJobs24h: 0,
        recentSucceededJobs: [],
        recentFailedJobs: [],
      },
      backup: {
        pgDumpAvailable: true,
        pgRestoreAvailable: true,
        externalTargetConfigured: false,
        latestBackup: null,
      },
    } as never);

    const tokensText = await renderInEnglish(<ApiTokensAndDocsPanel labId={ACTIVE_LAB.id} />);
    expect(tokensText).toContain('OpenAPI 3.1 Documentation & Programmatic Access');
    expect(tokensText).toContain('Personal Access Tokens (PAT)');
    expect(tokensText).toContain('+ New API Token');
    expect(tokensText).not.toContain('Kişisel Erişim Belirteçleri');

    const integrationsText = await renderInEnglish(
      <IntegrationsPanel labId={ACTIVE_LAB.id} canManage />
    );
    expect(integrationsText).toContain('Outgoing Webhook Subscriptions');
    expect(integrationsText).toContain('Optional SMTP Email Notifications');
    expect(integrationsText).not.toContain('Giden Webhook Abonelikleri');

    const schedulerText = await renderInEnglish(
      <ScheduledJobsPanel labId={ACTIVE_LAB.id} canManage />
    );
    expect(schedulerText).toContain('Scheduled Jobs & Automated PDF Reports');
    expect(schedulerText).not.toContain('Zamanlanmış Görevler');

    const opsText = await renderInEnglish(<OpsSection caps={ADMIN_CAPS} />);
    expect(opsText).toContain('System Health');
    expect(opsText).toContain('Backup History');
    expect(opsText).not.toContain('Sistem Sağlığı');
    expect(opsText).not.toContain('Yedekleme Geçmişi');
  });
});

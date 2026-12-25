import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { App } from '../src/App.js';
import { FirstRunSetupWizard } from '../src/components/FirstRunSetupWizard.js';
import { OpsSection } from '../src/components/OpsSection.js';
import type {
  AdminCapabilities,
  AuthSessionPayload,
  BackupRecordItem,
  BackupRestorePreflightReport,
  SetupStatusResponse,
} from '../src/types/api.js';

function installMinimalDomShim(): () => void {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  const sessionStore = new Map<string, string>();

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
            else if (selector.startsWith('#')) {
              if (child.getAttribute('id') === selector.slice(1)) out.push(child);
            } else if (selector.startsWith('[data-testid="')) {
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
    sessionStorage: {
      getItem: (k: string) => sessionStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        sessionStore.set(k, String(v));
      },
      removeItem: (k: string) => {
        sessionStore.delete(k);
      },
      clear: () => {
        sessionStore.clear();
      },
    },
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

function clickReactButton(button: unknown): void {
  const el = button as Record<string, unknown>;
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (el[propsKey] as { onClick?: (e: unknown) => void }) : undefined;
  props?.onClick?.({
    preventDefault: () => {},
    stopPropagation: () => {},
    target: el,
    currentTarget: el,
  });
}

function changeReactInput(input: unknown, value: string): void {
  const el = input as { value: string } & Record<string, unknown>;
  el.value = value;
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (el[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
  props?.onChange?.({
    target: el,
    currentTarget: el,
    preventDefault: () => {},
    stopPropagation: () => {},
  });
}

function toggleReactCheckbox(input: unknown, nextChecked: boolean): void {
  const el = input as { checked: boolean } & Record<string, unknown>;
  el.checked = nextChecked;
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const props = propsKey ? (el[propsKey] as { onChange?: (e: unknown) => void }) : undefined;
  props?.onChange?.({
    target: el,
    currentTarget: el,
    preventDefault: () => {},
    stopPropagation: () => {},
  });
}

const MOCK_SETUP_STATUS: SetupStatusResponse = {
  setupRequired: true,
  desktopLocalMode: true,
  systemReady: {
    databaseConnected: true,
    migrationsAppliedCount: 26,
    latestMigrationVersion: '026',
    storageWritable: true,
    backupToolsAvailable: true,
  },
  availableDisciplines: [
    {
      disciplineKey: 'plant_biotech',
      displayName: 'Bitki Biyoteknolojisi',
      category: 'biotechnology',
      description: 'Bitki genetik kaynakları ve biyoteknoloji araştırmaları',
    },
    {
      disciplineKey: 'analytical_chemistry',
      displayName: 'Analitik Kimya',
      category: 'chemistry',
      description: 'HPLC, GC-MS ve enstrümantal analizler',
    },
  ],
};

const MOCK_SESSION: AuthSessionPayload = {
  user: {
    id: '00000000-0000-4000-8000-000000000101',
    email: 'deniz.yilmaz@kurum.edu.tr',
    fullName: 'Prof. Dr. Deniz Yılmaz',
    title: 'Laboratuvar Sorumlusu',
  },
  activeLab: {
    id: '00000000-0000-4000-8000-000000000201',
    code: 'MERKEZ-BIYOTEK-01',
    name: 'Merkez Biyoteknoloji Laboratuvarı',
    department: 'Tarımsal Biyoteknoloji Bölümü',
    role: 'lab_admin',
  },
  memberships: [
    {
      labId: '00000000-0000-4000-8000-000000000201',
      labCode: 'MERKEZ-BIYOTEK-01',
      labName: 'Merkez Biyoteknoloji Laboratuvarı',
      department: 'Tarımsal Biyoteknoloji Bölümü',
      role: 'lab_admin',
      isPrimary: true,
    },
  ],
  session: {
    id: '00000000-0000-4000-8000-000000000301',
    expiresAt: '2026-12-31T23:59:59.000Z',
  },
  csrfToken: 'csrf-token-setup-test',
};

describe('Y23.3 — First-Run Setup Wizard & Backup/Restore User Workflows', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDomShim();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    restoreDom();
  });

  it('1. guides an unconfigured installation through all 6 Setup Wizard steps, persists non-sensitive draft without passwords, and completes setup', async () => {
    const initSpy = vi.spyOn(apiClient, 'initializeFirstRunSetup').mockResolvedValue({
      setupCompleted: true,
      lab: {
        id: MOCK_SESSION.activeLab.id,
        code: MOCK_SESSION.activeLab.code,
        name: MOCK_SESSION.activeLab.name,
        department: MOCK_SESSION.activeLab.department,
      },
      enabledDisciplines: ['plant_biotech', 'analytical_chemistry'],
      enabledModules: ['core_projects', 'core_samples', 'plant_materials', 'analytical_chemistry'],
      session: MOCK_SESSION,
    });

    let completedSession: AuthSessionPayload | null = null;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <FirstRunSetupWizard
          initialStatus={MOCK_SETUP_STATUS}
          onComplete={(s) => {
            completedSession = s;
          }}
        />
      );
    });

    // Step 1: Hoş Geldiniz
    expect(container.querySelectorAll('[data-testid="wizard-step-1"]').length).toBe(1);
    const startBtn = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Kuruluma Başla'));
    expect(startBtn).toBeTruthy();

    await act(async () => {
      clickReactButton(startBtn);
    });

    // Step 2: Sistem Hazırlığı
    expect(container.querySelectorAll('[data-testid="wizard-step-2"]').length).toBe(1);
    expect(container.textContent).toContain('Yerel PostgreSQL 16 Veritabanı');
    expect(container.textContent).toContain('026');
    const step2Next = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Laboratuvar Bilgilerine Geç'));
    expect(step2Next?.disabled).toBe(false);

    await act(async () => {
      clickReactButton(step2Next);
    });

    // Step 3: Laboratuvar Bilgileri
    expect(container.querySelectorAll('[data-testid="wizard-step-3"]').length).toBe(1);
    const nameInput = container.querySelectorAll('#setup-lab-name')[0];
    const codeInput = container.querySelectorAll('#setup-lab-code')[0];
    const deptInput = container.querySelectorAll('#setup-lab-dept')[0];

    await act(async () => {
      changeReactInput(nameInput, 'Merkez Biyoteknoloji Laboratuvarı');
      changeReactInput(codeInput, 'MERKEZ-BIYOTEK-01');
      changeReactInput(deptInput, 'Tarımsal Biyoteknoloji Bölümü');
    });

    const step3Next = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Yönetici Hesabına Geç'));

    await act(async () => {
      clickReactButton(step3Next);
    });

    // Step 4: Yönetici Hesabı
    expect(container.querySelectorAll('[data-testid="wizard-step-4"]').length).toBe(1);
    const adminNameInput = container.querySelectorAll('#setup-admin-name')[0];
    const adminEmailInput = container.querySelectorAll('#setup-admin-email')[0];
    const adminPwInput = container.querySelectorAll('#setup-admin-password')[0];
    const adminPwConfirmInput = container.querySelectorAll('#setup-admin-password-confirm')[0];

    // Test password validation (< 12 chars rejected)
    await act(async () => {
      changeReactInput(adminNameInput, 'Prof. Dr. Deniz Yılmaz');
      changeReactInput(adminEmailInput, 'deniz.yilmaz@kurum.edu.tr');
      changeReactInput(adminPwInput, 'Kisa123!');
      changeReactInput(adminPwConfirmInput, 'Kisa123!');
    });

    const step4Next = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Kurulum Özetini İncele'));

    await act(async () => {
      clickReactButton(step4Next);
    });
    expect(container.textContent).toContain('en az 12 karakter');
    expect(container.querySelectorAll('[data-testid="wizard-step-4"]').length).toBe(1);

    // Valid strong password
    await act(async () => {
      changeReactInput(adminPwInput, 'GucluLabParolasi!2026');
      changeReactInput(adminPwConfirmInput, 'GucluLabParolasi!2026');
    });

    // Verify draft in sessionStorage never contains password
    const rawDraft = window.sessionStorage.getItem('agro_lims_setup_wizard_draft_v1');
    expect(rawDraft).toBeTruthy();
    expect(rawDraft).toContain('MERKEZ-BIYOTEK-01');
    expect(rawDraft).not.toContain('GucluLabParolasi!2026');

    await act(async () => {
      clickReactButton(step4Next);
    });

    // Step 5: Kurulum Özeti
    expect(container.querySelectorAll('[data-testid="wizard-step-5"]').length).toBe(1);
    expect(container.textContent).toContain('MERKEZ-BIYOTEK-01');
    expect(container.textContent).toContain('deniz.yilmaz@kurum.edu.tr');

    const finishBtn = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Kurulumu Tamamla ve Başlat'));

    await act(async () => {
      clickReactButton(finishBtn);
    });

    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(initSpy.mock.calls[0]?.[0]).toMatchObject({
      labName: 'Merkez Biyoteknoloji Laboratuvarı',
      labCode: 'MERKEZ-BIYOTEK-01',
      labDepartment: 'Tarımsal Biyoteknoloji Bölümü',
      adminFullName: 'Prof. Dr. Deniz Yılmaz',
      adminEmail: 'deniz.yilmaz@kurum.edu.tr',
    });

    // Step 6: Kurulumun Tamamlanması
    expect(container.querySelectorAll('[data-testid="wizard-step-6"]').length).toBe(1);
    expect(window.sessionStorage.getItem('agro_lims_setup_wizard_draft_v1')).toBeNull();

    const enterDashboardBtn = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Laboratuvar Yönetim Paneline Geç'));

    await act(async () => {
      clickReactButton(enterDashboardBtn);
    });

    expect(completedSession?.user.email).toBe('deniz.yilmaz@kurum.edu.tr');
    await act(async () => {
      root.unmount();
    });
  });

  it('2. does not reopen Setup Wizard on restart when setupRequired is false and hides dev demo accounts in desktopLocalMode', async () => {
    vi.spyOn(apiClient, 'fetchHealth').mockResolvedValue({
      status: 'ok',
      service: 'agro-biotech-lims',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
    vi.spyOn(apiClient, 'fetchSetupStatus').mockResolvedValue({
      ...MOCK_SETUP_STATUS,
      setupRequired: false,
      desktopLocalMode: true,
    });
    vi.spyOn(apiClient, 'fetchCurrentSession').mockRejectedValue(new Error('No session'));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<App />);
    });

    expect(container.querySelectorAll('[data-testid="first-run-setup-wizard"]').length).toBe(0);
    expect(container.textContent).toContain('Güvenli Oturum Aç');
    expect(container.textContent).not.toContain('Yerel Geliştirme Ortamı Test Hesapları');

    await act(async () => {
      root.unmount();
    });
  });

  it('3. enforces multi-step preflight validation, safety backup warning, and explicit confirmation phrase before executing backup restore', async () => {
    const mockBackups: BackupRecordItem[] = [
      {
        id: '11111111-2222-4333-8444-555555555555',
        initiatedByUserId: MOCK_SESSION.user.id,
        initiatedByName: MOCK_SESSION.user.fullName,
        backupType: 'pg_dump_and_storage',
        status: 'verified',
        storageTarget: '/tmp/agro-backups/agro-lims-backup-11111111',
        externalTargetConfigured: false,
        manifestPath: '/tmp/agro-backups/agro-lims-backup-11111111/manifest.json',
        dbArtifactPath: '/tmp/agro-backups/agro-lims-backup-11111111/db.dump',
        storageArtifactPath: '/tmp/agro-backups/agro-lims-backup-11111111/storage',
        sha256Checksum: 'a'.repeat(64),
        sizeBytes: 245760,
        migrationVersion: '026',
        verifiedAt: '2026-11-17T08:00:00.000Z',
        verifiedDbName: 'agro_lims_desktop',
        errorMessage: null,
        createdAt: '2026-11-17T07:55:00.000Z',
        completedAt: '2026-11-17T07:55:02.000Z',
      },
      {
        id: '99999999-2222-4333-8444-555555555555',
        initiatedByUserId: MOCK_SESSION.user.id,
        initiatedByName: MOCK_SESSION.user.fullName,
        backupType: 'full_logical_and_storage',
        status: 'completed',
        storageTarget: '/tmp/agro-backups/agro-lims-backup-99999999',
        externalTargetConfigured: false,
        manifestPath: '/tmp/agro-backups/agro-lims-backup-99999999/manifest.json',
        dbArtifactPath: '/tmp/agro-backups/agro-lims-backup-99999999/db-snapshot.json',
        storageArtifactPath: '/tmp/agro-backups/agro-lims-backup-99999999/storage',
        sha256Checksum: 'b'.repeat(64),
        sizeBytes: 12000,
        migrationVersion: '026',
        verifiedAt: null,
        verifiedDbName: null,
        errorMessage: null,
        createdAt: '2026-11-17T07:50:00.000Z',
        completedAt: '2026-11-17T07:50:01.000Z',
      },
    ];

    const mockPreflight: BackupRestorePreflightReport = {
      compatible: true,
      backupId: mockBackups[0]!.id,
      backupDir: '/tmp/agro-backups/agro-lims-backup-11111111',
      backupFormat: 'pg_dump_custom',
      createdAt: '2026-11-17T07:55:00.000Z',
      pgVersion: 'PostgreSQL 16.16',
      latestMigrationVersion: '026',
      currentSystemMigrationVersion: '026',
      dbSizeBytes: 200000,
      storageFileCount: 2,
      totalStorageBytes: 45760,
      expectedDbSha256: 'a'.repeat(64),
      actualDbSha256: 'a'.repeat(64),
      dbDumpSha256Verified: true,
      storageFilesSha256Verified: true,
      pgRestoreTocVerified: true,
      sufficientDiskSpace: true,
      issues: [],
    };

    vi.spyOn(apiClient, 'fetchOpsDiagnosticsApi').mockResolvedValue({
      timestamp: new Date().toISOString(),
      liveness: { status: 'alive', uptimeSeconds: 120, nodeVersion: 'v22.0.0', pid: 1234 },
      readiness: {
        status: 'ready',
        databaseConnected: true,
        migrationsAppliedCount: 26,
        latestMigrationVersion: '026',
        storageWritable: true,
      },
      storage: {
        provider: 'local_fs',
        rootConfigured: true,
        writable: true,
        s3Configured: false,
        diskFreeBytes: 10_000_000_000,
        diskTotalBytes: 100_000_000_000,
        activeFileCount: 2,
        totalStoredBytes: 45760,
      },
      worker: {
        running: true,
        pollIntervalMs: 1500,
        pendingJobs: 0,
        runningJobs: 0,
        failedJobs24h: 0,
        recentSucceededJobs: [],
        recentFailedJobs: [],
      },
      httpMetrics: {
        totalRequests: 10,
        error4xxCount: 0,
        error5xxCount: 0,
        errorRate5xxPct: 0,
        avgResponseTimeMs: 12,
        p95ResponseTimeMs: 25,
      },
      dbPool: { totalCount: 2, idleCount: 2, waitingCount: 0 },
      backup: {
        pgDumpAvailable: true,
        pgRestoreAvailable: true,
        externalTargetConfigured: false,
        latestBackup: mockBackups[0]!,
      },
    });
    vi.spyOn(apiClient, 'fetchOpsBackupsApi').mockResolvedValue({
      items: mockBackups,
      backupRootDir: '/tmp/agro-backups',
    });
    const preflightSpy = vi
      .spyOn(apiClient, 'preflightOpsBackupRestoreApi')
      .mockResolvedValue(mockPreflight);
    const restoreSpy = vi.spyOn(apiClient, 'restoreOpsBackupApi').mockResolvedValue({
      restored: true,
      backupId: mockBackups[0]!.id,
      backupFormat: 'pg_dump_custom',
      restoredFilesCount: 2,
      safetyBackupId: '77777777-8888-4999-8000-111111111111',
      sessionInvalidated: false,
    });

    const caps: AdminCapabilities = {
      isPlatformAdmin: true,
      isLabAdminInActiveLab: true,
      canManageProjectsInActiveLab: true,
      activeLabId: MOCK_SESSION.activeLab.id,
      activeLabRole: 'lab_admin',
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<OpsSection caps={caps} />);
    });

    // Switch to Backups sub-tab
    const backupsTabBtn = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Yedekleme Geçmişi'));
    await act(async () => {
      clickReactButton(backupsTabBtn);
    });

    expect(container.textContent).toContain('/tmp/agro-backups');
    expect(container.textContent).toContain('Tam Yedek (pg_dump_custom)');
    expect(container.textContent).toContain('Kısıtlı Metadata Dışa Aktarımı');

    // Only the pg_dump_and_storage backup has a "Yedekten Geri Yükle..." button
    const restoreBtns = container
      .querySelectorAll('button')
      .filter((b) => b.textContent.includes('Yedekten Geri Yükle...'));
    expect(restoreBtns.length).toBe(1);

    await act(async () => {
      clickReactButton(restoreBtns[0]);
    });

    // Step 1: Preflight Check
    expect(preflightSpy).toHaveBeenCalledWith(mockBackups[0]!.id);
    expect(container.querySelectorAll('[data-testid="restore-step-preflight"]').length).toBe(1);
    expect(container.textContent).toContain('Uyumlu ve Geri Yüklemeye Hazır');

    const toConfirmBtn = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Etki ve Onay Adımına Geç'));
    await act(async () => {
      clickReactButton(toConfirmBtn);
    });

    // Step 2: Explicit Confirmation
    expect(container.querySelectorAll('[data-testid="restore-step-confirm"]').length).toBe(1);
    const executeRestoreBtn = container
      .querySelectorAll('button')
      .find((b) => b.textContent.includes('Güvenlik Yedeği Al ve Geri Yüklemeyi Başlat'));
    expect(executeRestoreBtn?.disabled).toBe(true);

    const checkbox = container.querySelectorAll('input').find((i) => i.type === 'checkbox');
    const phraseInput = container.querySelectorAll('#restore-confirm-phrase-input')[0];

    await act(async () => {
      toggleReactCheckbox(checkbox, true);
    });
    expect(executeRestoreBtn?.disabled).toBe(true);

    await act(async () => {
      changeReactInput(phraseInput, 'GERİ YÜKLE');
    });
    expect(executeRestoreBtn?.disabled).toBe(false);

    await act(async () => {
      clickReactButton(executeRestoreBtn);
    });

    expect(restoreSpy).toHaveBeenCalledWith(mockBackups[0]!.id, {
      confirmOverwrite: true,
      createSafetyBackup: true,
    });
    expect(container.querySelectorAll('[data-testid="restore-step-result"]').length).toBe(1);
    expect(container.textContent).toContain('77777777-8888-4999-8000-111111111111');

    await act(async () => {
      root.unmount();
    });
  });
});

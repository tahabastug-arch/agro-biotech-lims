import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { DashboardView } from '../src/components/DashboardView.js';
import { ModuleManagementPanel } from '../src/components/ModuleManagementPanel.js';
import type { AuthSessionPayload, LabRegistryResponse } from '../src/types/api.js';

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

    get nodeValue(): string {
      return this.textContentValue;
    }

    set nodeValue(val: string) {
      this.textContentValue = String(val ?? '');
    }

    set textContent(val: string) {
      this.textContentValue = val ?? '';
      if (this.nodeType === 1) {
        this.childNodes = [];
      }
    }

    appendChild(child: FakeNode): FakeNode {
      return this.insertBefore(child, null);
    }

    insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
      if (child.nodeType === 11) {
        for (const grand of [...child.childNodes]) {
          this.insertBefore(grand, ref);
        }
        return child;
      }
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      if (!ref) {
        this.childNodes.push(child);
      } else {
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

    get options(): FakeElement[] {
      return this.childNodes.filter(
        (c): c is FakeElement => c instanceof FakeElement && c.tagName === 'OPTION'
      );
    }

    constructor(tagName: string) {
      super(1, tagName.toUpperCase());
      this.tagName = tagName.toUpperCase();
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

    addEventListener(): void {}
    removeEventListener(): void {}
    focus(): void {}

    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
      const walk = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            if (attrMatch) {
              const [, attr, expected] = attrMatch;
              const actual = child.getAttribute(attr!);
              if (actual !== null && (expected === undefined || actual === expected)) {
                out.push(child);
              }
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

function makeLabRegistry(
  labId: string,
  pmStatus: 'enabled' | 'uninitialized' | 'disabled_readonly',
  displayNameSuffix: string
): LabRegistryResponse {
  return {
    labId,
    canManageModules: true,
    disciplines: [
      {
        disciplineKey: 'plant_biotech',
        displayName: `Bitki Biyoteknolojisi (${displayNameSuffix})`,
        category: 'biotechnology',
        description: 'Desc',
        isSystem: true,
        isActiveInLab: pmStatus !== 'uninitialized',
        activatedAt: null,
      },
    ],
    modules: [
      {
        moduleKey: 'core_experiments',
        displayName: 'Deney Yönetimi',
        description: 'Core',
        currentVersion: '1.0.0',
        minimumPlatformVersion: '1.0.0-rc.3',
        isCore: true,
        lifecycleStatus: 'enabled',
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
        disableBlockers: ['Çekirdek modül'],
      },
      {
        moduleKey: 'plant_materials',
        displayName: `Bitkisel Materyal (${displayNameSuffix})`,
        description: 'PM',
        currentVersion: '1.0.0',
        minimumPlatformVersion: '1.0.0-rc.3',
        isCore: false,
        lifecycleStatus: pmStatus,
        installedVersion: pmStatus === 'uninitialized' ? null : '1.0.0',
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

function makeSession(labId: string, labName: string): AuthSessionPayload {
  return {
    user: {
      id: 'user-1',
      email: 'admin@agro-biotech.local',
      fullName: 'Dr. Aylin Kaya',
      isPlatformAdmin: false,
    },
    activeLab: {
      id: labId,
      code: labId.toUpperCase(),
      name: labName,
      department: 'Research',
      role: 'lab_admin',
    },
    memberships: [
      {
        labId: 'lab-a',
        labCode: 'LAB-A',
        labName: 'Lab A Biotech',
        department: 'Biotech',
        role: 'lab_admin',
        isPrimary: true,
      },
      {
        labId: 'lab-b',
        labCode: 'LAB-B',
        labName: 'Lab B Chemistry',
        department: 'Chemistry',
        role: 'lab_admin',
        isPrimary: false,
      },
    ],
  };
}

describe('Y21.3.2 — Frontend Stale In-Flight Registry Request Race & Unmount Protection', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installMinimalDomShim();
    vi.spyOn(apiClient, 'fetchProjects').mockResolvedValue({ projects: [] });
    vi.spyOn(apiClient, 'fetchAdminCapabilitiesApi').mockResolvedValue({
      capabilities: { canAccessAdminPanel: true },
    } as Awaited<ReturnType<typeof apiClient.fetchAdminCapabilitiesApi>>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('ModuleManagementPanel retains Lab B data when Lab A response resolves or rejects late, fails closed when Lab B fails, and ignores late responses after unmount', async () => {
    const reqA = deferred<LabRegistryResponse>();
    const reqB = deferred<LabRegistryResponse>();

    const spy = vi
      .spyOn(apiClient, 'fetchLabRegistryApi')
      .mockImplementationOnce(() => reqA.promise)
      .mockImplementationOnce(() => reqB.promise);

    const container = document.createElement('div');
    const root = createRoot(container);

    // 1. Start Lab A request
    await act(async () => {
      root.render(React.createElement(ModuleManagementPanel, { labId: 'lab-a' }));
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('yükleniyor');

    // 2. Switch to Lab B before Lab A resolves
    await act(async () => {
      root.render(React.createElement(ModuleManagementPanel, { labId: 'lab-b' }));
    });
    expect(spy).toHaveBeenCalledTimes(2);

    // 3. Lab B resolves first
    await act(async () => {
      reqB.resolve(makeLabRegistry('lab-b', 'uninitialized', 'LAB-B-MARKER'));
    });
    expect(container.textContent).toContain('LAB-B-MARKER');

    // 4. Lab A resolves late -> MUST NOT overwrite Lab B
    await act(async () => {
      reqA.resolve(makeLabRegistry('lab-a', 'enabled', 'LAB-A-MARKER'));
    });
    expect(container.textContent).toContain('LAB-B-MARKER');
    expect(container.textContent).not.toContain('LAB-A-MARKER');

    // Scenario: Lab A rejects late after Lab B succeeded -> Lab B data must remain intact
    const reqA2 = deferred<LabRegistryResponse>();
    const reqB2 = deferred<LabRegistryResponse>();
    spy.mockImplementationOnce(() => reqA2.promise).mockImplementationOnce(() => reqB2.promise);

    await act(async () => {
      root.render(React.createElement(ModuleManagementPanel, { labId: 'lab-a-2' }));
    });
    await act(async () => {
      root.render(React.createElement(ModuleManagementPanel, { labId: 'lab-b-2' }));
    });
    await act(async () => {
      reqB2.resolve(makeLabRegistry('lab-b-2', 'uninitialized', 'LAB-B2-OK'));
    });
    await act(async () => {
      reqA2.reject(new Error('Late Lab A error'));
    });
    expect(container.textContent).toContain('LAB-B2-OK');
    expect(container.textContent).not.toContain('Late Lab A error');

    // Scenario: Lab B fails -> must NOT show Lab A's old data (fail-closed)
    const reqB3 = deferred<LabRegistryResponse>();
    spy.mockImplementationOnce(() => reqB3.promise);
    await act(async () => {
      root.render(React.createElement(ModuleManagementPanel, { labId: 'lab-b-3' }));
    });
    await act(async () => {
      reqB3.reject(new Error('Lab B failed'));
    });
    expect(container.textContent).toContain('Lab B failed');
    expect(container.textContent).not.toContain('LAB-B2-OK');

    // Scenario: Unmount while request is in-flight -> late resolve causes no error/state update
    const reqUnmount = deferred<LabRegistryResponse>();
    spy.mockImplementationOnce(() => reqUnmount.promise);
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await act(async () => {
      root.render(React.createElement(ModuleManagementPanel, { labId: 'lab-unmount' }));
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      reqUnmount.resolve(makeLabRegistry('lab-unmount', 'enabled', 'SHOULD-NOT-RENDER'));
    });
    expect(consoleErrSpy).not.toHaveBeenCalled();
  });

  it('DashboardView hides discipline modules while loading/switching, retains Lab B tabs when Lab A resolves late, and does not update state after unmount', async () => {
    const reqA = deferred<LabRegistryResponse>();
    const reqB = deferred<LabRegistryResponse>();

    const spy = vi
      .spyOn(apiClient, 'fetchLabRegistryApi')
      .mockImplementationOnce(() => reqA.promise)
      .mockImplementationOnce(() => reqB.promise);

    const container = document.createElement('div');
    const root = createRoot(container);

    // 1. Mount on Lab A (plant_materials would be enabled in Lab A, but request is still pending)
    await act(async () => {
      root.render(
        React.createElement(DashboardView, {
          session: makeSession('lab-a', 'Lab A Biotech'),
          onSwitchLab: async () => {},
          onLogout: async () => {},
        })
      );
    });
    expect(spy).toHaveBeenCalledTimes(1);
    // While loading, discipline module must NOT be visible
    expect(container.textContent).not.toContain('Bitkisel Materyal');

    // 2. Switch to Lab B before Lab A resolves
    await act(async () => {
      root.render(
        React.createElement(DashboardView, {
          session: makeSession('lab-b', 'Lab B Chemistry'),
          onSwitchLab: async () => {},
          onLogout: async () => {},
        })
      );
    });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain('Bitkisel Materyal');

    // 3. Lab B resolves with plant_materials uninitialized
    await act(async () => {
      reqB.resolve(makeLabRegistry('lab-b', 'uninitialized', 'B'));
    });
    expect(container.textContent).not.toContain('Bitkisel Materyal');

    // 4. Lab A resolves late with plant_materials enabled -> MUST NOT appear in Lab B!
    await act(async () => {
      reqA.resolve(makeLabRegistry('lab-a', 'enabled', 'A'));
    });
    expect(container.textContent).not.toContain('Bitkisel Materyal');

    // 5. Unmount with in-flight request -> no state update / error
    const reqUnmount = deferred<LabRegistryResponse>();
    spy.mockImplementationOnce(() => reqUnmount.promise);
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await act(async () => {
      root.render(
        React.createElement(DashboardView, {
          session: makeSession('lab-c', 'Lab C'),
          onSwitchLab: async () => {},
          onLogout: async () => {},
        })
      );
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      reqUnmount.resolve(makeLabRegistry('lab-c', 'enabled', 'C'));
    });
    expect(consoleErrSpy).not.toHaveBeenCalled();
  });
});

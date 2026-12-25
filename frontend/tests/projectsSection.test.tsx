import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../src/api/client.js';
import { ProjectsSection } from '../src/components/ProjectsSection.js';
import type { AuthSessionPayload, ProjectSummaryItem } from '../src/types/api.js';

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
  }

  class FakeDocument extends FakeNode {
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
    addEventListener: () => {},
    removeEventListener: () => {},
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

function findByTestId(rootNode: Node, testId: string): Node {
  const all = [
    ...findAllByTag(rootNode, 'BUTTON'),
    ...findAllByTag(rootNode, 'INPUT'),
    ...findAllByTag(rootNode, 'SELECT'),
    ...findAllByTag(rootNode, 'TEXTAREA'),
    ...findAllByTag(rootNode, 'DIV'),
  ];
  const found = all.find(
    (n) => (n as unknown as { getAttribute?: (k: string) => string | null }).getAttribute?.('data-testid') === testId
  );
  if (!found) {
    throw new Error(`Element with data-testid="${testId}" not found`);
  }
  return found;
}

function makeSession(role: AuthSessionPayload['activeLab']['role']): AuthSessionPayload {
  return {
    user: {
      id: 'user-admin-1',
      email: 'admin@lab.local',
      fullName: 'Dr. Ayşe Yönetici',
      title: 'Laboratuvar Yöneticisi',
    },
    activeLab: {
      id: 'lab-1',
      code: 'QA-LAB-01',
      name: 'Biyoteknoloji Laboratuvarı',
      department: 'Tarımsal Biyoteknoloji',
      role,
    },
    memberships: [
      {
        labId: 'lab-1',
        labCode: 'QA-LAB-01',
        labName: 'Biyoteknoloji Laboratuvarı',
        department: 'Tarımsal Biyoteknoloji',
        role,
        isPrimary: true,
      },
    ],
    session: {
      id: 'sess-1',
      expiresAt: '2026-12-31T23:59:59.000Z',
    },
    csrfToken: 'csrf-token-123',
  };
}

describe('ProjectsSection admin project creation & editing flow', () => {
  let restoreDom: () => void;

  beforeEach(() => {
    restoreDom = installDomShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreDom();
  });

  it('shows empty-state CTA for lab_admin when 0 projects exist and submits new project through Drawer', async () => {
    const createdProject: ProjectSummaryItem = {
      id: 'proj-new-1',
      labId: 'lab-1',
      labCode: 'QA-LAB-01',
      labName: 'Biyoteknoloji Laboratuvarı',
      code: 'PRJ-2026-NEW',
      title: 'Yeni Kuraklık Projesi',
      summary: 'Özet metin',
      cropSpecies: 'Triticum aestivum',
      researchArea: 'Bitki Biyoteknolojisi',
      status: 'active',
      accessLevel: 'lab_members',
      startDate: null,
      targetEndDate: null,
      leadResearcher: {
        id: 'user-admin-1',
        fullName: 'Dr. Ayşe Yönetici',
        title: 'Laboratuvar Yöneticisi',
      },
      myProjectRole: 'project_lead',
      updatedAt: '2026-12-25T17:00:00.000Z',
    };

    const createSpy = vi
      .spyOn(apiClient, 'createProjectApi')
      .mockResolvedValue({ project: createdProject });
    const onProjectSaved = vi.fn();

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(ProjectsSection, {
          session: makeSession('lab_admin'),
          projects: [],
          loadingProjects: false,
          errorMessage: null,
          statusFilter: '',
          searchText: '',
          activeLabDisciplines: [],
          onStatusFilterChange: () => {},
          onSearchTextChange: () => {},
          onToggleDisciplines: () => {},
          onViewProjectExperiments: () => {},
          onViewProjectSamples: () => {},
          onProjectSaved,
        })
      );
    });

    expect(container.textContent).toContain('+ Yeni Proje');
    expect(container.textContent).toContain('+ İlk Araştırma Projesini Oluştur');

    // Open Drawer from empty-state CTA
    const emptyCtaBtn = findByTestId(container, 'empty-create-project-btn');
    await act(async () => {
      (getReactProps(emptyCtaBtn).onClick as () => void)();
    });

    expect(container.textContent).toContain('Yeni Araştırma Projesi');

    const codeInput = findByTestId(container, 'project-code-input');
    const titleInput = findByTestId(container, 'project-title-input');
    const areaInput = findByTestId(container, 'project-research-area-input');
    const cropInput = findByTestId(container, 'project-crop-input');
    const summaryInput = findByTestId(container, 'project-summary-input');

    await act(async () => {
      (getReactProps(codeInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'prj-2026-new' },
      });
      (getReactProps(titleInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Yeni Kuraklık Projesi' },
      });
      (getReactProps(areaInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Bitki Biyoteknolojisi' },
      });
      (getReactProps(cropInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Triticum aestivum' },
      });
      (getReactProps(summaryInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Özet metin' },
      });
    });

    const form = findAllByTag(container, 'FORM')[0]!;
    await act(async () => {
      await (getReactProps(form).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(createSpy).toHaveBeenCalledWith({
      code: 'PRJ-2026-NEW',
      title: 'Yeni Kuraklık Projesi',
      researchArea: 'Bitki Biyoteknolojisi',
      cropSpecies: 'Triticum aestivum',
      status: 'active',
      accessLevel: 'lab_members',
      startDate: null,
      targetEndDate: null,
      summary: 'Özet metin',
    });
    expect(onProjectSaved).toHaveBeenCalledWith(createdProject, true);
    expect(container.textContent).not.toContain('Yeni Araştırma Projesi');

    await act(async () => {
      root.unmount();
    });
  });

  it('hides project creation & edit buttons for researcher role', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(ProjectsSection, {
          session: makeSession('researcher'),
          projects: [],
          loadingProjects: false,
          errorMessage: null,
          statusFilter: '',
          searchText: '',
          activeLabDisciplines: [],
          onStatusFilterChange: () => {},
          onSearchTextChange: () => {},
          onToggleDisciplines: () => {},
          onViewProjectExperiments: () => {},
          onViewProjectSamples: () => {},
          onProjectSaved: () => {},
        })
      );
    });

    expect(container.textContent).not.toContain('+ Yeni Proje');
    expect(container.textContent).not.toContain('+ İlk Araştırma Projesini Oluştur');

    await act(async () => {
      root.unmount();
    });
  });
});

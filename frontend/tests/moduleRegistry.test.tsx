import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { DashboardView } from '../src/components/DashboardView.js';
import { registerCoreModules } from '../src/modules/coreModules.js';
import {
  clearFrontendModulesForTest,
  getLifecycleBadgeLabel,
  getRegisteredFrontendModules,
  registerFrontendModule,
  resolveVisibleModules,
  unregisterFrontendModule,
} from '../src/modules/moduleRegistry.js';
import { registerPlantMaterialsModule } from '../src/modules/plantMaterialsModule.js';
import type { AuthSessionPayload, LabRegistryResponse } from '../src/types/api.js';

function makeRegistry(
  labId: string,
  overrides: Partial<Record<string, LabRegistryResponse['modules'][number]['lifecycleStatus']>> = {},
  canManageModules = true
): LabRegistryResponse {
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

  const modules: LabRegistryResponse['modules'] = coreKeys.map((moduleKey) => ({
    moduleKey,
    displayName: moduleKey,
    description: '',
    currentVersion: '1.0.0',
    minimumPlatformVersion: '1.0.0-rc.3',
    isCore: true,
    lifecycleStatus: overrides[moduleKey] ?? 'enabled',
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
    disableBlockers: ['Çekirdek (core) platform modülleri devre dışı bırakılamaz.'],
  }));

  if (overrides.plant_materials) {
    modules.push({
      moduleKey: 'plant_materials',
      displayName: 'Bitkisel Materyal',
      description: '',
      currentVersion: '1.0.0',
      minimumPlatformVersion: '1.0.0-rc.3',
      isCore: false,
      lifecycleStatus: overrides.plant_materials,
      installedVersion: overrides.plant_materials === 'uninitialized' ? null : '1.0.0',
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
    });
  }

  if (overrides.analytical_chemistry) {
    modules.push({
      moduleKey: 'analytical_chemistry',
      displayName: 'Analitik Kimya',
      description: '',
      currentVersion: '1.0.0',
      minimumPlatformVersion: '1.0.0-rc.3',
      isCore: false,
      lifecycleStatus: overrides.analytical_chemistry,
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
    });
  }

  return {
    labId,
    canManageModules,
    disciplines: [],
    modules,
  };
}

describe('Y21.3 — Frontend ModuleRegistry, Dynamic Navigation & Lifecycle UI', () => {
  beforeEach(() => {
    registerCoreModules();
    registerPlantMaterialsModule();
    unregisterFrontendModule('analytical_chemistry');
    unregisterFrontendModule('molecular_biology');
  });

  it('1-3. shows core tabs in a new lab, hides uninitialized plant_materials, and shows it when enabled', () => {
    const allModules = getRegisteredFrontendModules();
    expect(allModules.map((m) => m.tabKey)).toEqual([
      'workflows',
      'experiments',
      'eln',
      'samples',
      'plant_materials',
      'worklists',
      'inventory',
      'equipment',
      'datasets',
      'analyses',
      'quality',
      'projects',
      'activities',
      'admin',
    ]);

    // New lab: plant_materials is uninitialized -> hidden
    const newLabReg = makeRegistry('lab-new', { plant_materials: 'uninitialized' });
    const visibleNewLab = resolveVisibleModules(allModules, newLabReg, {
      activeLabId: 'lab-new',
      userRole: 'lab_admin',
      canAccessAdmin: true,
    });
    expect(visibleNewLab.some((m) => m.tabKey === 'plant_materials')).toBe(false);
    expect(visibleNewLab).toHaveLength(13);
    const analysesMod = visibleNewLab.find((m) => m.tabKey === 'analyses');
    expect(analysesMod?.displayName).toBe('Veri Özeti & Dışa Aktarım');

    // Enabled lab: plant_materials appears between samples and inventory
    const enabledReg = makeRegistry('lab-biotech', { plant_materials: 'enabled' });
    const visibleEnabled = resolveVisibleModules(allModules, enabledReg, {
      activeLabId: 'lab-biotech',
      userRole: 'researcher',
      canAccessAdmin: false,
    });
    expect(visibleEnabled.some((m) => m.tabKey === 'plant_materials')).toBe(true);
    expect(visibleEnabled.some((m) => m.tabKey === 'admin')).toBe(false);
    const pm = visibleEnabled.find((m) => m.tabKey === 'plant_materials')!;
    expect(pm.moduleWritable).toBe(true);
    expect(pm.lifecycleStatus).toBe('enabled');
  });

  it('4-5. reflects disabled_readonly, deprecated_readonly, upgrade_required, and incompatible_version lifecycles', () => {
    const allModules = getRegisteredFrontendModules();

    for (const status of [
      'disabled_readonly',
      'deprecated_readonly',
      'upgrade_required',
      'incompatible_version',
    ] as const) {
      const reg = makeRegistry('lab-1', { plant_materials: status });
      const visible = resolveVisibleModules(allModules, reg, {
        activeLabId: 'lab-1',
        userRole: 'lab_admin',
        canAccessAdmin: true,
      });
      const pm = visible.find((m) => m.tabKey === 'plant_materials');
      expect(pm).toBeDefined();
      expect(pm!.lifecycleStatus).toBe(status);
      expect(pm!.moduleWritable).toBe(false);
      expect(getLifecycleBadgeLabel(status)).toBeTruthy();
    }
  });

  it('8-11. isolates lab cache on lab switch, fails closed on null registry, and supports second discipline module without touching DashboardView', () => {
    const allModules = getRegisteredFrontendModules();

    // Lab A has plant_materials enabled, but activeLabId is Lab B -> stale Lab A cache must be rejected!
    const labAReg = makeRegistry('lab-a', { plant_materials: 'enabled' });
    const visibleForLabBWithStaleCache = resolveVisibleModules(allModules, labAReg, {
      activeLabId: 'lab-b',
      userRole: 'lab_admin',
      canAccessAdmin: true,
    });
    expect(visibleForLabBWithStaleCache.some((m) => m.tabKey === 'plant_materials')).toBe(false);

    // Fail-closed when registry is null (loading or API error)
    const visibleOnError = resolveVisibleModules(allModules, null, {
      activeLabId: 'lab-b',
      userRole: 'lab_admin',
      canAccessAdmin: true,
    });
    expect(visibleOnError.some((m) => m.tabKey === 'plant_materials')).toBe(false);
    expect(visibleOnError.some((m) => m.tabKey === 'experiments')).toBe(true);

    // Register a second discipline module dynamically without touching DashboardView.tsx
    registerFrontendModule({
      tabKey: 'analytical_chemistry',
      moduleKey: 'analytical_chemistry',
      displayName: 'Analitik Kimya (LC-MS)',
      icon: 'atom',
      route: '#/analytical-chemistry',
      requiredPermissions: [],
      requiredLifecycleStatus: ['enabled', 'disabled_readonly'],
      navigationGroup: 'discipline',
      order: 55,
      disciplineKeys: ['analytical_chemistry'],
      render: () => React.createElement('div', null, 'Analytical Chemistry'),
    });

    const chemReg = makeRegistry('lab-chem', { analytical_chemistry: 'enabled' });
    const visibleChem = resolveVisibleModules(getRegisteredFrontendModules(), chemReg, {
      activeLabId: 'lab-chem',
      userRole: 'researcher',
      canAccessAdmin: false,
    });
    expect(visibleChem.some((m) => m.tabKey === 'analytical_chemistry')).toBe(true);
    expect(visibleChem.some((m) => m.tabKey === 'plant_materials')).toBe(false);

    unregisterFrontendModule('analytical_chemistry');
  });

  it('12. renders accessible tablist/tab attributes and responsive flex-wrap CSS', async () => {
    const session: AuthSessionPayload = {
      user: {
        id: 'user-1',
        email: 'admin@agro-biotech.local',
        fullName: 'Dr. Aylin Kaya',
        isPlatformAdmin: false,
      },
      activeLab: {
        id: 'lab-1',
        code: 'GEN-01',
        name: 'Genomics Lab',
        department: 'Biotech',
        role: 'lab_admin',
      },
      memberships: [
        {
          labId: 'lab-1',
          labCode: 'GEN-01',
          labName: 'Genomics Lab',
          department: 'Biotech',
          role: 'lab_admin',
          isPrimary: true,
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(DashboardView, {
        session,
        onSwitchLab: async () => {},
        onLogout: async () => {},
      })
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-label="Modül Gezintisi"');

    const css = await fs.readFile(path.resolve(process.cwd(), 'src/styles.css'), 'utf8');
    expect(css).toContain('flex-wrap: wrap;');

    clearFrontendModulesForTest();
    expect(getRegisteredFrontendModules()).toHaveLength(0);
  });
});

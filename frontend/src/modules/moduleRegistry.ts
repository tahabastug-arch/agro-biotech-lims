import type React from 'react';
import { translate } from '../i18n/I18nContext.js';
import type { Locale, TranslationKey } from '../i18n/types.js';
import type {
  AuthSessionPayload,
  LabDisciplineItem,
  LabRegistryResponse,
  LabRole,
  ModuleLifecycleStatus,
  ProjectStatus,
  ProjectSummaryItem,
} from '../types/api.js';

export type NavigationGroup = 'core' | 'discipline' | 'governance';
export type SidebarGroupKey = 'research' | 'laboratory' | 'data_quality' | 'disciplines_admin';

export interface FrontendModuleAccessContext {
  activeLabId: string;
  userRole: LabRole;
  canAccessAdmin: boolean;
  permissions?: ReadonlySet<string>;
}

export interface FrontendModuleRenderContext {
  session: AuthSessionPayload;
  projects: ProjectSummaryItem[];
  lifecycleStatus: ModuleLifecycleStatus;
  moduleWritable: boolean;
  onNavigateTab: (tabKey: string) => void;
  onRefreshRegistry: () => Promise<void>;
  navigationState: {
    selectedPlantMaterialIdToOpen?: string;
    selectedProjectIdForSamples?: string;
    selectedSampleIdToOpen?: string;
    selectedProjectIdForExperiments?: string;
    selectedExperimentIdToOpen?: string;
    selectedExperimentIdForEln?: string;
    selectedElnEntryIdToOpen?: string;
    selectedInventoryItemIdToOpen?: string;
    selectedEquipmentIdToOpen?: string;
    selectedDatasetIdToOpen?: string;
    selectedExperimentIdForDatasets?: string;
    selectedElnEntryIdForDatasets?: string;
    selectedAnalysisIdToOpen?: string;
    selectedDatasetIdForAnalysis?: string;
    loadingProjects: boolean;
    errorMessage: string | null;
    statusFilter: ProjectStatus | '';
    searchText: string;
    activeLabDisciplines?: LabDisciplineItem[];
  };
  navigationActions: {
    setSelectedPlantMaterialIdToOpen: (id?: string) => void;
    setSelectedProjectIdForSamples: (id?: string) => void;
    setSelectedSampleIdToOpen: (id?: string) => void;
    setSelectedProjectIdForExperiments: (id?: string) => void;
    setSelectedExperimentIdToOpen: (id?: string) => void;
    setSelectedExperimentIdForEln: (id?: string) => void;
    setSelectedElnEntryIdToOpen: (id?: string) => void;
    setSelectedInventoryItemIdToOpen: (id?: string) => void;
    setSelectedEquipmentIdToOpen: (id?: string) => void;
    setSelectedDatasetIdToOpen: (id?: string) => void;
    setSelectedExperimentIdForDatasets: (id?: string) => void;
    setSelectedElnEntryIdForDatasets: (id?: string) => void;
    setSelectedAnalysisIdToOpen: (id?: string) => void;
    setSelectedDatasetIdForAnalysis: (id?: string) => void;
    setStatusFilter: (status: ProjectStatus | '') => void;
    setSearchText: (text: string) => void;
    handleViewProjectSamples: (projectId: string) => void;
    handleViewProjectExperiments: (projectId: string) => void;
    handleNavigateToExperiment: (experimentId: string) => void;
    handleNavigateToSample: (sampleId: string) => void;
    renderProjectsSection: () => React.ReactNode;
  };
}

export interface FrontendModuleNavItem {
  tabKey: string;
  moduleKey: string;
  displayName: string;
  displayNameKey?: TranslationKey;
  description?: string;
  descriptionKey?: TranslationKey;
  icon: string;
  route: string;
  requiredPermissions: string[];
  requiredLifecycleStatus: ModuleLifecycleStatus[];
  navigationGroup: NavigationGroup;
  sidebarGroup?: SidebarGroupKey;
  order: number;
  disciplineKeys: string[];
  badgeCount?: (ctx: { projectsCount: number }) => number | undefined;
  isAccessible?: (ctx: FrontendModuleAccessContext) => boolean;
  render: (ctx: FrontendModuleRenderContext) => React.ReactNode;
}

export interface ResolvedModuleNavItem extends FrontendModuleNavItem {
  lifecycleStatus: ModuleLifecycleStatus;
  moduleWritable: boolean;
}

const registeredModules = new Map<string, FrontendModuleNavItem>();

export function registerFrontendModule(item: FrontendModuleNavItem): void {
  registeredModules.set(item.tabKey, item);
}

export function unregisterFrontendModule(tabKey: string): void {
  registeredModules.delete(tabKey);
}

export function getRegisteredFrontendModules(): FrontendModuleNavItem[] {
  return Array.from(registeredModules.values()).sort((a, b) => a.order - b.order);
}

export function clearFrontendModulesForTest(): void {
  registeredModules.clear();
}

export function resolveModuleDisplayName(
  item: Pick<FrontendModuleNavItem, 'displayName' | 'displayNameKey'>,
  locale: Locale = 'tr'
): string {
  if (item.displayNameKey) {
    return translate(locale, item.displayNameKey);
  }
  return item.displayName;
}

export function resolveModuleDescription(
  item: Pick<FrontendModuleNavItem, 'description' | 'descriptionKey'>,
  locale: Locale = 'tr'
): string {
  if (item.descriptionKey) {
    return translate(locale, item.descriptionKey);
  }
  return item.description ?? '';
}

export function resolveSidebarGroupLabel(
  groupKey: SidebarGroupKey,
  locale: Locale = 'tr'
): string {
  const keyMap: Record<SidebarGroupKey, TranslationKey> = {
    research: 'nav.group.research',
    laboratory: 'nav.group.laboratory',
    data_quality: 'nav.group.data_quality',
    disciplines_admin: 'nav.group.disciplines_admin',
  };
  return translate(locale, keyMap[groupKey]);
}

export function getLifecycleBadgeLabel(
  status: ModuleLifecycleStatus,
  locale: Locale = 'tr'
): string | null {
  switch (status) {
    case 'disabled_readonly':
      return translate(locale, 'nav.lifecycle.disabled_readonly');
    case 'deprecated_readonly':
      return translate(locale, 'nav.lifecycle.deprecated_readonly');
    case 'upgrade_required':
      return translate(locale, 'nav.lifecycle.upgrade_required');
    case 'incompatible_version':
      return translate(locale, 'nav.lifecycle.incompatible_version');
    case 'uninitialized':
      return translate(locale, 'nav.lifecycle.uninitialized');
    case 'enabled':
    default:
      return null;
  }
}

export function resolveVisibleModules(
  modules: FrontendModuleNavItem[],
  labRegistry: LabRegistryResponse | null,
  accessCtx: FrontendModuleAccessContext,
  locale: Locale = 'tr'
): ResolvedModuleNavItem[] {
  // Never reuse a previous lab's registry cache when activeLabId changes
  const validRegistry =
    labRegistry && labRegistry.labId === accessCtx.activeLabId ? labRegistry : null;

  const statusMap = new Map<string, ModuleLifecycleStatus>(
    validRegistry?.modules.map((m) => [m.moduleKey, m.lifecycleStatus]) ?? []
  );

  const visible: ResolvedModuleNavItem[] = [];

  for (const item of [...modules].sort((a, b) => a.order - b.order)) {
    if (item.isAccessible && !item.isAccessible(accessCtx)) {
      continue;
    }

    if (
      item.requiredPermissions.length > 0 &&
      accessCtx.permissions &&
      !item.requiredPermissions.every((perm) => accessCtx.permissions!.has(perm))
    ) {
      continue;
    }

    const localizedDisplayName = resolveModuleDisplayName(item, locale);
    const localizedDescription = resolveModuleDescription(item, locale);

    // Fail-closed: if registry is loading or failed, never expose discipline modules
    if (!validRegistry) {
      if (item.navigationGroup === 'discipline') {
        continue;
      }
      visible.push({
        ...item,
        displayName: localizedDisplayName,
        description: localizedDescription,
        lifecycleStatus: 'enabled',
        moduleWritable: true,
      });
      continue;
    }

    const lifecycleStatus = statusMap.get(item.moduleKey) ?? 'uninitialized';

    if (!item.requiredLifecycleStatus.includes(lifecycleStatus)) {
      continue;
    }

    visible.push({
      ...item,
      displayName: localizedDisplayName,
      description: localizedDescription,
      lifecycleStatus,
      moduleWritable: lifecycleStatus === 'enabled',
    });
  }

  return visible;
}

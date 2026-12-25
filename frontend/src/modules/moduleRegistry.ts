import type React from 'react';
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

export function getLifecycleBadgeLabel(status: ModuleLifecycleStatus): string | null {
  switch (status) {
    case 'disabled_readonly':
      return 'Salt-Okunur';
    case 'deprecated_readonly':
      return 'Kullanımdan Kaldırıldı (Salt-Okunur)';
    case 'upgrade_required':
      return 'Güncelleme Gerekli';
    case 'incompatible_version':
      return 'Uyumsuz Sürüm';
    case 'uninitialized':
      return 'Etkin Değil';
    case 'enabled':
    default:
      return null;
  }
}

export function resolveVisibleModules(
  modules: FrontendModuleNavItem[],
  labRegistry: LabRegistryResponse | null,
  accessCtx: FrontendModuleAccessContext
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

    // Fail-closed: if registry is loading or failed, never expose discipline modules
    if (!validRegistry) {
      if (item.navigationGroup === 'discipline') {
        continue;
      }
      visible.push({
        ...item,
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
      lifecycleStatus,
      moduleWritable: lifecycleStatus === 'enabled',
    });
  }

  return visible;
}

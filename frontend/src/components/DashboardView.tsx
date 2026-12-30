import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAdminCapabilitiesApi,
  fetchLabRegistryApi,
  fetchProjects,
} from '../api/client.js';
import { registerCoreModules } from '../modules/coreModules.js';
import {
  getRegisteredFrontendModules,
  resolveVisibleModules,
} from '../modules/moduleRegistry.js';
import { registerAnalyticalChemistryModule } from '../modules/analyticalChemistryModule.js';
import { registerMolecularBiologyModule } from '../modules/molecularBiologyModule.js';
import { registerPlantMaterialsModule } from '../modules/plantMaterialsModule.js';
import { useTheme } from '../hooks/useTheme.js';
import { useI18n } from '../i18n/index.js';
import { ProjectsSection } from './ProjectsSection.js';
import { QuickScanModal } from './QuickScanModal.js';
import { CommandPalette } from './ui/CommandPalette.js';
import {
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  SidebarNav,
} from './ui/SidebarNav.js';
import { TopBar } from './ui/TopBar.js';
import type {
  AuthSessionPayload,
  LabRegistryResponse,
  ProjectStatus,
  ProjectSummaryItem,
  ScanResolvedMatch,
  UnifiedNotificationItem,
} from '../types/api.js';

registerCoreModules();
registerPlantMaterialsModule();
registerAnalyticalChemistryModule();
registerMolecularBiologyModule();

interface DashboardViewProps {
  session: AuthSessionPayload;
  onSwitchLab: (labId: string) => Promise<void>;
  onLogout: () => Promise<void>;
}

function readStoredSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage?.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  session,
  onSwitchLab,
  onLogout,
}) => {
  const { theme, toggleTheme } = useTheme();
  const { locale, t } = useI18n();
  const [activeTab, setActiveTab] = useState<string>('experiments');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readStoredSidebarCollapsed()
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [quickScanOpen, setQuickScanOpen] = useState(false);
  const [canAccessAdmin, setCanAccessAdmin] = useState(
    session.activeLab.role === 'lab_admin' || session.activeLab.role === 'principal_investigator'
  );
  const [labRegistry, setLabRegistry] = useState<LabRegistryResponse | null>(null);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const registryRequestSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  const handleToggleSidebar = useCallback(() => {
    const isNarrowViewport =
      typeof window !== 'undefined' &&
      typeof window.innerWidth === 'number' &&
      window.innerWidth > 0 &&
      window.innerWidth < 1024;
    if (isNarrowViewport) {
      setMobileSidebarOpen((prev) => !prev);
      return;
    }
    setSidebarCollapsed((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage?.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
        } catch {
          // Ignore storage write errors
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', handleGlobalKeyDown);
    }
    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('keydown', handleGlobalKeyDown);
      }
    };
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      registryRequestSeqRef.current += 1;
    };
  }, []);

  const loadLabRegistry = useCallback(async () => {
    const requestSeq = ++registryRequestSeqRef.current;
    const expectedLabId = session.activeLab.id;
    setRegistryError(null);
    try {
      const data = await fetchLabRegistryApi();
      if (!isMountedRef.current || registryRequestSeqRef.current !== requestSeq || data.labId !== expectedLabId) {
        return;
      }
      setLabRegistry(data);
    } catch (err) {
      if (!isMountedRef.current || registryRequestSeqRef.current !== requestSeq) {
        return;
      }
      // Fail-closed: never fall back to previous lab cache or assume modules are enabled
      setLabRegistry(null);
      setRegistryError(
        err instanceof Error ? err.message : t('nav.registryLoadError')
      );
    }
  }, [session.activeLab.id, t]);

  useEffect(() => {
    setLabRegistry(null);
    void loadLabRegistry();
  }, [loadLabRegistry]);

  useEffect(() => {
    void fetchAdminCapabilitiesApi()
      .then((res) => setCanAccessAdmin(res.capabilities.canAccessAdminPanel))
      .catch(() => {
        setCanAccessAdmin(
          session.activeLab.role === 'lab_admin' || session.activeLab.role === 'principal_investigator'
        );
      });
  }, [session.activeLab.id, session.activeLab.role]);

  const [selectedPlantMaterialIdToOpen, setSelectedPlantMaterialIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedProjectIdForSamples, setSelectedProjectIdForSamples] = useState<
    string | undefined
  >(undefined);
  const [selectedSampleIdToOpen, setSelectedSampleIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedProjectIdForExperiments, setSelectedProjectIdForExperiments] =
    useState<string | undefined>(undefined);
  const [selectedExperimentIdToOpen, setSelectedExperimentIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedExperimentIdForEln, setSelectedExperimentIdForEln] = useState<
    string | undefined
  >(undefined);
  const [selectedElnEntryIdToOpen, setSelectedElnEntryIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedInventoryItemIdToOpen, setSelectedInventoryItemIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedEquipmentIdToOpen, setSelectedEquipmentIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedDatasetIdToOpen, setSelectedDatasetIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedExperimentIdForDatasets, setSelectedExperimentIdForDatasets] = useState<
    string | undefined
  >(undefined);
  const [selectedElnEntryIdForDatasets, setSelectedElnEntryIdForDatasets] = useState<
    string | undefined
  >(undefined);
  const [selectedAnalysisIdToOpen, setSelectedAnalysisIdToOpen] = useState<
    string | undefined
  >(undefined);
  const [selectedDatasetIdForAnalysis, setSelectedDatasetIdForAnalysis] = useState<
    string | undefined
  >(undefined);

  const [projects, setProjects] = useState<ProjectSummaryItem[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ProjectStatus | ''>('');
  const [searchText, setSearchText] = useState('');
  const [switchingLab, setSwitchingLab] = useState(false);
  const [expandedDisciplinesProjectId, setExpandedDisciplinesProjectId] = useState<
    string | undefined
  >(undefined);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    setErrorMessage(null);
    try {
      const response = await fetchProjects({
        status: statusFilter,
        search: searchText,
      });
      setProjects(response.projects);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('projects.loadError')
      );
    } finally {
      setLoadingProjects(false);
    }
  }, [statusFilter, searchText, session.activeLab.id, t]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const visibleModules = useMemo(
    () =>
      resolveVisibleModules(
        getRegisteredFrontendModules(),
        labRegistry,
        {
          activeLabId: session.activeLab.id,
          userRole: session.activeLab.role,
          canAccessAdmin,
        },
        locale
      ),
    [labRegistry, session.activeLab.id, session.activeLab.role, canAccessAdmin, locale]
  );

  // Guard activeTab if current module is no longer visible (e.g., lab switched)
  useEffect(() => {
    if (visibleModules.length === 0) return;
    const isStillVisible = visibleModules.some((m) => m.tabKey === activeTab);
    if (!isStillVisible) {
      const fallback = visibleModules.find((m) => m.tabKey === 'experiments') ?? visibleModules[0];
      if (fallback) {
        setActiveTab(fallback.tabKey);
      }
    }
  }, [visibleModules, activeTab]);

  const switchToLab = useCallback(
    async (targetLabId: string) => {
      if (targetLabId === session.activeLab.id) return;
      setSwitchingLab(true);
      setErrorMessage(null);
      setLabRegistry(null);
      setSelectedProjectIdForSamples(undefined);
      setSelectedProjectIdForExperiments(undefined);
      setSelectedExperimentIdToOpen(undefined);
      setSelectedSampleIdToOpen(undefined);
      setSelectedPlantMaterialIdToOpen(undefined);
      setExpandedDisciplinesProjectId(undefined);
      try {
        await onSwitchLab(targetLabId);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : t('topbar.labSwitchError')
        );
      } finally {
        setSwitchingLab(false);
      }
    },
    [session.activeLab.id, onSwitchLab, t]
  );

  const handleViewProjectSamples = (projectId: string) => {
    setSelectedProjectIdForSamples(projectId);
    setSelectedSampleIdToOpen(undefined);
    setActiveTab('samples');
  };

  const handleSelectTab = useCallback((tabKey: string) => {
    setSelectedPlantMaterialIdToOpen(undefined);
    setSelectedSampleIdToOpen(undefined);
    setSelectedExperimentIdToOpen(undefined);
    setSelectedElnEntryIdToOpen(undefined);
    setSelectedInventoryItemIdToOpen(undefined);
    setSelectedEquipmentIdToOpen(undefined);
    setSelectedDatasetIdToOpen(undefined);
    setSelectedAnalysisIdToOpen(undefined);
    setActiveTab(tabKey);
  }, []);

  const handleViewProjectExperiments = (projectId: string) => {
    setSelectedProjectIdForExperiments(projectId);
    setSelectedExperimentIdToOpen(undefined);
    setActiveTab('experiments');
  };

  const handleNavigateToExperiment = (experimentId: string) => {
    setSelectedExperimentIdToOpen(experimentId);
    setActiveTab('experiments');
  };

  const handleNavigateToSample = (sampleId: string) => {
    setSelectedSampleIdToOpen(sampleId);
    setActiveTab('samples');
  };

  const handleScanMatch = useCallback((match: ScanResolvedMatch) => {
    if (match.entityType === 'sample') {
      setSelectedSampleIdToOpen(match.entityId);
      setActiveTab('samples');
    } else if (match.entityType === 'inventory_lot') {
      setSelectedInventoryItemIdToOpen(match.parentEntityId ?? match.entityId);
      setActiveTab('inventory');
    } else if (match.entityType === 'storage_container') {
      setActiveTab('inventory');
    } else if (match.entityType === 'in_vitro_culture') {
      setSelectedPlantMaterialIdToOpen(match.parentEntityId ?? match.entityId);
      setActiveTab('plant_materials');
    } else if (match.entityType === 'equipment') {
      setSelectedEquipmentIdToOpen(match.entityId);
      setActiveTab('equipment');
    }
  }, []);

  const handleNavigateNotification = useCallback((item: UnifiedNotificationItem) => {
    if (item.category === 'inventory') {
      if (item.entityId) setSelectedInventoryItemIdToOpen(item.entityId);
      setActiveTab('inventory');
    } else if (item.category === 'equipment') {
      if (item.entityId) setSelectedEquipmentIdToOpen(item.entityId);
      setActiveTab('equipment');
    } else if (item.category === 'plant_storage') {
      if (item.entityId) setSelectedPlantMaterialIdToOpen(item.entityId);
      setActiveTab('plant_materials');
    } else if (item.category === 'quality') {
      setActiveTab('quality');
    } else if (item.category === 'admin') {
      setActiveTab('admin');
    } else {
      setActiveTab(item.moduleTab || 'ops');
    }
  }, []);

  const handleProjectSaved = useCallback(
    async (savedProject: ProjectSummaryItem, isNew: boolean) => {
      setProjects((prev) => {
        if (isNew) {
          const filtered = prev.filter((p) => p.id !== savedProject.id);
          return [...filtered, savedProject].sort((a, b) => a.code.localeCompare(b.code));
        }
        return prev.map((p) => (p.id === savedProject.id ? savedProject : p));
      });
      await loadProjects();
    },
    [loadProjects]
  );

  const renderProjectsSection = () => (
    <ProjectsSection
      session={session}
      projects={projects}
      loadingProjects={loadingProjects}
      errorMessage={errorMessage}
      statusFilter={statusFilter}
      searchText={searchText}
      activeLabDisciplines={labRegistry?.disciplines ?? []}
      expandedDisciplinesProjectId={expandedDisciplinesProjectId}
      onStatusFilterChange={setStatusFilter}
      onSearchTextChange={setSearchText}
      onToggleDisciplines={(projectId) =>
        setExpandedDisciplinesProjectId((prev) => (prev === projectId ? undefined : projectId))
      }
      onViewProjectExperiments={handleViewProjectExperiments}
      onViewProjectSamples={handleViewProjectSamples}
      onProjectSaved={handleProjectSaved}
    />
  );

  const activeModule = visibleModules.find((m) => m.tabKey === activeTab) ?? visibleModules[0];

  return (
    <div className="dashboard-layout">
      <SidebarNav
        session={session}
        modules={visibleModules}
        activeTabKey={activeModule?.tabKey ?? activeTab}
        projectsCount={projects.length}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        switchingLab={switchingLab}
        theme={theme}
        onSelectTab={handleSelectTab}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onLabChange={(labId) => {
          void switchToLab(labId);
        }}
        onToggleTheme={toggleTheme}
        onLogout={() => {
          void onLogout();
        }}
      />

      <div className="app-main-column">
        <TopBar
          session={session}
          activeSectionTitle={activeModule?.displayName ?? t('nav.workspaceFallback')}
          sidebarCollapsed={sidebarCollapsed}
          theme={theme}
          onToggleSidebar={handleToggleSidebar}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onOpenQuickScan={() => setQuickScanOpen(true)}
          onNavigateNotification={handleNavigateNotification}
          onToggleTheme={toggleTheme}
        />

        <main className="dashboard-main">
          {registryError && (
            <div className="error-banner dashboard-registry-error" role="alert">
              {t('nav.registryErrorBanner', { error: registryError })}
            </div>
          )}

          {activeModule?.render({
            session,
            projects,
            lifecycleStatus: activeModule.lifecycleStatus,
            moduleWritable: activeModule.moduleWritable,
            onNavigateTab: setActiveTab,
            onRefreshRegistry: loadLabRegistry,
            navigationState: {
              selectedPlantMaterialIdToOpen,
              selectedProjectIdForSamples,
              selectedSampleIdToOpen,
              selectedProjectIdForExperiments,
              selectedExperimentIdToOpen,
              selectedExperimentIdForEln,
              selectedElnEntryIdToOpen,
              selectedInventoryItemIdToOpen,
              selectedEquipmentIdToOpen,
              selectedDatasetIdToOpen,
              selectedExperimentIdForDatasets,
              selectedElnEntryIdForDatasets,
              selectedAnalysisIdToOpen,
              selectedDatasetIdForAnalysis,
              loadingProjects,
              errorMessage,
              statusFilter,
              searchText,
              activeLabDisciplines: labRegistry?.disciplines ?? [],
            },
            navigationActions: {
              setSelectedPlantMaterialIdToOpen,
              setSelectedProjectIdForSamples,
              setSelectedSampleIdToOpen,
              setSelectedProjectIdForExperiments,
              setSelectedExperimentIdToOpen,
              setSelectedExperimentIdForEln,
              setSelectedElnEntryIdToOpen,
              setSelectedInventoryItemIdToOpen,
              setSelectedEquipmentIdToOpen,
              setSelectedDatasetIdToOpen,
              setSelectedExperimentIdForDatasets,
              setSelectedElnEntryIdForDatasets,
              setSelectedAnalysisIdToOpen,
              setSelectedDatasetIdForAnalysis,
              setStatusFilter,
              setSearchText,
              handleViewProjectSamples,
              handleViewProjectExperiments,
              handleNavigateToExperiment,
              handleNavigateToSample,
              renderProjectsSection,
            },
          })}
        </main>
      </div>

      <CommandPalette
        open={commandPaletteOpen}
        modules={visibleModules}
        activeTabKey={activeModule?.tabKey ?? activeTab}
        memberships={session.memberships}
        activeLabId={session.activeLab.id}
        theme={theme}
        onClose={() => setCommandPaletteOpen(false)}
        onSelectModule={handleSelectTab}
        onSwitchLab={(labId) => {
          void switchToLab(labId);
        }}
        onToggleTheme={toggleTheme}
        onOpenQuickScan={() => setQuickScanOpen(true)}
      />

      <QuickScanModal
        open={quickScanOpen}
        onClose={() => setQuickScanOpen(false)}
        onSelectMatch={handleScanMatch}
      />
    </div>
  );
};

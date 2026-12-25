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
import { registerPlantMaterialsModule } from '../modules/plantMaterialsModule.js';
import { useTheme } from '../hooks/useTheme.js';
import { DisciplineAssignmentPanel } from './DisciplineAssignmentPanel.js';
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
} from '../types/api.js';

registerCoreModules();
registerPlantMaterialsModule();
registerAnalyticalChemistryModule();

interface DashboardViewProps {
  session: AuthSessionPayload;
  onSwitchLab: (labId: string) => Promise<void>;
  onLogout: () => Promise<void>;
}

const STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: 'Planlama',
  active: 'Aktif Yürütülüyor',
  on_hold: 'Askıda',
  completed: 'Tamamlandı',
  archived: 'Arşivlendi',
};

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
  const [activeTab, setActiveTab] = useState<string>('experiments');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readStoredSidebarCollapsed()
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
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
        err instanceof Error ? err.message : 'Modül kayıt defteri yüklenemedi.'
      );
    }
  }, [session.activeLab.id]);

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
        err instanceof Error ? err.message : 'Projeler yüklenirken hata oluştu.'
      );
    } finally {
      setLoadingProjects(false);
    }
  }, [statusFilter, searchText, session.activeLab.id]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const visibleModules = useMemo(
    () =>
      resolveVisibleModules(getRegisteredFrontendModules(), labRegistry, {
        activeLabId: session.activeLab.id,
        userRole: session.activeLab.role,
        canAccessAdmin,
      }),
    [labRegistry, session.activeLab.id, session.activeLab.role, canAccessAdmin]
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
          err instanceof Error ? err.message : 'Laboratuvar bağlamı değiştirilemedi.'
        );
      } finally {
        setSwitchingLab(false);
      }
    },
    [session.activeLab.id, onSwitchLab]
  );

  const handleViewProjectSamples = (projectId: string) => {
    setSelectedProjectIdForSamples(projectId);
    setSelectedSampleIdToOpen(undefined);
    setActiveTab('samples');
  };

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

  const renderProjectsSection = () => (
    <section className="projects-section">
      <div className="section-header">
        <div>
          <h3>Erişim Yetkiniz Olan Araştırma Projeleri ({projects.length})</h3>
          <p className="section-subtitle">
            Yalnızca aktif laboratuvarınızda görmeye yetkili olduğunuz projeler
            listelenmektedir.
          </p>
        </div>

        <div className="filter-bar">
          <input
            type="search"
            placeholder="Proje kodu, başlık veya araştırma alanı ara..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            className="search-input"
          />

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ProjectStatus | '')}
            className="status-select"
          >
            <option value="">Tüm Durumlar</option>
            <option value="active">Aktif Yürütülüyor</option>
            <option value="planning">Planlama</option>
            <option value="on_hold">Askıda</option>
            <option value="completed">Tamamlandı</option>
            <option value="archived">Arşivlendi</option>
          </select>
        </div>
      </div>

      {errorMessage && (
        <div className="error-banner" role="alert">
          {errorMessage}
        </div>
      )}

      {loadingProjects ? (
        <div className="empty-state">Projeler yükleniyor...</div>
      ) : projects.length === 0 ? (
        <div className="empty-state">
          Bu laboratuvar bağlamında veya filtrede erişim yetkiniz olan proje bulunamadı.
        </div>
      ) : (
        <div className="project-grid">
          {projects.map((project) => (
            <article key={project.id} className="project-card">
              <div className="project-card-top">
                <span className="project-code">{project.code}</span>
                <div className="project-badges">
                  <span className={`badge status-${project.status}`}>
                    {STATUS_LABELS[project.status]}
                  </span>
                  <span className={`badge access-${project.accessLevel}`}>
                    {project.accessLevel === 'restricted'
                      ? 'Kısıtlı Proje Ekibi'
                      : 'Laboratuvar Geneli'}
                  </span>
                </div>
              </div>

              <h4 className="project-title">{project.title}</h4>
              {project.summary && (
                <p className="project-summary">{project.summary}</p>
              )}

              <dl className="project-meta-grid">
                <div>
                  <dt>Hedef Tür / Konu</dt>
                  <dd>{project.cropSpecies ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Araştırma Alanı</dt>
                  <dd>{project.researchArea}</dd>
                </div>
                <div>
                  <dt>Proje Yürütücüsü (PI)</dt>
                  <dd>{project.leadResearcher.fullName}</dd>
                </div>
                <div>
                  <dt>Takvim</dt>
                  <dd>
                    {project.startDate ?? '—'} → {project.targetEndDate ?? '—'}
                  </dd>
                </div>
              </dl>

              <div className="project-card-footer">
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => handleViewProjectExperiments(project.id)}
                >
                  Proje Deneylerini Görüntüle →
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => handleViewProjectSamples(project.id)}
                >
                  Proje Numunelerini Görüntüle →
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  aria-expanded={expandedDisciplinesProjectId === project.id}
                  onClick={() =>
                    setExpandedDisciplinesProjectId((prev) =>
                      prev === project.id ? undefined : project.id
                    )
                  }
                >
                  {expandedDisciplinesProjectId === project.id
                    ? 'Disiplinleri Gizle'
                    : 'Disiplinler'}
                </button>
              </div>
              {expandedDisciplinesProjectId === project.id && (
                <DisciplineAssignmentPanel
                  entityType="project"
                  entityId={project.id}
                  entityLabel={project.title}
                  activeLabDisciplines={labRegistry?.disciplines ?? []}
                  canEdit={
                    session.activeLab.role === 'lab_admin' ||
                    session.activeLab.role === 'principal_investigator'
                  }
                />
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );

  const activeModule = visibleModules.find((m) => m.tabKey === activeTab) ?? visibleModules[0];

  return (
    <div className="dashboard-layout">
      <TopBar
        session={session}
        activeSectionTitle={activeModule?.displayName ?? 'Çalışma Alanı'}
        sidebarCollapsed={sidebarCollapsed}
        switchingLab={switchingLab}
        theme={theme}
        onToggleSidebar={handleToggleSidebar}
        onLabChange={(labId) => {
          void switchToLab(labId);
        }}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onToggleTheme={toggleTheme}
        onLogout={() => {
          void onLogout();
        }}
      />

      <div className="app-shell-body">
        <SidebarNav
          modules={visibleModules}
          activeTabKey={activeModule?.tabKey ?? activeTab}
          projectsCount={projects.length}
          collapsed={sidebarCollapsed}
          mobileOpen={mobileSidebarOpen}
          onSelectTab={setActiveTab}
          onCloseMobile={() => setMobileSidebarOpen(false)}
        />

        <main className="dashboard-main">
          {registryError && (
            <div className="error-banner" role="alert" style={{ marginBottom: '1rem' }}>
              Modül yapılandırması alınamadı ({registryError}). Güvenlik gereği disipline özgü modüller gizlendi.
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
        onSelectModule={setActiveTab}
        onSwitchLab={(labId) => {
          void switchToLab(labId);
        }}
        onToggleTheme={toggleTheme}
      />
    </div>
  );
};

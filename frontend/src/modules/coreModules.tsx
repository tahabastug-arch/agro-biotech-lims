import React from 'react';
import { ActivitiesSection } from '../components/ActivitiesSection.js';
import { AdminSection } from '../components/AdminSection.js';
import { DataSummaryExportSection } from '../components/DataSummaryExportSection.js';
import { DatasetsSection } from '../components/DatasetsSection.js';
import { ElnSection } from '../components/ElnSection.js';
import { EquipmentSection } from '../components/EquipmentSection.js';
import { ExperimentManagementSection } from '../components/ExperimentManagementSection.js';
import { InventorySection } from '../components/InventorySection.js';
import { QualitySection } from '../components/QualitySection.js';
import { SampleManagementSection } from '../components/SampleManagementSection.js';
import { WorkflowsSection } from '../components/WorkflowsSection.js';
import { WorklistsSection } from '../components/WorklistsSection.js';
import { registerFrontendModule } from './moduleRegistry.js';

let coreRegistered = false;

export function registerCoreModules(): void {
  if (coreRegistered) {
    return;
  }

  registerFrontendModule({
    tabKey: 'workflows',
    moduleKey: 'core_projects',
    displayName: 'Araştırma İş Akışları',
    displayNameKey: 'modules.workflows.name',
    descriptionKey: 'modules.workflows.desc',
    icon: 'workflow',
    route: '#/workflows',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'research',
    order: 10,
    disciplineKeys: [],
    render: ({ session, projects }) => (
      <WorkflowsSection
        projects={projects}
        canMutate={session.activeLab.role !== 'viewer'}
        isAdmin={session.activeLab.role === 'lab_admin'}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'experiments',
    moduleKey: 'core_experiments',
    displayName: 'Deney Yönetimi',
    displayNameKey: 'modules.experiments.name',
    descriptionKey: 'modules.experiments.desc',
    icon: 'flask',
    route: '#/experiments',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'research',
    order: 20,
    disciplineKeys: [],
    render: ({ session, projects, navigationState, navigationActions, onNavigateTab }) => (
      <ExperimentManagementSection
        session={session}
        projects={projects}
        initialProjectFilter={navigationState.selectedProjectIdForExperiments}
        initialExperimentId={navigationState.selectedExperimentIdToOpen}
        onClearInitialFilters={() => {
          navigationActions.setSelectedProjectIdForExperiments(undefined);
          navigationActions.setSelectedExperimentIdToOpen(undefined);
        }}
        onNavigateToSample={(sampleId) => navigationActions.handleNavigateToSample(sampleId)}
        onNavigateToEln={(expId, entryId) => {
          navigationActions.setSelectedExperimentIdForEln(expId);
          navigationActions.setSelectedElnEntryIdToOpen(entryId);
          onNavigateTab('eln');
        }}
        onNavigateToInventory={(itemId) => {
          navigationActions.setSelectedInventoryItemIdToOpen(itemId);
          onNavigateTab('inventory');
        }}
        onNavigateToEquipment={(equipmentId) => {
          navigationActions.setSelectedEquipmentIdToOpen(equipmentId);
          onNavigateTab('equipment');
        }}
        onNavigateToDataset={(datasetId) => {
          navigationActions.setSelectedDatasetIdToOpen(datasetId);
          onNavigateTab('datasets');
        }}
        onNavigateToAnalysis={(analysisId) => {
          navigationActions.setSelectedAnalysisIdToOpen(analysisId);
          onNavigateTab('analyses');
        }}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'eln',
    moduleKey: 'core_eln',
    displayName: 'Laboratuvar Defteri (ELN)',
    displayNameKey: 'modules.eln.name',
    descriptionKey: 'modules.eln.desc',
    icon: 'notebook',
    route: '#/eln',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'research',
    order: 30,
    disciplineKeys: [],
    render: ({ session, navigationState, navigationActions, onNavigateTab }) => (
      <ElnSection
        activeLab={session.activeLab}
        initialExperimentId={navigationState.selectedExperimentIdForEln}
        initialEntryId={navigationState.selectedElnEntryIdToOpen}
        onClearInitialFilters={() => {
          navigationActions.setSelectedExperimentIdForEln(undefined);
          navigationActions.setSelectedElnEntryIdToOpen(undefined);
        }}
        onNavigateToExperiment={(expId) => navigationActions.handleNavigateToExperiment(expId)}
        onNavigateToSample={(sampleId) => navigationActions.handleNavigateToSample(sampleId)}
        onNavigateToInventory={(itemId) => {
          navigationActions.setSelectedInventoryItemIdToOpen(itemId);
          onNavigateTab('inventory');
        }}
        onNavigateToEquipment={(equipmentId) => {
          navigationActions.setSelectedEquipmentIdToOpen(equipmentId);
          onNavigateTab('equipment');
        }}
        onNavigateToDataset={(datasetId) => {
          navigationActions.setSelectedDatasetIdToOpen(datasetId);
          onNavigateTab('datasets');
        }}
        onCreateDatasetFromEln={(elnEntryId, expId) => {
          navigationActions.setSelectedElnEntryIdForDatasets(elnEntryId);
          navigationActions.setSelectedExperimentIdForDatasets(expId);
          navigationActions.setSelectedDatasetIdToOpen(undefined);
          onNavigateTab('datasets');
        }}
        onNavigateToAnalysis={(analysisId) => {
          navigationActions.setSelectedAnalysisIdToOpen(analysisId);
          onNavigateTab('analyses');
        }}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'samples',
    moduleKey: 'core_samples',
    displayName: 'Numune Yönetimi',
    displayNameKey: 'modules.samples.name',
    descriptionKey: 'modules.samples.desc',
    icon: 'vial',
    route: '#/samples',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'laboratory',
    order: 40,
    disciplineKeys: [],
    render: ({ session, projects, navigationState, navigationActions, onNavigateTab }) => (
      <SampleManagementSection
        session={session}
        projects={projects}
        initialProjectFilter={navigationState.selectedProjectIdForSamples}
        initialSampleId={navigationState.selectedSampleIdToOpen}
        onClearInitialProjectFilter={() => {
          navigationActions.setSelectedProjectIdForSamples(undefined);
          navigationActions.setSelectedSampleIdToOpen(undefined);
        }}
        onNavigateToExperiment={(expId) => navigationActions.handleNavigateToExperiment(expId)}
        onNavigateToEln={(expId, entryId) => {
          navigationActions.setSelectedExperimentIdForEln(expId);
          navigationActions.setSelectedElnEntryIdToOpen(entryId);
          onNavigateTab('eln');
        }}
        onNavigateToDataset={(datasetId) => {
          navigationActions.setSelectedDatasetIdToOpen(datasetId);
          onNavigateTab('datasets');
        }}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'worklists',
    moduleKey: 'core_samples',
    displayName: 'Çalışma Listeleri',
    displayNameKey: 'modules.worklists.name',
    descriptionKey: 'modules.worklists.desc',
    icon: 'grid',
    route: '#/worklists',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'laboratory',
    order: 55,
    disciplineKeys: [],
    render: ({ session, projects }) => (
      <WorklistsSection
        activeLab={session.activeLab}
        projects={projects}
        canWrite={session.activeLab.role !== 'viewer'}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'inventory',
    moduleKey: 'core_samples',
    displayName: 'Stok Yönetimi',
    displayNameKey: 'modules.inventory.name',
    descriptionKey: 'modules.inventory.desc',
    icon: 'boxes',
    route: '#/inventory',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'laboratory',
    order: 60,
    disciplineKeys: [],
    render: ({ session, navigationState, navigationActions, onNavigateTab }) => (
      <InventorySection
        activeLab={session.activeLab}
        initialItemId={navigationState.selectedInventoryItemIdToOpen}
        onClearInitialFilters={() => navigationActions.setSelectedInventoryItemIdToOpen(undefined)}
        onNavigateToExperiment={(expId) => navigationActions.handleNavigateToExperiment(expId)}
        onNavigateToEln={(expId, entryId) => {
          navigationActions.setSelectedExperimentIdForEln(expId);
          navigationActions.setSelectedElnEntryIdToOpen(entryId);
          onNavigateTab('eln');
        }}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'equipment',
    moduleKey: 'core_experiments',
    displayName: 'Cihaz Yönetimi',
    displayNameKey: 'modules.equipment.name',
    descriptionKey: 'modules.equipment.desc',
    icon: 'microscope',
    route: '#/equipment',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'laboratory',
    order: 70,
    disciplineKeys: [],
    render: ({ session, navigationState, navigationActions, onNavigateTab }) => (
      <EquipmentSection
        activeLab={session.activeLab}
        initialEquipmentId={navigationState.selectedEquipmentIdToOpen}
        onClearInitialFilters={() => navigationActions.setSelectedEquipmentIdToOpen(undefined)}
        onNavigateToExperiment={(expId) => navigationActions.handleNavigateToExperiment(expId)}
        onNavigateToEln={(expId, entryId) => {
          navigationActions.setSelectedExperimentIdForEln(expId);
          navigationActions.setSelectedElnEntryIdToOpen(entryId);
          onNavigateTab('eln');
        }}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'datasets',
    moduleKey: 'core_datasets',
    displayName: 'Bilimsel Veri',
    displayNameKey: 'modules.datasets.name',
    descriptionKey: 'modules.datasets.desc',
    icon: 'database',
    route: '#/datasets',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'data_quality',
    order: 80,
    disciplineKeys: [],
    render: ({ session, navigationState, navigationActions, onNavigateTab }) => (
      <DatasetsSection
        activeLab={session.activeLab}
        initialDatasetId={navigationState.selectedDatasetIdToOpen}
        initialExperimentId={navigationState.selectedExperimentIdForDatasets}
        initialElnEntryId={navigationState.selectedElnEntryIdForDatasets}
        onClearInitialFilters={() => {
          navigationActions.setSelectedDatasetIdToOpen(undefined);
          navigationActions.setSelectedExperimentIdForDatasets(undefined);
          navigationActions.setSelectedElnEntryIdForDatasets(undefined);
        }}
        onNavigateToExperiment={(expId) => navigationActions.handleNavigateToExperiment(expId)}
        onNavigateToSample={(sampleId) => navigationActions.handleNavigateToSample(sampleId)}
        onNavigateToEln={(expId, entryId) => {
          navigationActions.setSelectedExperimentIdForEln(expId);
          navigationActions.setSelectedElnEntryIdToOpen(entryId);
          onNavigateTab('eln');
        }}
        onNavigateToAnalysis={(analysisId) => {
          navigationActions.setSelectedAnalysisIdToOpen(analysisId);
          onNavigateTab('analyses');
        }}
        onCreateAnalysisFromDataset={(datasetId) => {
          navigationActions.setSelectedDatasetIdForAnalysis(datasetId);
          navigationActions.setSelectedAnalysisIdToOpen(undefined);
          onNavigateTab('analyses');
        }}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'analyses',
    moduleKey: 'core_analyses',
    displayName: 'Veri Özeti & Dışa Aktarım',
    displayNameKey: 'modules.analyses.name',
    descriptionKey: 'modules.analyses.desc',
    icon: 'chart',
    route: '#/analyses',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'data_quality',
    order: 90,
    disciplineKeys: [],
    render: ({ session, navigationState, navigationActions, onNavigateTab }) => (
      <DataSummaryExportSection
        activeLab={session.activeLab}
        initialAnalysisId={navigationState.selectedAnalysisIdToOpen}
        initialDatasetId={navigationState.selectedDatasetIdForAnalysis}
        onClearInitialFilters={() => {
          navigationActions.setSelectedAnalysisIdToOpen(undefined);
          navigationActions.setSelectedDatasetIdForAnalysis(undefined);
        }}
        onNavigateToDataset={(datasetId) => {
          navigationActions.setSelectedDatasetIdToOpen(datasetId);
          onNavigateTab('datasets');
        }}
        onNavigateToExperiment={(expId) => navigationActions.handleNavigateToExperiment(expId)}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'quality',
    moduleKey: 'core_quality',
    displayName: 'Kalite Yönetimi',
    displayNameKey: 'modules.quality.name',
    descriptionKey: 'modules.quality.desc',
    icon: 'shield',
    route: '#/quality',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'data_quality',
    order: 100,
    disciplineKeys: [],
    render: ({ session, projects }) => (
      <QualitySection
        labId={session.activeLab.id}
        userRole={session.activeLab.role}
        projects={projects}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'projects',
    moduleKey: 'core_projects',
    displayName: 'Araştırma Projeleri',
    displayNameKey: 'modules.projects.name',
    descriptionKey: 'modules.projects.desc',
    icon: 'folder',
    route: '#/projects',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'research',
    order: 110,
    disciplineKeys: [],
    badgeCount: ({ projectsCount }) => projectsCount,
    render: ({ navigationActions }) => navigationActions.renderProjectsSection(),
  });

  registerFrontendModule({
    tabKey: 'activities',
    moduleKey: 'core_projects',
    displayName: 'Laboratuvar Aktiviteleri',
    displayNameKey: 'modules.activities.name',
    descriptionKey: 'modules.activities.desc',
    icon: 'activity',
    route: '#/activities',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'core',
    sidebarGroup: 'laboratory',
    order: 112,
    disciplineKeys: [],
    render: ({ session, projects, navigationState }) => (
      <ActivitiesSection
        projects={projects}
        activeLabDisciplines={navigationState.activeLabDisciplines ?? []}
        canCreate={
          session.activeLab.role !== 'viewer' && session.activeLab.role !== 'technician'
        }
        isAdmin={session.activeLab.role === 'lab_admin'}
      />
    ),
  });

  registerFrontendModule({
    tabKey: 'admin',
    moduleKey: 'core_ops',
    displayName: 'Sistem Yönetimi',
    displayNameKey: 'modules.admin.name',
    descriptionKey: 'modules.admin.desc',
    icon: 'settings',
    route: '#/admin',
    requiredPermissions: [],
    requiredLifecycleStatus: ['enabled'],
    navigationGroup: 'governance',
    sidebarGroup: 'disciplines_admin',
    order: 120,
    disciplineKeys: [],
    isAccessible: ({ canAccessAdmin }) => canAccessAdmin,
    render: ({ session, projects, onRefreshRegistry }) => (
      <AdminSection
        labId={session.activeLab.id}
        currentUserId={session.user.id}
        projects={projects}
        onRegistryChanged={onRefreshRegistry}
      />
    ),
  });

  coreRegistered = true;
}

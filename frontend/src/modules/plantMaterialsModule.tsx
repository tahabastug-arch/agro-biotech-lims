import React from 'react';
import { PlantMaterialsSection } from '../components/PlantMaterialsSection.js';
import { useI18n } from '../i18n/index.js';
import type { ModuleLifecycleStatus } from '../types/api.js';
import { registerFrontendModule } from './moduleRegistry.js';

let plantMaterialsRegistered = false;

function LifecycleBanner({ status }: { status: ModuleLifecycleStatus }) {
  const { t } = useI18n();
  if (status === 'enabled') return null;

  const messageByStatus: Record<
    Exclude<ModuleLifecycleStatus, 'enabled'>,
    { title: string; body: string }
  > = {
    disabled_readonly: {
      title: t('modules.lifecycle.disabled_readonly.title'),
      body: t('modules.plant_materials.disabledBody'),
    },
    deprecated_readonly: {
      title: t('modules.lifecycle.deprecated_readonly.title'),
      body: t('modules.lifecycle.deprecated_readonly.body'),
    },
    upgrade_required: {
      title: t('modules.lifecycle.upgrade_required.title'),
      body: t('modules.lifecycle.upgrade_required.body'),
    },
    incompatible_version: {
      title: t('modules.lifecycle.incompatible_version.title'),
      body: t('modules.lifecycle.incompatible_version.body'),
    },
    uninitialized: {
      title: t('modules.lifecycle.uninitialized.title'),
      body: t('modules.lifecycle.uninitialized.body'),
    },
  };

  const info = messageByStatus[status];
  return (
    <div className="error-banner" role="status" data-lifecycle-status={status}>
      <strong>{info.title}:</strong> {info.body}
    </div>
  );
}

export function registerPlantMaterialsModule(): void {
  if (plantMaterialsRegistered) {
    return;
  }

  registerFrontendModule({
    tabKey: 'plant_materials',
    moduleKey: 'plant_materials',
    displayName: 'Bitkisel Materyal',
    displayNameKey: 'modules.plant_materials.name',
    descriptionKey: 'modules.plant_materials.desc',
    icon: 'sprout',
    route: '#/plant-materials',
    requiredPermissions: [],
    requiredLifecycleStatus: [
      'enabled',
      'disabled_readonly',
      'deprecated_readonly',
      'upgrade_required',
      'incompatible_version',
    ],
    navigationGroup: 'discipline',
    order: 50,
    disciplineKeys: ['plant_biotech', 'plant_tissue_culture', 'plant_breeding', 'plant_pathology'],
    render: ({ session, projects, lifecycleStatus, moduleWritable, navigationState, navigationActions, onNavigateTab }) => (
      <div>
        <LifecycleBanner status={lifecycleStatus} />
        <PlantMaterialsSection
          labId={session.activeLab.id}
          userRole={session.activeLab.role}
          moduleWritable={moduleWritable}
          projects={projects}
          initialMaterialId={navigationState.selectedPlantMaterialIdToOpen}
          onOpenSample={(sampleId) => navigationActions.handleNavigateToSample(sampleId)}
          onOpenExperiment={(expId) => navigationActions.handleNavigateToExperiment(expId)}
          onOpenElnEntry={(entryId) => {
            navigationActions.setSelectedElnEntryIdToOpen(entryId);
            onNavigateTab('eln');
          }}
          onOpenDataset={(datasetId) => {
            navigationActions.setSelectedDatasetIdToOpen(datasetId);
            onNavigateTab('datasets');
          }}
        />
      </div>
    ),
  });

  plantMaterialsRegistered = true;
}

import React from 'react';
import { PlantMaterialsSection } from '../components/PlantMaterialsSection.js';
import type { ModuleLifecycleStatus } from '../types/api.js';
import { registerFrontendModule } from './moduleRegistry.js';

let plantMaterialsRegistered = false;

function LifecycleBanner({ status }: { status: ModuleLifecycleStatus }) {
  if (status === 'enabled') return null;

  const messageByStatus: Record<Exclude<ModuleLifecycleStatus, 'enabled'>, { title: string; body: string }> = {
    disabled_readonly: {
      title: 'Modül Salt-Okunur Devre Dışı (disabled_readonly)',
      body: 'Bitkisel Materyal modülü bu laboratuvar için devre dışı bırakılmıştır. Geçmiş kayıtlar ve izlenebilirlik verileri görüntülenebilir; yeni kayıt oluşturma ve düzenleme işlemleri engellenmiştir.',
    },
    deprecated_readonly: {
      title: 'Modül Kullanımdan Kaldırıldı (deprecated_readonly)',
      body: 'Bu modül yalnızca geçmiş verilerin okunması için açıktır; yeni işlem başlatılamaz.',
    },
    upgrade_required: {
      title: 'Modül Güncellemesi Gerekli (upgrade_required)',
      body: 'Modül sürüm yükseltmesi bekliyor. Güncelleme tamamlanana kadar yazma işlemleri engellenmiştir.',
    },
    incompatible_version: {
      title: 'Uyumsuz Modül Sürümü (incompatible_version)',
      body: 'Kurulu modül sürümü mevcut platform sürümüyle uyumsuz. Yazma işlemleri engellenmiştir.',
    },
    uninitialized: {
      title: 'Modül Etkinleştirilmemiş (uninitialized)',
      body: 'Bu modül henüz laboratuvarda etkinleştirilmemiştir.',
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

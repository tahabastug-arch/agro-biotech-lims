import React from 'react';
import { MolecularBiologySection } from '../components/MolecularBiologySection.js';
import { useI18n } from '../i18n/index.js';
import type { ModuleLifecycleStatus } from '../types/api.js';
import { registerFrontendModule } from './moduleRegistry.js';

let molecularBiologyRegistered = false;

function LifecycleBanner({ status }: { status: ModuleLifecycleStatus }) {
  const { t } = useI18n();
  if (status === 'enabled') return null;

  const messageByStatus: Record<
    Exclude<ModuleLifecycleStatus, 'enabled'>,
    { title: string; body: string }
  > = {
    disabled_readonly: {
      title: t('modules.lifecycle.disabled_readonly.title'),
      body: t('modules.molecular_biology.disabledBody'),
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

export function registerMolecularBiologyModule(): void {
  if (molecularBiologyRegistered) {
    return;
  }

  registerFrontendModule({
    tabKey: 'molecular_biology',
    moduleKey: 'molecular_biology',
    displayName: 'Moleküler Biyoloji',
    displayNameKey: 'modules.molecular_biology.name',
    descriptionKey: 'modules.molecular_biology.desc',
    icon: 'dna',
    route: '#/molecular-biology',
    requiredPermissions: [],
    requiredLifecycleStatus: [
      'enabled',
      'disabled_readonly',
      'deprecated_readonly',
      'upgrade_required',
      'incompatible_version',
    ],
    navigationGroup: 'discipline',
    sidebarGroup: 'disciplines_admin',
    order: 68,
    disciplineKeys: [
      'molecular_biology',
      'plant_biotech',
      'plant_breeding',
      'microbiology',
      'biochemistry',
    ],
    render: ({ session, lifecycleStatus, projects }) => (
      <div>
        <LifecycleBanner status={lifecycleStatus} />
        <MolecularBiologySection
          labId={session.activeLab.id}
          userRole={session.activeLab.role}
          moduleWritable={lifecycleStatus === 'enabled'}
          projects={projects}
        />
      </div>
    ),
  });

  molecularBiologyRegistered = true;
}

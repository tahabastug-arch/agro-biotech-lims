import React from 'react';
import { AnalyticalChemistrySection } from '../components/AnalyticalChemistrySection.js';
import { useI18n } from '../i18n/index.js';
import type { ModuleLifecycleStatus } from '../types/api.js';
import { registerFrontendModule } from './moduleRegistry.js';

let analyticalChemistryRegistered = false;

function LifecycleBanner({ status }: { status: ModuleLifecycleStatus }) {
  const { t } = useI18n();
  if (status === 'enabled') return null;

  const messageByStatus: Record<
    Exclude<ModuleLifecycleStatus, 'enabled'>,
    { title: string; body: string }
  > = {
    disabled_readonly: {
      title: t('modules.lifecycle.disabled_readonly.title'),
      body: t('modules.analytical_chemistry.disabledBody'),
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

export function registerAnalyticalChemistryModule(): void {
  if (analyticalChemistryRegistered) {
    return;
  }

  registerFrontendModule({
    tabKey: 'analytical_chemistry',
    moduleKey: 'analytical_chemistry',
    displayName: 'Analitik Kimya',
    displayNameKey: 'modules.analytical_chemistry.name',
    descriptionKey: 'modules.analytical_chemistry.desc',
    icon: 'flask',
    route: '#/analytical-chemistry',
    requiredPermissions: [],
    requiredLifecycleStatus: [
      'enabled',
      'disabled_readonly',
      'deprecated_readonly',
      'upgrade_required',
      'incompatible_version',
    ],
    navigationGroup: 'discipline',
    order: 65,
    disciplineKeys: ['analytical_chemistry', 'biochemistry', 'food_science', 'environmental_science'],
    render: ({ session, lifecycleStatus }) => (
      <div>
        <LifecycleBanner status={lifecycleStatus} />
        <AnalyticalChemistrySection
          labId={session.activeLab.id}
          userRole={session.activeLab.role}
          moduleWritable={lifecycleStatus === 'enabled'}
        />
      </div>
    ),
  });

  analyticalChemistryRegistered = true;
}

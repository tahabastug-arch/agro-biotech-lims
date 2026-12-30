import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import {
  fetchLabRegistryApi,
  setLabDisciplineApi,
  setLabModuleLifecycleApi,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type { trAdmin } from '../i18n/locales/tr/admin.js';
import type { LabRegistryResponse, ModuleLifecycleStatus } from '../types/api.js';

interface ModuleManagementPanelProps {
  labId: string;
  onRegistryChanged?: () => Promise<void> | void;
}

const LIFECYCLE_LABEL_KEYS: Record<ModuleLifecycleStatus, keyof typeof trAdmin> = {
  enabled: 'admin.modules.lifecycle.enabled',
  disabled_readonly: 'admin.modules.lifecycle.disabled_readonly',
  deprecated_readonly: 'admin.modules.lifecycle.deprecated_readonly',
  upgrade_required: 'admin.modules.lifecycle.upgrade_required',
  incompatible_version: 'admin.modules.lifecycle.incompatible_version',
  uninitialized: 'admin.modules.lifecycle.uninitialized',
};

const DISCIPLINE_LABEL_KEYS: Record<string, { name: keyof typeof trAdmin; desc: keyof typeof trAdmin }> = {
  analytical_chemistry: { name: 'admin.discipline.analytical_chemistry.name', desc: 'admin.discipline.analytical_chemistry.desc' },
  biochemistry: { name: 'admin.discipline.biochemistry.name', desc: 'admin.discipline.biochemistry.desc' },
  entomology: { name: 'admin.discipline.entomology.name', desc: 'admin.discipline.entomology.desc' },
  environmental_science: { name: 'admin.discipline.environmental_science.name', desc: 'admin.discipline.environmental_science.desc' },
  food_science: { name: 'admin.discipline.food_science.name', desc: 'admin.discipline.food_science.desc' },
  materials_physics: { name: 'admin.discipline.materials_physics.name', desc: 'admin.discipline.materials_physics.desc' },
  microbiology: { name: 'admin.discipline.microbiology.name', desc: 'admin.discipline.microbiology.desc' },
  molecular_biology: { name: 'admin.discipline.molecular_biology.name', desc: 'admin.discipline.molecular_biology.desc' },
  plant_biotech: { name: 'admin.discipline.plant_biotech.name', desc: 'admin.discipline.plant_biotech.desc' },
  plant_breeding: { name: 'admin.discipline.plant_breeding.name', desc: 'admin.discipline.plant_breeding.desc' },
  plant_pathology: { name: 'admin.discipline.plant_pathology.name', desc: 'admin.discipline.plant_pathology.desc' },
  plant_tissue_culture: { name: 'admin.discipline.plant_tissue_culture.name', desc: 'admin.discipline.plant_tissue_culture.desc' },
  soil_science: { name: 'admin.discipline.soil_science.name', desc: 'admin.discipline.soil_science.desc' },
  veterinary_biomed: { name: 'admin.discipline.veterinary_biomed.name', desc: 'admin.discipline.veterinary_biomed.desc' },
};

const MODULE_LABEL_KEYS: Record<string, { name: keyof typeof trAdmin; desc: keyof typeof trAdmin }> = {
  analytical_chemistry: { name: 'admin.module.analytical_chemistry.name', desc: 'admin.module.analytical_chemistry.desc' },
  core_analyses: { name: 'admin.module.core_analyses.name', desc: 'admin.module.core_analyses.desc' },
  core_datasets: { name: 'admin.module.core_datasets.name', desc: 'admin.module.core_datasets.desc' },
  core_eln: { name: 'admin.module.core_eln.name', desc: 'admin.module.core_eln.desc' },
  core_experiments: { name: 'admin.module.core_experiments.name', desc: 'admin.module.core_experiments.desc' },
  core_ops: { name: 'admin.module.core_ops.name', desc: 'admin.module.core_ops.desc' },
  core_projects: { name: 'admin.module.core_projects.name', desc: 'admin.module.core_projects.desc' },
  core_quality: { name: 'admin.module.core_quality.name', desc: 'admin.module.core_quality.desc' },
  core_samples: { name: 'admin.module.core_samples.name', desc: 'admin.module.core_samples.desc' },
  molecular_biology: { name: 'admin.module.molecular_biology.name', desc: 'admin.module.molecular_biology.desc' },
  plant_materials: { name: 'admin.module.plant_materials.name', desc: 'admin.module.plant_materials.desc' },
};

export const ModuleManagementPanel: React.FC<ModuleManagementPanelProps> = ({
  labId,
  onRegistryChanged,
}) => {
  const { locale, t } = useI18n();
  const [registry, setRegistry] = useState<LabRegistryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  const loadRegistry = useCallback(async () => {
    const requestSeq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    setRegistry(null);
    try {
      const data = await fetchLabRegistryApi();
      if (!isMountedRef.current || requestSeqRef.current !== requestSeq || data.labId !== labId) {
        return;
      }
      setRegistry(data);
    } catch (err) {
      if (!isMountedRef.current || requestSeqRef.current !== requestSeq) {
        return;
      }
      setError(err instanceof Error ? err.message : t('admin.modules.error.load'));
      setRegistry(null);
    } finally {
      if (isMountedRef.current && requestSeqRef.current === requestSeq) {
        setLoading(false);
      }
    }
  }, [labId]);

  useEffect(() => {
    void loadRegistry();
  }, [loadRegistry]);

  const handleToggleDiscipline = async (disciplineKey: string, nextActive: boolean) => {
    setBusyKey(`disc:${disciplineKey}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await setLabDisciplineApi(disciplineKey, nextActive);
      setRegistry(updated);
      setNotice(
        nextActive
          ? t('admin.modules.notice.disciplineEnabled', { disciplineKey })
          : t('admin.modules.notice.disciplineDisabled', { disciplineKey })
      );
      await onRegistryChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.modules.error.toggleDiscipline'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetModuleLifecycle = async (
    moduleKey: string,
    nextStatus: 'enabled' | 'disabled_readonly'
  ) => {
    setBusyKey(`mod:${moduleKey}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await setLabModuleLifecycleApi(
        moduleKey,
        nextStatus,
        nextStatus === 'disabled_readonly' ? t('admin.modules.disableReason') : null
      );
      setRegistry(updated);
      setNotice(
        nextStatus === 'enabled'
          ? t('admin.modules.notice.moduleEnabled', { moduleKey })
          : t('admin.modules.notice.moduleDisabled', { moduleKey })
      );
      await onRegistryChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.modules.error.setLifecycle'));
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return <div className="empty-state">{t('admin.modules.loading')}</div>;
  }

  if (!registry) {
    return (
      <div className="error-banner" role="alert">
        {error ?? t('admin.modules.error.loadFallback')}
      </div>
    );
  }

  return (
    <div className="modules-panel">
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="ui-notice-success">
          {notice}
        </div>
      )}

      {!registry.canManageModules && (
        <div className="context-banner" role="note">
          <strong>{t('admin.modules.readOnlyBannerTitle')}</strong>{' '}
          {t('admin.modules.readOnlyBannerPrefix')} <code className="mono-code">lab_admin</code>{' '}
          {t('admin.modules.readOnlyBannerSuffix')}
        </div>
      )}

      <section className="panel modules-panel-section">
        <div className="section-header modules-panel-header">
          <div>
            <h3 className="modules-panel-title">{t('admin.modules.disciplinesTitle')}</h3>
            <p className="section-subtitle">{t('admin.modules.disciplinesSubtitle')}</p>
          </div>
        </div>

        <div className="modules-panel-disc-grid">
          {registry.disciplines.map((d) => (
            <div key={d.disciplineKey} className="modules-panel-disc-card">
              <div>
                <div className="modules-panel-disc-head">
                  <strong>
                    {locale !== 'tr' && DISCIPLINE_LABEL_KEYS[d.disciplineKey]
                      ? t(DISCIPLINE_LABEL_KEYS[d.disciplineKey]!.name)
                      : d.displayName}
                  </strong>
                  <span className={`badge ${d.isActiveInLab ? 'badge-success' : ''}`}>
                    {d.isActiveInLab ? t('admin.modules.statusActive') : t('admin.modules.statusInactive')}
                  </span>
                </div>
                <div className="modules-panel-meta">
                  <code className="mono-code">{d.disciplineKey}</code> • {d.category}
                </div>
                <p className="modules-panel-desc">
                  {formatScientificText(
                    locale !== 'tr' && DISCIPLINE_LABEL_KEYS[d.disciplineKey]
                      ? t(DISCIPLINE_LABEL_KEYS[d.disciplineKey]!.desc)
                      : d.description
                  )}
                </p>
              </div>
              {registry.canManageModules && (
                <button
                  type="button"
                  className={d.isActiveInLab ? 'secondary-btn' : 'primary-btn'}
                  disabled={busyKey === `disc:${d.disciplineKey}`}
                  onClick={() => void handleToggleDiscipline(d.disciplineKey, !d.isActiveInLab)}
                >
                  {d.isActiveInLab
                    ? t('admin.modules.deactivateDisciplineBtn')
                    : t('admin.modules.enableDisciplineBtn')}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="panel modules-panel-section">
        <div className="section-header modules-panel-header">
          <div>
            <h3 className="modules-panel-title">{t('admin.modules.modulesTitle')}</h3>
            <p className="section-subtitle">{t('admin.modules.modulesSubtitle')}</p>
          </div>
        </div>

        <div className="modules-panel-list">
          {registry.modules.map((m) => {
            const isEnabled = m.lifecycleStatus === 'enabled';
            return (
              <div key={m.moduleKey} className="modules-panel-row">
                <div className="modules-panel-row-body">
                  <div className="modules-panel-row-head">
                    <strong>
                      {locale !== 'tr' && MODULE_LABEL_KEYS[m.moduleKey]
                        ? t(MODULE_LABEL_KEYS[m.moduleKey]!.name)
                        : m.displayName}
                    </strong>
                    <code className="mono-code">{m.moduleKey}</code>
                    <span className="badge">
                      {m.isCore
                        ? t('admin.modules.coreModuleBadge')
                        : t('admin.modules.disciplineModuleBadge')}
                    </span>
                    <span className={`badge ${isEnabled ? 'badge-success' : ''}`}>
                      {t(LIFECYCLE_LABEL_KEYS[m.lifecycleStatus])}
                    </span>
                    <span className="modules-panel-version">
                      v{m.installedVersion ?? m.currentVersion}
                    </span>
                  </div>
                  <p className="modules-panel-desc">
                    {formatScientificText(
                      locale !== 'tr' && MODULE_LABEL_KEYS[m.moduleKey]
                        ? t(MODULE_LABEL_KEYS[m.moduleKey]!.desc)
                        : m.description
                    )}
                  </p>

                  {m.dependencies.length > 0 && (
                    <div className="modules-panel-meta">
                      {t('admin.modules.dependenciesLabel')}{' '}
                      {m.dependencies
                        .map(
                          (dep) =>
                            `${dep.dependsOnModuleKey} (${dep.isSatisfied ? t('admin.modules.depSatisfied') : t('admin.modules.depMissing')})`
                        )
                        .join(', ')}
                    </div>
                  )}

                  {m.compatibleDisciplines.length > 0 && (
                    <div className="modules-panel-meta">
                      {t('admin.modules.compatibleDisciplinesLabel')}{' '}
                      {m.compatibleDisciplines
                        .map((c) => {
                          const discLabel =
                            locale !== 'tr' && DISCIPLINE_LABEL_KEYS[c.disciplineKey]
                              ? t(DISCIPLINE_LABEL_KEYS[c.disciplineKey]!.name)
                              : c.displayName;
                          return `${discLabel} (${c.isActiveInLab ? t('admin.modules.discActive') : t('admin.modules.discInactive')})`;
                        })
                        .join(', ')}
                    </div>
                  )}

                  {!isEnabled && m.enableBlockers.length > 0 && (
                    <div className="small-text text-danger">
                      {t('admin.modules.enableBlockerLabel', {
                        blockers: m.enableBlockers.join(' • '),
                      })}
                    </div>
                  )}

                  {isEnabled && !m.isCore && m.disableBlockers.length > 0 && (
                    <div className="small-text text-warning">
                      {t('admin.modules.disableBlockerLabel', {
                        blockers: m.disableBlockers.join(' • '),
                      })}
                    </div>
                  )}
                </div>

                <div className="modules-panel-row-actions">
                  {m.isCore ? (
                    <span className="badge">{t('admin.modules.cannotDisableBadge')}</span>
                  ) : registry.canManageModules ? (
                    isEnabled ? (
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={!m.canDisable || busyKey === `mod:${m.moduleKey}`}
                        onClick={() => void handleSetModuleLifecycle(m.moduleKey, 'disabled_readonly')}
                      >
                        {t('admin.modules.disableReadOnlyBtn')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={!m.canEnable || busyKey === `mod:${m.moduleKey}`}
                        onClick={() => void handleSetModuleLifecycle(m.moduleKey, 'enabled')}
                      >
                        {t('admin.modules.enableModuleBtn')}
                      </button>
                    )
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};

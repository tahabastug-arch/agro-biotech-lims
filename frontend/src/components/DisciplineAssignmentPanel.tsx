import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchActivityDisciplinesApi,
  fetchProjectDisciplinesApi,
  manageActivityDisciplineApi,
  manageProjectDisciplineApi,
} from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type { AssignedDisciplineItem, LabDisciplineItem } from '../types/api.js';

const DISCIPLINE_NAME_KEYS: Record<string, TranslationKey> = {
  analytical_chemistry: 'admin.discipline.analytical_chemistry.name',
  biochemistry: 'admin.discipline.biochemistry.name',
  entomology: 'admin.discipline.entomology.name',
  environmental_science: 'admin.discipline.environmental_science.name',
  food_science: 'admin.discipline.food_science.name',
  materials_physics: 'admin.discipline.materials_physics.name',
  microbiology: 'admin.discipline.microbiology.name',
  molecular_biology: 'admin.discipline.molecular_biology.name',
  plant_biotech: 'admin.discipline.plant_biotech.name',
  plant_breeding: 'admin.discipline.plant_breeding.name',
  plant_pathology: 'admin.discipline.plant_pathology.name',
  plant_tissue_culture: 'admin.discipline.plant_tissue_culture.name',
  soil_science: 'admin.discipline.soil_science.name',
  veterinary_biomed: 'admin.discipline.veterinary_biomed.name',
};

export interface DisciplineAssignmentPanelProps {
  entityType: 'project' | 'activity';
  entityId: string;
  entityLabel?: string;
  activeLabDisciplines: LabDisciplineItem[];
  canEdit: boolean;
  onUpdated?: (disciplines: AssignedDisciplineItem[]) => void;
}

export const DisciplineAssignmentPanel: React.FC<DisciplineAssignmentPanelProps> = ({
  entityType,
  entityId,
  entityLabel,
  activeLabDisciplines,
  canEdit,
  onUpdated,
}) => {
  const { locale, t } = useI18n();
  const [assigned, setAssigned] = useState<AssignedDisciplineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const mutateSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const selectableDisciplines = useMemo(
    () => activeLabDisciplines.filter((d) => d.isActiveInLab),
    [activeLabDisciplines]
  );

  const loadDisciplines = useCallback(async () => {
    const reqSeq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res =
        entityType === 'project'
          ? await fetchProjectDisciplinesApi(entityId)
          : await fetchActivityDisciplinesApi(entityId);
      if (!mountedRef.current || reqSeq !== loadSeqRef.current) {
        return;
      }
      setAssigned(res.disciplines);
    } catch (err) {
      if (!mountedRef.current || reqSeq !== loadSeqRef.current) {
        return;
      }
      setError(
        err instanceof Error ? err.message : t('fields.disciplines.error.loadFailed')
      );
    } finally {
      if (mountedRef.current && reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [entityType, entityId, t]);

  useEffect(() => {
    void loadDisciplines();
  }, [loadDisciplines]);

  const assignedMap = useMemo(
    () => new Map(assigned.map((item) => [item.disciplineKey, item])),
    [assigned]
  );

  const handleToggleDiscipline = async (disciplineKey: string) => {
    if (!canEdit || savingKey !== null) return;
    const isCurrentlyAssigned = assignedMap.has(disciplineKey);
    const action = isCurrentlyAssigned ? 'remove' : 'add';
    const isPrimary = !isCurrentlyAssigned && assigned.length === 0;

    const seq = ++mutateSeqRef.current;
    setSavingKey(disciplineKey);
    setError(null);
    try {
      const res =
        entityType === 'project'
          ? await manageProjectDisciplineApi(entityId, { action, disciplineKey, isPrimary })
          : await manageActivityDisciplineApi(entityId, { action, disciplineKey, isPrimary });
      if (!mountedRef.current || seq !== mutateSeqRef.current) {
        return;
      }
      setAssigned(res.disciplines);
      onUpdated?.(res.disciplines);
    } catch (err) {
      if (!mountedRef.current || seq !== mutateSeqRef.current) {
        return;
      }
      setError(
        err instanceof Error ? err.message : t('fields.disciplines.error.updateFailed')
      );
    } finally {
      if (mountedRef.current && seq === mutateSeqRef.current) {
        setSavingKey(null);
      }
    }
  };

  const handleSetPrimary = async (disciplineKey: string) => {
    if (!canEdit || savingKey !== null) return;
    const seq = ++mutateSeqRef.current;
    setSavingKey(disciplineKey);
    setError(null);
    try {
      const res =
        entityType === 'project'
          ? await manageProjectDisciplineApi(entityId, {
              action: 'set_primary',
              disciplineKey,
              isPrimary: true,
            })
          : await manageActivityDisciplineApi(entityId, {
              action: 'set_primary',
              disciplineKey,
              isPrimary: true,
            });
      if (!mountedRef.current || seq !== mutateSeqRef.current) {
        return;
      }
      setAssigned(res.disciplines);
      onUpdated?.(res.disciplines);
    } catch (err) {
      if (!mountedRef.current || seq !== mutateSeqRef.current) {
        return;
      }
      setError(
        err instanceof Error ? err.message : t('fields.disciplines.error.setPrimaryFailed')
      );
    } finally {
      if (mountedRef.current && seq === mutateSeqRef.current) {
        setSavingKey(null);
      }
    }
  };

  const baseTitle =
    entityType === 'project'
      ? t('fields.disciplines.projectTitle')
      : t('fields.disciplines.activityTitle');
  const title = entityLabel ? `${baseTitle} — ${entityLabel}` : baseTitle;

  return (
    <div
      className="card"
      data-testid={`discipline-panel-${entityType}-${entityId}`}
      style={{ display: 'grid', gap: '0.6rem', padding: '0.75rem' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <strong>{title}</strong>
        <small style={{ opacity: 0.75 }}>
          {assigned.length === 0
            ? t('fields.disciplines.noneAssigned')
            : t('fields.disciplines.selectedCount', { count: assigned.length })}
        </small>
      </div>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="empty-state">{t('fields.disciplines.loading')}</div>
      ) : selectableDisciplines.length === 0 ? (
        <div className="empty-state">
          {t('fields.disciplines.empty')}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: '0.45rem' }}>
          {selectableDisciplines.map((disc) => {
            const assignedItem = assignedMap.get(disc.disciplineKey);
            const isChecked = Boolean(assignedItem);
            const isPrimary = assignedItem?.isPrimary === true;
            const isBusy = savingKey !== null;

            return (
              <div
                key={disc.disciplineKey}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                  padding: '0.35rem 0.5rem',
                  borderRadius: '6px',
                  border: '1px solid var(--border-default)',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: canEdit ? 'pointer' : 'default' }}>
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={!canEdit || isBusy}
                    onChange={() => void handleToggleDiscipline(disc.disciplineKey)}
                  />
                  <span>
                    {locale !== 'tr' && DISCIPLINE_NAME_KEYS[disc.disciplineKey]
                      ? t(DISCIPLINE_NAME_KEYS[disc.disciplineKey]!)
                      : disc.displayName}
                  </span>
                  <code>{disc.disciplineKey}</code>
                </label>

                {isChecked && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    {isPrimary ? (
                      <span className="badge status-active">
                        {t('fields.disciplines.primaryBadge')}
                      </span>
                    ) : (
                      canEdit && (
                        <button
                          type="button"
                          className="secondary-btn"
                          disabled={isBusy}
                          onClick={() => void handleSetPrimary(disc.disciplineKey)}
                        >
                          {t('fields.disciplines.setPrimaryBtn')}
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchActivityDisciplinesApi,
  fetchProjectDisciplinesApi,
  manageActivityDisciplineApi,
  manageProjectDisciplineApi,
} from '../api/client.js';
import type { AssignedDisciplineItem, LabDisciplineItem } from '../types/api.js';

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
        err instanceof Error ? err.message : 'Disiplin atamaları yüklenirken hata oluştu.'
      );
    } finally {
      if (mountedRef.current && reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [entityType, entityId]);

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
        err instanceof Error ? err.message : 'Disiplin güncellenirken hata oluştu.'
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
        err instanceof Error ? err.message : 'Ana disiplin güncellenirken hata oluştu.'
      );
    } finally {
      if (mountedRef.current && seq === mutateSeqRef.current) {
        setSavingKey(null);
      }
    }
  };

  const title =
    entityType === 'project'
      ? `Proje Disiplinleri${entityLabel ? ` — ${entityLabel}` : ''}`
      : `Aktivite Disiplinleri${entityLabel ? ` — ${entityLabel}` : ''}`;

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
            ? 'Henüz disiplin atanmadı'
            : `${assigned.length} disiplin seçili`}
        </small>
      </div>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="empty-state">Disiplinler yükleniyor...</div>
      ) : selectableDisciplines.length === 0 ? (
        <div className="empty-state">
          Bu laboratuvarda etkin disiplin bulunamadı.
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
                  <span>{disc.displayName}</span>
                  <code>{disc.disciplineKey}</code>
                </label>

                {isChecked && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    {isPrimary ? (
                      <span className="badge status-active">Ana Disiplin</span>
                    ) : (
                      canEdit && (
                        <button
                          type="button"
                          className="secondary-btn"
                          disabled={isBusy}
                          onClick={() => void handleSetPrimary(disc.disciplineKey)}
                        >
                          Ana Yap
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

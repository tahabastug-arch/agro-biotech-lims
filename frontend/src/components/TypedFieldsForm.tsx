import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchEntityFieldValuesApi,
  fetchFieldDefinitionsApi,
  fetchUnitsApi,
  saveEntityFieldValuesApi,
} from '../api/client.js';
import { useI18n, type TranslationKey, type TranslationParams } from '../i18n/index.js';
import type {
  EntityFieldValueItem,
  FieldDefinitionItem,
  FieldEntityType,
  SaveEntityFieldValueInput,
  UnitDefinitionItem,
} from '../types/api.js';
import { UnitSelector } from './UnitSelector.js';

interface TypedFieldsFormProps {
  entityType: FieldEntityType;
  entityId?: string | null;
  canEdit: boolean;
  hideSubmitButton?: boolean;
  onDraftValuesChange?: (values: SaveEntityFieldValueInput[], validationError: string | null) => void;
}

function validateFieldDrafts(
  definitions: FieldDefinitionItem[],
  drafts: Record<string, { value: unknown; unitId: string | null }>,
  t: (key: TranslationKey, params?: TranslationParams) => string
): string | null {
  for (const def of definitions) {
    const d = drafts[def.id];
    const val = d?.value;
    const isEmpty =
      val === null ||
      val === undefined ||
      val === '' ||
      (Array.isArray(val) && val.length === 0);

    if (def.isRequired && isEmpty) {
      return t('fields.validation.required', { name: def.displayName });
    }
    if (!isEmpty && def.dataType === 'integer' && !/^-?\d+$/.test(String(val).trim())) {
      return t('fields.validation.integer', { name: def.displayName });
    }
    if (!isEmpty && def.dataType === 'decimal' && !/^-?\d+(\.\d+)?$/.test(String(val).trim())) {
      return t('fields.validation.decimal', { name: def.displayName });
    }
  }
  return null;
}

function buildFieldPayload(
  definitions: FieldDefinitionItem[],
  drafts: Record<string, { value: unknown; unitId: string | null }>
): SaveEntityFieldValueInput[] {
  return definitions.map((def) => {
    const d = drafts[def.id];
    return {
      fieldDefinitionId: def.id,
      value: d?.value ?? null,
      unitId: def.unitDimensionId ? d?.unitId ?? def.defaultUnitId ?? null : null,
    };
  });
}

export const TypedFieldsForm: React.FC<TypedFieldsFormProps> = ({
  entityType,
  entityId = null,
  canEdit,
  hideSubmitButton = false,
  onDraftValuesChange,
}) => {
  const { t } = useI18n();
  const [definitions, setDefinitions] = useState<FieldDefinitionItem[]>([]);
  const [savedValues, setSavedValues] = useState<EntityFieldValueItem[]>([]);
  const [units, setUnits] = useState<UnitDefinitionItem[]>([]);
  const [drafts, setDrafts] = useState<Record<string, { value: unknown; unitId: string | null }>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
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

  const onDraftValuesChangeRef = useRef(onDraftValuesChange);
  onDraftValuesChangeRef.current = onDraftValuesChange;

  const loadAll = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    setDefinitions([]);
    setSavedValues([]);
    setDrafts({});
    try {
      const [defsRes, valsRes, unitsRes] = await Promise.all([
        fetchFieldDefinitionsApi({ entityType }),
        entityId ? fetchEntityFieldValuesApi(entityType, entityId) : Promise.resolve({ values: [] as EntityFieldValueItem[] }),
        fetchUnitsApi(),
      ]);
      if (!isMountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setDefinitions(defsRes.fields);
      setSavedValues(valsRes.values);
      setUnits(unitsRes.units);

      const nextDrafts: Record<string, { value: unknown; unitId: string | null }> = {};
      for (const def of defsRes.fields) {
        const existing = valsRes.values.find((v) => v.fieldDefinitionId === def.id);
        nextDrafts[def.id] = {
          value: existing
            ? existing.value
            : def.dataType === 'multi_select'
              ? []
              : def.dataType === 'boolean'
                ? false
                : '',
          unitId: existing ? existing.unitId : def.defaultUnitId,
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      if (!isMountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setError(err instanceof Error ? err.message : t('fields.error.loadFailed'));
    } finally {
      if (isMountedRef.current && requestSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [entityType, entityId, t]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (loading || !onDraftValuesChangeRef.current) {
      return;
    }
    const validationError = validateFieldDrafts(definitions, drafts, t);
    const payload = buildFieldPayload(definitions, drafts);
    onDraftValuesChangeRef.current(payload, validationError);
  }, [definitions, drafts, loading, t]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!entityId) {
      return;
    }
    setError(null);
    setNotice(null);

    const validationError = validateFieldDrafts(definitions, drafts, t);
    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    try {
      const payload = buildFieldPayload(definitions, drafts);
      const res = await saveEntityFieldValuesApi(entityType, entityId, payload);
      if (isMountedRef.current) {
        setSavedValues(res.values);
        setNotice(t('fields.notice.saved'));
      }
    } catch (err) {
      if (isMountedRef.current) {
        setError(err instanceof Error ? err.message : t('fields.error.saveFailed'));
      }
    } finally {
      if (isMountedRef.current) {
        setSaving(false);
      }
    }
  };

  if (loading) {
    return <div className="empty-state">{t('fields.loading')}</div>;
  }

  const archivedSaved = savedValues.filter((v) => v.isArchived);
  const showSubmit = canEdit && !hideSubmitButton && Boolean(entityId) && definitions.length > 0;
  const content = (
    <>
      <div className="section-header">
        <div>
          <h4>{t('fields.heading')}</h4>
          <p className="section-subtitle">
            {t('fields.subtitle')}
          </p>
        </div>
      </div>

      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && (
        <div role="status" className="ui-notice-success">
          {notice}
        </div>
      )}

      {definitions.length === 0 ? (
        <div className="empty-state">{t('fields.empty')}</div>
      ) : (
        definitions.map((def) => {
          const draft = drafts[def.id] ?? { value: '', unitId: def.defaultUnitId };
          const currentEnumVal = String(draft.value ?? '');
          const enumHasLegacy =
            def.dataType === 'enum' &&
            currentEnumVal.length > 0 &&
            !(def.allowedValues ?? []).includes(currentEnumVal);

          return (
            <div key={def.id} style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
              <label style={{ fontWeight: 600 }}>
                {def.displayName}
                {def.isRequired ? ' *' : ''}{' '}
                <span style={{ fontSize: '0.78rem', fontWeight: 400, color: 'var(--text-secondary)' }}>
                  ({def.dataType}{def.unitDimensionKey ? `, ${def.unitDimensionKey}` : ''})
                </span>
              </label>

              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {def.dataType === 'boolean' ? (
                  <input
                    type="checkbox"
                    aria-label={def.displayName}
                    checked={Boolean(draft.value)}
                    disabled={!canEdit}
                    onChange={(e) =>
                      setDrafts((prev) => ({ ...prev, [def.id]: { ...draft, value: e.target.checked } }))
                    }
                  />
                ) : def.dataType === 'enum' ? (
                  <select
                    aria-label={def.displayName}
                    value={currentEnumVal}
                    disabled={!canEdit}
                    onChange={(e) =>
                      setDrafts((prev) => ({ ...prev, [def.id]: { ...draft, value: e.target.value } }))
                    }
                  >
                    <option value="">{t('fields.selectPlaceholder')}</option>
                    {enumHasLegacy && (
                      <option value={currentEnumVal}>
                        {t('fields.legacyOption', { value: currentEnumVal })}
                      </option>
                    )}
                    {(def.allowedValues ?? []).map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                ) : def.dataType === 'multi_select' ? (
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {(def.allowedValues ?? []).map((opt) => {
                      const arr = Array.isArray(draft.value) ? (draft.value as string[]) : [];
                      const checked = arr.includes(opt);
                      return (
                        <label key={opt} style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!canEdit}
                            onChange={(e) => {
                              const next = e.target.checked ? [...arr, opt] : arr.filter((x) => x !== opt);
                              setDrafts((prev) => ({ ...prev, [def.id]: { ...draft, value: next } }));
                            }}
                          />
                          {opt}
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <input
                    aria-label={def.displayName}
                    type={def.dataType === 'date' ? 'date' : def.dataType === 'datetime' ? 'datetime-local' : 'text'}
                    value={String(draft.value ?? '')}
                    disabled={!canEdit}
                    onChange={(e) =>
                      setDrafts((prev) => ({ ...prev, [def.id]: { ...draft, value: e.target.value } }))
                    }
                  />
                )}

                {def.unitDimensionId && (
                  <UnitSelector
                    dimensionId={def.unitDimensionId}
                    units={units}
                    value={draft.unitId}
                    disabled={!canEdit}
                    onChange={(unitId) =>
                      setDrafts((prev) => ({ ...prev, [def.id]: { ...draft, unitId } }))
                    }
                  />
                )}
              </div>
            </div>
          );
        })
      )}

      {archivedSaved.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '0.75rem' }}>
          <strong>{t('fields.archivedHeading')}</strong>
          <ul>
            {archivedSaved.map((v) => (
              <li key={v.id}>
                {v.displayName} (v{v.fieldVersion}): <code>{String(v.value)}</code> {v.unitSymbol ?? ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {showSubmit && (
        <div>
          <button type="submit" className="primary-btn" disabled={saving}>
            {saving ? t('fields.saving') : t('fields.saveBtn')}
          </button>
        </div>
      )}
    </>
  );

  if (hideSubmitButton || !entityId) {
    return (
      <div
        className="card"
        style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginTop: '1rem' }}
      >
        {content}
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => void handleSave(e)}
      className="card"
      style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginTop: '1rem' }}
    >
      {content}
    </form>
  );
};

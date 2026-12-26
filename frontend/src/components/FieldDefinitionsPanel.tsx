import React, { useCallback, useEffect, useState } from 'react';
import {
  archiveFieldDefinitionApi,
  convertUnitValueApi,
  createFieldDefinitionApi,
  fetchFieldDefinitionsApi,
  fetchUnitDimensionsApi,
  fetchUnitsApi,
  updateFieldDefinitionApi,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type { trAdmin } from '../i18n/locales/tr/admin.js';
import type {
  FieldDataType,
  FieldDefinitionItem,
  FieldEntityType,
  UnitConversionResult,
  UnitDefinitionItem,
  UnitDimensionItem,
} from '../types/api.js';
import { UnitSelector } from './UnitSelector.js';

interface FieldDefinitionsPanelProps {
  labId: string;
}

const ENTITY_LABEL_KEYS: Record<FieldEntityType, keyof typeof trAdmin> = {
  sample: 'admin.fields.entity.sample',
  experiment: 'admin.fields.entity.experiment',
  plant_material: 'admin.fields.entity.plant_material',
  dataset: 'admin.fields.entity.dataset',
};

const DATA_TYPE_LABEL_KEYS: Record<FieldDataType, keyof typeof trAdmin> = {
  text: 'admin.fields.dataType.text',
  integer: 'admin.fields.dataType.integer',
  decimal: 'admin.fields.dataType.decimal',
  boolean: 'admin.fields.dataType.boolean',
  date: 'admin.fields.dataType.date',
  datetime: 'admin.fields.dataType.datetime',
  enum: 'admin.fields.dataType.enum',
  multi_select: 'admin.fields.dataType.multi_select',
};

export const FieldDefinitionsPanel: React.FC<FieldDefinitionsPanelProps> = ({ labId }) => {
  const { t } = useI18n();
  const [fields, setFields] = useState<FieldDefinitionItem[]>([]);
  const [dimensions, setDimensions] = useState<UnitDimensionItem[]>([]);
  const [units, setUnits] = useState<UnitDefinitionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New field form state
  const [entityType, setEntityType] = useState<FieldEntityType>('sample');
  const [fieldKey, setFieldKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [dataType, setDataType] = useState<FieldDataType>('text');
  const [isRequired, setIsRequired] = useState(false);
  const [sortOrder, setSortOrder] = useState(100);
  const [unitDimensionId, setUnitDimensionId] = useState<string>('');
  const [defaultUnitId, setDefaultUnitId] = useState<string | null>(null);
  const [allowedValuesRaw, setAllowedValuesRaw] = useState('');

  // Quick unit converter state
  const [convVal, setConvVal] = useState('37');
  const [convDimKey, setConvDimKey] = useState('temperature');
  const [convFromId, setConvFromId] = useState<string | null>(null);
  const [convToId, setConvToId] = useState<string | null>(null);
  const [convResult, setConvResult] = useState<UnitConversionResult | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [fieldsRes, dimsRes, unitsRes] = await Promise.all([
        fetchFieldDefinitionsApi({ includeInactive: true }),
        fetchUnitDimensionsApi(),
        fetchUnitsApi(),
      ]);
      setFields(fieldsRes.fields);
      setDimensions(dimsRes.dimensions);
      setUnits(unitsRes.units);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.fields.error.load'));
    } finally {
      setLoading(false);
    }
  }, [labId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateField = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const allowedValues =
        dataType === 'enum' || dataType === 'multi_select'
          ? allowedValuesRaw
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : null;

      await createFieldDefinitionApi({
        entityType,
        fieldKey,
        displayName,
        dataType,
        isRequired,
        sortOrder,
        unitDimensionId: unitDimensionId || null,
        defaultUnitId: unitDimensionId ? defaultUnitId : null,
        allowedValues,
      });
      setFieldKey('');
      setDisplayName('');
      setAllowedValuesRaw('');
      setNotice(t('admin.fields.notice.created'));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.fields.error.create'));
    }
  };

  const handleArchive = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      await archiveFieldDefinitionApi(id);
      setNotice(t('admin.fields.notice.archived'));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.fields.error.archive'));
    }
  };

  const handleMoveSort = async (field: FieldDefinitionItem, delta: number) => {
    setError(null);
    try {
      await updateFieldDefinitionApi(field.id, { sortOrder: Math.max(0, field.sortOrder + delta) });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.fields.error.sort'));
    }
  };

  const handleConvert = async () => {
    if (!convFromId || !convToId) return;
    setError(null);
    try {
      const res = await convertUnitValueApi({
        value: convVal,
        fromUnitId: convFromId,
        toUnitId: convToId,
      });
      setConvResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.fields.error.convert'));
    }
  };

  if (loading) {
    return <div className="empty-state">{t('admin.fields.loading')}</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && (
        <div role="status" className="ui-notice-success">
          {notice}
        </div>
      )}

      <section className="card">
        <h4>{t('admin.fields.createTitle')}</h4>
        <form onSubmit={(e) => void handleCreateField(e)} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '0.75rem', marginTop: '0.75rem' }}>
          <label>
            {t('admin.fields.label.entityType')}
            <select value={entityType} onChange={(e) => setEntityType(e.target.value as FieldEntityType)}>
              {(Object.entries(ENTITY_LABEL_KEYS) as Array<[FieldEntityType, keyof typeof trAdmin]>).map(([k, key]) => (
                <option key={k} value={k}>{t(key)}</option>
              ))}
            </select>
          </label>
          <label>
            {t('admin.fields.label.fieldKey')}
            <input value={fieldKey} onChange={(e) => setFieldKey(e.target.value)} placeholder={t('admin.fields.placeholder.fieldKey')} required />
          </label>
          <label>
            {t('admin.fields.label.displayName')}
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t('admin.fields.placeholder.displayName')} required />
          </label>
          <label>
            {t('admin.fields.label.dataType')}
            <select value={dataType} onChange={(e) => setDataType(e.target.value as FieldDataType)}>
              {(Object.entries(DATA_TYPE_LABEL_KEYS) as Array<[FieldDataType, keyof typeof trAdmin]>).map(([k, key]) => (
                <option key={k} value={k}>{t(key)}</option>
              ))}
            </select>
          </label>
          <label>
            {t('admin.fields.label.sortOrder')}
            <input type="number" value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value))} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <input type="checkbox" checked={isRequired} onChange={(e) => setIsRequired(e.target.checked)} />
            {t('admin.fields.label.required')}
          </label>

          {(dataType === 'decimal' || dataType === 'integer') && (
            <>
              <label>
                {t('admin.fields.label.unitDimension')}
                <select value={unitDimensionId} onChange={(e) => { setUnitDimensionId(e.target.value); setDefaultUnitId(null); }}>
                  <option value="">{t('admin.fields.option.unitless')}</option>
                  {dimensions.map((d) => (
                    <option key={d.id} value={d.id}>{d.displayName} ({d.dimensionKey})</option>
                  ))}
                </select>
              </label>
              {unitDimensionId && (
                <div>
                  <span>{t('admin.fields.label.defaultUnit')}</span>
                  <UnitSelector
                    dimensionId={unitDimensionId}
                    units={units}
                    value={defaultUnitId}
                    onChange={setDefaultUnitId}
                    searchable
                  />
                </div>
              )}
            </>
          )}

          {(dataType === 'enum' || dataType === 'multi_select') && (
            <label style={{ gridColumn: '1 / -1' }}>
              {t('admin.fields.label.allowedValues')}
              <input value={allowedValuesRaw} onChange={(e) => setAllowedValuesRaw(e.target.value)} placeholder={t('admin.fields.placeholder.allowedValues')} required />
            </label>
          )}

          <div style={{ gridColumn: '1 / -1' }}>
            <button type="submit" className="primary-btn">{t('admin.fields.defineBtn')}</button>
          </div>
        </form>
      </section>

      <section className="card">
        <h4>{t('admin.fields.listTitle', { count: fields.length })}</h4>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.75rem' }}>
          {fields.map((f) => (
            <div key={f.id} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '0.7rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <div>
                <strong>{f.displayName}</strong> <code>{f.fieldKey}</code>{' '}
                <span className="badge">{f.entityType}</span>{' '}
                <span className="badge">{f.dataType}</span>{' '}
                {f.isRequired && <span className="badge">{t('admin.fields.badge.required')}</span>}{' '}
                {!f.isActive && <span className="badge">{t('admin.fields.badge.archived')}</span>}
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                  {t('admin.fields.meta.orderVersion', { sortOrder: f.sortOrder, version: f.version })}
                  {f.unitDimensionKey ? t('admin.fields.meta.dimension', { dimensionKey: f.unitDimensionKey }) : ''}
                  {f.defaultUnitSymbol ? ` (${f.defaultUnitSymbol})` : ''}
                </div>
              </div>
              {f.labId && f.isActive && (
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button type="button" className="secondary-btn" onClick={() => void handleMoveSort(f, -10)}>{t('admin.fields.btn.moveUp')}</button>
                  <button type="button" className="secondary-btn" onClick={() => void handleMoveSort(f, 10)}>{t('admin.fields.btn.moveDown')}</button>
                  <button type="button" className="secondary-btn" onClick={() => void handleArchive(f.id)}>{t('admin.fields.btn.archive')}</button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <h4>{t('admin.fields.converterTitle', { count: dimensions.length })}</h4>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.5rem' }}>
          <select value={convDimKey} onChange={(e) => { setConvDimKey(e.target.value); setConvFromId(null); setConvToId(null); setConvResult(null); }}>
            {dimensions.map((d) => (
              <option key={d.id} value={d.dimensionKey}>{d.displayName} ({d.dimensionKey})</option>
            ))}
          </select>
          <input type="text" value={convVal} onChange={(e) => setConvVal(e.target.value)} style={{ width: '90px' }} />
          <UnitSelector dimensionKey={convDimKey} units={units} value={convFromId} onChange={setConvFromId} searchable />
          <span>→</span>
          <UnitSelector dimensionKey={convDimKey} units={units} value={convToId} onChange={setConvToId} searchable />
          <button type="button" className="primary-btn" onClick={() => void handleConvert()}>{t('admin.fields.convertBtn')}</button>
        </div>
        {convResult && (
          <div style={{ marginTop: '0.6rem', fontSize: '0.92rem' }}>
            <strong>{convResult.originalValue} {convResult.fromUnit.symbol}</strong> ={' '}
            <strong>{convResult.convertedValue} {convResult.toUnit.symbol}</strong>{' '}
            <span style={{ color: 'var(--text-secondary)' }}>
              {t('admin.fields.baseUnitResult', { baseValue: convResult.baseValue })}
            </span>
          </div>
        )}
      </section>
    </div>
  );
};

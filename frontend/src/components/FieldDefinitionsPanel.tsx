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

const ENTITY_LABELS: Record<FieldEntityType, string> = {
  sample: 'Numune (sample)',
  experiment: 'Deney (experiment)',
  plant_material: 'Bitkisel Materyal (plant_material)',
  dataset: 'Bilimsel Veri Seti (dataset)',
};

const DATA_TYPE_LABELS: Record<FieldDataType, string> = {
  text: 'Metin (text)',
  integer: 'Tam Sayı (integer)',
  decimal: 'Ondalıklı Sayı (decimal)',
  boolean: 'Evet / Hayır (boolean)',
  date: 'Tarih (date)',
  datetime: 'Tarih & Saat (datetime)',
  enum: 'Tekli Seçim (enum)',
  multi_select: 'Çoklu Seçim (multi_select)',
};

export const FieldDefinitionsPanel: React.FC<FieldDefinitionsPanelProps> = ({ labId }) => {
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
      setError(err instanceof Error ? err.message : 'Alanlar ve birimler yüklenemedi.');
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
      setNotice('Yeni tipli kullanıcı alanı oluşturuldu.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Alan oluşturulamadı.');
    }
  };

  const handleArchive = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      await archiveFieldDefinitionApi(id);
      setNotice('Alan arşivlendi; geçmiş değerler korundu.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Alan arşivlenemedi.');
    }
  };

  const handleMoveSort = async (field: FieldDefinitionItem, delta: number) => {
    setError(null);
    try {
      await updateFieldDefinitionApi(field.id, { sortOrder: Math.max(0, field.sortOrder + delta) });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sıralama güncellenemedi.');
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
      setError(err instanceof Error ? err.message : 'Birim dönüşümü başarısız.');
    }
  };

  if (loading) {
    return <div className="empty-state">Özel alanlar ve birim kataloğu yükleniyor...</div>;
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
        <h4>Yeni Tipli Kullanıcı Alanı Tanımla</h4>
        <form onSubmit={(e) => void handleCreateField(e)} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '0.75rem', marginTop: '0.75rem' }}>
          <label>
            Kayıt Türü
            <select value={entityType} onChange={(e) => setEntityType(e.target.value as FieldEntityType)}>
              {Object.entries(ENTITY_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Alan Anahtarı (snake_case)
            <input value={fieldKey} onChange={(e) => setFieldKey(e.target.value)} placeholder="ornek_alan_key" required />
          </label>
          <label>
            Görünen Ad
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Dalga Boyu" required />
          </label>
          <label>
            Veri Tipi
            <select value={dataType} onChange={(e) => setDataType(e.target.value as FieldDataType)}>
              {Object.entries(DATA_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Sıra (sortOrder)
            <input type="number" value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value))} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <input type="checkbox" checked={isRequired} onChange={(e) => setIsRequired(e.target.checked)} />
            Zorunlu Alan
          </label>

          {(dataType === 'decimal' || dataType === 'integer') && (
            <>
              <label>
                Birim Boyutu (Opsiyonel)
                <select value={unitDimensionId} onChange={(e) => { setUnitDimensionId(e.target.value); setDefaultUnitId(null); }}>
                  <option value="">Birimsiz</option>
                  {dimensions.map((d) => (
                    <option key={d.id} value={d.id}>{d.displayName} ({d.dimensionKey})</option>
                  ))}
                </select>
              </label>
              {unitDimensionId && (
                <div>
                  <span>Varsayılan Birim</span>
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
              İzin Verilen Seçenekler (virgülle ayırın)
              <input value={allowedValuesRaw} onChange={(e) => setAllowedValuesRaw(e.target.value)} placeholder="Seçenek A, Seçenek B" required />
            </label>
          )}

          <div style={{ gridColumn: '1 / -1' }}>
            <button type="submit" className="primary-btn">Alanı Tanımla</button>
          </div>
        </form>
      </section>

      <section className="card">
        <h4>Tanımlı Kullanıcı Alanları ({fields.length})</h4>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.75rem' }}>
          {fields.map((f) => (
            <div key={f.id} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '0.7rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <div>
                <strong>{f.displayName}</strong> <code>{f.fieldKey}</code>{' '}
                <span className="badge">{f.entityType}</span>{' '}
                <span className="badge">{f.dataType}</span>{' '}
                {f.isRequired && <span className="badge">Zorunlu</span>}{' '}
                {!f.isActive && <span className="badge">Arşivlendi</span>}
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                  Sıra: {f.sortOrder} • Sürüm: v{f.version}
                  {f.unitDimensionKey ? ` • Boyut: ${f.unitDimensionKey}` : ''}
                  {f.defaultUnitSymbol ? ` (${f.defaultUnitSymbol})` : ''}
                </div>
              </div>
              {f.labId && f.isActive && (
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button type="button" className="secondary-btn" onClick={() => void handleMoveSort(f, -10)}>Yukarı</button>
                  <button type="button" className="secondary-btn" onClick={() => void handleMoveSort(f, 10)}>Aşağı</button>
                  <button type="button" className="secondary-btn" onClick={() => void handleArchive(f.id)}>Arşivle</button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <h4>Bilimsel Birim Dönüştürücü ({dimensions.length} Boyut)</h4>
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
          <button type="button" className="primary-btn" onClick={() => void handleConvert()}>Dönüştür</button>
        </div>
        {convResult && (
          <div style={{ marginTop: '0.6rem', fontSize: '0.92rem' }}>
            <strong>{convResult.originalValue} {convResult.fromUnit.symbol}</strong> ={' '}
            <strong>{convResult.convertedValue} {convResult.toUnit.symbol}</strong>{' '}
            <span style={{ color: 'var(--text-secondary)' }}>(Temel birim: {convResult.baseValue})</span>
          </div>
        )}
      </section>
    </div>
  );
};

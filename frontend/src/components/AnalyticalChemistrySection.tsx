import React, { useCallback, useEffect, useState } from 'react';
import {
  approveAnalyticalResultApi,
  archiveAnalyticalMethodApi,
  createAnalyticalCalibrationApi,
  createAnalyticalMethodApi,
  createAnalyticalPrepApi,
  createAnalyticalQcApi,
  createAnalyticalRunApi,
  fetchAnalyticalCalibrationsApi,
  fetchAnalyticalMethodsApi,
  fetchAnalyticalPrepsApi,
  fetchAnalyticalQcApi,
  fetchAnalyticalResultsApi,
  fetchAnalyticalRunsApi,
  fetchSamples,
  fetchUnitsApi,
  recordAnalyticalResultApi,
  verifyAnalyticalCalibrationApi,
} from '../api/client.js';
import type { LabRole, SampleItem, UnitDefinitionItem } from '../types/api.js';
import { UnitSelector } from './UnitSelector.js';

interface AnalyticalChemistrySectionProps {
  labId: string;
  userRole: LabRole;
  moduleWritable?: boolean;
}

type AnalyticalTab = 'methods' | 'preparations' | 'calibrations' | 'runs_results' | 'qc';

const TECHNIQUES = [
  { key: 'hplc', label: 'HPLC' },
  { key: 'gc', label: 'GC' },
  { key: 'gc_ms', label: 'GC-MS' },
  { key: 'lc_ms_ms', label: 'LC-MS/MS' },
  { key: 'uv_vis', label: 'UV-Vis Spektrofotometri' },
  { key: 'ftir', label: 'FTIR' },
  { key: 'aas', label: 'AAS' },
  { key: 'icp_oes', label: 'ICP-OES' },
  { key: 'icp_ms', label: 'ICP-MS' },
  { key: 'ion_chromatography', label: 'İyon Kromatografisi' },
  { key: 'titration', label: 'Titrasyon' },
  { key: 'gravimetric', label: 'Gravimetrik Analiz' },
  { key: 'electrochemical', label: 'Elektrokimyasal Analiz' },
  { key: 'other', label: 'Diğer' },
];

export const AnalyticalChemistrySection: React.FC<AnalyticalChemistrySectionProps> = ({
  labId,
  userRole,
  moduleWritable = true,
}) => {
  const canWrite = moduleWritable && userRole !== 'viewer';
  const [activeTab, setActiveTab] = useState<AnalyticalTab>('methods');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [methods, setMethods] = useState<Array<Record<string, unknown>>>([]);
  const [preps, setPreps] = useState<Array<Record<string, unknown>>>([]);
  const [calibrations, setCalibrations] = useState<Array<Record<string, unknown>>>([]);
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [results, setResults] = useState<Array<Record<string, unknown>>>([]);
  const [qcRecords, setQcRecords] = useState<Array<Record<string, unknown>>>([]);
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [units, setUnits] = useState<UnitDefinitionItem[]>([]);

  // Method form
  const [mCode, setMCode] = useState('');
  const [mName, setMName] = useState('');
  const [mTech, setMTech] = useState('hplc');
  const [mAnalyte, setMAnalyte] = useState('');
  const [mUnitId, setMUnitId] = useState('');

  // Prep form
  const [pCode, setPCode] = useState('');
  const [pSampleId, setPSampleId] = useState('');
  const [pType, setPType] = useState('extraction');
  const [pRole, setPRole] = useState('unknown');
  const [pDilution, setPDilution] = useState('1');

  // Calibration form
  const [cCode, setCCode] = useState('');
  const [cMethodId, setCMethodId] = useState('');
  const [cUnitId, setCUnitId] = useState('');
  const [cRegType, setCRegType] = useState('linear_ols');
  const [cSaMode, setCSaMode] = useState<'constant_volume' | 'variable_volume'>('constant_volume');
  const [cSampleVol, setCSampleVol] = useState('');
  const [cFinalVol, setCFinalVol] = useState('');
  const [cIsName, setCIsName] = useState('');
  const [cIsConc, setCIsConc] = useState('10');
  const [cPointsText, setCPointsText] = useState('1:100, 5:500, 10:1000, 20:2000');

  // Run & Result form
  const [rCode, setRCode] = useState('');
  const [rSampleId, setRSampleId] = useState('');
  const [rMethodId, setRMethodId] = useState('');
  const [rCalId, setRCalId] = useState('');
  const [rPrepId, setRPrepId] = useState('');
  const [rSignal, setRSignal] = useState('');
  const [rIsSignal, setRIsSignal] = useState('');
  const [rIsConc, setRIsConc] = useState('');
  const [resRunId, setResRunId] = useState('');
  const [resUnitId, setResUnitId] = useState('');

  // QC form
  const [qCode, setQCode] = useState('');
  const [qMethodId, setQMethodId] = useState('');
  const [qType, setQType] = useState('control_chart');
  const [qMeasured, setQMeasured] = useState('');
  const [qLcl, setQLcl] = useState('');
  const [qUcl, setQUcl] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mRes, pRes, cRes, rRes, resRes, qRes, sRes, uRes] = await Promise.all([
        fetchAnalyticalMethodsApi(),
        fetchAnalyticalPrepsApi(),
        fetchAnalyticalCalibrationsApi(),
        fetchAnalyticalRunsApi(),
        fetchAnalyticalResultsApi(),
        fetchAnalyticalQcApi(),
        fetchSamples({ pageSize: 50 }),
        fetchUnitsApi(),
      ]);
      setMethods(mRes.methods);
      setPreps(pRes.preparations);
      setCalibrations(cRes.calibrations);
      setRuns(rRes.runs);
      setResults(resRes.results);
      setQcRecords(qRes.qcRecords);
      setSamples(sRes.items ?? []);
      setUnits(uRes.units ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analitik kimya verileri yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [labId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await createAnalyticalMethodApi({
        methodCode: mCode.trim(),
        name: mName.trim(),
        technique: mTech,
        analyteName: mAnalyte.trim(),
        defaultUnitId: mUnitId || null,
      });
      setMCode('');
      setMName('');
      setMAnalyte('');
      setNotice('Analitik metot kaydedildi.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Metot oluşturulamadı.');
    }
  };

  const handleCreatePrep = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await createAnalyticalPrepApi({
        prepCode: pCode.trim(),
        sampleId: pSampleId,
        prepType: pType,
        sampleRole: pRole,
        dilutionFactor: Number(pDilution) || 1,
      });
      setPCode('');
      setNotice('Numune hazırlama kaydı eklendi.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Numune hazırlama kaydedilemedi.');
    }
  };

  const handleCreateCalibration = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const standardsPoints = cPointsText
        .split(',')
        .map((pair, idx) => {
          const parts = pair.trim().split(':');
          const pt: Record<string, unknown> = {
            level: `S${idx + 1}`,
            concentration: Number(parts[0]),
            response: Number(parts[1]),
          };
          if (cRegType === 'internal_standard' && parts[2] !== undefined) {
            pt.internalStandardSignal = Number(parts[2]);
            if (cIsConc) pt.internalStandardConcentration = Number(cIsConc);
          }
          if (cRegType === 'standard_addition' && cSaMode === 'variable_volume' && parts[2] !== undefined) {
            pt.totalVolumeMl = Number(parts[2]);
          }
          return pt;
        })
        .filter((p) => Number.isFinite(p.concentration) && Number.isFinite(p.response));

      await createAnalyticalCalibrationApi({
        calibrationCode: cCode.trim(),
        analyticalMethodId: cMethodId,
        unitId: cUnitId || null,
        regressionType: cRegType,
        ...(cRegType === 'standard_addition'
          ? {
              standardAdditionMode: cSaMode,
              ...(cSampleVol ? { sampleVolumeMl: Number(cSampleVol) } : {}),
              ...(cFinalVol ? { finalVolumeMl: Number(cFinalVol) } : {}),
            }
          : {}),
        ...(cRegType === 'internal_standard'
          ? {
              ...(cIsName.trim() ? { internalStandardName: cIsName.trim() } : {}),
              ...(cIsConc ? { internalStandardConcentration: Number(cIsConc) } : {}),
            }
          : {}),
        standardsPoints,
      });
      setCCode('');
      setNotice('Kalibrasyon eğrisi hesaplandı ve kaydedildi.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kalibrasyon oluşturulamadı.');
    }
  };

  const selectedRunCalibration = calibrations.find((c) => String(c.id) === rCalId);
  const selectedRunRegType = selectedRunCalibration ? String(selectedRunCalibration.regressionType) : '';

  const handleCreateRun = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await createAnalyticalRunApi({
        runCode: rCode.trim(),
        sampleId: rSampleId,
        analyticalMethodId: rMethodId,
        calibrationId: rCalId || null,
        preparationId: rPrepId || null,
        rawSignalValue: rSignal ? Number(rSignal) : null,
        ...(rIsSignal ? { internalStandardSignal: Number(rIsSignal) } : {}),
        ...(rIsConc ? { internalStandardConcentration: Number(rIsConc) } : {}),
      });
      setRCode('');
      setRSignal('');
      setRIsSignal('');
      setNotice('Cihaz çalıştırma kaydı oluşturuldu.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Çalıştırma oluşturulamadı.');
    }
  };

  const handleRecordResult = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await recordAnalyticalResultApi({
        runId: resRunId,
        unitId: resUnitId,
      });
      setNotice('Analitik sonuç kalibrasyon ve seyreltme ile hesaplanıp kaydedildi.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sonuç kaydedilemedi.');
    }
  };

  const handleCreateQc = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await createAnalyticalQcApi({
        qcCode: qCode.trim(),
        analyticalMethodId: qMethodId,
        qcType: qType,
        measuredValue: Number(qMeasured),
        lowerControlLimit: qLcl ? Number(qLcl) : null,
        upperControlLimit: qUcl ? Number(qUcl) : null,
      });
      setQCode('');
      setQMeasured('');
      setNotice('QC kaydı oluşturuldu.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QC kaydı oluşturulamadı.');
    }
  };

  if (loading) {
    return <div className="empty-state">Analitik kimya modülü yükleniyor...</div>;
  }

  return (
    <section className="section-container">
      <div className="section-header">
        <div>
          <h2>Analitik Kimya ve Enstrümantal Analiz</h2>
          <p className="section-subtitle">
            Kromatografi, spektroskopi, numune hazırlama, kalibrasyon, kantifikasyon ve QC izleme.
          </p>
        </div>
      </div>

      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && (
        <div role="status" className="ui-notice-success">
          {notice}
        </div>
      )}

      <div className="subtabs-bar" style={{ marginBottom: '1rem' }}>
        {(
          [
            ['methods', `Analitik Yöntemler (${methods.length})`],
            ['preparations', `Numune Hazırlama (${preps.length})`],
            ['calibrations', `Kalibrasyon & Standartlar (${calibrations.length})`],
            ['runs_results', `Çalıştırmalar & Sonuçlar (${results.length})`],
            ['qc', `QC & Validasyon (${qcRecords.length})`],
          ] as Array<[AnalyticalTab, string]>
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`subtab-btn ${activeTab === k ? 'active' : ''}`}
            onClick={() => setActiveTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'methods' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <form onSubmit={(e) => void handleCreateMethod(e)} className="card" style={{ display: 'grid', gap: '0.6rem' }}>
              <h4>Yeni Analitik Metot Tanımla</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.5rem' }}>
                <input required placeholder="Metot Kodu (ör. HPLC-01)" value={mCode} onChange={(e) => setMCode(e.target.value)} />
                <input required placeholder="Metot Adı" value={mName} onChange={(e) => setMName(e.target.value)} />
                <select value={mTech} onChange={(e) => setMTech(e.target.value)}>
                  {TECHNIQUES.map((t) => (
                    <option key={t.key} value={t.key}>{t.label}</option>
                  ))}
                </select>
                <input required placeholder="Analit (ör. Kafein)" value={mAnalyte} onChange={(e) => setMAnalyte(e.target.value)} />
                <UnitSelector units={units} value={mUnitId || null} onChange={(id) => setMUnitId(id ?? '')} />
              </div>
              <div>
                <button type="submit" className="primary-btn">Metodu Kaydet</button>
              </div>
            </form>
          )}
          <div className="card">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Kod</th><th>Ad</th><th>Teknik</th><th>Analit</th><th>Sürüm</th><th>Durum</th><th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {methods.map((m) => (
                  <tr key={String(m.id)}>
                    <td><code>{String(m.methodCode)}</code></td>
                    <td>{String(m.name)}</td>
                    <td>{String(m.technique)}</td>
                    <td>{String(m.analyteName)}</td>
                    <td>v{String(m.version)}</td>
                    <td>{String(m.status)}</td>
                    <td>
                      {canWrite && m.status !== 'archived' && (
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => void archiveAnalyticalMethodApi(String(m.id)).then(loadAll)}
                        >
                          Arşivle
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'preparations' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <form onSubmit={(e) => void handleCreatePrep(e)} className="card" style={{ display: 'grid', gap: '0.6rem' }}>
              <h4>Numune Hazırlama Kaydı</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.5rem' }}>
                <input required placeholder="Hazırlık Kodu (ör. PREP-01)" value={pCode} onChange={(e) => setPCode(e.target.value)} />
                <select required value={pSampleId} onChange={(e) => setPSampleId(e.target.value)}>
                  <option value="">Numune seçin...</option>
                  {samples.map((s) => (
                    <option key={s.id} value={s.id}>{s.sampleCode} — {s.name}</option>
                  ))}
                </select>
                <select value={pType} onChange={(e) => setPType(e.target.value)}>
                  <option value="acceptance">Kabul</option>
                  <option value="extraction">Ekstraksiyon</option>
                  <option value="dilution">Seyreltme</option>
                  <option value="filtration">Filtrasyon</option>
                  <option value="digestion">Sindirim (Digestion)</option>
                  <option value="subsampling">Alt Örnekleme</option>
                </select>
                <select value={pRole} onChange={(e) => setPRole(e.target.value)}>
                  <option value="unknown">Numune (Unknown)</option>
                  <option value="blank">Kör (Blank)</option>
                  <option value="control">Kontrol</option>
                  <option value="spike">Spike</option>
                  <option value="reference_material">Referans Materyal</option>
                </select>
                <input type="number" step="0.01" min="0.0001" placeholder="Seyreltme Faktörü" value={pDilution} onChange={(e) => setPDilution(e.target.value)} />
              </div>
              <div><button type="submit" className="primary-btn">Hazırlığı Kaydet</button></div>
            </form>
          )}
          <div className="card">
            <table className="data-table">
              <thead><tr><th>Kod</th><th>Numune</th><th>İşlem</th><th>Rol</th><th>Seyreltme</th></tr></thead>
              <tbody>
                {preps.map((p) => (
                  <tr key={String(p.id)}>
                    <td><code>{String(p.prepCode)}</code></td>
                    <td>{String(p.sampleCode)} — {String(p.sampleName)}</td>
                    <td>{String(p.prepType)}</td>
                    <td>{String(p.sampleRole)}</td>
                    <td>{String(p.dilutionFactor)}x</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'calibrations' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <form onSubmit={(e) => void handleCreateCalibration(e)} className="card" style={{ display: 'grid', gap: '0.6rem' }}>
              <h4>Kalibrasyon Eğrisi Oluştur</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.5rem' }}>
                <input required placeholder="Kalibrasyon Kodu" value={cCode} onChange={(e) => setCCode(e.target.value)} />
                <select required value={cMethodId} onChange={(e) => setCMethodId(e.target.value)}>
                  <option value="">Analitik Metot seçin...</option>
                  {methods.filter((m) => m.status === 'active').map((m) => (
                    <option key={String(m.id)} value={String(m.id)}>{String(m.methodCode)} — {String(m.name)}</option>
                  ))}
                </select>
                <UnitSelector units={units} value={cUnitId || null} onChange={(id) => setCUnitId(id ?? '')} />
                <select
                  value={cRegType}
                  onChange={(e) => {
                    const next = e.target.value;
                    setCRegType(next);
                    if (next === 'standard_addition') {
                      setCPointsText('0:100, 5:200, 10:300, 15:400');
                    } else if (next === 'internal_standard') {
                      setCPointsText('1:50:100, 5:250:100, 10:500:100, 20:1000:100');
                    } else {
                      setCPointsText('1:100, 5:500, 10:1000, 20:2000');
                    }
                  }}
                >
                  <option value="linear_ols">Standart Lineer OLS</option>
                  <option value="weighted_1_x">Ağırlıklı 1/x</option>
                  <option value="weighted_1_x2">Ağırlıklı 1/x²</option>
                  <option value="standard_addition">Standart Ekleme (Standard Addition)</option>
                  <option value="internal_standard">İç Standart (Internal Standard)</option>
                </select>
              </div>
              {cRegType === 'standard_addition' && (
                <div className="ui-subtle-panel ui-form-grid-2">
                  <select value={cSaMode} onChange={(e) => setCSaMode(e.target.value as 'constant_volume' | 'variable_volume')}>
                    <option value="constant_volume">Sabit Toplam Hacim (V₀ → Vf)</option>
                    <option value="variable_volume">Değişen Toplam Hacim (Vᵢ = V₀ + Vstd)</option>
                  </select>
                  <input type="number" step="any" min="0.0001" placeholder="Numune Hacmi V₀ (mL)" value={cSampleVol} onChange={(e) => setCSampleVol(e.target.value)} />
                  {cSaMode === 'constant_volume' && (
                    <input type="number" step="any" min="0.0001" placeholder="Son Hacim Vf (mL)" value={cFinalVol} onChange={(e) => setCFinalVol(e.target.value)} />
                  )}
                  <small style={{ gridColumn: '1 / -1', opacity: 0.85 }}>
                    {cSaMode === 'constant_volume'
                      ? 'Format: eklenen_kons:sinyal (ör. 0:100, 5:200, 10:300). Negatif x-kesişimi (-b/m) ile C_meas ve Vf/V₀ düzeltmesi hesaplanır.'
                      : 'Format: eklenen_kons:sinyal:toplam_hacim_mL (ör. 0:100:10, 5:190:10.5, 10:272.7:11). Sinyaller Vᵢ/V₀ ile düzeltilir.'}
                  </small>
                </div>
              )}
              {cRegType === 'internal_standard' && (
                <div className="ui-subtle-panel ui-form-grid-2">
                  <input placeholder="İç Standart Adı (ör. Kafein-d3)" value={cIsName} onChange={(e) => setCIsName(e.target.value)} />
                  <input required type="number" step="any" min="0.000001" placeholder="İç Standart Kons. C_IS (>0)" value={cIsConc} onChange={(e) => setCIsConc(e.target.value)} />
                  <small style={{ gridColumn: '1 / -1', opacity: 0.85 }}>
                    Format: C_analit:S_analit:S_IS (ör. 1:50:100, 5:250:100). Regresyon sinyal oranı (S_analit / S_IS) ve konsantrasyon oranı (C_analit / C_IS) üzerinden kurulur.
                  </small>
                </div>
              )}
              <input
                required
                placeholder={
                  cRegType === 'internal_standard'
                    ? 'Noktalar: C_analit:S_analit:S_IS, ...'
                    : cRegType === 'standard_addition' && cSaMode === 'variable_volume'
                    ? 'Noktalar: C_eklenen:Sinyal:V_toplam_mL, ...'
                    : 'Standartlar (kons:yanıt, ...)'
                }
                value={cPointsText}
                onChange={(e) => setCPointsText(e.target.value)}
              />
              <div><button type="submit" className="primary-btn">Kalibrasyonu Hesapla & Kaydet</button></div>
            </form>
          )}
          <div className="card">
            <table className="data-table">
              <thead><tr><th>Kod (Sürüm)</th><th>Metot</th><th>Model</th><th>Eğim / Kesim / R²</th><th>LOD / LOQ / Özel</th><th>Durum</th><th>İşlem</th></tr></thead>
              <tbody>
                {calibrations.map((c) => {
                  const cp = (c.calculationParameters ?? {}) as Record<string, unknown>;
                  return (
                    <tr key={String(c.id)}>
                      <td><code>{String(c.calibrationCode)}</code> <small>(v{String(c.calibrationVersion ?? 1)})</small></td>
                      <td>{String(c.methodCode)}</td>
                      <td>{String(c.regressionType)}</td>
                      <td>{Number(c.slope).toFixed(4)} / {Number(c.intercept).toFixed(4)} / {Number(c.rSquared).toFixed(6)}</td>
                      <td>
                        {c.calculatedLod !== null ? Number(c.calculatedLod).toFixed(4) : '-'} / {c.calculatedLoq !== null ? Number(c.calculatedLoq).toFixed(4) : '-'}
                        {c.regressionType === 'standard_addition' && cp.measuredConcentration !== undefined && (
                          <div><small>C₀ = {Number(cp.measuredConcentration).toFixed(4)} (x₀ = {Number(cp.xIntercept).toFixed(4)})</small></div>
                        )}
                      </td>
                      <td>{String(c.verificationStatus)}</td>
                      <td>
                        {canWrite && c.verificationStatus === 'pending' && (
                          <button type="button" className="secondary-btn" onClick={() => void verifyAnalyticalCalibrationApi(String(c.id), 'verified').then(loadAll)}>
                            Doğrula
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'runs_results' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <form onSubmit={(e) => void handleCreateRun(e)} className="card" style={{ display: 'grid', gap: '0.6rem' }}>
              <h4>Yeni Cihaz Çalıştırması (Ham Veri)</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.5rem' }}>
                <input required placeholder="Çalıştırma Kodu" value={rCode} onChange={(e) => setRCode(e.target.value)} />
                <select required value={rSampleId} onChange={(e) => setRSampleId(e.target.value)}>
                  <option value="">Numune...</option>
                  {samples.map((s) => <option key={s.id} value={s.id}>{s.sampleCode}</option>)}
                </select>
                <select required value={rMethodId} onChange={(e) => setRMethodId(e.target.value)}>
                  <option value="">Metot...</option>
                  {methods.filter((m) => m.status === 'active').map((m) => <option key={String(m.id)} value={String(m.id)}>{String(m.methodCode)}</option>)}
                </select>
                <select value={rCalId} onChange={(e) => setRCalId(e.target.value)}>
                  <option value="">Kalibrasyon (opsiyonel)</option>
                  {calibrations.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.calibrationCode)}</option>)}
                </select>
                <select value={rPrepId} onChange={(e) => setRPrepId(e.target.value)}>
                  <option value="">Hazırlık (opsiyonel)</option>
                  {preps.map((p) => <option key={String(p.id)} value={String(p.id)}>{String(p.prepCode)} ({String(p.dilutionFactor)}x)</option>)}
                </select>
                <input type="number" step="any" placeholder={selectedRunRegType === 'internal_standard' ? 'Analit Sinyali' : 'Ham Sinyal'} value={rSignal} onChange={(e) => setRSignal(e.target.value)} />
                {selectedRunRegType === 'internal_standard' && (
                  <>
                    <input required type="number" step="any" min="0.000001" placeholder="İç Standart Sinyali (S_IS > 0)" value={rIsSignal} onChange={(e) => setRIsSignal(e.target.value)} />
                    <input type="number" step="any" min="0.000001" placeholder="İç Standart Kons. C_IS (opsiyonel)" value={rIsConc} onChange={(e) => setRIsConc(e.target.value)} />
                  </>
                )}
              </div>
              {selectedRunRegType === 'internal_standard' && rSignal && rIsSignal && Number(rIsSignal) > 0 && (
                <small style={{ opacity: 0.85 }}>
                  Hesaplanan Sinyal Oranı (S_analit / S_IS): <strong>{(Number(rSignal) / Number(rIsSignal)).toFixed(6)}</strong>
                </small>
              )}
              {selectedRunRegType === 'standard_addition' && (
                <small style={{ opacity: 0.85 }}>
                  Standart Ekleme modu: Konsantrasyon doğrudan kalibrasyonun negatif x-kesişiminden (-b/m) ve hacim/seyreltme düzeltmesinden hesaplanır.
                </small>
              )}
              <div><button type="submit" className="primary-btn">Çalıştırmayı Kaydet</button></div>
            </form>
          )}
          {canWrite && runs.length > 0 && (
            <form onSubmit={(e) => void handleRecordResult(e)} className="card" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <strong>Sonuç Hesapla:</strong>
              <select required value={resRunId} onChange={(e) => setResRunId(e.target.value)}>
                <option value="">Çalıştırma seçin...</option>
                {runs.map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.runCode)} ({String(r.sampleCode)})</option>)}
              </select>
              <UnitSelector units={units} value={resUnitId || null} onChange={(id) => setResUnitId(id ?? '')} />
              <button type="submit" className="primary-btn">Kantifikasyon Hesapla</button>
            </form>
          )}
          <div className="card">
            <table className="data-table">
              <thead><tr><th>Çalıştırma</th><th>Numune</th><th>Analit</th><th>Sürüm</th><th>Sonuç (Seyreltmeli)</th><th>Onay</th><th>İşlem</th></tr></thead>
              <tbody>
                {results.map((r) => (
                  <tr key={String(r.id)}>
                    <td><code>{String(r.runCode)}</code></td>
                    <td>{String(r.sampleCode)}</td>
                    <td>{String(r.analyteName)}</td>
                    <td>v{String(r.resultVersion)}</td>
                    <td>{Number(r.dilutionCorrectedConcentration).toFixed(4)} {String(r.unitSymbol ?? '')}</td>
                    <td>{String(r.approvalStatus)}</td>
                    <td>
                      {canWrite && r.approvalStatus === 'draft' && (
                        <button type="button" className="secondary-btn" onClick={() => void approveAnalyticalResultApi(String(r.id)).then(loadAll)}>
                          Onayla
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'qc' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {canWrite && (
            <form onSubmit={(e) => void handleCreateQc(e)} className="card" style={{ display: 'grid', gap: '0.6rem' }}>
              <h4>QC / Validasyon Kaydı</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.5rem' }}>
                <input required placeholder="QC Kodu" value={qCode} onChange={(e) => setQCode(e.target.value)} />
                <select required value={qMethodId} onChange={(e) => setQMethodId(e.target.value)}>
                  <option value="">Metot...</option>
                  {methods.map((m) => <option key={String(m.id)} value={String(m.id)}>{String(m.methodCode)}</option>)}
                </select>
                <select value={qType} onChange={(e) => setQType(e.target.value)}>
                  <option value="control_chart">Kontrol Grafiği</option>
                  <option value="method_validation">Metot Validasyonu</option>
                  <option value="spike_recovery">Spike Geri Kazanım</option>
                  <option value="duplicate_precision">Tekrar Kesinlik</option>
                </select>
                <input required type="number" step="any" placeholder="Ölçülen Değer" value={qMeasured} onChange={(e) => setQMeasured(e.target.value)} />
                <input type="number" step="any" placeholder="Alt Kontrol Sınırı (LCL)" value={qLcl} onChange={(e) => setQLcl(e.target.value)} />
                <input type="number" step="any" placeholder="Üst Kontrol Sınırı (UCL)" value={qUcl} onChange={(e) => setQUcl(e.target.value)} />
              </div>
              <div><button type="submit" className="primary-btn">QC Kaydet</button></div>
            </form>
          )}
          <div className="card">
            <table className="data-table">
              <thead><tr><th>Kod</th><th>Metot</th><th>Tür</th><th>Ölçülen</th><th>Sınırlar (LCL–UCL)</th><th>Durum</th></tr></thead>
              <tbody>
                {qcRecords.map((q) => (
                  <tr key={String(q.id)}>
                    <td><code>{String(q.qcCode)}</code></td>
                    <td>{String(q.methodCode)}</td>
                    <td>{String(q.qcType)}</td>
                    <td>{Number(q.measuredValue).toFixed(4)}</td>
                    <td>{String(q.lowerControlLimit ?? '-')} — {String(q.upperControlLimit ?? '-')}</td>
                    <td>{String(q.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};

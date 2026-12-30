import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiClientError,
  approveAnalyticalResultApi,
  archiveAnalyticalMethodApi,
  createAnalyticalCalibrationApi,
  createAnalyticalMethodApi,
  createAnalyticalPrepApi,
  createAnalyticalQcApi,
  createAnalyticalRunApi,
  deleteAnalyticalMethodApi,
  deleteAnalyticalResultApi,
  deleteAnalyticalRunApi,
  downloadCoaPdfApi,
  fetchAnalyticalCalibrationsApi,
  fetchAnalyticalMethodsApi,
  fetchAnalyticalPrepsApi,
  fetchAnalyticalQcApi,
  fetchAnalyticalResultsApi,
  fetchAnalyticalRunsApi,
  fetchSamples,
  fetchUnitsApi,
  recordAnalyticalResultApi,
  reopenAnalyticalResultApi,
  triggerBrowserDownload,
  unarchiveAnalyticalMethodApi,
  updateAnalyticalMethodApi,
  updateAnalyticalRunApi,
  verifyAnalyticalCalibrationApi,
} from '../api/client.js';
import type { InlineSignaturePayload, LabRole, SampleItem, UnitDefinitionItem } from '../types/api.js';
import { useI18n } from '../i18n/index.js';
import type { trAnalytical } from '../i18n/locales/tr/analytical.js';
import { ElectronicSignatureModal } from './ElectronicSignatureModal.js';
import { InstrumentParserDrawer } from './InstrumentParserDrawer.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { UnitSelector } from './UnitSelector.js';

interface AnalyticalChemistrySectionProps {
  labId: string;
  userRole: LabRole;
  moduleWritable?: boolean;
}

type AnalyticalTab = 'methods' | 'preparations' | 'calibrations' | 'runs_results' | 'qc';
type AnalyticalKey = keyof typeof trAnalytical;

const TECHNIQUES: Array<{ key: string; labelKey: AnalyticalKey }> = [
  { key: 'hplc', labelKey: 'analytical.technique.hplc' },
  { key: 'gc', labelKey: 'analytical.technique.gc' },
  { key: 'gc_ms', labelKey: 'analytical.technique.gc_ms' },
  { key: 'lc_ms_ms', labelKey: 'analytical.technique.lc_ms_ms' },
  { key: 'uv_vis', labelKey: 'analytical.technique.uv_vis' },
  { key: 'ftir', labelKey: 'analytical.technique.ftir' },
  { key: 'aas', labelKey: 'analytical.technique.aas' },
  { key: 'icp_oes', labelKey: 'analytical.technique.icp_oes' },
  { key: 'icp_ms', labelKey: 'analytical.technique.icp_ms' },
  { key: 'ion_chromatography', labelKey: 'analytical.technique.ion_chromatography' },
  { key: 'titration', labelKey: 'analytical.technique.titration' },
  { key: 'gravimetric', labelKey: 'analytical.technique.gravimetric' },
  { key: 'electrochemical', labelKey: 'analytical.technique.electrochemical' },
  { key: 'other', labelKey: 'analytical.technique.other' },
];

export const AnalyticalChemistrySection: React.FC<AnalyticalChemistrySectionProps> = ({
  labId,
  userRole,
  moduleWritable = true,
}) => {
  const { t } = useI18n();
  const canWrite = moduleWritable && userRole !== 'viewer';
  const isLabAdmin = userRole === 'lab_admin';
  const [chemEditTarget, setChemEditTarget] = useState<
    | { kind: 'method'; id: string; code: string; name: string; analyteName: string; matrixType: string }
    | { kind: 'run'; id: string; code: string; dilutionFactor: string; notes: string }
    | null
  >(null);
  const [chemEditSaving, setChemEditSaving] = useState(false);
  const [chemDeleteTarget, setChemDeleteTarget] = useState<
    | { kind: 'method'; id: string; label: string; isArchived: boolean }
    | { kind: 'run'; id: string; label: string }
    | { kind: 'result'; id: string; label: string }
    | null
  >(null);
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
  const [mSpecMin, setMSpecMin] = useState('');
  const [mSpecMax, setMSpecMax] = useState('');
  const [mSpecUnit, setMSpecUnit] = useState('');
  const [mUncertainty, setMUncertainty] = useState('');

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
  const [resSpecMin, setResSpecMin] = useState('');
  const [resSpecMax, setResSpecMax] = useState('');
  const [resUncertainty, setResUncertainty] = useState('');
  const [esignTarget, setEsignTarget] = useState<{
    resultId: string;
    label: string;
    forApproval: boolean;
  } | null>(null);
  const [parserOpen, setParserOpen] = useState(false);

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
      setError(err instanceof Error ? err.message : t('analytical.error.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [labId, t]);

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
        specMin: mSpecMin !== '' ? Number(mSpecMin) : null,
        specMax: mSpecMax !== '' ? Number(mSpecMax) : null,
        specUnit: mSpecUnit.trim() || null,
        measurementUncertainty: mUncertainty !== '' ? Number(mUncertainty) : null,
      });
      setMCode('');
      setMName('');
      setMAnalyte('');
      setMSpecMin('');
      setMSpecMax('');
      setMSpecUnit('');
      setMUncertainty('');
      setNotice(t('analytical.notice.methodSaved'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('analytical.error.methodCreateFailed'));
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
      setNotice(t('analytical.notice.prepSaved'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('analytical.error.prepCreateFailed'));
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
      setNotice(t('analytical.notice.calibrationSaved'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('analytical.error.calibrationCreateFailed'));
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
      setNotice(t('analytical.notice.runSaved'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('analytical.error.runCreateFailed'));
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
        ...(resSpecMin !== '' ? { specMin: Number(resSpecMin) } : {}),
        ...(resSpecMax !== '' ? { specMax: Number(resSpecMax) } : {}),
        ...(resUncertainty !== '' ? { measurementUncertainty: Number(resUncertainty) } : {}),
      });
      setResSpecMin('');
      setResSpecMax('');
      setResUncertainty('');
      setNotice(t('analytical.notice.resultRecorded'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('analytical.error.resultRecordFailed'));
    }
  };

  const handleApproveResult = async (
    resultId: string,
    label: string,
    signature?: InlineSignaturePayload
  ) => {
    setError(null);
    setNotice(null);
    try {
      await approveAnalyticalResultApi(resultId, signature);
      setNotice(t('analytical.notice.resultApproved'));
      await loadAll();
    } catch (err) {
      if (err instanceof ApiClientError && (err.statusCode === 428 || err.code === 'ELECTRONIC_SIGNATURE_REQUIRED')) {
        setEsignTarget({ resultId, label, forApproval: true });
        return;
      }
      if (signature) {
        throw err;
      }
      setError(err instanceof Error ? err.message : t('analytical.error.resultApproveFailed'));
    }
  };

  const handleDownloadCoa = async (runId: string) => {
    setError(null);
    try {
      const { blob, fileName } = await downloadCoaPdfApi(runId);
      triggerBrowserDownload(blob, fileName);
      setNotice(t('analytical.notice.coaDownloaded', { fileName }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('analytical.error.coaDownloadFailed'));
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
      setNotice(t('analytical.notice.qcSaved'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('analytical.error.qcCreateFailed'));
    }
  };

  if (loading) {
    return <div className="empty-state">{t('analytical.loading')}</div>;
  }

  return (
    <section className="module-section chem-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('analytical.sectionTitle')}</h2>
          <p className="section-subtitle">{t('analytical.sectionSubtitle')}</p>
        </div>
        {canWrite && runs.length > 0 && (
          <div className="section-actions">
            <button
              type="button"
              className="secondary-btn"
              data-testid="analytical-open-parser-btn"
              onClick={() => setParserOpen(true)}
            >
              {t('analytical.openParserBtn')}
            </button>
          </div>
        )}
      </div>

      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && (
        <div role="status" className="ui-notice-success">
          {notice}
        </div>
      )}

      <div className="tab-row chem-tabs">
        {(
          [
            ['methods', t('analytical.tab.methods', { count: methods.length })],
            ['preparations', t('analytical.tab.preparations', { count: preps.length })],
            ['calibrations', t('analytical.tab.calibrations', { count: calibrations.length })],
            ['runs_results', t('analytical.tab.runsResults', { count: results.length })],
            ['qc', t('analytical.tab.qc', { count: qcRecords.length })],
          ] as Array<[AnalyticalTab, string]>
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`tab-btn ${activeTab === k ? 'active' : ''}`}
            onClick={() => setActiveTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'methods' && (
        <div className="chem-tab-stack">
          {canWrite && (
            <form onSubmit={(e) => void handleCreateMethod(e)} className="panel chem-form">
              <h3 className="chem-card-title">{t('analytical.methods.formTitle')}</h3>
              <div className="chem-form-grid">
                <input required placeholder={t('analytical.methods.codePlaceholder')} value={mCode} onChange={(e) => setMCode(e.target.value)} />
                <input required placeholder={t('analytical.methods.namePlaceholder')} value={mName} onChange={(e) => setMName(e.target.value)} />
                <select value={mTech} onChange={(e) => setMTech(e.target.value)}>
                  {TECHNIQUES.map((tech) => (
                    <option key={tech.key} value={tech.key}>{t(tech.labelKey)}</option>
                  ))}
                </select>
                <input required placeholder={t('analytical.methods.analytePlaceholder')} value={mAnalyte} onChange={(e) => setMAnalyte(e.target.value)} />
                <UnitSelector units={units} value={mUnitId || null} onChange={(id) => setMUnitId(id ?? '')} />
                <input type="number" step="any" placeholder={t('analytical.methods.specMinPlaceholder')} value={mSpecMin} onChange={(e) => setMSpecMin(e.target.value)} />
                <input type="number" step="any" placeholder={t('analytical.methods.specMaxPlaceholder')} value={mSpecMax} onChange={(e) => setMSpecMax(e.target.value)} />
                <input placeholder={t('analytical.methods.specUnitPlaceholder')} value={mSpecUnit} onChange={(e) => setMSpecUnit(e.target.value)} />
                <input type="number" step="any" min="0" placeholder={t('analytical.methods.uncertaintyPlaceholder')} value={mUncertainty} onChange={(e) => setMUncertainty(e.target.value)} />
              </div>
              <div className="chem-form-actions">
                <button type="submit" className="primary-btn">{t('analytical.methods.saveBtn')}</button>
              </div>
            </form>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('analytical.methods.colCode')}</th>
                  <th>{t('analytical.methods.colName')}</th>
                  <th>{t('analytical.methods.colTechnique')}</th>
                  <th>{t('analytical.methods.colAnalyte')}</th>
                  <th className="col-numeric">{t('analytical.methods.colVersion')}</th>
                  <th>{t('analytical.methods.colStatus')}</th>
                  <th className="col-actions">{t('analytical.methods.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {methods.map((m) => (
                  <tr key={String(m.id)}>
                    <td><code className="mono-code">{String(m.methodCode)}</code></td>
                    <td>{String(m.name)}</td>
                    <td>{String(m.technique)}</td>
                    <td>{String(m.analyteName)}</td>
                    <td className="col-numeric">v{String(m.version)}</td>
                    <td>
                      <span className={`badge ${m.status === 'active' ? 'badge-success' : ''}`}>
                        {String(m.status)}
                      </span>
                    </td>
                    <td className="col-actions">
                      <div className="chem-row-actions">
                        {canWrite && m.status !== 'archived' && (
                          <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => void archiveAnalyticalMethodApi(String(m.id)).then(loadAll)}
                          >
                            {t('analytical.methods.archiveBtn')}
                          </button>
                        )}
                        {isLabAdmin && m.status === 'archived' && (
                          <button
                            type="button"
                            className="secondary-btn"
                            data-testid={`analytical-method-unarchive-${String(m.methodCode)}`}
                            onClick={() =>
                              void unarchiveAnalyticalMethodApi(String(m.id)).then(async () => {
                                setNotice(t('adminCrud.feedback.unarchived', { label: String(m.methodCode) }));
                                await loadAll();
                              })
                            }
                          >
                            {t('adminCrud.actions.unarchive')}
                          </button>
                        )}
                        {isLabAdmin && (
                          <>
                            <button
                              type="button"
                              className="secondary-btn"
                              data-testid={`analytical-method-edit-${String(m.methodCode)}`}
                              onClick={() =>
                                setChemEditTarget({
                                  kind: 'method',
                                  id: String(m.id),
                                  code: String(m.methodCode),
                                  name: String(m.name ?? ''),
                                  analyteName: String(m.analyteName ?? ''),
                                  matrixType: String(m.matrixType ?? ''),
                                })
                              }
                            >
                              {t('adminCrud.actions.edit')}
                            </button>
                            <button
                              type="button"
                              className="ui-btn-danger"
                              data-testid={`analytical-method-delete-${String(m.methodCode)}`}
                              onClick={() =>
                                setChemDeleteTarget({
                                  kind: 'method',
                                  id: String(m.id),
                                  label: `${String(m.methodCode)} — ${String(m.name)}`,
                                  isArchived: m.status === 'archived',
                                })
                              }
                            >
                              {t('adminCrud.actions.delete')}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'preparations' && (
        <div className="chem-tab-stack">
          {canWrite && (
            <form onSubmit={(e) => void handleCreatePrep(e)} className="panel chem-form">
              <h3 className="chem-card-title">{t('analytical.preps.formTitle')}</h3>
              <div className="chem-form-grid">
                <input required placeholder={t('analytical.preps.codePlaceholder')} value={pCode} onChange={(e) => setPCode(e.target.value)} />
                <select required value={pSampleId} onChange={(e) => setPSampleId(e.target.value)}>
                  <option value="">{t('analytical.preps.selectSample')}</option>
                  {samples.map((s) => (
                    <option key={s.id} value={s.id}>{s.sampleCode} — {s.name}</option>
                  ))}
                </select>
                <select value={pType} onChange={(e) => setPType(e.target.value)}>
                  <option value="acceptance">{t('analytical.preps.type.acceptance')}</option>
                  <option value="extraction">{t('analytical.preps.type.extraction')}</option>
                  <option value="dilution">{t('analytical.preps.type.dilution')}</option>
                  <option value="filtration">{t('analytical.preps.type.filtration')}</option>
                  <option value="digestion">{t('analytical.preps.type.digestion')}</option>
                  <option value="subsampling">{t('analytical.preps.type.subsampling')}</option>
                </select>
                <select value={pRole} onChange={(e) => setPRole(e.target.value)}>
                  <option value="unknown">{t('analytical.preps.role.unknown')}</option>
                  <option value="blank">{t('analytical.preps.role.blank')}</option>
                  <option value="control">{t('analytical.preps.role.control')}</option>
                  <option value="spike">{t('analytical.preps.role.spike')}</option>
                  <option value="reference_material">{t('analytical.preps.role.reference_material')}</option>
                </select>
                <input type="number" step="0.01" min="0.0001" placeholder={t('analytical.preps.dilutionPlaceholder')} value={pDilution} onChange={(e) => setPDilution(e.target.value)} />
              </div>
              <div className="chem-form-actions">
                <button type="submit" className="primary-btn">{t('analytical.preps.saveBtn')}</button>
              </div>
            </form>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('analytical.preps.colCode')}</th>
                  <th>{t('analytical.preps.colSample')}</th>
                  <th>{t('analytical.preps.colOperation')}</th>
                  <th>{t('analytical.preps.colRole')}</th>
                  <th className="col-numeric">{t('analytical.preps.colDilution')}</th>
                </tr>
              </thead>
              <tbody>
                {preps.map((p) => (
                  <tr key={String(p.id)}>
                    <td><code className="mono-code">{String(p.prepCode)}</code></td>
                    <td><code className="mono-code">{String(p.sampleCode)}</code> — {String(p.sampleName)}</td>
                    <td>{String(p.prepType)}</td>
                    <td>{String(p.sampleRole)}</td>
                    <td className="col-numeric">{String(p.dilutionFactor)}x</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'calibrations' && (
        <div className="chem-tab-stack">
          {canWrite && (
            <form onSubmit={(e) => void handleCreateCalibration(e)} className="panel chem-form">
              <h3 className="chem-card-title">{t('analytical.calibrations.formTitle')}</h3>
              <div className="chem-form-grid">
                <input required placeholder={t('analytical.calibrations.codePlaceholder')} value={cCode} onChange={(e) => setCCode(e.target.value)} />
                <select required value={cMethodId} onChange={(e) => setCMethodId(e.target.value)}>
                  <option value="">{t('analytical.calibrations.selectMethod')}</option>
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
                  <option value="linear_ols">{t('analytical.calibrations.reg.linear_ols')}</option>
                  <option value="weighted_1_x">{t('analytical.calibrations.reg.weighted_1_x')}</option>
                  <option value="weighted_1_x2">{t('analytical.calibrations.reg.weighted_1_x2')}</option>
                  <option value="standard_addition">{t('analytical.calibrations.reg.standard_addition')}</option>
                  <option value="internal_standard">{t('analytical.calibrations.reg.internal_standard')}</option>
                </select>
              </div>
              {cRegType === 'standard_addition' && (
                <div className="chem-subtle-grid">
                  <select value={cSaMode} onChange={(e) => setCSaMode(e.target.value as 'constant_volume' | 'variable_volume')}>
                    <option value="constant_volume">{t('analytical.calibrations.saMode.constantVolume')}</option>
                    <option value="variable_volume">{t('analytical.calibrations.saMode.variableVolume')}</option>
                  </select>
                  <input type="number" step="any" min="0.0001" placeholder={t('analytical.calibrations.sampleVolPlaceholder')} value={cSampleVol} onChange={(e) => setCSampleVol(e.target.value)} />
                  {cSaMode === 'constant_volume' && (
                    <input type="number" step="any" min="0.0001" placeholder={t('analytical.calibrations.finalVolPlaceholder')} value={cFinalVol} onChange={(e) => setCFinalVol(e.target.value)} />
                  )}
                  <small className="chem-form-hint">
                    {cSaMode === 'constant_volume'
                      ? t('analytical.calibrations.saHintConstant')
                      : t('analytical.calibrations.saHintVariable')}
                  </small>
                </div>
              )}
              {cRegType === 'internal_standard' && (
                <div className="chem-subtle-grid">
                  <input placeholder={t('analytical.calibrations.isNamePlaceholder')} value={cIsName} onChange={(e) => setCIsName(e.target.value)} />
                  <input required type="number" step="any" min="0.000001" placeholder={t('analytical.calibrations.isConcPlaceholder')} value={cIsConc} onChange={(e) => setCIsConc(e.target.value)} />
                  <small className="chem-form-hint">
                    {t('analytical.calibrations.isHint')}
                  </small>
                </div>
              )}
              <input
                required
                placeholder={
                  cRegType === 'internal_standard'
                    ? t('analytical.calibrations.pointsPlaceholderIs')
                    : cRegType === 'standard_addition' && cSaMode === 'variable_volume'
                    ? t('analytical.calibrations.pointsPlaceholderSaVar')
                    : t('analytical.calibrations.pointsPlaceholderDefault')
                }
                value={cPointsText}
                onChange={(e) => setCPointsText(e.target.value)}
              />
              <div className="chem-form-actions">
                <button type="submit" className="primary-btn">{t('analytical.calibrations.saveBtn')}</button>
              </div>
            </form>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('analytical.calibrations.colCodeVersion')}</th>
                  <th>{t('analytical.calibrations.colMethod')}</th>
                  <th>{t('analytical.calibrations.colModel')}</th>
                  <th className="col-numeric">{t('analytical.calibrations.colSlopeInterceptR2')}</th>
                  <th className="col-numeric">{t('analytical.calibrations.colLodLoqSpecial')}</th>
                  <th>{t('analytical.calibrations.colStatus')}</th>
                  <th className="col-actions">{t('analytical.calibrations.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {calibrations.map((c) => {
                  const cp = (c.calculationParameters ?? {}) as Record<string, unknown>;
                  return (
                    <tr key={String(c.id)}>
                      <td>
                        <code className="mono-code">{String(c.calibrationCode)}</code>{' '}
                        <small className="chem-muted-meta">(v{String(c.calibrationVersion ?? 1)})</small>
                      </td>
                      <td><code className="mono-code">{String(c.methodCode)}</code></td>
                      <td>{String(c.regressionType)}</td>
                      <td className="col-numeric">
                        {Number(c.slope).toFixed(4)} / {Number(c.intercept).toFixed(4)} / {Number(c.rSquared).toFixed(6)}
                      </td>
                      <td className="col-numeric">
                        {c.calculatedLod !== null ? Number(c.calculatedLod).toFixed(4) : '-'} / {c.calculatedLoq !== null ? Number(c.calculatedLoq).toFixed(4) : '-'}
                        {c.regressionType === 'standard_addition' && cp.measuredConcentration !== undefined && (
                          <div className="chem-cell-subline">
                            C₀ = {Number(cp.measuredConcentration).toFixed(4)} (x₀ = {Number(cp.xIntercept).toFixed(4)})
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${c.verificationStatus === 'verified' ? 'badge-success' : ''}`}>
                          {String(c.verificationStatus)}
                        </span>
                      </td>
                      <td className="col-actions">
                        <div className="chem-row-actions">
                          {canWrite && c.verificationStatus === 'pending' && (
                            <button type="button" className="secondary-btn" onClick={() => void verifyAnalyticalCalibrationApi(String(c.id), 'verified').then(loadAll)}>
                              {t('analytical.calibrations.verifyBtn')}
                            </button>
                          )}
                        </div>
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
        <div className="chem-tab-stack">
          {canWrite && (
            <form onSubmit={(e) => void handleCreateRun(e)} className="panel chem-form">
              <h3 className="chem-card-title">{t('analytical.runs.formTitle')}</h3>
              <div className="chem-form-grid">
                <input required placeholder={t('analytical.runs.codePlaceholder')} value={rCode} onChange={(e) => setRCode(e.target.value)} />
                <select required value={rSampleId} onChange={(e) => setRSampleId(e.target.value)}>
                  <option value="">{t('analytical.runs.selectSample')}</option>
                  {samples.map((s) => <option key={s.id} value={s.id}>{s.sampleCode}</option>)}
                </select>
                <select required value={rMethodId} onChange={(e) => setRMethodId(e.target.value)}>
                  <option value="">{t('analytical.runs.selectMethod')}</option>
                  {methods.filter((m) => m.status === 'active').map((m) => <option key={String(m.id)} value={String(m.id)}>{String(m.methodCode)}</option>)}
                </select>
                <select value={rCalId} onChange={(e) => setRCalId(e.target.value)}>
                  <option value="">{t('analytical.runs.selectCalibration')}</option>
                  {calibrations.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.calibrationCode)}</option>)}
                </select>
                <select value={rPrepId} onChange={(e) => setRPrepId(e.target.value)}>
                  <option value="">{t('analytical.runs.selectPrep')}</option>
                  {preps.map((p) => <option key={String(p.id)} value={String(p.id)}>{String(p.prepCode)} ({String(p.dilutionFactor)}x)</option>)}
                </select>
                <input type="number" step="any" placeholder={selectedRunRegType === 'internal_standard' ? t('analytical.runs.analyteSignalPlaceholder') : t('analytical.runs.rawSignalPlaceholder')} value={rSignal} onChange={(e) => setRSignal(e.target.value)} />
                {selectedRunRegType === 'internal_standard' && (
                  <>
                    <input required type="number" step="any" min="0.000001" placeholder={t('analytical.runs.isSignalPlaceholder')} value={rIsSignal} onChange={(e) => setRIsSignal(e.target.value)} />
                    <input type="number" step="any" min="0.000001" placeholder={t('analytical.runs.isConcPlaceholder')} value={rIsConc} onChange={(e) => setRIsConc(e.target.value)} />
                  </>
                )}
              </div>
              {selectedRunRegType === 'internal_standard' && rSignal && rIsSignal && Number(rIsSignal) > 0 && (
                <small className="chem-inline-hint">
                  {t('analytical.runs.calculatedSignalRatio')} <strong>{(Number(rSignal) / Number(rIsSignal)).toFixed(6)}</strong>
                </small>
              )}
              {selectedRunRegType === 'standard_addition' && (
                <small className="chem-inline-hint">
                  {t('analytical.runs.saModeNote')}
                </small>
              )}
              <div className="chem-form-actions">
                <button type="submit" className="primary-btn">{t('analytical.runs.saveBtn')}</button>
              </div>
            </form>
          )}
          {canWrite && runs.length > 0 && (
            <form onSubmit={(e) => void handleRecordResult(e)} className="panel chem-inline-form">
              <strong className="chem-inline-label">{t('analytical.results.calculateLabel')}</strong>
              <select required value={resRunId} onChange={(e) => setResRunId(e.target.value)}>
                <option value="">{t('analytical.results.selectRun')}</option>
                {runs.map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.runCode)} ({String(r.sampleCode)})</option>)}
              </select>
              <UnitSelector units={units} value={resUnitId || null} onChange={(id) => setResUnitId(id ?? '')} />
              <input type="number" step="any" className="chem-input-compact" placeholder={t('analytical.results.specMinPlaceholder')} value={resSpecMin} onChange={(e) => setResSpecMin(e.target.value)} />
              <input type="number" step="any" className="chem-input-compact" placeholder={t('analytical.results.specMaxPlaceholder')} value={resSpecMax} onChange={(e) => setResSpecMax(e.target.value)} />
              <input type="number" step="any" min="0" className="chem-input-compact" placeholder={t('analytical.results.uncertaintyPlaceholder')} value={resUncertainty} onChange={(e) => setResUncertainty(e.target.value)} />
              <button type="submit" className="primary-btn">{t('analytical.results.calculateBtn')}</button>
            </form>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('analytical.results.colRun')}</th>
                  <th>{t('analytical.results.colSample')}</th>
                  <th>{t('analytical.results.colAnalyte')}</th>
                  <th className="col-numeric">{t('analytical.results.colVersion')}</th>
                  <th className="col-numeric">{t('analytical.results.colResultUncertainty')}</th>
                  <th>{t('analytical.results.colCompliance')}</th>
                  <th>{t('analytical.results.colApproval')}</th>
                  <th className="col-actions">{t('analytical.results.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => {
                  const verdict = String(r.complianceVerdict ?? 'not_evaluated');
                  const verdictLabel =
                    verdict === 'pass'
                      ? t('analytical.results.verdictPass')
                      : verdict === 'fail'
                      ? t('analytical.results.verdictFail')
                      : '—';
                  const verdictCls =
                    verdict === 'pass' ? 'badge badge-success' : verdict === 'fail' ? 'badge badge-danger' : 'badge';
                  const label = `${String(r.runCode)} · ${String(r.analyteName)} v${String(r.resultVersion)}`;
                  return (
                    <tr key={String(r.id)}>
                      <td><code className="mono-code">{String(r.runCode)}</code></td>
                      <td><code className="mono-code">{String(r.sampleCode)}</code></td>
                      <td>{String(r.analyteName)}</td>
                      <td className="col-numeric">v{String(r.resultVersion)}</td>
                      <td className="col-numeric">
                        {Number(r.dilutionCorrectedConcentration).toFixed(4)} {String(r.unitSymbol ?? '')}
                        {r.measurementUncertainty != null && (
                          <small className="chem-muted-meta"> (±{Number(r.measurementUncertainty).toFixed(4)})</small>
                        )}
                      </td>
                      <td><span className={verdictCls}>{verdictLabel}</span></td>
                      <td>
                        <span className={`badge ${r.approvalStatus === 'approved' ? 'badge-success' : ''}`}>
                          {String(r.approvalStatus)}
                        </span>
                      </td>
                      <td className="col-actions">
                        <div className="chem-row-actions">
                          {canWrite && r.approvalStatus === 'draft' && (
                            <button
                              type="button"
                              className="secondary-btn"
                              onClick={() => void handleApproveResult(String(r.id), label)}
                            >
                              {t('analytical.results.approveBtn')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="secondary-btn"
                            data-testid={`coa-download-btn-${String(r.runId)}`}
                            onClick={() => void handleDownloadCoa(String(r.runId))}
                          >
                            {t('analytical.results.downloadCoaBtn')}
                          </button>
                          <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => setEsignTarget({ resultId: String(r.id), label, forApproval: false })}
                          >
                            {t('analytical.results.esignBtn')}
                          </button>
                          {isLabAdmin && r.approvalStatus === 'approved' && (
                            <button
                              type="button"
                              className="secondary-btn"
                              data-testid={`analytical-result-reopen-${String(r.id)}`}
                              onClick={() => {
                                setError(null);
                                void reopenAnalyticalResultApi(String(r.id))
                                  .then(async () => {
                                    setNotice(t('adminCrud.feedback.reopened', { label }));
                                    await loadAll();
                                  })
                                  .catch((err) => setError(err instanceof Error ? err.message : t('api.error.requestFailed')));
                              }}
                            >
                              {t('adminCrud.actions.reopenDraft')}
                            </button>
                          )}
                          {isLabAdmin && (
                            <>
                              <button
                                type="button"
                                className="secondary-btn"
                                data-testid={`analytical-run-edit-${String(r.runCode)}`}
                                onClick={() =>
                                  setChemEditTarget({
                                    kind: 'run',
                                    id: String(r.runId),
                                    code: String(r.runCode),
                                    dilutionFactor: '1',
                                    notes: '',
                                  })
                                }
                              >
                                {t('adminCrud.actions.edit')}
                              </button>
                              <button
                                type="button"
                                className="ui-btn-danger"
                                data-testid={`analytical-result-delete-${String(r.id)}`}
                                onClick={() =>
                                  setChemDeleteTarget({
                                    kind: 'result',
                                    id: String(r.id),
                                    label,
                                  })
                                }
                              >
                                {t('adminCrud.actions.delete')}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'qc' && (
        <div className="chem-tab-stack">
          {canWrite && (
            <form onSubmit={(e) => void handleCreateQc(e)} className="panel chem-form">
              <h3 className="chem-card-title">{t('analytical.qc.formTitle')}</h3>
              <div className="chem-form-grid">
                <input required placeholder={t('analytical.qc.codePlaceholder')} value={qCode} onChange={(e) => setQCode(e.target.value)} />
                <select required value={qMethodId} onChange={(e) => setQMethodId(e.target.value)}>
                  <option value="">{t('analytical.qc.selectMethod')}</option>
                  {methods.map((m) => <option key={String(m.id)} value={String(m.id)}>{String(m.methodCode)}</option>)}
                </select>
                <select value={qType} onChange={(e) => setQType(e.target.value)}>
                  <option value="control_chart">{t('analytical.qc.type.control_chart')}</option>
                  <option value="method_validation">{t('analytical.qc.type.method_validation')}</option>
                  <option value="spike_recovery">{t('analytical.qc.type.spike_recovery')}</option>
                  <option value="duplicate_precision">{t('analytical.qc.type.duplicate_precision')}</option>
                </select>
                <input required type="number" step="any" placeholder={t('analytical.qc.measuredPlaceholder')} value={qMeasured} onChange={(e) => setQMeasured(e.target.value)} />
                <input type="number" step="any" placeholder={t('analytical.qc.lclPlaceholder')} value={qLcl} onChange={(e) => setQLcl(e.target.value)} />
                <input type="number" step="any" placeholder={t('analytical.qc.uclPlaceholder')} value={qUcl} onChange={(e) => setQUcl(e.target.value)} />
              </div>
              <div className="chem-form-actions">
                <button type="submit" className="primary-btn">{t('analytical.qc.saveBtn')}</button>
              </div>
            </form>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('analytical.qc.colCode')}</th>
                  <th>{t('analytical.qc.colMethod')}</th>
                  <th>{t('analytical.qc.colType')}</th>
                  <th className="col-numeric">{t('analytical.qc.colMeasured')}</th>
                  <th className="col-numeric">{t('analytical.qc.colLimits')}</th>
                  <th>{t('analytical.qc.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {qcRecords.map((q) => (
                  <tr key={String(q.id)}>
                    <td><code className="mono-code">{String(q.qcCode)}</code></td>
                    <td><code className="mono-code">{String(q.methodCode)}</code></td>
                    <td>{String(q.qcType)}</td>
                    <td className="col-numeric">{Number(q.measuredValue).toFixed(4)}</td>
                    <td className="col-numeric">{String(q.lowerControlLimit ?? '-')} — {String(q.upperControlLimit ?? '-')}</td>
                    <td>
                      <span
                        className={`badge ${
                          q.status === 'pass' || q.status === 'in_control'
                            ? 'badge-success'
                            : q.status === 'fail' || q.status === 'out_of_control'
                              ? 'badge-danger'
                              : ''
                        }`}
                      >
                        {String(q.status)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <InstrumentParserDrawer
        open={parserOpen}
        onClose={() => setParserOpen(false)}
        targetType="analytical_run"
        targetId={resRunId || String(runs[0]?.id ?? '')}
        targetLabel={
          (() => {
            const activeRun =
              runs.find((r) => String(r.id) === resRunId) ?? runs[0];
            return activeRun
              ? t('analytical.parser.targetLabelWithCode', { runCode: String(activeRun.runCode) })
              : t('analytical.parser.targetLabelFallback');
          })()
        }
        onImported={async () => {
          setNotice(t('analytical.notice.parserImported'));
          await loadAll();
        }}
      />
      <Drawer
        open={Boolean(chemEditTarget)}
        onClose={() => setChemEditTarget(null)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setChemEditTarget(null)}
              disabled={chemEditSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="analytical-edit-save-btn"
              disabled={chemEditSaving || !chemEditTarget}
              onClick={async () => {
                if (!chemEditTarget) return;
                setChemEditSaving(true);
                setError(null);
                try {
                  if (chemEditTarget.kind === 'method') {
                    await updateAnalyticalMethodApi(chemEditTarget.id, {
                      name: chemEditTarget.name.trim(),
                      analyteName: chemEditTarget.analyteName.trim(),
                      matrixType: chemEditTarget.matrixType.trim() || null,
                    });
                  } else {
                    await updateAnalyticalRunApi(chemEditTarget.id, {
                      dilutionFactor: Number(chemEditTarget.dilutionFactor) || 1,
                      notes: chemEditTarget.notes.trim() || null,
                    });
                  }
                  setNotice(t('adminCrud.feedback.updated', { label: chemEditTarget.code }));
                  setChemEditTarget(null);
                  await loadAll();
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('api.error.requestFailed'));
                } finally {
                  setChemEditSaving(false);
                }
              }}
            >
              {chemEditSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
            </button>
          </div>
        }
      >
        {chemEditTarget && (
          <div className="phase2-drawer-body">
            {chemEditTarget.kind === 'method' ? (
              <>
                <label className="field-label">
                  <span>{t('adminCrud.fields.name')}</span>
                  <input
                    type="text"
                    className="ui-input"
                    value={chemEditTarget.name}
                    onChange={(e) => setChemEditTarget({ ...chemEditTarget, name: e.target.value })}
                  />
                </label>
                <label className="field-label">
                  <span>{t('adminCrud.fields.analyteName')}</span>
                  <input
                    type="text"
                    className="ui-input"
                    value={chemEditTarget.analyteName}
                    onChange={(e) => setChemEditTarget({ ...chemEditTarget, analyteName: e.target.value })}
                  />
                </label>
                <label className="field-label">
                  <span>{t('adminCrud.fields.matrixType')}</span>
                  <input
                    type="text"
                    className="ui-input"
                    value={chemEditTarget.matrixType}
                    onChange={(e) => setChemEditTarget({ ...chemEditTarget, matrixType: e.target.value })}
                  />
                </label>
              </>
            ) : (
              <>
                <label className="field-label">
                  <span>{t('adminCrud.fields.dilutionFactor')}</span>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    className="ui-input"
                    value={chemEditTarget.dilutionFactor}
                    onChange={(e) => setChemEditTarget({ ...chemEditTarget, dilutionFactor: e.target.value })}
                  />
                </label>
                <label className="field-label">
                  <span>{t('adminCrud.fields.notes')}</span>
                  <textarea
                    className="ui-textarea"
                    rows={3}
                    value={chemEditTarget.notes}
                    onChange={(e) => setChemEditTarget({ ...chemEditTarget, notes: e.target.value })}
                  />
                </label>
              </>
            )}
          </div>
        )}
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={Boolean(chemDeleteTarget)}
        onClose={() => setChemDeleteTarget(null)}
        itemLabel={chemDeleteTarget?.label ?? ''}
        testIdPrefix="analytical"
        onConfirmDelete={async (force) => {
          if (!chemDeleteTarget) return;
          if (chemDeleteTarget.kind === 'method') {
            await deleteAnalyticalMethodApi(chemDeleteTarget.id, force);
          } else if (chemDeleteTarget.kind === 'run') {
            await deleteAnalyticalRunApi(chemDeleteTarget.id, force);
          } else {
            await deleteAnalyticalResultApi(chemDeleteTarget.id);
          }
          setNotice(t('adminCrud.feedback.deleted', { label: chemDeleteTarget.label }));
          await loadAll();
        }}
        onArchiveInstead={
          chemDeleteTarget?.kind === 'method' && !chemDeleteTarget.isArchived
            ? async () => {
                await archiveAnalyticalMethodApi(chemDeleteTarget.id);
                setNotice(t('adminCrud.feedback.archived', { label: chemDeleteTarget.label }));
                await loadAll();
              }
            : undefined
        }
      />

      <ElectronicSignatureModal
        open={Boolean(esignTarget)}
        onClose={() => setEsignTarget(null)}
        entityType="analytical_result"
        entityId={esignTarget?.resultId ?? ''}
        entityLabel={esignTarget?.label ?? ''}
        defaultMeaning="approved"
        onSubmitInline={
          esignTarget?.forApproval
            ? async (sig) => {
                await handleApproveResult(esignTarget.resultId, esignTarget.label, sig);
              }
            : undefined
        }
      />
    </section>
  );
};

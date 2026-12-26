import React, { useCallback, useEffect, useState } from 'react';
import {
  commitInstrumentImportApi,
  createInstrumentParserProfileApi,
  listInstrumentImportLogsApi,
  listInstrumentParserPresetsApi,
  listInstrumentParserProfilesApi,
  previewInstrumentImportApi,
} from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type {
  BuiltInInstrumentPreset,
  InstrumentImportCommitResponse,
  InstrumentImportLogItem,
  InstrumentImportPreviewResponse,
  InstrumentImportTargetType,
  InstrumentParserProfileItem,
  InstrumentType,
  ParserDelimiter,
  ParserFormat,
} from '../types/api.js';
import { Drawer } from './ui/Drawer.js';

export interface InstrumentParserDrawerProps {
  open: boolean;
  onClose: () => void;
  targetType: InstrumentImportTargetType;
  targetId: string;
  targetLabel: string;
  onImported?: (result: InstrumentImportCommitResponse) => void | Promise<void>;
}

const FORMAT_KEYS: Record<ParserFormat, TranslationKey> = {
  delimited_table: 'parser.format.delimited_table',
  matrix_96: 'parser.format.matrix_96',
  key_value_txt: 'parser.format.key_value_txt',
  json_path: 'parser.format.json_path',
};

const INSTRUMENT_TYPE_KEYS: Record<InstrumentType, TranslationKey> = {
  qpcr: 'parser.instrument.qpcr',
  spectrophotometer: 'parser.instrument.spectrophotometer',
  plate_reader: 'parser.instrument.plate_reader',
  hplc_gc: 'parser.instrument.hplc_gc',
  balance: 'parser.instrument.balance',
  general: 'parser.instrument.general',
};

const MATCH_STATUS_META: Record<
  InstrumentImportPreviewResponse['rows'][number]['matchStatus'],
  { labelKey: TranslationKey; badgeClass: string }
> = {
  matched: { labelKey: 'parser.match.matched', badgeClass: 'badge-green' },
  well_only: { labelKey: 'parser.match.well_only', badgeClass: 'badge-blue' },
  unmatched: { labelKey: 'parser.match.unmatched', badgeClass: 'badge-amber' },
  invalid: { labelKey: 'parser.match.invalid', badgeClass: 'badge-red' },
};

export const InstrumentParserDrawer: React.FC<InstrumentParserDrawerProps> = ({
  open,
  onClose,
  targetType,
  targetId,
  targetLabel,
  onImported,
}) => {
  const { t } = useI18n();
  const [presets, setPresets] = useState<BuiltInInstrumentPreset[]>([]);
  const [profiles, setProfiles] = useState<InstrumentParserProfileItem[]>([]);
  const [logs, setLogs] = useState<InstrumentImportLogItem[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);

  // Selection mode: "preset:<CODE>" or "profile:<UUID>"
  const [selectedSource, setSelectedSource] = useState<string>('');
  const [rawContent, setRawContent] = useState('');
  const [fileName, setFileName] = useState('cihaz_ciktisi.csv');
  const [dragActive, setDragActive] = useState(false);
  const [preview, setPreview] = useState<InstrumentImportPreviewResponse | null>(null);
  const [commitResult, setCommitResult] = useState<InstrumentImportCommitResponse | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New profile creation inline form
  const [showCreateProfile, setShowCreateProfile] = useState(false);
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [newProfileForm, setNewProfileForm] = useState({
    code: '',
    name: '',
    instrumentType: 'general' as InstrumentType,
    format: 'delimited_table' as ParserFormat,
    delimiter: 'auto' as ParserDelimiter,
    skipRows: '0',
    headerRowIndex: '0',
    sampleCodeColumn: 'Sample',
    valueColumn: 'Value',
    analyteColumn: '',
    unitColumn: '',
    wellColumn: '',
    defaultAnalyte: '',
    defaultUnit: '',
    recordsPath: '',
  });

  const loadMetadata = useCallback(async () => {
    setLoadingMeta(true);
    setError(null);
    try {
      const [presetRes, profileRes, logRes] = await Promise.all([
        listInstrumentParserPresetsApi(),
        listInstrumentParserProfilesApi({ activeOnly: true }),
        targetId ? listInstrumentImportLogsApi({ targetType, targetId }) : Promise.resolve({ logs: [] }),
      ]);
      setPresets(presetRes.presets);
      setProfiles(profileRes.profiles);
      setLogs(logRes.logs);
      setSelectedSource((prev) => {
        if (prev) return prev;
        if (profileRes.profiles[0]) return `profile:${profileRes.profiles[0].id}`;
        if (presetRes.presets[0]) return `preset:${presetRes.presets[0].presetCode}`;
        return '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('parser.loadMetaError'));
    } finally {
      setLoadingMeta(false);
    }
  }, [targetType, targetId, t]);

  useEffect(() => {
    if (open) {
      setPreview(null);
      setCommitResult(null);
      setError(null);
      void loadMetadata();
    }
  }, [open, loadMetadata]);

  const activeSelectionParams = (): { profileId?: string; presetCode?: string } => {
    if (selectedSource.startsWith('profile:')) {
      return { profileId: selectedSource.slice('profile:'.length) };
    }
    if (selectedSource.startsWith('preset:')) {
      return { presetCode: selectedSource.slice('preset:'.length) };
    }
    return {};
  };

  const activePreset = selectedSource.startsWith('preset:')
    ? presets.find((p) => p.presetCode === selectedSource.slice('preset:'.length)) ?? null
    : null;

  const handleReadFile = async (file: File) => {
    setFileName(file.name);
    const text = await file.text();
    setRawContent(text);
    setPreview(null);
    setCommitResult(null);
    setError(null);
  };

  const handleFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await handleReadFile(file);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleReadFile(file);
    }
  };

  const handlePreview = async () => {
    const sel = activeSelectionParams();
    if (!sel.profileId && !sel.presetCode) {
      setError(t('parser.validation.selectSource'));
      return;
    }
    if (!rawContent.trim()) {
      setError(t('parser.validation.emptyContent'));
      return;
    }

    setSubmitting(true);
    setError(null);
    setCommitResult(null);
    try {
      const res = await previewInstrumentImportApi({
        ...sel,
        fileName: fileName.trim() || 'instrument_output.txt',
        rawContent,
        targetType,
        targetId: targetId || null,
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('parser.previewError'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCommitImport = async () => {
    const sel = activeSelectionParams();
    if (!targetId) {
      setError(t('parser.validation.noTarget'));
      return;
    }
    if (!rawContent.trim()) return;

    setSubmitting(true);
    setError(null);
    try {
      const res = await commitInstrumentImportApi({
        ...sel,
        targetType,
        targetId,
        fileName: fileName.trim() || 'instrument_output.txt',
        rawContent,
        createMissingWorklistItems: true,
      });
      setCommitResult(res);
      setLogs((prev) => [res.importLog, ...prev]);
      await onImported?.(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('parser.commitError'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingProfile(true);
    setError(null);
    try {
      const res = await createInstrumentParserProfileApi({
        code: newProfileForm.code.trim(),
        name: newProfileForm.name.trim(),
        instrumentType: newProfileForm.instrumentType,
        format: newProfileForm.format,
        delimiter: newProfileForm.delimiter,
        skipRows: Math.max(0, Number.parseInt(newProfileForm.skipRows, 10) || 0),
        headerRowIndex: Math.max(0, Number.parseInt(newProfileForm.headerRowIndex, 10) || 0),
        sampleCodeColumn: newProfileForm.sampleCodeColumn.trim() || null,
        valueColumn: newProfileForm.valueColumn.trim() || null,
        analyteColumn: newProfileForm.analyteColumn.trim() || null,
        unitColumn: newProfileForm.unitColumn.trim() || null,
        wellColumn: newProfileForm.wellColumn.trim() || null,
        columnMap: newProfileForm.recordsPath.trim()
          ? { recordsPath: newProfileForm.recordsPath.trim() }
          : {},
        valueTransform: {
          decimalSeparator: 'auto',
          ...(newProfileForm.defaultAnalyte.trim()
            ? { defaultAnalyte: newProfileForm.defaultAnalyte.trim() }
            : {}),
          ...(newProfileForm.defaultUnit.trim()
            ? { defaultUnit: newProfileForm.defaultUnit.trim() }
            : {}),
        },
      });
      setProfiles((prev) => [res.profile, ...prev]);
      setSelectedSource(`profile:${res.profile.id}`);
      setShowCreateProfile(false);
      setNewProfileForm((prev) => ({ ...prev, code: '', name: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('parser.createProfileError'));
    } finally {
      setCreatingProfile(false);
    }
  };

  const canImport = Boolean(preview && preview.validRowCount > 0 && targetId && !submitting);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="lg"
      title={t('parser.drawerTitle')}
      subtitle={t('parser.drawerSubtitle', { targetLabel })}
      footer={
        <div className="drawer-footer-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            {t('common.close')}
          </button>
          <button
            type="button"
            className="secondary-btn"
            data-testid="parser-preview-btn"
            disabled={submitting || !rawContent.trim() || !selectedSource}
            onClick={() => void handlePreview()}
          >
            {submitting ? t('parser.previewBtnLoading') : t('parser.previewBtnIdle')}
          </button>
          <button
            type="button"
            className="primary-btn"
            data-testid="parser-import-btn"
            disabled={!canImport}
            onClick={() => void handleCommitImport()}
          >
            {submitting
              ? t('parser.importBtnLoading')
              : t('parser.importBtnIdle', { count: preview?.validRowCount ?? 0 })}
          </button>
        </div>
      }
    >
      <div className="phase2-drawer-body" data-testid="instrument-parser-drawer">
        {error && (
          <div className="error-banner" role="alert" data-testid="parser-error-banner">
            {error}
          </div>
        )}

        {commitResult && (
          <div className="success-banner" data-testid="parser-import-success">
            <strong>{t('parser.importSuccessCount', { count: commitResult.importedRowCount })}</strong>{' '}
            {t('parser.importSuccessSkipped', { count: commitResult.skippedRowCount })}{' '}
            <code className="mono-code">{commitResult.rawFileId}</code> · SHA-256:{' '}
            <code className="mono-code">{commitResult.fileSha256.slice(0, 16)}…</code>
          </div>
        )}

        {/* 1. Template / Preset Selection */}
        <div className="phase2-subpanel">
          <div className="phase2-subpanel-header">
            <strong>{t('parser.step1Title')}</strong>
            <button
              type="button"
              className="secondary-btn btn-sm"
              data-testid="parser-toggle-create-profile-btn"
              onClick={() => setShowCreateProfile((v) => !v)}
            >
              {showCreateProfile ? t('parser.hideFormBtn') : t('parser.createProfileBtn')}
            </button>
          </div>

          <div className="phase2-form-grid">
            <label>
              {t('parser.sourceLabel')}
              <select
                data-testid="parser-source-select"
                value={selectedSource}
                disabled={loadingMeta}
                onChange={(e) => {
                  setSelectedSource(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="">{t('parser.selectPlaceholder')}</option>
                {profiles.length > 0 && (
                  <optgroup label={t('parser.savedProfilesGroup')}>
                    {profiles.map((p) => (
                      <option key={p.id} value={`profile:${p.id}`}>
                        [{p.code}] {p.name} ({t(FORMAT_KEYS[p.format])})
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label={t('parser.builtinPresetsGroup')}>
                  {presets.map((pr) => (
                    <option key={pr.presetCode} value={`preset:${pr.presetCode}`}>
                      {pr.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
          </div>

          {activePreset && (
            <div className="parser-preset-hint">
              <span>{activePreset.description}</span>
              <button
                type="button"
                className="secondary-btn btn-sm"
                data-testid="parser-load-sample-btn"
                onClick={() => {
                  setFileName(activePreset.sampleFileName);
                  setRawContent(activePreset.sampleContent);
                  setPreview(null);
                  setCommitResult(null);
                }}
              >
                {t('parser.loadSampleBtn')}
              </button>
            </div>
          )}

          {showCreateProfile && (
            <form
              className="parser-create-profile-box"
              data-testid="parser-create-profile-form"
              onSubmit={(e) => void handleCreateProfile(e)}
            >
              <div className="phase2-form-grid">
                <label>
                  {t('parser.codeLabel')}
                  <input
                    required
                    value={newProfileForm.code}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, code: e.target.value }))
                    }
                    placeholder="HPLC-UV-01"
                  />
                </label>
                <label>
                  {t('parser.nameLabel')}
                  <input
                    required
                    value={newProfileForm.name}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, name: e.target.value }))
                    }
                    placeholder={t('parser.namePlaceholder')}
                  />
                </label>
                <label>
                  {t('parser.instrumentTypeLabel')}
                  <select
                    value={newProfileForm.instrumentType}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({
                        ...p,
                        instrumentType: e.target.value as InstrumentType,
                      }))
                    }
                  >
                    {(Object.keys(INSTRUMENT_TYPE_KEYS) as InstrumentType[]).map((k) => (
                      <option key={k} value={k}>
                        {t(INSTRUMENT_TYPE_KEYS[k])}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('parser.formatLabel')}
                  <select
                    value={newProfileForm.format}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({
                        ...p,
                        format: e.target.value as ParserFormat,
                      }))
                    }
                  >
                    {(Object.keys(FORMAT_KEYS) as ParserFormat[]).map((k) => (
                      <option key={k} value={k}>
                        {t(FORMAT_KEYS[k])}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('parser.delimiterLabel')}
                  <select
                    value={newProfileForm.delimiter}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({
                        ...p,
                        delimiter: e.target.value as ParserDelimiter,
                      }))
                    }
                  >
                    <option value="auto">{t('parser.delimiter.auto')}</option>
                    <option value=",">{t('parser.delimiter.comma')}</option>
                    <option value=";">{t('parser.delimiter.semicolon')}</option>
                    <option value={'\t'}>{t('parser.delimiter.tab')}</option>
                  </select>
                </label>
                <label>
                  {t('parser.skipRowsLabel')}
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={newProfileForm.skipRows}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, skipRows: e.target.value }))
                    }
                  />
                </label>
                <label>
                  {t('parser.sampleCodeColLabel')}
                  <input
                    value={newProfileForm.sampleCodeColumn}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, sampleCodeColumn: e.target.value }))
                    }
                    placeholder="Sample ID"
                  />
                </label>
                <label>
                  {t('parser.valueColLabel')}
                  <input
                    value={newProfileForm.valueColumn}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, valueColumn: e.target.value }))
                    }
                    placeholder="Concentration"
                  />
                </label>
                <label>
                  {t('parser.analyteColLabel')}
                  <input
                    value={newProfileForm.analyteColumn}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, analyteColumn: e.target.value }))
                    }
                    placeholder="Target Name"
                  />
                </label>
                <label>
                  {t('parser.wellColLabel')}
                  <input
                    value={newProfileForm.wellColumn}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, wellColumn: e.target.value }))
                    }
                    placeholder="Well"
                  />
                </label>
                <label>
                  {t('parser.defaultAnalyteLabel')}
                  <input
                    value={newProfileForm.defaultAnalyte}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, defaultAnalyte: e.target.value }))
                    }
                    placeholder="OD450"
                  />
                </label>
                <label>
                  {t('parser.defaultUnitLabel')}
                  <input
                    value={newProfileForm.defaultUnit}
                    onChange={(e) =>
                      setNewProfileForm((p) => ({ ...p, defaultUnit: e.target.value }))
                    }
                    placeholder="ng/uL"
                  />
                </label>
                {newProfileForm.format === 'json_path' && (
                  <label>
                    {t('parser.recordsPathLabel')}
                    <input
                      value={newProfileForm.recordsPath}
                      onChange={(e) =>
                        setNewProfileForm((p) => ({ ...p, recordsPath: e.target.value }))
                      }
                      placeholder="data.readings"
                    />
                  </label>
                )}
              </div>
              <div className="drawer-footer-actions">
                <button
                  type="submit"
                  className="primary-btn btn-sm"
                  disabled={creatingProfile}
                >
                  {creatingProfile ? t('common.saving') : t('parser.saveProfileBtn')}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* 2. Drag & Drop Raw File Upload + Textarea */}
        <div className="phase2-subpanel">
          <div className="phase2-subpanel-header">
            <strong>{t('parser.step2Title')}</strong>
            <span className="muted-text small-text">{t('parser.step2Hint')}</span>
          </div>

          <div
            className={`parser-dropzone${dragActive ? ' active' : ''}`}
            data-testid="parser-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => void handleDrop(e)}
          >
            <p style={{ margin: 0 }}>{t('parser.dropzoneText')}</p>
            <div className="phase2-inline-form" style={{ justifyContent: 'center' }}>
              <input
                type="file"
                accept=".csv,.tsv,.txt,.json,.dat"
                data-testid="parser-file-input"
                onChange={(e) => void handleFileInput(e)}
              />
            </div>
          </div>

          <div className="phase2-form-grid">
            <label>
              {t('parser.fileNameLabel')}
              <input
                data-testid="parser-filename-input"
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                placeholder="nanodrop_export.tsv"
              />
            </label>
          </div>

          <label className="phase2-full-label">
            {t('parser.rawContentLabel')}
            <textarea
              rows={5}
              className="mono-code"
              data-testid="parser-raw-content-textarea"
              value={rawContent}
              onChange={(e) => {
                setRawContent(e.target.value);
                setPreview(null);
              }}
              placeholder={t('parser.rawContentPlaceholder')}
            />
          </label>
        </div>

        {/* 3. Live Preview Table & Warnings */}
        {preview && (
          <div className="phase2-subpanel" data-testid="parser-preview-panel">
            <div className="phase2-subpanel-header">
              <strong>{t('parser.step3Title')}</strong>
              <div className="phase2-summary-badges">
                <span className="badge badge-blue">
                  {t('parser.badgeTotal', { count: preview.parsedRowCount })}
                </span>
                <span className="badge badge-green">
                  {t('parser.badgeValid', { count: preview.validRowCount })}
                </span>
                <span className="badge badge-green">
                  {t('parser.badgeMatched', { count: preview.matchedSampleCount })}
                </span>
                {preview.unmatchedSampleCount > 0 && (
                  <span className="badge badge-amber">
                    {t('parser.badgeUnmatched', { count: preview.unmatchedSampleCount })}
                  </span>
                )}
              </div>
            </div>

            <p className="muted-text small-text" style={{ margin: 0 }}>
              SHA-256: <code className="mono-code">{preview.fileSha256}</code>
            </p>

            {preview.warnings.length > 0 && (
              <div className="parser-warnings-list" data-testid="parser-warnings-list">
                {preview.warnings.slice(0, 8).map((w, idx) => (
                  <div key={`${w.rowIndex}-${w.code}-${idx}`} className="parser-warning-item">
                    <strong>{t('parser.rowPrefix', { row: w.rowIndex })}</strong> {w.message}
                  </div>
                ))}
                {preview.warnings.length > 8 && (
                  <div className="muted-text small-text">
                    {t('parser.moreWarnings', { count: preview.warnings.length - 8 })}
                  </div>
                )}
              </div>
            )}

            <div className="table-scroll-x">
              <table className="data-table" data-testid="parser-preview-table">
                <thead>
                  <tr>
                    <th>{t('parser.colRow')}</th>
                    <th>{t('parser.colWell')}</th>
                    <th>{t('parser.colSampleCode')}</th>
                    <th>{t('parser.colAnalyte')}</th>
                    <th>{t('parser.colValue')}</th>
                    <th>{t('parser.colUnit')}</th>
                    <th>{t('parser.colStatus')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.slice(0, 100).map((row) => {
                    const meta = MATCH_STATUS_META[row.matchStatus];
                    return (
                      <tr key={`${row.rowIndex}-${row.plateLabel ?? ''}-${row.sampleCode ?? ''}`}>
                        <td>{row.rowIndex}</td>
                        <td className="mono-code">{row.plateLabel ?? '—'}</td>
                        <td>
                          <div className="mono-code">{row.sampleCode ?? '—'}</div>
                          {row.matchedSampleName && (
                            <div className="small-text muted-text">{row.matchedSampleName}</div>
                          )}
                        </td>
                        <td>{row.analyteName ?? '—'}</td>
                        <td className="mono-code">
                          {row.numericValue !== null ? row.numericValue : row.rawValue ?? '—'}
                        </td>
                        <td>{row.unitText ?? '—'}</td>
                        <td>
                          <span className={`badge ${meta.badgeClass}`}>{t(meta.labelKey)}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 4. Recent Immutable Import Evidence Logs */}
        {logs.length > 0 && (
          <div className="phase2-subpanel" data-testid="parser-import-logs-panel">
            <strong>{t('parser.logsTitle', { count: logs.length })}</strong>
            <div className="table-scroll-x">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('parser.colFile')}</th>
                    <th>{t('parser.colImportedTotal')}</th>
                    <th>{t('parser.colSha256')}</th>
                    <th>{t('parser.colImportedBy')}</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.slice(0, 5).map((log) => (
                    <tr key={log.id}>
                      <td className="mono-code">{log.fileName}</td>
                      <td>
                        {log.importedRowCount} / {log.parsedRowCount}
                      </td>
                      <td className="mono-code small-text">{log.fileSha256.slice(0, 16)}…</td>
                      <td>{log.importedByName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </Drawer>
  );
};

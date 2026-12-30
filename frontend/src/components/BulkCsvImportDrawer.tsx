import React, { useEffect, useState } from 'react';
import {
  downloadBulkCsvTemplateApi,
  triggerBrowserDownload,
  uploadBulkCsvImportApi,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type { BulkCsvImportResult, BulkImportEntity } from '../types/api.js';
import { Drawer } from './ui/Drawer.js';
import { UiDropzone } from './ui/UiDropzone.js';

export interface BulkCsvImportDrawerProps {
  open: boolean;
  onClose: () => void;
  entity: BulkImportEntity;
  entityLabel: string;
  onImported: () => void | Promise<void>;
}

export const BulkCsvImportDrawer: React.FC<BulkCsvImportDrawerProps> = ({
  open,
  onClose,
  entity,
  entityLabel,
  onImported,
}) => {
  const { t } = useI18n();
  const [csvContent, setCsvContent] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [delimiter, setDelimiter] = useState<'auto' | ',' | ';'>('auto');
  const [previewResult, setPreviewResult] = useState<BulkCsvImportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCsvContent('');
      setFileName(null);
      setPreviewResult(null);
      setError(null);
      setSuccessMsg(null);
    }
  }, [open, entity]);

  const handleDownloadTemplate = async () => {
    setError(null);
    try {
      const { blob, fileName: downloadedName } = await downloadBulkCsvTemplateApi(entity);
      triggerBrowserDownload(blob, downloadedName);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('csvImport.templateDownloadError'));
    }
  };

  const handleFileSelected = async (file: File) => {
    setFileName(file.name);
    const text = await file.text();
    setCsvContent(text);
    setPreviewResult(null);
    setSuccessMsg(null);
    setError(null);
  };

  const handleDryRun = async () => {
    if (!csvContent.trim()) {
      setError(t('csvImport.validation.emptyContent'));
      return;
    }
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await uploadBulkCsvImportApi(entity, {
        csvContent,
        delimiter: delimiter === 'auto' ? null : delimiter,
        dryRun: true,
      });
      setPreviewResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('csvImport.previewError'));
    } finally {
      setLoading(false);
    }
  };

  const handleCommitImport = async () => {
    if (!csvContent.trim()) return;
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await uploadBulkCsvImportApi(entity, {
        csvContent,
        delimiter: delimiter === 'auto' ? null : delimiter,
        dryRun: false,
      });
      setPreviewResult(res);
      if (res.errorCount === 0 && res.importedCount > 0) {
        setSuccessMsg(
          t('csvImport.importSuccess', {
            count: res.importedCount,
            entityLabel: entityLabel.toLowerCase(),
          })
        );
        await onImported();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('csvImport.importError'));
    } finally {
      setLoading(false);
    }
  };

  const canCommit =
    Boolean(previewResult) &&
    previewResult!.dryRun &&
    previewResult!.errorCount === 0 &&
    previewResult!.validRows > 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="lg"
      title={t('csvImport.drawerTitle', { entityLabel })}
      subtitle={t('csvImport.drawerSubtitle')}
      footer={
        <div className="drawer-footer-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            {t('common.close')}
          </button>
          <button
            type="button"
            className="secondary-btn"
            data-testid="csv-dryrun-btn"
            disabled={loading || !csvContent.trim()}
            onClick={() => void handleDryRun()}
          >
            {loading ? t('csvImport.previewBtnLoading') : t('csvImport.previewBtnIdle')}
          </button>
          <button
            type="button"
            className="primary-btn"
            data-testid="csv-commit-btn"
            disabled={loading || !canCommit}
            onClick={() => void handleCommitImport()}
          >
            {loading
              ? t('csvImport.commitBtnLoading')
              : t('csvImport.commitBtnIdle', { count: previewResult?.validRows ?? 0 })}
          </button>
        </div>
      }
    >
      <div className="phase2-drawer-body" data-testid="bulk-csv-import-drawer">
        {error && <div className="error-banner">{error}</div>}
        {successMsg && (
          <div className="success-banner" data-testid="csv-import-success">
            {successMsg}
          </div>
        )}

        <div className="phase2-subpanel">
          <div className="phase2-subpanel-header">
            <strong>{t('csvImport.step1Title')}</strong>
            <button
              type="button"
              className="secondary-btn"
              data-testid="csv-download-template-btn"
              onClick={() => void handleDownloadTemplate()}
            >
              {t('csvImport.downloadTemplateBtn')}
            </button>
          </div>

          <div className="phase2-form-grid">
            <div className="ui-dropzone-field">
              <span className="summary-field-label">{t('csvImport.fileInputLabel')}</span>
              <UiDropzone
                compact
                dropzoneTestId="csv-dropzone"
                inputTestId="csv-file-input"
                inputAriaLabel={t('csvImport.fileInputLabel')}
                inputAccept=".csv,text/csv"
                accept={{
                  'text/csv': ['.csv'],
                  'application/vnd.ms-excel': ['.csv'],
                }}
                selectedFileName={fileName}
                hint=".csv (UTF-8)"
                disabled={loading}
                onFileSelect={(file) => handleFileSelected(file)}
              />
            </div>
            <label>
              {t('csvImport.delimiterLabel')}
              <select
                value={delimiter}
                onChange={(e) => setDelimiter(e.target.value as 'auto' | ',' | ';')}
              >
                <option value="auto">{t('csvImport.delimiter.auto')}</option>
                <option value=",">{t('csvImport.delimiter.comma')}</option>
                <option value=";">{t('csvImport.delimiter.semicolon')}</option>
              </select>
            </label>
          </div>

          <label className="phase2-full-label">
            {t('csvImport.pasteLabel')}
            <textarea
              rows={6}
              className="mono-code"
              data-testid="csv-textarea"
              placeholder={t('csvImport.pastePlaceholder')}
              value={csvContent}
              onChange={(e) => {
                setCsvContent(e.target.value);
                setPreviewResult(null);
              }}
            />
          </label>
        </div>

        {previewResult && (
          <div className="phase2-subpanel" data-testid="csv-preview-panel">
            <div className="phase2-summary-badges">
              <span className="badge">
                {t('csvImport.badgeTotal', { count: previewResult.totalRows })}
              </span>
              <span className="badge badge-success">
                {t('csvImport.badgeValid', { count: previewResult.validRows })}
              </span>
              <span className={`badge ${previewResult.errorCount > 0 ? 'badge-danger' : ''}`}>
                {t('csvImport.badgeError', { count: previewResult.errorCount })}
              </span>
              {!previewResult.dryRun && previewResult.importedCount > 0 && (
                <span className="badge badge-success">
                  {t('csvImport.badgeImported', { count: previewResult.importedCount })}
                </span>
              )}
            </div>

            {previewResult.errors.length > 0 && (
              <div className="phase2-error-table-wrap" data-testid="csv-errors-list">
                <strong>{t('csvImport.errorsTitle')}</strong>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('csvImport.colRow')}</th>
                      <th>{t('csvImport.colField')}</th>
                      <th>{t('csvImport.colError')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewResult.errors.slice(0, 50).map((err, idx) => (
                      <tr key={`${err.rowNumber}-${err.field}-${idx}`}>
                        <td className="mono-code">{err.rowNumber}</td>
                        <td className="mono-code">{err.field}</td>
                        <td>{err.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {previewResult.preview.length > 0 && (
              <div className="phase2-preview-table-wrap">
                <strong>
                  {t('csvImport.previewTitle', { count: previewResult.preview.length })}
                </strong>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('csvImport.colRow')}</th>
                      <th>{t('csvImport.colCode')}</th>
                      <th>{t('csvImport.colName')}</th>
                      <th>{t('csvImport.colSummary')}</th>
                      <th>{t('csvImport.colStatus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewResult.preview.map((row) => (
                      <tr key={row.rowNumber}>
                        <td className="mono-code">{row.rowNumber}</td>
                        <td className="mono-code">{row.code}</td>
                        <td>{row.name}</td>
                        <td>{row.summary}</td>
                        <td>
                          <span className={`badge ${row.valid ? 'badge-success' : 'badge-danger'}`}>
                            {row.valid ? t('csvImport.statusValid') : t('csvImport.statusInvalid')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Drawer>
  );
};

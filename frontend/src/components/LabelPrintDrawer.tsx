import React, { useEffect, useState } from 'react';
import {
  createLabelTemplateApi,
  fetchLabelTemplatesApi,
  renderLabelsApi,
  triggerBrowserDownload,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type {
  LabelBarcodeType,
  LabelFormat,
  LabelTargetType,
  LabelTemplateItem,
} from '../types/api.js';
import { Drawer } from './ui/Drawer.js';

export interface LabelTargetOption {
  id: string;
  code: string;
  label: string;
}

export interface LabelPrintDrawerProps {
  open: boolean;
  onClose: () => void;
  targetType: LabelTargetType;
  targetTypeLabel: string;
  items: LabelTargetOption[];
}

export const LabelPrintDrawer: React.FC<LabelPrintDrawerProps> = ({
  open,
  onClose,
  targetType,
  targetTypeLabel,
  items,
}) => {
  const { t } = useI18n();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [templates, setTemplates] = useState<LabelTemplateItem[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [format, setFormat] = useState<LabelFormat>('pdf_a4');
  const [barcodeType, setBarcodeType] = useState<LabelBarcodeType>('code128');
  const [widthMm, setWidthMm] = useState('62');
  const [heightMm, setHeightMm] = useState('32');
  const [columnsPerRow, setColumnsPerRow] = useState('3');
  const [copies, setCopies] = useState('1');
  const [thermalPage, setThermalPage] = useState(false);

  const [showNewTemplate, setShowNewTemplate] = useState(false);
  const [tplCode, setTplCode] = useState('');
  const [tplName, setTplName] = useState('');

  const [rendering, setRendering] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [zplOutput, setZplOutput] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedIds(items.map((i) => i.id));
    setError(null);
    setSuccessMsg(null);
    setZplOutput(null);
    void fetchLabelTemplatesApi({ targetType })
      .then((res) => {
        setTemplates(res.templates);
        const def = res.templates.find((t) => t.isDefault);
        if (def) {
          setSelectedTemplateId(def.id);
          setFormat(def.format);
          setBarcodeType(def.barcodeType);
          setWidthMm(String(def.widthMm));
          setHeightMm(String(def.heightMm));
          setColumnsPerRow(String(def.columnsPerRow));
        }
      })
      .catch(() => {
        setTemplates([]);
      });
  }, [open, items, targetType]);

  const handleSelectTemplate = (tplId: string) => {
    setSelectedTemplateId(tplId);
    const tpl = templates.find((item) => item.id === tplId);
    if (tpl) {
      setFormat(tpl.format);
      setBarcodeType(tpl.barcodeType);
      setWidthMm(String(tpl.widthMm));
      setHeightMm(String(tpl.heightMm));
      setColumnsPerRow(String(tpl.columnsPerRow));
    }
  };

  const toggleItem = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSaveTemplate = async () => {
    if (!tplCode.trim() || !tplName.trim()) {
      setError(t('labels.validation.templateRequired'));
      return;
    }
    setSavingTemplate(true);
    setError(null);
    try {
      const res = await createLabelTemplateApi({
        code: tplCode.trim(),
        name: tplName.trim(),
        targetType,
        format,
        barcodeType,
        widthMm: Number(widthMm) || 62,
        heightMm: Number(heightMm) || 32,
        columnsPerRow: Number(columnsPerRow) || 3,
      });
      setTemplates((prev) => [res.template, ...prev]);
      setSelectedTemplateId(res.template.id);
      setShowNewTemplate(false);
      setTplCode('');
      setTplName('');
      setSuccessMsg(t('labels.templateSavedSuccess', { name: res.template.name }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('labels.templateSaveError'));
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleRender = async () => {
    if (selectedIds.length === 0) {
      setError(t('labels.validation.selectOne'));
      return;
    }
    setRendering(true);
    setError(null);
    setSuccessMsg(null);
    setZplOutput(null);
    try {
      const res = await renderLabelsApi({
        targetType,
        entityIds: selectedIds,
        templateId: selectedTemplateId || null,
        format,
        barcodeType,
        widthMm: Number(widthMm) || 62,
        heightMm: Number(heightMm) || 32,
        columnsPerRow: Number(columnsPerRow) || 3,
        copies: Number(copies) || 1,
        thermalPage,
      });
      if (res.format === 'zpl' && res.zplText !== undefined) {
        setZplOutput(res.zplText);
        setSuccessMsg(t('labels.zplSuccess', { count: res.labelCount }));
      } else if (res.blob) {
        triggerBrowserDownload(res.blob, res.fileName);
        setSuccessMsg(
          t('labels.pdfSuccess', { count: res.labelCount, fileName: res.fileName })
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('labels.renderError'));
    } finally {
      setRendering(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="lg"
      title={t('labels.drawerTitle', { targetTypeLabel })}
      subtitle={t('labels.drawerSubtitle')}
      footer={
        <div className="drawer-footer-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            {t('common.close')}
          </button>
          <button
            type="button"
            className="primary-btn"
            data-testid="label-render-submit-btn"
            disabled={rendering || selectedIds.length === 0}
            onClick={() => void handleRender()}
          >
            {rendering
              ? t('labels.renderBtnLoading')
              : format === 'zpl'
                ? t('labels.renderBtnIdleZpl', { count: selectedIds.length })
                : t('labels.renderBtnIdlePdf', { count: selectedIds.length })}
          </button>
        </div>
      }
    >
      <div className="phase2-drawer-body" data-testid="label-print-drawer">
        {error && <div className="error-banner">{error}</div>}
        {successMsg && <div className="success-banner">{successMsg}</div>}

        <div className="phase2-form-grid">
          <label>
            {t('labels.savedTemplateLabel')}
            <select
              value={selectedTemplateId}
              onChange={(e) => handleSelectTemplate(e.target.value)}
            >
              <option value="">{t('labels.customSettings')}</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name} ({tpl.code} · {tpl.format.toUpperCase()} · {tpl.widthMm}×{tpl.heightMm}mm)
                </option>
              ))}
            </select>
          </label>

          <label>
            {t('labels.outputFormatLabel')}
            <select
              data-testid="label-format-select"
              value={format}
              onChange={(e) => setFormat(e.target.value as LabelFormat)}
            >
              <option value="pdf_a4">{t('labels.format.pdf_a4')}</option>
              <option value="zpl">{t('labels.format.zpl')}</option>
            </select>
          </label>

          <label>
            {t('labels.barcodeTypeLabel')}
            <select
              data-testid="label-barcode-select"
              value={barcodeType}
              onChange={(e) => setBarcodeType(e.target.value as LabelBarcodeType)}
            >
              <option value="code128">{t('labels.barcode.code128')}</option>
              <option value="qr">{t('labels.barcode.qr')}</option>
              <option value="datamatrix">{t('labels.barcode.datamatrix')}</option>
            </select>
          </label>

          <label>
            {t('labels.widthMmLabel')}
            <input
              type="number"
              min={15}
              max={210}
              value={widthMm}
              onChange={(e) => setWidthMm(e.target.value)}
            />
          </label>

          <label>
            {t('labels.heightMmLabel')}
            <input
              type="number"
              min={10}
              max={297}
              value={heightMm}
              onChange={(e) => setHeightMm(e.target.value)}
            />
          </label>

          <label>
            {t('labels.copiesLabel')}
            <input
              type="number"
              min={1}
              max={20}
              value={copies}
              onChange={(e) => setCopies(e.target.value)}
            />
          </label>

          {format === 'pdf_a4' && (
            <>
              <label>
                {t('labels.columnsPerRowLabel')}
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={columnsPerRow}
                  onChange={(e) => setColumnsPerRow(e.target.value)}
                  disabled={thermalPage}
                />
              </label>
              <label className="phase2-checkbox-row">
                <input
                  type="checkbox"
                  checked={thermalPage}
                  onChange={(e) => setThermalPage(e.target.checked)}
                />
                {t('labels.thermalPageLabel', { width: widthMm, height: heightMm })}
              </label>
            </>
          )}
        </div>

        <div className="phase2-subpanel">
          <div className="phase2-subpanel-header">
            <strong>{t('labels.templateManagementTitle')}</strong>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setShowNewTemplate((p) => !p)}
            >
              {showNewTemplate
                ? t('labels.cancelNewTemplateBtn')
                : t('labels.saveAsTemplateBtn')}
            </button>
          </div>
          {showNewTemplate && (
            <div className="phase2-inline-form">
              <input
                type="text"
                placeholder={t('labels.tplCodePlaceholder')}
                value={tplCode}
                onChange={(e) => setTplCode(e.target.value)}
              />
              <input
                type="text"
                placeholder={t('labels.tplNamePlaceholder')}
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
              />
              <button
                type="button"
                className="primary-btn"
                disabled={savingTemplate}
                onClick={() => void handleSaveTemplate()}
              >
                {savingTemplate ? t('common.saving') : t('common.save')}
              </button>
            </div>
          )}
        </div>

        <div className="phase2-subpanel">
          <div className="phase2-subpanel-header">
            <strong>
              {t('labels.selectedRecordsTitle', {
                selected: selectedIds.length,
                total: items.length,
              })}
            </strong>
            <div className="inline-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setSelectedIds(items.map((i) => i.id))}
              >
                {t('common.selectAll')}
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setSelectedIds([])}
              >
                {t('common.clear')}
              </button>
            </div>
          </div>
          <div className="phase2-checklist">
            {items.map((item) => (
              <label key={item.id} className="phase2-check-item">
                <input
                  type="checkbox"
                  checked={selectedIds.includes(item.id)}
                  onChange={() => toggleItem(item.id)}
                />
                <span className="mono-code">{item.code}</span>
                <span>{item.label}</span>
              </label>
            ))}
          </div>
        </div>

        {zplOutput && (
          <div className="phase2-subpanel" data-testid="zpl-preview-panel">
            <div className="phase2-subpanel-header">
              <strong>{t('labels.zplOutputTitle')}</strong>
              <div className="inline-actions">
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    void navigator.clipboard?.writeText(zplOutput);
                    setSuccessMsg(t('labels.copiedSuccess'));
                  }}
                >
                  {t('labels.copyClipboardBtn')}
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    const blob = new Blob([zplOutput], { type: 'text/plain;charset=utf-8' });
                    triggerBrowserDownload(blob, `labels-${targetType}.zpl`);
                  }}
                >
                  {t('labels.downloadZplBtn')}
                </button>
              </div>
            </div>
            <pre className="phase2-zpl-code mono-code">{zplOutput}</pre>
          </div>
        )}
      </div>
    </Drawer>
  );
};

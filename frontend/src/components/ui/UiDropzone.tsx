import React, { useCallback } from 'react';
import { useDropzone, type Accept } from 'react-dropzone';
import { useI18n } from '../../i18n/index.js';
import { isFullBrowserDom } from '../../utils/domEnv.js';

export interface UiDropzoneProps {
  onFileSelect: (file: File) => void | Promise<void>;
  accept?: Accept;
  inputAccept?: string;
  selectedFileName?: string | null;
  title?: string;
  hint?: string;
  activeText?: string;
  rejectText?: string;
  disabled?: boolean;
  compact?: boolean;
  dropzoneTestId?: string;
  inputTestId?: string;
  inputAriaLabel?: string;
  className?: string;
}

export const UiDropzone: React.FC<UiDropzoneProps> = ({
  onFileSelect,
  accept,
  inputAccept,
  selectedFileName,
  title,
  hint,
  activeText,
  rejectText,
  disabled = false,
  compact = false,
  dropzoneTestId,
  inputTestId,
  inputAriaLabel,
  className,
}) => {
  const { t } = useI18n();

  const handleDropAccepted = useCallback(
    (acceptedFiles: File[]) => {
      const first = acceptedFiles[0];
      if (first) {
        void onFileSelect(first);
      }
    },
    [onFileSelect]
  );

  const { getRootProps, getInputProps, isDragActive, isDragReject } = useDropzone({
    onDropAccepted: handleDropAccepted,
    accept,
    multiple: false,
    disabled,
  });

  const rootProps = getRootProps({
    className: [
      'ui-dropzone',
      compact ? 'ui-dropzone-compact' : '',
      isDragActive && !isDragReject ? 'is-drag-active' : '',
      isDragReject ? 'is-drag-reject' : '',
      selectedFileName ? 'has-file' : '',
      disabled ? 'is-disabled' : '',
      className ?? '',
    ]
      .filter(Boolean)
      .join(' '),
  });

  const rawInputProps = getInputProps();
  const { style: _unusedStyle, ...restInputProps } = rawInputProps;

  const handleFallbackInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void onFileSelect(file);
    }
  };

  const fullBrowser = isFullBrowserDom();

  const primaryLabel = isDragReject
    ? (rejectText ?? t('common.dropzone.dragReject'))
    : isDragActive
      ? (activeText ?? t('common.dropzone.dragActive'))
      : (title ?? t('common.dropzone.defaultTitle'));

  return (
    <div
      {...rootProps}
      data-testid={dropzoneTestId}
      aria-disabled={disabled || undefined}
    >
      <input
        {...restInputProps}
        className="ui-dropzone-input"
        accept={inputAccept ?? restInputProps.accept}
        data-testid={inputTestId}
        aria-label={inputAriaLabel ?? primaryLabel}
        onChange={fullBrowser ? restInputProps.onChange : handleFallbackInputChange}
      />

      <div className="ui-dropzone-icon" aria-hidden="true">
        {isDragReject ? (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <line x1="15" y1="9" x2="9" y2="15" />
            <line x1="9" y1="9" x2="15" y2="15" />
          </svg>
        ) : selectedFileName ? (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <polyline points="9 15 11 17 15 13" />
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
        )}
      </div>

      <div className="ui-dropzone-copy">
        <span className="ui-dropzone-title">{primaryLabel}</span>
        {selectedFileName ? (
          <span className="ui-dropzone-file mono-code" title={selectedFileName}>
            {t('common.dropzone.selectedFile', { fileName: selectedFileName })}
          </span>
        ) : hint ? (
          <span className="ui-dropzone-hint">{hint}</span>
        ) : null}
      </div>

      <span className="ui-dropzone-action" aria-hidden="true">
        {selectedFileName ? t('common.dropzone.replaceBtn') : t('common.dropzone.browseBtn')}
      </span>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { resolveScanCodeApi } from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type { ScanResolvedMatch } from '../types/api.js';

export interface QuickScanModalProps {
  open: boolean;
  onClose: () => void;
  onSelectMatch: (match: ScanResolvedMatch) => void;
}

const ENTITY_TYPE_KEYS: Record<ScanResolvedMatch['entityType'], TranslationKey> = {
  sample: 'scan.entity.sample',
  inventory_lot: 'scan.entity.inventory_lot',
  in_vitro_culture: 'scan.entity.in_vitro_culture',
  equipment: 'scan.entity.equipment',
  storage_container: 'scan.entity.storage_container',
};

export const QuickScanModal: React.FC<QuickScanModalProps> = ({
  open,
  onClose,
  onSelectMatch,
}) => {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null);
  const [matches, setMatches] = useState<ScanResolvedMatch[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setCode('');
      setError(null);
      setNotFoundCode(null);
      setMatches([]);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const handleResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    setNotFoundCode(null);
    setMatches([]);
    try {
      const res = await resolveScanCodeApi(trimmed);
      if (!res.found || res.matches.length === 0) {
        setNotFoundCode(res.normalizedCode);
        return;
      }
      if (res.matches.length === 1 && res.match) {
        onSelectMatch(res.match);
        onClose();
        return;
      }
      setMatches(res.matches);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('scan.errorFallback'));
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="cmd-palette-backdrop"
      data-testid="quick-scan-backdrop"
      onClick={onClose}
    >
      <div
        className="quick-scan-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('scan.dialogAria')}
        data-testid="quick-scan-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="quick-scan-header">
          <div>
            <h3>{t('scan.title')}</h3>
            <p className="muted-text">{t('scan.subtitle')}</p>
          </div>
          <button
            type="button"
            className="ui-drawer-close-btn"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <form className="quick-scan-form" onSubmit={(e) => void handleResolve(e)}>
          <input
            ref={inputRef}
            type="text"
            className="quick-scan-input mono-code"
            data-testid="quick-scan-input"
            placeholder={t('scan.inputPlaceholder')}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoFocus
          />
          <button
            type="submit"
            className="primary-btn"
            data-testid="quick-scan-submit-btn"
            disabled={loading || !code.trim()}
          >
            {loading ? t('scan.submitLoading') : t('scan.submitIdle')}
          </button>
        </form>

        {error && <div className="error-banner">{error}</div>}
        {notFoundCode && (
          <div className="warning-banner" data-testid="quick-scan-not-found">
            {t('scan.notFoundPrefix')}{' '}
            <strong className="mono-code">{notFoundCode}</strong>{' '}
            {t('scan.notFoundSuffix')}
          </div>
        )}

        {matches.length > 0 && (
          <div className="quick-scan-matches" data-testid="quick-scan-matches">
            <div className="quick-scan-matches-title">{t('scan.multipleMatchesTitle')}</div>
            {matches.map((m) => (
              <button
                key={`${m.entityType}:${m.entityId}`}
                type="button"
                className="quick-scan-match-item"
                onClick={() => {
                  onSelectMatch(m);
                  onClose();
                }}
              >
                <div>
                  <span className="badge">{t(ENTITY_TYPE_KEYS[m.entityType])}</span>{' '}
                  <strong className="mono-code">{m.code}</strong> — {m.title}
                </div>
                {m.subtitle && <div className="muted-text">{m.subtitle}</div>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

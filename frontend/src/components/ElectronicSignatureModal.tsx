import React, { useEffect, useState } from 'react';
import {
  createElectronicSignatureApi,
  fetchElectronicSignaturesApi,
  verifyElectronicSignatureApi,
} from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type {
  ElectronicSignatureItem,
  ElectronicSignatureVerificationResult,
  InlineSignaturePayload,
  SignatureEntityType,
  SignatureMeaning,
} from '../types/api.js';

const MEANING_KEYS: Record<SignatureMeaning, TranslationKey> = {
  authored: 'signature.meaning.authored',
  reviewed: 'signature.meaning.reviewed',
  approved: 'signature.meaning.approved',
  verified: 'signature.meaning.verified',
};

export interface ElectronicSignatureModalProps {
  open: boolean;
  onClose: () => void;
  entityType: SignatureEntityType;
  entityId: string;
  entityLabel: string;
  defaultMeaning?: SignatureMeaning;
  requireReason?: boolean;
  /**
   * When provided (e.g. during ELN finalize, analytical approval, or controlled doc approval),
   * submits the inline signature payload to the parent action instead of calling POST /signatures directly.
   */
  onSubmitInline?: (payload: InlineSignaturePayload) => Promise<void>;
  /** Called after standalone signing succeeds */
  onSigned?: (signature: ElectronicSignatureItem) => void;
}

export const ElectronicSignatureModal: React.FC<ElectronicSignatureModalProps> = ({
  open,
  onClose,
  entityType,
  entityId,
  entityLabel,
  defaultMeaning = 'approved',
  requireReason = true,
  onSubmitInline,
  onSigned,
}) => {
  const { t } = useI18n();
  const [meaning, setMeaning] = useState<SignatureMeaning>(defaultMeaning);
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signatures, setSignatures] = useState<ElectronicSignatureItem[]>([]);
  const [verifications, setVerifications] = useState<
    Record<string, ElectronicSignatureVerificationResult>
  >({});

  useEffect(() => {
    if (!open || !entityId) return;
    setMeaning(defaultMeaning);
    setReason('');
    setPassword('');
    setError(null);
    setVerifications({});
    void fetchElectronicSignaturesApi({ entityType, entityId })
      .then((res) => setSignatures(res.signatures))
      .catch(() => setSignatures([]));
  }, [open, entityType, entityId, defaultMeaning]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError(t('signature.validation.passwordRequired'));
      return;
    }
    if (requireReason && !reason.trim()) {
      setError(t('signature.validation.reasonRequired'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (onSubmitInline) {
        await onSubmitInline({
          password,
          reason: reason.trim() || null,
          meaning,
        });
        onClose();
      } else {
        const res = await createElectronicSignatureApi({
          entityType,
          entityId,
          meaning,
          reason: reason.trim() || null,
          password,
        });
        setSignatures((prev) => [res.signature, ...prev]);
        setPassword('');
        setReason('');
        onSigned?.(res.signature);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('signature.signError'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify = async (signatureId: string) => {
    try {
      const res = await verifyElectronicSignatureApi(signatureId);
      setVerifications((prev) => ({ ...prev, [signatureId]: res.verification }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('signature.verifyError'));
    }
  };

  if (!open) return null;

  return (
    <div
      className="cmd-palette-backdrop"
      data-testid="esign-modal-backdrop"
      onClick={onClose}
    >
      <div
        className="esign-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('signature.dialogAria')}
        data-testid="esign-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="quick-scan-header">
          <div>
            <h3>{t('signature.title')}</h3>
            <p className="muted-text">
              {t('signature.subtitleCompliance')}{' '}
              <strong>{entityLabel}</strong>
            </p>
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

        {error && <div className="error-banner" data-testid="esign-error">{error}</div>}

        <form className="esign-form" onSubmit={(e) => void handleSubmit(e)}>
          <label>
            {t('signature.meaningLabel')}
            <select
              data-testid="esign-meaning-select"
              value={meaning}
              onChange={(e) => setMeaning(e.target.value as SignatureMeaning)}
            >
              {(Object.keys(MEANING_KEYS) as SignatureMeaning[]).map((k) => (
                <option key={k} value={k}>
                  {t(MEANING_KEYS[k])}
                </option>
              ))}
            </select>
          </label>

          <label>
            {t('signature.reasonLabel')}{' '}
            {requireReason ? t('signature.reasonRequired') : t('signature.reasonOptional')}
            <textarea
              rows={2}
              data-testid="esign-reason-input"
              placeholder={t('signature.reasonPlaceholder')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          <label>
            {t('signature.passwordLabel')}
            <input
              type="password"
              data-testid="esign-password-input"
              autoComplete="current-password"
              placeholder={t('signature.passwordPlaceholder')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>

          <div className="drawer-footer-actions">
            <button type="button" className="secondary-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="primary-btn"
              data-testid="esign-submit-btn"
              disabled={submitting}
            >
              {submitting ? t('signature.submitLoading') : t('signature.submitIdle')}
            </button>
          </div>
        </form>

        {signatures.length > 0 && (
          <div className="phase2-subpanel esign-history" data-testid="esign-history-list">
            <strong>{t('signature.historyTitle', { count: signatures.length })}</strong>
            {signatures.map((sig) => {
              const ver = verifications[sig.id];
              return (
                <div key={sig.id} className="esign-sig-card">
                  <div className="esign-sig-top">
                    <div>
                      <strong>{sig.signedByName}</strong> ·{' '}
                      <span className="badge">{t(MEANING_KEYS[sig.meaning])}</span>
                      {sig.reauthVerified && (
                        <span className="badge badge-success">{t('signature.reauthBadge')}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="secondary-btn"
                      data-testid={`esign-verify-btn-${sig.id}`}
                      onClick={() => void handleVerify(sig.id)}
                    >
                      {t('signature.verifyBtn')}
                    </button>
                  </div>
                  <div className="muted-text mono-code">
                    SHA-256: {sig.contentSha256.slice(0, 24)}… · {sig.signedAt.slice(0, 19).replace('T', ' ')}
                  </div>
                  {sig.reason && (
                    <div className="muted-text">
                      {t('signature.reasonPrefix', { reason: sig.reason })}
                    </div>
                  )}
                  {ver && (
                    <div
                      data-testid={`esign-verify-result-${sig.id}`}
                      className={ver.valid ? 'success-banner' : 'error-banner'}
                    >
                      {ver.valid ? t('signature.verifyValid') : t('signature.verifyInvalid')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

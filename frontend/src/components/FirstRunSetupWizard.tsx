import React, { useEffect, useMemo, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import {
  fetchSetupStatus,
  initializeFirstRunSetup,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type {
  AuthSessionPayload,
  InitialSetupResponse,
  SetupDisciplineOption,
  SetupStatusResponse,
} from '../types/api.js';
import { LanguageSwitcher } from './ui/LanguageSwitcher.js';

interface FirstRunSetupWizardProps {
  initialStatus: SetupStatusResponse;
  onComplete: (session: AuthSessionPayload) => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5 | 6;

const DRAFT_STORAGE_KEY = 'agro_lims_setup_wizard_draft_v1';

const DISALLOWED_WEAK_PASSWORDS = new Set([
  'biotechlab!2026',
  'password1234',
  'admin1234567',
  'changeme1234',
  '123456789012',
]);

interface WizardDraftState {
  step: WizardStep;
  labName: string;
  labCode: string;
  labDepartment: string;
  labDescription: string;
  disciplineKeys: string[];
  adminFullName: string;
  adminEmail: string;
  adminTitle: string;
}

function loadSavedDraft(): Partial<WizardDraftState> | null {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<WizardDraftState>;
  } catch {
    return null;
  }
}

export const FirstRunSetupWizard: React.FC<FirstRunSetupWizardProps> = ({
  initialStatus,
  onComplete,
}) => {
  const { t } = useI18n();
  const savedDraft = loadSavedDraft();

  const [status, setStatus] = useState<SetupStatusResponse>(initialStatus);
  const [step, setStep] = useState<WizardStep>(() => {
    const s = savedDraft?.step;
    return s && s >= 1 && s <= 5 ? s : 1;
  });

  const [labName, setLabName] = useState(savedDraft?.labName ?? '');
  const [labCode, setLabCode] = useState(savedDraft?.labCode ?? '');
  const [labDepartment, setLabDepartment] = useState(savedDraft?.labDepartment ?? '');
  const [labDescription, setLabDescription] = useState(savedDraft?.labDescription ?? '');
  const [disciplineKeys, setDisciplineKeys] = useState<string[]>(
    savedDraft?.disciplineKeys && savedDraft.disciplineKeys.length > 0
      ? savedDraft.disciplineKeys
      : ['plant_biotech']
  );

  const [adminFullName, setAdminFullName] = useState(savedDraft?.adminFullName ?? '');
  const [adminEmail, setAdminEmail] = useState(savedDraft?.adminEmail ?? '');
  const [adminTitle, setAdminTitle] = useState(
    savedDraft?.adminTitle ?? t('setup.adminTitleDefault')
  );
  const [adminPassword, setAdminPassword] = useState('');
  const [adminPasswordConfirm, setAdminPasswordConfirm] = useState('');

  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<InitialSetupResponse | null>(null);

  // Save non-sensitive draft progress in sessionStorage (never stores passwords)
  useEffect(() => {
    if (step === 6) return;
    try {
      const draft: WizardDraftState = {
        step,
        labName,
        labCode,
        labDepartment,
        labDescription,
        disciplineKeys,
        adminFullName,
        adminEmail,
        adminTitle,
      };
      window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // Ignore storage quota errors
    }
  }, [
    step,
    labName,
    labCode,
    labDepartment,
    labDescription,
    disciplineKeys,
    adminFullName,
    adminEmail,
    adminTitle,
  ]);

  const fallbackDisciplines = useMemo<SetupDisciplineOption[]>(
    () => [
      {
        disciplineKey: 'plant_biotech',
        displayName: t('setup.disc.plant_biotech.name'),
        category: 'biotechnology',
        description: t('setup.disc.plant_biotech.desc'),
      },
      {
        disciplineKey: 'plant_tissue_culture',
        displayName: t('setup.disc.plant_tissue_culture.name'),
        category: 'biotechnology',
        description: t('setup.disc.plant_tissue_culture.desc'),
      },
      {
        disciplineKey: 'molecular_biology',
        displayName: t('setup.disc.molecular_biology.name'),
        category: 'biology',
        description: t('setup.disc.molecular_biology.desc'),
      },
      {
        disciplineKey: 'analytical_chemistry',
        displayName: t('setup.disc.analytical_chemistry.name'),
        category: 'chemistry',
        description: t('setup.disc.analytical_chemistry.desc'),
      },
    ],
    [t]
  );

  const availableDisciplines =
    status.availableDisciplines.length > 0 ? status.availableDisciplines : fallbackDisciplines;

  const isCoreSystemReady =
    status.systemReady.databaseConnected &&
    status.systemReady.migrationsAppliedCount > 0 &&
    status.systemReady.storageWritable;

  const handleRefreshReadiness = async () => {
    setRefreshingStatus(true);
    setErrorMessage(null);
    try {
      const fresh = await fetchSetupStatus();
      setStatus(fresh);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('setup.errReadiness')
      );
    } finally {
      setRefreshingStatus(false);
    }
  };

  const handleToggleDiscipline = (key: string) => {
    setDisciplineKeys((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) return prev; // Keep at least 1 active discipline
        return prev.filter((k) => k !== key);
      }
      return [...prev, key];
    });
  };

  const validateStep3 = (): boolean => {
    setErrorMessage(null);
    if (labName.trim().length < 2) {
      setErrorMessage(t('setup.errLabName'));
      return false;
    }
    const cleanCode = labCode.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{2,32}$/.test(cleanCode)) {
      setErrorMessage(t('setup.errLabCode'));
      return false;
    }
    if (labDepartment.trim().length < 2) {
      setErrorMessage(t('setup.errLabDept'));
      return false;
    }
    setLabCode(cleanCode);
    return true;
  };

  const validateStep4 = (): boolean => {
    setErrorMessage(null);
    if (adminFullName.trim().length < 2) {
      setErrorMessage(t('setup.errAdminName'));
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail.trim())) {
      setErrorMessage(t('setup.errAdminEmail'));
      return false;
    }
    if (adminPassword.length < 12) {
      setErrorMessage(t('setup.errAdminPasswordLength'));
      return false;
    }
    if (DISALLOWED_WEAK_PASSWORDS.has(adminPassword.toLowerCase())) {
      setErrorMessage(t('setup.errAdminPasswordWeak'));
      return false;
    }
    if (adminPassword !== adminPasswordConfirm) {
      setErrorMessage(t('setup.errAdminPasswordMismatch'));
      return false;
    }
    return true;
  };

  const handleExecuteSetup = async () => {
    if (!validateStep3() || !validateStep4()) return;
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const result = await initializeFirstRunSetup({
        labName: labName.trim(),
        labCode: labCode.trim().toUpperCase(),
        labDepartment: labDepartment.trim(),
        labDescription: labDescription.trim() || null,
        disciplineKeys,
        adminFullName: adminFullName.trim(),
        adminEmail: adminEmail.trim().toLowerCase(),
        adminTitle: adminTitle.trim() || t('setup.adminTitleFallback'),
        adminPassword,
      });
      try {
        window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {
        // Ignore
      }
      setCompletedResult(result);
      setStep(6);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('setup.errSubmit')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const stepLabels: Array<{ num: WizardStep; title: string }> = [
    { num: 1, title: t('setup.step1') },
    { num: 2, title: t('setup.step2') },
    { num: 3, title: t('setup.step3') },
    { num: 4, title: t('setup.step4') },
    { num: 5, title: t('setup.step5') },
    { num: 6, title: t('setup.step6') },
  ];

  return (
    <div className="login-page" data-testid="first-run-setup-wizard">
      <div className="login-card wizard-card">
        <div className="login-header">
          <div className="wizard-topbar-row">
            <div className="brand-badge">{t('setup.badge')}</div>
            <LanguageSwitcher compact testId="setup-lang-switcher" />
          </div>
          <h1>{t('setup.title')}</h1>
          <p className="subtitle">{t('setup.subtitle')}</p>

          <div className="wizard-steps-bar" aria-label={t('setup.stepsAriaLabel')}>
            {stepLabels.map((item) => {
              const isActive = step === item.num;
              const isDone = step > item.num;
              return (
                <div
                  key={item.num}
                  className={`wizard-step-pill ${isActive ? 'active' : isDone ? 'done' : ''}`}
                >
                  {item.title}
                </div>
              );
            })}
          </div>
        </div>

        {errorMessage && (
          <div className="error-banner" role="alert">
            {errorMessage}
          </div>
        )}

        {step === 1 && (
          <div className="section-stack" data-testid="wizard-step-1">
            <div className="ui-subtle-panel ui-card-stack">
              <h3 className="ui-card-title">{t('setup.step1Title')}</h3>
              <p className="wizard-body-text">{t('setup.step1Body')}</p>
              <ul className="wizard-feature-list">
                <li>
                  <strong>{t('setup.feature1Title')}</strong> {t('setup.feature1Body')}
                </li>
                <li>
                  <strong>{t('setup.feature2Title')}</strong> {t('setup.feature2Body')}
                </li>
                <li>
                  <strong>{t('setup.feature3Title')}</strong> {t('setup.feature3Body')}
                </li>
              </ul>
            </div>

            <div className="ui-action-row-end">
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  setErrorMessage(null);
                  setStep(2);
                }}
              >
                {t('setup.startBtn')}
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="section-stack" data-testid="wizard-step-2">
            <div className="ui-toolbar-row">
              <h3 className="ui-card-title">{t('setup.step2Title')}</h3>
              <button
                type="button"
                className="btn-secondary"
                disabled={refreshingStatus}
                onClick={handleRefreshReadiness}
              >
                {refreshingStatus ? t('setup.refreshingBtn') : t('setup.refreshBtn')}
              </button>
            </div>

            <div className="ui-list-stack">
              <div
                className={`wizard-check-row ${status.systemReady.databaseConnected ? 'ok' : 'fail'}`}
              >
                <div>
                  <strong>{t('setup.checkDbTitle')}</strong>
                  <div className="small-text muted-text">{t('setup.checkDbDesc')}</div>
                </div>
                <span className={status.systemReady.databaseConnected ? 'text-success' : 'text-danger'}>
                  {status.systemReady.databaseConnected ? t('setup.checkReady') : t('setup.checkDisconnected')}
                </span>
              </div>

              <div
                className={`wizard-check-row ${status.systemReady.migrationsAppliedCount > 0 ? 'ok' : 'fail'}`}
              >
                <div>
                  <strong>{t('setup.checkSchemaTitle')}</strong>
                  <div className="small-text muted-text">
                    {t('setup.checkSchemaApplied')}{' '}
                    <span className="tabular-nums">{status.systemReady.migrationsAppliedCount}</span>{' '}
                    {t('setup.checkSchemaLatest')}{' '}
                    <code className="mono-code">{status.systemReady.latestMigrationVersion ?? '—'}</code>)
                  </div>
                </div>
                <span className={status.systemReady.migrationsAppliedCount > 0 ? 'text-success' : 'text-danger'}>
                  {status.systemReady.migrationsAppliedCount > 0 ? t('setup.checkVerified') : t('setup.checkMissing')}
                </span>
              </div>

              <div
                className={`wizard-check-row ${status.systemReady.storageWritable ? 'ok' : 'fail'}`}
              >
                <div>
                  <strong>{t('setup.checkStorageTitle')}</strong>
                  <div className="small-text muted-text">{t('setup.checkStorageDesc')}</div>
                </div>
                <span className={status.systemReady.storageWritable ? 'text-success' : 'text-danger'}>
                  {status.systemReady.storageWritable ? t('setup.checkWritable') : t('setup.checkReadonlyError')}
                </span>
              </div>

              <div
                className={`wizard-check-row ${status.systemReady.backupToolsAvailable ? 'ok' : 'warn'}`}
              >
                <div>
                  <strong>{t('setup.checkBackupTitle')}</strong>
                  <div className="small-text muted-text">{t('setup.checkBackupDesc')}</div>
                </div>
                <span className={status.systemReady.backupToolsAvailable ? 'text-success' : 'text-warning'}>
                  {status.systemReady.backupToolsAvailable ? t('setup.checkReady') : t('setup.checkNotFound')}
                </span>
              </div>
            </div>

            <div className="ui-toolbar-row">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setStep(1)}
              >
                {t('common.back')}
              </button>
              <button
                type="button"
                className="primary-btn"
                disabled={!isCoreSystemReady}
                onClick={() => {
                  setErrorMessage(null);
                  setStep(3);
                }}
              >
                {t('setup.nextLabBtn')}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="section-stack" data-testid="wizard-step-3">
            <h3 className="ui-card-title">{t('setup.step3Title')}</h3>

            <div className="form-group">
              <label htmlFor="setup-lab-name">{t('setup.labNameLabel')}</label>
              <input
                id="setup-lab-name"
                type="text"
                required
                value={labName}
                onChange={(e) => {
                  const nextName = e.target.value;
                  setLabName(nextName);
                  if (!labCode) {
                    const suggested = nextName
                      .toUpperCase()
                      .replace(/[^A-Z0-9]+/g, '-')
                      .replace(/^-+|-+$/g, '')
                      .slice(0, 20);
                    if (suggested.length >= 2) {
                      setLabCode(`${suggested}-01`);
                    }
                  }
                }}
                placeholder={t('setup.labNamePlaceholder')}
              />
            </div>

            <div className="ui-form-grid-2">
              <div className="form-group">
                <label htmlFor="setup-lab-code">{t('setup.labCodeLabel')}</label>
                <input
                  id="setup-lab-code"
                  type="text"
                  required
                  value={labCode}
                  onChange={(e) => setLabCode(e.target.value.toUpperCase())}
                  placeholder={t('setup.labCodePlaceholder')}
                />
              </div>

              <div className="form-group">
                <label htmlFor="setup-lab-dept">{t('setup.labDeptLabel')}</label>
                <input
                  id="setup-lab-dept"
                  type="text"
                  required
                  value={labDepartment}
                  onChange={(e) => setLabDepartment(e.target.value)}
                  placeholder={t('setup.labDeptPlaceholder')}
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="setup-lab-desc">{t('setup.labDescLabel')}</label>
              <input
                id="setup-lab-desc"
                type="text"
                value={labDescription}
                onChange={(e) => setLabDescription(e.target.value)}
                placeholder={t('setup.labDescPlaceholder')}
              />
            </div>

            <div className="form-group">
              <label>{t('setup.disciplinesLabel')}</label>
              <div className="wizard-disciplines-grid">
                {availableDisciplines.map((disc) => {
                  const checked = disciplineKeys.includes(disc.disciplineKey);
                  return (
                    <label key={disc.disciplineKey} className="wizard-discipline-item">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleDiscipline(disc.disciplineKey)}
                      />
                      <span>
                        <strong>{disc.displayName}</strong>
                        <br />
                        <span className="small-text muted-text">
                          {formatScientificText(disc.description)}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="ui-toolbar-row">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setStep(2)}
              >
                {t('common.back')}
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  if (validateStep3()) {
                    setStep(4);
                  }
                }}
              >
                {t('setup.nextAdminBtn')}
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="section-stack" data-testid="wizard-step-4">
            <h3 className="ui-card-title">{t('setup.step4Title')}</h3>
            <p className="section-desc">
              {t('setup.step4DescPrefix')} <strong>{t('setup.step4PlatformAdmin')}</strong>{' '}
              {t('setup.step4DescMid')} <strong>{t('setup.step4LabAdmin')}</strong>{' '}
              {t('setup.step4DescSuffix')}
            </p>

            <div className="ui-form-grid-2">
              <div className="form-group">
                <label htmlFor="setup-admin-name">{t('setup.adminNameLabel')}</label>
                <input
                  id="setup-admin-name"
                  type="text"
                  required
                  value={adminFullName}
                  onChange={(e) => setAdminFullName(e.target.value)}
                  placeholder={t('setup.adminNamePlaceholder')}
                />
              </div>

              <div className="form-group">
                <label htmlFor="setup-admin-title">{t('setup.adminTitleLabel')}</label>
                <input
                  id="setup-admin-title"
                  type="text"
                  value={adminTitle}
                  onChange={(e) => setAdminTitle(e.target.value)}
                  placeholder={t('setup.adminTitlePlaceholder')}
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="setup-admin-email">{t('setup.adminEmailLabel')}</label>
              <input
                id="setup-admin-email"
                type="email"
                required
                autoComplete="username"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder={t('setup.adminEmailPlaceholder')}
              />
            </div>

            <div className="ui-form-grid-2">
              <div className="form-group">
                <label htmlFor="setup-admin-password">{t('setup.adminPasswordLabel')}</label>
                <input
                  id="setup-admin-password"
                  type="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder={t('setup.adminPasswordPlaceholder')}
                />
              </div>

              <div className="form-group">
                <label htmlFor="setup-admin-password-confirm">{t('setup.adminPasswordConfirmLabel')}</label>
                <input
                  id="setup-admin-password-confirm"
                  type="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                  value={adminPasswordConfirm}
                  onChange={(e) => setAdminPasswordConfirm(e.target.value)}
                  placeholder={t('setup.adminPasswordConfirmPlaceholder')}
                />
              </div>
            </div>

            <div className="ui-toolbar-row">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setStep(3)}
              >
                {t('common.back')}
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  if (validateStep4()) {
                    setStep(5);
                  }
                }}
              >
                {t('setup.nextSummaryBtn')}
              </button>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="section-stack" data-testid="wizard-step-5">
            <h3 className="ui-card-title">{t('setup.step5Title')}</h3>
            <p className="section-desc">{t('setup.step5Desc')}</p>

            <div className="ui-subtle-panel ui-card-stack">
              <div>
                <strong>{t('setup.summaryLabName')}</strong> {labName} (<code className="mono-code">{labCode}</code>)
              </div>
              <div>
                <strong>{t('setup.summaryDept')}</strong> {labDepartment}
              </div>
              {labDescription && (
                <div>
                  <strong>{t('setup.summaryDesc')}</strong> {labDescription}
                </div>
              )}
              <div>
                <strong>{t('setup.summaryDisciplines')}</strong>{' '}
                {disciplineKeys
                  .map(
                    (k) =>
                      availableDisciplines.find((d) => d.disciplineKey === k)?.displayName ?? k
                  )
                  .join(', ')}
              </div>
              <hr className="ui-divider" />
              <div>
                <strong>{t('setup.summaryAdmin')}</strong> {adminFullName} ({adminTitle || t('setup.summaryAdminFallback')})
              </div>
              <div>
                <strong>{t('setup.summaryEmail')}</strong>{' '}
                <code className="mono-code">{adminEmail.trim().toLowerCase()}</code>
              </div>
              <div>
                <strong>{t('setup.summaryScope')}</strong> {t('setup.summaryScopeValue')} (
                <code className="mono-code">lab_admin</code>)
              </div>
            </div>

            <div className="ui-toolbar-row">
              <button
                type="button"
                className="btn-secondary"
                disabled={submitting}
                onClick={() => setStep(4)}
              >
                {t('setup.editInfoBtn')}
              </button>
              <button
                type="button"
                className="primary-btn"
                disabled={submitting}
                onClick={handleExecuteSetup}
              >
                {submitting ? t('setup.finishingBtn') : t('setup.finishBtn')}
              </button>
            </div>
          </div>
        )}

        {step === 6 && completedResult && (
          <div className="section-stack" data-testid="wizard-step-6">
            <div className="ui-notice-success ui-card-stack">
              <h3 className="ui-card-title">{t('setup.step6Title')}</h3>
              <p>
                <strong>{completedResult.lab.name}</strong> (
                <code className="mono-code">{completedResult.lab.code}</code>){' '}
                {t('setup.step6BodySuffix')}
              </p>
              <div className="small-text">
                <div>
                  <strong>{t('setup.enabledDisciplines')}</strong>{' '}
                  {completedResult.enabledDisciplines.join(', ')}
                </div>
                <div>
                  <strong>{t('setup.enabledModules')}</strong>{' '}
                  {completedResult.enabledModules.join(', ')}
                </div>
              </div>
            </div>

            <div className="ui-action-row-end">
              <button
                type="button"
                className="primary-btn"
                onClick={() => onComplete(completedResult.session)}
              >
                {t('setup.goToDashboardBtn')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import {
  fetchSetupStatus,
  initializeFirstRunSetup,
} from '../api/client.js';
import type {
  AuthSessionPayload,
  InitialSetupResponse,
  SetupDisciplineOption,
  SetupStatusResponse,
} from '../types/api.js';

interface FirstRunSetupWizardProps {
  initialStatus: SetupStatusResponse;
  onComplete: (session: AuthSessionPayload) => void;
}

type WizardStep =
  | 1 // Hoş Geldiniz
  | 2 // Sistem Hazırlığı
  | 3 // Laboratuvar Bilgileri
  | 4 // Yönetici Hesabı
  | 5 // Kurulum Özeti
  | 6; // Kurulumun Tamamlanması

const DRAFT_STORAGE_KEY = 'agro_lims_setup_wizard_draft_v1';

const DISALLOWED_WEAK_PASSWORDS = new Set([
  'biotechlab!2026',
  'password1234',
  'admin1234567',
  'changeme1234',
  '123456789012',
]);

const FALLBACK_DISCIPLINES: SetupDisciplineOption[] = [
  {
    disciplineKey: 'plant_biotech',
    displayName: 'Bitki Biyoteknolojisi',
    category: 'biotechnology',
    description: 'Bitki genetik kaynakları ve biyoteknoloji araştırmaları',
  },
  {
    disciplineKey: 'plant_tissue_culture',
    displayName: 'Bitki Doku Kültürü',
    category: 'biotechnology',
    description: 'in vitro kültür, eksplant, rejenerasyon ve sentetik tohum',
  },
  {
    disciplineKey: 'molecular_biology',
    displayName: 'Moleküler Biyoloji ve Genetik',
    category: 'biology',
    description: 'PCR, qPCR, sekanslama ve genetik analizler',
  },
  {
    disciplineKey: 'analytical_chemistry',
    displayName: 'Analitik Kimya',
    category: 'chemistry',
    description: 'HPLC, GC-MS, ICP-OES ve kromatografi analizleri',
  },
];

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
    savedDraft?.adminTitle ?? 'Laboratuvar Sorumlusu ve Baş Araştırmacı'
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

  const availableDisciplines =
    status.availableDisciplines.length > 0 ? status.availableDisciplines : FALLBACK_DISCIPLINES;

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
        err instanceof Error ? err.message : 'Sistem hazırlık durumu kontrol edilemedi.'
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
      setErrorMessage('Lütfen en az 2 karakterden oluşan bir laboratuvar adı giriniz.');
      return false;
    }
    const cleanCode = labCode.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{2,32}$/.test(cleanCode)) {
      setErrorMessage(
        'Laboratuvar kodu 2-32 karakter olmalı ve yalnızca harf, rakam, tire (-) veya alt çizgi (_) içermelidir.'
      );
      return false;
    }
    if (labDepartment.trim().length < 2) {
      setErrorMessage('Lütfen bağlı olunan bölüm veya birim adını giriniz.');
      return false;
    }
    setLabCode(cleanCode);
    return true;
  };

  const validateStep4 = (): boolean => {
    setErrorMessage(null);
    if (adminFullName.trim().length < 2) {
      setErrorMessage('Yönetici adı ve soyadı en az 2 karakter olmalıdır.');
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail.trim())) {
      setErrorMessage('Lütfen geçerli bir kurumsal e-posta adresi giriniz.');
      return false;
    }
    if (adminPassword.length < 12) {
      setErrorMessage('Yönetici parolası güvenlik politikası gereği en az 12 karakter olmalıdır.');
      return false;
    }
    if (DISALLOWED_WEAK_PASSWORDS.has(adminPassword.toLowerCase())) {
      setErrorMessage('Lütfen bilinen örnek veya zayıf bir parola yerine özgün bir parola belirleyiniz.');
      return false;
    }
    if (adminPassword !== adminPasswordConfirm) {
      setErrorMessage('Girilen parolalar birbiriyle eşleşmiyor.');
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
        adminTitle: adminTitle.trim() || 'Laboratuvar ve Platform Yöneticisi',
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
        err instanceof Error ? err.message : 'İlk kurulum tamamlanırken bir hata oluştu.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const stepLabels: Array<{ num: WizardStep; title: string }> = [
    { num: 1, title: '1. Hoş Geldiniz' },
    { num: 2, title: '2. Sistem Hazırlığı' },
    { num: 3, title: '3. Laboratuvar Bilgileri' },
    { num: 4, title: '4. Yönetici Hesabı' },
    { num: 5, title: '5. Kurulum Özeti' },
    { num: 6, title: '6. Tamamlandı' },
  ];

  return (
    <div className="login-page" data-testid="first-run-setup-wizard">
      <div className="login-card wizard-card">
        <div className="login-header">
          <div className="brand-badge">AGRO-BIOTECH LIMS • İLK KURULUM SİHİRBAZI</div>
          <h1>Bağımsız Laboratuvar İlk Yapılandırması</h1>
          <p className="subtitle">
            Bu bilgisayardaki yerel veritabanı ve bilimsel veri altyapısını laboratuvarınız için
            güvenli biçimde yapılandırın.
          </p>

          <div className="wizard-steps-bar" aria-label="Kurulum Adımları">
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
              <h3 className="ui-card-title">
                Hoş Geldiniz — Çevrimdışı Çalışabilen Laboratuvar Bilgi Yönetim Sistemi
              </h3>
              <p className="wizard-body-text">
                Agro-Biotech LIMS masaüstü sürümü; harici bir sunucu, Docker veya internet bağlantısı
                gerektirmeden tüm araştırma, numune, deney, ELN, kalite, veri özeti ve dışa aktarım
                süreçlerinizi bu bilgisayarda yerel olarak yönetir.
              </p>
              <ul className="wizard-feature-list">
                <li>
                  <strong>Tam Veri İzolasyonu:</strong> Tüm verileriniz PostgreSQL 16 satır düzeyi
                  güvenlik (RLS) politikaları ile korunur.
                </li>
                <li>
                  <strong>Veri Özeti &amp; Tidy Dışa Aktarım:</strong> Tanımlayıcı özetler, tolerans
                  kontrol grafikleri ve R / SPSS / GraphPad / Python uyumlu uzun format dışa aktarım
                  yerel olarak üretilir.
                </li>
                <li>
                  <strong>Tutarlı Yedekleme:</strong> Veritabanı ve ekli dosyalarınız tek tıkla
                  SHA-256 doğrulamalı tam yedek paketleri halinde saklanır.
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
                Kuruluma Başla →
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="section-stack" data-testid="wizard-step-2">
            <div className="ui-toolbar-row">
              <h3 className="ui-card-title">Yerel Sistem Bileşenleri Hazırlık Kontrolü</h3>
              <button
                type="button"
                className="btn-secondary"
                disabled={refreshingStatus}
                onClick={handleRefreshReadiness}
              >
                {refreshingStatus ? 'Kontrol Ediliyor...' : 'Durumu Yenile'}
              </button>
            </div>

            <div className="ui-list-stack">
              <div
                className={`wizard-check-row ${status.systemReady.databaseConnected ? 'ok' : 'fail'}`}
              >
                <div>
                  <strong>Yerel PostgreSQL 16 Veritabanı</strong>
                  <div className="small-text muted-text">
                    Uygulama veri dizininde izole yerel veritabanı motoru
                  </div>
                </div>
                <span className={status.systemReady.databaseConnected ? 'text-success' : 'text-danger'}>
                  {status.systemReady.databaseConnected ? 'Hazır' : 'Bağlantı Yok'}
                </span>
              </div>

              <div
                className={`wizard-check-row ${status.systemReady.migrationsAppliedCount > 0 ? 'ok' : 'fail'}`}
              >
                <div>
                  <strong>Veritabanı Şeması ve RLS Güvenlik Politikaları</strong>
                  <div className="small-text muted-text">
                    Uygulanan şema adımı: <span className="tabular-nums">{status.systemReady.migrationsAppliedCount}</span> (Son sürüm:{' '}
                    <code className="mono-code">{status.systemReady.latestMigrationVersion ?? '—'}</code>)
                  </div>
                </div>
                <span className={status.systemReady.migrationsAppliedCount > 0 ? 'text-success' : 'text-danger'}>
                  {status.systemReady.migrationsAppliedCount > 0 ? 'Doğrulandı' : 'Eksik'}
                </span>
              </div>

              <div
                className={`wizard-check-row ${status.systemReady.storageWritable ? 'ok' : 'fail'}`}
              >
                <div>
                  <strong>Yerel Dosya Depolama Alanı</strong>
                  <div className="small-text muted-text">
                    Numune, protokol, rapor ve kromatogram ekleri için yazılabilir yerel depo
                  </div>
                </div>
                <span className={status.systemReady.storageWritable ? 'text-success' : 'text-danger'}>
                  {status.systemReady.storageWritable ? 'Yazılabilir' : 'Salt Okunur / Hata'}
                </span>
              </div>

              <div
                className={`wizard-check-row ${status.systemReady.backupToolsAvailable ? 'ok' : 'warn'}`}
              >
                <div>
                  <strong>Fiziksel Yedekleme Araçları (pg_dump / pg_restore)</strong>
                  <div className="small-text muted-text">
                    Tam veritabanı ve dosya yedeği alma / geri yükleme altyapısı
                  </div>
                </div>
                <span className={status.systemReady.backupToolsAvailable ? 'text-success' : 'text-warning'}>
                  {status.systemReady.backupToolsAvailable ? 'Hazır' : 'Bulunamadı'}
                </span>
              </div>
            </div>

            <div className="ui-toolbar-row">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setStep(1)}
              >
                ← Geri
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
                Laboratuvar Bilgilerine Geç →
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="section-stack" data-testid="wizard-step-3">
            <h3 className="ui-card-title">Laboratuvar Kimlik ve Disiplin Yapılandırması</h3>

            <div className="form-group">
              <label htmlFor="setup-lab-name">Laboratuvar Adı *</label>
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
                placeholder="Örn: Merkez Tarımsal Biyoteknoloji ve Analiz Laboratuvarı"
              />
            </div>

            <div className="ui-form-grid-2">
              <div className="form-group">
                <label htmlFor="setup-lab-code">Laboratuvar Kodu *</label>
                <input
                  id="setup-lab-code"
                  type="text"
                  required
                  value={labCode}
                  onChange={(e) => setLabCode(e.target.value.toUpperCase())}
                  placeholder="Örn: AGRO-LAB-01"
                />
              </div>

              <div className="form-group">
                <label htmlFor="setup-lab-dept">Bölüm / Birim / Enstitü *</label>
                <input
                  id="setup-lab-dept"
                  type="text"
                  required
                  value={labDepartment}
                  onChange={(e) => setLabDepartment(e.target.value)}
                  placeholder="Örn: Tarımsal Biyoteknoloji Bölümü"
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="setup-lab-desc">Laboratuvar Çalışma Alanı Açıklaması (İsteğe Bağlı)</label>
              <input
                id="setup-lab-desc"
                type="text"
                value={labDescription}
                onChange={(e) => setLabDescription(e.target.value)}
                placeholder="Örn: Bitki doku kültürü, moleküler ıslah ve enstrümantal kalite analizleri"
              />
            </div>

            <div className="form-group">
              <label>Etkinleştirilecek Bilimsel Disiplinler (En az 1 seçiniz)</label>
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
                ← Geri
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
                Yönetici Hesabına Geç →
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="section-stack" data-testid="wizard-step-4">
            <h3 className="ui-card-title">İlk Yönetici Hesabının Oluşturulması</h3>
            <p className="section-desc">
              Bu hesap hem <strong>Platform Yöneticisi</strong> (yedekleme, geri yükleme ve sistem
              yönetimi) hem de <strong>Laboratuvar Yöneticisi</strong> yetkilerine sahip olacaktır.
            </p>

            <div className="ui-form-grid-2">
              <div className="form-group">
                <label htmlFor="setup-admin-name">Ad Soyad *</label>
                <input
                  id="setup-admin-name"
                  type="text"
                  required
                  value={adminFullName}
                  onChange={(e) => setAdminFullName(e.target.value)}
                  placeholder="Örn: Prof. Dr. Deniz Yılmaz"
                />
              </div>

              <div className="form-group">
                <label htmlFor="setup-admin-title">Ünvan / Görev</label>
                <input
                  id="setup-admin-title"
                  type="text"
                  value={adminTitle}
                  onChange={(e) => setAdminTitle(e.target.value)}
                  placeholder="Örn: Laboratuvar Sorumlusu"
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="setup-admin-email">Kurumsal E-posta Adresi *</label>
              <input
                id="setup-admin-email"
                type="email"
                required
                autoComplete="username"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder="Örn: deniz.yilmaz@kurum.edu.tr"
              />
            </div>

            <div className="ui-form-grid-2">
              <div className="form-group">
                <label htmlFor="setup-admin-password">Yönetici Parolası (En az 12 karakter) *</label>
                <input
                  id="setup-admin-password"
                  type="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="En az 12 karakterli güçlü parola"
                />
              </div>

              <div className="form-group">
                <label htmlFor="setup-admin-password-confirm">Parola Tekrarı *</label>
                <input
                  id="setup-admin-password-confirm"
                  type="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                  value={adminPasswordConfirm}
                  onChange={(e) => setAdminPasswordConfirm(e.target.value)}
                  placeholder="Parolayı tekrar giriniz"
                />
              </div>
            </div>

            <div className="ui-toolbar-row">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setStep(3)}
              >
                ← Geri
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
                Kurulum Özetini İncele →
              </button>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="section-stack" data-testid="wizard-step-5">
            <h3 className="ui-card-title">Kurulum Özeti ve Onay</h3>
            <p className="section-desc">
              Lütfen aşağıdaki yapılandırma bilgilerini kontrol edin. Onayladığınızda laboratuvarınız
              ve yönetici hesabınız atomik olarak oluşturulacak ve ilk kurulum sihirbazı kalıcı
              olarak kapatılacaktır.
            </p>

            <div className="ui-subtle-panel ui-card-stack">
              <div>
                <strong>Laboratuvar Adı:</strong> {labName} (<code className="mono-code">{labCode}</code>)
              </div>
              <div>
                <strong>Bölüm / Birim:</strong> {labDepartment}
              </div>
              {labDescription && (
                <div>
                  <strong>Açıklama:</strong> {labDescription}
                </div>
              )}
              <div>
                <strong>Seçilen Bilimsel Disiplinler:</strong>{' '}
                {disciplineKeys
                  .map(
                    (k) =>
                      availableDisciplines.find((d) => d.disciplineKey === k)?.displayName ?? k
                  )
                  .join(', ')}
              </div>
              <hr className="ui-divider" />
              <div>
                <strong>İlk Yönetici:</strong> {adminFullName} ({adminTitle || 'Yönetici'})
              </div>
              <div>
                <strong>Yönetici E-posta:</strong>{' '}
                <code className="mono-code">{adminEmail.trim().toLowerCase()}</code>
              </div>
              <div>
                <strong>Yetki Kapsamı:</strong> Platform Yöneticisi + Laboratuvar Yöneticisi (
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
                ← Bilgileri Düzenle
              </button>
              <button
                type="button"
                className="primary-btn"
                disabled={submitting}
                onClick={handleExecuteSetup}
              >
                {submitting ? 'Kurulum Tamamlanıyor...' : 'Kurulumu Tamamla ve Başlat'}
              </button>
            </div>
          </div>
        )}

        {step === 6 && completedResult && (
          <div className="section-stack" data-testid="wizard-step-6">
            <div className="ui-notice-success ui-card-stack">
              <h3 className="ui-card-title">İlk Kurulum Başarıyla Tamamlandı</h3>
              <p>
                <strong>{completedResult.lab.name}</strong> (
                <code className="mono-code">{completedResult.lab.code}</code>) laboratuvarı ve
                yönetici hesabınız güvenli biçimde oluşturuldu.
              </p>
              <div className="small-text">
                <div>
                  <strong>Etkinleştirilen Disiplinler:</strong>{' '}
                  {completedResult.enabledDisciplines.join(', ')}
                </div>
                <div>
                  <strong>Etkinleştirilen Modüller:</strong>{' '}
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
                Laboratuvar Yönetim Paneline Geç →
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

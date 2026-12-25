import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import {
  fetchLabRegistryApi,
  setLabDisciplineApi,
  setLabModuleLifecycleApi,
} from '../api/client.js';
import type { LabRegistryResponse, ModuleLifecycleStatus } from '../types/api.js';

interface ModuleManagementPanelProps {
  labId: string;
  onRegistryChanged?: () => Promise<void> | void;
}

const LIFECYCLE_LABELS: Record<ModuleLifecycleStatus, string> = {
  enabled: 'Etkin (enabled)',
  disabled_readonly: 'Salt-Okunur Devre Dışı (disabled_readonly)',
  deprecated_readonly: 'Kullanımdan Kaldırıldı (deprecated_readonly)',
  upgrade_required: 'Güncelleme Gerekli (upgrade_required)',
  incompatible_version: 'Uyumsuz Sürüm (incompatible_version)',
  uninitialized: 'Etkinleştirilmemiş (uninitialized)',
};

export const ModuleManagementPanel: React.FC<ModuleManagementPanelProps> = ({
  labId,
  onRegistryChanged,
}) => {
  const [registry, setRegistry] = useState<LabRegistryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  const loadRegistry = useCallback(async () => {
    const requestSeq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    setRegistry(null);
    try {
      const data = await fetchLabRegistryApi();
      if (!isMountedRef.current || requestSeqRef.current !== requestSeq || data.labId !== labId) {
        return;
      }
      setRegistry(data);
    } catch (err) {
      if (!isMountedRef.current || requestSeqRef.current !== requestSeq) {
        return;
      }
      setError(err instanceof Error ? err.message : 'Modül ve disiplin kayıt defteri yüklenemedi.');
      setRegistry(null);
    } finally {
      if (isMountedRef.current && requestSeqRef.current === requestSeq) {
        setLoading(false);
      }
    }
  }, [labId]);

  useEffect(() => {
    void loadRegistry();
  }, [loadRegistry]);

  const handleToggleDiscipline = async (disciplineKey: string, nextActive: boolean) => {
    setBusyKey(`disc:${disciplineKey}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await setLabDisciplineApi(disciplineKey, nextActive);
      setRegistry(updated);
      setNotice(
        nextActive
          ? `"${disciplineKey}" disiplini etkinleştirildi. İlişkili modüller otomatik etkinleştirilmez; aşağıdan ayrıca etkinleştirebilirsiniz.`
          : `"${disciplineKey}" disiplini pasif duruma alındı.`
      );
      await onRegistryChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disiplin durumu güncellenemedi.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetModuleLifecycle = async (
    moduleKey: string,
    nextStatus: 'enabled' | 'disabled_readonly'
  ) => {
    setBusyKey(`mod:${moduleKey}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await setLabModuleLifecycleApi(
        moduleKey,
        nextStatus,
        nextStatus === 'disabled_readonly' ? 'Yönetici tarafından salt-okunur devre dışı bırakıldı' : null
      );
      setRegistry(updated);
      setNotice(
        nextStatus === 'enabled'
          ? `"${moduleKey}" modülü etkinleştirildi.`
          : `"${moduleKey}" modülü salt-okunur olarak devre dışı bırakıldı. Geçmiş veriler silinmedi.`
      );
      await onRegistryChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Modül yaşam döngüsü güncellenemedi.');
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return <div className="empty-state">Disiplin ve modül kayıt defteri yükleniyor...</div>;
  }

  if (!registry) {
    return (
      <div className="error-banner" role="alert">
        {error ?? 'Modül kayıt defteri yüklenemedi. Güvenlik gereği modüller varsayılan olarak etkin kabul edilmez.'}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="ui-notice-success">
          {notice}
        </div>
      )}

      {!registry.canManageModules && (
        <div className="context-banner" role="note">
          <strong>Salt-Okunur Görünüm:</strong> Disiplin ve modül yaşam döngüsü değişiklikleri yalnızca
          <code>lab_admin</code> veya platform yöneticisi tarafından yapılabilir.
        </div>
      )}

      <section className="card">
        <div className="section-header" style={{ marginBottom: '0.75rem' }}>
          <div>
            <h4>Laboratuvar Bilimsel Disiplinleri</h4>
            <p className="section-subtitle">
              Disiplin, laboratuvarın hangi bilimsel alanlarda çalıştığını tanımlar. Bir disiplinin etkinleştirilmesi
              ilişkili modülleri otomatik olarak etkinleştirmez.
            </p>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '0.75rem' }}>
          {registry.disciplines.map((d) => (
            <div
              key={d.disciplineKey}
              style={{
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '0.75rem',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: '0.5rem',
              }}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <strong>{d.displayName}</strong>
                  <span className="badge">{d.isActiveInLab ? 'Etkin' : 'Pasif'}</span>
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  <code>{d.disciplineKey}</code> • {d.category}
                </div>
                <p style={{ fontSize: '0.85rem', marginTop: '0.35rem' }}>{formatScientificText(d.description)}</p>
              </div>
              {registry.canManageModules && (
                <button
                  type="button"
                  className={d.isActiveInLab ? 'secondary-btn' : 'primary-btn'}
                  disabled={busyKey === `disc:${d.disciplineKey}`}
                  onClick={() => void handleToggleDiscipline(d.disciplineKey, !d.isActiveInLab)}
                >
                  {d.isActiveInLab ? 'Pasif Yap' : 'Disiplini Etkinleştir'}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="section-header" style={{ marginBottom: '0.75rem' }}>
          <div>
            <h4>Platform ve Disiplin Modülleri</h4>
            <p className="section-subtitle">
              Çekirdek (core) modüller tüm laboratuvarlarda etkindir ve devre dışı bırakılamaz. Bir disipline özgü
              modülü devre dışı bırakmak geçmiş verileri silmez; kayıtlar salt-okunur olarak korunur.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {registry.modules.map((m) => {
            const isEnabled = m.lifecycleStatus === 'enabled';
            return (
              <div
                key={m.moduleKey}
                style={{
                  border: '1px solid var(--border-color)',
                  borderRadius: '8px',
                  padding: '0.9rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: '1rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: '1 1 420px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong>{m.displayName}</strong>
                    <code>{m.moduleKey}</code>
                    <span className="badge">{m.isCore ? 'Çekirdek Modül' : 'Disiplin Modülü'}</span>
                    <span className="badge">{LIFECYCLE_LABELS[m.lifecycleStatus]}</span>
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      v{m.installedVersion ?? m.currentVersion}
                    </span>
                  </div>
                  <p style={{ fontSize: '0.88rem', marginTop: '0.35rem' }}>{formatScientificText(m.description)}</p>

                  {m.dependencies.length > 0 && (
                    <div style={{ fontSize: '0.82rem', marginTop: '0.35rem', color: 'var(--text-secondary)' }}>
                      Bağımlılıklar:{' '}
                      {m.dependencies
                        .map((dep) => `${dep.dependsOnModuleKey} (${dep.isSatisfied ? 'hazır' : 'eksik'})`)
                        .join(', ')}
                    </div>
                  )}

                  {m.compatibleDisciplines.length > 0 && (
                    <div style={{ fontSize: '0.82rem', marginTop: '0.25rem', color: 'var(--text-secondary)' }}>
                      Uyumlu Disiplinler:{' '}
                      {m.compatibleDisciplines
                        .map((c) => `${c.displayName} (${c.isActiveInLab ? 'etkin' : 'pasif'})`)
                        .join(', ')}
                    </div>
                  )}

                  {!isEnabled && m.enableBlockers.length > 0 && (
                    <div className="small-text text-danger">
                      Etkinleştirme Engeli: {m.enableBlockers.join(' • ')}
                    </div>
                  )}

                  {isEnabled && !m.isCore && m.disableBlockers.length > 0 && (
                    <div className="small-text text-warning">
                      Devre Dışı Bırakma Engeli: {m.disableBlockers.join(' • ')}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  {m.isCore ? (
                    <span className="badge">Devre Dışı Bırakılamaz</span>
                  ) : registry.canManageModules ? (
                    isEnabled ? (
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={!m.canDisable || busyKey === `mod:${m.moduleKey}`}
                        onClick={() => void handleSetModuleLifecycle(m.moduleKey, 'disabled_readonly')}
                      >
                        Salt-Okunur Devre Dışı Bırak
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={!m.canEnable || busyKey === `mod:${m.moduleKey}`}
                        onClick={() => void handleSetModuleLifecycle(m.moduleKey, 'enabled')}
                      >
                        Modülü Etkinleştir
                      </button>
                    )
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};

import React from 'react';
import { AnalyticalChemistrySection } from '../components/AnalyticalChemistrySection.js';
import type { ModuleLifecycleStatus } from '../types/api.js';
import { registerFrontendModule } from './moduleRegistry.js';

let analyticalChemistryRegistered = false;

function LifecycleBanner({ status }: { status: ModuleLifecycleStatus }) {
  if (status === 'enabled') return null;

  const messageByStatus: Record<Exclude<ModuleLifecycleStatus, 'enabled'>, { title: string; body: string }> = {
    disabled_readonly: {
      title: 'Modül Salt-Okunur Devre Dışı (disabled_readonly)',
      body: 'Analitik Kimya modülü bu laboratuvar için devre dışı bırakılmıştır. Geçmiş kayıtlar görüntülenebilir; yeni yazma ve analiz işlemleri engellenmiştir.',
    },
    deprecated_readonly: {
      title: 'Modül Kullanımdan Kaldırıldı (deprecated_readonly)',
      body: 'Bu modül yalnızca geçmiş verilerin okunması için açıktır; yeni işlem başlatılamaz.',
    },
    upgrade_required: {
      title: 'Modül Güncellemesi Gerekli (upgrade_required)',
      body: 'Modül sürüm yükseltmesi bekliyor. Güncelleme tamamlanana kadar yazma işlemleri engellenmiştir.',
    },
    incompatible_version: {
      title: 'Uyumsuz Modül Sürümü (incompatible_version)',
      body: 'Kurulu modül sürümü mevcut platform sürümüyle uyumsuz. Yazma işlemleri engellenmiştir.',
    },
    uninitialized: {
      title: 'Modül Etkinleştirilmemiş (uninitialized)',
      body: 'Bu modül henüz laboratuvarda etkinleştirilmemiştir.',
    },
  };

  const info = messageByStatus[status];
  return (
    <div className="error-banner" role="status" data-lifecycle-status={status}>
      <strong>{info.title}:</strong> {info.body}
    </div>
  );
}

export function registerAnalyticalChemistryModule(): void {
  if (analyticalChemistryRegistered) {
    return;
  }

  registerFrontendModule({
    tabKey: 'analytical_chemistry',
    moduleKey: 'analytical_chemistry',
    displayName: 'Analitik Kimya',
    icon: 'flask',
    route: '#/analytical-chemistry',
    requiredPermissions: [],
    requiredLifecycleStatus: [
      'enabled',
      'disabled_readonly',
      'deprecated_readonly',
      'upgrade_required',
      'incompatible_version',
    ],
    navigationGroup: 'discipline',
    order: 65,
    disciplineKeys: ['analytical_chemistry', 'biochemistry', 'food_science', 'environmental_science'],
    render: ({ session, lifecycleStatus }) => (
      <div>
        <LifecycleBanner status={lifecycleStatus} />
        <AnalyticalChemistrySection
          labId={session.activeLab.id}
          userRole={session.activeLab.role}
          moduleWritable={lifecycleStatus === 'enabled'}
        />
      </div>
    ),
  });

  analyticalChemistryRegistered = true;
}

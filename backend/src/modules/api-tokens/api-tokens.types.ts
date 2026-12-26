import type { FineGrainedPermissionKey } from '../auth/permissions.js';

export interface ApiTokenScopeDefinition {
  key: FineGrainedPermissionKey;
  label: string;
  category: string;
}

export const ALL_FINE_GRAINED_PERMISSION_KEYS: readonly FineGrainedPermissionKey[] = [
  'activity.create',
  'activity.members.manage',
  'activity.access.manage',
  'analysis.view',
  'analysis.run.standard',
  'analysis.run.custom_script',
  'analysis.cancel',
  'data.create',
  'data.edit',
  'data.revise',
  'data.delete',
  'file.upload',
  'file.download',
  'file.archive',
  'report.create',
  'report.edit',
  'report.approve',
  'report.publish',
  'quality.create',
  'quality.review',
  'quality.close',
] as const;

export const API_TOKEN_SCOPE_CATALOG: readonly ApiTokenScopeDefinition[] = [
  { key: 'analysis.view', label: 'Analiz & Veri Görüntüleme', category: 'Okuma / Analiz' },
  { key: 'analysis.run.standard', label: 'Standart Analiz Çalıştırma', category: 'Okuma / Analiz' },
  { key: 'analysis.run.custom_script', label: 'Özel Analiz Betiği Çalıştırma', category: 'Okuma / Analiz' },
  { key: 'analysis.cancel', label: 'Analiz İptali', category: 'Okuma / Analiz' },
  { key: 'data.create', label: 'Kayıt / Veri Oluşturma', category: 'Veri Yönetimi' },
  { key: 'data.edit', label: 'Kayıt / Veri Düzenleme', category: 'Veri Yönetimi' },
  { key: 'data.revise', label: 'Bilimsel Revizyon Oluşturma', category: 'Veri Yönetimi' },
  { key: 'data.delete', label: 'Kayıt Arşivleme / Silme', category: 'Veri Yönetimi' },
  { key: 'file.upload', label: 'Dosya Yükleme', category: 'Dosya & Rapor' },
  { key: 'file.download', label: 'Dosya & PDF İndirme', category: 'Dosya & Rapor' },
  { key: 'file.archive', label: 'Dosya Arşivleme', category: 'Dosya & Rapor' },
  { key: 'report.create', label: 'Rapor Oluşturma', category: 'Dosya & Rapor' },
  { key: 'report.edit', label: 'Rapor Düzenleme', category: 'Dosya & Rapor' },
  { key: 'report.approve', label: 'Rapor Onaylama', category: 'Dosya & Rapor' },
  { key: 'report.publish', label: 'Rapor Yayınlama', category: 'Dosya & Rapor' },
  { key: 'quality.create', label: 'Kalite Kaydı / CAPA Oluşturma', category: 'Kalite (QMS)' },
  { key: 'quality.review', label: 'Kalite İnceleme', category: 'Kalite (QMS)' },
  { key: 'quality.close', label: 'Kalite Kaydı Kapatma', category: 'Kalite (QMS)' },
  { key: 'activity.create', label: 'Faaliyet Oluşturma', category: 'Yönetişim' },
  { key: 'activity.members.manage', label: 'Faaliyet Üyeleri Yönetimi', category: 'Yönetişim' },
  { key: 'activity.access.manage', label: 'Erişim ve Yönetim İşlemleri', category: 'Yönetişim' },
];

export interface ApiTokenItem {
  id: string;
  labId: string;
  userId: string;
  userFullName: string;
  userEmail: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreateApiTokenInput {
  name: string;
  scopes: string[];
  expiresInDays?: number | null | undefined;
  expiresAt?: string | null | undefined;
}

export interface CreateApiTokenResult {
  token: ApiTokenItem;
  rawToken: string;
}

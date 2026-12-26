export type ScheduledJobType =
  | 'alert_digest'
  | 'qms_summary_report'
  | 'inventory_expiry_report'
  | 'calibration_due_report';

export type ScheduleIntervalUnit = 'hourly' | 'daily' | 'weekly' | 'monthly';

export type ScheduledJobLastStatus = 'idle' | 'success' | 'failed';

export interface ScheduledJobItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  jobType: ScheduledJobType;
  intervalUnit: ScheduleIntervalUnit;
  intervalValue: number;
  runHourUtc: number;
  runDayOfWeek: number | null;
  config: Record<string, unknown>;
  isActive: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: ScheduledJobLastStatus;
  lastError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledJobRunItem {
  id: string;
  labId: string;
  scheduledJobId: string;
  status: 'running' | 'success' | 'failed';
  summary: Record<string, unknown>;
  generatedFileId: string | null;
  generatedFilename?: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export const SCHEDULED_JOB_TYPE_CATALOG = [
  {
    key: 'alert_digest',
    label: 'Uyarı Özeti (Bildirim + Opsiyonel Webhook/SMTP)',
    description: 'Kritik stok, yaklaşan SKT, geciken kalibrasyon ve kriyo kontrol uyarılarını özetler.',
  },
  {
    key: 'qms_summary_report',
    label: 'QMS Özet Raporu (Türkçe PDF)',
    description: 'Açık kalite olayları ve CAPA durumlarını Türkçe UTF-8 PDF olarak arşivler.',
  },
  {
    key: 'inventory_expiry_report',
    label: 'Envanter & SKT Raporu (Türkçe PDF)',
    description: 'Kritik seviye stok kalemleri ve yaklaşan/geçmiş SKT lotlarını PDF olarak üretir.',
  },
  {
    key: 'calibration_due_report',
    label: 'Kalibrasyon Takip Raporu (Türkçe PDF)',
    description: 'Kalibrasyonu geciken ve yaklaşan cihazların özet PDF raporunu oluşturur.',
  },
] as const;

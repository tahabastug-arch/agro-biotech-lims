export const WEBHOOK_EVENT_CATALOG = [
  { key: 'inventory.low_stock', label: 'Kritik Stok Uyarısı' },
  { key: 'equipment.calibration_due', label: 'Kalibrasyon Süresi Uyarısı' },
  { key: 'quality.capa_due', label: 'CAPA Termin Uyarısı' },
  { key: 'worklist.completed', label: 'Çalışma Listesi Tamamlandı' },
  { key: 'media_batch.created', label: 'Besi Ortamı Partisi Oluşturuldu' },
  { key: 'report.scheduled', label: 'Zamanlanmış Rapor Üretildi' },
  { key: 'webhook.test', label: 'Test Olayı' },
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_CATALOG)[number]['key'];

export interface WebhookSubscriptionItem {
  id: string;
  labId: string;
  name: string;
  targetUrl: string;
  eventTypes: string[];
  isActive: boolean;
  hasSecret: boolean;
  lastTriggeredAt: string | null;
  lastStatusCode: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryItem {
  id: string;
  labId: string;
  subscriptionId: string;
  eventType: string;
  payload: Record<string, unknown>;
  attemptCount: number;
  status: 'queued' | 'delivered' | 'failed';
  httpStatus: number | null;
  responseExcerpt: string | null;
  errorMessage: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface LabSmtpSettingsItem {
  labId: string;
  enabled: boolean;
  host: string | null;
  port: number;
  secure: boolean;
  username: string | null;
  hasPassword: boolean;
  fromEmail: string | null;
  fromName: string | null;
  recipientEmails: string[];
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface SmtpMessagePayload {
  fromEmail: string;
  fromName?: string | null;
  to: string[];
  subject: string;
  text: string;
}

export interface SmtpConnectionConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string | null;
  password: string | null;
  timeoutMs?: number;
}

export interface SmtpSendResult {
  accepted: string[];
  messageId: string;
  serverResponse: string;
}

export interface SmtpTransport {
  sendMail(config: SmtpConnectionConfig, message: SmtpMessagePayload): Promise<SmtpSendResult>;
}

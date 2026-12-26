import type { LabRole } from '../labs/labs.types.js';

export type NotificationCategory =
  | 'inventory'
  | 'equipment'
  | 'plant_storage'
  | 'quality'
  | 'admin'
  | 'system';

export type NotificationSeverity = 'info' | 'warning' | 'critical';

export interface NotificationActor {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface UnifiedNotificationItem {
  id: string;
  source: 'user_notification' | 'quality_notification' | 'admin_notification' | 'live_alert';
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  moduleTab: string;
  dedupKey: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationCenterResponse {
  unreadCount: number;
  totalCount: number;
  countsByCategory: Record<NotificationCategory, number>;
  items: UnifiedNotificationItem[];
}

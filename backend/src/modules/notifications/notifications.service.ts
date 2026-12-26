import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { getAuthorizedEquipmentAlerts } from '../equipment/equipment.service.js';
import { getAuthorizedInventoryAlerts } from '../inventory/inventory.service.js';
import { listAuthorizedStorageAlerts } from '../plant-materials/plant-materials.service.js';
import type {
  NotificationActor,
  NotificationCategory,
  NotificationCenterResponse,
  NotificationSeverity,
  UnifiedNotificationItem,
} from './notifications.types.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function moduleTabForCategory(category: NotificationCategory): string {
  switch (category) {
    case 'inventory': return 'inventory';
    case 'equipment': return 'equipment';
    case 'plant_storage': return 'plant_materials';
    case 'quality': return 'quality';
    case 'admin': return 'admin';
    default: return 'ops';
  }
}

interface UserNotifRow {
  id: string;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string;
  entity_type: string | null;
  entity_id: string | null;
  dedup_key: string | null;
  read_at: string | null;
  dismissed_at: string | null;
  created_at: string;
}

interface QualityNotifRow {
  id: string;
  notification_type: string;
  title: string;
  message: string;
  entity_type: string | null;
  entity_id: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

interface AdminNotifRow {
  id: string;
  notification_type: string;
  title: string;
  message: string;
  entity_type: string | null;
  entity_id: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export async function getUnifiedNotificationCenter(
  pool: DbPool,
  actor: NotificationActor,
  options?: {
    category?: NotificationCategory;
    unreadOnly?: boolean;
    limit?: number;
  }
): Promise<NotificationCenterResponse> {
  const [inventoryAlerts, equipmentAlerts, plantStorageAlerts, dbNotifications] = await Promise.all([
    getAuthorizedInventoryAlerts(pool, {
      sessionTokenHash: actor.sessionTokenHash,
      userId: actor.userId,
      labId: actor.labId,
    }).catch(() => null),
    getAuthorizedEquipmentAlerts(pool, {
      sessionTokenHash: actor.sessionTokenHash,
      userId: actor.userId,
      labId: actor.labId,
    }).catch(() => null),
    listAuthorizedStorageAlerts(pool, {
      sessionTokenHash: actor.sessionTokenHash,
      userId: actor.userId,
      labId: actor.labId,
      role: actor.role,
    }).catch(() => []),
    withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        const userRes = await client.query<UserNotifRow>(
          `SELECT id, category, severity, title, message, entity_type, entity_id,
                  dedup_key, read_at::text, dismissed_at::text, created_at::text
           FROM public.user_notifications
           WHERE lab_id = $1 AND user_id = $2
           ORDER BY created_at DESC
           LIMIT 200`,
          [actor.labId, actor.userId]
        );
        const qualityRes = await client
          .query<QualityNotifRow>(
            `SELECT id, notification_type, title, message, entity_type, entity_id::text,
                    is_read, read_at::text, created_at::text
             FROM public.quality_notifications
             WHERE lab_id = $1 AND recipient_user_id = $2
             ORDER BY created_at DESC
             LIMIT 100`,
            [actor.labId, actor.userId]
          )
          .catch(() => ({ rows: [] as QualityNotifRow[] }));
        const adminRes = await client
          .query<AdminNotifRow>(
            `SELECT id, notification_type, title, message, entity_type, entity_id::text,
                    is_read, read_at::text, created_at::text
             FROM public.admin_notifications
             WHERE (lab_id = $1 OR lab_id IS NULL) AND recipient_user_id = $2
             ORDER BY created_at DESC
             LIMIT 100`,
            [actor.labId, actor.userId]
          )
          .catch(() => ({ rows: [] as AdminNotifRow[] }));
        return {
          userRows: userRes.rows,
          qualityRows: qualityRes.rows,
          adminRows: adminRes.rows,
        };
      }
    ),
  ]);

  // Track user_notifications by dedup_key so synthesized live alerts honor read/dismissed state
  const userStateByDedupKey = new Map<string, UserNotifRow>();
  for (const row of dbNotifications.userRows) {
    if (row.dedup_key) {
      userStateByDedupKey.set(row.dedup_key, row);
    }
  }

  const allItems: UnifiedNotificationItem[] = [];
  const emittedDedupKeys = new Set<string>();
  const nowIso = new Date().toISOString();

  const pushLiveAlert = (alert: {
    dedupKey: string;
    category: NotificationCategory;
    severity: NotificationSeverity;
    title: string;
    message: string;
    entityType: string;
    entityId: string;
    createdAt?: string;
  }) => {
    if (emittedDedupKeys.has(alert.dedupKey)) return;
    emittedDedupKeys.add(alert.dedupKey);
    const saved = userStateByDedupKey.get(alert.dedupKey);
    if (saved?.dismissed_at) return;
    allItems.push({
      id: saved ? saved.id : `alert:${alert.dedupKey}`,
      source: saved ? 'user_notification' : 'live_alert',
      category: alert.category,
      severity: alert.severity,
      title: alert.title,
      message: alert.message,
      entityType: alert.entityType,
      entityId: alert.entityId,
      moduleTab: moduleTabForCategory(alert.category),
      dedupKey: alert.dedupKey,
      isRead: Boolean(saved?.read_at),
      readAt: saved?.read_at ?? null,
      createdAt: saved?.created_at ?? alert.createdAt ?? nowIso,
    });
  };

  // 1. Inventory Alerts
  if (inventoryAlerts) {
    for (const item of inventoryAlerts.criticalItems) {
      pushLiveAlert({
        dedupKey: `inventory:critical:${item.id}`,
        category: 'inventory',
        severity: 'critical',
        title: `Kritik Stok: ${item.name} (${item.itemCode})`,
        message: `Mevcut stok ${item.totalCurrentQuantity} ${item.baseUnit}, kritik eşik ${item.criticalStockLevel} ${item.baseUnit} seviyesinin altında.`,
        entityType: 'inventory_item',
        entityId: item.id,
        createdAt: item.updatedAt,
      });
    }
    for (const lot of inventoryAlerts.expiredLots) {
      pushLiveAlert({
        dedupKey: `inventory:expired:${lot.id}`,
        category: 'inventory',
        severity: 'critical',
        title: `SKT Geçmiş Lot: ${lot.lotNumber}`,
        message: `${lot.itemName} lotunun son kullanma tarihi (${lot.expirationDate ?? 'belirsiz'}) geçmiştir.`,
        entityType: 'inventory_lot',
        entityId: lot.inventoryItemId,
        createdAt: lot.updatedAt,
      });
    }
    for (const lot of inventoryAlerts.expiringSoonLots) {
      pushLiveAlert({
        dedupKey: `inventory:expiring:${lot.id}`,
        category: 'inventory',
        severity: 'warning',
        title: `SKT Yaklaşan Lot: ${lot.lotNumber}`,
        message: `${lot.itemName} lotunun son kullanma tarihi yaklaşıyor (${lot.expirationDate ?? ''}).`,
        entityType: 'inventory_lot',
        entityId: lot.inventoryItemId,
        createdAt: lot.updatedAt,
      });
    }
  }

  // 2. Equipment Alerts
  if (equipmentAlerts) {
    for (const eq of equipmentAlerts.expiredOrFailedCalibration) {
      pushLiveAlert({
        dedupKey: `equipment:cal_expired:${eq.id}`,
        category: 'equipment',
        severity: 'critical',
        title: `Kalibrasyon Geçersiz/Süresi Dolmuş: ${eq.name} (${eq.equipmentCode})`,
        message: `Cihazın kalibrasyon durumu "${eq.calibrationStatus}". Kullanım öncesi yeniden kalibrasyon gereklidir.`,
        entityType: 'equipment',
        entityId: eq.id,
        createdAt: eq.updatedAt,
      });
    }
    for (const eq of equipmentAlerts.overdueMaintenance) {
      pushLiveAlert({
        dedupKey: `equipment:maint_overdue:${eq.id}`,
        category: 'equipment',
        severity: 'critical',
        title: `Gecikmiş Bakım: ${eq.name} (${eq.equipmentCode})`,
        message: `Periyodik bakım tarihi geçmiş (${eq.nextMaintenanceDate ?? 'belirsiz'}).`,
        entityType: 'equipment',
        entityId: eq.id,
        createdAt: eq.updatedAt,
      });
    }
    for (const eq of equipmentAlerts.expiringCalibration) {
      pushLiveAlert({
        dedupKey: `equipment:cal_expiring:${eq.id}`,
        category: 'equipment',
        severity: 'warning',
        title: `Kalibrasyon Yaklaşıyor: ${eq.name} (${eq.equipmentCode})`,
        message: `Kalibrasyon geçerlilik süresi dolmak üzere.`,
        entityType: 'equipment',
        entityId: eq.id,
        createdAt: eq.updatedAt,
      });
    }
    for (const eq of equipmentAlerts.upcomingMaintenance) {
      pushLiveAlert({
        dedupKey: `equipment:maint_soon:${eq.id}`,
        category: 'equipment',
        severity: 'warning',
        title: `Yaklaşan Bakım: ${eq.name} (${eq.equipmentCode})`,
        message: `Planlı bakım tarihi yaklaşıyor (${eq.nextMaintenanceDate ?? ''}).`,
        entityType: 'equipment',
        entityId: eq.id,
        createdAt: eq.updatedAt,
      });
    }
  }

  // 3. Plant Material Storage Alerts
  for (const sa of plantStorageAlerts) {
    const isOverdue = sa.alertSeverity === 'overdue';
    pushLiveAlert({
      dedupKey: `plant_storage:${sa.alertSeverity}:${sa.storageRecordId}`,
      category: 'plant_storage',
      severity: isOverdue ? 'critical' : 'warning',
      title: `${isOverdue ? 'Gecikmiş Depolama Kontrolü' : 'Yaklaşan Depolama Kontrolü'}: ${sa.materialName} (${sa.materialCode})`,
      message: `${sa.storageLocationText ?? sa.storageType} depolama kontrol tarihi: ${sa.nextCheckDate}.`,
      entityType: 'plant_material',
      entityId: sa.materialId,
    });
  }

  // 4. Quality Notifications
  for (const qn of dbNotifications.qualityRows) {
    allItems.push({
      id: `quality:${qn.id}`,
      source: 'quality_notification',
      category: 'quality',
      severity: qn.notification_type.includes('overdue') || qn.notification_type.includes('critical') ? 'critical' : 'warning',
      title: qn.title,
      message: qn.message,
      entityType: qn.entity_type,
      entityId: qn.entity_id,
      moduleTab: 'quality',
      dedupKey: null,
      isRead: qn.is_read,
      readAt: qn.read_at,
      createdAt: qn.created_at,
    });
  }

  // 5. Admin Notifications
  for (const an of dbNotifications.adminRows) {
    allItems.push({
      id: `admin:${an.id}`,
      source: 'admin_notification',
      category: 'admin',
      severity: an.notification_type.includes('error') || an.notification_type.includes('fatal') ? 'critical' : 'info',
      title: an.title,
      message: an.message,
      entityType: an.entity_type,
      entityId: an.entity_id,
      moduleTab: 'admin',
      dedupKey: null,
      isRead: an.is_read,
      readAt: an.read_at,
      createdAt: an.created_at,
    });
  }

  // 6. Direct user_notifications not already merged with a live alert
  for (const un of dbNotifications.userRows) {
    if (un.dismissed_at) continue;
    if (un.dedup_key && emittedDedupKeys.has(un.dedup_key)) continue;
    allItems.push({
      id: un.id,
      source: 'user_notification',
      category: un.category,
      severity: un.severity,
      title: un.title,
      message: un.message,
      entityType: un.entity_type,
      entityId: un.entity_id,
      moduleTab: moduleTabForCategory(un.category),
      dedupKey: un.dedup_key,
      isRead: Boolean(un.read_at),
      readAt: un.read_at,
      createdAt: un.created_at,
    });
  }

  // Sort: unread first, then severity (critical > warning > info), then createdAt desc
  const severityRank: Record<NotificationSeverity, number> = { critical: 3, warning: 2, info: 1 };
  allItems.sort((a, b) => {
    if (a.isRead !== b.isRead) return a.isRead ? 1 : -1;
    const sevDiff = severityRank[b.severity] - severityRank[a.severity];
    if (sevDiff !== 0) return sevDiff;
    return b.createdAt.localeCompare(a.createdAt);
  });

  const countsByCategory: Record<NotificationCategory, number> = {
    inventory: 0,
    equipment: 0,
    plant_storage: 0,
    quality: 0,
    admin: 0,
    system: 0,
  };
  let unreadCount = 0;
  for (const item of allItems) {
    if (!item.isRead) {
      unreadCount += 1;
      countsByCategory[item.category] += 1;
    }
  }

  let filtered = allItems;
  if (options?.category) {
    filtered = filtered.filter((i) => i.category === options.category);
  }
  if (options?.unreadOnly) {
    filtered = filtered.filter((i) => !i.isRead);
  }
  const limit = Math.min(200, Math.max(1, options?.limit ?? 100));

  return {
    unreadCount,
    totalCount: filtered.length,
    countsByCategory,
    items: filtered.slice(0, limit),
  };
}

export async function markUnifiedNotificationRead(
  pool: DbPool,
  actor: NotificationActor,
  rawId: string
): Promise<{ ok: true }> {
  const id = decodeURIComponent(rawId).trim();
  if (!id) {
    throw new AppError(400, 'INVALID_NOTIFICATION_ID', 'Bildirim kimliği boş olamaz.');
  }

  if (id.startsWith('quality:')) {
    const qId = id.slice('quality:'.length);
    if (!UUID_RE.test(qId)) throw new AppError(400, 'INVALID_NOTIFICATION_ID', 'Geçersiz kalite bildirim kimliği.');
    await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await client.query(
          `UPDATE public.quality_notifications
           SET is_read = true, read_at = COALESCE(read_at, now())
           WHERE id = $1 AND lab_id = $2 AND recipient_user_id = $3`,
          [qId, actor.labId, actor.userId]
        );
      }
    );
    return { ok: true };
  }

  if (id.startsWith('admin:')) {
    const aId = id.slice('admin:'.length);
    if (!UUID_RE.test(aId)) throw new AppError(400, 'INVALID_NOTIFICATION_ID', 'Geçersiz yönetici bildirim kimliği.');
    await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await client.query(
          `UPDATE public.admin_notifications
           SET is_read = true, read_at = COALESCE(read_at, now())
           WHERE id = $1 AND recipient_user_id = $2`,
          [aId, actor.userId]
        );
      }
    );
    return { ok: true };
  }

  if (id.startsWith('alert:')) {
    const dedupKey = id.slice('alert:'.length).slice(0, 200);
    const catPart = dedupKey.split(':')[0] ?? 'system';
    const category: NotificationCategory = (
      ['inventory', 'equipment', 'plant_storage', 'quality', 'admin', 'system'] as const
    ).includes(catPart as NotificationCategory)
      ? (catPart as NotificationCategory)
      : 'system';

    await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await client.query(
          `INSERT INTO public.user_notifications (
             lab_id, user_id, category, severity, title, message, dedup_key, read_at
           ) VALUES ($1, $2, $3, 'info', 'Uyarı okundu olarak işaretlendi', 'Kullanıcı tarafından okundu olarak işaretlendi.', $4, now())
           ON CONFLICT (lab_id, user_id, dedup_key) WHERE dedup_key IS NOT NULL
           DO UPDATE SET read_at = COALESCE(public.user_notifications.read_at, now())`,
          [actor.labId, actor.userId, category, dedupKey]
        );
      }
    );
    return { ok: true };
  }

  if (!UUID_RE.test(id)) {
    throw new AppError(400, 'INVALID_NOTIFICATION_ID', 'Geçersiz bildirim kimliği.');
  }

  await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const upd = await client.query(
        `UPDATE public.user_notifications
         SET read_at = COALESCE(read_at, now())
         WHERE id = $1 AND lab_id = $2 AND user_id = $3`,
        [id, actor.labId, actor.userId]
      );
      if ((upd.rowCount ?? 0) === 0) {
        throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Bildirim bulunamadı.');
      }
    }
  );
  return { ok: true };
}

export async function markAllUnifiedNotificationsRead(
  pool: DbPool,
  actor: NotificationActor,
  category?: NotificationCategory
): Promise<{ ok: true; markedCount: number }> {
  const current = await getUnifiedNotificationCenter(pool, actor, {
    category,
    unreadOnly: true,
    limit: 200,
  });

  await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      if (!category) {
        await client.query(
          `UPDATE public.user_notifications
           SET read_at = now()
           WHERE lab_id = $1 AND user_id = $2 AND read_at IS NULL`,
          [actor.labId, actor.userId]
        );
        await client
          .query(
            `UPDATE public.quality_notifications
             SET is_read = true, read_at = now()
             WHERE lab_id = $1 AND recipient_user_id = $2 AND is_read = false`,
            [actor.labId, actor.userId]
          )
          .catch(() => undefined);
        await client
          .query(
            `UPDATE public.admin_notifications
             SET is_read = true, read_at = now()
             WHERE (lab_id = $1 OR lab_id IS NULL) AND recipient_user_id = $2 AND is_read = false`,
            [actor.labId, actor.userId]
          )
          .catch(() => undefined);
      } else {
        await client.query(
          `UPDATE public.user_notifications
           SET read_at = now()
           WHERE lab_id = $1 AND user_id = $2 AND category = $3 AND read_at IS NULL`,
          [actor.labId, actor.userId, category]
        );
        if (category === 'quality') {
          await client
            .query(
              `UPDATE public.quality_notifications
               SET is_read = true, read_at = now()
               WHERE lab_id = $1 AND recipient_user_id = $2 AND is_read = false`,
              [actor.labId, actor.userId]
            )
            .catch(() => undefined);
        } else if (category === 'admin') {
          await client
            .query(
              `UPDATE public.admin_notifications
               SET is_read = true, read_at = now()
               WHERE (lab_id = $1 OR lab_id IS NULL) AND recipient_user_id = $2 AND is_read = false`,
              [actor.labId, actor.userId]
            )
            .catch(() => undefined);
        }
      }

      // Persist read markers for any unread live alerts
      for (const item of current.items) {
        if (item.source === 'live_alert' && item.dedupKey) {
          await client.query(
            `INSERT INTO public.user_notifications (
               lab_id, user_id, category, severity, title, message,
               entity_type, entity_id, dedup_key, read_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
             ON CONFLICT (lab_id, user_id, dedup_key) WHERE dedup_key IS NOT NULL
             DO UPDATE SET read_at = COALESCE(public.user_notifications.read_at, now())`,
            [
              actor.labId,
              actor.userId,
              item.category,
              item.severity,
              item.title.slice(0, 240),
              item.message.slice(0, 2000),
              item.entityType,
              item.entityId,
              item.dedupKey,
            ]
          );
        }
      }
    }
  );

  return { ok: true, markedCount: current.items.length };
}

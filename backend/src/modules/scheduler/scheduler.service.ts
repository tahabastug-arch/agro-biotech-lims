import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import {
  enqueueLabWebhookEvent,
  sendLabEmailIfEnabled,
} from '../integrations/integrations.service.js';
import { getStorageAdapter } from '../ops/storage.adapter.js';
import {
  buildStructuredReportPdf,
  type PdfTableRow,
  type StructuredPdfSection,
} from '../pdf/pdf-document.js';
import {
  DEFAULT_LOCALE,
  formatPdfDate,
  parseLocaleValue,
  type SupportedLocale,
} from '../shared/locale.js';
import type {
  ScheduledJobItem,
  ScheduledJobRunItem,
  ScheduledJobType,
  ScheduleIntervalUnit,
} from './scheduler.types.js';

interface LabMetricsSnapshot {
  lab: {
    id: string;
    code: string;
    name: string;
    department: string;
  };
  lowStockItems: Array<{
    id: string;
    itemCode: string;
    name: string;
    baseUnit: string;
    criticalStockLevel: number;
    currentQuantity: number;
  }>;
  expiringLots: Array<{
    id: string;
    lotNumber: string;
    itemCode: string;
    itemName: string;
    currentQuantity: number;
    unit: string;
    expirationDate: string;
    isExpired: boolean;
  }>;
  calibrationDue: Array<{
    id: string;
    equipmentCode: string;
    name: string;
    category: string;
    status: string;
    nextCalibrationDate: string | null;
    lastResult: string | null;
    isOverdue: boolean;
  }>;
  cryoAlerts: Array<{
    id: string;
    materialCode: string;
    materialName: string;
    storageType: string;
    nextCheckDate: string;
    isOverdue: boolean;
  }>;
  openQualityEvents: Array<{
    id: string;
    eventCode: string;
    title: string;
    eventType: string;
    severity: string;
    status: string;
    createdAt: string;
  }>;
  openCapas: Array<{
    id: string;
    capaCode: string;
    title: string;
    actionType: string;
    status: string;
    targetDueDate: string;
    isOverdue: boolean;
  }>;
}

const MANAGE_ROLES = new Set(['lab_admin', 'principal_investigator', 'quality_manager']);

function assertCanManageScheduler(actor: AdminActor): void {
  if (!MANAGE_ROLES.has(actor.role)) {
    throw new AppError(
      403,
      'FORBIDDEN_SCHEDULER_MANAGE',
      'Zamanlanmış görevleri yalnızca laboratuvar yöneticisi, PI veya kalite yöneticisi yönetebilir.'
    );
  }
}

export function computeNextRunAt(
  params: {
    intervalUnit: ScheduleIntervalUnit;
    intervalValue: number;
    runHourUtc: number;
    runDayOfWeek?: number | null;
  },
  fromDate = new Date()
): Date {
  const interval = Math.max(1, Math.floor(params.intervalValue));
  const hour = Math.max(0, Math.min(23, Math.floor(params.runHourUtc)));
  const next = new Date(fromDate.getTime());

  if (params.intervalUnit === 'hourly') {
    next.setUTCMinutes(0, 0, 0);
    next.setUTCHours(next.getUTCHours() + interval);
    return next;
  }

  if (params.intervalUnit === 'daily') {
    next.setUTCHours(hour, 0, 0, 0);
    if (next.getTime() <= fromDate.getTime()) {
      next.setUTCDate(next.getUTCDate() + interval);
    }
    return next;
  }

  if (params.intervalUnit === 'weekly') {
    const targetDow =
      typeof params.runDayOfWeek === 'number' && params.runDayOfWeek >= 0 && params.runDayOfWeek <= 6
        ? params.runDayOfWeek
        : 1; // Monday default
    next.setUTCHours(hour, 0, 0, 0);
    const currentDow = next.getUTCDay();
    let deltaDays = (targetDow - currentDow + 7) % 7;
    if (deltaDays === 0 && next.getTime() <= fromDate.getTime()) {
      deltaDays = 7 * interval;
    } else if (interval > 1 && deltaDays > 0) {
      deltaDays += 7 * (interval - 1);
    }
    next.setUTCDate(next.getUTCDate() + deltaDays);
    return next;
  }

  // monthly
  next.setUTCDate(1);
  next.setUTCHours(hour, 0, 0, 0);
  if (next.getTime() <= fromDate.getTime()) {
    next.setUTCMonth(next.getUTCMonth() + interval);
  }
  return next;
}

// ============================================================================
// CRUD Operations
// ============================================================================

export async function listAuthorizedScheduledJobs(
  pool: DbPool,
  actor: AdminActor
): Promise<ScheduledJobItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<ScheduledJobItem>(
        `SELECT
           id,
           lab_id AS "labId",
           code,
           name,
           job_type AS "jobType",
           interval_unit AS "intervalUnit",
           interval_value AS "intervalValue",
           run_hour_utc AS "runHourUtc",
           run_day_of_week AS "runDayOfWeek",
           config,
           is_active AS "isActive",
           last_run_at::text AS "lastRunAt",
           next_run_at::text AS "nextRunAt",
           last_status AS "lastStatus",
           last_error AS "lastError",
           created_by AS "createdBy",
           created_at::text AS "createdAt",
           updated_at::text AS "updatedAt"
         FROM public.scheduled_jobs
         WHERE lab_id = $1
         ORDER BY created_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedScheduledJob(
  pool: DbPool,
  actor: AdminActor,
  input: {
    code: string;
    name: string;
    jobType: ScheduledJobType;
    intervalUnit: ScheduleIntervalUnit;
    intervalValue?: number | undefined;
    runHourUtc?: number | undefined;
    runDayOfWeek?: number | null | undefined;
    config?: Record<string, unknown> | undefined;
    isActive?: boolean | undefined;
  }
): Promise<ScheduledJobItem> {
  assertCanManageScheduler(actor);

  const intervalValue = input.intervalValue ?? 1;
  const runHourUtc = input.runHourUtc ?? 8;
  const runDayOfWeek = input.runDayOfWeek ?? null;
  const isActive = input.isActive === true;
  const nextRunAt = isActive
    ? computeNextRunAt({
        intervalUnit: input.intervalUnit,
        intervalValue,
        runHourUtc,
        runDayOfWeek,
      }).toISOString()
    : null;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      try {
        const res = await client.query<ScheduledJobItem>(
          `INSERT INTO public.scheduled_jobs (
             lab_id, code, name, job_type, interval_unit, interval_value,
             run_hour_utc, run_day_of_week, config, is_active, next_run_at, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::timestamptz, $12)
           RETURNING
             id, lab_id AS "labId", code, name, job_type AS "jobType",
             interval_unit AS "intervalUnit", interval_value AS "intervalValue",
             run_hour_utc AS "runHourUtc", run_day_of_week AS "runDayOfWeek",
             config, is_active AS "isActive", last_run_at::text AS "lastRunAt",
             next_run_at::text AS "nextRunAt", last_status AS "lastStatus",
             last_error AS "lastError", created_by AS "createdBy",
             created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
          [
            actor.labId,
            input.code.trim(),
            input.name.trim(),
            input.jobType,
            input.intervalUnit,
            intervalValue,
            runHourUtc,
            runDayOfWeek,
            JSON.stringify(input.config ?? {}),
            isActive,
            nextRunAt,
            actor.userId,
          ]
        );

        const job = res.rows[0]!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'scheduler.job.created',
          entityType: 'scheduled_job',
          entityId: job.id,
          ipAddress: actor.ipAddress,
          metadata: { code: job.code, jobType: job.jobType, isActive: job.isActive },
        });
        return job;
      } catch (err) {
        if ((err as { code?: string })?.code === '23505') {
          throw new AppError(409, 'DUPLICATE_SCHEDULED_JOB_CODE', 'Bu görev kodu laboratuvarda zaten tanımlı.');
        }
        throw err;
      }
    }
  );
}

export async function updateAuthorizedScheduledJob(
  pool: DbPool,
  actor: AdminActor,
  jobId: string,
  input: {
    name?: string | undefined;
    intervalUnit?: ScheduleIntervalUnit | undefined;
    intervalValue?: number | undefined;
    runHourUtc?: number | undefined;
    runDayOfWeek?: number | null | undefined;
    config?: Record<string, unknown> | undefined;
    isActive?: boolean | undefined;
  }
): Promise<ScheduledJobItem> {
  assertCanManageScheduler(actor);

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const prevRes = await client.query<{
        interval_unit: ScheduleIntervalUnit;
        interval_value: number;
        run_hour_utc: number;
        run_day_of_week: number | null;
        is_active: boolean;
      }>(
        `SELECT interval_unit, interval_value, run_hour_utc, run_day_of_week, is_active
         FROM public.scheduled_jobs
         WHERE id = $1 AND lab_id = $2`,
        [jobId, actor.labId]
      );
      const prev = prevRes.rows[0];
      if (!prev) {
        throw new AppError(404, 'SCHEDULED_JOB_NOT_FOUND', 'Zamanlanmış görev bulunamadı.');
      }

      const nextIntervalUnit = input.intervalUnit ?? prev.interval_unit;
      const nextIntervalValue = input.intervalValue ?? prev.interval_value;
      const nextRunHourUtc = input.runHourUtc ?? prev.run_hour_utc;
      const nextRunDayOfWeek =
        input.runDayOfWeek !== undefined ? input.runDayOfWeek : prev.run_day_of_week;
      const nextIsActive = input.isActive !== undefined ? input.isActive : prev.is_active;

      const computedNextRunAt = nextIsActive
        ? computeNextRunAt({
            intervalUnit: nextIntervalUnit,
            intervalValue: nextIntervalValue,
            runHourUtc: nextRunHourUtc,
            runDayOfWeek: nextRunDayOfWeek,
          }).toISOString()
        : null;

      const sets: string[] = [
        `interval_unit = $3`,
        `interval_value = $4`,
        `run_hour_utc = $5`,
        `run_day_of_week = $6`,
        `is_active = $7`,
        `next_run_at = $8::timestamptz`,
      ];
      const params: unknown[] = [
        jobId,
        actor.labId,
        nextIntervalUnit,
        nextIntervalValue,
        nextRunHourUtc,
        nextRunDayOfWeek,
        nextIsActive,
        computedNextRunAt,
      ];

      if (input.name !== undefined) {
        params.push(input.name.trim());
        sets.push(`name = $${params.length}`);
      }
      if (input.config !== undefined) {
        params.push(JSON.stringify(input.config));
        sets.push(`config = $${params.length}::jsonb`);
      }

      const res = await client.query<ScheduledJobItem>(
        `UPDATE public.scheduled_jobs
         SET ${sets.join(', ')}
         WHERE id = $1 AND lab_id = $2
         RETURNING
           id, lab_id AS "labId", code, name, job_type AS "jobType",
           interval_unit AS "intervalUnit", interval_value AS "intervalValue",
           run_hour_utc AS "runHourUtc", run_day_of_week AS "runDayOfWeek",
           config, is_active AS "isActive", last_run_at::text AS "lastRunAt",
           next_run_at::text AS "nextRunAt", last_status AS "lastStatus",
           last_error AS "lastError", created_by AS "createdBy",
           created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
        params
      );
      const job = res.rows[0]!;

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'scheduler.job.updated',
        entityType: 'scheduled_job',
        entityId: job.id,
        ipAddress: actor.ipAddress,
        metadata: { code: job.code, isActive: job.isActive, nextRunAt: job.nextRunAt },
      });

      return job;
    }
  );
}

export async function listAuthorizedScheduledJobRuns(
  pool: DbPool,
  actor: AdminActor,
  jobId: string
): Promise<ScheduledJobRunItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const checkRes = await client.query<{ id: string }>(
        `SELECT id FROM public.scheduled_jobs WHERE id = $1 AND lab_id = $2`,
        [jobId, actor.labId]
      );
      if (checkRes.rowCount === 0) {
        throw new AppError(404, 'SCHEDULED_JOB_NOT_FOUND', 'Zamanlanmış görev bulunamadı.');
      }

      const res = await client.query<ScheduledJobRunItem>(
        `SELECT
           r.id,
           r.lab_id AS "labId",
           r.scheduled_job_id AS "scheduledJobId",
           r.status,
           r.summary,
           r.generated_file_id AS "generatedFileId",
           sf.original_filename AS "generatedFilename",
           r.error_message AS "errorMessage",
           r.started_at::text AS "startedAt",
           r.finished_at::text AS "finishedAt"
         FROM public.scheduled_job_runs r
         LEFT JOIN public.stored_files sf
           ON sf.id = r.generated_file_id AND sf.lab_id = r.lab_id
         WHERE r.lab_id = $1 AND r.scheduled_job_id = $2
         ORDER BY r.started_at DESC
         LIMIT 50`,
        [actor.labId, jobId]
      );
      return res.rows;
    }
  );
}

// ============================================================================
// Execution Engine (Alert Digest & Turkish UTF-8 PDF Reports -> stored_files)
// ============================================================================

export function buildScheduledPdfReport(
  jobType: Exclude<ScheduledJobType, 'alert_digest'>,
  jobCode: string,
  jobName: string,
  metrics: LabMetricsSnapshot,
  locale: SupportedLocale = DEFAULT_LOCALE
): { filename: string; buffer: Buffer; summary: Record<string, unknown> } {
  const isEn = locale === 'en';
  const dateStamp = new Date().toISOString().slice(0, 10);
  const displayDate = formatPdfDate(dateStamp, locale);
  const generatedAt = new Date().toISOString();
  const lab = metrics.lab;
  const generatedByLabel = isEn
    ? 'Agro-Biotech LIMS Scheduler'
    : 'Agro-Biotech LIMS Zamanlayıcı';

  if (jobType === 'qms_summary_report') {
    const eventRows: PdfTableRow[] =
      metrics.openQualityEvents.length > 0
        ? metrics.openQualityEvents.map((e) => ({
            cells: [e.eventCode, e.title, e.eventType, e.severity.toUpperCase(), e.status],
          }))
        : [
            {
              cells: [
                '—',
                isEn ? 'No open quality events' : 'Açık kalite olayı bulunmuyor',
                '—',
                '—',
                isEn ? 'PASS' : 'UYGUN',
              ],
            },
          ];

    const capaRows: PdfTableRow[] =
      metrics.openCapas.length > 0
        ? metrics.openCapas.map((c) => ({
            cells: [
              c.capaCode,
              c.title,
              c.actionType,
              formatPdfDate(c.targetDueDate, locale),
              c.isOverdue ? (isEn ? 'OVERDUE' : 'GECİKMİŞ') : c.status,
            ],
            badgeColumnIndex: 4,
            badgeTone: c.isOverdue ? 'fail' : 'neutral',
          }))
        : [
            {
              cells: [
                '—',
                isEn ? 'No open CAPA actions' : 'Açık CAPA aksiyonu bulunmuyor',
                '—',
                '—',
                isEn ? 'OK' : 'TAMAM',
              ],
            },
          ];

    const sections: StructuredPdfSection[] = [
      {
        title: isEn
          ? 'Quality Management (QMS) Summary Metrics'
          : 'Kalite Yönetimi (QMS) Özet Metrikleri',
        keyValues: [
          {
            label: isEn ? 'Open Quality Events' : 'Açık Kalite Olayı Sayısı',
            value: String(metrics.openQualityEvents.length),
          },
          {
            label: isEn ? 'Open CAPA Actions' : 'Açık CAPA Aksiyonu Sayısı',
            value: String(metrics.openCapas.length),
          },
          {
            label: isEn ? 'Overdue CAPAs' : 'Termin Süresi Geçen CAPA',
            value: String(metrics.openCapas.filter((c) => c.isOverdue).length),
          },
        ],
      },
      {
        title: isEn ? 'Open Quality Events' : 'Açık Kalite Olayları',
        table: {
          columns: [
            { header: isEn ? 'Event Code' : 'Olay Kodu', width: 16 },
            { header: isEn ? 'Title' : 'Başlık', width: 38 },
            { header: isEn ? 'Type' : 'Tür', width: 16 },
            { header: isEn ? 'Severity' : 'Şiddet', width: 14 },
            { header: isEn ? 'Status' : 'Durum', width: 16 },
          ],
          rows: eventRows,
        },
      },
      {
        title: isEn ? 'Open & Overdue CAPA Actions' : 'Açık ve Geciken CAPA Aksiyonları',
        table: {
          columns: [
            { header: isEn ? 'CAPA Code' : 'CAPA Kodu', width: 16 },
            { header: isEn ? 'Title' : 'Başlık', width: 38 },
            { header: isEn ? 'Type' : 'Tür', width: 14 },
            { header: isEn ? 'Target Date' : 'Hedef Tarih', width: 16 },
            { header: isEn ? 'Status' : 'Durum', width: 16, align: 'center' },
          ],
          rows: capaRows,
        },
      },
    ];

    const pdf = buildStructuredReportPdf({
      title: isEn ? `QMS Summary Report — ${jobName}` : `QMS Özet Raporu — ${jobName}`,
      subtitle: `${lab.name} (${lab.code})`,
      documentCode: `${jobCode}-${dateStamp}`,
      labName: lab.name,
      labCode: lab.code,
      labDepartment: lab.department,
      generatedAt,
      generatedBy: generatedByLabel,
      verificationPayload: `AGROLIMS:SCHEDULED:${lab.code}:${jobCode}:${dateStamp}`,
      contentHashSource: {
        jobType,
        jobCode,
        labCode: lab.code,
        openQualityEvents: metrics.openQualityEvents,
        openCapas: metrics.openCapas,
      },
      locale,
      metadata: [
        { label: isEn ? 'Job Code' : 'Görev Kodu', value: jobCode },
        { label: isEn ? 'Report Date' : 'Rapor Tarihi', value: displayDate },
      ],
      sections,
    });

    return {
      filename: `${isEn ? 'qms-summary-report' : 'qms-ozet-raporu'}-${lab.code.toLowerCase()}-${dateStamp}.pdf`,
      buffer: pdf.buffer,
      summary: {
        reportType: 'qms_summary_report',
        locale,
        openQualityEventsCount: metrics.openQualityEvents.length,
        openCapasCount: metrics.openCapas.length,
        overdueCapasCount: metrics.openCapas.filter((c) => c.isOverdue).length,
        contentSha256: pdf.contentSha256,
      },
    };
  }

  if (jobType === 'inventory_expiry_report') {
    const lowStockRows: PdfTableRow[] =
      metrics.lowStockItems.length > 0
        ? metrics.lowStockItems.map((i) => ({
            cells: [
              i.itemCode,
              i.name,
              `${i.currentQuantity} ${i.baseUnit}`,
              `${i.criticalStockLevel} ${i.baseUnit}`,
              isEn ? 'CRITICAL' : 'KRİTİK',
            ],
            badgeColumnIndex: 4,
            badgeTone: 'fail',
          }))
        : [
            {
              cells: [
                '—',
                isEn
                  ? 'No stock items below critical threshold'
                  : 'Kritik seviye altında stok bulunmuyor',
                '—',
                '—',
                'NORMAL',
              ],
            },
          ];

    const expiryRows: PdfTableRow[] =
      metrics.expiringLots.length > 0
        ? metrics.expiringLots.map((l) => ({
            cells: [
              l.lotNumber,
              `${l.itemCode} — ${l.itemName}`,
              `${l.currentQuantity} ${l.unit}`,
              formatPdfDate(l.expirationDate, locale),
              l.isExpired
                ? isEn
                  ? 'EXPIRED'
                  : 'SKT GEÇMİŞ'
                : isEn
                  ? 'EXPIRING'
                  : 'YAKLAŞIYOR',
            ],
            badgeColumnIndex: 4,
            badgeTone: l.isExpired ? 'fail' : 'warn',
          }))
        : [
            {
              cells: [
                '—',
                isEn
                  ? 'No lots expiring within 30 days'
                  : '30 gün içinde SKT yaklaşan lot bulunmuyor',
                '—',
                '—',
                isEn ? 'PASS' : 'UYGUN',
              ],
            },
          ];

    const pdf = buildStructuredReportPdf({
      title: isEn
        ? `Inventory & Expiry Tracking Report — ${jobName}`
        : `Envanter ve SKT Takip Raporu — ${jobName}`,
      subtitle: `${lab.name} (${lab.code})`,
      documentCode: `${jobCode}-${dateStamp}`,
      labName: lab.name,
      labCode: lab.code,
      labDepartment: lab.department,
      generatedAt,
      generatedBy: generatedByLabel,
      verificationPayload: `AGROLIMS:SCHEDULED:${lab.code}:${jobCode}:${dateStamp}`,
      contentHashSource: {
        jobType,
        jobCode,
        labCode: lab.code,
        lowStockItems: metrics.lowStockItems,
        expiringLots: metrics.expiringLots,
      },
      locale,
      metadata: [
        {
          label: isEn ? 'Critical Stock Items' : 'Kritik Stok Kalemi',
          value: String(metrics.lowStockItems.length),
        },
        {
          label: isEn ? 'Expiring Lots Count' : 'SKT Uyarı Lot Sayısı',
          value: String(metrics.expiringLots.length),
        },
      ],
      sections: [
        {
          title: isEn ? 'Items Below Critical Stock Threshold' : 'Kritik Stok Seviyesindeki Kalemler',
          table: {
            columns: [
              { header: isEn ? 'Item Code' : 'Kalem Kodu', width: 18 },
              { header: isEn ? 'Material Name' : 'Malzeme Adı', width: 34 },
              { header: isEn ? 'Current Stock' : 'Mevcut Stok', width: 16 },
              { header: isEn ? 'Critical Level' : 'Kritik Eşik', width: 16 },
              { header: isEn ? 'Status' : 'Durum', width: 16, align: 'center' },
            ],
            rows: lowStockRows,
          },
        },
        {
          title: isEn
            ? 'Expired Lots or Lots Expiring Within 30 Days'
            : 'SKT Geçmiş veya 30 Gün İçinde Dolacak Lotlar',
          table: {
            columns: [
              { header: isEn ? 'Lot No' : 'Lot No', width: 18 },
              { header: isEn ? 'Material' : 'Malzeme', width: 34 },
              { header: isEn ? 'Remaining Qty' : 'Kalan Miktar', width: 16 },
              { header: isEn ? 'Expiry Date' : 'SKT', width: 16 },
              { header: isEn ? 'Status' : 'Durum', width: 16, align: 'center' },
            ],
            rows: expiryRows,
          },
        },
      ],
    });

    return {
      filename: `${isEn ? 'inventory-expiry-report' : 'envanter-skt-raporu'}-${lab.code.toLowerCase()}-${dateStamp}.pdf`,
      buffer: pdf.buffer,
      summary: {
        reportType: 'inventory_expiry_report',
        locale,
        lowStockCount: metrics.lowStockItems.length,
        expiringLotsCount: metrics.expiringLots.length,
        expiredLotsCount: metrics.expiringLots.filter((l) => l.isExpired).length,
        contentSha256: pdf.contentSha256,
      },
    };
  }

  // calibration_due_report
  const calRows: PdfTableRow[] =
    metrics.calibrationDue.length > 0
      ? metrics.calibrationDue.map((c) => ({
          cells: [
            c.equipmentCode,
            c.name,
            c.category,
            c.nextCalibrationDate
              ? formatPdfDate(c.nextCalibrationDate, locale)
              : isEn
                ? 'Not defined'
                : 'Tanımsız',
            c.isOverdue
              ? isEn
                ? 'OVERDUE'
                : 'GECİKMİŞ'
              : isEn
                ? 'DUE SOON'
                : 'YAKLAŞIYOR',
          ],
          badgeColumnIndex: 4,
          badgeTone: c.isOverdue ? 'fail' : 'warn',
        }))
      : [
          {
            cells: [
              '—',
              isEn
                ? 'No instruments with overdue or upcoming calibration'
                : 'Kalibrasyonu geciken/yaklaşan cihaz bulunmuyor',
              '—',
              '—',
              isEn ? 'PASS' : 'UYGUN',
            ],
          },
        ];

  const pdf = buildStructuredReportPdf({
    title: isEn
      ? `Instrument Calibration Due Report — ${jobName}`
      : `Cihaz Kalibrasyon Takip Raporu — ${jobName}`,
    subtitle: `${lab.name} (${lab.code})`,
    documentCode: `${jobCode}-${dateStamp}`,
    labName: lab.name,
    labCode: lab.code,
    labDepartment: lab.department,
    generatedAt,
    generatedBy: generatedByLabel,
    verificationPayload: `AGROLIMS:SCHEDULED:${lab.code}:${jobCode}:${dateStamp}`,
    contentHashSource: {
      jobType,
      jobCode,
      labCode: lab.code,
      calibrationDue: metrics.calibrationDue,
    },
    locale,
    metadata: [
      {
        label: isEn ? 'Total Calibration Alerts' : 'Toplam Kalibrasyon Uyarısı',
        value: String(metrics.calibrationDue.length),
      },
      {
        label: isEn ? 'Overdue Calibrations' : 'Gecikmiş Kalibrasyon',
        value: String(metrics.calibrationDue.filter((c) => c.isOverdue).length),
      },
    ],
    sections: [
      {
        title: isEn
          ? 'Instruments Overdue or Due for Calibration Within 30 Days'
          : 'Kalibrasyonu Geciken veya 30 Gün İçinde Gelen Cihazlar',
        table: {
          columns: [
            { header: isEn ? 'Equipment Code' : 'Cihaz Kodu', width: 18 },
            { header: isEn ? 'Equipment Name' : 'Cihaz Adı', width: 32 },
            { header: isEn ? 'Category' : 'Kategori', width: 18 },
            { header: isEn ? 'Next Calibration' : 'Sonraki Kalibrasyon', width: 16 },
            { header: isEn ? 'Status' : 'Durum', width: 16, align: 'center' },
          ],
          rows: calRows,
        },
      },
    ],
  });

  return {
    filename: `${isEn ? 'calibration-due-report' : 'kalibrasyon-raporu'}-${lab.code.toLowerCase()}-${dateStamp}.pdf`,
    buffer: pdf.buffer,
    summary: {
      reportType: 'calibration_due_report',
      locale,
      calibrationDueCount: metrics.calibrationDue.length,
      overdueCalibrationCount: metrics.calibrationDue.filter((c) => c.isOverdue).length,
      contentSha256: pdf.contentSha256,
    },
  };
}

async function executeScheduledJobCore(
  pool: DbPool,
  job: {
    id: string;
    runId: string;
    labId: string;
    code: string;
    name: string;
    jobType: ScheduledJobType;
    intervalUnit: ScheduleIntervalUnit;
    intervalValue: number;
    runHourUtc: number;
    runDayOfWeek: number | null;
    isActive: boolean;
    actorUserId: string;
    locale?: SupportedLocale;
  }
): Promise<{
  status: 'success' | 'failed';
  summary: Record<string, unknown>;
  generatedFileId: string | null;
  errorMessage: string | null;
}> {
  try {
    const metricsRes = await pool.query<{ metrics: LabMetricsSnapshot }>(
      `SELECT public.scheduler_collect_lab_metrics_for_worker($1) AS metrics`,
      [job.labId]
    );
    const metrics = metricsRes.rows[0]?.metrics;
    if (!metrics || !metrics.lab) {
      throw new Error('Laboratuvar verisi toplanamadı.');
    }

    let summary: Record<string, unknown> = {};
    let generatedFileId: string | null = null;

    if (job.jobType === 'alert_digest') {
      const lowStockCount = metrics.lowStockItems.length;
      const expiringCount = metrics.expiringLots.length;
      const calDueCount = metrics.calibrationDue.length;
      const cryoCount = metrics.cryoAlerts.length;
      const totalAlerts = lowStockCount + expiringCount + calDueCount + cryoCount;

      const severity =
        lowStockCount > 0 ||
        metrics.expiringLots.some((l) => l.isExpired) ||
        metrics.calibrationDue.some((c) => c.isOverdue)
          ? 'critical'
          : totalAlerts > 0
            ? 'warning'
            : 'info';

      const isEn = (job.locale ?? DEFAULT_LOCALE) === 'en';
      const title = isEn
        ? `Scheduled Alert Digest (${metrics.lab.code}): ${totalAlerts} active alerts`
        : `Periyodik Uyarı Özeti (${metrics.lab.code}): ${totalAlerts} aktif uyarı`;
      const message = isEn
        ? [
            `Critical stock: ${lowStockCount}`,
            `Expiring/expired lots: ${expiringCount}`,
            `Calibration alerts: ${calDueCount}`,
            `Cryo/storage checks: ${cryoCount}`,
          ].join(' · ')
        : [
            `Kritik stok: ${lowStockCount}`,
            `SKT yaklaşan/geçmiş lot: ${expiringCount}`,
            `Kalibrasyon uyarısı: ${calDueCount}`,
            `Kriyo/depolama kontrolü: ${cryoCount}`,
          ].join(' · ');

      const dedupKey = `scheduled_digest:${job.id}:${job.runId}`;
      const notifRes = await pool.query<{ cnt: number }>(
        `SELECT public.scheduler_insert_digest_notifications_for_worker($1, $2, $3, $4, $5, $6) AS cnt`,
        [job.labId, title, message, severity, dedupKey, job.id]
      );
      const notifiedUsersCount = notifRes.rows[0]?.cnt ?? 0;

      // Optional webhook dispatch (only if active subscriptions exist)
      const webhookQueuedCount = await enqueueLabWebhookEvent(pool, {
        labId: job.labId,
        actorUserId: job.actorUserId,
        eventType: 'report.scheduled',
        payload: {
          jobId: job.id,
          jobCode: job.code,
          jobType: job.jobType,
          totalAlerts,
          lowStockCount,
          expiringCount,
          calDueCount,
          cryoCount,
        },
      });

      // Optional SMTP email (strictly no-op if disabled)
      const emailRes = await sendLabEmailIfEnabled(pool, job.labId, {
        subject: `[Agro-Biotech LIMS] ${title}`,
        text: `${metrics.lab.name} (${metrics.lab.code}) — Zamanlanmış Uyarı Özeti\n\n${message}\nTarih: ${new Date().toISOString()}\n`,
      }).catch(() => ({ sent: false, acceptedCount: 0 }));

      summary = {
        totalAlerts,
        lowStockCount,
        expiringCount,
        calDueCount,
        cryoCount,
        notifiedUsersCount,
        webhookQueuedCount,
        emailSent: emailRes.sent,
      };
    } else {
      const report = buildScheduledPdfReport(
        job.jobType,
        job.code,
        job.name,
        metrics,
        job.locale ?? DEFAULT_LOCALE
      );
      const adapter = getStorageAdapter();
      const putRes = await adapter.putObject({ labId: job.labId, bytes: report.buffer });

      const saveRes = await pool.query<{ file_id: string }>(
        `SELECT public.scheduler_save_generated_report_for_worker($1, $2, $3, $4, $5, $6, $7, $8, $9) AS file_id`,
        [
          job.labId,
          job.actorUserId,
          job.id,
          report.filename,
          putRes.sizeBytes,
          putRes.sha256Checksum,
          putRes.provider,
          putRes.storageKey,
          `Zamanlanmış rapor (${job.code} - ${job.name})`,
        ]
      );
      generatedFileId = saveRes.rows[0]!.file_id;

      const webhookQueuedCount = await enqueueLabWebhookEvent(pool, {
        labId: job.labId,
        actorUserId: job.actorUserId,
        eventType: 'report.scheduled',
        payload: {
          jobId: job.id,
          jobCode: job.code,
          jobType: job.jobType,
          generatedFileId,
          filename: report.filename,
        },
      });

      summary = {
        ...report.summary,
        generatedFileId,
        filename: report.filename,
        sizeBytes: putRes.sizeBytes,
        webhookQueuedCount,
      };
    }

    const nextRunAt = job.isActive
      ? computeNextRunAt({
          intervalUnit: job.intervalUnit,
          intervalValue: job.intervalValue,
          runHourUtc: job.runHourUtc,
          runDayOfWeek: job.runDayOfWeek,
        }).toISOString()
      : null;

    await pool.query(
      `SELECT public.scheduler_complete_job_run_for_worker($1, $2, 'success', $3::jsonb, $4, NULL, $5::timestamptz)`,
      [job.id, job.runId, JSON.stringify(summary), generatedFileId, nextRunAt]
    );

    return { status: 'success', summary, generatedFileId, errorMessage: null };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const nextRunAt = job.isActive
      ? computeNextRunAt({
          intervalUnit: job.intervalUnit,
          intervalValue: job.intervalValue,
          runHourUtc: job.runHourUtc,
          runDayOfWeek: job.runDayOfWeek,
        }).toISOString()
      : null;

    await pool.query(
      `SELECT public.scheduler_complete_job_run_for_worker($1, $2, 'failed', '{}'::jsonb, NULL, $3, $4::timestamptz)`,
      [job.id, job.runId, errorMessage.slice(0, 1000), nextRunAt]
    );

    return { status: 'failed', summary: {}, generatedFileId: null, errorMessage };
  }
}

export async function runAuthorizedScheduledJobNow(
  pool: DbPool,
  actor: AdminActor,
  jobId: string,
  locale?: SupportedLocale
): Promise<{ job: ScheduledJobItem; run: ScheduledJobRunItem }> {
  assertCanManageScheduler(actor);

  const started = await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const jobRes = await client.query<ScheduledJobItem>(
        `SELECT
           id, lab_id AS "labId", code, name, job_type AS "jobType",
           interval_unit AS "intervalUnit", interval_value AS "intervalValue",
           run_hour_utc AS "runHourUtc", run_day_of_week AS "runDayOfWeek",
           config, is_active AS "isActive", last_run_at::text AS "lastRunAt",
           next_run_at::text AS "nextRunAt", last_status AS "lastStatus",
           last_error AS "lastError", created_by AS "createdBy",
           created_at::text AS "createdAt", updated_at::text AS "updatedAt"
         FROM public.scheduled_jobs
         WHERE id = $1 AND lab_id = $2`,
        [jobId, actor.labId]
      );
      const job = jobRes.rows[0];
      if (!job) {
        throw new AppError(404, 'SCHEDULED_JOB_NOT_FOUND', 'Zamanlanmış görev bulunamadı.');
      }

      const runRes = await client.query<{ id: string }>(
        `INSERT INTO public.scheduled_job_runs (
           lab_id, scheduled_job_id, status, summary
         ) VALUES ($1, $2, 'running', '{}'::jsonb)
         RETURNING id`,
        [actor.labId, job.id]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'scheduler.job.run_now',
        entityType: 'scheduled_job',
        entityId: job.id,
        ipAddress: actor.ipAddress,
        metadata: { code: job.code, jobType: job.jobType, runId: runRes.rows[0]!.id },
      });

      return { job, runId: runRes.rows[0]!.id };
    }
  );

  const resolvedLocale =
    locale ?? parseLocaleValue(started.job.config?.locale) ?? DEFAULT_LOCALE;
  await executeScheduledJobCore(pool, {
    id: started.job.id,
    runId: started.runId,
    labId: started.job.labId,
    code: started.job.code,
    name: started.job.name,
    jobType: started.job.jobType,
    intervalUnit: started.job.intervalUnit,
    intervalValue: started.job.intervalValue,
    runHourUtc: started.job.runHourUtc,
    runDayOfWeek: started.job.runDayOfWeek,
    isActive: started.job.isActive,
    actorUserId: actor.userId,
    locale: resolvedLocale,
  });

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const jobRes = await client.query<ScheduledJobItem>(
        `SELECT
           id, lab_id AS "labId", code, name, job_type AS "jobType",
           interval_unit AS "intervalUnit", interval_value AS "intervalValue",
           run_hour_utc AS "runHourUtc", run_day_of_week AS "runDayOfWeek",
           config, is_active AS "isActive", last_run_at::text AS "lastRunAt",
           next_run_at::text AS "nextRunAt", last_status AS "lastStatus",
           last_error AS "lastError", created_by AS "createdBy",
           created_at::text AS "createdAt", updated_at::text AS "updatedAt"
         FROM public.scheduled_jobs
         WHERE id = $1`,
        [jobId]
      );
      const runRes = await client.query<ScheduledJobRunItem>(
        `SELECT
           r.id, r.lab_id AS "labId", r.scheduled_job_id AS "scheduledJobId",
           r.status, r.summary, r.generated_file_id AS "generatedFileId",
           sf.original_filename AS "generatedFilename",
           r.error_message AS "errorMessage",
           r.started_at::text AS "startedAt", r.finished_at::text AS "finishedAt"
         FROM public.scheduled_job_runs r
         LEFT JOIN public.stored_files sf ON sf.id = r.generated_file_id AND sf.lab_id = r.lab_id
         WHERE r.id = $1`,
        [started.runId]
      );
      return { job: jobRes.rows[0]!, run: runRes.rows[0]! };
    }
  );
}

/**
 * Background worker tick: safely claims due active scheduled jobs using
 * `FOR UPDATE SKIP LOCKED` and executes them. Can be called directly in unit/integration tests.
 */
export async function processDueScheduledJobs(
  pool: DbPool,
  limit = 5
): Promise<{ claimedCount: number; completedCount: number; failedCount: number }> {
  const claimedRes = await pool.query<{
    job_id: string;
    run_id: string;
    lab_id: string;
    code: string;
    name: string;
    job_type: ScheduledJobType;
    interval_unit: ScheduleIntervalUnit;
    interval_value: number;
    run_hour_utc: number;
    run_day_of_week: number | null;
    config: Record<string, unknown>;
    created_by: string;
  }>(`SELECT * FROM public.scheduler_claim_due_jobs($1)`, [limit]);

  let completedCount = 0;
  let failedCount = 0;

  for (const row of claimedRes.rows) {
    const result = await executeScheduledJobCore(pool, {
      id: row.job_id,
      runId: row.run_id,
      labId: row.lab_id,
      code: row.code,
      name: row.name,
      jobType: row.job_type,
      intervalUnit: row.interval_unit,
      intervalValue: row.interval_value,
      runHourUtc: row.run_hour_utc,
      runDayOfWeek: row.run_day_of_week,
      isActive: true,
      actorUserId: row.created_by,
      locale: parseLocaleValue(row.config?.locale) ?? DEFAULT_LOCALE,
    });
    if (result.status === 'success') completedCount += 1;
    else failedCount += 1;
  }

  return {
    claimedCount: claimedRes.rows.length,
    completedCount,
    failedCount,
  };
}

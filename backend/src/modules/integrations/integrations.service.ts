import { createHmac } from 'node:crypto';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { generateSecureToken } from '../../security/token.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import {
  WEBHOOK_EVENT_CATALOG,
  type LabSmtpSettingsItem,
  type SmtpSendResult,
  type WebhookDeliveryItem,
  type WebhookSubscriptionItem,
} from './integrations.types.js';
import { decryptSecretValue, encryptSecretValue } from './secret-crypto.js';
import { getSmtpTransport } from './smtp-client.js';
import { assertSafeWebhookTargetUrl } from './ssrf-guard.js';

const VALID_EVENT_TYPES = new Set<string>(WEBHOOK_EVENT_CATALOG.map((e) => e.key));

export interface WebhookDispatchRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface WebhookDispatchResponse {
  status: number;
  bodyExcerpt: string;
}

export type WebhookHttpDispatcher = (
  req: WebhookDispatchRequest
) => Promise<WebhookDispatchResponse>;

async function defaultWebhookDispatcher(
  req: WebhookDispatchRequest
): Promise<WebhookDispatchResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs);
  try {
    const res = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      redirect: 'error',
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    return {
      status: res.status,
      bodyExcerpt: text.slice(0, 1000),
    };
  } finally {
    clearTimeout(timer);
  }
}

let activeWebhookDispatcher: WebhookHttpDispatcher = defaultWebhookDispatcher;

export function setWebhookDispatcherForTests(dispatcher: WebhookHttpDispatcher | null): void {
  activeWebhookDispatcher = dispatcher ?? defaultWebhookDispatcher;
}

export function computeWebhookHmacSignature(secretHmac: string, rawBody: string): string {
  const hex = createHmac('sha256', secretHmac).update(rawBody, 'utf8').digest('hex');
  return `sha256=${hex}`;
}

function assertLabAdmin(actor: AdminActor, message: string): void {
  if (actor.role !== 'lab_admin') {
    throw new AppError(403, 'FORBIDDEN_LAB_ADMIN_REQUIRED', message);
  }
}

function normalizeEventTypes(eventTypes: string[]): string[] {
  const deduped = [...new Set(eventTypes.map((e) => e.trim()).filter(Boolean))];
  if (deduped.length === 0) {
    throw new AppError(400, 'INVALID_INPUT', 'En az bir webhook olay türü seçilmelidir.');
  }
  const invalid = deduped.filter((e) => !VALID_EVENT_TYPES.has(e));
  if (invalid.length > 0) {
    throw new AppError(400, 'INVALID_WEBHOOK_EVENT', `Geçersiz olay türü: ${invalid.join(', ')}`);
  }
  return deduped;
}

// ============================================================================
// Webhooks CRUD & Delivery
// ============================================================================

export async function listAuthorizedWebhooks(
  pool: DbPool,
  actor: AdminActor
): Promise<WebhookSubscriptionItem[]> {
  assertLabAdmin(actor, 'Webhook aboneliklerini yalnızca laboratuvar yöneticisi (lab_admin) görüntüleyebilir.');

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<WebhookSubscriptionItem>(
        `SELECT
           id,
           lab_id AS "labId",
           name,
           target_url AS "targetUrl",
           event_types AS "eventTypes",
           is_active AS "isActive",
           (secret_hmac IS NOT NULL AND char_length(secret_hmac) >= 16) AS "hasSecret",
           last_triggered_at::text AS "lastTriggeredAt",
           last_status_code AS "lastStatusCode",
           created_by AS "createdBy",
           created_at::text AS "createdAt",
           updated_at::text AS "updatedAt"
         FROM public.webhook_subscriptions
         WHERE lab_id = $1
         ORDER BY created_at DESC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedWebhook(
  pool: DbPool,
  actor: AdminActor,
  input: {
    name: string;
    targetUrl: string;
    secretHmac?: string | undefined;
    eventTypes: string[];
    isActive?: boolean | undefined;
  }
): Promise<{ webhook: WebhookSubscriptionItem; secretHmac: string }> {
  assertLabAdmin(actor, 'Webhook aboneliğini yalnızca laboratuvar yöneticisi (lab_admin) oluşturabilir.');

  const safeUrl = assertSafeWebhookTargetUrl(input.targetUrl).toString();
  const eventTypes = normalizeEventTypes(input.eventTypes);
  const secretHmac = input.secretHmac?.trim() || `whsec_${generateSecureToken(24)}`;
  if (secretHmac.length < 16 || secretHmac.length > 256) {
    throw new AppError(400, 'INVALID_INPUT', 'HMAC gizli anahtarı 16 ile 256 karakter arasında olmalıdır.');
  }
  const isActive = input.isActive === true;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<WebhookSubscriptionItem>(
        `INSERT INTO public.webhook_subscriptions (
           lab_id, name, target_url, secret_hmac, event_types, is_active, created_by
         ) VALUES ($1, $2, $3, $4, $5::text[], $6, $7)
         RETURNING
           id,
           lab_id AS "labId",
           name,
           target_url AS "targetUrl",
           event_types AS "eventTypes",
           is_active AS "isActive",
           true AS "hasSecret",
           last_triggered_at::text AS "lastTriggeredAt",
           last_status_code AS "lastStatusCode",
           created_by AS "createdBy",
           created_at::text AS "createdAt",
           updated_at::text AS "updatedAt"`,
        [actor.labId, input.name.trim(), safeUrl, secretHmac, eventTypes, isActive, actor.userId]
      );

      const webhook = res.rows[0]!;
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'integrations.webhook.created',
        entityType: 'webhook_subscription',
        entityId: webhook.id,
        ipAddress: actor.ipAddress,
        metadata: { name: webhook.name, targetUrl: webhook.targetUrl, eventTypes, isActive },
      });

      return { webhook, secretHmac };
    }
  );
}

export async function updateAuthorizedWebhook(
  pool: DbPool,
  actor: AdminActor,
  webhookId: string,
  input: {
    name?: string | undefined;
    targetUrl?: string | undefined;
    secretHmac?: string | undefined;
    eventTypes?: string[] | undefined;
    isActive?: boolean | undefined;
  }
): Promise<WebhookSubscriptionItem> {
  assertLabAdmin(actor, 'Webhook aboneliğini yalnızca laboratuvar yöneticisi (lab_admin) güncelleyebilir.');

  const sets: string[] = [];
  const params: unknown[] = [webhookId, actor.labId];

  if (input.name !== undefined) {
    params.push(input.name.trim());
    sets.push(`name = $${params.length}`);
  }
  if (input.targetUrl !== undefined) {
    const safeUrl = assertSafeWebhookTargetUrl(input.targetUrl).toString();
    params.push(safeUrl);
    sets.push(`target_url = $${params.length}`);
  }
  if (input.secretHmac !== undefined && input.secretHmac.trim().length > 0) {
    const cleanSecret = input.secretHmac.trim();
    if (cleanSecret.length < 16 || cleanSecret.length > 256) {
      throw new AppError(400, 'INVALID_INPUT', 'HMAC gizli anahtarı 16 ile 256 karakter arasında olmalıdır.');
    }
    params.push(cleanSecret);
    sets.push(`secret_hmac = $${params.length}`);
  }
  if (input.eventTypes !== undefined) {
    const normalized = normalizeEventTypes(input.eventTypes);
    params.push(normalized);
    sets.push(`event_types = $${params.length}::text[]`);
  }
  if (input.isActive !== undefined) {
    params.push(input.isActive);
    sets.push(`is_active = $${params.length}`);
  }

  if (sets.length === 0) {
    throw new AppError(400, 'INVALID_INPUT', 'Güncellenecek en az bir alan belirtilmelidir.');
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<WebhookSubscriptionItem>(
        `UPDATE public.webhook_subscriptions
         SET ${sets.join(', ')}
         WHERE id = $1 AND lab_id = $2
         RETURNING
           id,
           lab_id AS "labId",
           name,
           target_url AS "targetUrl",
           event_types AS "eventTypes",
           is_active AS "isActive",
           true AS "hasSecret",
           last_triggered_at::text AS "lastTriggeredAt",
           last_status_code AS "lastStatusCode",
           created_by AS "createdBy",
           created_at::text AS "createdAt",
           updated_at::text AS "updatedAt"`,
        params
      );
      const webhook = res.rows[0];
      if (!webhook) {
        throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook aboneliği bulunamadı.');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'integrations.webhook.updated',
        entityType: 'webhook_subscription',
        entityId: webhook.id,
        ipAddress: actor.ipAddress,
        metadata: { name: webhook.name, isActive: webhook.isActive, eventTypes: webhook.eventTypes },
      });

      return webhook;
    }
  );
}

export async function deleteAuthorizedWebhook(
  pool: DbPool,
  actor: AdminActor,
  webhookId: string
): Promise<void> {
  assertLabAdmin(actor, 'Webhook aboneliğini yalnızca laboratuvar yöneticisi (lab_admin) silebilir.');

  await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<{ id: string; name: string }>(
        `DELETE FROM public.webhook_subscriptions
         WHERE id = $1 AND lab_id = $2
         RETURNING id, name`,
        [webhookId, actor.labId]
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook aboneliği bulunamadı.');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'integrations.webhook.deleted',
        entityType: 'webhook_subscription',
        entityId: webhookId,
        ipAddress: actor.ipAddress,
        metadata: { name: res.rows[0]!.name },
      });
    }
  );
}

export async function listAuthorizedWebhookDeliveries(
  pool: DbPool,
  actor: AdminActor,
  webhookId: string
): Promise<WebhookDeliveryItem[]> {
  assertLabAdmin(actor, 'Webhook teslimat geçmişini yalnızca laboratuvar yöneticisi (lab_admin) görüntüleyebilir.');

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const checkRes = await client.query<{ id: string }>(
        `SELECT id FROM public.webhook_subscriptions WHERE id = $1 AND lab_id = $2`,
        [webhookId, actor.labId]
      );
      if (checkRes.rowCount === 0) {
        throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook aboneliği bulunamadı.');
      }

      const res = await client.query<WebhookDeliveryItem>(
        `SELECT
           id,
           lab_id AS "labId",
           subscription_id AS "subscriptionId",
           event_type AS "eventType",
           payload,
           attempt_count AS "attemptCount",
           status,
           http_status AS "httpStatus",
           response_excerpt AS "responseExcerpt",
           error_message AS "errorMessage",
           created_at::text AS "createdAt",
           delivered_at::text AS "deliveredAt"
         FROM public.webhook_deliveries
         WHERE lab_id = $1 AND subscription_id = $2
         ORDER BY created_at DESC
         LIMIT 50`,
        [actor.labId, webhookId]
      );
      return res.rows;
    }
  );
}

/**
 * Executes an existing webhook_deliveries row (used by both manual test and background worker).
 */
export async function executeWebhookDeliveryJob(
  pool: DbPool,
  deliveryId: string
): Promise<{ status: 'delivered' | 'failed'; httpStatus: number | null; errorMessage: string | null }> {
  const rowRes = await pool.query<{
    delivery_id: string;
    lab_id: string;
    subscription_id: string;
    target_url: string;
    secret_hmac: string;
    is_active: boolean;
    event_type: string;
    payload: Record<string, unknown>;
    attempt_count: number;
  }>(`SELECT * FROM public.integrations_get_webhook_delivery_for_worker($1)`, [deliveryId]);

  const row = rowRes.rows[0];
  if (!row) {
    throw new AppError(404, 'WEBHOOK_DELIVERY_NOT_FOUND', 'Webhook teslimat kaydı bulunamadı.');
  }

  const nextAttempt = row.attempt_count + 1;
  const serializedBody = JSON.stringify({
    event: row.event_type,
    deliveryId: row.delivery_id,
    labId: row.lab_id,
    timestamp: new Date().toISOString(),
    data: row.payload ?? {},
  });
  const signature = computeWebhookHmacSignature(row.secret_hmac, serializedBody);

  try {
    const safeUrl = assertSafeWebhookTargetUrl(row.target_url).toString();
    const response = await activeWebhookDispatcher({
      url: safeUrl,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'Agro-Biotech-LIMS-Webhook/1.0',
        'X-AgroLIMS-Event': row.event_type,
        'X-AgroLIMS-Delivery-Id': row.delivery_id,
        'X-AgroLIMS-Signature': signature,
      },
      body: serializedBody,
      timeoutMs: 10_000,
    });

    const delivered = response.status >= 200 && response.status < 300;
    const status = delivered ? 'delivered' : 'failed';
    const errorMessage = delivered ? null : `HTTP ${response.status} yanıtı alındı.`;

    await pool.query(
      `SELECT public.integrations_record_webhook_delivery_result($1, $2, $3, $4, $5, $6)`,
      [deliveryId, status, nextAttempt, response.status, response.bodyExcerpt, errorMessage]
    );

    return { status, httpStatus: response.status, errorMessage };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    await pool.query(
      `SELECT public.integrations_record_webhook_delivery_result($1, 'failed', $2, NULL, NULL, $3)`,
      [deliveryId, nextAttempt, errorMessage.slice(0, 1000)]
    );
    return { status: 'failed', httpStatus: null, errorMessage };
  }
}

export async function sendAuthorizedWebhookTest(
  pool: DbPool,
  actor: AdminActor,
  webhookId: string
): Promise<{ delivery: WebhookDeliveryItem }> {
  assertLabAdmin(actor, 'Webhook testi yalnızca laboratuvar yöneticisi (lab_admin) tarafından tetiklenebilir.');

  const deliveryId = await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const subRes = await client.query<{ id: string; name: string; target_url: string }>(
        `SELECT id, name, target_url FROM public.webhook_subscriptions WHERE id = $1 AND lab_id = $2`,
        [webhookId, actor.labId]
      );
      const sub = subRes.rows[0];
      if (!sub) {
        throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook aboneliği bulunamadı.');
      }

      // Re-verify SSRF safety before dispatching
      assertSafeWebhookTargetUrl(sub.target_url);

      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.webhook_deliveries (
           lab_id, subscription_id, event_type, payload, attempt_count, status
         ) VALUES ($1, $2, 'webhook.test', $3::jsonb, 0, 'queued')
         RETURNING id`,
        [
          actor.labId,
          sub.id,
          JSON.stringify({
            message: 'Agro-Biotech LIMS test webhook bildirimi',
            subscriptionName: sub.name,
            triggeredByUserId: actor.userId,
          }),
        ]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'integrations.webhook.test_triggered',
        entityType: 'webhook_subscription',
        entityId: sub.id,
        ipAddress: actor.ipAddress,
        metadata: { deliveryId: ins.rows[0]!.id },
      });

      return ins.rows[0]!.id;
    }
  );

  await executeWebhookDeliveryJob(pool, deliveryId);

  const delivery = await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<WebhookDeliveryItem>(
        `SELECT
           id,
           lab_id AS "labId",
           subscription_id AS "subscriptionId",
           event_type AS "eventType",
           payload,
           attempt_count AS "attemptCount",
           status,
           http_status AS "httpStatus",
           response_excerpt AS "responseExcerpt",
           error_message AS "errorMessage",
           created_at::text AS "createdAt",
           delivered_at::text AS "deliveredAt"
         FROM public.webhook_deliveries
         WHERE id = $1`,
        [deliveryId]
      );
      return res.rows[0]!;
    }
  );

  return { delivery };
}

/**
 * Enqueues webhook deliveries via background_jobs for any active lab subscription
 * matching `eventType`. Completely silent no-op when no active subscriptions exist.
 */
export async function enqueueLabWebhookEvent(
  pool: DbPool,
  params: {
    labId: string;
    actorUserId: string;
    eventType: string;
    payload: Record<string, unknown>;
  }
): Promise<number> {
  const res = await pool.query<{ delivery_id: string }>(
    `SELECT delivery_id
     FROM public.integrations_enqueue_event_webhooks_for_worker($1, $2, $3, $4::jsonb)`,
    [params.labId, params.actorUserId, params.eventType, JSON.stringify(params.payload)]
  );
  return res.rowCount ?? 0;
}

// ============================================================================
// Optional Lab SMTP Settings (Disabled by default; password NEVER returned)
// ============================================================================

export async function getAuthorizedLabSmtpSettings(
  pool: DbPool,
  actor: AdminActor
): Promise<LabSmtpSettingsItem> {
  assertLabAdmin(actor, 'SMTP ayarlarını yalnızca laboratuvar yöneticisi (lab_admin) görüntüleyebilir.');

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<{
        lab_id: string;
        enabled: boolean;
        host: string | null;
        port: number;
        secure: boolean;
        username: string | null;
        has_password: boolean;
        from_email: string | null;
        from_name: string | null;
        recipient_emails: string[];
        updated_by: string | null;
        updated_at: string | null;
      }>(
        `SELECT
           lab_id,
           enabled,
           host,
           port,
           secure,
           username,
           (password_encrypted IS NOT NULL AND char_length(password_encrypted) > 0) AS has_password,
           from_email,
           from_name,
           recipient_emails,
           updated_by,
           updated_at::text
         FROM public.lab_smtp_settings
         WHERE lab_id = $1`,
        [actor.labId]
      );

      const row = res.rows[0];
      if (!row) {
        return {
          labId: actor.labId,
          enabled: false,
          host: null,
          port: 587,
          secure: false,
          username: null,
          hasPassword: false,
          fromEmail: null,
          fromName: null,
          recipientEmails: [],
          updatedBy: null,
          updatedAt: null,
        };
      }

      return {
        labId: row.lab_id,
        enabled: row.enabled,
        host: row.host,
        port: row.port,
        secure: row.secure,
        username: row.username,
        hasPassword: row.has_password,
        fromEmail: row.from_email,
        fromName: row.from_name,
        recipientEmails: row.recipient_emails ?? [],
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
      };
    }
  );
}

export async function updateAuthorizedLabSmtpSettings(
  pool: DbPool,
  actor: AdminActor,
  input: {
    enabled?: boolean | undefined;
    host?: string | null | undefined;
    port?: number | undefined;
    secure?: boolean | undefined;
    username?: string | null | undefined;
    password?: string | null | undefined;
    clearPassword?: boolean | undefined;
    fromEmail?: string | null | undefined;
    fromName?: string | null | undefined;
    recipientEmails?: string[] | undefined;
  }
): Promise<LabSmtpSettingsItem> {
  assertLabAdmin(actor, 'SMTP ayarlarını yalnızca laboratuvar yöneticisi (lab_admin) değiştirebilir.');

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const existingRes = await client.query<{
        enabled: boolean;
        host: string | null;
        port: number;
        secure: boolean;
        username: string | null;
        password_encrypted: string | null;
        from_email: string | null;
        from_name: string | null;
        recipient_emails: string[];
      }>(`SELECT * FROM public.lab_smtp_settings WHERE lab_id = $1`, [actor.labId]);
      const prev = existingRes.rows[0];

      const enabled = input.enabled ?? prev?.enabled ?? false;
      const host = input.host !== undefined ? (input.host?.trim() || null) : (prev?.host ?? null);
      const port = input.port ?? prev?.port ?? 587;
      const secure = input.secure ?? prev?.secure ?? false;
      const username =
        input.username !== undefined ? (input.username?.trim() || null) : (prev?.username ?? null);
      const fromEmail =
        input.fromEmail !== undefined
          ? (input.fromEmail?.trim() || null)
          : (prev?.from_email ?? null);
      const fromName =
        input.fromName !== undefined
          ? (input.fromName?.trim() || null)
          : (prev?.from_name ?? null);
      const recipientEmails =
        input.recipientEmails !== undefined
          ? [...new Set(input.recipientEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
          : (prev?.recipient_emails ?? []);

      let passwordEncrypted = prev?.password_encrypted ?? null;
      if (input.clearPassword === true) {
        passwordEncrypted = null;
      } else if (typeof input.password === 'string' && input.password.length > 0) {
        passwordEncrypted = encryptSecretValue(input.password);
      }

      if (enabled && (!host || !fromEmail)) {
        throw new AppError(
          400,
          'INVALID_SMTP_CONFIG',
          'SMTP etkinleştirilmeden önce sunucu adresi (host) ve gönderen e-posta (fromEmail) girilmelidir.'
        );
      }

      const upsertRes = await client.query<{
        lab_id: string;
        enabled: boolean;
        host: string | null;
        port: number;
        secure: boolean;
        username: string | null;
        has_password: boolean;
        from_email: string | null;
        from_name: string | null;
        recipient_emails: string[];
        updated_by: string | null;
        updated_at: string | null;
      }>(
        `INSERT INTO public.lab_smtp_settings (
           lab_id, enabled, host, port, secure, username, password_encrypted,
           from_email, from_name, recipient_emails, updated_by, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, pg_catalog.clock_timestamp())
         ON CONFLICT (lab_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           host = EXCLUDED.host,
           port = EXCLUDED.port,
           secure = EXCLUDED.secure,
           username = EXCLUDED.username,
           password_encrypted = EXCLUDED.password_encrypted,
           from_email = EXCLUDED.from_email,
           from_name = EXCLUDED.from_name,
           recipient_emails = EXCLUDED.recipient_emails,
           updated_by = EXCLUDED.updated_by,
           updated_at = pg_catalog.clock_timestamp()
         RETURNING
           lab_id, enabled, host, port, secure, username,
           (password_encrypted IS NOT NULL AND char_length(password_encrypted) > 0) AS has_password,
           from_email, from_name, recipient_emails, updated_by, updated_at::text`,
        [
          actor.labId,
          enabled,
          host,
          port,
          secure,
          username,
          passwordEncrypted,
          fromEmail,
          fromName,
          recipientEmails,
          actor.userId,
        ]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'integrations.smtp.updated',
        entityType: 'lab_smtp_settings',
        entityId: actor.labId,
        ipAddress: actor.ipAddress,
        metadata: {
          enabled,
          host,
          port,
          secure,
          hasPassword: Boolean(passwordEncrypted),
          recipientCount: recipientEmails.length,
        },
      });

      const row = upsertRes.rows[0]!;
      return {
        labId: row.lab_id,
        enabled: row.enabled,
        host: row.host,
        port: row.port,
        secure: row.secure,
        username: row.username,
        hasPassword: row.has_password,
        fromEmail: row.from_email,
        fromName: row.from_name,
        recipientEmails: row.recipient_emails ?? [],
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
      };
    }
  );
}

export async function sendAuthorizedLabSmtpTestEmail(
  pool: DbPool,
  actor: AdminActor,
  recipientOverride?: string | null
): Promise<{ sent: boolean; result: SmtpSendResult }> {
  assertLabAdmin(actor, 'SMTP test e-postası yalnızca laboratuvar yöneticisi (lab_admin) tarafından gönderilebilir.');

  const row = await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<{
        enabled: boolean;
        host: string | null;
        port: number;
        secure: boolean;
        username: string | null;
        password_encrypted: string | null;
        from_email: string | null;
        from_name: string | null;
        recipient_emails: string[];
      }>(`SELECT * FROM public.lab_smtp_settings WHERE lab_id = $1`, [actor.labId]);
      return res.rows[0] ?? null;
    }
  );

  if (!row || !row.enabled) {
    throw new AppError(
      400,
      'SMTP_DISABLED',
      'SMTP bildirimleri kapalı (enabled = false). Çevrimdışı güvenlik kuralı gereği dış bağlantı açılmaz.'
    );
  }
  if (!row.host || !row.from_email) {
    throw new AppError(400, 'INVALID_SMTP_CONFIG', 'SMTP sunucu adresi ve gönderen adresi eksik.');
  }

  const recipients = recipientOverride?.trim()
    ? [recipientOverride.trim()]
    : row.recipient_emails;

  if (recipients.length === 0) {
    throw new AppError(400, 'INVALID_SMTP_CONFIG', 'En az bir test alıcı e-posta adresi belirtilmelidir.');
  }

  const password = decryptSecretValue(row.password_encrypted);
  const transport = getSmtpTransport();
  const result = await transport.sendMail(
    {
      host: row.host,
      port: row.port,
      secure: row.secure,
      username: row.username,
      password,
    },
    {
      fromEmail: row.from_email,
      fromName: row.from_name ?? 'Agro-Biotech LIMS',
      to: recipients,
      subject: '[Agro-Biotech LIMS] SMTP Bağlantı Testi',
      text: `Merhaba,\n\nBu e-posta Agro-Biotech LIMS laboratuvar SMTP yapılandırmanızı doğrulamak için gönderilmiştir.\nTarih: ${new Date().toISOString()}\n`,
    }
  );

  await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'integrations.smtp.test_sent',
        entityType: 'lab_smtp_settings',
        entityId: actor.labId,
        ipAddress: actor.ipAddress,
        metadata: { acceptedCount: result.accepted.length, messageId: result.messageId },
      });
    }
  );

  return { sent: true, result };
}

/**
 * Worker helper: sends an email ONLY if lab_smtp_settings.enabled = true.
 * Never opens any outbound connection when disabled.
 */
export async function sendLabEmailIfEnabled(
  pool: DbPool,
  labId: string,
  payload: { subject: string; text: string }
): Promise<{ sent: boolean; acceptedCount: number }> {
  const res = await pool.query<{
    enabled: boolean;
    host: string | null;
    port: number;
    secure: boolean;
    username: string | null;
    password_encrypted: string | null;
    from_email: string | null;
    from_name: string | null;
    recipient_emails: string[];
  }>(`SELECT * FROM public.integrations_get_smtp_settings_for_worker($1)`, [labId]);

  const row = res.rows[0];
  if (!row || !row.enabled || !row.host || !row.from_email || row.recipient_emails.length === 0) {
    return { sent: false, acceptedCount: 0 };
  }

  const password = decryptSecretValue(row.password_encrypted);
  const result = await getSmtpTransport().sendMail(
    {
      host: row.host,
      port: row.port,
      secure: row.secure,
      username: row.username,
      password,
    },
    {
      fromEmail: row.from_email,
      fromName: row.from_name ?? 'Agro-Biotech LIMS',
      to: row.recipient_emails,
      subject: payload.subject,
      text: payload.text,
    }
  );

  return { sent: true, acceptedCount: result.accepted.length };
}

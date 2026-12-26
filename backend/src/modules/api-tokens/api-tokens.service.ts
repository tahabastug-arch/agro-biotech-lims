import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { generateSecureToken, hashTokenSha256 } from '../../security/token.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import {
  ALL_FINE_GRAINED_PERMISSION_KEYS,
  type ApiTokenItem,
  type CreateApiTokenInput,
  type CreateApiTokenResult,
} from './api-tokens.types.js';

const VALID_SCOPE_SET = new Set<string>(ALL_FINE_GRAINED_PERMISSION_KEYS);

export const API_TOKEN_PREFIX = 'agrolims_';

export async function listAuthorizedApiTokens(
  pool: DbPool,
  actor: AdminActor
): Promise<ApiTokenItem[]> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: actor.sessionTokenHash,
      userId: actor.userId,
      labId: actor.labId,
    },
    async (client) => {
      const res = await client.query<ApiTokenItem>(
        `SELECT
           t.id,
           t.lab_id AS "labId",
           t.user_id AS "userId",
           u.full_name AS "userFullName",
           u.email AS "userEmail",
           t.name,
           t.token_prefix AS "tokenPrefix",
           t.scopes,
           t.expires_at::text AS "expiresAt",
           t.last_used_at::text AS "lastUsedAt",
           t.revoked_at::text AS "revokedAt",
           t.created_at::text AS "createdAt"
         FROM public.api_tokens t
         JOIN public.users u ON u.id = t.user_id
         WHERE t.lab_id = $1
         ORDER BY t.created_at DESC
         LIMIT 200`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createAuthorizedApiToken(
  pool: DbPool,
  actor: AdminActor,
  input: CreateApiTokenInput
): Promise<CreateApiTokenResult> {
  const cleanName = input.name.trim();
  if (cleanName.length < 2 || cleanName.length > 120) {
    throw new AppError(400, 'INVALID_INPUT', 'API anahtarı adı 2 ile 120 karakter arasında olmalıdır.');
  }

  const dedupedScopes = [...new Set(input.scopes.map((s) => s.trim()).filter(Boolean))];
  if (dedupedScopes.length === 0) {
    throw new AppError(400, 'INVALID_INPUT', 'En az bir izin kapsamı (scope) seçilmelidir.');
  }
  const invalidScopes = dedupedScopes.filter((s) => !VALID_SCOPE_SET.has(s));
  if (invalidScopes.length > 0) {
    throw new AppError(
      400,
      'INVALID_API_TOKEN_SCOPE',
      `Geçersiz izin kapsamı anahtarı: ${invalidScopes.join(', ')}`
    );
  }

  let expiresAtIso: string | null = null;
  if (input.expiresAt) {
    const parsedDate = new Date(input.expiresAt);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= Date.now()) {
      throw new AppError(400, 'INVALID_INPUT', 'Geçerlilik bitiş tarihi gelecekte bir tarih olmalıdır.');
    }
    expiresAtIso = parsedDate.toISOString();
  } else if (typeof input.expiresInDays === 'number' && Number.isFinite(input.expiresInDays)) {
    const days = Math.floor(input.expiresInDays);
    if (days < 1 || days > 365) {
      throw new AppError(400, 'INVALID_INPUT', 'Geçerlilik süresi 1 ile 365 gün arasında olmalıdır.');
    }
    expiresAtIso = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  }

  const rawToken = `${API_TOKEN_PREFIX}${generateSecureToken(32)}`;
  const tokenPrefix = rawToken.slice(0, 12);
  const tokenHash = hashTokenSha256(rawToken);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: actor.sessionTokenHash,
      userId: actor.userId,
      labId: actor.labId,
    },
    async (client) => {
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO public.api_tokens (
           lab_id, user_id, name, token_prefix, token_hash, scopes, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6::text[], $7::timestamptz)
         RETURNING id`,
        [
          actor.labId,
          actor.userId,
          cleanName,
          tokenPrefix,
          tokenHash,
          dedupedScopes,
          expiresAtIso,
        ]
      );

      const tokenId = insertRes.rows[0]!.id;

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'api_token.created',
        entityType: 'api_token',
        entityId: tokenId,
        ipAddress: actor.ipAddress,
        metadata: {
          name: cleanName,
          tokenPrefix,
          scopes: dedupedScopes,
          expiresAt: expiresAtIso,
        },
      });

      const detailRes = await client.query<ApiTokenItem>(
        `SELECT
           t.id,
           t.lab_id AS "labId",
           t.user_id AS "userId",
           u.full_name AS "userFullName",
           u.email AS "userEmail",
           t.name,
           t.token_prefix AS "tokenPrefix",
           t.scopes,
           t.expires_at::text AS "expiresAt",
           t.last_used_at::text AS "lastUsedAt",
           t.revoked_at::text AS "revokedAt",
           t.created_at::text AS "createdAt"
         FROM public.api_tokens t
         JOIN public.users u ON u.id = t.user_id
         WHERE t.id = $1`,
        [tokenId]
      );

      return {
        token: detailRes.rows[0]!,
        rawToken,
      };
    }
  );
}

export async function revokeAuthorizedApiToken(
  pool: DbPool,
  actor: AdminActor,
  tokenId: string
): Promise<ApiTokenItem> {
  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: actor.sessionTokenHash,
      userId: actor.userId,
      labId: actor.labId,
    },
    async (client) => {
      const existingRes = await client.query<{
        id: string;
        user_id: string;
        name: string;
        token_prefix: string;
        revoked_at: string | null;
      }>(
        `SELECT id, user_id, name, token_prefix, revoked_at::text
         FROM public.api_tokens
         WHERE id = $1 AND lab_id = $2`,
        [tokenId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'API_TOKEN_NOT_FOUND', 'API anahtarı bulunamadı veya erişim yetkiniz yok.');
      }
      if (existing.revoked_at) {
        throw new AppError(409, 'API_TOKEN_ALREADY_REVOKED', 'Bu API anahtarı zaten iptal edilmiş.');
      }

      await client.query(
        `UPDATE public.api_tokens
         SET revoked_at = pg_catalog.clock_timestamp()
         WHERE id = $1 AND lab_id = $2 AND revoked_at IS NULL`,
        [tokenId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'api_token.revoked',
        entityType: 'api_token',
        entityId: tokenId,
        ipAddress: actor.ipAddress,
        metadata: {
          name: existing.name,
          tokenPrefix: existing.token_prefix,
          ownerUserId: existing.user_id,
        },
      });

      const detailRes = await client.query<ApiTokenItem>(
        `SELECT
           t.id,
           t.lab_id AS "labId",
           t.user_id AS "userId",
           u.full_name AS "userFullName",
           u.email AS "userEmail",
           t.name,
           t.token_prefix AS "tokenPrefix",
           t.scopes,
           t.expires_at::text AS "expiresAt",
           t.last_used_at::text AS "lastUsedAt",
           t.revoked_at::text AS "revokedAt",
           t.created_at::text AS "createdAt"
         FROM public.api_tokens t
         JOIN public.users u ON u.id = t.user_id
         WHERE t.id = $1`,
        [tokenId]
      );

      return detailRes.rows[0]!;
    }
  );
}

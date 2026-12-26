import { withAuthenticatedDbContext, withTransaction } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import {
  derivePasswordPhcFromKdfSpec,
  SYNTHETIC_INVALID_CANDIDATE_PHC,
} from '../../security/password.js';
import { generateSecureToken, hashTokenSha256 } from '../../security/token.js';
import { recordAuditEvent, recordPreAuthAuditEvent } from '../audit/audit.service.js';
import { getUserActiveLabMemberships } from '../labs/labs.service.js';
import type { LabRole } from '../labs/labs.types.js';
import type { LoginResult, SessionContext } from './auth.types.js';

interface LoginKdfLookupRow {
  kdf_spec: string;
}

interface CreatedSessionRow {
  outcome: string;
  session_id: string | null;
  user_id: string | null;
  email: string | null;
  full_name: string | null;
  title: string | null;
  active_lab_id: string | null;
  expires_at: Date | null;
}

interface VerifiedSessionRow {
  session_id: string;
  user_id: string;
  email: string;
  full_name: string;
  title: string | null;
  active_lab_id: string;
  active_lab_role: LabRole;
  csrf_token_hash: string;
  expires_at: Date;
}

interface ResolvedApiTokenRow {
  token_id: string;
  user_id: string;
  lab_id: string;
  scopes: string[];
  email: string;
  full_name: string;
  title: string | null;
  active_lab_role: LabRole;
  expires_at: Date | null;
}

export async function loginWithPassword(
  pool: DbPool,
  params: {
    email: string;
    password: string;
    requestedLabId?: string | undefined;
    ipAddress: string;
    userAgent: string;
    sessionTtlHours: number;
  }
): Promise<LoginResult> {
  const normalizedEmail = params.email.trim().toLowerCase();

  const lookupRes = await pool.query<LoginKdfLookupRow>(
    `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
    [normalizedEmail]
  );

  const kdfSpec = lookupRes.rows[0]?.kdf_spec;
  const candidatePhc = await derivePasswordPhcFromKdfSpec(params.password, kdfSpec);

  const txResult = await withTransaction(pool, async (client) => {
    const rawSessionToken = generateSecureToken(32);
    const rawCsrfToken = generateSecureToken(32);
    const tokenHash = hashTokenSha256(rawSessionToken);
    const csrfTokenHash = hashTokenSha256(rawCsrfToken);
    const expiresAt = new Date(Date.now() + params.sessionTtlHours * 60 * 60 * 1000);

    const sessionCreateRes = await client.query<CreatedSessionRow>(
      `SELECT
         outcome,
         session_id,
         user_id,
         email,
         full_name,
         title,
         active_lab_id,
         expires_at
       FROM public.auth_create_session($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        normalizedEmail,
        candidatePhc ?? SYNTHETIC_INVALID_CANDIDATE_PHC,
        params.requestedLabId ?? null,
        tokenHash,
        csrfTokenHash,
        params.ipAddress,
        params.userAgent.slice(0, 500),
        expiresAt.toISOString(),
      ]
    );

    const sessionRow = sessionCreateRes.rows[0];
    const outcome = sessionRow?.outcome ?? 'INVALID_CREDENTIALS';

    if (outcome === 'INVALID_CREDENTIALS') {
      return { status: 'INVALID_CREDENTIALS' as const };
    }

    if (outcome === 'NO_ACTIVE_LAB_MEMBERSHIP') {
      throw new AppError(
        403,
        'NO_ACTIVE_LAB_MEMBERSHIP',
        'Kullanıcının aktif bir laboratuvar üyeliği bulunmuyor.'
      );
    }

    if (outcome === 'LAB_ACCESS_DENIED') {
      throw new AppError(
        403,
        'LAB_ACCESS_DENIED',
        'Seçilen laboratuvara erişim yetkiniz bulunmuyor.'
      );
    }

    if (
      outcome !== 'OK' ||
      !sessionRow ||
      !sessionRow.session_id ||
      !sessionRow.user_id ||
      !sessionRow.email ||
      !sessionRow.full_name ||
      !sessionRow.active_lab_id ||
      !sessionRow.expires_at
    ) {
      throw new Error('Failed to create authenticated session record');
    }

    await client.query(
      `SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`,
      [tokenHash]
    );

    const memberships = await getUserActiveLabMemberships(client, sessionRow.user_id);
    const selectedMembership = memberships.find(
      (m) => m.labId === sessionRow.active_lab_id
    );

    if (!selectedMembership) {
      throw new AppError(
        403,
        'LAB_ACCESS_DENIED',
        'Seçilen laboratuvara erişim yetkiniz bulunmuyor.'
      );
    }

    await recordAuditEvent(client, {
      labId: selectedMembership.labId,
      actorUserId: sessionRow.user_id,
      eventType: 'auth.login.succeeded',
      entityType: 'session',
      entityId: sessionRow.session_id,
      ipAddress: params.ipAddress,
      metadata: {
        activeLabCode: selectedMembership.labCode,
        role: selectedMembership.role,
      },
    });

    return {
      status: 'OK' as const,
      result: {
        rawSessionToken,
        rawCsrfToken,
        context: {
          sessionId: sessionRow.session_id,
          tokenHash,
          csrfTokenHash,
          expiresAt: sessionRow.expires_at.toISOString(),
          user: {
            id: sessionRow.user_id,
            email: sessionRow.email,
            fullName: sessionRow.full_name,
            title: sessionRow.title,
          },
          activeLab: {
            id: selectedMembership.labId,
            code: selectedMembership.labCode,
            name: selectedMembership.labName,
            department: selectedMembership.department,
            role: selectedMembership.role,
          },
          memberships,
        },
      },
    };
  });

  if (txResult.status === 'INVALID_CREDENTIALS') {
    await recordPreAuthAuditEvent(pool, {
      eventType: 'auth.login.failed',
      entityId: normalizedEmail,
      ipAddress: params.ipAddress,
      metadata: { reason: 'invalid_credentials' },
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'E-posta veya parola hatalı.');
  }

  return txResult.result;
}

export async function verifySessionByRawToken(
  pool: DbPool,
  rawSessionToken: string
): Promise<SessionContext> {
  const tokenHash = hashTokenSha256(rawSessionToken);

  const verifyRes = await pool.query<VerifiedSessionRow>(
    `SELECT
       session_id,
       user_id,
       email,
       full_name,
       title,
       active_lab_id,
       active_lab_role,
       csrf_token_hash,
       expires_at
     FROM public.auth_verify_session_token($1)`,
    [tokenHash]
  );

  const verified = verifyRes.rows[0];
  if (!verified) {
    // Permanently revoke any expired or invalid (e.g. deactivated user/lab/membership)
    // session that still had `revoked_at IS NULL`.
    await pool.query(`SELECT public.auth_revoke_session($1)`, [tokenHash]);
    throw new AppError(401, 'UNAUTHENTICATED', 'Oturum geçersiz veya süresi dolmuş.');
  }

  const contextResult = await withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: tokenHash,
      userId: verified.user_id,
      labId: verified.active_lab_id,
    },
    async (client) => {
      const memberships = await getUserActiveLabMemberships(client, verified.user_id);
      const activeMembership = memberships.find((m) => m.labId === verified.active_lab_id);

      if (!activeMembership) {
        return null;
      }

      return {
        sessionId: verified.session_id,
        tokenHash,
        csrfTokenHash: verified.csrf_token_hash,
        expiresAt: verified.expires_at.toISOString(),
        user: {
          id: verified.user_id,
          email: verified.email,
          fullName: verified.full_name,
          title: verified.title,
        },
        activeLab: {
          id: activeMembership.labId,
          code: activeMembership.labCode,
          name: activeMembership.labName,
          department: activeMembership.department,
          role: activeMembership.role,
        },
        memberships,
      };
    }
  );

  if (!contextResult) {
    await pool.query(`SELECT public.auth_revoke_session($1)`, [tokenHash]);
    throw new AppError(
      403,
      'LAB_MEMBERSHIP_REVOKED',
      'Aktif laboratuvar üyeliğiniz sonlandırılmış.'
    );
  }

  return contextResult;
}

export async function verifyApiTokenByRawToken(
  pool: DbPool,
  rawApiToken: string
): Promise<SessionContext> {
  const trimmed = rawApiToken.trim();
  if (!trimmed.startsWith('agrolims_') || trimmed.length < 24 || trimmed.length > 256) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Geçersiz API anahtarı biçimi.');
  }

  const tokenHash = hashTokenSha256(trimmed);

  const resolveRes = await pool.query<ResolvedApiTokenRow>(
    `SELECT
       token_id,
       user_id,
       lab_id,
       scopes,
       email,
       full_name,
       title,
       active_lab_role,
       expires_at
     FROM public.auth_resolve_api_token($1)`,
    [tokenHash]
  );

  const resolved = resolveRes.rows[0];
  if (!resolved) {
    throw new AppError(
      401,
      'UNAUTHENTICATED',
      'API anahtarı geçersiz, iptal edilmiş veya süresi dolmuş.'
    );
  }

  const contextResult = await withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: tokenHash,
      userId: resolved.user_id,
      labId: resolved.lab_id,
    },
    async (client) => {
      const memberships = await getUserActiveLabMemberships(client, resolved.user_id);
      const activeMembership = memberships.find((m) => m.labId === resolved.lab_id);
      if (!activeMembership) {
        return null;
      }

      return {
        sessionId: resolved.token_id,
        tokenHash,
        csrfTokenHash: '',
        expiresAt: (
          resolved.expires_at ?? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
        ).toISOString(),
        authMethod: 'api_token' as const,
        tokenScopes: resolved.scopes ?? [],
        apiTokenId: resolved.token_id,
        user: {
          id: resolved.user_id,
          email: resolved.email,
          fullName: resolved.full_name,
          title: resolved.title,
        },
        activeLab: {
          id: activeMembership.labId,
          code: activeMembership.labCode,
          name: activeMembership.labName,
          department: activeMembership.department,
          role: activeMembership.role,
        },
        memberships,
      };
    }
  );

  if (!contextResult) {
    throw new AppError(
      403,
      'LAB_MEMBERSHIP_REVOKED',
      'Aktif laboratuvar üyeliğiniz sonlandırılmış.'
    );
  }

  return contextResult;
}

export async function revokeSession(
  pool: DbPool,
  sessionContext: SessionContext,
  ipAddress: string
): Promise<void> {
  await withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: sessionContext.tokenHash,
      userId: sessionContext.user.id,
      labId: sessionContext.activeLab.id,
    },
    async (client) => {
      await recordAuditEvent(client, {
        labId: sessionContext.activeLab.id,
        actorUserId: sessionContext.user.id,
        eventType: 'auth.logout',
        entityType: 'session',
        entityId: sessionContext.sessionId,
        ipAddress,
      });

      const revokeRes = await client.query<{ revoked: boolean }>(
        `SELECT public.auth_revoke_session($1) AS revoked`,
        [sessionContext.tokenHash]
      );

      if (!revokeRes.rows[0]?.revoked) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum geçersiz veya süresi dolmuş.');
      }
    }
  );
}

export async function switchSessionActiveLab(
  pool: DbPool,
  sessionContext: SessionContext,
  targetLabId: string,
  ipAddress: string
): Promise<SessionContext> {
  const txResult = await withTransaction(pool, async (client) => {
    const switchRes = await client.query<{ outcome: string }>(
      `SELECT public.auth_switch_session_lab($1, $2) AS outcome`,
      [sessionContext.tokenHash, targetLabId]
    );

    const outcome = switchRes.rows[0]?.outcome ?? 'UNAUTHENTICATED';

    if (outcome === 'UNAUTHENTICATED') {
      // Return without throwing so `withTransaction` commits the permanent
      // revocation (`revoked_at = clock_timestamp()`) performed by `auth_switch_session_lab`,
      // while leaving no RLS session GUC set.
      return { status: 'UNAUTHENTICATED' as const };
    }

    if (outcome === 'LAB_ACCESS_DENIED') {
      throw new AppError(
        403,
        'LAB_ACCESS_DENIED',
        'Seçilen laboratuvara erişim yetkiniz bulunmuyor.'
      );
    }

    if (outcome !== 'OK') {
      return { status: 'UNAUTHENTICATED' as const };
    }

    await client.query(
      `SELECT pg_catalog.set_config('app.current_session_token_hash', $1, true)`,
      [sessionContext.tokenHash]
    );

    const memberships = await getUserActiveLabMemberships(client, sessionContext.user.id);
    const targetMembership = memberships.find((m) => m.labId === targetLabId);

    if (!targetMembership) {
      throw new AppError(
        403,
        'LAB_ACCESS_DENIED',
        'Seçilen laboratuvara erişim yetkiniz bulunmuyor.'
      );
    }

    await recordAuditEvent(client, {
      labId: targetLabId,
      actorUserId: sessionContext.user.id,
      eventType: 'auth.lab_switched',
      entityType: 'session',
      entityId: sessionContext.sessionId,
      ipAddress,
      metadata: {
        previousLabId: sessionContext.activeLab.id,
        newLabId: targetLabId,
        newLabCode: targetMembership.labCode,
      },
    });

    return {
      status: 'OK' as const,
      context: {
        ...sessionContext,
        activeLab: {
          id: targetMembership.labId,
          code: targetMembership.labCode,
          name: targetMembership.labName,
          department: targetMembership.department,
          role: targetMembership.role,
        },
        memberships,
      },
    };
  });

  if (txResult.status === 'UNAUTHENTICATED') {
    throw new AppError(401, 'UNAUTHENTICATED', 'Oturum geçersiz veya süresi dolmuş.');
  }

  return txResult.context;
}

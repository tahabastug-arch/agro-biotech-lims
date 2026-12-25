import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { verifyRequestOrigin } from '../../security/csrf.js';
import { AppError } from '../../security/errors.js';
import { verifyTokenAgainstHash } from '../../security/token.js';
import {
  createRequireAuthPreHandler,
  getCsrfCookieName,
} from './auth.middleware.js';
import {
  loginWithPassword,
  revokeSession,
  switchSessionActiveLab,
} from './auth.service.js';
import type { SessionContext } from './auth.types.js';

const LoginBodySchema = z.object({
  email: z.string().email('Geçerli bir e-posta adresi giriniz.').max(254),
  password: z.string().min(8, 'Parola en az 8 karakter olmalıdır.').max(256),
  labId: z.string().uuid().optional(),
});

const SwitchLabBodySchema = z.object({
  labId: z.string().uuid('Geçerli bir laboratuvar kimliği (UUID) belirtilmelidir.'),
});

function serializeSessionResponse(context: SessionContext, csrfToken: string | null) {
  return {
    user: context.user,
    activeLab: context.activeLab,
    memberships: context.memberships,
    session: {
      id: context.sessionId,
      expiresAt: context.expiresAt,
    },
    csrfToken,
  };
}

function setSessionCookies(
  reply: FastifyReply,
  config: AppConfig,
  rawSessionToken: string,
  rawCsrfToken: string,
  expiresAtIso: string
): void {
  const secureCookie = config.NODE_ENV === 'production' && !config.DESKTOP_LOCAL_MODE;
  const expires = new Date(expiresAtIso);

  reply.setCookie(config.SESSION_COOKIE_NAME, rawSessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie,
    path: '/',
    expires,
  });

  reply.setCookie(getCsrfCookieName(config.SESSION_COOKIE_NAME), rawCsrfToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie,
    path: '/',
    expires,
  });
}

function clearSessionCookies(reply: FastifyReply, config: AppConfig): void {
  const secureCookie = config.NODE_ENV === 'production' && !config.DESKTOP_LOCAL_MODE;

  reply.clearCookie(config.SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie,
    path: '/',
  });

  reply.clearCookie(getCsrfCookieName(config.SESSION_COOKIE_NAME), {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie,
    path: '/',
  });
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;
  const requireAuth = createRequireAuthPreHandler(pool, config);
  const csrfCookieName = getCsrfCookieName(config.SESSION_COOKIE_NAME);

  app.post('/auth/login', async (request, reply) => {
    verifyRequestOrigin(
      {
        origin: request.headers.origin,
        referer: request.headers.referer,
      },
      config.ALLOWED_ORIGINS
    );

    const parsed = LoginBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Geçersiz giriş verisi.'
      );
    }

    const result = await loginWithPassword(pool, {
      email: parsed.data.email,
      password: parsed.data.password,
      requestedLabId: parsed.data.labId,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'] ?? 'unknown',
      sessionTtlHours: config.SESSION_TTL_HOURS,
    });

    setSessionCookies(
      reply,
      config,
      result.rawSessionToken,
      result.rawCsrfToken,
      result.context.expiresAt
    );

    return reply
      .code(200)
      .send(serializeSessionResponse(result.context, result.rawCsrfToken));
  });

  app.post(
    '/auth/logout',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      await revokeSession(pool, sessionContext, request.ip);
      clearSessionCookies(reply, config);

      return reply.code(200).send({ ok: true });
    }
  );

  app.get('/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const sessionContext = request.sessionContext;
    if (!sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }

    const rawCsrfCookie = request.cookies[csrfCookieName];
    const validCsrfToken =
      rawCsrfCookie &&
      verifyTokenAgainstHash(rawCsrfCookie, sessionContext.csrfTokenHash)
        ? rawCsrfCookie
        : null;

    return reply
      .code(200)
      .send(serializeSessionResponse(sessionContext, validCsrfToken));
  });

  app.post(
    '/auth/switch-lab',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const sessionContext = request.sessionContext;
      if (!sessionContext) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
      }

      const parsed = SwitchLabBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Geçersiz laboratuvar seçimi.'
        );
      }

      const updatedContext = await switchSessionActiveLab(
        pool,
        sessionContext,
        parsed.data.labId,
        request.ip
      );

      const rawCsrfCookie = request.cookies[csrfCookieName];
      const validCsrfToken =
        rawCsrfCookie &&
        verifyTokenAgainstHash(rawCsrfCookie, updatedContext.csrfTokenHash)
          ? rawCsrfCookie
          : null;

      return reply
        .code(200)
        .send(serializeSessionResponse(updatedContext, validCsrfToken));
    }
  );
}

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import {
  isStateChangingMethod,
  verifyRequestOrigin,
  verifySessionCsrfToken,
} from '../../security/csrf.js';
import { AppError } from '../../security/errors.js';
import { verifySessionByRawToken } from './auth.service.js';
import type { SessionContext } from './auth.types.js';

declare module 'fastify' {
  interface FastifyRequest {
    sessionContext?: SessionContext;
  }
}

export function getCsrfCookieName(sessionCookieName: string): string {
  return `${sessionCookieName}_csrf`;
}

export function createRequireAuthPreHandler(pool: DbPool, config: AppConfig) {
  return async function requireAuth(
    request: FastifyRequest,
    _reply: FastifyReply
  ): Promise<void> {
    const rawSessionToken = request.cookies[config.SESSION_COOKIE_NAME];
    if (!rawSessionToken) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum açmanız gerekiyor.');
    }

    const sessionContext = await verifySessionByRawToken(pool, rawSessionToken);
    request.sessionContext = sessionContext;

    if (isStateChangingMethod(request.method)) {
      verifyRequestOrigin(
        {
          origin: request.headers.origin,
          referer: request.headers.referer,
        },
        config.ALLOWED_ORIGINS
      );

      verifySessionCsrfToken(
        request.headers['x-csrf-token'],
        sessionContext.csrfTokenHash
      );
    }
  };
}

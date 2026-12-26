import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import {
  isStateChangingMethod,
  verifyRequestOrigin,
  verifySessionCsrfToken,
} from '../../security/csrf.js';
import { AppError } from '../../security/errors.js';
import { verifyApiTokenByRawToken, verifySessionByRawToken } from './auth.service.js';
import type { SessionContext } from './auth.types.js';

declare module 'fastify' {
  interface FastifyRequest {
    sessionContext?: SessionContext;
  }
}

export function getCsrfCookieName(sessionCookieName: string): string {
  return `${sessionCookieName}_csrf`;
}

function normalizeRoutePath(rawUrl: string): string {
  const withoutQuery = rawUrl.split('?', 1)[0] ?? '/';
  const trimmed =
    withoutQuery.length > 1 && withoutQuery.endsWith('/')
      ? withoutQuery.slice(0, -1)
      : withoutQuery;
  if (trimmed.startsWith('/api/v1/')) {
    return trimmed.slice('/api/v1'.length);
  }
  if (trimmed === '/api/v1') {
    return '/';
  }
  return trimmed;
}

/**
 * Enforces Personal Access Token (PAT) scope intersection at the HTTP layer.
 * Underlying database FORCE RLS and role checks continue to apply, yielding
 * `effective_permissions = role_permissions ∩ token.scopes`.
 */
export function resolveRequiredScopesForPatRequest(
  method: string,
  rawUrl: string
): string[] | null {
  const upperMethod = method.toUpperCase();
  const routePath = normalizeRoutePath(rawUrl);

  // Identity introspection and API docs are allowed for any valid PAT
  if (
    (upperMethod === 'GET' || upperMethod === 'HEAD') &&
    (routePath === '/me' || routePath === '/openapi.json' || routePath === '/docs')
  ) {
    return null;
  }

  // PATs are lab-bound and cannot switch labs or log out browser sessions
  if (routePath.startsWith('/auth/')) {
    return [];
  }

  const isRead = upperMethod === 'GET' || upperMethod === 'HEAD';

  if (isRead) {
    if (routePath.startsWith('/ops/files')) {
      return ['file.download'];
    }
    if (routePath.startsWith('/analyses') || routePath.startsWith('/analytical-chemistry')) {
      return ['analysis.view'];
    }
    if (routePath.startsWith('/quality')) {
      return ['quality.review', 'quality.create', 'analysis.view'];
    }
    if (
      routePath.startsWith('/admin') ||
      routePath.startsWith('/integrations') ||
      routePath.startsWith('/scheduler') ||
      routePath.startsWith('/api-tokens')
    ) {
      return ['activity.access.manage', 'analysis.view'];
    }
    return [
      'analysis.view',
      'data.create',
      'data.edit',
      'file.download',
      'activity.create',
      'report.create',
      'quality.create',
    ];
  }

  // State-changing operations
  if (routePath.startsWith('/activities')) {
    if (routePath.includes('/members')) {
      return ['activity.members.manage'];
    }
    if (upperMethod === 'PATCH' || upperMethod === 'PUT') {
      return ['activity.access.manage', 'activity.create'];
    }
    return ['activity.create'];
  }

  if (routePath.startsWith('/analyses')) {
    if (routePath.endsWith('/cancel')) {
      return ['analysis.cancel'];
    }
    return ['analysis.run.standard', 'analysis.run.custom_script'];
  }

  if (routePath.startsWith('/quality')) {
    if (routePath.endsWith('/close')) {
      return ['quality.close'];
    }
    if (routePath.endsWith('/review') || routePath.endsWith('/approve')) {
      return ['quality.review'];
    }
    return ['quality.create'];
  }

  if (routePath.startsWith('/ops/files')) {
    if (upperMethod === 'DELETE' || routePath.endsWith('/archive')) {
      return ['file.archive'];
    }
    return ['file.upload'];
  }

  if (routePath.includes('/reports')) {
    if (routePath.endsWith('/approve')) {
      return ['report.approve'];
    }
    if (routePath.endsWith('/publish')) {
      return ['report.publish'];
    }
    if (upperMethod === 'PATCH' || upperMethod === 'PUT') {
      return ['report.edit'];
    }
    return ['report.create'];
  }

  if (
    routePath.startsWith('/admin') ||
    routePath.startsWith('/integrations') ||
    routePath.startsWith('/scheduler') ||
    routePath.startsWith('/api-tokens') ||
    routePath.startsWith('/compliance')
  ) {
    return ['activity.access.manage'];
  }

  if (upperMethod === 'DELETE') {
    return ['data.delete'];
  }
  if (upperMethod === 'PATCH' || upperMethod === 'PUT') {
    return ['data.edit', 'data.revise'];
  }
  return ['data.create'];
}

export function createRequireAuthPreHandler(pool: DbPool, config: AppConfig) {
  return async function requireAuth(
    request: FastifyRequest,
    _reply: FastifyReply
  ): Promise<void> {
    const authHeader = request.headers.authorization;
    if (typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)) {
      const rawBearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
      const tokenContext = await verifyApiTokenByRawToken(pool, rawBearerToken);
      request.sessionContext = tokenContext;

      const requiredAnyOf = resolveRequiredScopesForPatRequest(request.method, request.url);
      if (requiredAnyOf !== null) {
        const scopes = new Set(tokenContext.tokenScopes ?? []);
        const permitted = requiredAnyOf.some((scope) => scopes.has(scope));
        if (!permitted) {
          throw new AppError(
            403,
            'FORBIDDEN_TOKEN_SCOPE',
            `API anahtarı kapsamı (scopes) bu işlem için yeterli değil.${
              requiredAnyOf.length > 0 ? ` Gerekli kapsam: ${requiredAnyOf.join(' veya ')}.` : ''
            }`
          );
        }
      }
      // PAT requests authenticate via Authorization header and do not require CSRF cookies
      return;
    }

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

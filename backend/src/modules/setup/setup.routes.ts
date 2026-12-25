import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { verifyRequestOrigin } from '../../security/csrf.js';
import { AppError } from '../../security/errors.js';
import { getCsrfCookieName } from '../auth/auth.middleware.js';
import type { SessionContext } from '../auth/auth.types.js';
import { getSetupStatus, initializeInitialSetup } from './setup.service.js';

const InitializeSetupBodySchema = z.object({
  labName: z.string().trim().min(2, 'Laboratuvar adı en az 2 karakter olmalıdır.').max(160),
  labCode: z
    .string()
    .trim()
    .min(2, 'Laboratuvar kodu en az 2 karakter olmalıdır.')
    .max(32)
    .regex(
      /^[A-Za-z0-9_-]{2,32}$/,
      'Laboratuvar kodu yalnızca harf, rakam, tire (-) ve alt çizgi (_) içerebilir.'
    ),
  labDepartment: z.string().trim().min(2, 'Bölüm / birim adı en az 2 karakter olmalıdır.').max(160),
  labDescription: z.string().trim().max(500).nullable().optional(),
  disciplineKeys: z.array(z.string().trim().min(2).max(64)).max(20).optional(),
  adminFullName: z.string().trim().min(2, 'Yönetici adı soyadı en az 2 karakter olmalıdır.').max(160),
  adminEmail: z.string().trim().email('Geçerli bir e-posta adresi giriniz.').max(254),
  adminTitle: z.string().trim().max(120).nullable().optional(),
  adminPassword: z
    .string()
    .min(12, 'Yönetici parolası en az 12 karakter olmalıdır.')
    .max(128, 'Yönetici parolası en fazla 128 karakter olabilir.'),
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

const SETUP_RATE_WINDOW_MS = 60_000;
const SETUP_RATE_MAX_ATTEMPTS = 10;
const setupAttemptsByIp = new Map<string, number[]>();

export function resetSetupRateLimiterForTests(): void {
  setupAttemptsByIp.clear();
}

function enforceSetupInitializeRateLimit(ipAddress: string): void {
  const now = Date.now();
  const key = ipAddress || 'unknown';
  const prev = setupAttemptsByIp.get(key) ?? [];
  const recent = prev.filter((ts) => now - ts < SETUP_RATE_WINDOW_MS);
  if (recent.length >= SETUP_RATE_MAX_ATTEMPTS) {
    setupAttemptsByIp.set(key, recent);
    throw new AppError(
      429,
      'RATE_LIMITED',
      'Çok fazla ilk kurulum denemesi yapıldı. Lütfen bir dakika bekleyip tekrar deneyin.'
    );
  }
  recent.push(now);
  setupAttemptsByIp.set(key, recent);
}

export async function registerSetupRoutes(
  app: FastifyInstance,
  options: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const { pool, config } = options;

  app.get('/setup/status', async () => {
    return getSetupStatus(config);
  });

  app.post('/setup/initialize', async (request, reply) => {
    verifyRequestOrigin(
      {
        origin: request.headers.origin,
        referer: request.headers.referer,
      },
      config.ALLOWED_ORIGINS
    );

    enforceSetupInitializeRateLimit(request.ip);

    const parsed = InitializeSetupBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Geçersiz ilk kurulum bilgisi.'
      );
    }

    const result = await initializeInitialSetup(pool, config, {
      labName: parsed.data.labName,
      labCode: parsed.data.labCode,
      labDepartment: parsed.data.labDepartment,
      labDescription: parsed.data.labDescription ?? null,
      disciplineKeys: parsed.data.disciplineKeys,
      adminFullName: parsed.data.adminFullName,
      adminEmail: parsed.data.adminEmail,
      adminTitle: parsed.data.adminTitle ?? null,
      adminPassword: parsed.data.adminPassword,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'] ?? 'unknown',
    });

    setSessionCookies(
      reply,
      config,
      result.loginResult.rawSessionToken,
      result.loginResult.rawCsrfToken,
      result.loginResult.context.expiresAt
    );

    return reply.code(201).send({
      setupCompleted: true,
      lab: result.lab,
      enabledDisciplines: result.enabledDisciplines,
      enabledModules: result.enabledModules,
      session: serializeSessionResponse(
        result.loginResult.context,
        result.loginResult.rawCsrfToken
      ),
    });
  });
}

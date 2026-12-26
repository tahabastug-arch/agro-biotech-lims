import fs from 'node:fs/promises';
import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config/env.js';
import type { DbPool } from './db/pool.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { registerDatasetRoutes } from './modules/datasets/datasets.routes.js';
import { registerAnalysisRoutes } from './modules/analyses/analyses.routes.js';
import { registerElnRoutes } from './modules/eln/eln.routes.js';
import { registerEquipmentRoutes } from './modules/equipment/equipment.routes.js';
import { registerExperimentRoutes } from './modules/experiments/experiments.routes.js';
import { registerHealthRoutes } from './modules/health/health.routes.js';
import { registerAdminRoutes } from './modules/admin/admin.routes.js';
import { registerOpsRoutes } from './modules/ops/ops.routes.js';
import {
  getSanitizedRestoreRecoveryStatus,
  inspectAndInitializeRestoreRecoveryState,
  isRestoreInProgress,
  isRestoreRecoveryRequired,
} from './modules/ops/backup.service.js';
import { recordHttpRequestMetric } from './modules/ops/diagnostics.service.js';
import { recordSystemLog } from './modules/ops/logger.js';
import { registerInventoryRoutes } from './modules/inventory/inventory.routes.js';
import { registerLicenseRoutes } from './modules/licensing/license.routes.js';
import { registerFieldRoutes } from './modules/platform/fields.routes.js';
import { registerPlatformRegistryRoutes } from './modules/platform/platform-registry.routes.js';
import { registerUnitRoutes } from './modules/platform/units.routes.js';
import { registerAnalyticalChemistryIntegration } from './modules/analytical-chemistry/analytical-chemistry.integration.js';
import { registerAnalyticalChemistryRoutes } from './modules/analytical-chemistry/analytical-chemistry.routes.js';
import { registerPlantMaterialsIntegration } from './modules/plant-materials/plant-materials.integration.js';
import { registerPlantMaterialRoutes } from './modules/plant-materials/plant-materials.routes.js';
import { registerActivityRoutes } from './modules/activities/activities.routes.js';
import { registerComplianceRoutes } from './modules/compliance/compliance.routes.js';
import { registerImportRoutes } from './modules/imports/imports.routes.js';
import { registerInstrumentParserRoutes } from './modules/instrument-parsers/instrument-parsers.routes.js';
import { registerLabelRoutes } from './modules/labels/labels.routes.js';
import { registerNotificationRoutes } from './modules/notifications/notifications.routes.js';
import { registerProjectRoutes } from './modules/projects/projects.routes.js';
import { registerQualityRoutes } from './modules/quality/quality.routes.js';
import { registerSampleRoutes } from './modules/samples/samples.routes.js';
import { registerSetupRoutes } from './modules/setup/setup.routes.js';
import { registerWorkflowRoutes } from './modules/workflows/workflows.routes.js';
import { registerWorklistRoutes } from './modules/worklists/worklists.routes.js';
import { registerApiTokenRoutes } from './modules/api-tokens/api-tokens.routes.js';
import { registerIntegrationRoutes } from './modules/integrations/integrations.routes.js';
import { registerOpenApiRoutes } from './modules/openapi/openapi.routes.js';
import { createOpenApiRouteRegistry } from './modules/openapi/openapi.service.js';
import { registerResourceRoutes } from './modules/resources/resources.routes.js';
import { registerMolecularBiologyRoutes } from './modules/molecular-biology/molecular-biology.routes.js';
import { registerSchedulerRoutes } from './modules/scheduler/scheduler.routes.js';
import { AppError } from './security/errors.js';

function isAllowedDuringRestoreRecovery(method: string, rawUrl: string): boolean {
  const upperMethod = method.toUpperCase();
  const normalizedUrl = rawUrl.length > 1 && rawUrl.endsWith('/') ? rawUrl.slice(0, -1) : rawUrl;
  const unprefixed = normalizedUrl.startsWith('/api/v1/')
    ? normalizedUrl.slice('/api/v1'.length)
    : normalizedUrl === '/api/v1'
      ? '/'
      : normalizedUrl;

  if (upperMethod === 'OPTIONS') {
    return true;
  }

  if (upperMethod === 'GET' || upperMethod === 'HEAD') {
    if (
      unprefixed === '/version' ||
      unprefixed === '/health' ||
      unprefixed === '/health/live' ||
      unprefixed === '/health/ready' ||
      unprefixed === '/me' ||
      unprefixed === '/ops/backups' ||
      unprefixed === '/ops/backups/recovery-status'
    ) {
      return true;
    }
    if (normalizedUrl === '/' || normalizedUrl.startsWith('/assets/')) {
      return true;
    }
  }

  if (unprefixed.startsWith('/auth/')) {
    return true;
  }

  if (
    upperMethod === 'POST' &&
    /^\/ops\/backups\/[^/]+\/(verify|preflight|restore)$/.test(unprefixed)
  ) {
    return true;
  }

  return false;
}

export async function buildApp(options: {
  config: AppConfig;
  pool: DbPool;
}): Promise<FastifyInstance> {
  const { config, pool } = options;
  registerPlantMaterialsIntegration();
  registerAnalyticalChemistryIntegration();
  await inspectAndInitializeRestoreRecoveryState();

  const app = Fastify({
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 30 * 1024 * 1024,
    logger: config.NODE_ENV !== 'test'
      ? {
          level: 'info',
          redact: [
            'req.headers.cookie',
            'req.headers.authorization',
            'req.headers["x-csrf-token"]',
            'body.password',
            'body.adminPassword',
          ],
        }
      : false,
  });

  const openApiRouteRegistry = createOpenApiRouteRegistry();
  app.addHook('onRoute', (routeOptions) => {
    openApiRouteRegistry.recordRoute(routeOptions.method, routeOptions.url);
  });

  await app.register(fastifyCookie);

  app.addHook('onRequest', async (request) => {
    const rawUrl = request.url.split('?', 1)[0] ?? '/';
    if (rawUrl === '/health/live' || rawUrl === '/api/v1/health/live') {
      return;
    }
    if (isRestoreInProgress()) {
      if (
        request.method.toUpperCase() === 'POST' &&
        /^(?:\/api\/v1)?\/ops\/backups\/[^/]+\/restore\/?$/.test(rawUrl)
      ) {
        throw new AppError(
          409,
          'BACKUP_IN_PROGRESS',
          'Başka bir yedekleme veya geri yükleme işlemi devam ediyor.'
        );
      }
      throw new AppError(
        503,
        'RESTORE_IN_PROGRESS',
        'Sistem geri yükleme işlemi devam ediyor; lütfen işlem tamamlanana kadar bekleyin.'
      );
    }
    if (isRestoreRecoveryRequired()) {
      if (isAllowedDuringRestoreRecovery(request.method, rawUrl)) {
        return;
      }
      const recovery = getSanitizedRestoreRecoveryStatus();
      throw new AppError(
        503,
        'RESTORE_RECOVERY_REQUIRED',
        `Sistem kısmi geri yükleme kesintisi nedeniyle kurtarma modunda kilitlidir. Güvenlik yedeği (${recovery.safetyBackupId ?? 'bilinmiyor'}) ile geri yüklemeyi tamamlayın.`
      );
    }
  });

  app.addHook('onResponse', async (_request, reply) => {
    recordHttpRequestMetric(reply.statusCode, reply.elapsedTime);
  });

  await app.register(fastifyCors, {
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Accept', 'Authorization'],
    origin: (origin, cb) => {
      if (!origin || config.ALLOWED_ORIGINS.includes(origin)) {
        cb(null, true);
        return;
      }
      cb(new AppError(403, 'CORS_ORIGIN_DENIED', 'Origin izin listesinde değil.'), false);
    },
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        void recordSystemLog(pool, {
          level: 'error',
          module: 'http',
          action: `${request.method} ${request.routeOptions?.url || request.url}`,
          requestId: request.id,
          userId: request.sessionContext?.user.id ?? null,
          labId: request.sessionContext?.activeLab.id ?? null,
          errorCode: error.code,
          message: error.message,
        });
      }
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
    }

    const errMsg = error instanceof Error ? error.message : String(error);
    void recordSystemLog(pool, {
      level: 'fatal',
      module: 'http',
      action: `${request.method} ${request.routeOptions?.url || request.url}`,
      requestId: request.id,
      userId: request.sessionContext?.user.id ?? null,
      labId: request.sessionContext?.activeLab.id ?? null,
      errorCode: 'INTERNAL_SERVER_ERROR',
      message: errMsg,
    });

    if (config.NODE_ENV !== 'test') {
      app.log.error({ err: errMsg }, 'Unhandled application error');
    }

    return reply.code(500).send({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Beklenmeyen bir sunucu hatası oluştu.',
      },
    });
  });

  // Register routes at root (/health, /me, /projects, /samples, /experiments, /auth/*) and under /api/v1/*
  // to support both direct specification paths and versioned multi-client contracts.
  await app.register(async (rootScope) => {
    await registerHealthRoutes(rootScope, { pool });
    await registerSetupRoutes(rootScope, { pool, config });
    await registerAuthRoutes(rootScope, { pool, config });
    await registerProjectRoutes(rootScope, { pool, config });
    await registerActivityRoutes(rootScope, { pool, config });
    await registerSampleRoutes(rootScope, { pool, config });
    await registerExperimentRoutes(rootScope, { pool, config });
    await registerElnRoutes(rootScope, { pool, config });
    await registerInventoryRoutes(rootScope, { pool, config });
    await registerEquipmentRoutes(rootScope, { pool, config });
    await registerResourceRoutes(rootScope, { pool, config });
    await registerDatasetRoutes(rootScope, { pool, config });
    await registerAnalysisRoutes(rootScope, { pool, config });
    await registerPlantMaterialRoutes(rootScope, { pool, config });
    await registerMolecularBiologyRoutes(rootScope, { pool, config });
    await registerQualityRoutes(rootScope, { pool, config });
    await registerAdminRoutes(rootScope, { pool, config });
    await registerOpsRoutes(rootScope, { pool, config });
    await registerLicenseRoutes(rootScope, { pool, config });
    await registerWorkflowRoutes(rootScope, { pool, config });
    await registerPlatformRegistryRoutes(rootScope, { pool, config });
    await registerUnitRoutes(rootScope, { pool, config });
    await registerFieldRoutes(rootScope, { pool, config });
    await registerLabelRoutes(rootScope, { pool, config });
    await registerComplianceRoutes(rootScope, { pool, config });
    await registerNotificationRoutes(rootScope, { pool, config });
    await registerImportRoutes(rootScope, { pool, config });
    await registerWorklistRoutes(rootScope, { pool, config });
    await registerInstrumentParserRoutes(rootScope, { pool, config });
    await registerApiTokenRoutes(rootScope, { pool, config });
    await registerIntegrationRoutes(rootScope, { pool, config });
    await registerSchedulerRoutes(rootScope, { pool, config });
    await registerOpenApiRoutes(rootScope, {
      config,
      routeRegistry: openApiRouteRegistry,
      specUrl: '/openapi.json',
    });
  });

  await app.register(
    async (v1Scope) => {
      await registerHealthRoutes(v1Scope, { pool });
      await registerSetupRoutes(v1Scope, { pool, config });
      await registerAuthRoutes(v1Scope, { pool, config });
      await registerProjectRoutes(v1Scope, { pool, config });
      await registerActivityRoutes(v1Scope, { pool, config });
      await registerSampleRoutes(v1Scope, { pool, config });
      await registerExperimentRoutes(v1Scope, { pool, config });
      await registerElnRoutes(v1Scope, { pool, config });
      await registerInventoryRoutes(v1Scope, { pool, config });
      await registerEquipmentRoutes(v1Scope, { pool, config });
      await registerResourceRoutes(v1Scope, { pool, config });
      await registerDatasetRoutes(v1Scope, { pool, config });
      await registerAnalysisRoutes(v1Scope, { pool, config });
      await registerPlantMaterialRoutes(v1Scope, { pool, config });
      await registerAnalyticalChemistryRoutes(v1Scope, { pool, config });
      await registerMolecularBiologyRoutes(v1Scope, { pool, config });
      await registerQualityRoutes(v1Scope, { pool, config });
      await registerAdminRoutes(v1Scope, { pool, config });
      await registerOpsRoutes(v1Scope, { pool, config });
      await registerLicenseRoutes(v1Scope, { pool, config });
      await registerWorkflowRoutes(v1Scope, { pool, config });
      await registerPlatformRegistryRoutes(v1Scope, { pool, config });
      await registerUnitRoutes(v1Scope, { pool, config });
      await registerFieldRoutes(v1Scope, { pool, config });
      await registerLabelRoutes(v1Scope, { pool, config });
      await registerComplianceRoutes(v1Scope, { pool, config });
      await registerNotificationRoutes(v1Scope, { pool, config });
      await registerImportRoutes(v1Scope, { pool, config });
      await registerWorklistRoutes(v1Scope, { pool, config });
      await registerInstrumentParserRoutes(v1Scope, { pool, config });
      await registerApiTokenRoutes(v1Scope, { pool, config });
      await registerIntegrationRoutes(v1Scope, { pool, config });
      await registerSchedulerRoutes(v1Scope, { pool, config });
      await registerOpenApiRoutes(v1Scope, {
        config,
        routeRegistry: openApiRouteRegistry,
        specUrl: '/api/v1/openapi.json',
      });
    },
    { prefix: '/api/v1' }
  );

  const frontendDistDir = process.env.FRONTEND_DIST_DIR?.trim();
  if (config.DESKTOP_LOCAL_MODE && frontendDistDir) {
    const distRoot = path.resolve(frontendDistDir);
    const mimeByExt: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2',
    };

    app.get('/', async (_request, reply) => {
      const html = await fs.readFile(path.join(distRoot, 'index.html'));
      return reply.type('text/html; charset=utf-8').send(html);
    });

    app.get('/assets/*', async (request, reply) => {
      const wildcard = (request.params as { '*': string })['*'] || '';
      const targetPath = path.resolve(distRoot, 'assets', wildcard);
      const assetsRoot = path.resolve(distRoot, 'assets');
      if (!targetPath.startsWith(assetsRoot + path.sep)) {
        throw new AppError(403, 'FORBIDDEN_ASSET_PATH', 'Geçersiz dosya yolu.');
      }
      try {
        const bytes = await fs.readFile(targetPath);
        const ext = path.extname(targetPath).toLowerCase();
        return reply.type(mimeByExt[ext] ?? 'application/octet-stream').send(bytes);
      } catch {
        throw new AppError(404, 'ASSET_NOT_FOUND', 'Statik dosya bulunamadı.');
      }
    });
  }

  return app;
}

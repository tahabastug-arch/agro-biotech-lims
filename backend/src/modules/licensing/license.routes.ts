import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  getLegalNoticesPayload,
  getOpenSourceLicenseInfo,
} from './license.service.js';

export async function registerLicenseRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  app.get('/license/status', { preHandler: [requireAuth] }, async () => {
    return getOpenSourceLicenseInfo();
  });

  app.get('/license/legal', { preHandler: [requireAuth] }, async () => {
    return getLegalNoticesPayload();
  });
}

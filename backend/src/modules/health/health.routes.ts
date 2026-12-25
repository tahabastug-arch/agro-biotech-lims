import type { FastifyInstance } from 'fastify';
import { getReleaseVersionInfo } from '../../config/version.js';
import type { DbPool } from '../../db/pool.js';
import {
  isBackupOrRestoreInProgress,
  isRestoreRecoveryRequired,
} from '../ops/backup.service.js';
import { getReadinessStatus } from '../ops/diagnostics.service.js';

export async function registerHealthRoutes(
  app: FastifyInstance,
  options: { pool: DbPool }
): Promise<void> {
  const { pool } = options;

  app.get('/version', async (_request, reply) => {
    return reply.code(200).send(getReleaseVersionInfo());
  });

  app.get('/health/live', async (_request, reply) => {
    const ver = getReleaseVersionInfo();
    return reply.code(200).send({
      status: 'alive',
      service: 'agro-biotech-lims-api',
      version: ver.version,
      maintenanceActive: isBackupOrRestoreInProgress(),
      recoveryRequired: isRestoreRecoveryRequired(),
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/health/ready', async (_request, reply) => {
    const readiness = await getReadinessStatus(pool);
    return reply.code(readiness.status === 'ready' ? 200 : 503).send({
      ...readiness,
      service: 'agro-biotech-lims-api',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/health', async (_request, reply) => {
    try {
      const dbRes = await pool.query<{ ok: number }>('SELECT 1 AS ok');
      const dbHealthy = dbRes.rows[0]?.ok === 1;

      if (!dbHealthy) {
        return reply.code(503).send({
          status: 'degraded',
          service: 'agro-biotech-lims-api',
          database: 'unreachable',
          timestamp: new Date().toISOString(),
        });
      }

      return reply.code(200).send({
        status: 'ok',
        service: 'agro-biotech-lims-api',
        database: 'connected',
        timestamp: new Date().toISOString(),
      });
    } catch {
      return reply.code(503).send({
        status: 'degraded',
        service: 'agro-biotech-lims-api',
        database: 'error',
        timestamp: new Date().toISOString(),
      });
    }
  });
}

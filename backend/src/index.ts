import { buildApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDbPool, verifyRuntimeRoleSecurity } from './db/pool.js';
import { waitForBackupOrRestoreDrain } from './modules/ops/backup.service.js';
import {
  startBackgroundJobWorker,
  stopBackgroundJobWorker,
} from './modules/ops/jobs.service.js';

async function startServer(): Promise<void> {
  const config = loadConfig();
  const appPool = createDbPool(config.DATABASE_APP_URL, 10);

  try {
    const roleAudit = await verifyRuntimeRoleSecurity(appPool);
    console.log(
      `[security] Veritabanı çalışma rolü doğrulandı: role=${roleAudit.currentUser} ` +
        `(superuser=${roleAudit.isSuperuser}, bypassrls=${roleAudit.canBypassRls}, ownedTables=${roleAudit.ownedPublicTableCount})`
    );

    const app = await buildApp({ config, pool: appPool });
    const inProcessWorkerEnabled = process.env.ENABLE_IN_PROCESS_WORKER !== 'false';
    if (inProcessWorkerEnabled) {
      const workerStart = await startBackgroundJobWorker(appPool, { pollIntervalMs: 3000 });
      if (!workerStart.lockAcquired) {
        console.warn('[worker] Advisory lock başka bir worker tarafından tutuluyor; bu süreçte worker pasif kalacak.');
      } else if (workerStart.recoveredJobs > 0) {
        console.log(`[worker] Başlangıçta ${workerStart.recoveredJobs} adet yarım kalan görev kurtarıldı.`);
      }
    } else {
      console.log('[server] Arka plan iş kuyruğu harici worker servisine devredildi (ENABLE_IN_PROCESS_WORKER=false).');
    }

    const closeSignals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
    for (const sig of closeSignals) {
      process.once(sig, async () => {
        await app.close();
        const shutdown = await stopBackgroundJobWorker();
        if (!shutdown.drained) {
          console.warn(`[worker] Kapanış zaman aşımı: ${shutdown.inFlightRemaining} görev çalışır durumda kaldı.`);
        }
        const maintenanceDrained = await waitForBackupOrRestoreDrain(30_000);
        if (!maintenanceDrained) {
          console.warn('[backup] Kapanış zaman aşımı: yedekleme/geri yükleme işlemi tamamlanamadı.');
        }
        await appPool.end();
        process.exit(0);
      });
    }

    await app.listen({ host: config.HOST, port: config.PORT });
    console.log(`[server] Agro-Biotech LIMS API çalışıyor: http://${config.HOST}:${config.PORT}`);
  } catch (error) {
    await appPool.end();
    throw error;
  }
}

startServer().catch((err) => {
  console.error('[server] Başlatma hatası:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});

import { loadConfig } from './config/env.js';
import { createDbPool, verifyRuntimeRoleSecurity } from './db/pool.js';
import {
  startBackgroundJobWorker,
  stopBackgroundJobWorker,
} from './modules/ops/jobs.service.js';

async function startWorker(): Promise<void> {
  const config = loadConfig();
  const pollMsRaw = Number(process.env.WORKER_POLL_INTERVAL_MS);
  const pollIntervalMs =
    Number.isFinite(pollMsRaw) && pollMsRaw >= 500 && pollMsRaw <= 60_000
      ? Math.floor(pollMsRaw)
      : 3_000;

  const appPool = createDbPool(config.DATABASE_APP_URL, 5);

  try {
    const roleAudit = await verifyRuntimeRoleSecurity(appPool);
    console.log(
      `[worker] Veritabanı çalışma rolü doğrulandı: role=${roleAudit.currentUser} ` +
        `(superuser=${roleAudit.isSuperuser}, bypassrls=${roleAudit.canBypassRls})`
    );

    const workerStart = await startBackgroundJobWorker(appPool, { pollIntervalMs });
    if (!workerStart.lockAcquired) {
      console.warn('[worker] Advisory lock başka bir worker tarafından tutuluyor; bu süreç pasif kalacak.');
    } else {
      if (workerStart.recoveredJobs > 0) {
        console.log(`[worker] Başlangıçta ${workerStart.recoveredJobs} adet yarım kalan görev kurtarıldı.`);
      }
      console.log(`[worker] Agro-Biotech LIMS arka plan işçisi başlatıldı (poll=${pollIntervalMs}ms).`);
    }

    const shutdown = async (signal: NodeJS.Signals) => {
      console.log(`[worker] ${signal} alındı, zarif kapanış başlatılıyor...`);
      const drainResult = await stopBackgroundJobWorker();
      if (!drainResult.drained) {
        console.warn(`[worker] Kapanış zaman aşımı: ${drainResult.inFlightRemaining} görev çalışır durumda kaldı.`);
      }
      await appPool.end();
      process.exit(0);
    };

    process.once('SIGINT', () => void shutdown('SIGINT'));
    process.once('SIGTERM', () => void shutdown('SIGTERM'));
  } catch (error) {
    await appPool.end();
    throw error;
  }
}

startWorker().catch((err) => {
  console.error('[worker] Başlatma hatası:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});

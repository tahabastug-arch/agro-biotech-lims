import { loadConfig } from '../config/env.js';
import { runMigrations } from './migrate.js';
import { createDbPool } from './pool.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const migratePool = createDbPool(config.DATABASE_MIGRATE_URL, 2);

  try {
    const applied = await runMigrations(migratePool);
    if (applied.length === 0) {
      console.log('[migrations] Veritabanı şeması güncel (yeni migration yok).');
    } else {
      console.log(`[migrations] Uygulanan migration dosyaları (${applied.length}):`, applied.join(', '));
    }
  } finally {
    await migratePool.end();
  }
}

main().catch((err) => {
  console.error('[migrations] Hata:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});

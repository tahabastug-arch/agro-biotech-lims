import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbPool } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');
const MIGRATION_ADVISORY_LOCK_ID = 849201741;

export interface AppliedMigration {
  version: string;
  filename: string;
  checksum_sha256: string;
  applied_at: Date;
}

export async function runMigrations(
  migratePool: DbPool,
  migrationsDir = DEFAULT_MIGRATIONS_DIR
): Promise<string[]> {
  const client = await migratePool.connect();
  const newlyApplied: string[] = [];

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_ID]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        filename text NOT NULL UNIQUE,
        checksum_sha256 text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const existingRes = await client.query<AppliedMigration>(
      `SELECT version, filename, checksum_sha256, applied_at
       FROM public.schema_migrations
       ORDER BY version ASC`
    );
    const appliedByVersion = new Map<string, AppliedMigration>();
    for (const row of existingRes.rows) {
      appliedByVersion.set(row.version, row);
    }

    const entries = await readdir(migrationsDir);
    const sqlFiles = entries.filter((f) => f.endsWith('.sql')).sort();

    for (const filename of sqlFiles) {
      const version = filename.split('_')[0] ?? filename;
      const fullPath = path.join(migrationsDir, filename);
      const sqlContent = await readFile(fullPath, 'utf8');
      const checksum = createHash('sha256').update(sqlContent, 'utf8').digest('hex');

      const alreadyApplied = appliedByVersion.get(version);
      if (alreadyApplied) {
        if (alreadyApplied.checksum_sha256 !== checksum) {
          throw new Error(
            `MIGRATION INTEGRITY ERROR: Applied migration "${filename}" (version ${version}) ` +
              `checksum mismatch. Expected ${alreadyApplied.checksum_sha256}, found ${checksum}.`
          );
        }
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sqlContent);
        await client.query(
          `INSERT INTO public.schema_migrations (version, filename, checksum_sha256)
           VALUES ($1, $2, $3)`,
          [version, filename, checksum]
        );
        await client.query('COMMIT');
        newlyApplied.push(filename);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    return newlyApplied;
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    } catch {
      // Ignore unlock error on disconnect
    }
    client.release();
  }
}

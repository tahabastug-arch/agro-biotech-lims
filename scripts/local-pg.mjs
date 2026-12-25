import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../.pgdata/dev-cluster');

const PORT = Number(process.env.POSTGRES_PORT ?? 54329);
const SUPERUSER = process.env.POSTGRES_SUPERUSER ?? 'postgres';
const SUPERUSER_PW = process.env.POSTGRES_SUPERUSER_PASSWORD;
const OWNER_PW = process.env.LIMS_OWNER_PASSWORD;
const APP_PW = process.env.LIMS_APP_PASSWORD;

if (!SUPERUSER_PW || !OWNER_PW || !APP_PW) {
  console.error(
    '[local-pg] Missing required environment variables: POSTGRES_SUPERUSER_PASSWORD, LIMS_OWNER_PASSWORD, LIMS_APP_PASSWORD.\n' +
      'Copy .env.example to .env first (cp .env.example .env) and run via `npm run db:local`.',
  );
  process.exit(1);
}

async function main() {
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });

  const pgCluster = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: SUPERUSER,
    password: SUPERUSER_PW,
    port: PORT,
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
  });

  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
    console.log('[local-pg] Initializing local PostgreSQL cluster in .pgdata/dev-cluster...');
    await pgCluster.initialise();
  }

  console.log(`[local-pg] Starting PostgreSQL on 127.0.0.1:${PORT}...`);
  await pgCluster.start();

  const adminClient = new pg.Client({
    host: '127.0.0.1',
    port: PORT,
    user: SUPERUSER,
    password: SUPERUSER_PW,
    database: 'postgres',
  });
  await adminClient.connect();

  try {
    const escapedOwnerPw = OWNER_PW.replace(/'/g, "''");
    const escapedAppPw = APP_PW.replace(/'/g, "''");

    await adminClient.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_owner') THEN
          CREATE ROLE lims_owner LOGIN PASSWORD '${escapedOwnerPw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        ELSE
          ALTER ROLE lims_owner WITH LOGIN PASSWORD '${escapedOwnerPw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_app') THEN
          CREATE ROLE lims_app LOGIN PASSWORD '${escapedAppPw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        ELSE
          ALTER ROLE lims_app WITH LOGIN PASSWORD '${escapedAppPw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END
      $$;
    `);

    const dbName = 'agro_lims_dev';
    const existsRes = await adminClient.query(
      `SELECT 1 FROM pg_database WHERE datname = $1`,
      [dbName],
    );
    if ((existsRes.rowCount ?? 0) === 0) {
      await adminClient.query(`CREATE DATABASE ${dbName} OWNER lims_owner`);
    } else {
      await adminClient.query(`ALTER DATABASE ${dbName} OWNER TO lims_owner`);
    }
    await adminClient.query(`REVOKE ALL ON DATABASE ${dbName} FROM PUBLIC`);
    await adminClient.query(`GRANT CONNECT ON DATABASE ${dbName} TO lims_owner, lims_app`);

    console.log('[local-pg] Development database agro_lims_dev and roles (lims_owner, lims_app) ready.');
  } finally {
    await adminClient.end();
  }

  const shutdown = async () => {
    console.log('\n[local-pg] Stopping PostgreSQL cluster...');
    await pgCluster.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[local-pg] Fatal error:', err);
  process.exit(1);
});

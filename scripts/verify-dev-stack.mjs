import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dataDir = path.resolve(rootDir, '.pgdata/dev-cluster');

const PG_PORT = Number(process.env.POSTGRES_PORT ?? 54329);
const BACKEND_PORT = Number(process.env.PORT ?? 4000);
const FRONTEND_PORT = 5173;
const SUPERUSER = process.env.POSTGRES_SUPERUSER ?? 'postgres';
const SUPERUSER_PW = process.env.POSTGRES_SUPERUSER_PASSWORD;
const OWNER_PW = process.env.LIMS_OWNER_PASSWORD;
const APP_PW = process.env.LIMS_APP_PASSWORD;

// Matches backend/src/db/seed-dev.ts development seed account & password
const SEED_PI_EMAIL = 'aylin.kaya@agrobiotech.local';
const SEED_USER_PASSWORD = process.env.DEV_SEED_USER_PASSWORD ?? 'BiotechLab!2026';

if (!SUPERUSER_PW || !OWNER_PW || !APP_PW) {
  console.error(
    '[verify] Missing required environment variables: POSTGRES_SUPERUSER_PASSWORD, LIMS_OWNER_PASSWORD, LIMS_APP_PASSWORD.\n' +
      'Copy .env.example to .env first (cp .env.example .env) and run via `npm run verify:stack`.',
  );
  process.exit(1);
}

function runCmd(cmd, args, cwd = rootDir, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...extraEnv },
      stdio: 'inherit',
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  const pgCluster = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: SUPERUSER,
    password: SUPERUSER_PW,
    port: PG_PORT,
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
  });

  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
    console.log('[verify] Initializing local PostgreSQL cluster...');
    await pgCluster.initialise();
  }

  console.log(`[verify] Starting PostgreSQL on 127.0.0.1:${PG_PORT}...`);
  await pgCluster.start();

  const processes = [];
  const cleanup = async () => {
    for (const p of processes) {
      if (!p.killed) p.kill('SIGTERM');
    }
    try {
      await pgCluster.stop();
    } catch {
      // ignore
    }
  };

  try {
    const adminClient = new pg.Client({
      host: '127.0.0.1',
      port: PG_PORT,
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
    } finally {
      await adminClient.end();
    }

    const frontendOrigin = `http://127.0.0.1:${FRONTEND_PORT}`;
    const devEnv = {
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: String(BACKEND_PORT),
      ALLOWED_ORIGINS: `http://localhost:${FRONTEND_PORT},${frontendOrigin}`,
      DATABASE_MIGRATE_URL: `postgres://lims_owner:${encodeURIComponent(OWNER_PW)}@127.0.0.1:${PG_PORT}/agro_lims_dev`,
      DATABASE_APP_URL: `postgres://lims_app:${encodeURIComponent(APP_PW)}@127.0.0.1:${PG_PORT}/agro_lims_dev`,
      DEV_SEED_USER_PASSWORD: SEED_USER_PASSWORD,
    };

    console.log('[verify] Running migrations on agro_lims_dev...');
    await runCmd('npm', ['run', 'db:migrate'], rootDir, devEnv);

    console.log('[verify] Seeding development data on agro_lims_dev...');
    await runCmd('npm', ['run', 'db:seed:dev'], rootDir, devEnv);

    console.log(`[verify] Starting backend API server on 127.0.0.1:${BACKEND_PORT}...`);
    const backendProc = spawn('npm', ['--workspace=backend', 'run', 'start'], {
      cwd: rootDir,
      env: { ...process.env, ...devEnv },
      stdio: 'inherit',
    });
    processes.push(backendProc);

    console.log(`[verify] Starting frontend Vite server on ${frontendOrigin}...`);
    const frontendProc = spawn(
      'npx',
      ['--workspace=frontend', 'vite', '--host', '127.0.0.1', '--port', String(FRONTEND_PORT)],
      {
        cwd: rootDir,
        env: {
          ...process.env,
          PORT: String(BACKEND_PORT),
          VITE_DEV_API_PROXY_TARGET: `http://127.0.0.1:${BACKEND_PORT}`,
        },
        stdio: 'inherit',
      },
    );
    processes.push(frontendProc);

    const healthRes = await waitForHttp(`http://127.0.0.1:${BACKEND_PORT}/api/v1/health`);
    const healthBody = await healthRes.json();
    console.log('[verify] Backend /api/v1/health response:', JSON.stringify(healthBody));

    const frontendRes = await waitForHttp(`${frontendOrigin}/`);
    const html = await frontendRes.text();
    if (!html.includes('Agro-Biotech LIMS')) {
      throw new Error('Frontend HTML did not contain expected title (Agro-Biotech LIMS)');
    }
    console.log(`[verify] Frontend HTTP 200 verified at ${frontendOrigin}/`);

    const proxyHealthRes = await waitForHttp(`${frontendOrigin}/api/v1/health`);
    const proxyHealthBody = await proxyHealthRes.json();
    if (proxyHealthBody.status !== 'ok') {
      throw new Error('Vite same-origin /api/v1/health proxy check did not return status=ok');
    }
    console.log('[verify] Vite same-origin proxy /api/v1/health verified.');

    const loginRes = await fetch(`${frontendOrigin}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: frontendOrigin,
      },
      body: JSON.stringify({
        email: SEED_PI_EMAIL,
        password: SEED_USER_PASSWORD,
      }),
    });
    if (!loginRes.ok) {
      throw new Error(`Login failed with status ${loginRes.status}`);
    }
    const setCookies =
      typeof loginRes.headers.getSetCookie === 'function'
        ? loginRes.headers.getSetCookie()
        : [loginRes.headers.get('set-cookie')].filter(Boolean);
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
    const loginData = await loginRes.json();
    console.log(
      '[verify] Authenticated as:',
      loginData.user.email,
      'Active Lab:',
      loginData.activeLab?.code,
      'Memberships count:',
      loginData.memberships.length,
    );

    const projectsRes = await fetch(`${frontendOrigin}/api/v1/projects`, {
      headers: { cookie: cookieHeader },
    });
    if (!projectsRes.ok) {
      throw new Error(`GET /api/v1/projects failed with status ${projectsRes.status}`);
    }
    const projectsData = await projectsRes.json();
    console.log(
      '[verify] Visible projects in active lab:',
      projectsData.projects.map((p) => `${p.code} (${p.accessLevel})`).join(', '),
    );

    console.log('[verify] Full stack verification succeeded.');
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error('[verify] Error:', err);
  process.exit(1);
});

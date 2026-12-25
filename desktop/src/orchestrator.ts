import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { ensureUserDataDirectories, type DesktopPaths } from './paths.js';
import { allocateLoopbackPort } from './ports.js';
import { DESKTOP_DB_NAME, PostgresClusterManager } from './postgres-manager.js';
import { loadOrInitializeSecrets, redactSecrets, type DesktopSecrets, type SecretProtector } from './secrets.js';

export type DesktopLifecyclePhase =
  | 'starting'
  | 'preparing_database'
  | 'checking_migrations'
  | 'ready'
  | 'stopping'
  | 'stopped'
  | 'error';

export interface DesktopStatusSnapshot {
  phase: DesktopLifecyclePhase;
  message: string;
  backendUrl: string | null;
  postgresPort: number | null;
  backendPort: number | null;
  errorCode: string | null;
  canRetry: boolean;
}

export interface PersistedSetupState {
  clusterInitialized: boolean;
  rolesProvisioned: boolean;
  migrationsApplied: boolean;
  lastMigrationVersion: string | null;
  updatedAt: string;
}

export class DesktopOrchestrator extends EventEmitter {
  private readonly pgManager: PostgresClusterManager;
  private backendProcess: ChildProcess | null = null;
  private secrets: DesktopSecrets | null = null;
  private currentMigrationNumber: number | null = null;
  private isShuttingDown = false;
  private startPromise: Promise<DesktopStatusSnapshot> | null = null;
  private status: DesktopStatusSnapshot = {
    phase: 'starting',
    message: 'Başlatılıyor...',
    backendUrl: null,
    postgresPort: null,
    backendPort: null,
    errorCode: null,
    canRetry: false,
  };

  constructor(
    private readonly paths: DesktopPaths,
    private readonly secretProtector: SecretProtector,
    private readonly options?: {
      preferredPostgresPort?: number;
      preferredBackendPort?: number;
      runMigrationsFn?: (migrateUrl: string, migrationsDir: string) => Promise<string | null>;
      seedInitialDataFn?: (migrateUrl: string) => Promise<void>;
    }
  ) {
    super();
    this.pgManager = new PostgresClusterManager(paths);
  }

  public getStatus(): DesktopStatusSnapshot {
    return { ...this.status };
  }

  public getPostgresManager(): PostgresClusterManager {
    return this.pgManager;
  }

  public getBackendPid(): number | null {
    return this.backendProcess?.pid ?? null;
  }

  public getCurrentMigrationNumber(): number | null {
    return this.currentMigrationNumber;
  }

  public buildDatabaseUrls(pgPort: number): {
    appUrl: string;
    migrateUrl: string;
    backupUrl: string;
  } {
    if (!this.secrets) {
      throw new Error('SECRETS_NOT_LOADED');
    }
    const enc = encodeURIComponent;
    return {
      appUrl: `postgres://lims_app:${enc(this.secrets.limsAppPassword)}@127.0.0.1:${pgPort}/${DESKTOP_DB_NAME}`,
      migrateUrl: `postgres://lims_owner:${enc(this.secrets.limsOwnerPassword)}@127.0.0.1:${pgPort}/${DESKTOP_DB_NAME}`,
      backupUrl: `postgres://postgres:${enc(this.secrets.postgresSuperuserPassword)}@127.0.0.1:${pgPort}/${DESKTOP_DB_NAME}`,
    };
  }

  private updateStatus(patch: Partial<DesktopStatusSnapshot>): void {
    const safeMessage = patch.message ? redactSecrets(patch.message, this.secrets) : this.status.message;
    this.status = {
      ...this.status,
      ...patch,
      message: safeMessage,
    };
    this.emit('status', this.getStatus());
  }

  private async readSetupState(): Promise<PersistedSetupState> {
    try {
      const raw = await fs.readFile(this.paths.setupStateFile, 'utf8');
      return JSON.parse(raw) as PersistedSetupState;
    } catch {
      return {
        clusterInitialized: false,
        rolesProvisioned: false,
        migrationsApplied: false,
        lastMigrationVersion: null,
        updatedAt: new Date().toISOString(),
      };
    }
  }

  private async writeSetupState(patch: Partial<PersistedSetupState>): Promise<void> {
    const current = await this.readSetupState();
    const next: PersistedSetupState = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    const tmp = `${this.paths.setupStateFile}.tmp-${Date.now()}`;
    await fs.writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.paths.setupStateFile);
  }

  private async verifyAndApplyMigrations(migrateUrl: string, backupUrl: string): Promise<string | null> {
    const files = (await fs.readdir(this.paths.backendMigrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const maxBundledVersion = files.length > 0 ? files[files.length - 1]!.split('_')[0]! : null;

    const client = new pg.Client({ connectionString: migrateUrl });
    await client.connect();
    try {
      const tableCheck = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
           WHERE table_schema = 'public' AND table_name = 'schema_migrations'
         ) AS exists`
      );
      if (tableCheck.rows[0]?.exists) {
        const verRes = await client.query<{ max_ver: string | null }>(
          `SELECT max(version) AS max_ver FROM public.schema_migrations`
        );
        const dbMaxVer = verRes.rows[0]?.max_ver ?? null;
        if (dbMaxVer && maxBundledVersion && dbMaxVer > maxBundledVersion) {
          throw new Error(
            `INCOMPATIBLE_SCHEMA_VERSION: Veritabanı şema sürümü (${dbMaxVer}) bu uygulama sürümünün desteklediği şemadan (${maxBundledVersion}) daha yeni. Veri kaybını önlemek için kontrolsüz downgrade engellendi.`
          );
        }
      }
    } finally {
      await client.end();
    }

    if (this.options?.runMigrationsFn) {
      return this.options.runMigrationsFn(migrateUrl, this.paths.backendMigrationsDir);
    }

    // Default migration execution using backend's compiled migrate module
    const migrateModPath = path.resolve(path.dirname(this.paths.backendEntryFile), 'db', 'migrate.js');
    const { runMigrations } = (await import(migrateModPath)) as {
      runMigrations: (pool: pg.Pool, dir?: string) => Promise<void>;
    };
    const pool = new pg.Pool({ connectionString: migrateUrl, max: 2 });
    try {
      await runMigrations(pool, this.paths.backendMigrationsDir);
      const verRes = await pool.query<{ max_ver: string | null }>(
        `SELECT max(version) AS max_ver FROM public.schema_migrations`
      );
      const userCountRes = await pool.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM public.users`);
      if ((userCountRes.rows[0]?.cnt ?? 0) === 0) {
        if (this.options?.seedInitialDataFn) {
          await this.options.seedInitialDataFn(migrateUrl);
        } else if (process.env.AGRO_LIMS_SEED_DEMO_ON_EMPTY === 'true') {
          const seedModPath = path.resolve(path.dirname(this.paths.backendEntryFile), 'db', 'seed-dev.js');
          const { seedDevelopmentData } = (await import(seedModPath)) as {
            seedDevelopmentData: (pool: pg.Pool) => Promise<unknown>;
          };
          await seedDevelopmentData(pool);
          const superClient = new pg.Client({ connectionString: backupUrl });
          await superClient.connect();
          try {
            await superClient.query(
              `UPDATE public.users SET is_platform_admin = true
               WHERE id IN (SELECT user_id FROM public.lab_memberships WHERE role = 'principal_investigator')`
            );
          } finally {
            await superClient.end();
          }
        }
      }
      return verRes.rows[0]?.max_ver ?? maxBundledVersion;
    } finally {
      await pool.end();
    }
  }

  private async spawnAndWaitForBackend(pgPort: number): Promise<number> {
    const urls = this.buildDatabaseUrls(pgPort);
    const backendPort = await allocateLoopbackPort(this.options?.preferredBackendPort ?? 4173, [pgPort]);
    const origin = `http://127.0.0.1:${backendPort}`;

    const env: NodeJS.ProcessEnv = {
      PATH: `${this.paths.pgBinDir}:/usr/bin:/bin`,
      DYLD_LIBRARY_PATH: this.paths.pgLibDir,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      DESKTOP_LOCAL_MODE: 'true',
      HOST: '127.0.0.1',
      PORT: String(backendPort),
      ALLOWED_ORIGINS: origin,
      ENABLE_IN_PROCESS_WORKER: 'true',
      DATABASE_APP_URL: urls.appUrl,
      DATABASE_MIGRATE_URL: urls.migrateUrl,
      DATABASE_BACKUP_URL: urls.backupUrl,
      SESSION_HMAC_SECRET: this.secrets!.sessionHmacSecret,
      STORAGE_LOCAL_ROOT: this.paths.storageDir,
      BACKUP_LOCAL_ROOT: this.paths.backupsDir,
      PG_DUMP_BIN: path.join(this.paths.pgBinDir, 'pg_dump'),
      PG_RESTORE_BIN: path.join(this.paths.pgBinDir, 'pg_restore'),
      FRONTEND_DIST_DIR: this.paths.frontendDistDir,
    };

    const logFile = await fs.open(path.join(this.paths.logsDir, 'backend.log'), 'a', 0o600);
    const child = spawn(process.execPath, [this.paths.backendEntryFile], {
      cwd: this.paths.userDataRoot,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      const safe = redactSecrets(chunk.toString('utf8'), this.secrets);
      void logFile.write(safe).catch(() => undefined);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const safe = redactSecrets(chunk.toString('utf8'), this.secrets);
      void logFile.write(safe).catch(() => undefined);
    });

    child.once('exit', (code, signal) => {
      void logFile.close().catch(() => undefined);
      if (this.backendProcess === child) {
        this.backendProcess = null;
        if (!this.isShuttingDown && this.status.phase === 'ready') {
          this.updateStatus({
            phase: 'error',
            message: `Arka plan sunucu süreci beklenmedik biçimde kapandı (kod=${code ?? 'null'}, sinyal=${signal ?? 'null'}).`,
            backendUrl: null,
            errorCode: 'BACKEND_PROCESS_CRASHED',
            canRetry: true,
          });
        }
      }
    });

    this.backendProcess = child;

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (!this.backendProcess || this.backendProcess.exitCode !== null) {
        throw new Error('BACKEND_EARLY_EXIT: Backend sunucusu hazır olmadan kapandı.');
      }
      try {
        const res = await fetch(`${origin}/health/ready`);
        if (res.ok) {
          return backendPort;
        }
        if (res.status === 503) {
          const body = (await res.json().catch(() => null)) as { recoveryRequired?: boolean } | null;
          if (body?.recoveryRequired === true) {
            return backendPort;
          }
        }
      } catch {
        // Not ready yet
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    throw new Error('BACKEND_HEALTHCHECK_TIMEOUT: Backend sunucusu zaman aşımı içinde hazır duruma geçemedi.');
  }

  public async start(): Promise<DesktopStatusSnapshot> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async startInternal(): Promise<DesktopStatusSnapshot> {
    this.isShuttingDown = false;
    try {
      this.updateStatus({
        phase: 'starting',
        message: 'Başlatılıyor...',
        errorCode: null,
        canRetry: false,
      });

      await ensureUserDataDirectories(this.paths);
      this.secrets = await loadOrInitializeSecrets(this.paths.secretsDir, this.secretProtector);

      this.updateStatus({
        phase: 'preparing_database',
        message: 'Veritabanı hazırlanıyor...',
      });

      await this.pgManager.verifyRuntimeBinaries();
      await this.pgManager.ensureClusterInitialized(this.secrets);
      await this.writeSetupState({ clusterInitialized: true });

      const pgPort = await this.pgManager.startCluster({
        preferredPort: this.options?.preferredPostgresPort,
      });
      this.updateStatus({ postgresPort: pgPort });

      await this.pgManager.waitForReadyAndProvision(this.secrets);
      await this.writeSetupState({ rolesProvisioned: true });

      this.updateStatus({
        phase: 'checking_migrations',
        message: 'Migration kontrol ediliyor...',
      });

      const urls = this.buildDatabaseUrls(pgPort);
      const latestMigration = await this.verifyAndApplyMigrations(urls.migrateUrl, urls.backupUrl);
      if (latestMigration) {
        const parsedMig = Number.parseInt(latestMigration, 10);
        this.currentMigrationNumber = Number.isFinite(parsedMig) ? parsedMig : null;
      }
      await this.writeSetupState({
        migrationsApplied: true,
        lastMigrationVersion: latestMigration,
      });

      const backendPort = await this.spawnAndWaitForBackend(pgPort);
      const backendUrl = `http://127.0.0.1:${backendPort}`;

      this.updateStatus({
        phase: 'ready',
        message: 'Hazır',
        backendPort,
        backendUrl,
        errorCode: null,
        canRetry: false,
      });

      return this.getStatus();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const codeMatch = rawMsg.match(/^([A-Z0-9_]+):/);
      const errorCode = codeMatch ? codeMatch[1]! : 'DESKTOP_STARTUP_ERROR';
      await this.stopBackendProcess(5_000).catch(() => undefined);
      await this.pgManager.stopCluster().catch(() => undefined);

      this.updateStatus({
        phase: 'error',
        message: `Hata / kurtarma gerekli: ${redactSecrets(rawMsg, this.secrets)}`,
        backendUrl: null,
        errorCode,
        canRetry: errorCode !== 'PGDATA_CORRUPTED' && errorCode !== 'INCOMPATIBLE_SCHEMA_VERSION',
      });
      throw err;
    }
  }

  private async stopBackendProcess(timeoutMs = 12_000): Promise<void> {
    const child = this.backendProcess;
    if (!child || child.exitCode !== null) {
      this.backendProcess = null;
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const onExit = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        if (settled) return;
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already exited
        }
      }, timeoutMs);
      child.once('exit', onExit);
      try {
        child.kill('SIGTERM');
      } catch {
        onExit();
      }
    });

    this.backendProcess = null;
  }

  /**
   * Controlled shutdown sequence:
   * 1. Stop accepting new actions (`phase = 'stopping'`).
   * 2. Send SIGTERM to backend (which stops worker polling, drains/aborts active jobs,
   *    closes Fastify HTTP server, and releases DB pool).
   * 3. Only AFTER backend & worker have terminated, stop PostgreSQL cluster cleanly.
   */
  public async shutdown(): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.updateStatus({
      phase: 'stopping',
      message: 'Uygulama ve yerel servisler güvenli biçimde kapatılıyor...',
    });

    let backendStopTimeoutMs = 12_000;
    if (this.status.backendUrl) {
      try {
        const res = await fetch(`${this.status.backendUrl}/health/live`, {
          signal: AbortSignal.timeout(500),
        });
        if (res.ok) {
          const live = (await res.json()) as { maintenanceActive?: boolean };
          if (live.maintenanceActive) {
            backendStopTimeoutMs = 45_000;
          }
        }
      } catch {
        // Proceed with default shutdown timeout
      }
    }

    await this.stopBackendProcess(backendStopTimeoutMs);
    await this.pgManager.stopCluster();

    this.updateStatus({
      phase: 'stopped',
      message: 'Durduruldu',
      backendUrl: null,
      postgresPort: null,
      backendPort: null,
    });
  }
}

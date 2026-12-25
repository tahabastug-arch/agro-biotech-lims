import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import type { DesktopPaths } from './paths.js';
import { allocateLoopbackPort } from './ports.js';
import type { DesktopSecrets } from './secrets.js';

const execFileAsync = promisify(execFile);

export const REQUIRED_PG_BINARIES = [
  'initdb',
  'pg_ctl',
  'postgres',
  'psql',
  'pg_dump',
  'pg_restore',
] as const;

export const DESKTOP_DB_NAME = 'agro_lims_desktop';

export interface PostgresRuntimeVerification {
  version: string;
  binaries: Record<(typeof REQUIRED_PG_BINARIES)[number], string>;
}

export type ClusterDataState = 'uninitialized' | 'initialized' | 'corrupted';

export class PostgresClusterManager {
  private activePort: number | null = null;
  private startedByThisInstance = false;

  constructor(private readonly paths: DesktopPaths) {}

  private buildPgEnv(): NodeJS.ProcessEnv {
    return {
      PATH: `${this.paths.pgBinDir}:/usr/bin:/bin`,
      DYLD_LIBRARY_PATH: this.paths.pgLibDir,
      PGSHAREDIR: this.paths.pgShareDir,
      LC_ALL: 'C',
      LANG: 'C',
      HOME: os.tmpdir(),
    };
  }

  public getPort(): number | null {
    return this.activePort;
  }

  private getOwnerMarkerPath(): string {
    return path.join(this.paths.stateDir, 'pg-owner.json');
  }

  private async readPostmasterPid(): Promise<number | null> {
    try {
      const pidRaw = await fs.readFile(path.join(this.paths.pgDataDir, 'postmaster.pid'), 'utf8');
      const pid = Number(pidRaw.split('\n')[0]?.trim());
      return Number.isInteger(pid) && pid > 1 ? pid : null;
    } catch {
      return null;
    }
  }

  private async writeOwnerMarker(port: number): Promise<void> {
    await fs.mkdir(this.paths.stateDir, { recursive: true, mode: 0o700 });
    const pid = await this.readPostmasterPid();
    const payload = {
      startedBy: 'agro-biotech-lims-desktop',
      pgDataDir: this.paths.pgDataDir,
      pid,
      port,
      startedAt: new Date().toISOString(),
    };
    await fs.writeFile(this.getOwnerMarkerPath(), JSON.stringify(payload, null, 2), { mode: 0o600 });
  }

  private async removeOwnerMarker(): Promise<void> {
    await fs.unlink(this.getOwnerMarkerPath()).catch(() => undefined);
  }

  public simulateCrashAbandonClusterForTest(): void {
    this.activePort = null;
    this.startedByThisInstance = false;
  }

  public async verifyRuntimeBinaries(): Promise<PostgresRuntimeVerification> {
    const binaries = {} as Record<(typeof REQUIRED_PG_BINARIES)[number], string>;
    const versions = new Set<string>();

    for (const binName of REQUIRED_PG_BINARIES) {
      const fullPath = path.join(this.paths.pgBinDir, binName);
      try {
        await fs.access(fullPath, fs.constants.X_OK);
      } catch {
        throw new Error(`PG_BINARY_MISSING: Paketlenmiş PostgreSQL aracı bulunamadı: ${fullPath}`);
      }
      const { stdout } = await execFileAsync(fullPath, ['--version'], {
        env: this.buildPgEnv(),
        timeout: 10_000,
      });
      const out = stdout.trim();
      const match = out.match(/\(PostgreSQL\)\s+(16\.\d+)/);
      if (!match) {
        throw new Error(`PG_VERSION_INVALID: ${binName} PostgreSQL 16 sürümü değil (${out}).`);
      }
      versions.add(match[1]!);
      binaries[binName] = fullPath;
    }

    if (versions.size !== 1) {
      throw new Error(
        `PG_VERSION_MISMATCH: PostgreSQL araçları farklı sürümlerden geliyor (${[...versions].join(', ')}).`
      );
    }

    return {
      version: [...versions][0]!,
      binaries,
    };
  }

  public async inspectClusterState(): Promise<ClusterDataState> {
    let entries: string[] = [];
    try {
      entries = await fs.readdir(this.paths.pgDataDir);
    } catch {
      return 'uninitialized';
    }

    const visibleEntries = entries.filter((e) => !e.startsWith('.'));
    if (visibleEntries.length === 0) {
      return 'uninitialized';
    }

    try {
      const pgVerRaw = (await fs.readFile(path.join(this.paths.pgDataDir, 'PG_VERSION'), 'utf8')).trim();
      if (pgVerRaw !== '16') {
        return 'corrupted';
      }
      await fs.access(path.join(this.paths.pgDataDir, 'global', 'pg_control'), fs.constants.R_OK);
      await fs.access(path.join(this.paths.pgDataDir, 'postgresql.conf'), fs.constants.R_OK);
      await fs.access(path.join(this.paths.pgDataDir, 'pg_hba.conf'), fs.constants.R_OK);
      return 'initialized';
    } catch {
      return 'corrupted';
    }
  }

  /**
   * Initializes the PostgreSQL 16 cluster if `pgdata` is empty.
   * NEVER overwrites or deletes a non-empty or corrupted `pgdata` directory.
   */
  public async ensureClusterInitialized(secrets: DesktopSecrets): Promise<{ initializedNewCluster: boolean }> {
    const state = await this.inspectClusterState();
    if (state === 'corrupted') {
      throw new Error(
        'PGDATA_CORRUPTED: Veri dizininde eksik veya uyumsuz PostgreSQL kümesi tespit edildi. Kullanıcı verilerini korumak için otomatik silme/initdb engellendi.'
      );
    }
    if (state === 'initialized') {
      return { initializedNewCluster: false };
    }

    await fs.mkdir(this.paths.pgDataDir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.paths.pgDataDir, 0o700);

    const pwTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agrolims-pw-'));
    const pwFile = path.join(pwTmpDir, `pw-${randomBytes(8).toString('hex')}`);
    try {
      await fs.writeFile(pwFile, `${secrets.postgresSuperuserPassword}\n`, { mode: 0o600 });
      const initdbBin = path.join(this.paths.pgBinDir, 'initdb');
      await execFileAsync(
        initdbBin,
        [
          '-D',
          this.paths.pgDataDir,
          '-U',
          'postgres',
          '--encoding=UTF8',
          '--locale=C',
          '--auth-local=scram-sha-256',
          '--auth-host=scram-sha-256',
          `--pwfile=${pwFile}`,
        ],
        {
          env: this.buildPgEnv(),
          timeout: 30_000,
        }
      );

      // Enforce strict loopback-only & SCRAM configuration in pg_hba.conf and postgresql.conf
      const hbaContent = [
        '# Agro-Biotech LIMS Desktop — Loopback SCRAM-SHA-256 Only',
        'local   all             all                                     scram-sha-256',
        'host    all             all             127.0.0.1/32            scram-sha-256',
        '',
      ].join('\n');
      await fs.writeFile(path.join(this.paths.pgDataDir, 'pg_hba.conf'), hbaContent, { mode: 0o600 });

      const confPath = path.join(this.paths.pgDataDir, 'postgresql.conf');
      const existingConf = await fs.readFile(confPath, 'utf8');
      const appendedConf = [
        existingConf,
        '',
        '# Agro-Biotech LIMS Desktop Overrides',
        "listen_addresses = '127.0.0.1'",
        "password_encryption = 'scram-sha-256'",
        'fsync = on',
        'synchronous_commit = on',
        '',
      ].join('\n');
      await fs.writeFile(confPath, appendedConf, { mode: 0o600 });

      return { initializedNewCluster: true };
    } finally {
      await fs.rm(pwTmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Checks whether the cluster in `pgdata` is actually running via `pg_ctl status`
   * (never trusting postmaster.pid alone). If an orphaned cluster from a previous
   * crashed Electron process is running on `pgdata`, stops it cleanly first.
   */
  public async recoverOrphanedClusterIfRunning(): Promise<boolean> {
    const pgCtlBin = path.join(this.paths.pgBinDir, 'pg_ctl');
    let isRunning = false;
    try {
      await execFileAsync(pgCtlBin, ['-D', this.paths.pgDataDir, 'status'], {
        env: this.buildPgEnv(),
        timeout: 5_000,
      });
      isRunning = true;
    } catch {
      isRunning = false;
    }

    if (isRunning) {
      let ownerMarker: { startedBy?: string; pgDataDir?: string; pid?: number | null } | null = null;
      try {
        const raw = await fs.readFile(this.getOwnerMarkerPath(), 'utf8');
        ownerMarker = JSON.parse(raw);
      } catch {
        ownerMarker = null;
      }

      const currentPid = await this.readPostmasterPid();
      if (
        !ownerMarker ||
        ownerMarker.startedBy !== 'agro-biotech-lims-desktop' ||
        ownerMarker.pgDataDir !== this.paths.pgDataDir ||
        (ownerMarker.pid && currentPid && ownerMarker.pid !== currentPid)
      ) {
        throw new Error(
          'PG_EXTERNAL_INSTANCE_RUNNING: Veri dizini üzerinde harici bir PostgreSQL süreci çalışıyor; veri güvenliği için harici süreç durdurulmadı.'
        );
      }

      if (currentPid) {
        const { stdout } = await execFileAsync('/bin/ps', ['-p', String(currentPid), '-o', 'command=']).catch(() => ({
          stdout: '',
        }));
        if (!stdout.includes('postgres')) {
          throw new Error(
            'PG_EXTERNAL_INSTANCE_RUNNING: postmaster.pid içindeki süreç doğrulanamadı; harici süreç durdurulmadı.'
          );
        }
      }

      await execFileAsync(pgCtlBin, ['-D', this.paths.pgDataDir, '-m', 'fast', '-t', '10', 'stop'], {
        env: this.buildPgEnv(),
        timeout: 15_000,
      });
      await this.removeOwnerMarker();
      return true;
    }

    // Server is not running; remove stale postmaster.pid if the referenced PID no longer exists
    await this.removeOwnerMarker();
    const pidFile = path.join(this.paths.pgDataDir, 'postmaster.pid');
    try {
      const pid = await this.readPostmasterPid();
      if (pid) {
        try {
          process.kill(pid, 0);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') {
            await fs.unlink(pidFile).catch(() => undefined);
          }
        }
      }
    } catch {
      // No postmaster.pid
    }
    return false;
  }

  public async startCluster(options?: { preferredPort?: number; maxAttempts?: number }): Promise<number> {
    const state = await this.inspectClusterState();
    if (state !== 'initialized') {
      throw new Error(`PG_NOT_INITIALIZED: PostgreSQL kümesi başlatılmadan önce doğrulanmalıdır (durum=${state}).`);
    }

    await this.recoverOrphanedClusterIfRunning();
    await fs.mkdir(this.paths.pgSocketDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.paths.logsDir, { recursive: true, mode: 0o700 });

    const pgCtlBin = path.join(this.paths.pgBinDir, 'pg_ctl');
    const logFile = path.join(this.paths.logsDir, 'postgresql.log');
    const maxAttempts = options?.maxAttempts ?? 4;
    const triedPorts = new Set<number>();
    let lastErr: unknown = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const candidatePort = await allocateLoopbackPort(
        attempt === 0 ? (options?.preferredPort ?? 55436) : undefined,
        triedPorts
      );
      triedPorts.add(candidatePort);

      const pgOpts = `-p ${candidatePort} -c listen_addresses=127.0.0.1 -c unix_socket_directories=`;
      try {
        await execFileAsync(
          pgCtlBin,
          ['-D', this.paths.pgDataDir, '-l', logFile, '-o', pgOpts, '-w', '-t', '20', 'start'],
          {
            env: this.buildPgEnv(),
            timeout: 25_000,
          }
        );
        this.activePort = candidatePort;
        this.startedByThisInstance = true;
        await this.writeOwnerMarker(candidatePort);
        return candidatePort;
      } catch (err) {
        lastErr = err;
        await execFileAsync(pgCtlBin, ['-D', this.paths.pgDataDir, '-m', 'immediate', 'stop'], {
          env: this.buildPgEnv(),
          timeout: 5_000,
        }).catch(() => undefined);
      }
    }

    const reason = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw new Error(`PG_START_FAILED: PostgreSQL 127.0.0.1 üzerinde başlatılamadı (${reason}).`);
  }

  public async waitForReadyAndProvision(secrets: DesktopSecrets, timeoutMs = 15_000): Promise<void> {
    if (!this.activePort) {
      throw new Error('PG_NOT_RUNNING: Aktif PostgreSQL portu yok.');
    }

    const deadline = Date.now() + timeoutMs;
    let connected = false;
    while (Date.now() < deadline) {
      const probe = new pg.Client({
        host: '127.0.0.1',
        port: this.activePort,
        user: 'postgres',
        password: secrets.postgresSuperuserPassword,
        database: 'postgres',
        connectionTimeoutMillis: 2_000,
      });
      try {
        await probe.connect();
        await probe.query('SELECT 1');
        connected = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      } finally {
        await probe.end().catch(() => undefined);
      }
    }

    if (!connected) {
      throw new Error('PG_HEALTHCHECK_TIMEOUT: PostgreSQL zaman aşımı içinde bağlantıları kabul etmedi.');
    }

    const admin = new pg.Client({
      host: '127.0.0.1',
      port: this.activePort,
      user: 'postgres',
      password: secrets.postgresSuperuserPassword,
      database: 'postgres',
    });
    await admin.connect();
    try {
      const ownerLit = admin.escapeLiteral(secrets.limsOwnerPassword);
      const appLit = admin.escapeLiteral(secrets.limsAppPassword);

      await admin.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_owner') THEN
            CREATE ROLE lims_owner WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${ownerLit};
          ELSE
            ALTER ROLE lims_owner WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${ownerLit};
          END IF;

          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_app') THEN
            CREATE ROLE lims_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${appLit};
          ELSE
            ALTER ROLE lims_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD ${appLit};
          END IF;
        END
        $$;
      `);

      const dbRes = await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [DESKTOP_DB_NAME]);
      if ((dbRes.rowCount ?? 0) === 0) {
        await admin.query(`CREATE DATABASE ${DESKTOP_DB_NAME} OWNER lims_owner`);
      } else {
        await admin.query(`ALTER DATABASE ${DESKTOP_DB_NAME} OWNER TO lims_owner`);
      }
      await admin.query(`REVOKE ALL ON DATABASE ${DESKTOP_DB_NAME} FROM PUBLIC`);
      await admin.query(`GRANT CONNECT ON DATABASE ${DESKTOP_DB_NAME} TO lims_owner, lims_app`);
    } finally {
      await admin.end();
    }

    const dbAdmin = new pg.Client({
      host: '127.0.0.1',
      port: this.activePort,
      user: 'postgres',
      password: secrets.postgresSuperuserPassword,
      database: DESKTOP_DB_NAME,
    });
    await dbAdmin.connect();
    try {
      await dbAdmin.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
      await dbAdmin.query('ALTER SCHEMA public OWNER TO lims_owner');
      await dbAdmin.query('GRANT ALL ON SCHEMA public TO lims_owner');
    } finally {
      await dbAdmin.end();
    }
  }

  public async stopCluster(): Promise<void> {
    if (!this.startedByThisInstance && !this.activePort) {
      return;
    }
    const pgCtlBin = path.join(this.paths.pgBinDir, 'pg_ctl');
    try {
      await execFileAsync(pgCtlBin, ['-D', this.paths.pgDataDir, '-m', 'fast', '-t', '15', 'stop'], {
        env: this.buildPgEnv(),
        timeout: 20_000,
      });
    } catch {
      // Check if already stopped
    } finally {
      await this.removeOwnerMarker();
      this.activePort = null;
      this.startedByThisInstance = false;
    }
  }
}

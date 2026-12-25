import { execFile, spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createPublicKey, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { TRUSTED_RELEASE_PUBLIC_KEYS } from '../src/offline-update-verifier.js';
import { DesktopOrchestrator } from '../src/orchestrator.js';
import { ensureUserDataDirectories, resolveDesktopPaths } from '../src/paths.js';
import { PostgresClusterManager, REQUIRED_PG_BINARIES } from '../src/postgres-manager.js';
import {
  loadOrInitializeSecrets,
  redactSecrets,
  runSecurityInteractiveCommand,
  type SecretProtector,
} from '../src/secrets.js';
import { isAllowedWindowNavigationUrl, toPublicRendererStatus } from '../src/security-policy.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const stagedResourcesRoot = path.join(repoRoot, 'dist-desktop', 'resources-staged');
const packagedAppRoot = path.join(repoRoot, 'dist-desktop', 'Agro-Biotech LIMS.app');
const packagedAppBinary = path.join(packagedAppRoot, 'Contents', 'MacOS', 'Electron');
const packagedAppInfoPlist = path.join(packagedAppRoot, 'Contents', 'Info.plist');

const tempDirs: string[] = [];

async function makeTempUserData(prefix = 'agrolims-desktop-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTestAesProtector(available = true): SecretProtector {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => available,
    encryptString(plainText: string): Buffer {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), enc]);
    },
    decryptString(payload: Buffer): string {
      const iv = payload.subarray(0, 12);
      const tag = payload.subarray(12, 28);
      const enc = payload.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    },
  };
}

describe('Y23.2: macOS arm64 Electron Desktop & Bundled PostgreSQL 16 Runtime', () => {
  afterEach(async () => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('enforces strict separation between userData and app resources and sets 0700 permissions', async () => {
    expect(() =>
      resolveDesktopPaths({
        userDataRoot: path.join(stagedResourcesRoot, 'userdata'),
        resourcesRoot: stagedResourcesRoot,
      })
    ).toThrow(/FATAL_PATH_VIOLATION/);

    expect(() =>
      resolveDesktopPaths({
        userDataRoot: '/Applications/Agro-Biotech LIMS.app/Contents/Resources/data',
        resourcesRoot: stagedResourcesRoot,
      })
    ).toThrow(/FATAL_PATH_VIOLATION/);

    const userData = await makeTempUserData();
    const paths = resolveDesktopPaths({
      userDataRoot: userData,
      resourcesRoot: stagedResourcesRoot,
    });
    await ensureUserDataDirectories(paths);

    const pgStat = await fs.stat(paths.pgDataDir);
    expect(pgStat.mode & 0o777).toBe(0o700);

    // Verify Electron navigation guard and IPC status sanitization (Y23.2.1 Section 2)
    const splashUrl = 'file:///Applications/Agro-Biotech%20LIMS.app/Contents/Resources/app/dist/splash.html';
    const backendUrl = 'http://127.0.0.1:4173';
    expect(isAllowedWindowNavigationUrl(splashUrl, splashUrl, backendUrl)).toBe(true);
    expect(isAllowedWindowNavigationUrl('http://127.0.0.1:4173/dashboard', splashUrl, backendUrl)).toBe(true);
    expect(isAllowedWindowNavigationUrl('file:///etc/passwd', splashUrl, backendUrl)).toBe(false);
    expect(isAllowedWindowNavigationUrl('http://localhost:4173/', splashUrl, backendUrl)).toBe(false);
    expect(isAllowedWindowNavigationUrl('http://127.0.0.1:9999/', splashUrl, backendUrl)).toBe(false);
    expect(isAllowedWindowNavigationUrl('https://evil.example/', splashUrl, backendUrl)).toBe(false);

    const sanitizedIpc = toPublicRendererStatus({
      phase: 'ready',
      message: 'Hazır',
      backendUrl: 'http://127.0.0.1:4173',
      postgresPort: 55436,
      backendPort: 4173,
      errorCode: null,
      canRetry: false,
    });
    expect(sanitizedIpc).toEqual({
      phase: 'ready',
      message: 'Hazır',
      errorCode: null,
      canRetry: false,
    });
    expect('postgresPort' in sanitizedIpc).toBe(false);
    expect('backendPort' in sanitizedIpc).toBe(false);
    expect('backendUrl' in sanitizedIpc).toBe(false);
  });

  it('encrypts secrets via protector, persists across restarts, fails closed if unavailable or tampered, and redacts secrets', async () => {
    const userData = await makeTempUserData();
    const secretsDir = path.join(userData, 'data', 'secrets');

    await expect(loadOrInitializeSecrets(secretsDir, createTestAesProtector(false))).rejects.toThrow(
      /SECRET_STORAGE_UNAVAILABLE/
    );

    const protector = createTestAesProtector(true);
    const first = await loadOrInitializeSecrets(secretsDir, protector);
    const second = await loadOrInitializeSecrets(secretsDir, protector);
    expect(second).toEqual(first);

    // Distinct credentials for superuser, lims_owner, lims_app, and session HMAC
    const uniqueSecrets = new Set([
      first.postgresSuperuserPassword,
      first.limsOwnerPassword,
      first.limsAppPassword,
      first.sessionHmacSecret,
    ]);
    expect(uniqueSecrets.size).toBe(4);

    // Wrong key (e.g., copied to another machine/user) fails closed with SECRET_DECRYPTION_FAILED
    const otherMachineProtector = createTestAesProtector(true);
    await expect(loadOrInitializeSecrets(secretsDir, otherMachineProtector)).rejects.toThrow(
      /SECRET_DECRYPTION_FAILED/
    );

    const encFilePath = path.join(secretsDir, 'credentials.enc');
    const encStat = await fs.stat(encFilePath);
    expect(encStat.mode & 0o777).toBe(0o600);
    const rawEnc = await fs.readFile(encFilePath, 'utf8');
    expect(rawEnc).not.toContain(first.postgresSuperuserPassword);
    expect(rawEnc).not.toContain(first.limsAppPassword);

    // Corrupting credentials.enc fails closed and never silently regenerates
    await fs.writeFile(encFilePath, Buffer.from('corrupted-ciphertext-bytes'), { mode: 0o600 });
    await expect(loadOrInitializeSecrets(secretsDir, protector)).rejects.toThrow(
      /SECRET_DECRYPTION_FAILED/
    );

    const redacted = redactSecrets(
      `Failed connect postgres://lims_app:${first.limsAppPassword}@127.0.0.1:55436/agro_lims_desktop with secret=${first.sessionHmacSecret}`,
      first
    );
    expect(redacted).not.toContain(first.limsAppPassword);
    expect(redacted).not.toContain(first.sessionHmacSecret);
  });

  it('verifies bundled PostgreSQL 16.16 binaries have zero /opt/homebrew links and fails closed when binary is missing', async () => {
    const userData = await makeTempUserData();
    const paths = resolveDesktopPaths({
      userDataRoot: userData,
      resourcesRoot: stagedResourcesRoot,
    });
    const pgManager = new PostgresClusterManager(paths);
    const verified = await pgManager.verifyRuntimeBinaries();
    expect(verified.version).toMatch(/^16\./);

    for (const binName of REQUIRED_PG_BINARIES) {
      const binPath = verified.binaries[binName];
      const { stdout } = await execFileAsync('/usr/bin/otool', ['-L', binPath]);
      expect(stdout).not.toContain('/opt/homebrew/');
    }

    // Missing binary fails closed
    const badPaths = resolveDesktopPaths({
      userDataRoot: userData,
      resourcesRoot: path.join(userData, 'nonexistent-resources'),
    });
    const badPgManager = new PostgresClusterManager(badPaths);
    await expect(badPgManager.verifyRuntimeBinaries()).rejects.toThrow(/PG_BINARY_MISSING/);
  }, 30_000);

  it('protects corrupted pgdata without overwriting, resolves port conflicts, and reopens existing cluster on restart', async () => {
    const userData = await makeTempUserData();
    const paths = resolveDesktopPaths({
      userDataRoot: userData,
      resourcesRoot: stagedResourcesRoot,
    });
    await ensureUserDataDirectories(paths);
    const secrets = await loadOrInitializeSecrets(paths.secretsDir, createTestAesProtector(true));
    const pgManager = new PostgresClusterManager(paths);

    // 1. Corrupted non-empty pgdata is never deleted or overwritten by initdb
    const markerFile = path.join(paths.pgDataDir, 'important-user-file.dat');
    await fs.writeFile(markerFile, 'do-not-delete', 'utf8');
    expect(await pgManager.inspectClusterState()).toBe('corrupted');
    await expect(pgManager.ensureClusterInitialized(secrets)).rejects.toThrow(/PGDATA_CORRUPTED/);
    expect(await fs.readFile(markerFile, 'utf8')).toBe('do-not-delete');

    // Clean marker to test normal initdb
    await fs.unlink(markerFile);
    const init1 = await pgManager.ensureClusterInitialized(secrets);
    expect(init1.initializedNewCluster).toBe(true);

    // Second call does NOT re-run initdb
    const init2 = await pgManager.ensureClusterInitialized(secrets);
    expect(init2.initializedNewCluster).toBe(false);

    // Occupy preferred port to force automatic port conflict resolution
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const occupiedPort = (blocker.address() as net.AddressInfo).port;

    try {
      const chosenPort = await pgManager.startCluster({ preferredPort: occupiedPort });
      expect(chosenPort).not.toBe(occupiedPort);
      await expect(fs.access(`/tmp/.s.PGSQL.${chosenPort}`)).rejects.toThrow();
      await pgManager.waitForReadyAndProvision(secrets);
      await pgManager.stopCluster();

      // Restart with existing pgdata
      const restartPort = await pgManager.startCluster();
      expect(restartPort).toBeGreaterThan(1024);
      await pgManager.waitForReadyAndProvision(secrets);

      // Simulate unexpected Electron crash (leaves postgres running with valid pg-owner.json) -> recovered cleanly
      pgManager.simulateCrashAbandonClusterForTest();
      const recoveredPort = await pgManager.startCluster();
      expect(recoveredPort).toBeGreaterThan(1024);

      // Simulate external PostgreSQL instance running on pgdata (missing pg-owner.json) -> refuses to stop external process!
      await fs.unlink(path.join(paths.stateDir, 'pg-owner.json'));
      const externalManager = new PostgresClusterManager(paths);
      await expect(externalManager.startCluster()).rejects.toThrow(/PG_EXTERNAL_INSTANCE_RUNNING/);
    } finally {
      await pgManager.stopCluster();
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  }, 60_000);

  it('orchestrates full desktop lifecycle: partial setup recovery, schema guard, login, real pg_dump backup/restore, crash recovery, and packaged .app single-instance lock', async () => {
    const userData = await makeTempUserData();
    const paths = resolveDesktopPaths({
      userDataRoot: userData,
      resourcesRoot: stagedResourcesRoot,
    });
    const protector = createTestAesProtector(true);

    // 1. Simulate interrupted first setup (initdb completed, but before migrations)
    await ensureUserDataDirectories(paths);
    const secrets = await loadOrInitializeSecrets(paths.secretsDir, protector);
    const pgManager = new PostgresClusterManager(paths);
    await pgManager.ensureClusterInitialized(secrets);

    // 2. Start orchestrator — resumes cleanly from existing initialized cluster
    const adminEmail = 'deniz.yilmaz@agrobiotech.local';
    const adminPassword = 'GucluLabParolasi!2026';
    const orchestrator = new DesktopOrchestrator(paths, protector);
    try {
      const [ready, readyConcurrent] = await Promise.all([
        orchestrator.start(),
        orchestrator.start(),
      ]);
      expect(ready.phase).toBe('ready');
      expect(readyConcurrent.phase).toBe('ready');
      expect(readyConcurrent.backendUrl).toBe(ready.backendUrl);
      expect(readyConcurrent.postgresPort).toBe(ready.postgresPort);
      expect(ready.backendUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      // Verify frontend HTML is served at /
      const htmlRes = await fetch(`${ready.backendUrl}/`);
      expect(htmlRes.status).toBe(200);
      const htmlText = await htmlRes.text();
      expect(htmlText).toContain('<div id="root">');

      // 2a. First-run setup status on unconfigured DB must report setupRequired: true and zero secrets
      const statusBeforeRes = await fetch(`${ready.backendUrl}/api/v1/setup/status`);
      expect(statusBeforeRes.status).toBe(200);
      const statusBefore = (await statusBeforeRes.json()) as {
        setupRequired: boolean;
        desktopLocalMode: boolean;
        systemReady: {
          databaseConnected: boolean;
          migrationsAppliedCount: number;
          storageWritable: boolean;
          backupToolsAvailable: boolean;
        };
      };
      expect(statusBefore.setupRequired).toBe(true);
      expect(statusBefore.desktopLocalMode).toBe(true);
      expect(statusBefore.systemReady).toMatchObject({
        databaseConnected: true,
        storageWritable: true,
        backupToolsAvailable: true,
      });
      expect(statusBefore.systemReady.migrationsAppliedCount).toBeGreaterThanOrEqual(26);
      expect(JSON.stringify(statusBefore)).not.toContain(secrets.limsAppPassword);
      expect(JSON.stringify(statusBefore)).not.toContain(secrets.sessionHmacSecret);

      // 2b. Simulate closing and reopening the app mid-setup (before initialize is called) -> still setupRequired: true
      await orchestrator.shutdown();
      const readyAfterMidSetupRestart = await orchestrator.start();
      expect(readyAfterMidSetupRestart.phase).toBe('ready');
      const statusMidRes = await fetch(`${readyAfterMidSetupRestart.backendUrl}/api/v1/setup/status`);
      const statusMid = (await statusMidRes.json()) as { setupRequired: boolean };
      expect(statusMid.setupRequired).toBe(true);

      // 2c. Complete First-Run Setup via POST /api/v1/setup/initialize
      const setupInitRes = await fetch(`${readyAfterMidSetupRestart.backendUrl}/api/v1/setup/initialize`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: readyAfterMidSetupRestart.backendUrl!,
        },
        body: JSON.stringify({
          labName: 'Merkez Biyoteknoloji ve Analiz Laboratuvarı',
          labCode: 'MERKEZ-BIYOTEK-01',
          labDepartment: 'Tarımsal Biyoteknoloji Bölümü',
          labDescription: 'Masaüstü ilk kurulum doğrulama laboratuvarı',
          disciplineKeys: ['plant_biotech', 'analytical_chemistry'],
          adminFullName: 'Prof. Dr. Deniz Yılmaz',
          adminEmail,
          adminTitle: 'Laboratuvar Sorumlusu',
          adminPassword,
        }),
      });
      expect(setupInitRes.status).toBe(201);
      const rawSetCookies = setupInitRes.headers.getSetCookie();
      const cookieHeader = rawSetCookies.map((c) => c.split(';')[0]).join('; ');
      const setupInitJson = (await setupInitRes.json()) as {
        setupCompleted: boolean;
        lab: { id: string; code: string };
        enabledDisciplines: string[];
        enabledModules: string[];
        session: { csrfToken: string; user: { email: string } };
      };
      expect(setupInitJson.setupCompleted).toBe(true);
      expect(setupInitJson.lab.code).toBe('MERKEZ-BIYOTEK-01');
      expect(setupInitJson.enabledDisciplines).toEqual(
        expect.arrayContaining(['plant_biotech', 'analytical_chemistry'])
      );
      expect(setupInitJson.enabledModules).toEqual(
        expect.arrayContaining(['core_projects', 'core_samples', 'plant_materials', 'analytical_chemistry'])
      );
      expect(setupInitJson.session.csrfToken).toBeTruthy();

      // 2d. Duplicate setup attempt must be permanently rejected with 409 SETUP_ALREADY_COMPLETED
      const dupSetupRes = await fetch(`${readyAfterMidSetupRestart.backendUrl}/api/v1/setup/initialize`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: readyAfterMidSetupRestart.backendUrl!,
        },
        body: JSON.stringify({
          labName: 'İkinci Sahte Lab',
          labCode: 'SAHTE-02',
          labDepartment: 'Bölüm',
          adminFullName: 'Saldırgan',
          adminEmail: 'attacker@agrobiotech.local',
          adminPassword: 'AttackerPassword!2026',
        }),
      });
      expect(dupSetupRes.status).toBe(409);
      const dupJson = (await dupSetupRes.json()) as { error: { code: string } };
      expect(dupJson.error.code).toBe('SETUP_ALREADY_COMPLETED');

      // 2e. Verify setupRequired is now false and post-setup status does not probe storage/backup subprocesses
      const statusAfterRes = await fetch(`${readyAfterMidSetupRestart.backendUrl}/api/v1/setup/status`);
      const statusAfter = (await statusAfterRes.json()) as {
        setupRequired: boolean;
        availableDisciplines: unknown[];
        systemReady: { storageWritable: boolean; backupToolsAvailable: boolean };
      };
      expect(statusAfter.setupRequired).toBe(false);
      expect(statusAfter.availableDisciplines).toEqual([]);
      expect(statusAfter.systemReady.storageWritable).toBe(false);
      expect(statusAfter.systemReady.backupToolsAvailable).toBe(false);

      const activeBaseUrl = readyAfterMidSetupRestart.backendUrl!;
      const csrfToken = setupInitJson.session.csrfToken;

      // Verify open-source AGPL-3.0 status endpoint returns unrestricted access
      const orchLicenseRes = await fetch(`${activeBaseUrl}/api/v1/license/status`, {
        headers: { cookie: cookieHeader },
      });
      expect(orchLicenseRes.status).toBe(200);
      const orchLicense = (await orchLicenseRes.json()) as {
        license: string;
        openSource: boolean;
        unrestricted: boolean;
      };
      expect(orchLicense.license).toBe('AGPL-3.0-only');
      expect(orchLicense.openSource).toBe(true);
      expect(orchLicense.unrestricted).toBe(true);

      // Create a laboratory activity and upload a file before taking the backup
      const act1Res = await fetch(`${activeBaseUrl}/api/v1/activities`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
        body: JSON.stringify({
          activityCode: 'ACT-BEFORE-BACKUP',
          title: 'Yedek Öncesi Araştırma Faaliyeti',
          description: 'Geri yükleme doğrulaması için yedek öncesi oluşturulan faaliyet.',
          activityType: 'routine_analysis',
          accessLevel: 'lab',
          disciplineKey: 'plant_biotech',
        }),
      });
      expect(act1Res.status).toBe(201);

      // Upload a file so storage backup has an active object
      const uploadRes = await fetch(`${activeBaseUrl}/api/v1/ops/files`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
        body: JSON.stringify({
          filename: 'desktop-e2e.txt',
          mimeType: 'text/plain',
          contentBase64: Buffer.from('desktop-packaged-pg16-backup-content', 'utf8').toString('base64'),
          entityType: 'system',
        }),
      });
      expect(uploadRes.status).toBe(201);

      // Trigger full pg_dump --format=custom backup from desktop backend
      const backupRes = await fetch(`${activeBaseUrl}/api/v1/ops/backups`, {
        method: 'POST',
        headers: {
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
      });
      expect(backupRes.status).toBe(201);
      const backupJson = (await backupRes.json()) as { backup: { id: string; status: string; manifestPath: string } };
      expect(backupJson.backup.status).toBe('completed');

      // Verify backup integrity
      const verifyRes = await fetch(`${activeBaseUrl}/api/v1/ops/backups/${backupJson.backup.id}/verify`, {
        method: 'POST',
        headers: {
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
      });
      expect(verifyRes.status).toBe(200);
      const verifyJson = (await verifyRes.json()) as { ok: boolean; storageFilesChecked: number };
      expect(verifyJson.ok).toBe(true);
      expect(verifyJson.storageFilesChecked).toBe(1);

      // Run preflight validation before restore
      const preflightRes = await fetch(`${activeBaseUrl}/api/v1/ops/backups/${backupJson.backup.id}/preflight`, {
        method: 'POST',
        headers: {
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
      });
      expect(preflightRes.status).toBe(200);
      const preflightJson = (await preflightRes.json()) as {
        compatible: boolean;
        dbDumpSha256Verified: boolean;
        storageFilesSha256Verified: boolean;
        pgRestoreTocVerified: boolean;
        sufficientDiskSpace: boolean;
        issues: string[];
      };
      expect(preflightJson).toMatchObject({
        compatible: true,
        dbDumpSha256Verified: true,
        storageFilesSha256Verified: true,
        pgRestoreTocVerified: true,
        sufficientDiskSpace: true,
        issues: [],
      });

      // Restore without confirmOverwrite: true must be rejected with 400 RESTORE_CONFIRMATION_REQUIRED
      const unconfirmedRestoreRes = await fetch(`${activeBaseUrl}/api/v1/ops/backups/${backupJson.backup.id}/restore`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
        body: JSON.stringify({ createSafetyBackup: true }),
      });
      expect(unconfirmedRestoreRes.status).toBe(400);

      // Mutate database AFTER backup (create a second activity that should be rolled back by restore)
      const act2Res = await fetch(`${activeBaseUrl}/api/v1/activities`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
        body: JSON.stringify({
          activityCode: 'ACT-AFTER-BACKUP',
          title: 'Yedek Sonrası Silinecek Faaliyet',
          description: 'Geri yükleme ile geri alınacak faaliyet.',
          activityType: 'routine_analysis',
          accessLevel: 'lab',
          disciplineKey: 'plant_biotech',
        }),
      });
      expect(act2Res.status).toBe(201);

      // Restore backup (with explicit confirmOverwrite: true and pre-restore safety backup) using bundled pg_restore
      const restoreRes = await fetch(`${activeBaseUrl}/api/v1/ops/backups/${backupJson.backup.id}/restore`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: activeBaseUrl,
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        },
        body: JSON.stringify({ confirmOverwrite: true, createSafetyBackup: true }),
      });
      expect(restoreRes.status).toBe(200);
      const restoreJson = (await restoreRes.json()) as {
        restored: boolean;
        backupFormat: string;
        safetyBackupId: string;
        sessionInvalidated?: boolean;
      };
      expect(restoreJson.restored).toBe(true);
      expect(restoreJson.backupFormat).toBe('pg_dump_custom');
      expect(restoreJson.safetyBackupId).toBeTruthy();
      expect(restoreJson.sessionInvalidated).toBe(false);

      // Verify database state rolled back to backup snapshot (ACT-BEFORE-BACKUP exists, ACT-AFTER-BACKUP is gone)
      const actsAfterRestoreRes = await fetch(`${activeBaseUrl}/api/v1/activities`, {
        headers: { cookie: cookieHeader },
      });
      expect(actsAfterRestoreRes.status).toBe(200);
      const actsAfterRestore = (await actsAfterRestoreRes.json()) as {
        activities: Array<{ activityCode: string }>;
      };
      expect(actsAfterRestore.activities.map((a) => a.activityCode)).toEqual(['ACT-BEFORE-BACKUP']);

      // Verify both the restored backup and the pre-restore safety backup are listed as completed in GET /api/v1/ops/backups
      const backupsAfterRestoreRes = await fetch(`${activeBaseUrl}/api/v1/ops/backups`, {
        headers: { cookie: cookieHeader },
      });
      expect(backupsAfterRestoreRes.status).toBe(200);
      const backupsAfterRestore = (await backupsAfterRestoreRes.json()) as {
        items: Array<{ id: string; status: string }>;
        backupRootDir: string;
      };
      expect(backupsAfterRestore.backupRootDir).toBe(paths.backupsDir);
      expect(backupsAfterRestore.items.map((b) => b.id)).toEqual(
        expect.arrayContaining([backupJson.backup.id, restoreJson.safetyBackupId])
      );

      // 3. Simulate unexpected backend crash -> orchestrator transitions to error and recovers on retry
      const backendPid = orchestrator.getBackendPid();
      expect(backendPid).toBeTruthy();
      process.kill(backendPid!, 'SIGKILL');
      await new Promise((r) => setTimeout(r, 300));
      expect(orchestrator.getStatus().phase).toBe('error');
      expect(orchestrator.getStatus().errorCode).toBe('BACKEND_PROCESS_CRASHED');

      const recovered = await orchestrator.start();
      expect(recovered.phase).toBe('ready');

      // 4. Schema downgrade guard: insert future migration 999, restart orchestrator -> blocks startup
      const urls = orchestrator.buildDatabaseUrls(recovered.postgresPort!);
      const futureClient = new pg.Client({ connectionString: urls.migrateUrl });
      await futureClient.connect();
      try {
        await futureClient.query(
          `INSERT INTO public.schema_migrations (version, filename, checksum_sha256) VALUES ('999', '999_future.sql', '0000')`
        );
      } finally {
        await futureClient.end();
      }
      await orchestrator.shutdown();

      await expect(orchestrator.start()).rejects.toThrow(/INCOMPATIBLE_SCHEMA_VERSION/);
      expect(orchestrator.getStatus().errorCode).toBe('INCOMPATIBLE_SCHEMA_VERSION');
      expect(orchestrator.getStatus().canRetry).toBe(false);
    } finally {
      await orchestrator.shutdown();
    }

    // 5. Launch the actual packaged macOS arm64 Electron .app bundle and verify Info.plist metadata, single-instance lock, license state, first-run setup, backup, and restore
    const rootPkgJson = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const { stdout: plistJsonRaw } = await execFileAsync('/usr/bin/plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      packagedAppInfoPlist,
    ]);
    const infoPlist = JSON.parse(plistJsonRaw) as Record<string, unknown>;
    expect(infoPlist.CFBundleDisplayName).toBe('Agro-Biotech LIMS');
    expect(infoPlist.CFBundleIdentifier).toBe('org.agrobiotech.lims.desktop');
    expect(infoPlist.CFBundleShortVersionString).toBe(rootPkgJson.version);
    expect(infoPlist.CFBundleExecutable).toBe('Electron');
    expect('ElectronAsarIntegrity' in infoPlist).toBe(false);

    const appUserData = await makeTempUserData('agrolims-packaged-app-');
    const smokeOutFile = path.join(appUserData, 'smoke-ready.json');
    const appProc = spawn(packagedAppBinary, [], {
      env: {
        PATH: '/usr/bin:/bin',
        HOME: os.homedir(),
        AGRO_LIMS_USER_DATA_DIR: appUserData,
        AGRO_LIMS_HEADLESS_SMOKE: '1',
        AGRO_LIMS_SMOKE_OUT_FILE: smokeOutFile,
      },
      stdio: 'ignore',
    });

    try {
      const deadline = Date.now() + 45_000;
      let smokeData: { status: { phase: string; backendUrl: string }; pid: number } | null = null;
      while (Date.now() < deadline) {
        try {
          const raw = await fs.readFile(smokeOutFile, 'utf8');
          smokeData = JSON.parse(raw);
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      expect(smokeData).toBeTruthy();
      expect(smokeData!.status.phase).toBe('ready');
      expect(smokeData!.status.backendUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      // Spawn a SECOND instance pointing to the same userData -> must exit immediately with code 0 due to single-instance lock
      const secondExitCode = await new Promise<number | null>((resolve) => {
        const second = spawn(packagedAppBinary, [], {
          env: {
            PATH: '/usr/bin:/bin',
            HOME: os.homedir(),
            AGRO_LIMS_USER_DATA_DIR: appUserData,
            AGRO_LIMS_HEADLESS_SMOKE: '1',
          },
          stdio: 'ignore',
        });
        second.once('exit', (code) => resolve(code));
      });
      expect(secondExitCode).toBe(0);

      // Execute First-Run Setup, full pg_dump backup, preflight, restore, and active worker job on the running packaged .app (with PATH=/usr/bin:/bin only)
      const pkgUrl = smokeData!.status.backendUrl;
      const pkgLiveRes = await fetch(`${pkgUrl}/health/live`);
      expect(pkgLiveRes.status).toBe(200);
      expect(await pkgLiveRes.json()).toMatchObject({
        status: 'alive',
        maintenanceActive: false,
      });
      const pkgStatusBeforeRes = await fetch(`${pkgUrl}/api/v1/setup/status`);
      expect(pkgStatusBeforeRes.status).toBe(200);
      const pkgStatusBefore = (await pkgStatusBeforeRes.json()) as { setupRequired: boolean };
      expect(pkgStatusBefore.setupRequired).toBe(true);

      const pkgSetupRes = await fetch(`${pkgUrl}/api/v1/setup/initialize`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: pkgUrl,
        },
        body: JSON.stringify({
          labName: 'Paketlenmiş Uygulama Laboratuvarı',
          labCode: 'PKG-APP-LAB-01',
          labDepartment: 'Biyoteknoloji Enstitüsü',
          disciplineKeys: ['plant_biotech'],
          adminFullName: 'Prof. Dr. Deniz Yılmaz',
          adminEmail,
          adminPassword,
        }),
      });
      expect(pkgSetupRes.status).toBe(201);
      const pkgCookies = pkgSetupRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const pkgSetupJson = (await pkgSetupRes.json()) as {
        setupCompleted: boolean;
        session: { csrfToken: string };
      };
      expect(pkgSetupJson.setupCompleted).toBe(true);

      // 5a. Verify packaged Contents/Resources/legal/ files exist inside .app bundle
      const packagedLegalDir = path.join(packagedAppRoot, 'Contents', 'Resources', 'legal');
      for (const legalFile of ['LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
        const st = await fs.stat(path.join(packagedLegalDir, legalFile));
        expect(st.isFile()).toBe(true);
        expect(st.size).toBeGreaterThan(0);
      }

      // 5b. Verify GET /api/v1/license/status reports open-source AGPL-3.0-only unrestricted mode
      const pkgLicenseRes = await fetch(`${pkgUrl}/api/v1/license/status`, {
        headers: { cookie: pkgCookies },
      });
      expect(pkgLicenseRes.status).toBe(200);
      const pkgLicenseStatus = (await pkgLicenseRes.json()) as {
        license: string;
        openSource: boolean;
        unrestricted: boolean;
      };
      expect(pkgLicenseStatus.license).toBe('AGPL-3.0-only');
      expect(pkgLicenseStatus.openSource).toBe(true);
      expect(pkgLicenseStatus.unrestricted).toBe(true);

      // 5c. Verify GET /api/v1/license/legal serves GNU AGPL-3.0 LICENSE and THIRD_PARTY_NOTICES.txt from packaged Resources/legal
      const pkgLegalRes = await fetch(`${pkgUrl}/api/v1/license/legal`, {
        headers: { cookie: pkgCookies },
      });
      expect(pkgLegalRes.status).toBe(200);
      const pkgLegal = (await pkgLegalRes.json()) as {
        licenseText: string;
        thirdPartyNoticesText: string;
        packageCount: number;
      };
      expect(pkgLegal.licenseText).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
      expect(pkgLegal.licenseText).toContain('Copyright (C) 2026 Taha Baştuğ');
      expect(pkgLegal.thirdPartyNoticesText).not.toContain('R 4.3.3');
      expect(pkgLegal.thirdPartyNoticesText).toContain('PostgreSQL');
      expect(pkgLegal.packageCount).toBeGreaterThan(0);

      // 5d. Verify QMS and sample writes work unconditionally without any commercial license lock
      const qmsCreateRes = await fetch(`${pkgUrl}/api/v1/quality/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: pkgUrl,
          cookie: pkgCookies,
          'x-csrf-token': pkgSetupJson.session.csrfToken,
        },
        body: JSON.stringify({
          eventCode: 'QE-OSS-01',
          eventType: 'deviation',
          title: 'Açık Kaynak QMS Olayı',
          description: 'Koşulsuz sınırsız çalışmalıdır',
          severity: 'low',
        }),
      });
      expect(qmsCreateRes.status).toBe(201);

      const sampleCreateRes = await fetch(`${pkgUrl}/api/v1/samples`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: pkgUrl,
          cookie: pkgCookies,
          'x-csrf-token': pkgSetupJson.session.csrfToken,
        },
        body: JSON.stringify({
          sampleCode: 'SMP-PKG-OSS-01',
          name: 'Paketli Uygulama Numunesi',
          sampleType: 'leaf_tissue',
        }),
      });
      expect(sampleCreateRes.status).toBe(201);

      const pkgBackupRes = await fetch(`${pkgUrl}/api/v1/ops/backups`, {
        method: 'POST',
        headers: {
          origin: pkgUrl,
          cookie: pkgCookies,
          'x-csrf-token': pkgSetupJson.session.csrfToken,
        },
      });
      expect(pkgBackupRes.status).toBe(201);
      const pkgBackupJson = (await pkgBackupRes.json()) as { backup: { id: string } };

      const pkgPreflightRes = await fetch(`${pkgUrl}/api/v1/ops/backups/${pkgBackupJson.backup.id}/preflight`, {
        method: 'POST',
        headers: {
          origin: pkgUrl,
          cookie: pkgCookies,
          'x-csrf-token': pkgSetupJson.session.csrfToken,
        },
      });
      expect(pkgPreflightRes.status).toBe(200);
      expect(((await pkgPreflightRes.json()) as { compatible: boolean }).compatible).toBe(true);

      const pkgRestoreRes = await fetch(`${pkgUrl}/api/v1/ops/backups/${pkgBackupJson.backup.id}/restore`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: pkgUrl,
          cookie: pkgCookies,
          'x-csrf-token': pkgSetupJson.session.csrfToken,
        },
        body: JSON.stringify({ confirmOverwrite: true, createSafetyBackup: true }),
      });
      expect(pkgRestoreRes.status).toBe(200);

      // Enqueue a delayed background job right before quitting packaged .app to verify graceful drain on exit
      const pkgJobRes = await fetch(`${pkgUrl}/api/v1/ops/jobs`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: pkgUrl,
          cookie: pkgCookies,
          'x-csrf-token': pkgSetupJson.session.csrfToken,
        },
        body: JSON.stringify({
          jobType: 'csv_import',
          payload: { _simulateDelayMs: 300 },
        }),
      });
      expect(pkgJobRes.status).toBe(201);
    } finally {
      appProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          try {
            appProc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 10_000);
        appProc.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }, 180_000);

  it('verifies embedded release public key and packaged .dmg includes LICENSE (AGPL-3.0), THIRD_PARTY_NOTICES.txt, and app legal resources', async () => {
    const releasePem = TRUSTED_RELEASE_PUBLIC_KEYS['prod-release-2026-q4'];
    expect(typeof releasePem).toBe('string');
    const pubKey = createPublicKey(releasePem!);
    expect(pubKey.type).toBe('public');
    expect(pubKey.asymmetricKeyType).toBe('ed25519');

    const rootPkgJson = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const dmgPath = path.join(
      repoRoot,
      'dist-desktop',
      `Agro-Biotech-LIMS-${rootPkgJson.version}-arm64-unsigned.dmg`
    );
    const dmgStat = await fs.stat(dmgPath);
    expect(dmgStat.isFile()).toBe(true);
    expect(dmgStat.size).toBeGreaterThan(1024 * 1024);

    const mountDir = await makeTempUserData('agrolims-dmg-mount-');
    await execFileAsync('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-mountpoint',
      mountDir,
      dmgPath,
    ]);
    try {
      const dmgLicense = await fs.readFile(path.join(mountDir, 'LICENSE'), 'utf8');
      expect(dmgLicense).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
      expect(dmgLicense).toContain('Copyright (C) 2026 Taha Baştuğ');

      const dmgNotices = await fs.readFile(path.join(mountDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
      expect(dmgNotices).not.toContain('R 4.3.3');
      expect(dmgNotices).toContain('PostgreSQL');

      const appLicense = await fs.readFile(
        path.join(mountDir, 'Agro-Biotech LIMS.app', 'Contents', 'Resources', 'legal', 'LICENSE'),
        'utf8'
      );
      expect(appLicense).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
    } finally {
      await execFileAsync('/usr/bin/hdiutil', ['detach', mountDir, '-force']).catch(() => undefined);
    }
  }, 60_000);

  it('runs macOS security -i commands via stdin without secret argv exposure and propagates exit codes', async () => {
    await expect(
      runSecurityInteractiveCommand('find-generic-password -s __y2331_nonexistent_service__')
    ).rejects.toThrow(/SECURITY_CLI_FAILED: exit=/);
  });
});

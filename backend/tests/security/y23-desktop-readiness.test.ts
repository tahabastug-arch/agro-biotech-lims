import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapPlatformAdmin } from '../../src/db/bootstrap-admin.js';
import { runMigrations } from '../../src/db/migrate.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import type { AdminActor } from '../../src/modules/admin/admin.types.js';
import {
  BACKUP_OP_ADVISORY_LOCK_KEY,
  checkPgDumpTools,
  createPlatformBackup,
  exportLimitedMetadataSnapshot,
  listAuthorizedBackups,
  preflightRestoreBackup,
  restorePlatformBackup,
  verifyBackupIntegrity,
} from '../../src/modules/ops/backup.service.js';
import { getSetupStatus, initializeInitialSetup } from '../../src/modules/setup/setup.service.js';
import {
  archiveAuthorizedFile,
  uploadAuthorizedFile,
  uploadNewFileVersion,
} from '../../src/modules/ops/files.service.js';
import {
  getWorkerRuntimeState,
  startBackgroundJobWorker,
  stopBackgroundJobWorker,
  WORKER_ADVISORY_LOCK_KEY,
} from '../../src/modules/ops/jobs.service.js';
import {
  acquireCrossProcessStorageSnapshotBarrier,
  LocalFileStorageAdapter,
  setStorageAdapterForTests,
} from '../../src/modules/ops/storage.adapter.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

describe('Y23.1: Real PostgreSQL Worker Exclusivity & Consistent Backup/Restore', () => {
  let env: TestDbEnvironment;
  let storageTmpDir: string;
  let backupTmpDir: string;
  let platActor: AdminActor;

  beforeAll(async () => {
    env = await setupTestDatabase();
    await runMigrations(env.ownerPool);
    await env.resetData();
    const seeded = await seedDevelopmentData(env.ownerPool);

    storageTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-pg-storage-'));
    backupTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-pg-backup-'));
    setStorageAdapterForTests(new LocalFileStorageAdapter(storageTmpDir));

    const platUserRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users ORDER BY created_at ASC LIMIT 1`
    );
    const labRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.labs ORDER BY created_at ASC LIMIT 1`
    );
    const platUserId = platUserRes.rows[0]!.id;
    const labId = labRes.rows[0]!.id;
    await env.ownerPool.query(`UPDATE public.users SET is_platform_admin = true WHERE id = $1`, [platUserId]);

    const rawToken = generateSecureToken(32);
    const tokenHash = hashTokenSha256(rawToken);
    await env.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
      [platUserId, labId, tokenHash, hashTokenSha256(generateSecureToken(24))]
    );

    platActor = {
      userId: platUserId,
      labId,
      role: 'principal_investigator',
      sessionTokenHash: tokenHash,
      ipAddress: '127.0.0.1',
    };
  }, 60_000);

  afterAll(async () => {
    setStorageAdapterForTests(null);
    await stopBackgroundJobWorker({ timeoutMs: 1000 });
    if (env) {
      await env.teardown();
    }
    if (storageTmpDir) {
      await fs.rm(storageTmpDir, { recursive: true, force: true });
    }
    if (backupTmpDir) {
      await fs.rm(backupTmpDir, { recursive: true, force: true });
    }
  });

  it('enforces real PostgreSQL session advisory lock exclusivity across competing connections', async () => {
    const holder = await env.appPool.connect();
    try {
      const lockRes = await holder.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
        [WORKER_ADVISORY_LOCK_KEY]
      );
      expect(lockRes.rows[0]?.acquired).toBe(true);

      // Worker must NOT acquire lock or start polling while holder holds the session lock
      const blockedStart = await startBackgroundJobWorker(env.appPool, { pollIntervalMs: 500 });
      expect(blockedStart).toEqual({ started: false, lockAcquired: false, recoveredJobs: 0 });
      expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(false);
      expect(getWorkerRuntimeState().running).toBe(false);

      // Release holder lock
      await holder.query(`SELECT pg_advisory_unlock(hashtext($1))`, [WORKER_ADVISORY_LOCK_KEY]);

      // Now worker acquires lock and starts cleanly
      const started = await startBackgroundJobWorker(env.appPool, { pollIntervalMs: 500 });
      expect(started.started).toBe(true);
      expect(started.lockAcquired).toBe(true);
      expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(true);

      // Competing connection cannot acquire lock while worker is running
      const contender = await env.appPool.connect();
      try {
        const contenderRes = await contender.query<{ acquired: boolean }>(
          `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
          [WORKER_ADVISORY_LOCK_KEY]
        );
        expect(contenderRes.rows[0]?.acquired).toBe(false);
      } finally {
        contender.release();
      }

      const stopRes = await stopBackgroundJobWorker({ timeoutMs: 2000 });
      expect(stopRes).toEqual({ drained: true, inFlightRemaining: 0, lockReleased: true });
      expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(false);
    } finally {
      holder.release();
    }
  });

  it('enforces cross-process PostgreSQL storage & metadata barrier and fails closed when pg_dump is unavailable', async () => {
    const barrier = await acquireCrossProcessStorageSnapshotBarrier(env.appPool);
    let uploadFinished = false;
    const uploadPromise = uploadAuthorizedFile(env.appPool, platActor, {
      filename: 'y23-barrier-test.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('barrier-payload', 'utf8'),
      entityType: 'sample',
      entityId: null,
    }).then((res) => {
      uploadFinished = true;
      return res;
    });

    await new Promise((r) => setTimeout(r, 80));
    expect(uploadFinished).toBe(false);
    expect(barrier.isHealthy()).toBe(true);

    await barrier.release();
    const uploaded = await uploadPromise;
    expect(uploadFinished).toBe(true);

    // Also test archiveAuthorizedFile participates in the cross-process barrier
    const barrier2 = await acquireCrossProcessStorageSnapshotBarrier(env.appPool);
    let archiveFinished = false;
    const archivePromise = archiveAuthorizedFile(env.appPool, platActor, uploaded.id).then(() => {
      archiveFinished = true;
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(archiveFinished).toBe(false);
    await barrier2.release();
    await archivePromise;
    expect(archiveFinished).toBe(true);

    // Full backup must fail closed if pg_dump is unavailable (never silently fall back to JSON)
    await expect(
      createPlatformBackup(env.appPool, platActor, {
        backupDir: backupTmpDir,
        pgDumpBin: '/nonexistent/pg_dump',
      })
    ).rejects.toThrow(/pg_dump aracı/);

    const dirEntries = await fs.readdir(backupTmpDir);
    expect(dirEntries).toEqual([]);

    const completedRecs = await env.ownerPool.query<{ status: string }>(
      `SELECT status FROM public.backup_records WHERE status = 'completed'`
    );
    expect(completedRecs.rows).toHaveLength(0);

    const failedRecs = await env.ownerPool.query<{ status: string; error_message: string | null }>(
      `SELECT status, error_message FROM public.backup_records WHERE status = 'failed'`
    );
    expect(failedRecs.rows.length).toBeGreaterThanOrEqual(1);
    expect(failedRecs.rows[0]!.error_message).toBeTruthy();
  });

  it('creates and verifies backup/restore (full pg_dump+pg_restore when available, and rejects limited export on restore)', async () => {
    const countFilesRecursive = async (dir: string): Promise<number> => {
      let count = 0;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          count += await countFilesRecursive(full);
        } else if (entry.isFile()) {
          count += 1;
        }
      }
      return count;
    };

    const uploaded = await uploadAuthorizedFile(env.appPool, platActor, {
      filename: 'y23-sample-note.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('agro-biotech-lims-y23-backup-payload', 'utf8'),
      entityType: 'sample',
      entityId: null,
    });

    await uploadNewFileVersion(env.appPool, platActor, uploaded.id, {
      filename: 'y23-sample-note-v2.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('agro-biotech-lims-y23-v2-payload', 'utf8'),
    });

    // P1-4: Failed permission / missing-entity uploads must not leave orphan blobs on disk
    const storageFilesBeforeFailures = await countFilesRecursive(storageTmpDir);
    await expect(
      uploadAuthorizedFile(
        env.appPool,
        { ...platActor, role: 'viewer' },
        {
          filename: 'viewer-denied.txt',
          mimeType: 'text/plain',
          bytes: Buffer.from('should-not-hit-storage', 'utf8'),
          entityType: 'sample',
          entityId: null,
        }
      )
    ).rejects.toThrow(/İzleyici/);
    await expect(
      uploadAuthorizedFile(env.appPool, platActor, {
        filename: 'missing-sample.txt',
        mimeType: 'text/plain',
        bytes: Buffer.from('should-not-hit-storage', 'utf8'),
        entityType: 'sample',
        entityId: '99999999-9999-4999-8999-999999999999',
      })
    ).rejects.toThrow(/bulunamadı/);
    await expect(
      uploadNewFileVersion(env.appPool, { ...platActor, role: 'viewer' }, uploaded.id, {
        filename: 'viewer-v2-denied.txt',
        mimeType: 'text/plain',
        bytes: Buffer.from('should-not-hit-storage-v2', 'utf8'),
      })
    ).rejects.toThrow(/İzleyici/);
    expect(await countFilesRecursive(storageTmpDir)).toBe(storageFilesBeforeFailures);

    // Limited metadata export is explicitly rejected by restorePlatformBackup
    const limited = await exportLimitedMetadataSnapshot(env.appPool, platActor, { backupDir: backupTmpDir });
    expect(limited.status).toBe('completed');
    await expect(
      restorePlatformBackup(env.appPool, platActor, {
        backupDir: path.dirname(limited.manifestPath!),
        createSafetyBackup: false,
      })
    ).rejects.toThrow(/Yalnızca pg_dump_custom/);

    const tools = await checkPgDumpTools();
    const isPg16Cluster =
      env.cluster.serverVersion.startsWith('16.') || Boolean(process.env.Y20_DOCKER_PG16_PORT);
    if (tools.pgDumpAvailable && tools.pgRestoreAvailable && isPg16Cluster) {
      // Full pg_dump on FORCE RLS tables requires superuser/BYPASSRLS connection
      const backupDbUrl =
        process.env.Y20_DOCKER_PG16_PORT && process.env.Y20_DOCKER_PG16_ADMIN_PASSWORD
          ? `postgres://postgres:${process.env.Y20_DOCKER_PG16_ADMIN_PASSWORD}@127.0.0.1:${process.env.Y20_DOCKER_PG16_PORT}/agro_lims_test`
          : env.config.DATABASE_MIGRATE_URL;

      // Insert a historical active session before backup, then revoke it afterwards to test P0-3 non-resurrection
      const staleTokenHash = hashTokenSha256(generateSecureToken(32));
      await env.ownerPool.query(
        `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
        [platActor.userId, platActor.labId, staleTokenHash, hashTokenSha256(generateSecureToken(24))]
      );

      const backup = await createPlatformBackup(env.appPool, platActor, {
        backupDir: backupTmpDir,
        databaseUrl: backupDbUrl,
      });
      expect(backup.status).toBe('completed');
      expect(backup.manifestPath).toBeTruthy();

      await env.ownerPool.query(
        `UPDATE public.sessions SET revoked_at = now() WHERE token_hash = $1`,
        [staleTokenHash]
      );

      const verifyRes = await verifyBackupIntegrity(env.appPool, platActor, backup.id);
      expect(verifyRes.ok).toBe(true);
      expect(verifyRes.storageFilesChecked).toBeGreaterThanOrEqual(2);

      const restoredStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-restored-storage-'));
      try {
        const restoreRes = await restorePlatformBackup(env.appPool, platActor, {
          backupDir: path.dirname(backup.manifestPath!),
          targetDatabaseUrl: backupDbUrl,
          targetStorageRoot: restoredStorageRoot,
          createSafetyBackup: true,
          safetyBackupDir: backupTmpDir,
        });
        expect(restoreRes.restored).toBe(true);
        expect(restoreRes.backupFormat).toBe('pg_dump_custom');
        expect(restoreRes.safetyBackupId).toBeTruthy();
        expect(restoreRes.restoredFilesCount).toBeGreaterThanOrEqual(2);

        const adapter = new LocalFileStorageAdapter(restoredStorageRoot);
        const versions = await env.ownerPool.query<{ version_number: number; storage_key: string }>(
          `SELECT version_number, storage_key
           FROM public.stored_file_versions
           WHERE file_id = $1
           ORDER BY version_number ASC`,
          [uploaded.id]
        );
        expect(versions.rows.map((v) => v.version_number)).toEqual([1, 2]);
        const v1Bytes = await adapter.getObject(versions.rows[0]!.storage_key);
        const v2Bytes = await adapter.getObject(versions.rows[1]!.storage_key);
        expect(v1Bytes.toString('utf8')).toBe('agro-biotech-lims-y23-backup-payload');
        expect(v2Bytes.toString('utf8')).toBe('agro-biotech-lims-y23-v2-payload');

        // P0-3: Stale session restored from db.dump must be revoked while acting admin session remains active
        const sessCheck = await env.ownerPool.query<{ token_hash: string; revoked_at: string | null }>(
          `SELECT token_hash, revoked_at::text AS revoked_at
           FROM public.sessions
           WHERE token_hash = ANY($1::text[])`,
          [[staleTokenHash, platActor.sessionTokenHash]]
        );
        const staleRow = sessCheck.rows.find((r) => r.token_hash === staleTokenHash);
        const actorRow = sessCheck.rows.find((r) => r.token_hash === platActor.sessionTokenHash);
        expect(staleRow?.revoked_at).toBeTruthy();
        expect(actorRow?.revoked_at).toBeNull();

        // Concurrent restore lock rejection via PostgreSQL advisory lock
        const lockClient = await env.appPool.connect();
        try {
          const lockRes = await lockClient.query<{ acquired: boolean }>(
            `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
            [BACKUP_OP_ADVISORY_LOCK_KEY]
          );
          expect(lockRes.rows[0]?.acquired).toBe(true);
          await expect(
            restorePlatformBackup(env.appPool, platActor, {
              backupDir: path.dirname(backup.manifestPath!),
              targetDatabaseUrl: backupDbUrl,
              targetStorageRoot: restoredStorageRoot,
              createSafetyBackup: false,
            })
          ).rejects.toThrow(/devam ediyor/);
        } finally {
          await lockClient
            .query(`SELECT pg_advisory_unlock(hashtext($1))`, [BACKUP_OP_ADVISORY_LOCK_KEY])
            .catch(() => undefined);
          lockClient.release();
        }

        // Post-DB storage swap partial failure returns RESTORE_STORAGE_PARTIAL_FAILURE & preserves safety backup
        const partialStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'y23-partial-storage-'));
        try {
          const sentinelPath = path.join(partialStorageRoot, 'existing-sentinel.txt');
          await fs.writeFile(sentinelPath, 'keep-on-simulated-swap-error', 'utf8');
          await expect(
            restorePlatformBackup(env.appPool, platActor, {
              backupDir: path.dirname(backup.manifestPath!),
              targetDatabaseUrl: backupDbUrl,
              targetStorageRoot: partialStorageRoot,
              createSafetyBackup: true,
              safetyBackupDir: backupTmpDir,
              _simulatePostDbStorageRenameFailure: true,
            })
          ).rejects.toThrow(/dosya deposu geri yüklemesi sırasında hata oluştu/);
          expect(await fs.readFile(sentinelPath, 'utf8')).toBe('keep-on-simulated-swap-error');
          const backupDirs = await fs.readdir(backupTmpDir);
          expect(backupDirs.length).toBeGreaterThanOrEqual(2);
        } finally {
          await fs.rm(partialStorageRoot, { recursive: true, force: true });
        }
      } finally {
        await fs.rm(restoredStorageRoot, { recursive: true, force: true });
      }
    }

    // Verify P1-3 sanitized setup status & duplicate setup rejection on a configured database
    const statusAfterSeed = await getSetupStatus(env.config);
    expect(statusAfterSeed.setupRequired).toBe(false);
    expect(statusAfterSeed.availableDisciplines).toEqual([]);
    expect(statusAfterSeed.systemReady).toEqual({
      databaseConnected: true,
      migrationsAppliedCount: 0,
      latestMigrationVersion: null,
      storageWritable: false,
      backupToolsAvailable: false,
    });

    await expect(
      initializeInitialSetup(env.appPool, env.config, {
        labName: 'Tekrar Kurulum Denemesi',
        labCode: 'DUP-LAB-01',
        labDepartment: 'Bölüm',
        adminFullName: 'Yetkisiz Kurulum',
        adminEmail: 'dup@agrobiotech.local',
        adminPassword: 'StrongDupPassword!2026',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      })
    ).rejects.toThrow(/zaten tamamlanmış/);
  });

  it('enforces RBAC on backup/preflight/restore and guarantees atomic rollback + concurrency exclusivity on first-run setup', async () => {
    // 1. Non-platform-admin user must be denied backup list, create, preflight, and restore
    const nonPlatRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE is_platform_admin = false ORDER BY created_at ASC LIMIT 1`
    );
    const nonPlatUserId = nonPlatRes.rows[0]!.id;
    const nonPlatRawToken = generateSecureToken(32);
    const nonPlatTokenHash = hashTokenSha256(nonPlatRawToken);
    await env.ownerPool.query(
      `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
      [nonPlatUserId, platActor.labId, nonPlatTokenHash, hashTokenSha256(generateSecureToken(24))]
    );
    const nonPlatActor: AdminActor = {
      userId: nonPlatUserId,
      labId: platActor.labId,
      role: 'researcher',
      sessionTokenHash: nonPlatTokenHash,
      ipAddress: '127.0.0.1',
    };

    await expect(listAuthorizedBackups(env.appPool, nonPlatActor)).rejects.toThrow(
      /Platform Yöneticisi/
    );
    await expect(
      createPlatformBackup(env.appPool, nonPlatActor, { backupDir: backupTmpDir })
    ).rejects.toThrow(/Platform Yöneticisi/);
    await expect(
      preflightRestoreBackup(env.appPool, nonPlatActor, {
        backupId: '11111111-2222-4333-8444-555555555555',
        backupRootDir: backupTmpDir,
      })
    ).rejects.toThrow(/Platform Yöneticisi/);

    // 2. Reset database to empty state (0 users, 0 labs) to test initial setup rollback and concurrency
    await env.resetData();
    const emptyStatus = await getSetupStatus(env.config);
    expect(emptyStatus.setupRequired).toBe(true);

    // 2a. Invalid discipline key during setup must roll back the entire transaction (0 labs, 0 users left behind)
    await expect(
      initializeInitialSetup(env.appPool, env.config, {
        labName: 'Rollback Test Laboratuvarı',
        labCode: 'ROLLBACK-LAB-01',
        labDepartment: 'Biyoteknoloji',
        disciplineKeys: ['plant_biotech', 'nonexistent_discipline_key'],
        adminFullName: 'Prof. Dr. Rollback',
        adminEmail: 'rollback@agrobiotech.local',
        adminPassword: 'StrongRollbackPw!2026',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      })
    ).rejects.toThrow(/Geçersiz veya devre dışı bilimsel disiplin/);

    const countsAfterRollback = await env.ownerPool.query<{ labs: number; users: number }>(
      `SELECT (SELECT count(*)::int FROM public.labs) AS labs,
              (SELECT count(*)::int FROM public.users) AS users`
    );
    expect(countsAfterRollback.rows[0]).toEqual({ labs: 0, users: 0 });

    // 2b. Two simultaneous initializeInitialSetup calls -> advisory lock serializes them; exactly 1 succeeds and 1 fails with 409 SETUP_ALREADY_COMPLETED
    const [res1, res2] = await Promise.allSettled([
      initializeInitialSetup(env.appPool, env.config, {
        labName: 'Eşzamanlı Kurulum Lab A',
        labCode: 'CONC-LAB-A',
        labDepartment: 'Bölüm A',
        disciplineKeys: ['plant_biotech', 'analytical_chemistry'],
        adminFullName: 'Yönetici A',
        adminEmail: 'admin.a@agrobiotech.local',
        adminPassword: 'StrongAdminAPassword!2026',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest-a',
      }),
      initializeInitialSetup(env.appPool, env.config, {
        labName: 'Eşzamanlı Kurulum Lab B',
        labCode: 'CONC-LAB-B',
        labDepartment: 'Bölüm B',
        disciplineKeys: ['plant_biotech'],
        adminFullName: 'Yönetici B',
        adminEmail: 'admin.b@agrobiotech.local',
        adminPassword: 'StrongAdminBPassword!2026',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest-b',
      }),
    ]);

    const fulfilled = [res1, res2].filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof initializeInitialSetup>>> =>
        r.status === 'fulfilled'
    );
    const rejected = [res1, res2].filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0]!.reason)).toContain('zaten tamamlanmış');

    const countsAfterConc = await env.ownerPool.query<{
      labs: number;
      users: number;
      plat_admins: number;
      lab_admins: number;
    }>(
      `SELECT (SELECT count(*)::int FROM public.labs) AS labs,
              (SELECT count(*)::int FROM public.users) AS users,
              (SELECT count(*)::int FROM public.users WHERE is_platform_admin = true) AS plat_admins,
              (SELECT count(*)::int FROM public.lab_memberships WHERE role = 'lab_admin' AND is_active = true) AS lab_admins`
    );
    expect(countsAfterConc.rows[0]).toEqual({
      labs: 1,
      users: 1,
      plat_admins: 1,
      lab_admins: 1,
    });

    // 3. bootstrapPlatformAdmin serializes on 'agro_lims_initial_setup' advisory lock and blocks subsequent initial setup
    await env.resetData();
    const lockHolder = await env.ownerPool.connect();
    let bootstrapCompleted = false;
    try {
      await lockHolder.query('BEGIN');
      await lockHolder.query(`SELECT pg_advisory_xact_lock(hashtext('agro_lims_initial_setup'))`);

      const bootstrapPromise = bootstrapPlatformAdmin(env.ownerPool, {
        email: 'boot@agrobiotech.local',
        fullName: 'Boot Admin',
        password: 'StrongBootPassword!2026',
      }).then((res) => {
        bootstrapCompleted = true;
        return res;
      });

      await new Promise((r) => setTimeout(r, 80));
      expect(bootstrapCompleted).toBe(false);

      await lockHolder.query('COMMIT');
      const bootResult = await bootstrapPromise;
      expect(bootResult.createdUser).toBe(true);
    } finally {
      await lockHolder.query('ROLLBACK').catch(() => undefined);
      lockHolder.release();
    }

    await expect(
      initializeInitialSetup(env.appPool, env.config, {
        labName: 'Sonradan Kurulum Denemesi',
        labCode: 'AFTER-BOOT-01',
        labDepartment: 'Biyoteknoloji',
        adminFullName: 'Geç Kalan',
        adminEmail: 'late@agrobiotech.local',
        adminPassword: 'LateAdminPassword!2026',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      })
    ).rejects.toThrow(/zaten tamamlanmış/);
  });
});

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createGuardedTestPool, setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';
import {
  downloadAuthorizedFile,
  getAuthorizedFileVersions,
  listAuthorizedFiles,
  uploadAuthorizedFile,
  uploadNewFileVersion,
} from '../../src/modules/ops/files.service.js';
import {
  enqueueBackgroundJob,
  listAuthorizedJobEvents,
  processNextBackgroundJob,
  recoverStaleJobsOnStartup,
} from '../../src/modules/ops/jobs.service.js';
import { recordSystemLog } from '../../src/modules/ops/logger.js';
import { exportLimitedMetadataSnapshot, verifyBackupIntegrity } from '../../src/modules/ops/backup.service.js';
import { LocalFileStorageAdapter, setStorageAdapterForTests } from '../../src/modules/ops/storage.adapter.js';
import type { AdminActor } from '../../src/modules/admin/admin.types.js';
import { Client } from 'pg';

async function createApiSessionForUser(
  env: TestDbEnvironment,
  email: string,
  activeLabId: string
): Promise<{ userId: string; tokenHash: string; rawToken: string; csrfToken: string }> {
  const userRes = await env.ownerPool.query<{ id: string }>(`SELECT id FROM public.users WHERE email = $1`, [email]);
  const userId = userRes.rows[0]!.id;
  const rawToken = generateSecureToken(32);
  const tokenHash = hashTokenSha256(rawToken);
  const csrfToken = generateSecureToken(24);
  const csrfHash = hashTokenSha256(csrfToken);
  await env.ownerPool.query(
    `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
    [userId, activeLabId, tokenHash, csrfHash]
  );
  return { userId, tokenHash, rawToken, csrfToken };
}

describe('Y13: Platform Operations, File Storage, Job Queue, Diagnostics, Logging & Backup/Restore', () => {
  let env: TestDbEnvironment;
  let primaryTornDown = false;
  let storageTmpDir: string;
  let backupTmpDir: string;

  beforeAll(async () => {
    env = await setupTestDatabase();
    storageTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agro-lims-y13-storage-'));
    backupTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agro-lims-y13-backup-'));
    setStorageAdapterForTests(new LocalFileStorageAdapter(storageTmpDir));
  }, 60_000);

  afterAll(async () => {
    setStorageAdapterForTests(null);
    await fs.rm(storageTmpDir, { recursive: true, force: true });
    await fs.rm(backupTmpDir, { recursive: true, force: true });
    if (!primaryTornDown) {
      await env.teardown();
    }
  });

  beforeEach(async () => {
    await env.resetData();
  });

  it('enforces FORCE RLS, least-privilege grants, and append-only immutability on Y13 tables', async () => {
    const rlsRes = await env.ownerPool.query<{
      tablename: string;
      rowsecurity: boolean;
      forcerowsecurity: boolean;
    }>(
      `SELECT c.relname AS tablename, c.relrowsecurity AS rowsecurity, c.relforcerowsecurity AS forcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN (
           'stored_files', 'stored_file_versions', 'background_jobs',
           'background_job_events', 'system_logs', 'backup_records'
         )`
    );
    expect(rlsRes.rowCount).toBe(6);
    for (const row of rlsRes.rows) {
      expect(row.rowsecurity).toBe(true);
      expect(row.forcerowsecurity).toBe(true);
    }

    const privRes = await env.ownerPool.query<{ table_name: string; can_delete: boolean }>(
      `SELECT t AS table_name, has_table_privilege('lims_app', 'public.' || t, 'DELETE') AS can_delete
       FROM unnest(ARRAY['stored_files','stored_file_versions','background_jobs','background_job_events','system_logs','backup_records']) AS t`
    );
    for (const row of privRes.rows) {
      expect(row.can_delete).toBe(false);
    }
  });

  it('validates file MIME/magic-bytes, enforces lab isolation, verifies SHA-256 integrity, and keeps immutable version history', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const piSession = await createApiSessionForUser(env, seeded.users.piEmail, seeded.labs.genomicsLabId);
    const pathSession = await createApiSessionForUser(env, seeded.users.pathologistEmail, seeded.labs.pathologyLabId);

    const genomicsActor: AdminActor = {
      userId: piSession.userId,
      labId: seeded.labs.genomicsLabId,
      role: 'principal_investigator',
      sessionTokenHash: piSession.tokenHash,
      ipAddress: '127.0.0.1',
    };
    const pathActor: AdminActor = {
      userId: pathSession.userId,
      labId: seeded.labs.pathologyLabId,
      role: 'principal_investigator',
      sessionTokenHash: pathSession.tokenHash,
      ipAddress: '127.0.0.1',
    };

    // Disguised executable must be rejected
    await expect(
      uploadAuthorizedFile(env.appPool, genomicsActor, {
        filename: 'malware.pdf',
        mimeType: 'application/pdf',
        bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00]),
        entityType: 'project',
      })
    ).rejects.toThrow(/Çalıştırılabilir ikili dosyalar yüklenemez/);

    // Valid PNG upload
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const uploaded = await uploadAuthorizedFile(env.appPool, genomicsActor, {
      filename: 'jel-goruntusu.png',
      mimeType: 'image/png',
      bytes: pngBytes,
      entityType: 'experiment',
    });
    expect(uploaded.currentVersion).toBe(1);

    // Version 2 upload
    const pngBytesV2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x02]);
    const v2 = await uploadNewFileVersion(env.appPool, genomicsActor, uploaded.id, {
      filename: 'jel-goruntusu-v2.png',
      mimeType: 'image/png',
      bytes: pngBytesV2,
      notes: 'Kontrast iyileştirildi',
    });
    expect(v2.currentVersion).toBe(2);

    const versions = await getAuthorizedFileVersions(env.appPool, genomicsActor, uploaded.id);
    expect(versions.length).toBe(2);
    expect(versions[0]!.versionNumber).toBe(2);
    expect(versions[1]!.versionNumber).toBe(1);

    // Immutable stored_file_versions check
    await expect(
      env.ownerPool.query(`DELETE FROM public.stored_file_versions WHERE id = $1`, [versions[0]!.id])
    ).rejects.toThrow(/IMMUTABLE_OPS_HISTORY/);

    // Lab isolation: Pathology Lab cannot list or download Genomics Lab file
    const pathFiles = await listAuthorizedFiles(env.appPool, pathActor);
    expect(pathFiles.find((f) => f.id === uploaded.id)).toBeUndefined();
    await expect(downloadAuthorizedFile(env.appPool, pathActor, uploaded.id)).rejects.toThrow(/bulunamadı/);

    // Authorized download succeeds and verifies SHA-256
    const dl = await downloadAuthorizedFile(env.appPool, genomicsActor, uploaded.id);
    expect(dl.bytes.equals(pngBytesV2)).toBe(true);

    // Corrupt file on disk -> integrity verification catches it
    const keyRes = await env.ownerPool.query<{ storage_key: string }>(
      `SELECT storage_key FROM public.stored_files WHERE id = $1`,
      [uploaded.id]
    );
    await fs.writeFile(path.join(storageTmpDir, keyRes.rows[0]!.storage_key), Buffer.from('corrupted'));
    await expect(downloadAuthorizedFile(env.appPool, genomicsActor, uploaded.id)).rejects.toThrow(
      /bütünlük doğrulaması/
    );
  });

  it('handles background job idempotency, concurrency locking, retries, timeouts, and startup recovery', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const piSession = await createApiSessionForUser(env, seeded.users.piEmail, seeded.labs.genomicsLabId);
    const actor: AdminActor = {
      userId: piSession.userId,
      labId: seeded.labs.genomicsLabId,
      role: 'principal_investigator',
      sessionTokenHash: piSession.tokenHash,
      ipAddress: '127.0.0.1',
    };

    // 1. Idempotency deduplication
    const first = await enqueueBackgroundJob(env.appPool, actor, {
      jobType: 'expired_invitations_cleanup',
      idempotencyKey: 'cleanup-run-1',
    });
    const second = await enqueueBackgroundJob(env.appPool, actor, {
      jobType: 'expired_invitations_cleanup',
      idempotencyKey: 'cleanup-run-1',
    });
    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.job.id).toBe(first.job.id);

    // 2. Concurrent worker claim: only 1 of 2 workers claims the job
    const [r1, r2] = await Promise.all([
      processNextBackgroundJob(env.appPool),
      processNextBackgroundJob(env.appPool),
    ]);
    const processedCount = [r1, r2].filter((r) => r.processed).length;
    expect(processedCount).toBe(1);

    const events = await listAuthorizedJobEvents(env.appPool, actor, first.job.id);
    expect(events.map((e) => e.eventType)).toContain('completed');

    // 3. Retry & failure after maxAttempts
    const failJob = await enqueueBackgroundJob(env.appPool, actor, {
      jobType: 'report_generation',
      payload: { _simulateFailure: true },
      maxAttempts: 2,
    });
    const f1 = await processNextBackgroundJob(env.appPool);
    expect(f1.status).toBe('pending'); // retry scheduled
    // Make next_run_at immediate for test
    await env.ownerPool.query(`UPDATE public.background_jobs SET next_run_at = now() WHERE id = $1`, [failJob.job.id]);
    const f2 = await processNextBackgroundJob(env.appPool);
    expect(f2.status).toBe('failed');

    // 4. Timeout enforcement
    await enqueueBackgroundJob(env.appPool, actor, {
      jobType: 'report_generation',
      payload: { _simulateDelayMs: 250 },
      timeoutMs: 100,
      maxAttempts: 1,
    });
    const tOut = await processNextBackgroundJob(env.appPool);
    expect(tOut.status).toBe('failed');

    // 5. Startup recovery of interrupted running job
    const stuckJob = await enqueueBackgroundJob(env.appPool, actor, {
      jobType: 'retention_policy_check',
      maxAttempts: 2,
    });
    await env.ownerPool.query(
      `UPDATE public.background_jobs SET status = 'running', attempt_count = 1, lock_token = 'crashed-proc', locked_at = now() WHERE id = $1`,
      [stuckJob.job.id]
    );
    const recovered = await recoverStaleJobsOnStartup(env.appPool);
    expect(recovered).toBe(1);
    const afterRec = await env.ownerPool.query<{ status: string }>(
      `SELECT status FROM public.background_jobs WHERE id = $1`,
      [stuckJob.job.id]
    );
    expect(afterRec.rows[0]!.status).toBe('pending');
  });

  it('exposes liveness/readiness, blocks unauthorized diagnostics, redacts secrets in logs, and verifies backup + isolated restore DB', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    await env.ownerPool.query(`UPDATE public.users SET is_platform_admin = true WHERE email = $1`, [
      seeded.users.piEmail,
    ]);
    const platSession = await createApiSessionForUser(env, seeded.users.piEmail, seeded.labs.genomicsLabId);
    const resSession = await createApiSessionForUser(env, seeded.users.researcherEmail, seeded.labs.genomicsLabId);

    const app = await buildApp({ config: env.config, pool: env.appPool });
    try {
      const origin = env.config.ALLOWED_ORIGINS[0]!;
      const resLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: seeded.users.researcherEmail, password: seeded.users.demoPassword },
      });
      expect(resLogin.statusCode).toBe(200);
      const resCookie = (resLogin.headers['set-cookie'] as string[])[0]!.split(';')[0]!;

      const platLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { email: seeded.users.piEmail, password: seeded.users.demoPassword },
      });
      expect(platLogin.statusCode).toBe(200);
      const platCookie = (platLogin.headers['set-cookie'] as string[])[0]!.split(';')[0]!;

      const liveRes = await app.inject({ method: 'GET', url: '/health/live' });
      expect(liveRes.statusCode).toBe(200);
      expect(liveRes.json().status).toBe('alive');

      const readyRes = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(readyRes.statusCode).toBe(200);
      expect(readyRes.json().status).toBe('ready');

      // Unauthorized researcher cannot access /api/v1/ops/diagnostics
      const unauthDiag = await app.inject({
        method: 'GET',
        url: '/api/v1/ops/diagnostics',
        headers: { cookie: resCookie },
      });
      expect(unauthDiag.statusCode).toBe(403);

      // Platform admin gets sanitized diagnostics
      const okDiag = await app.inject({
        method: 'GET',
        url: '/api/v1/ops/diagnostics',
        headers: { cookie: platCookie },
      });
      expect(okDiag.statusCode).toBe(200);
      expect(JSON.stringify(okDiag.json())).not.toContain('postgres://');
    } finally {
      await app.close();
    }

    // Secret redaction in system_logs
    await recordSystemLog(env.appPool, {
      level: 'error',
      module: 'test.redaction',
      action: 'connect',
      message: 'Failed postgresql://user:supersecret@127.0.0.1:5432/db with Bearer abc123xyz',
      metadata: { password: 'MySecretPassword', token: 'tok_123', safeField: 'visible' },
    });
    const logRes = await env.ownerPool.query<{ message: string; metadata: Record<string, unknown> }>(
      `SELECT message, metadata FROM public.system_logs WHERE module = 'test.redaction' ORDER BY created_at DESC LIMIT 1`
    );
    expect(logRes.rows[0]!.message).not.toContain('supersecret');
    expect(logRes.rows[0]!.message).not.toContain('abc123xyz');
    expect(logRes.rows[0]!.metadata.password).toBe('[REDACTED]');
    expect(logRes.rows[0]!.metadata.token).toBe('[REDACTED]');
    expect(logRes.rows[0]!.metadata.safeField).toBe('visible');

    // Backup creation, checksum verification & isolated test database restore verification
    const platActor: AdminActor = {
      userId: platSession.userId,
      labId: seeded.labs.genomicsLabId,
      role: 'principal_investigator',
      sessionTokenHash: platSession.tokenHash,
      ipAddress: '127.0.0.1',
    };
    const uploaded = await uploadAuthorizedFile(env.appPool, platActor, {
      filename: 'yedek-test.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Y13 backup restore verification payload', 'utf8'),
      entityType: 'system',
    });

    const backup = await exportLimitedMetadataSnapshot(env.appPool, platActor, { backupDir: backupTmpDir });
    expect(backup.status).toBe('completed');
    expect(backup.sha256Checksum).toHaveLength(64);

    const verifyRes = await verifyBackupIntegrity(env.appPool, platActor, backup.id);
    expect(verifyRes.ok).toBe(true);
    expect(verifyRes.storageFilesChecked).toBe(1);

    // Tear down primary cluster before starting separate isolated restore cluster
    // to stay within OS SysV shared-memory (SHMMNI) limits.
    await env.teardown();
    primaryTornDown = true;

    // Restore verification onto a SEPARATE isolated test database instance
    const restoreEnv = await setupTestDatabase();
    try {
      const snapshotRaw = await fs.readFile(backup.dbArtifactPath!, 'utf8');
      const snapshot = JSON.parse(snapshotRaw) as {
        latestMigrationVersion: string;
        data: { labs: Array<{ id: string; code: string; name: string; department: string; is_active: boolean }> };
        storageArtifacts: Array<{ id: string; sha256Checksum: string }>;
      };

      const migCheck = await restoreEnv.ownerPool.query<{ max_ver: string }>(
        `SELECT max(version) AS max_ver FROM public.schema_migrations`
      );
      expect(migCheck.rows[0]!.max_ver).toBe(snapshot.latestMigrationVersion);

      for (const lab of snapshot.data.labs) {
        await restoreEnv.ownerPool.query(
          `INSERT INTO public.labs (id, code, name, department, is_active) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
          [lab.id, lab.code, lab.name, lab.department, lab.is_active]
        );
      }
      const countRes = await restoreEnv.ownerPool.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM public.labs`);
      expect(countRes.rows[0]!.cnt).toBe(snapshot.data.labs.length);
      expect(snapshot.storageArtifacts.some((a) => a.id === uploaded.id)).toBe(true);
    } finally {
      await restoreEnv.teardown();
    }
  });
});

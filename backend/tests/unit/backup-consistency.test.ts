import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { DbPool } from '../../src/db/pool.js';
import type { AdminActor } from '../../src/modules/admin/admin.types.js';
import {
  assertNoSymlinkAndInsideRoot,
  createPlatformBackup,
  exportLimitedMetadataSnapshot,
  preflightRestoreBackup,
  resolveSafeBackupDirWithinRoot,
  restorePlatformBackup,
  verifyBackupIntegrity,
} from '../../src/modules/ops/backup.service.js';
import { resetSetupRateLimiterForTests } from '../../src/modules/setup/setup.routes.js';
import {
  acquireStorageSnapshotQuiesceLock,
  withStorageMutationPermit,
} from '../../src/modules/ops/storage.adapter.js';

const tmpDirs: string[] = [];

async function makeTmpDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

const dummyActor: AdminActor = {
  userId: '00000000-0000-4000-8000-000000000001',
  labId: '00000000-0000-4000-8000-000000000002',
  role: 'lab_admin',
  sessionTokenHash: 'a'.repeat(64),
  ipAddress: '127.0.0.1',
};

describe('Y23.1.3: Consistent Backup & Safe Restore Controls', () => {
  afterEach(async () => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('serializes storage mutations against snapshot quiesce lock', async () => {
    const events: string[] = [];

    // Start an in-flight mutation
    const mut1 = withStorageMutationPermit(async () => {
      events.push('mut1:start');
      await new Promise((r) => setTimeout(r, 60));
      events.push('mut1:end');
    });

    // Request snapshot quiesce lock while mut1 is in flight
    await new Promise((r) => setTimeout(r, 15));
    const quiescePromise = acquireStorageSnapshotQuiesceLock().then((release) => {
      events.push('quiesce:acquired');
      return release;
    });

    // Start mut2 while quiesce is pending/active -> must wait until quiesce is released
    await new Promise((r) => setTimeout(r, 10));
    const mut2 = withStorageMutationPermit(async () => {
      events.push('mut2:start');
    });

    const release = await quiescePromise;
    await new Promise((r) => setTimeout(r, 30));
    events.push('quiesce:releasing');
    release();

    await Promise.all([mut1, mut2]);
    expect(events).toEqual([
      'mut1:start',
      'mut1:end',
      'quiesce:acquired',
      'quiesce:releasing',
      'mut2:start',
    ]);
  });

  it('cleans up staging directory and fails closed when pg_dump is unavailable', async () => {
    const backupDir = await makeTmpDir('y23-backup-fail-');
    const mockClient = {
      on: () => undefined,
      off: () => undefined,
      query: async (sql: string) => {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
        if (sql.includes('app_current_user_id')) {
          return { rows: [{ user_id: dummyActor.userId, lab_id: dummyActor.labId }] };
        }
        if (sql.includes('app_is_platform_admin')) return { rows: [{ p: true }] };
        if (sql.includes('INSERT INTO public.backup_records')) return { rows: [{ id: 'b-fail-1' }] };
        if (sql.includes('SELECT version()')) return { rows: [{ v: 'PostgreSQL 16.4' }] };
        if (sql.includes('schema_migrations')) return { rows: [{ version: '023', filename: '023.sql', checksum_sha256: 'abc' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    };
    const mockPool = {
      connect: async () => mockClient,
    } as unknown as DbPool;

    await expect(
      createPlatformBackup(mockPool, dummyActor, {
        backupDir,
        pgDumpBin: '/nonexistent/path/to/pg_dump',
      })
    ).rejects.toThrow(/pg_dump aracı/);

    const entries = await fs.readdir(backupDir);
    expect(entries).toEqual([]);
  });

  it('rejects concurrent backup operations with 409 BACKUP_IN_PROGRESS', async () => {
    const backupDir = await makeTmpDir('y23-backup-conc-');
    let slowGateResolve!: () => void;
    const slowGate = new Promise<void>((r) => {
      slowGateResolve = r;
    });

    const mockClient = {
      on: () => undefined,
      off: () => undefined,
      query: async (sql: string) => {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
        if (sql.includes('app_current_user_id')) {
          return { rows: [{ user_id: dummyActor.userId, lab_id: dummyActor.labId }] };
        }
        if (sql.includes('app_is_platform_admin')) return { rows: [{ p: true }] };
        if (sql.includes('INSERT INTO public.backup_records')) return { rows: [{ id: 'b-conc-1' }] };
        if (sql.includes('SELECT version()')) {
          await slowGate;
          return { rows: [{ v: 'PostgreSQL 16.4' }] };
        }
        if (sql.includes('schema_migrations')) return { rows: [{ version: '023', filename: '023.sql', checksum_sha256: 'abc' }], rowCount: 1 };
        if (sql.includes('FROM public.backup_records b')) {
          return { rows: [{ id: 'b-conc-1', status: 'completed' }] };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    };
    const mockPool = {
      connect: async () => mockClient,
    } as unknown as DbPool;

    const firstBackup = exportLimitedMetadataSnapshot(mockPool, dummyActor, { backupDir });
    await new Promise((r) => setTimeout(r, 30));

    await expect(exportLimitedMetadataSnapshot(mockPool, dummyActor, { backupDir })).rejects.toThrow(
      /devam ediyor/
    );

    slowGateResolve();
    const completed = await firstBackup;
    expect(completed.id).toBe('b-conc-1');
  });

  it('rejects unsupported restore format, corrupted manifest, checksum mismatch, and incompatible versions before touching live data', async () => {
    const backupDir = await makeTmpDir('y23-restore-val-');
    const storageRoot = await makeTmpDir('y23-restore-storage-');
    const dbPayload = Buffer.from('{"test":true}', 'utf8');
    const dbSha = createHash('sha256').update(dbPayload).digest('hex');
    await fs.writeFile(path.join(backupDir, 'db.dump'), dbPayload);

    const mockClient = {
      on: () => undefined,
      off: () => undefined,
      query: async (sql: string) => {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
        if (sql.includes('app_current_user_id')) {
          return { rows: [{ user_id: dummyActor.userId, lab_id: dummyActor.labId }] };
        }
        if (sql.includes('app_is_platform_admin')) return { rows: [{ p: true }] };
        if (sql.includes('SELECT version()')) return { rows: [{ v: 'PostgreSQL 16.4' }] };
        if (sql.includes('schema_migrations')) return { rows: [{ version: '023' }] };
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    };
    const mockPool = {
      connect: async () => mockClient,
    } as unknown as DbPool;

    // 1. Missing manifest
    await expect(
      restorePlatformBackup(mockPool, dummyActor, { backupDir, targetStorageRoot: storageRoot })
    ).rejects.toThrow(/manifest/);

    // 1b. Limited metadata export format rejected for full restore
    await fs.writeFile(
      path.join(backupDir, 'manifest.json'),
      JSON.stringify({
        formatVersion: 2,
        backupFormat: 'limited_metadata_export_v1',
        backupId: 'b-limited',
        createdAt: new Date().toISOString(),
        appVersion: '1.0.0-rc.3',
        pgVersion: 'PostgreSQL 16.4',
        latestMigrationVersion: '023',
        externalTargetConfigured: false,
        dbArtifactFilename: 'db.dump',
        dbSha256: dbSha,
        dbSizeBytes: dbPayload.length,
        fileCount: 0,
        totalStorageBytes: 0,
        storageArtifacts: [],
      })
    );
    await expect(
      restorePlatformBackup(mockPool, dummyActor, { backupDir, targetStorageRoot: storageRoot })
    ).rejects.toThrow(/Yalnızca pg_dump_custom/);

    // 2. Checksum mismatch
    await fs.writeFile(
      path.join(backupDir, 'manifest.json'),
      JSON.stringify({
        formatVersion: 2,
        backupFormat: 'pg_dump_custom',
        backupId: 'b-bad-sha',
        createdAt: new Date().toISOString(),
        appVersion: '1.0.0-rc.3',
        pgVersion: 'PostgreSQL 16.4',
        latestMigrationVersion: '023',
        externalTargetConfigured: false,
        dbArtifactFilename: 'db.dump',
        dbSha256: '0'.repeat(64),
        dbSizeBytes: dbPayload.length,
        fileCount: 0,
        totalStorageBytes: 0,
        storageArtifacts: [],
      })
    );
    await expect(
      restorePlatformBackup(mockPool, dummyActor, { backupDir, targetStorageRoot: storageRoot })
    ).rejects.toThrow(/SHA-256/);

    // 3. Newer PostgreSQL major version rejected
    await fs.writeFile(
      path.join(backupDir, 'manifest.json'),
      JSON.stringify({
        formatVersion: 2,
        backupFormat: 'pg_dump_custom',
        backupId: 'b-pg19',
        createdAt: new Date().toISOString(),
        appVersion: '1.0.0-rc.3',
        pgVersion: 'PostgreSQL 19.0',
        latestMigrationVersion: '023',
        externalTargetConfigured: false,
        dbArtifactFilename: 'db.dump',
        dbSha256: dbSha,
        dbSizeBytes: dbPayload.length,
        fileCount: 0,
        totalStorageBytes: 0,
        storageArtifacts: [],
      })
    );
    await expect(
      restorePlatformBackup(mockPool, dummyActor, { backupDir, targetStorageRoot: storageRoot })
    ).rejects.toThrow(/PostgreSQL sürümü/);

    // 4. Newer migration version rejected
    await fs.writeFile(
      path.join(backupDir, 'manifest.json'),
      JSON.stringify({
        formatVersion: 2,
        backupFormat: 'pg_dump_custom',
        backupId: 'b-mig999',
        createdAt: new Date().toISOString(),
        appVersion: '1.0.0-rc.3',
        pgVersion: 'PostgreSQL 16.4',
        latestMigrationVersion: '999',
        externalTargetConfigured: false,
        dbArtifactFilename: 'db.dump',
        dbSha256: dbSha,
        dbSizeBytes: dbPayload.length,
        fileCount: 0,
        totalStorageBytes: 0,
        storageArtifacts: [],
      })
    );
    await expect(
      restorePlatformBackup(mockPool, dummyActor, { backupDir, targetStorageRoot: storageRoot })
    ).rejects.toThrow(/şema sürümü/);
  });

  it('blocks backup directory path traversal and enforces explicit restore confirmation', async () => {
    const backupRoot = await makeTmpDir('y23-backup-root-');

    expect(() => resolveSafeBackupDirWithinRoot(backupRoot, '../etc/passwd')).toThrow(/Geçersiz yedek dizini/);
    expect(() => resolveSafeBackupDirWithinRoot(backupRoot, '/etc/passwd')).toThrow(/Geçersiz yedek dizini/);
    expect(() => resolveSafeBackupDirWithinRoot(backupRoot, 'foo/bar')).toThrow(/Geçersiz yedek dizini/);
    expect(() => resolveSafeBackupDirWithinRoot(backupRoot, 'foo\\bar')).toThrow(/Geçersiz yedek dizini/);

    const validPath = resolveSafeBackupDirWithinRoot(backupRoot, '11111111-2222-4333-8444-555555555555');
    expect(validPath).toBe(
      path.join(path.resolve(backupRoot), 'backup-11111111-2222-4333-8444-555555555555')
    );

    const mockPool = {} as unknown as DbPool;
    await expect(
      restorePlatformBackup(mockPool, dummyActor, {
        backupDir: validPath,
        requireConfirmation: true,
        confirmOverwrite: false,
      })
    ).rejects.toThrow(/confirmOverwrite: true/);

    // Symlink escape detection via assertNoSymlinkAndInsideRoot and restorePlatformBackup
    const externalDir = await makeTmpDir('y23-external-secret-');
    const symlinkDir = path.join(backupRoot, 'backup-symlink-escape');
    await fs.symlink(externalDir, symlinkDir);

    await expect(assertNoSymlinkAndInsideRoot(symlinkDir, backupRoot)).rejects.toThrow(/sembolik bağlantı/);
    await expect(
      restorePlatformBackup(mockPool, dummyActor, {
        backupDir: symlinkDir,
        backupRootDir: backupRoot,
        requireConfirmation: true,
        confirmOverwrite: true,
      })
    ).rejects.toThrow(/sembolik bağlantı/);

    // Insufficient disk space check on restore
    const validBackupDir = path.join(backupRoot, 'backup-diskfull');
    await fs.mkdir(validBackupDir, { recursive: true });
    const dbPayload = Buffer.from('pgdump-bytes', 'utf8');
    const dbSha = createHash('sha256').update(dbPayload).digest('hex');
    await fs.writeFile(path.join(validBackupDir, 'db.dump'), dbPayload);
    await fs.writeFile(
      path.join(validBackupDir, 'manifest.json'),
      JSON.stringify({
        formatVersion: 2,
        backupFormat: 'pg_dump_custom',
        backupId: 'b-diskfull',
        createdAt: new Date().toISOString(),
        appVersion: '1.0.0-rc.3',
        pgVersion: 'PostgreSQL 16.4',
        latestMigrationVersion: '026',
        externalTargetConfigured: false,
        dbArtifactFilename: 'db.dump',
        dbSha256: dbSha,
        dbSizeBytes: dbPayload.length,
        fileCount: 0,
        totalStorageBytes: 0,
        storageArtifacts: [],
      })
    );
    await expect(
      restorePlatformBackup(mockPool, dummyActor, {
        backupDir: validBackupDir,
        backupRootDir: backupRoot,
        minFreeBytes: Number.MAX_SAFE_INTEGER,
      })
    ).rejects.toThrow(/yeterli boş disk alanı yok/);
  });

  it('rejects symlinked artifacts, path traversal, and size/count mismatches in preflightRestoreBackup, verifyBackupIntegrity, and restorePlatformBackup', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'y2331-preflight-unit-'));
    try {
      const backupRoot = path.join(tmpRoot, 'backups');
      const targetOutside = path.join(tmpRoot, 'outside-secret.txt');
      await fs.writeFile(targetOutside, 'sensitive-host-content');

      const dbPayload = Buffer.from('-- pg dump test fixture\n');
      const dbSha = createHash('sha256').update(dbPayload).digest('hex');
      const binPayload = Buffer.from('binary-artifact-v1');
      const binSha = createHash('sha256').update(binPayload).digest('hex');

      const localActor: AdminActor = {
        userId: '11111111-1111-4111-8111-111111111111',
        labId: '22222222-2222-4222-8222-222222222222',
        role: 'lab_admin',
        sessionTokenHash: 'a'.repeat(64),
        ipAddress: '127.0.0.1',
      };

      let verifyRecord: {
        manifest_path: string;
        db_artifact_path: string;
        storage_artifact_path: string;
        sha256_checksum: string;
      } | null = null;

      const handleQuery = async (sqlText: string) => {
        const sql = String(sqlText);
        if (sql.includes('app_current_user_id')) {
          return { rows: [{ user_id: localActor.userId, lab_id: localActor.labId }], rowCount: 1 };
        }
        if (sql.includes('app_is_platform_admin')) {
          return { rows: [{ p: true }], rowCount: 1 };
        }
        if (sql.includes('SELECT version()')) {
          return { rows: [{ v: 'PostgreSQL 16.16' }], rowCount: 1 };
        }
        if (sql.includes('FROM public.schema_migrations')) {
          return { rows: [{ version: '026' }], rowCount: 1 };
        }
        if (sql.includes('FROM public.backup_records WHERE id = $1')) {
          return { rows: verifyRecord ? [verifyRecord] : [], rowCount: verifyRecord ? 1 : 0 };
        }
        if (sql.includes('pg_try_advisory_lock')) {
          return { rows: [{ acquired: true }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      };

      const localMockPool = {
        query: handleQuery,
        connect: async () => ({
          query: handleQuery,
          release: () => undefined,
          on: () => undefined,
          off: () => undefined,
          removeListener: () => undefined,
        }),
      } as unknown as DbPool;

      const writeFixture = async (
        name: string,
        opts: {
          symlinkDb?: boolean;
          symlinkStorage?: boolean;
          dbArtifactFilename?: string;
          backupRelPath?: string;
          storageKey?: string;
          dbSizeBytes?: number;
          artSizeBytes?: number;
          fileCount?: number;
        } = {}
      ) => {
        const dir = path.join(backupRoot, name);
        await fs.mkdir(path.join(dir, 'storage'), { recursive: true });

        if (opts.symlinkDb) {
          await fs.symlink(targetOutside, path.join(dir, 'db.dump'));
        } else {
          await fs.writeFile(path.join(dir, 'db.dump'), dbPayload);
        }

        if (opts.symlinkStorage) {
          await fs.symlink(targetOutside, path.join(dir, 'storage', 'art-1.bin'));
        } else {
          await fs.writeFile(path.join(dir, 'storage', 'art-1.bin'), binPayload);
        }

        const manifest = {
          formatVersion: 2,
          backupFormat: 'pg_dump_custom',
          backupId: '33333333-3333-4333-8333-333333333333',
          createdAt: '2026-11-26T00:00:00.000Z',
          appVersion: '1.0.0',
          pgVersion: 'PostgreSQL 16.16',
          latestMigrationVersion: '026',
          externalTargetConfigured: false,
          dbArtifactFilename: opts.dbArtifactFilename ?? 'db.dump',
          dbSha256: dbSha,
          dbSizeBytes: opts.dbSizeBytes ?? dbPayload.length,
          fileCount: opts.fileCount ?? 1,
          totalStorageBytes: binPayload.length,
          storageArtifacts: [
            {
              id: '44444444-4444-4444-8444-444444444444',
              storageKey: opts.storageKey ?? 'labs/lab1/art-1.bin',
              sha256Checksum: binSha,
              sizeBytes: opts.artSizeBytes ?? binPayload.length,
              backupRelPath: opts.backupRelPath ?? 'storage/art-1.bin',
            },
          ],
        };
        await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
        return dir;
      };

      const symDbDir = await writeFixture('bkp-sym-db', { symlinkDb: true });
      const preSymDb = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: symDbDir,
        backupRootDir: backupRoot,
      });
      expect(preSymDb.compatible).toBe(false);
      expect(preSymDb.dbDumpSha256Verified).toBe(false);
      expect(preSymDb.issues.join(' ')).toMatch(/sembolik bağlantı|symlink/i);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: symDbDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/sembolik bağlantı|symlink/i);

      verifyRecord = {
        manifest_path: path.join(symDbDir, 'manifest.json'),
        db_artifact_path: path.join(symDbDir, 'db.dump'),
        storage_artifact_path: path.join(symDbDir, 'storage'),
        sha256_checksum: dbSha,
      };
      const verifySymDb = await verifyBackupIntegrity(
        localMockPool,
        localActor,
        '33333333-3333-4333-8333-333333333333'
      );
      expect(verifySymDb.ok).toBe(false);

      const symStorageDir = await writeFixture('bkp-sym-storage', { symlinkStorage: true });
      const preSymStorage = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: symStorageDir,
        backupRootDir: backupRoot,
      });
      expect(preSymStorage.compatible).toBe(false);
      expect(preSymStorage.storageFilesSha256Verified).toBe(false);
      expect(preSymStorage.issues.join(' ')).toMatch(/sembolik bağlantı|symlink/i);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: symStorageDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/sembolik bağlantı|symlink/i);

      const badDbRelDir = await writeFixture('bkp-bad-dbrel', { dbArtifactFilename: '../escape.dump' });
      const preBadDbRel = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: badDbRelDir,
        backupRootDir: backupRoot,
      });
      expect(preBadDbRel.compatible).toBe(false);
      expect(preBadDbRel.issues.join(' ')).toMatch(/Geçersiz veritabanı yedek dosya adı/);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: badDbRelDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/Geçersiz veritabanı yedek dosya adı/);

      const badArtRelDir = await writeFixture('bkp-bad-artrel', { backupRelPath: '../escape.bin' });
      const preBadArtRel = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: badArtRelDir,
        backupRootDir: backupRoot,
      });
      expect(preBadArtRel.compatible).toBe(false);
      expect(preBadArtRel.issues.join(' ')).toMatch(/Geçersiz manifest dosya yolu \(backupRelPath\)/);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: badArtRelDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/Geçersiz manifest dosya yolu \(backupRelPath\)/);

      const badKeyDir = await writeFixture('bkp-bad-key', { storageKey: '../escape-key.bin' });
      const preBadKey = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: badKeyDir,
        backupRootDir: backupRoot,
      });
      expect(preBadKey.compatible).toBe(false);
      expect(preBadKey.issues.join(' ')).toMatch(/Geçersiz manifest dosya yolu \(storageKey\)/);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: badKeyDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/Geçersiz manifest dosya yolu \(storageKey\)/);

      const badDbSizeDir = await writeFixture('bkp-bad-dbsize', { dbSizeBytes: dbPayload.length + 5 });
      const preBadDbSize = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: badDbSizeDir,
        backupRootDir: backupRoot,
      });
      expect(preBadDbSize.compatible).toBe(false);
      expect(preBadDbSize.dbDumpSha256Verified).toBe(false);
      expect(preBadDbSize.issues.join(' ')).toMatch(/boyutu manifest ile uyuşmuyor/);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: badDbSizeDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/boyut doğrulamasından geçemedi/);

      verifyRecord = {
        manifest_path: path.join(badDbSizeDir, 'manifest.json'),
        db_artifact_path: path.join(badDbSizeDir, 'db.dump'),
        storage_artifact_path: path.join(badDbSizeDir, 'storage'),
        sha256_checksum: dbSha,
      };
      const verifyBadSize = await verifyBackupIntegrity(
        localMockPool,
        localActor,
        '33333333-3333-4333-8333-333333333333'
      );
      expect(verifyBadSize.ok).toBe(false);

      const badArtSizeDir = await writeFixture('bkp-bad-artsize', { artSizeBytes: binPayload.length + 5 });
      const preBadArtSize = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: badArtSizeDir,
        backupRootDir: backupRoot,
      });
      expect(preBadArtSize.compatible).toBe(false);
      expect(preBadArtSize.storageFilesSha256Verified).toBe(false);
      expect(preBadArtSize.issues.join(' ')).toMatch(/boyutu manifest ile uyuşmuyor/);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: badArtSizeDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/boyutu uyuşmuyor/);

      const badCountDir = await writeFixture('bkp-bad-count', { fileCount: 2 });
      const preBadCount = await preflightRestoreBackup(localMockPool, localActor, {
        backupDir: badCountDir,
        backupRootDir: backupRoot,
      });
      expect(preBadCount.compatible).toBe(false);
      expect(preBadCount.storageFilesSha256Verified).toBe(false);
      expect(preBadCount.issues.join(' ')).toMatch(/fileCount/);
      await expect(
        restorePlatformBackup(localMockPool, localActor, { backupDir: badCountDir, backupRootDir: backupRoot })
      ).rejects.toThrow(/dosya sayısı depolama listesiyle uyuşmuyor/);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects missing/untrusted Origin (403) and rate-limits POST /setup/initialize (429 RATE_LIMITED)', async () => {
    resetSetupRateLimiterForTests();
    const cfg = loadConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '4000',
      DATABASE_APP_URL: 'postgres://lims_app:test_app_pw_123456@127.0.0.1:54339/agro_lims_unit_tmp_test',
      DATABASE_MIGRATE_URL: 'postgres://lims_owner:test_owner_pw_123456@127.0.0.1:54339/agro_lims_unit_tmp_test',
      ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
      DESKTOP_LOCAL_MODE: 'true',
    });
    const mockSetupPool = {
      query: async () => ({ rows: [{ user_count: 1, cnt: 1 }], rowCount: 1 }),
      connect: async () => ({
        query: async () => ({ rows: [{ user_count: 1, cnt: 1 }], rowCount: 1 }),
        release: () => undefined,
      }),
    } as unknown as DbPool;

    const app = await buildApp({ config: cfg, pool: mockSetupPool });
    try {
      const missingOrigin = await app.inject({
        method: 'POST',
        url: '/setup/initialize',
        remoteAddress: '127.0.0.1',
        payload: {},
      });
      expect(missingOrigin.statusCode).toBe(403);

      const badOrigin = await app.inject({
        method: 'POST',
        url: '/setup/initialize',
        remoteAddress: '127.0.0.1',
        headers: { origin: 'https://evil.example' },
        payload: {},
      });
      expect(badOrigin.statusCode).toBe(403);

      for (let i = 0; i < 10; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/setup/initialize',
          remoteAddress: '10.20.30.40',
          headers: { origin: 'http://127.0.0.1:4173' },
          payload: {},
        });
        expect(res.statusCode).not.toBe(429);
      }

      const eleventh = await app.inject({
        method: 'POST',
        url: '/setup/initialize',
        remoteAddress: '10.20.30.40',
        headers: { origin: 'http://127.0.0.1:4173' },
        payload: {},
      });
      expect(eleventh.statusCode).toBe(429);
      expect(eleventh.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    } finally {
      resetSetupRateLimiterForTests();
      await app.close();
    }
  });

  it('rejects restore _simulate* test hooks when NODE_ENV is not test', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const mockPool = {} as DbPool;
    const dummyActor: AdminActor = {
      userId: '11111111-1111-4111-8111-111111111111',
      labId: '22222222-2222-4222-8222-222222222222',
      role: 'lab_admin',
      sessionTokenHash: 'a'.repeat(64),
      ipAddress: '127.0.0.1',
    };

    try {
      process.env.NODE_ENV = 'production';
      for (const hook of [
        { _simulatePostDbStorageRenameFailure: true },
        { _simulatePostDbStorageRenameFailure: 1 },
        { _simulateCrashAfterDbRestore: true },
        { _simulateSafetyBackupVerifyFailure: true },
      ]) {
        await expect(
          restorePlatformBackup(mockPool, dummyActor, {
            backupDir: '/nonexistent-should-fail-before-fs',
            ...hook,
          })
        ).rejects.toMatchObject({
          statusCode: 400,
          code: 'SIMULATION_HOOKS_TEST_ONLY',
        });
      }
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});

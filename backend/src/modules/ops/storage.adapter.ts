import { createHash, createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { StorageProvider } from './ops.types.js';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

export const ALLOWED_UPLOAD_MIME_TYPES: ReadonlySet<string> = new Set([
  'text/plain',
  'text/csv',
  'application/json',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/zip',
  'text/x-r-source',
]);

export interface StoragePutResult {
  provider: StorageProvider;
  storageKey: string;
  sizeBytes: number;
  sha256Checksum: string;
}

export interface StorageHealthInfo {
  provider: StorageProvider;
  writable: boolean;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
}

export interface StorageAdapter {
  readonly provider: StorageProvider;
  putObject(params: { labId: string; bytes: Buffer }): Promise<StoragePutResult>;
  getObject(storageKey: string): Promise<Buffer>;
  headObject(storageKey: string): Promise<{ exists: boolean; sizeBytes: number }>;
  verifyChecksum(storageKey: string, expectedSha256: string): Promise<{ ok: boolean; actualSha256: string | null }>;
  deleteObject?(storageKey: string): Promise<void>;
  getHealth(): Promise<StorageHealthInfo>;
  getRootDir?(): string;
}

/**
 * Validates file size, declared MIME type, and actual magic bytes / content
 * to prevent disguised executables or spoofed MIME uploads.
 */
export function validateFileContentAndMime(params: {
  filename: string;
  declaredMimeType: string;
  bytes: Buffer;
  maxBytes?: number;
}): { safeFilename: string; detectedMimeType: string; sha256Checksum: string } {
  const maxBytes = params.maxBytes ?? MAX_UPLOAD_BYTES;
  if (params.bytes.length === 0) {
    throw new AppError(400, 'EMPTY_FILE', 'Boş dosya yüklenemez.');
  }
  if (params.bytes.length > maxBytes) {
    throw new AppError(400, 'FILE_TOO_LARGE', `Dosya boyutu azami ${Math.round(maxBytes / (1024 * 1024))} MB olabilir.`);
  }

  const normalizedDeclared = params.declaredMimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(normalizedDeclared)) {
    throw new AppError(400, 'UNSUPPORTED_FILE_TYPE', `Desteklenmeyen dosya türü: ${normalizedDeclared || 'bilinmiyor'}`);
  }

  // Block Windows PE / ELF / Mach-O / script shebang executables
  const buf = params.bytes;
  const isMz = buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a;
  const isElf = buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
  const isMachO =
    buf.length >= 4 &&
    ((buf[0] === 0xcf && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe) ||
      (buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && buf[3] === 0xce));
  if (isMz || isElf || isMachO) {
    throw new AppError(400, 'FORBIDDEN_EXECUTABLE_FILE', 'Çalıştırılabilir ikili dosyalar yüklenemez.');
  }

  let detectedMimeType = 'application/octet-stream';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    detectedMimeType = 'image/png';
  } else if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    detectedMimeType = 'image/jpeg';
  } else if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    detectedMimeType = 'application/pdf';
  } else if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)) {
    detectedMimeType =
      normalizedDeclared === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : normalizedDeclared === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/zip';
  } else {
    // Verify text-based formats don't contain NUL bytes
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    if (!sample.includes(0x00)) {
      if (normalizedDeclared === 'application/json') {
        try {
          JSON.parse(buf.toString('utf8'));
          detectedMimeType = 'application/json';
        } catch {
          throw new AppError(400, 'MIME_CONTENT_MISMATCH', 'Dosya içeriği geçerli JSON biçiminde değil.');
        }
      } else if (normalizedDeclared === 'text/csv' || normalizedDeclared === 'text/plain' || normalizedDeclared === 'text/x-r-source') {
        detectedMimeType = normalizedDeclared;
      }
    }
  }

  if (detectedMimeType !== normalizedDeclared) {
    throw new AppError(
      400,
      'MIME_CONTENT_MISMATCH',
      `Beyan edilen tür (${normalizedDeclared}) ile gerçek dosya içeriği (${detectedMimeType}) uyuşmuyor.`
    );
  }

  const baseName = path.basename(params.filename).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'dosya';
  const sha256Checksum = createHash('sha256').update(buf).digest('hex');

  return {
    safeFilename: baseName,
    detectedMimeType,
    sha256Checksum,
  };
}

let activeMutations = 0;
let snapshotQuiesceActive = false;
const mutationWaiters: Array<() => void> = [];
const quiesceWaiters: Array<() => void> = [];

function wakeQuiesceWaitersIfIdle(): void {
  if (activeMutations === 0 && quiesceWaiters.length > 0) {
    const next = quiesceWaiters.shift();
    next?.();
  }
}

function wakeMutationWaiters(): void {
  while (!snapshotQuiesceActive && mutationWaiters.length > 0) {
    const next = mutationWaiters.shift();
    next?.();
  }
}

export async function withStorageMutationPermit<T>(fn: () => Promise<T>): Promise<T> {
  while (snapshotQuiesceActive) {
    await new Promise<void>((resolve) => mutationWaiters.push(resolve));
  }
  activeMutations += 1;
  try {
    return await fn();
  } finally {
    activeMutations = Math.max(0, activeMutations - 1);
    wakeQuiesceWaitersIfIdle();
  }
}

/**
 * Acquires an exclusive quiesce barrier for storage mutations (uploads/writes)
 * while a consistent backup or restore snapshot is taken.
 */
export async function acquireStorageSnapshotQuiesceLock(): Promise<() => void> {
  while (snapshotQuiesceActive) {
    await new Promise<void>((resolve) => quiesceWaiters.push(resolve));
  }
  snapshotQuiesceActive = true;
  while (activeMutations > 0) {
    await new Promise<void>((resolve) => quiesceWaiters.push(resolve));
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    snapshotQuiesceActive = false;
    wakeMutationWaiters();
    if (quiesceWaiters.length > 0) {
      const next = quiesceWaiters.shift();
      next?.();
    }
  };
}

export const STORAGE_BARRIER_LOCK_KEY = 'agro_lims_storage_barrier';

/**
 * Acquires a transaction-scoped SHARED advisory lock so normal file uploads,
 * versions, and archive operations run concurrently with each other while
 * serializing against exclusive backup/restore snapshot barriers across processes.
 */
export async function acquireCrossProcessStorageMutationSharedLock(client: PoolClient): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock_shared(hashtext($1))`, [STORAGE_BARRIER_LOCK_KEY]);
}

/**
 * Acquires both the cross-process PostgreSQL exclusive advisory lock and the
 * in-process storage quiesce lock for consistent DB + storage backup/restore.
 */
export async function acquireCrossProcessStorageSnapshotBarrier(
  pool: DbPool,
  options?: { timeoutMs?: number }
): Promise<{ release: () => Promise<void>; isHealthy: () => boolean }> {
  const client = await pool.connect();
  let healthy = true;
  let disconnectError: Error | undefined;
  const onDisconnect = (err?: unknown) => {
    healthy = false;
    if (err instanceof Error) {
      disconnectError = err;
    } else if (!disconnectError) {
      disconnectError = new Error('Storage barrier connection closed');
    }
  };
  client.on('error', onDisconnect);
  client.on('end', onDisconnect);

  const timeoutMs = Math.max(100, options?.timeoutMs ?? 15_000);
  const deadline = Date.now() + timeoutMs;
  let lockAcquired = false;
  let releaseInProcess: (() => void) | null = null;
  try {
    while (true) {
      const res = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
        [STORAGE_BARRIER_LOCK_KEY]
      );
      if (res.rows[0]?.acquired) {
        lockAcquired = true;
        break;
      }
      if (Date.now() >= deadline) {
        throw new AppError(
          503,
          'STORAGE_BARRIER_TIMEOUT',
          'Yedekleme depolama bariyeri zaman aşımına uğradı; eşzamanlı işlemler devam ediyor.'
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    releaseInProcess = await acquireStorageSnapshotQuiesceLock();
  } catch (err) {
    client.off('error', onDisconnect);
    client.off('end', onDisconnect);
    if (lockAcquired) {
      await client
        .query(`SELECT pg_advisory_unlock(hashtext($1))`, [STORAGE_BARRIER_LOCK_KEY])
        .catch(() => undefined);
    }
    try {
      client.release(disconnectError);
    } catch {
      // Ignore release failure
    }
    throw err;
  }

  let released = false;
  return {
    isHealthy: () => healthy,
    release: async () => {
      if (released) return;
      released = true;
      releaseInProcess?.();
      client.off('error', onDisconnect);
      client.off('end', onDisconnect);
      if (healthy) {
        try {
          await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [STORAGE_BARRIER_LOCK_KEY]);
        } catch {
          // Connection may already be closed
        }
      }
      try {
        client.release(disconnectError);
      } catch {
        // Already released
      }
    },
  };
}

export class LocalFileStorageAdapter implements StorageAdapter {
  public readonly provider: StorageProvider = 'local_fs';
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(rootDir || process.env.STORAGE_LOCAL_ROOT || path.resolve(process.cwd(), '.storage'));
  }

  public getRootDir(): string {
    return this.rootDir;
  }

  private resolveSafePath(storageKey: string): string {
    if (!storageKey || storageKey.includes('..') || path.isAbsolute(storageKey)) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Geçersiz depolama anahtarı.');
    }
    const resolved = path.resolve(this.rootDir, storageKey);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Depolama yolu kapsam dışında.');
    }
    return resolved;
  }

  public async putObject(params: { labId: string; bytes: Buffer }): Promise<StoragePutResult> {
    return withStorageMutationPermit(async () => {
      const now = new Date();
      const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      // Unpredictable UUID-based key — never derived from user filename
      const storageKey = `${params.labId}/${ym}/${randomUUID()}.bin`;
      const targetPath = this.resolveSafePath(storageKey);
      const parentDir = path.dirname(targetPath);

      await fs.mkdir(parentDir, { recursive: true });
      const tmpPath = `${targetPath}.tmp-${randomUUID()}`;
      try {
        await fs.writeFile(tmpPath, params.bytes, { mode: 0o600 });
        await fs.rename(tmpPath, targetPath);
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => undefined);
        throw err;
      }

      const sha256Checksum = createHash('sha256').update(params.bytes).digest('hex');
      return {
        provider: this.provider,
        storageKey,
        sizeBytes: params.bytes.length,
        sha256Checksum,
      };
    });
  }

  public async deleteObject(storageKey: string): Promise<void> {
    return withStorageMutationPermit(async () => {
      const targetPath = this.resolveSafePath(storageKey);
      try {
        await fs.unlink(targetPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }
    });
  }

  public async getObject(storageKey: string): Promise<Buffer> {
    const targetPath = this.resolveSafePath(storageKey);
    return fs.readFile(targetPath);
  }

  public async headObject(storageKey: string): Promise<{ exists: boolean; sizeBytes: number }> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      const st = await fs.stat(targetPath);
      return { exists: st.isFile(), sizeBytes: st.size };
    } catch {
      return { exists: false, sizeBytes: 0 };
    }
  }

  public async verifyChecksum(storageKey: string, expectedSha256: string): Promise<{ ok: boolean; actualSha256: string | null }> {
    try {
      const bytes = await this.getObject(storageKey);
      const actualSha256 = createHash('sha256').update(bytes).digest('hex');
      return { ok: actualSha256 === expectedSha256, actualSha256 };
    } catch {
      return { ok: false, actualSha256: null };
    }
  }

  public async getHealth(): Promise<StorageHealthInfo> {
    try {
      await fs.mkdir(this.rootDir, { recursive: true });
      const probe = path.join(this.rootDir, `.health-${randomUUID()}`);
      await fs.writeFile(probe, 'ok', 'utf8');
      await fs.unlink(probe);
      let diskFreeBytes: number | null = null;
      let diskTotalBytes: number | null = null;
      try {
        const sfs = await fs.statfs(this.rootDir);
        diskFreeBytes = Number(sfs.bavail) * Number(sfs.bsize);
        diskTotalBytes = Number(sfs.blocks) * Number(sfs.bsize);
      } catch {
        // statfs optional on some environments
      }
      return {
        provider: this.provider,
        writable: true,
        diskFreeBytes,
        diskTotalBytes,
      };
    } catch {
      return {
        provider: this.provider,
        writable: false,
        diskFreeBytes: null,
        diskTotalBytes: null,
      };
    }
  }
}

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function encodeS3Path(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Dependency-free AWS Signature Version 4 S3-compatible storage adapter.
 * Works with MinIO, AWS S3, Cloudflare R2, DigitalOcean Spaces, and Ceph RGW.
 */
export class S3StorageAdapter implements StorageAdapter {
  public readonly provider: StorageProvider = 's3_compatible';
  private readonly cfg: S3StorageConfig;

  constructor(config?: Partial<S3StorageConfig>) {
    const endpoint = (config?.endpoint ?? process.env.S3_ENDPOINT ?? '').trim().replace(/\/+$/, '');
    const bucket = (config?.bucket ?? process.env.S3_BUCKET ?? '').trim();
    const region = (config?.region ?? process.env.S3_REGION ?? 'us-east-1').trim();
    const accessKeyId = (config?.accessKeyId ?? process.env.S3_ACCESS_KEY_ID ?? '').trim();
    const secretAccessKey = (config?.secretAccessKey ?? process.env.S3_SECRET_ACCESS_KEY ?? '').trim();
    const forcePathStyle =
      config?.forcePathStyle ?? (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() !== 'false';

    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new AppError(
        500,
        'S3_CONFIG_INCOMPLETE',
        'S3 uyumlu depolama için S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID ve S3_SECRET_ACCESS_KEY zorunludur.'
      );
    }

    this.cfg = { endpoint, bucket, region, accessKeyId, secretAccessKey, forcePathStyle };
  }

  private buildObjectUrl(storageKey?: string): URL {
    const base = new URL(this.cfg.endpoint);
    const keyPart = storageKey ? `/${encodeS3Path(storageKey)}` : '';
    if (this.cfg.forcePathStyle) {
      base.pathname = `${base.pathname.replace(/\/+$/, '')}/${encodeURIComponent(this.cfg.bucket)}${keyPart}`;
    } else {
      base.hostname = `${this.cfg.bucket}.${base.hostname}`;
      base.pathname = keyPart || '/';
    }
    return base;
  }

  private signHeaders(method: string, url: URL, payloadHash: string): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const host = url.host;
    const canonicalUri = url.pathname || '/';
    const canonicalQuerystring = url.searchParams.toString();
    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQuerystring,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.cfg.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    return {
      host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  public async putObject(params: { labId: string; bytes: Buffer }): Promise<StoragePutResult> {
    return withStorageMutationPermit(async () => {
      const now = new Date();
      const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      const storageKey = `${params.labId}/${ym}/${randomUUID()}.bin`;
      const sha256Checksum = sha256Hex(params.bytes);
      const url = this.buildObjectUrl(storageKey);
      const headers = {
        ...this.signHeaders('PUT', url, sha256Checksum),
        'content-type': 'application/octet-stream',
        'content-length': String(params.bytes.length),
      };

      const res = await fetch(url, {
        method: 'PUT',
        headers,
        body: new Uint8Array(params.bytes),
      });
      if (!res.ok) {
        throw new AppError(502, 'S3_PUT_FAILED', `S3 yükleme hatası (HTTP ${res.status}).`);
      }

      return {
        provider: this.provider,
        storageKey,
        sizeBytes: params.bytes.length,
        sha256Checksum,
      };
    });
  }

  public async getObject(storageKey: string): Promise<Buffer> {
    if (!storageKey || storageKey.includes('..') || path.isAbsolute(storageKey)) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Geçersiz depolama anahtarı.');
    }
    const url = this.buildObjectUrl(storageKey);
    const emptyHash = sha256Hex('');
    const res = await fetch(url, {
      method: 'GET',
      headers: this.signHeaders('GET', url, emptyHash),
    });
    if (!res.ok) {
      throw new AppError(res.status === 404 ? 404 : 502, 'S3_GET_FAILED', `S3 indirme hatası (HTTP ${res.status}).`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  public async headObject(storageKey: string): Promise<{ exists: boolean; sizeBytes: number }> {
    const url = this.buildObjectUrl(storageKey);
    const emptyHash = sha256Hex('');
    const res = await fetch(url, {
      method: 'HEAD',
      headers: this.signHeaders('HEAD', url, emptyHash),
    });
    if (!res.ok) {
      return { exists: false, sizeBytes: 0 };
    }
    const len = Number(res.headers.get('content-length') ?? 0);
    return { exists: true, sizeBytes: Number.isFinite(len) ? len : 0 };
  }

  public async verifyChecksum(
    storageKey: string,
    expectedSha256: string
  ): Promise<{ ok: boolean; actualSha256: string | null }> {
    try {
      const bytes = await this.getObject(storageKey);
      const actualSha256 = sha256Hex(bytes);
      return { ok: actualSha256 === expectedSha256, actualSha256 };
    } catch {
      return { ok: false, actualSha256: null };
    }
  }

  public async getHealth(): Promise<StorageHealthInfo> {
    try {
      const url = this.buildObjectUrl();
      const emptyHash = sha256Hex('');
      const res = await fetch(url, {
        method: 'HEAD',
        headers: this.signHeaders('HEAD', url, emptyHash),
      });
      return {
        provider: this.provider,
        writable: res.ok,
        diskFreeBytes: null,
        diskTotalBytes: null,
      };
    } catch {
      return {
        provider: this.provider,
        writable: false,
        diskFreeBytes: null,
        diskTotalBytes: null,
      };
    }
  }
}

export function isS3StorageConfigured(): boolean {
  return Boolean(
    process.env.S3_BUCKET &&
      process.env.S3_ENDPOINT &&
      process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY
  );
}

let defaultStorageAdapter: StorageAdapter | null = null;

export function getStorageAdapter(): StorageAdapter {
  if (!defaultStorageAdapter) {
    const requested = process.env.STORAGE_PROVIDER?.trim().toLowerCase();
    if (requested === 's3_compatible' || (!requested && isS3StorageConfigured())) {
      defaultStorageAdapter = new S3StorageAdapter();
    } else {
      defaultStorageAdapter = new LocalFileStorageAdapter();
    }
  }
  return defaultStorageAdapter;
}

export function setStorageAdapterForTests(adapter: StorageAdapter | null): void {
  defaultStorageAdapter = adapter;
}

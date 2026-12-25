import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const RELEASE_DOMAIN_SEPARATOR = 'AGROLIMS-RELEASE-V1\n';
export const MAX_RELEASE_MANIFEST_BYTES = 5 * 1024 * 1024;
export const MAX_RELEASE_SIG_BYTES = 16 * 1024;

/**
 * Embedded production Ed25519 public keys for offline release/update verification.
 * Corresponding private keys are stored strictly offline outside this repository.
 * Unknown keyIds fail closed.
 */
export const TRUSTED_RELEASE_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'prod-release-2026-q4':
    '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAxK0Y0vIRAYv5NexP3rP/aTCe9r9ZSDxQ4vQFmyZ77jM=\n-----END PUBLIC KEY-----\n',
});

export interface ReleaseArtifactEntry {
  path?: string;
  filename?: string;
  platform?: string;
  sizeBytes: number;
  sha256: string;
  minMigrationVersion?: string;
  maxMigrationVersion?: string;
}

export interface ReleaseManifestDocument {
  application: string;
  version: string;
  buildDate?: string;
  gitCommit?: string | null;
  migrations?: {
    count: number;
    range: string;
  };
  files?: ReleaseArtifactEntry[];
  desktopArtifacts?: ReleaseArtifactEntry[];
  [key: string]: unknown;
}

export interface ReleaseSignatureEnvelope {
  format: 'agrolims-release-signature';
  schemaVersion: 1;
  algorithm: 'ed25519';
  keyId: string;
  manifestSha256: string;
  signature: string;
}

export type OfflineUpdateReasonCode =
  | 'OK'
  | 'FILE_NOT_FOUND'
  | 'INVALID_MANIFEST_JSON'
  | 'INVALID_SIGNATURE_ENVELOPE'
  | 'UNKNOWN_RELEASE_KEY_ID'
  | 'MANIFEST_HASH_MISMATCH'
  | 'INVALID_MANIFEST_SIGNATURE'
  | 'ARTIFACT_NOT_LISTED_IN_MANIFEST'
  | 'ARTIFACT_SIZE_MISMATCH'
  | 'ARTIFACT_SHA256_MISMATCH'
  | 'VERSION_DOWNGRADE_BLOCKED'
  | 'MIGRATION_DOWNGRADE_BLOCKED';

export interface OfflineUpdateVerificationResult {
  verified: boolean;
  reasonCode: OfflineUpdateReasonCode;
  message: string;
  keyId: string | null;
  targetVersion: string | null;
  currentVersion: string;
  targetMaxMigration: number | null;
  currentMigration: number | null;
  artifactSha256: string | null;
  artifactSizeBytes: number | null;
}

export interface OfflineUpdateIpcReport {
  canceled: boolean;
  ok: boolean;
  reasonCode: OfflineUpdateReasonCode | 'CANCELED';
  message: string;
  targetVersion: string | null;
  currentVersion: string;
  artifactName: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  downgradeBlocked: boolean;
  warnings: string[];
}

export interface VerifyOfflineUpdateOptions {
  manifestPath: string;
  sigPath: string;
  artifactPath: string;
  trustedPublicKeys?: Readonly<Record<string, string>>;
  currentVersion: string;
  currentMigration?: number | null;
}

/**
 * Deterministic key-sorted canonical JSON serialization matching backend offline-update.ts.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  const t = typeof value;
  if (t === 'boolean' || t === 'string') {
    return JSON.stringify(value);
  }
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('CANONICAL_JSON_NON_FINITE_NUMBER');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJson(item))).join(',')}]`;
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`);
    return `{${parts.join(',')}}`;
  }
  throw new Error(`CANONICAL_JSON_UNSUPPORTED_TYPE:${t}`);
}

export function buildReleaseSigningBytes(manifestObj: Record<string, unknown>): Buffer {
  return Buffer.from(`${RELEASE_DOMAIN_SEPARATOR}${canonicalizeJson(manifestObj)}`, 'utf8');
}

export function computeCanonicalManifestSha256(manifestObj: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalizeJson(manifestObj), 'utf8').digest('hex');
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<number | string>;
}

function parseSemver(version: string): ParsedSemver | null {
  const m = version
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  const prerelease = m[4]
    ? m[4].split('.').map((part) => (/^\d+$/.test(part) ? Number.parseInt(part, 10) : part))
    : [];
  return {
    major: Number.parseInt(m[1]!, 10),
    minor: Number.parseInt(m[2]!, 10),
    patch: Number.parseInt(m[3]!, 10),
    prerelease,
  };
}

export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    if (typeof ia === 'number' && typeof ib === 'number') {
      return ia < ib ? -1 : 1;
    }
    if (typeof ia === 'number') return -1;
    if (typeof ib === 'number') return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

export function extractMaxMigrationNumber(range: string | undefined | null): number | null {
  if (!range || typeof range !== 'string') return null;
  const matches = range.match(/\d+/g);
  if (!matches || matches.length === 0) return null;
  const nums = matches.map((s) => Number.parseInt(s, 10)).filter((n) => Number.isFinite(n));
  if (nums.length === 0) return null;
  return Math.max(...nums);
}

export async function hashFileStreamingSha256(
  filePath: string
): Promise<{ sha256: string; sizeBytes: number }> {
  const st = await fs.stat(filePath);
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => {
      resolve({
        sha256: hash.digest('hex'),
        sizeBytes: st.size,
      });
    });
  });
}

function isValidReleaseSigEnvelope(value: unknown): value is ReleaseSignatureEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  return (
    e.format === 'agrolims-release-signature' &&
    e.schemaVersion === 1 &&
    e.algorithm === 'ed25519' &&
    typeof e.keyId === 'string' &&
    /^[A-Za-z0-9._-]{1,64}$/.test(e.keyId) &&
    typeof e.manifestSha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(e.manifestSha256) &&
    typeof e.signature === 'string' &&
    /^[A-Za-z0-9_-]{40,256}$/.test(e.signature)
  );
}

/**
 * Verifies an air-gapped offline update bundle (manifest + Ed25519 .sig + artifact).
 * Never makes any network calls. Fails closed on any signature, hash, or downgrade mismatch.
 */
export async function verifyOfflineUpdateBundle(
  options: VerifyOfflineUpdateOptions
): Promise<OfflineUpdateVerificationResult> {
  const currentVersion = options.currentVersion;
  const currentMigration = options.currentMigration ?? null;

  const fail = (
    reasonCode: OfflineUpdateReasonCode,
    message: string,
    extra?: Partial<OfflineUpdateVerificationResult>
  ): OfflineUpdateVerificationResult => ({
    verified: false,
    reasonCode,
    message,
    keyId: extra?.keyId ?? null,
    targetVersion: extra?.targetVersion ?? null,
    currentVersion,
    targetMaxMigration: extra?.targetMaxMigration ?? null,
    currentMigration,
    artifactSha256: extra?.artifactSha256 ?? null,
    artifactSizeBytes: extra?.artifactSizeBytes ?? null,
  });

  let manifestRaw: Buffer;
  let sigRaw: Buffer;
  try {
    const [mStat, sStat] = await Promise.all([
      fs.stat(options.manifestPath),
      fs.stat(options.sigPath),
    ]);
    if (mStat.size > MAX_RELEASE_MANIFEST_BYTES || sStat.size > MAX_RELEASE_SIG_BYTES) {
      return fail('INVALID_MANIFEST_JSON', 'Manifest veya imza dosyası izin verilen boyut sınırını aşıyor.');
    }
    [manifestRaw, sigRaw] = await Promise.all([
      fs.readFile(options.manifestPath),
      fs.readFile(options.sigPath),
    ]);
  } catch {
    return fail('FILE_NOT_FOUND', 'Manifest veya imza dosyası bulunamadı.');
  }

  let manifestObj: ReleaseManifestDocument;
  try {
    const parsed = JSON.parse(manifestRaw.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fail('INVALID_MANIFEST_JSON', 'Manifest geçerli bir JSON nesnesi değil.');
    }
    const doc = parsed as ReleaseManifestDocument;
    if (typeof doc.version !== 'string' || doc.version.trim().length === 0) {
      return fail('INVALID_MANIFEST_JSON', 'Manifest içinde geçerli bir version alanı bulunamadı.');
    }
    manifestObj = doc;
  } catch {
    return fail('INVALID_MANIFEST_JSON', 'Manifest dosyası JSON olarak ayrıştırılamadı.');
  }

  let sigEnv: ReleaseSignatureEnvelope;
  try {
    const parsedSig = JSON.parse(sigRaw.toString('utf8')) as unknown;
    if (!isValidReleaseSigEnvelope(parsedSig)) {
      return fail('INVALID_SIGNATURE_ENVELOPE', 'Manifest imza zarfı şeması geçersiz.', {
        targetVersion: manifestObj.version,
      });
    }
    sigEnv = parsedSig;
  } catch {
    return fail('INVALID_SIGNATURE_ENVELOPE', 'Manifest imza dosyası JSON olarak ayrıştırılamadı.', {
      targetVersion: manifestObj.version,
    });
  }

  const keyTable = options.trustedPublicKeys ?? TRUSTED_RELEASE_PUBLIC_KEYS;
  const publicKeyPem = Object.prototype.hasOwnProperty.call(keyTable, sigEnv.keyId)
    ? keyTable[sigEnv.keyId]
    : undefined;

  if (!publicKeyPem) {
    return fail(
      'UNKNOWN_RELEASE_KEY_ID',
      `Sürüm anahtar kimliği (${sigEnv.keyId}) güvenilir release anahtar listesinde tanımlı değil.`,
      { keyId: sigEnv.keyId, targetVersion: manifestObj.version }
    );
  }

  const computedManifestHash = computeCanonicalManifestSha256(manifestObj);
  if (computedManifestHash.toLowerCase() !== sigEnv.manifestSha256.toLowerCase()) {
    return fail(
      'MANIFEST_HASH_MISMATCH',
      'Manifest SHA-256 özeti imza zarfındaki değerle eşleşmiyor.',
      { keyId: sigEnv.keyId, targetVersion: manifestObj.version }
    );
  }

  let sigValid = false;
  try {
    const sigBuf = Buffer.from(sigEnv.signature, 'base64url');
    if (sigBuf.length === 64) {
      const publicKey = createPublicKey(publicKeyPem);
      sigValid = cryptoVerify(null, buildReleaseSigningBytes(manifestObj), publicKey, sigBuf);
    }
  } catch {
    sigValid = false;
  }

  if (!sigValid) {
    return fail(
      'INVALID_MANIFEST_SIGNATURE',
      'Sürüm manifestinin Ed25519 imzası doğrulanamadı.',
      { keyId: sigEnv.keyId, targetVersion: manifestObj.version }
    );
  }

  const verCmp = compareSemver(manifestObj.version, currentVersion);
  if (verCmp === null || verCmp < 0) {
    return fail(
      'VERSION_DOWNGRADE_BLOCKED',
      `Hedef sürüm (${manifestObj.version}) kurulu sürümden (${currentVersion}) daha eski veya geçersiz; kontrolsüz downgrade engellendi.`,
      { keyId: sigEnv.keyId, targetVersion: manifestObj.version }
    );
  }

  const targetMaxMigration = extractMaxMigrationNumber(manifestObj.migrations?.range);
  if (
    currentMigration !== null &&
    targetMaxMigration !== null &&
    targetMaxMigration < currentMigration
  ) {
    return fail(
      'MIGRATION_DOWNGRADE_BLOCKED',
      `Hedef paketin şema migration üst sınırı (${targetMaxMigration}) mevcut veritabanı sürümünden (${currentMigration}) eski; downgrade engellendi.`,
      {
        keyId: sigEnv.keyId,
        targetVersion: manifestObj.version,
        targetMaxMigration,
      }
    );
  }

  const artifactBase = path.basename(options.artifactPath);
  const candidates: ReleaseArtifactEntry[] = [
    ...(Array.isArray(manifestObj.desktopArtifacts) ? manifestObj.desktopArtifacts : []),
    ...(Array.isArray(manifestObj.files) ? manifestObj.files : []),
  ];
  const matchedEntry = candidates.find(
    (entry) =>
      entry.filename === artifactBase ||
      entry.path === artifactBase ||
      (typeof entry.path === 'string' && path.posix.basename(entry.path) === artifactBase)
  );

  if (!matchedEntry) {
    return fail(
      'ARTIFACT_NOT_LISTED_IN_MANIFEST',
      `Seçilen paket dosyası (${artifactBase}) imzalı manifest içinde yer almıyor.`,
      {
        keyId: sigEnv.keyId,
        targetVersion: manifestObj.version,
        targetMaxMigration,
      }
    );
  }

  let hashed: { sha256: string; sizeBytes: number };
  try {
    hashed = await hashFileStreamingSha256(options.artifactPath);
  } catch {
    return fail('FILE_NOT_FOUND', `Hedef güncelleme paketi okunamadı: ${artifactBase}`, {
      keyId: sigEnv.keyId,
      targetVersion: manifestObj.version,
      targetMaxMigration,
    });
  }

  if (hashed.sizeBytes !== matchedEntry.sizeBytes) {
    return fail(
      'ARTIFACT_SIZE_MISMATCH',
      `Güncelleme paketi boyutu (${hashed.sizeBytes}) manifestteki değerle (${matchedEntry.sizeBytes}) eşleşmiyor.`,
      {
        keyId: sigEnv.keyId,
        targetVersion: manifestObj.version,
        targetMaxMigration,
        artifactSha256: hashed.sha256,
        artifactSizeBytes: hashed.sizeBytes,
      }
    );
  }

  if (hashed.sha256.toLowerCase() !== matchedEntry.sha256.toLowerCase()) {
    return fail(
      'ARTIFACT_SHA256_MISMATCH',
      'Güncelleme paketinin SHA-256 özeti manifestteki değerle eşleşmiyor; dosya bozulmuş olabilir.',
      {
        keyId: sigEnv.keyId,
        targetVersion: manifestObj.version,
        targetMaxMigration,
        artifactSha256: hashed.sha256,
        artifactSizeBytes: hashed.sizeBytes,
      }
    );
  }

  return {
    verified: true,
    reasonCode: 'OK',
    message: `Çevrimdışı güncelleme paketi (${manifestObj.version}) Ed25519 imza ve SHA-256 doğrulamasından başarıyla geçti.`,
    keyId: sigEnv.keyId,
    targetVersion: manifestObj.version,
    currentVersion,
    targetMaxMigration,
    currentMigration,
    artifactSha256: hashed.sha256,
    artifactSizeBytes: hashed.sizeBytes,
  };
}

export function toOfflineUpdateIpcReport(
  result: OfflineUpdateVerificationResult,
  artifactPath: string
): OfflineUpdateIpcReport {
  const downgradeBlocked =
    result.reasonCode === 'VERSION_DOWNGRADE_BLOCKED' ||
    result.reasonCode === 'MIGRATION_DOWNGRADE_BLOCKED';
  const warnings: string[] = [];

  if (result.verified) {
    if (result.targetVersion === result.currentVersion) {
      warnings.push('Hedef sürüm kurulu sürümle aynı (yeniden kurulum veya onarım amaçlı).');
    }
    if (
      result.targetMaxMigration !== null &&
      result.currentMigration !== null &&
      result.targetMaxMigration > result.currentMigration
    ) {
      warnings.push(
        `Güncelleme şema migration yükseltmesi içeriyor (${result.currentMigration} → ${result.targetMaxMigration}); öncesinde tam yedek almanız önerilir.`
      );
    }
  }

  return {
    canceled: false,
    ok: result.verified,
    reasonCode: result.reasonCode,
    message: result.message,
    targetVersion: result.targetVersion,
    currentVersion: result.currentVersion,
    artifactName: path.basename(artifactPath),
    sha256: result.artifactSha256,
    sizeBytes: result.artifactSizeBytes,
    downgradeBlocked,
    warnings,
  };
}

#!/usr/bin/env node
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const RELEASE_DOMAIN_SEPARATOR = 'AGROLIMS-RELEASE-V1\n';

function canonicalizeJson(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean' || t === 'string') return JSON.stringify(value);
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error('CANONICAL_JSON_NON_FINITE_NUMBER');
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJson(item))).join(',')}]`;
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k])}`).join(',')}}`;
  }
  throw new Error(`CANONICAL_JSON_UNSUPPORTED_TYPE:${t}`);
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

function parseSemver(version) {
  const m = String(version)
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  return {
    major: Number.parseInt(m[1], 10),
    minor: Number.parseInt(m[2], 10),
    patch: Number.parseInt(m[3], 10),
    prerelease: m[4]
      ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number.parseInt(p, 10) : p))
      : [],
  };
}

function compareSemver(a, b) {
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
    if (typeof ia === 'number' && typeof ib === 'number') return ia < ib ? -1 : 1;
    if (typeof ia === 'number') return -1;
    if (typeof ib === 'number') return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

function extractMaxMigrationNumber(range) {
  if (!range || typeof range !== 'string') return null;
  const matches = range.match(/\d+/g);
  if (!matches || matches.length === 0) return null;
  return Math.max(...matches.map((s) => Number.parseInt(s, 10)));
}

async function hashFileStreamingSha256(filePath) {
  const st = await fs.stat(filePath);
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve({ sha256: hash.digest('hex'), sizeBytes: st.size }));
  });
}

async function cmdSignManifest(flags) {
  const privateKeyPath = flags['private-key'];
  const keyId = flags['key-id'];
  const manifestPath = flags.manifest;
  const outPath = flags.out;

  if (
    typeof privateKeyPath !== 'string' ||
    typeof keyId !== 'string' ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(keyId) ||
    typeof manifestPath !== 'string' ||
    typeof outPath !== 'string'
  ) {
    throw new Error('--private-key, --key-id, --manifest ve --out zorunludur.');
  }

  const [privatePem, manifestRaw] = await Promise.all([
    fs.readFile(path.resolve(privateKeyPath), 'utf8'),
    fs.readFile(path.resolve(manifestPath), 'utf8'),
  ]);
  const manifestObj = JSON.parse(manifestRaw);
  const canonical = canonicalizeJson(manifestObj);
  const manifestSha256 = createHash('sha256').update(canonical, 'utf8').digest('hex');
  const signingBytes = Buffer.from(`${RELEASE_DOMAIN_SEPARATOR}${canonical}`, 'utf8');
  const signature = cryptoSign(null, signingBytes, createPrivateKey(privatePem)).toString('base64url');

  const sigEnvelope = {
    format: 'agrolims-release-signature',
    schemaVersion: 1,
    algorithm: 'ed25519',
    keyId,
    manifestSha256,
    signature,
  };

  const resolvedOut = path.resolve(outPath);
  await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
  await fs.writeFile(resolvedOut, `${JSON.stringify(sigEnvelope, null, 2)}\n`, 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: true,
        keyId,
        manifestSha256,
        outPath: resolvedOut,
      },
      null,
      2
    )
  );
}

async function cmdVerifyBundle(flags) {
  const publicKeyPath = flags['public-key'];
  const manifestPath = flags.manifest;
  const sigPath = flags.sig;
  const artifactPath = flags.artifact;
  const currentVersion = typeof flags['current-version'] === 'string' ? flags['current-version'] : null;
  const currentMigration =
    typeof flags['current-migration'] === 'string'
      ? Number.parseInt(flags['current-migration'], 10)
      : null;

  if (
    typeof publicKeyPath !== 'string' ||
    typeof manifestPath !== 'string' ||
    typeof sigPath !== 'string' ||
    typeof artifactPath !== 'string'
  ) {
    throw new Error('--public-key, --manifest, --sig ve --artifact zorunludur.');
  }

  const [publicPem, manifestRaw, sigRaw] = await Promise.all([
    fs.readFile(path.resolve(publicKeyPath), 'utf8'),
    fs.readFile(path.resolve(manifestPath), 'utf8'),
    fs.readFile(path.resolve(sigPath), 'utf8'),
  ]);

  const manifestObj = JSON.parse(manifestRaw);
  const sigEnv = JSON.parse(sigRaw);

  if (
    sigEnv?.format !== 'agrolims-release-signature' ||
    sigEnv?.schemaVersion !== 1 ||
    sigEnv?.algorithm !== 'ed25519'
  ) {
    throw new Error('INVALID_SIGNATURE_ENVELOPE');
  }

  const canonical = canonicalizeJson(manifestObj);
  const computedHash = createHash('sha256').update(canonical, 'utf8').digest('hex');
  if (computedHash.toLowerCase() !== String(sigEnv.manifestSha256).toLowerCase()) {
    throw new Error('MANIFEST_HASH_MISMATCH');
  }

  const sigBuf = Buffer.from(sigEnv.signature, 'base64url');
  const signingBytes = Buffer.from(`${RELEASE_DOMAIN_SEPARATOR}${canonical}`, 'utf8');
  const sigOk = sigBuf.length === 64 && cryptoVerify(null, signingBytes, createPublicKey(publicPem), sigBuf);
  if (!sigOk) {
    throw new Error('INVALID_MANIFEST_SIGNATURE');
  }

  if (currentVersion) {
    const cmp = compareSemver(manifestObj.version, currentVersion);
    if (cmp === null || cmp < 0) {
      throw new Error(`VERSION_DOWNGRADE_BLOCKED (${manifestObj.version} < ${currentVersion})`);
    }
  }

  const targetMaxMig = extractMaxMigrationNumber(manifestObj.migrations?.range);
  if (Number.isFinite(currentMigration) && targetMaxMig !== null && targetMaxMig < currentMigration) {
    throw new Error(`MIGRATION_DOWNGRADE_BLOCKED (${targetMaxMig} < ${currentMigration})`);
  }

  const artifactBase = path.basename(artifactPath);
  const candidates = [
    ...(Array.isArray(manifestObj.desktopArtifacts) ? manifestObj.desktopArtifacts : []),
    ...(Array.isArray(manifestObj.files) ? manifestObj.files : []),
  ];
  const entry = candidates.find(
    (c) =>
      c.filename === artifactBase ||
      c.path === artifactBase ||
      (typeof c.path === 'string' && path.posix.basename(c.path) === artifactBase)
  );
  if (!entry) {
    throw new Error(`ARTIFACT_NOT_LISTED_IN_MANIFEST (${artifactBase})`);
  }

  const hashed = await hashFileStreamingSha256(path.resolve(artifactPath));
  if (hashed.sizeBytes !== entry.sizeBytes) {
    throw new Error(`ARTIFACT_SIZE_MISMATCH (${hashed.sizeBytes} !== ${entry.sizeBytes})`);
  }
  if (hashed.sha256.toLowerCase() !== String(entry.sha256).toLowerCase()) {
    throw new Error('ARTIFACT_SHA256_MISMATCH');
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        keyId: sigEnv.keyId,
        targetVersion: manifestObj.version,
        targetMaxMigration: targetMaxMig,
        artifact: artifactBase,
        sha256: hashed.sha256,
        sizeBytes: hashed.sizeBytes,
      },
      null,
      2
    )
  );
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (command === 'sign-manifest') {
    await cmdSignManifest(flags);
  } else if (command === 'verify-bundle') {
    await cmdVerifyBundle(flags);
  } else {
    console.error(
      'Kullanım:\n' +
        '  node scripts/update-verify-cli.mjs sign-manifest --private-key <pem> --key-id <id> --manifest <path> --out <path.sig>\n' +
        '  node scripts/update-verify-cli.mjs verify-bundle --public-key <pem> --manifest <path> --sig <path.sig> --artifact <path> [--current-version <v>] [--current-migration <n>]'
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[update-verify-cli] Hata: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

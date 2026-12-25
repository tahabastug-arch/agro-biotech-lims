import { execFile } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareSemver,
  signReleaseManifest,
  TRUSTED_RELEASE_PUBLIC_KEYS,
  verifyOfflineUpdateBundle,
} from '../../src/modules/licensing/offline-update.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const updateCliPath = path.join(repoRoot, 'scripts', 'update-verify-cli.mjs');

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'agrolims-upd-unit-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeKeyPair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

describe('Y23.4a: Air-Gapped Offline Update Bundle Verifier & CLI', () => {
  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('embeds valid production Ed25519 release public key (prod-release-2026-q4) and fails closed on unknown keyId', async () => {
    const pem = TRUSTED_RELEASE_PUBLIC_KEYS['prod-release-2026-q4'];
    expect(typeof pem).toBe('string');
    expect(pem).toContain('-----BEGIN PUBLIC KEY-----');
    expect(pem).toContain('-----END PUBLIC KEY-----');
    const keyObj = createPublicKey(pem!);
    expect(keyObj.type).toBe('public');
    expect(keyObj.asymmetricKeyType).toBe('ed25519');

    const dir = await makeTempDir('agrolims-upd-unknown-key-');
    const { privateKey } = makeKeyPair();
    const artifactPath = path.join(dir, 'Agro-Biotech-LIMS-1.0.0-arm64.dmg');
    const artifactBytes = Buffer.from('unknown-key-test', 'utf8');
    await fs.writeFile(artifactPath, artifactBytes);
    const manifest = {
      application: 'agro-biotech-lims',
      version: '1.0.0',
      migrations: { count: 28, range: '001..028' },
      desktopArtifacts: [
        {
          filename: 'Agro-Biotech-LIMS-1.0.0-arm64.dmg',
          platform: 'darwin-arm64',
          sizeBytes: artifactBytes.length,
          sha256: createHash('sha256').update(artifactBytes).digest('hex'),
        },
      ],
    };
    const manifestPath = path.join(dir, 'manifest.json');
    const sigPath = path.join(dir, 'manifest.json.sig');
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    await fs.writeFile(
      sigPath,
      JSON.stringify(signReleaseManifest(manifest, privateKey, 'unknown-rel-key'), null, 2),
      'utf8'
    );

    const res = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath,
      artifactPath,
      currentVersion: '1.0.0-rc.3',
      currentMigration: 28,
    });
    expect(res.verified).toBe(false);
    expect(res.reasonCode).toBe('UNKNOWN_RELEASE_KEY_ID');
  });

  it('compares semver pre-release and release versions accurately', () => {
    expect(compareSemver('1.0.0-rc.3', '1.0.0-rc.4')).toBe(-1);
    expect(compareSemver('1.0.0-rc.4', '1.0.0')).toBe(-1);
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('1.1.0', '1.0.0-rc.3')).toBe(1);
    expect(compareSemver('1.0.0-rc.2', '1.0.0-rc.3')).toBe(-1);
  });

  it('verifies a valid bundle and rejects corrupted artifact, bad signature, and downgrades', async () => {
    const dir = await makeTempDir();
    const { publicKey, privateKey } = makeKeyPair();
    const trusted = { 'rel-2026': publicKey };

    const artifactPath = path.join(dir, 'Agro-Biotech-LIMS-1.0.0-arm64.dmg');
    const artifactBytes = Buffer.from('simulated-dmg-binary-payload-v1.0.0', 'utf8');
    await fs.writeFile(artifactPath, artifactBytes);
    const artifactSha256 = createHash('sha256').update(artifactBytes).digest('hex');

    const manifest = {
      application: 'agro-biotech-lims',
      version: '1.0.0',
      migrations: { count: 29, range: '001..029' },
      desktopArtifacts: [
        {
          filename: 'Agro-Biotech-LIMS-1.0.0-arm64.dmg',
          platform: 'darwin-arm64',
          sizeBytes: artifactBytes.length,
          sha256: artifactSha256,
        },
      ],
    };

    const manifestPath = path.join(dir, 'release-manifest-1.0.0.json');
    const sigPath = path.join(dir, 'release-manifest-1.0.0.json.sig');
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    const sigEnv = signReleaseManifest(manifest, privateKey, 'rel-2026');
    await fs.writeFile(sigPath, JSON.stringify(sigEnv, null, 2), 'utf8');

    // 1. Valid upgrade (1.0.0-rc.3 -> 1.0.0, migration 28 -> 29)
    const okRes = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath,
      artifactPath,
      trustedPublicKeys: trusted,
      currentVersion: '1.0.0-rc.3',
      currentMigration: 28,
    });
    expect(okRes.verified).toBe(true);
    expect(okRes.reasonCode).toBe('OK');
    expect(okRes.artifactSha256).toBe(artifactSha256);

    // 2. Version downgrade blocked (current 1.1.0 -> target 1.0.0)
    const verDown = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath,
      artifactPath,
      trustedPublicKeys: trusted,
      currentVersion: '1.1.0',
      currentMigration: 28,
    });
    expect(verDown.verified).toBe(false);
    expect(verDown.reasonCode).toBe('VERSION_DOWNGRADE_BLOCKED');

    // 3. Migration downgrade blocked (current migration 30 -> target 29)
    const migDown = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath,
      artifactPath,
      trustedPublicKeys: trusted,
      currentVersion: '1.0.0-rc.3',
      currentMigration: 30,
    });
    expect(migDown.verified).toBe(false);
    expect(migDown.reasonCode).toBe('MIGRATION_DOWNGRADE_BLOCKED');

    // 4. Corrupted signature rejected
    const badSigPath = path.join(dir, 'bad.sig');
    await fs.writeFile(
      badSigPath,
      JSON.stringify({ ...sigEnv, signature: 'A'.repeat(86) }, null, 2),
      'utf8'
    );
    const badSigRes = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath: badSigPath,
      artifactPath,
      trustedPublicKeys: trusted,
      currentVersion: '1.0.0-rc.3',
      currentMigration: 28,
    });
    expect(badSigRes.verified).toBe(false);
    expect(badSigRes.reasonCode).toBe('INVALID_MANIFEST_SIGNATURE');

    // 5. Corrupted artifact SHA-256 (same size, modified byte) rejected
    const corruptedBytes = Buffer.from('simulated-dmg-binary-payload-v1.0.X', 'utf8');
    await fs.writeFile(artifactPath, corruptedBytes);
    const badHashRes = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath,
      artifactPath,
      trustedPublicKeys: trusted,
      currentVersion: '1.0.0-rc.3',
      currentMigration: 28,
    });
    expect(badHashRes.verified).toBe(false);
    expect(badHashRes.reasonCode).toBe('ARTIFACT_SHA256_MISMATCH');
  });

  it('cross-verifies bundles signed by scripts/update-verify-cli.mjs', async () => {
    const dir = await makeTempDir('agrolims-upd-cli-');
    const { publicKey, privateKey } = makeKeyPair();
    const privPath = path.join(dir, 'rel.private.pem');
    const pubPath = path.join(dir, 'rel.public.pem');
    await fs.writeFile(privPath, privateKey, { mode: 0o600 });
    await fs.writeFile(pubPath, publicKey, { mode: 0o644 });

    const artifactPath = path.join(dir, 'Agro-Biotech-LIMS-1.0.1-arm64.dmg');
    const artifactBytes = Buffer.from('cli-verified-dmg-content', 'utf8');
    await fs.writeFile(artifactPath, artifactBytes);
    const sha = createHash('sha256').update(artifactBytes).digest('hex');

    const manifestPath = path.join(dir, 'release-manifest-1.0.1.json');
    const sigPath = path.join(dir, 'release-manifest-1.0.1.json.sig');
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          application: 'agro-biotech-lims',
          version: '1.0.1',
          migrations: { count: 28, range: '001..028' },
          desktopArtifacts: [
            {
              filename: 'Agro-Biotech-LIMS-1.0.1-arm64.dmg',
              platform: 'darwin-arm64',
              sizeBytes: artifactBytes.length,
              sha256: sha,
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );

    await execFileAsync(process.execPath, [
      updateCliPath,
      'sign-manifest',
      '--private-key',
      privPath,
      '--key-id',
      'rel-cli-1',
      '--manifest',
      manifestPath,
      '--out',
      sigPath,
    ]);

    const { stdout } = await execFileAsync(process.execPath, [
      updateCliPath,
      'verify-bundle',
      '--public-key',
      pubPath,
      '--manifest',
      manifestPath,
      '--sig',
      sigPath,
      '--artifact',
      artifactPath,
      '--current-version',
      '1.0.0-rc.3',
      '--current-migration',
      '28',
    ]);
    expect(JSON.parse(stdout).ok).toBe(true);

    // Cross-verify with backend TypeScript module
    const coreRes = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath,
      artifactPath,
      trustedPublicKeys: { 'rel-cli-1': publicKey },
      currentVersion: '1.0.0-rc.3',
      currentMigration: 28,
    });
    expect(coreRes.verified).toBe(true);
    expect(coreRes.reasonCode).toBe('OK');
  });
});

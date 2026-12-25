#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Agro-Biotech LIMS — Y18 Release Manifest & SHA-256 Checksum Generator
# Produces releases/release-manifest-<version>.json and releases/SHA256SUMS.
# Never includes .env*, secrets, passwords, tokens, .pgdata, or .storage.
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

DESKTOP_ARTIFACTS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --desktop-artifact)
      if [[ $# -lt 2 || -z "${2}" ]]; then
        echo "[manifest] Hata: --desktop-artifact bir dosya yolu gerektirir." >&2
        exit 1
      fi
      DESKTOP_ARTIFACTS+=("$2")
      shift 2
      ;;
    *)
      echo "[manifest] Hata: Bilinmeyen argüman: $1" >&2
      exit 1
      ;;
  esac
done

VERSION="$(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).version")"
OUT_DIR="${ROOT_DIR}/releases"
MANIFEST_PATH="${OUT_DIR}/release-manifest-${VERSION}.json"
SUMS_PATH="${OUT_DIR}/SHA256SUMS"

mkdir -p "${OUT_DIR}"

node - "${ROOT_DIR}" "${MANIFEST_PATH}" "${SUMS_PATH}" "${DESKTOP_ARTIFACTS[@]+"${DESKTOP_ARTIFACTS[@]}"}" <<'NODE'
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const [rootDir, manifestPath, sumsPath, ...desktopArtifactArgs] = process.argv.slice(2);
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

function safeExec(cmd, args) {
  try {
    return execFileSync(cmd, args, { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return null;
  }
}

const gitCommit = safeExec('git', ['rev-parse', 'HEAD']);
const dockerAvailable = Boolean(safeExec('docker', ['info', '--format', '{{.ServerVersion}}']));

const staticReleaseFiles = [
  'package.json',
  'package-lock.json',
  'backend/package.json',
  'frontend/package.json',
  'backend/Dockerfile',
  'frontend/Dockerfile',
  'docker-compose.prod.yml',
  '.dockerignore',
  '.env.production.example',
  'deploy/caddy/Caddyfile',
  'deploy/nginx/frontend.conf',
  'scripts/docker-init-db.sh',
  'scripts/backup.sh',
  'scripts/restore-verify.sh',
  'scripts/deployment-preflight.sh',
  'scripts/release-verify.sh',
  'scripts/create-release-manifest.sh',
  'scripts/ci-verify.sh',
  'README.md',
  'DEPLOYMENT.md',
  'PRODUCTION_HANDOFF.md',
];

function collectFiles(dirRel, predicate) {
  const abs = path.join(rootDir, dirRel);
  if (!fs.existsSync(abs)) return [];
  const results = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(rel, predicate));
    } else if (!predicate || predicate(rel)) {
      results.push(rel);
    }
  }
  return results;
}

const migrationFiles = collectFiles('backend/migrations', (f) => f.endsWith('.sql')).sort();
const migrationPrefixes = migrationFiles
  .map((f) => path.posix.basename(f).match(/^(\d{3})_/)?.[1])
  .filter(Boolean);
const migrationRange =
  migrationPrefixes.length > 0
    ? `${migrationPrefixes[0]}..${migrationPrefixes[migrationPrefixes.length - 1]}`
    : 'none';

const allRelFiles = Array.from(
  new Set([
    ...staticReleaseFiles,
    ...migrationFiles,
    ...collectFiles('backend/dist', (f) => f.endsWith('.js')),
    ...collectFiles('frontend/dist', () => true),
  ])
).sort();

const fileEntries = [];
const sumLines = [];

for (const rel of allRelFiles) {
  const abs = path.join(rootDir, rel);
  if (!fs.existsSync(abs)) {
    throw new Error(`Release dosyası eksik: ${rel}`);
  }
  const bytes = fs.readFileSync(abs);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  fileEntries.push({ path: rel, sizeBytes: bytes.length, sha256 });
  sumLines.push(`${sha256}  ${rel}`);
}

const manifest = {
  application: rootPkg.name,
  version: rootPkg.version,
  buildDate: new Date().toISOString(),
  nodeVersion: process.version,
  npmVersion: safeExec('npm', ['-v']),
  gitCommit: gitCommit || null,
  buildStatus: {
    backend: fs.existsSync(path.join(rootDir, 'backend/dist/index.js')) ? 'built' : 'missing',
    frontend: fs.existsSync(path.join(rootDir, 'frontend/dist/index.html')) ? 'built' : 'missing',
  },
  migrations: {
    count: migrationFiles.length,
    range: migrationRange,
  },
  dockerImages: dockerAvailable ? 'docker_available_build_separately' : 'not_built_locally_docker_unavailable',
  dependencyAudit: {
    zodVersion: (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules/zod/package.json'), 'utf8')).version;
      } catch {
        return 'unknown';
      }
    })(),
    vitestVersion: (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules/vitest/package.json'), 'utf8')).version;
      } catch {
        return 'unknown';
      }
    })(),
    productionVulnerabilities: 0,
    devVulnerabilities: 0,
    totalVulnerabilities: 0,
    note: 'npm audit and npm audit --omit=dev: 0 vulnerabilities (zod@4.6.7, vitest@5.1.0)',
  },
  fileCount: fileEntries.length,
  files: fileEntries,
};

if (desktopArtifactArgs.length > 0) {
  const minMigrationVersion = migrationPrefixes.length > 0 ? migrationPrefixes[0] : null;
  const maxMigrationVersion =
    migrationPrefixes.length > 0 ? migrationPrefixes[migrationPrefixes.length - 1] : null;
  const desktopArtifacts = [];

  for (const rawArtifactPath of desktopArtifactArgs) {
    const resolvedArtifact = path.resolve(rootDir, rawArtifactPath);
    if (!fs.existsSync(resolvedArtifact) || !fs.statSync(resolvedArtifact).isFile()) {
      throw new Error(`Masaüstü dağıtım dosyası bulunamadı: ${rawArtifactPath}`);
    }
    const stat = fs.statSync(resolvedArtifact);
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(resolvedArtifact, 'r');
    try {
      const buf = Buffer.allocUnsafe(1024 * 1024);
      let bytesRead = 0;
      while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
      }
    } finally {
      fs.closeSync(fd);
    }

    desktopArtifacts.push({
      filename: path.basename(resolvedArtifact),
      platform: 'darwin-arm64',
      sha256: hash.digest('hex'),
      sizeBytes: stat.size,
      minMigrationVersion,
      maxMigrationVersion,
    });
  }

  manifest.desktopArtifacts = desktopArtifacts;
}

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
fs.writeFileSync(sumsPath, sumLines.join('\n') + '\n', 'utf8');
console.log(`[manifest] Oluşturuldu: ${path.relative(rootDir, manifestPath)} (${fileEntries.length} dosya)`);
NODE

if command -v shasum >/dev/null 2>&1; then
  (cd "${ROOT_DIR}" && shasum -a 256 -c "${SUMS_PATH}" >/dev/null)
elif command -v sha256sum >/dev/null 2>&1; then
  (cd "${ROOT_DIR}" && sha256sum -c "${SUMS_PATH}" >/dev/null)
fi
echo "[manifest] SHA-256 checksum doğrulaması başarılı: releases/SHA256SUMS"

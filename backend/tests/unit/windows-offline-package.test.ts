import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

function extractEnvKeys(content: string): string[] {
  const keys: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Z][A-Z0-9_]*)=/);
    if (match?.[1]) {
      keys.push(match[1]);
    }
  }
  return Array.from(new Set(keys));
}

function extractPs1EnvAssignments(ps1Content: string): Record<string, string> {
  const out: Record<string, string> = {};
  const matches = ps1Content.matchAll(/['"]([A-Z][A-Z0-9_]*)=([^'"]*)['"]/g);
  for (const m of matches) {
    if (m[1]) {
      out[m[1]] = m[2] ?? '';
    }
  }
  return out;
}

describe('Phase 3A: Windows 10/11 Offline Package Templates & Env Parity', () => {
  it('generates every active .env.production.example key in baslat.ps1 with production-safe config', async () => {
    const [exampleRaw, ps1Raw] = await Promise.all([
      fs.readFile(path.join(repoRoot, '.env.production.example'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'deploy', 'windows-offline', 'baslat.ps1'), 'utf8'),
    ]);

    const exampleKeys = extractEnvKeys(exampleRaw);
    const ps1Assignments = extractPs1EnvAssignments(ps1Raw);

    for (const key of exampleKeys) {
      expect(
        Object.prototype.hasOwnProperty.call(ps1Assignments, key),
        `Missing .env.production.example key "${key}" in deploy/windows-offline/baslat.ps1`
      ).toBe(true);
    }

    // Verify open-source launcher & cryptographically strong generator
    expect(ps1Assignments.LICENSE_ENFORCEMENT_MODE).toBeUndefined();
    expect(ps1Assignments.AGRO_LIMS_LICENSE_PATH).toBeUndefined();
    expect(ps1Raw).toContain('RandomNumberGenerator');
    expect(ps1Raw).toContain('Rancher Desktop');
    expect(ps1Raw).toContain('podman');
    expect(ps1Raw).toContain('/api/v1/health/ready');

    // Verify Turkish/space path quoting protections
    expect(ps1Raw).toContain('Test-Path -LiteralPath "$EnvFile"');
    expect(ps1Raw).toContain('Test-Path -LiteralPath "$ImagesDir"');
    expect(ps1Raw).toContain('& "$EngineExe" load -i "$($Archive.FullName)"');
    expect(ps1Raw).toContain("'$ComposeProd'".replace(/'/g, '"'));

    // Verify PowerShell 5.1 (.NET Framework 4.8) compatibility regressions
    expect(ps1Raw).not.toContain('-SkipCertificateCheck');
    expect(ps1Raw).not.toMatch(/RandomNumberGenerator\]::GetBytes/);
    expect(ps1Raw).not.toMatch(/Set-Content[^\r\n]*-Encoding\s+UTF8/i);
    expect(ps1Raw).not.toMatch(/Out-File[^\r\n]*-Encoding\s+UTF8/i);
    expect(ps1Raw).toContain('New-Object System.Text.UTF8Encoding($false)');
    expect(ps1Raw).toContain('[System.IO.File]::WriteAllText(');
    expect(ps1Raw).toContain('[System.Security.Cryptography.RandomNumberGenerator]::Create()');
    expect(ps1Raw).not.toMatch(/\?\?|\|\||&&/);

    // Validate that the rendered production env passes backend loadConfig() strict production checks
    const simulatedEnv: Record<string, string> = {
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PORT: '4000',
      ALLOWED_ORIGINS: ps1Assignments.ALLOWED_ORIGINS!,
      TRUST_PROXY: ps1Assignments.TRUST_PROXY!,
      SESSION_COOKIE_NAME: ps1Assignments.SESSION_COOKIE_NAME!,
      SESSION_TTL_HOURS: ps1Assignments.SESSION_TTL_HOURS!,
      DATABASE_APP_URL: 'postgres://lims_app:AbCdEfGh1234567890XyZ987654@postgres:5432/agro_lims_prod',
      DATABASE_MIGRATE_URL: 'postgres://lims_owner:ZyXwVuTs0987654321AbC123456@postgres:5432/agro_lims_prod',
    };
    const cfg = loadConfig(simulatedEnv, {});
    expect(cfg.NODE_ENV).toBe('production');
    expect(cfg.ALLOWED_ORIGINS).toEqual(['https://agro.localhost']);
  });

  it('ships complete Windows offline launcher, stop, backup, override, and bilingual guides', async () => {
    const winDir = path.join(repoRoot, 'deploy', 'windows-offline');
    const requiredFiles = [
      'baslat.bat',
      'baslat.ps1',
      'durdur.bat',
      'yedekle.bat',
      'Caddyfile.local',
      'docker-compose.windows.override.yml',
      'KURULUM-TR.txt',
      'INSTALL-EN.txt',
    ];
    for (const file of requiredFiles) {
      const st = await fs.stat(path.join(winDir, file));
      expect(st.isFile() && st.size > 0, `Expected non-empty file ${file}`).toBe(true);
    }

    const durdurRaw = await fs.readFile(path.join(winDir, 'durdur.bat'), 'utf8');
    expect(durdurRaw).not.toMatch(/--volumes|-v\b/);
    expect(durdurRaw).toContain('stop');

    const yedekleRaw = await fs.readFile(path.join(winDir, 'yedekle.bat'), 'utf8');
    expect(yedekleRaw).toContain('pg_dump');
    expect(yedekleRaw).toContain('yyyyMMdd-HHmmss');
    expect(yedekleRaw).toContain('backups');

    const baslatBatRaw = await fs.readFile(path.join(winDir, 'baslat.bat'), 'utf8');
    expect(baslatBatRaw).toContain('"%~dp0baslat.ps1"');

    // Verify shared lightweight Node backend image (no separate R worker image or R env vars)
    const [overrideRaw, pkgScriptRaw, exampleRaw, ps1Raw] = await Promise.all([
      fs.readFile(path.join(winDir, 'docker-compose.windows.override.yml'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'scripts', 'package-windows-offline.sh'), 'utf8'),
      fs.readFile(path.join(repoRoot, '.env.production.example'), 'utf8'),
      fs.readFile(path.join(winDir, 'baslat.ps1'), 'utf8'),
    ]);
    expect(overrideRaw).not.toContain('agro-biotech-lims-worker:offline');
    expect(overrideRaw).toContain('agro-biotech-lims-backend:offline');
    expect(pkgScriptRaw).not.toContain('runtime-worker');
    expect(pkgScriptRaw).not.toContain('agro-biotech-lims-worker:offline');
    expect(pkgScriptRaw).toContain('LICENSE');
    expect(pkgScriptRaw).toContain('THIRD_PARTY_NOTICES.txt');
    expect(exampleRaw).not.toMatch(/RSCRIPT_PATH|R_WORKER_/);
    expect(ps1Raw).not.toMatch(/RSCRIPT_PATH|R_WORKER_/);
  });
});

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  getLegalNoticesPayload,
  getOpenSourceLicenseInfo,
} from '../../src/modules/licensing/license.service.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

describe('GNU AGPL-3.0 LICENSE and Deterministic THIRD_PARTY_NOTICES', () => {
  it('verifies LICENSE is GNU AGPL-3.0, EULA.md is removed, and THIRD_PARTY_NOTICES.txt includes bundled runtimes and fonts without R/CRAN', async () => {
    const [licenseText, noticesText] = await Promise.all([
      fs.readFile(path.join(repoRoot, 'LICENSE'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'THIRD_PARTY_NOTICES.txt'), 'utf8'),
    ]);

    await expect(fs.access(path.join(repoRoot, 'EULA.md'))).rejects.toThrow();

    expect(licenseText).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
    expect(licenseText).toContain('Version 3, 19 November 2007');
    expect(licenseText).toContain('Copyright (C) 2026 Taha Baştuğ');
    expect(licenseText).toContain('AGPL-3.0-only');
    expect(licenseText).not.toContain('PROPRIETARY COMMERCIAL SOFTWARE LICENSE');
    expect(licenseText).not.toContain('EULA.md');

    expect(noticesText).toContain('GNU Affero General Public License v3.0 (AGPL-3.0-only)');
    expect(noticesText).toContain('Copyright (C) 2026 Taha Baştuğ');
    expect(noticesText).toContain('PostgreSQL License');
    expect(noticesText).toContain('Node.js — MIT License');
    expect(noticesText).toContain('Electron — MIT License');
    expect(noticesText).toContain('@fontsource/inter@');
    expect(noticesText).toContain('@fontsource/jetbrains-mono@');
    expect(noticesText).not.toContain('proprietary commercial software');
    expect(noticesText).not.toContain('EULA.md');
    expect(noticesText).not.toContain('R 4.3.3');
    expect(noticesText).not.toContain('CRAN');
  });

  it('passes deterministic notices:check script with exit code 0', async () => {
    const scriptPath = path.join(repoRoot, 'scripts', 'generate-third-party-notices.mjs');
    const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--check'], {
      cwd: repoRoot,
    });
    expect(stdout).toContain('[notices:check] OK');
  });

  it('returns GNU AGPL-3.0 info and legal notices from license.service helpers', async () => {
    const info = getOpenSourceLicenseInfo();
    expect(info.license).toBe('AGPL-3.0-only');
    expect(info.licenseName).toBe('GNU Affero General Public License v3.0');
    expect(info.copyright).toBe('Copyright (C) 2026 Taha Baştuğ');
    expect(info.openSource).toBe(true);
    expect(info.unrestricted).toBe(true);
    expect(info.version.length).toBeGreaterThan(0);

    const payload = await getLegalNoticesPayload();
    expect(payload.licenseText).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
    expect(payload.licenseText).toContain('Copyright (C) 2026 Taha Baştuğ');
    expect(payload.thirdPartyNoticesText).toContain('PostgreSQL License');
    expect(payload.thirdPartyNoticesText).toContain('@fontsource/inter@');
    expect(payload.thirdPartyNoticesText).toContain('@fontsource/jetbrains-mono@');
    expect(payload.thirdPartyNoticesText).not.toContain('R 4.3.3');
    expect(payload.thirdPartyNoticesText).not.toContain('CRAN');
    expect(payload.thirdPartyNoticesSummary).toContain('PostgreSQL 16');
    expect(payload.thirdPartyNoticesSummary).not.toContain('R 4.3.3');
    expect(payload.thirdPartyNoticesSummary).not.toContain('CRAN');
    expect(payload.packageCount).toBeGreaterThan(100);

    // Verify packaged-style Contents/Resources/legal directory resolution
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agrolims-legal-test-'));
    try {
      await fs.writeFile(path.join(tmpDir, 'LICENSE'), 'CUSTOM PACKAGED AGPL LICENSE', 'utf8');
      await fs.writeFile(
        path.join(tmpDir, 'THIRD_PARTY_NOTICES.txt'),
        '- sample-pkg@1.0.0 — MIT\n',
        'utf8'
      );

      const packagedPayload = await getLegalNoticesPayload({ searchDirs: [tmpDir] });
      expect(packagedPayload.licenseText).toBe('CUSTOM PACKAGED AGPL LICENSE');
      expect(packagedPayload.packageCount).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

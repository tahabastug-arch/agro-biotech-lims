import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPackageVersion } from '../../config/version.js';

export interface OpenSourceLicenseInfo {
  license: 'AGPL-3.0-only';
  licenseName: string;
  copyright: string;
  openSource: true;
  unrestricted: true;
  version: string;
}

export interface LegalNoticesPayload {
  licenseText: string;
  thirdPartyNoticesSummary: string;
  thirdPartyNoticesText: string;
  packageCount: number;
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

export function getOpenSourceLicenseInfo(): OpenSourceLicenseInfo {
  return {
    license: 'AGPL-3.0-only',
    licenseName: 'GNU Affero General Public License v3.0',
    copyright: 'Copyright (C) 2026 Taha Baştuğ',
    openSource: true,
    unrestricted: true,
    version: getPackageVersion(),
  };
}

function buildLegalCandidateDirs(customSearchDirs?: string[]): string[] {
  const candidates: string[] = [];
  if (customSearchDirs) {
    for (const dir of customSearchDirs) {
      if (dir.trim()) candidates.push(path.resolve(dir.trim()));
    }
  }
  const envLegalDir = process.env.AGRO_LIMS_LEGAL_DIR?.trim();
  if (envLegalDir) candidates.push(path.resolve(envLegalDir));

  const envResourcesRoot = process.env.AGRO_LIMS_RESOURCES_ROOT?.trim();
  if (envResourcesRoot) candidates.push(path.resolve(envResourcesRoot, 'legal'));

  const envFrontendDist = process.env.FRONTEND_DIST_DIR?.trim();
  if (envFrontendDist) candidates.push(path.resolve(envFrontendDist, '..', '..', 'legal'));

  // Packaged desktop layout: Contents/Resources/backend/dist/modules/licensing -> Contents/Resources/legal
  candidates.push(path.resolve(MODULE_DIR, '../../../../legal'));
  // Repo / workspace layouts
  candidates.push(path.resolve(process.cwd()));
  candidates.push(path.resolve(process.cwd(), '..'));
  candidates.push(path.resolve(MODULE_DIR, '../../../../..'));

  return Array.from(new Set(candidates));
}

async function readLegalDocument(
  filename: string,
  candidateDirs: string[],
  fallbackMessage: string
): Promise<string> {
  for (const dir of candidateDirs) {
    const target = path.join(dir, filename);
    try {
      const text = await fs.readFile(target, 'utf8');
      if (text.trim().length > 0) {
        return text;
      }
    } catch {
      // Try next candidate directory
    }
  }
  return fallbackMessage;
}

export async function getLegalNoticesPayload(options?: {
  searchDirs?: string[];
}): Promise<LegalNoticesPayload> {
  const candidateDirs = buildLegalCandidateDirs(options?.searchDirs);

  const [licenseText, thirdPartyNoticesText] = await Promise.all([
    readLegalDocument(
      'LICENSE',
      candidateDirs,
      'Agro-Biotech LIMS — GNU Affero General Public License v3.0 (AGPL-3.0-only). Copyright (C) 2026 Taha Baştuğ. LICENSE dosyası bu kurulum konumunda bulunamadı.'
    ),
    readLegalDocument(
      'THIRD_PARTY_NOTICES.txt',
      candidateDirs,
      'Üçüncü taraf açık kaynak bildirimleri (THIRD_PARTY_NOTICES.txt) bu kurulum konumunda bulunamadı.'
    ),
  ]);

  const packageEntries = thirdPartyNoticesText.match(/^- [^\s]+@[^\s]+ — /gm);
  const packageCount = packageEntries ? packageEntries.length : 0;

  const npmMatch = thirdPartyNoticesText.match(/THIRD-PARTY NPM PACKAGES \((\d+) unique/i);
  const npmCount = npmMatch ? Number(npmMatch[1]) : null;

  const thirdPartyNoticesSummary =
    npmCount !== null
      ? `Gömülü bileşenler: PostgreSQL 16 (PostgreSQL License), Node.js (MIT), Fastify (MIT), Electron (MIT + Chromium BSD/LGPL) ve ${npmCount} benzersiz npm paketi (toplam ${packageCount} listelenen paket).`
      : `Gömülü bileşenler: PostgreSQL 16 (PostgreSQL License), Node.js (MIT), Fastify (MIT), Electron (MIT + Chromium BSD/LGPL) ve üçüncü taraf npm paketleri (listelenen paket: ${packageCount}).`;

  return {
    licenseText,
    thirdPartyNoticesSummary,
    thirdPartyNoticesText,
    packageCount,
  };
}

#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const lockfilePath = path.join(repoRoot, 'package-lock.json');
const outputPath = path.join(repoRoot, 'THIRD_PARTY_NOTICES.txt');

function compareAscii(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function extractPackageNameFromLockKey(lockKey, pkgEntry) {
  if (typeof pkgEntry?.name === 'string' && pkgEntry.name.trim().length > 0) {
    return pkgEntry.name.trim();
  }
  const marker = 'node_modules/';
  const lastIdx = lockKey.lastIndexOf(marker);
  if (lastIdx === -1) return null;
  return lockKey.slice(lastIdx + marker.length);
}

function normalizeLicense(rawLicense) {
  if (typeof rawLicense === 'string' && rawLicense.trim().length > 0) {
    return rawLicense.trim();
  }
  if (Array.isArray(rawLicense) && rawLicense.length > 0) {
    const normalized = rawLicense
      .map((item) => (typeof item === 'string' ? item : item?.type))
      .filter((item) => typeof item === 'string' && item.trim().length > 0);
    if (normalized.length > 0) return normalized.join(' OR ');
  }
  if (rawLicense && typeof rawLicense === 'object' && typeof rawLicense.type === 'string') {
    return rawLicense.type.trim();
  }
  return 'SEE PACKAGE';
}

function collectNpmPackages(lockfile) {
  const packagesObj = lockfile?.packages;
  if (!packagesObj || typeof packagesObj !== 'object') {
    throw new Error('package-lock.json does not contain a valid lockfile v3 "packages" map.');
  }

  const deduped = new Map();
  for (const [lockKey, entry] of Object.entries(packagesObj)) {
    if (!lockKey || !lockKey.includes('node_modules/')) continue;
    if (!entry || typeof entry !== 'object') continue;
    if (entry.link === true) continue;

    const name = extractPackageNameFromLockKey(lockKey, entry);
    if (!name) continue;
    const version =
      typeof entry.version === 'string' && entry.version.trim().length > 0
        ? entry.version.trim()
        : 'unknown';
    const license = normalizeLicense(entry.license);
    const id = `${name}@${version}`;

    const existing = deduped.get(id);
    if (!existing || (existing.license === 'SEE PACKAGE' && license !== 'SEE PACKAGE')) {
      deduped.set(id, { id, name, version, license });
    }
  }

  return Array.from(deduped.values()).sort((a, b) => compareAscii(a.id, b.id));
}

export function generateNoticesText() {
  const lockfile = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'));

  const npmPackages = collectNpmPackages(lockfile);

  const lines = [
    '================================================================================',
    'AGRO-BIOTECH LIMS — THIRD-PARTY OPEN-SOURCE SOFTWARE NOTICES',
    '================================================================================',
    '',
    'Agro-Biotech LIMS is free and open-source software licensed under the',
    'GNU Affero General Public License v3.0 (AGPL-3.0-only).',
    'Copyright (C) 2026 Taha Baştuğ. See the LICENSE file for full terms.',
    '',
    'This product bundles and interoperates with the third-party open-source',
    'software components listed below. Each third-party component remains subject',
    'to its own license terms and copyright notices. This file is generated',
    'deterministically from package-lock.json.',
    '',
    '================================================================================',
    '1. BUNDLED RUNTIME COMPONENTS (POSTGRESQL, NODE.JS, ELECTRON)',
    '================================================================================',
    '',
    '--------------------------------------------------------------------------------',
    '1.1 PostgreSQL 16 — PostgreSQL License',
    '--------------------------------------------------------------------------------',
    'PostgreSQL Database Management System',
    '(formerly known as Postgres, then as Postgres95)',
    '',
    'Portions Copyright (c) 1996-2026, The PostgreSQL Global Development Group',
    '',
    'Portions Copyright (c) 1994, The Regents of the University of California',
    '',
    'Permission to use, copy, modify, and distribute this software and its',
    'documentation for any purpose, without fee, and without a written agreement',
    'is hereby granted, provided that the above copyright notice and this',
    'paragraph and the following two paragraphs appear in all copies.',
    '',
    'IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR',
    'DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING',
    'LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS',
    'DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE',
    'POSSIBILITY OF SUCH DAMAGE.',
    '',
    'THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,',
    'INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY',
    'AND FITNESS FOR A PARTICULAR PURPOSE. THE SOFTWARE PROVIDED HEREUNDER IS ON',
    'AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO',
    'PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.',
    '',
    '--------------------------------------------------------------------------------',
    '1.2 Node.js — MIT License',
    '--------------------------------------------------------------------------------',
    'Copyright Node.js contributors. All rights reserved.',
    'License: MIT (https://raw.githubusercontent.com/nodejs/node/main/LICENSE)',
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a copy',
    'of this software and associated documentation files (the "Software"), to',
    'deal in the Software without restriction, including without limitation the',
    'rights to use, copy, modify, merge, publish, distribute, sublicense, and/or',
    'sell copies of the Software, and to permit persons to whom the Software is',
    'furnished to do so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in',
    'all copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.',
    '',
    '--------------------------------------------------------------------------------',
    '1.3 Electron — MIT License + Chromium BSD / LGPL Notice',
    '--------------------------------------------------------------------------------',
    'Electron: Copyright (c) Electron contributors / Copyright (c) 2013-2020 GitHub Inc.',
    'License: MIT (https://github.com/electron/electron/blob/main/LICENSE)',
    '',
    'Electron bundles Chromium and related third-party libraries licensed under',
    'BSD-3-Clause, MIT, Apache-2.0, and LGPL-2.1+ (including dynamically linked',
    'media/codec components). Complete Chromium third-party license notices are',
    'included inside the Electron application bundle (LICENSES.chromium.html).',
    '',
    '================================================================================',
    `2. THIRD-PARTY NPM PACKAGES (${npmPackages.length} unique name@version entries)`,
    '================================================================================',
    '',
    ...npmPackages.map((pkg) => `- ${pkg.name}@${pkg.version} — ${pkg.license}`),
    '',
  ];

  return {
    content: `${lines.join('\n')}`,
    npmPackageCount: npmPackages.length,
  };
}

function main() {
  const isCheck = process.argv.includes('--check');
  const { content, npmPackageCount } = generateNoticesText();
  const expectedBuffer = Buffer.from(content, 'utf8');

  if (isCheck) {
    if (!fs.existsSync(outputPath)) {
      console.error('[notices:check] FAILED: THIRD_PARTY_NOTICES.txt does not exist.');
      process.exit(1);
    }
    const actualBuffer = fs.readFileSync(outputPath);
    if (!actualBuffer.equals(expectedBuffer)) {
      console.error(
        '[notices:check] FAILED: THIRD_PARTY_NOTICES.txt is out of date. Run "npm run notices:generate".'
      );
      process.exit(1);
    }
    console.log(
      `[notices:check] OK: THIRD_PARTY_NOTICES.txt is up to date (${npmPackageCount} npm packages).`
    );
    return;
  }

  fs.writeFileSync(outputPath, expectedBuffer);
  console.log(
    `[notices:generate] Wrote THIRD_PARTY_NOTICES.txt (${npmPackageCount} npm packages, ${expectedBuffer.length} bytes).`
  );
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}

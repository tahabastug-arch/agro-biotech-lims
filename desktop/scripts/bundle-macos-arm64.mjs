import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const distDesktopRoot = path.join(repoRoot, 'dist-desktop');
const stagedResources = path.join(distDesktopRoot, 'resources-staged');

const HOMEBREW_PG16_ROOT = '/opt/homebrew/opt/postgresql@16';

async function getHomebrewDylibDeps(machoPath, originDir) {
  const { stdout } = await execFileAsync('/usr/bin/otool', ['-L', machoPath]);
  const lines = stdout.split('\n').slice(1);
  const deps = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const hbMatch = trimmed.match(/^(\/opt\/homebrew\/[^\s]+\.dylib)\s+\(/);
    if (hbMatch) {
      deps.push({ rawRef: hbMatch[1], resolvedPath: hbMatch[1] });
      continue;
    }
    const loaderMatch = trimmed.match(/^(@loader_path\/[^\s]+\.dylib)\s+\(/);
    if (loaderMatch && originDir) {
      const rel = loaderMatch[1].replace(/^@loader_path\//, '');
      deps.push({ rawRef: loaderMatch[1], resolvedPath: path.resolve(originDir, rel) });
    }
  }
  return deps;
}

async function bundlePostgres16(targetPgDir) {
  console.log('[bundle] Packaging PostgreSQL 16 (arm64) binaries, dylibs, extensions & share...');
  await fs.rm(targetPgDir, { recursive: true, force: true });
  const binDir = path.join(targetPgDir, 'bin');
  const libDir = path.join(targetPgDir, 'lib');
  const pgExtDir = path.join(libDir, 'postgresql');
  const shareDir = path.join(targetPgDir, 'share', 'postgresql');

  await fs.mkdir(binDir, { recursive: true });
  await fs.mkdir(libDir, { recursive: true });
  await fs.mkdir(pgExtDir, { recursive: true });
  await fs.mkdir(path.dirname(shareDir), { recursive: true });

  const requiredBins = ['initdb', 'pg_ctl', 'postgres', 'psql', 'pg_dump', 'pg_restore'];
  const copiedBinPaths = [];
  for (const b of requiredBins) {
    const src = path.join(HOMEBREW_PG16_ROOT, 'bin', b);
    const dst = path.join(binDir, b);
    await fs.copyFile(src, dst);
    await fs.chmod(dst, 0o755);
    copiedBinPaths.push(dst);
  }

  // Copy PostgreSQL extension shared objects (pgcrypto.so, plpgsql.so, utf8 conversions, etc.)
  const srcExtDir = path.join(HOMEBREW_PG16_ROOT, 'lib', 'postgresql');
  const extEntries = await fs.readdir(srcExtDir);
  const copiedSoPaths = [];
  for (const entry of extEntries) {
    if (entry.endsWith('.so') || entry.endsWith('.dylib')) {
      const src = path.join(srcExtDir, entry);
      const st = await fs.lstat(src);
      if (st.isFile()) {
        const dst = path.join(pgExtDir, entry);
        await fs.copyFile(src, dst);
        await fs.chmod(dst, 0o755);
        copiedSoPaths.push(dst);
      }
    }
  }

  // Recursively collect all /opt/homebrew/*.dylib and @loader_path/*.dylib dependencies
  const queue = [
    ...copiedBinPaths.map((p) => ({ dstPath: p, originDir: path.join(HOMEBREW_PG16_ROOT, 'bin') })),
    ...copiedSoPaths.map((p) => ({ dstPath: p, originDir: srcExtDir })),
  ];
  const collectedDylibs = new Map(); // basename -> { dstPath, originDir }

  while (queue.length > 0) {
    const current = queue.shift();
    const deps = await getHomebrewDylibDeps(current.dstPath, current.originDir);
    for (const dep of deps) {
      const base = path.basename(dep.resolvedPath);
      if (!collectedDylibs.has(base)) {
        const realSrc = await fs.realpath(dep.resolvedPath);
        const dst = path.join(libDir, base);
        await fs.copyFile(realSrc, dst);
        await fs.chmod(dst, 0o755);
        const depOriginDir = path.dirname(realSrc);
        collectedDylibs.set(base, { dstPath: dst, originDir: depOriginDir });
        queue.push({ dstPath: dst, originDir: depOriginDir });
      }
    }
  }

  // Rewrite install names so no binary/dylib references /opt/homebrew
  for (const binPath of copiedBinPaths) {
    const deps = await getHomebrewDylibDeps(binPath, path.join(HOMEBREW_PG16_ROOT, 'bin'));
    const args = [];
    for (const dep of deps) {
      args.push('-change', dep.rawRef, `@loader_path/../lib/${path.basename(dep.resolvedPath)}`);
    }
    if (args.length > 0) {
      await execFileAsync('/usr/bin/install_name_tool', [...args, binPath]);
      await execFileAsync('/usr/bin/codesign', ['--force', '-s', '-', binPath]);
    }
  }

  for (const soPath of copiedSoPaths) {
    const deps = await getHomebrewDylibDeps(soPath, srcExtDir);
    const args = [];
    for (const dep of deps) {
      args.push('-change', dep.rawRef, `@loader_path/../${path.basename(dep.resolvedPath)}`);
    }
    if (args.length > 0) {
      await execFileAsync('/usr/bin/install_name_tool', [...args, soPath]);
      await execFileAsync('/usr/bin/codesign', ['--force', '-s', '-', soPath]);
    }
  }

  for (const [base, info] of collectedDylibs.entries()) {
    const deps = await getHomebrewDylibDeps(info.dstPath, info.originDir);
    const args = ['-id', `@loader_path/${base}`];
    for (const dep of deps) {
      args.push('-change', dep.rawRef, `@loader_path/${path.basename(dep.resolvedPath)}`);
    }
    await execFileAsync('/usr/bin/install_name_tool', [...args, info.dstPath]);
    await execFileAsync('/usr/bin/codesign', ['--force', '-s', '-', info.dstPath]);
  }

  // Copy share/postgresql@16 -> share/postgresql and symlink share/postgresql@16 -> postgresql
  await fs.rm(shareDir, { recursive: true, force: true });
  await fs.cp(path.join(HOMEBREW_PG16_ROOT, 'share', 'postgresql@16'), shareDir, {
    recursive: true,
  });
  const shareVerLink = path.join(targetPgDir, 'share', 'postgresql@16');
  await fs.rm(shareVerLink, { recursive: true, force: true });
  await fs.symlink('postgresql', shareVerLink);
}

async function stageAppArtifacts() {
  console.log('[bundle] Staging backend, frontend, legal, and desktop build artifacts...');
  const backendStage = path.join(stagedResources, 'backend');
  const frontendStage = path.join(stagedResources, 'frontend');
  const legalStage = path.join(stagedResources, 'legal');
  await fs.rm(backendStage, { recursive: true, force: true });
  await fs.rm(frontendStage, { recursive: true, force: true });
  await fs.rm(legalStage, { recursive: true, force: true });

  await fs.mkdir(backendStage, { recursive: true });
  await fs.cp(path.join(repoRoot, 'backend', 'dist'), path.join(backendStage, 'dist'), { recursive: true });
  await fs.cp(path.join(repoRoot, 'backend', 'migrations'), path.join(backendStage, 'migrations'), { recursive: true });
  await fs.copyFile(path.join(repoRoot, 'backend', 'package.json'), path.join(backendStage, 'package.json'));

  await fs.mkdir(frontendStage, { recursive: true });
  await fs.cp(path.join(repoRoot, 'frontend', 'dist'), path.join(frontendStage, 'dist'), { recursive: true });

  await fs.mkdir(legalStage, { recursive: true });
  for (const legalFile of ['LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
    await fs.copyFile(path.join(repoRoot, legalFile), path.join(legalStage, legalFile));
  }
}

async function createMacAppBundle() {
  console.log('[bundle] Creating macOS arm64 Electron .app bundle...');
  const electronAppSrc = path.join(repoRoot, 'node_modules', 'electron', 'dist', 'Electron.app');
  const targetApp = path.join(distDesktopRoot, 'Agro-Biotech LIMS.app');
  await fs.rm(targetApp, { recursive: true, force: true });
  await execFileAsync('/bin/cp', ['-R', electronAppSrc, targetApp]);

  const contentsResources = path.join(targetApp, 'Contents', 'Resources');
  await fs.rm(path.join(contentsResources, 'default_app.asar'), { force: true });
  const appDir = path.join(contentsResources, 'app');
  await fs.mkdir(appDir, { recursive: true });

  await fs.cp(path.join(repoRoot, 'desktop', 'dist'), path.join(appDir, 'dist'), { recursive: true });
  await fs.copyFile(path.join(repoRoot, 'desktop', 'package.json'), path.join(appDir, 'package.json'));

  // Link node_modules into Contents/Resources/app/node_modules and Contents/Resources/node_modules
  // and copy runtime + backend + frontend into Contents/Resources/
  await fs.cp(path.join(stagedResources, 'runtime'), path.join(contentsResources, 'runtime'), {
    recursive: true,
    dereference: false,
  });
  await fs.cp(path.join(stagedResources, 'backend'), path.join(contentsResources, 'backend'), {
    recursive: true,
  });
  await fs.cp(path.join(stagedResources, 'frontend'), path.join(contentsResources, 'frontend'), {
    recursive: true,
  });
  await fs.cp(path.join(stagedResources, 'legal'), path.join(contentsResources, 'legal'), {
    recursive: true,
  });

  // Copy production runtime node_modules (pg, fastify, @fastify/cookie, @fastify/cors, zod and their deps)
  // so the .app bundle is 100% self-contained and has zero symlinks back to the workspace!
  const appNodeModules = path.join(contentsResources, 'node_modules');
  await fs.mkdir(appNodeModules, { recursive: true });
  const rootNodeModules = path.join(repoRoot, 'node_modules');
  const nmEntries = await fs.readdir(rootNodeModules);
  const skipTopLevel = new Set([
    'electron',
    '@embedded-postgres',
    'embedded-postgres',
    'typescript',
    'vitest',
    'vite',
    '@vitejs',
    '@types',
    '.bin',
    '.vite',
    '.cache',
  ]);
  for (const entry of nmEntries) {
    if (skipTopLevel.has(entry)) continue;
    await fs.cp(path.join(rootNodeModules, entry), path.join(appNodeModules, entry), {
      recursive: true,
      dereference: false,
    });
  }
  await fs.symlink('../node_modules', path.join(appDir, 'node_modules'));

  // Update Info.plist metadata without altering CFBundleExecutable ('Electron')
  const rootPkg = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  const appVersion = String(rootPkg.version);
  const infoPlistPath = path.join(targetApp, 'Contents', 'Info.plist');

  const plistUpdates = [
    ['CFBundleDisplayName', 'Agro-Biotech LIMS'],
    ['CFBundleName', 'Agro-Biotech LIMS'],
    ['CFBundleIdentifier', 'org.agrobiotech.lims.desktop'],
    ['CFBundleShortVersionString', appVersion],
    ['CFBundleVersion', appVersion],
  ];
  for (const [key, value] of plistUpdates) {
    await execFileAsync('/usr/bin/plutil', ['-replace', key, '-string', value, infoPlistPath]);
  }
  try {
    await execFileAsync('/usr/bin/plutil', ['-remove', 'ElectronAsarIntegrity', infoPlistPath]);
  } catch {
    // Key may not exist in all Electron builds; ignore safely
  }

  // Re-apply ad-hoc signature AFTER Info.plist modification (required on Apple Silicon)
  console.log('[bundle] Re-signing macOS arm64 .app bundle (ad-hoc) after Info.plist update...');
  await execFileAsync('/usr/bin/codesign', ['--force', '--sign', '-', targetApp]);
  await execFileAsync('/usr/bin/codesign', ['--verify', '--verbose=1', targetApp]);

  console.log('[bundle] Packaged app ready at:', targetApp);
}

async function main() {
  await fs.mkdir(stagedResources, { recursive: true });
  await fs.rm(path.join(stagedResources, 'runtime', 'r'), { recursive: true, force: true });
  await fs.rm(path.join(stagedResources, 'runtime', 'r-library'), { recursive: true, force: true });
  await bundlePostgres16(path.join(stagedResources, 'runtime', 'postgresql'));
  await stageAppArtifacts();
  await createMacAppBundle();
}

main().catch((err) => {
  console.error('[bundle] Error:', err);
  process.exit(1);
});

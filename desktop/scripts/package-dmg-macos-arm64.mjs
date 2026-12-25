import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const distDesktopRoot = path.join(repoRoot, 'dist-desktop');
const appBundleName = 'Agro-Biotech LIMS.app';
const sourceAppPath = path.join(distDesktopRoot, appBundleName);

const REQUIRED_APP_FILES = [
  'Contents/MacOS/Electron',
  'Contents/Info.plist',
  'Contents/Resources/runtime/postgresql/bin/postgres',
  'Contents/Resources/backend/dist/index.js',
  'Contents/Resources/frontend/dist/index.html',
  'Contents/Resources/app/dist/main.js',
  'Contents/Resources/app/dist/preload.cjs',
];

async function verifySourceAppBundle(appPath) {
  let appStat;
  try {
    appStat = await fs.stat(appPath);
  } catch {
    throw new Error(
      `Kaynak uygulama paketi bulunamadı: ${appPath}. Önce "npm run package:macos-arm64" çalıştırın.`
    );
  }
  if (!appStat.isDirectory()) {
    throw new Error(`Geçersiz uygulama paketi dizini: ${appPath}`);
  }

  for (const relPath of REQUIRED_APP_FILES) {
    const absPath = path.join(appPath, relPath);
    try {
      await fs.access(absPath);
    } catch {
      throw new Error(`Uygulama paketi içinde zorunlu dosya eksik: ${relPath}`);
    }
  }
}

async function collectSignableBinaries(dirPath, results = []) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await collectSignableBinaries(fullPath, results);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.dylib') || entry.name.endsWith('.so')) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

/**
 * Modular Developer ID signing hook (inside-out).
 * Active only when APPLE_CODESIGN_IDENTITY is configured.
 */
async function signAppBundleIfConfigured(appPath) {
  const identity = process.env.APPLE_CODESIGN_IDENTITY?.trim();
  if (!identity) {
    console.log('[UNSIGNED LOCAL BUILD] APPLE_CODESIGN_IDENTITY tanımsız — Developer ID imzalama atlandı.');
    return { signed: false };
  }

  console.log('[dmg] Developer ID içten dışa imzalama başlatılıyor...');
  const runtimeDir = path.join(appPath, 'Contents', 'Resources', 'runtime');
  const dylibsAndSos = await collectSignableBinaries(runtimeDir);
  for (const target of dylibsAndSos) {
    await execFileAsync('/usr/bin/codesign', [
      '--force',
      '--options',
      'runtime',
      '--timestamp',
      '--sign',
      identity,
      target,
    ]);
  }

  const frameworksDir = path.join(appPath, 'Contents', 'Frameworks');
  const fwEntries = await fs.readdir(frameworksDir).catch(() => []);
  for (const entry of fwEntries) {
    const fwPath = path.join(frameworksDir, entry);
    await execFileAsync('/usr/bin/codesign', [
      '--force',
      '--options',
      'runtime',
      '--timestamp',
      '--sign',
      identity,
      fwPath,
    ]);
  }

  await execFileAsync('/usr/bin/codesign', [
    '--force',
    '--options',
    'runtime',
    '--timestamp',
    '--sign',
    identity,
    appPath,
  ]);
  await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=1', appPath]);
  return { signed: true };
}

/**
 * Modular Apple notarization & stapling hook.
 * Active only when APPLE_NOTARY_PROFILE is configured.
 */
async function notarizeAndStapleDmgIfConfigured(dmgPath, isSigned) {
  const notaryProfile = process.env.APPLE_NOTARY_PROFILE?.trim();
  if (!notaryProfile) {
    console.log('[UNSIGNED LOCAL BUILD] APPLE_NOTARY_PROFILE tanımsız — notarization ve stapling atlandı.');
    return { notarized: false };
  }
  if (!isSigned) {
    console.log('[UNSIGNED LOCAL BUILD] Paket Developer ID ile imzalanmadığı için notarization atlandı.');
    return { notarized: false };
  }

  console.log('[dmg] Apple notarytool ile notarization gönderiliyor (--wait)...');
  await execFileAsync('/usr/bin/xcrun', [
    'notarytool',
    'submit',
    dmgPath,
    '--keychain-profile',
    notaryProfile,
    '--wait',
  ]);
  console.log('[dmg] Notarization bileti DMG üzerine ekleniyor (stapler)...');
  await execFileAsync('/usr/bin/xcrun', ['stapler', 'staple', dmgPath]);
  return { notarized: true };
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function buildInstallNoteText(version, isSigned) {
  const gatekeeperSection = isSigned
    ? `2. İlk Açılış
   Uygulamayı Applications (Uygulamalar) klasöründen normal şekilde açabilirsiniz.
`
    : `2. İlk Açılış (İmzasız Yerel Sürüm — macOS Gatekeeper)
   Bu kurulum imajı Apple Developer ID ile imzalanmamış yerel dağıtım paketidir.
   İlk açılışta macOS Gatekeeper uyarısı görünürse:
   - Finder içinde Applications (Uygulamalar) klasörüne gidin.
   - "Agro-Biotech LIMS.app" üzerine SAĞ TIKLAYIN (veya Control + Tık) ve "Aç" (Open) seçeneğini seçin.
   - Açılan onay penceresinde tekrar "Aç" düğmesine tıklayın.
   - Gerekirse Sistem Ayarları -> Gizlilik ve Güvenlik ekranından "Yine de Aç" seçeneğini onaylayın.
`;

  return `Agro-Biotech LIMS v${version} — macOS (Apple Silicon arm64) Kurulum Notu
======================================================================

1. Kurulum
   "Agro-Biotech LIMS.app" paketini bu penceredeki "Applications" kısayoluna sürükleyip bırakın.

${gatekeeperSection}
3. Kullanıcı Verileri ve Güncelleme Güvenliği
   Veritabanınız (PostgreSQL), yüklenen dosyalarınız, yedekleriniz ve
   kurulum durum bilgileriniz uygulama paketinin (.app) DIŞINDA şu dizinde saklanır:

     ~/Library/Application Support/Agro-Biotech LIMS

   Yeni bir sürüme güncellerken yalnızca "Agro-Biotech LIMS.app" paketini yenisiyle
   değiştirmeniz yeterlidir; laboratuvar verileriniz ve ayarlarınız bu dizinde korunur.
`;
}

async function main() {
  const rootPkg = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  const version = String(rootPkg.version);

  console.log(`[dmg] Kaynak paket doğrulanıyor: ${sourceAppPath}`);
  await verifySourceAppBundle(sourceAppPath);

  const stagingDir = path.join(distDesktopRoot, `.dmg-staging-${Date.now()}`);
  await fs.mkdir(stagingDir, { recursive: true });

  try {
    const stagedAppPath = path.join(stagingDir, appBundleName);
    console.log('[dmg] .app paketi /usr/bin/ditto ile staging dizinine kopyalanıyor...');
    await execFileAsync('/usr/bin/ditto', [sourceAppPath, stagedAppPath], {
      maxBuffer: 16 * 1024 * 1024,
    });

    const { signed } = await signAppBundleIfConfigured(stagedAppPath);

    // Create Applications symlink, Turkish install instructions, and legal notices
    await fs.symlink('/Applications', path.join(stagingDir, 'Applications'));
    await fs.writeFile(
      path.join(stagingDir, 'KURULUM-NOTU.txt'),
      buildInstallNoteText(version, signed),
      'utf8'
    );
    for (const legalFile of ['LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
      await fs.copyFile(path.join(repoRoot, legalFile), path.join(stagingDir, legalFile));
    }

    const dmgFilename = signed
      ? `Agro-Biotech-LIMS-${version}-arm64.dmg`
      : `Agro-Biotech-LIMS-${version}-arm64-unsigned.dmg`;
    const dmgPath = path.join(distDesktopRoot, dmgFilename);

    console.log(`[dmg] Disk imajı oluşturuluyor: ${dmgFilename}`);
    await execFileAsync(
      '/usr/bin/hdiutil',
      [
        'create',
        '-volname',
        `Agro-Biotech LIMS ${version}`,
        '-srcfolder',
        stagingDir,
        '-ov',
        '-format',
        'UDZO',
        '-imagekey',
        'zlib-level=9',
        dmgPath,
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );

    if (signed) {
      const identity = process.env.APPLE_CODESIGN_IDENTITY.trim();
      await execFileAsync('/usr/bin/codesign', ['--force', '--timestamp', '--sign', identity, dmgPath]);
    }

    await notarizeAndStapleDmgIfConfigured(dmgPath, signed);

    console.log('[dmg] Disk imajı bütünlüğü doğrulanıyor (hdiutil verify)...');
    await execFileAsync('/usr/bin/hdiutil', ['verify', dmgPath], {
      maxBuffer: 16 * 1024 * 1024,
    });

    const sha256 = await computeFileSha256(dmgPath);
    const sha256Path = `${dmgPath}.sha256`;
    await fs.writeFile(sha256Path, `${sha256}  ${dmgFilename}\n`, 'utf8');

    const stat = await fs.stat(dmgPath);
    const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
    const sizeGb = (stat.size / (1024 * 1024 * 1024)).toFixed(3);

    console.log('[dmg] Paketleme tamamlandı:');
    console.log(`  DMG     : ${dmgPath}`);
    console.log(`  Boyut   : ${stat.size} bayt (${sizeMb} MB / ${sizeGb} GB)`);
    console.log(`  SHA-256 : ${sha256}`);
    console.log(`  Checksum: ${sha256Path}`);
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[dmg] Hata:', err);
  process.exit(1);
});

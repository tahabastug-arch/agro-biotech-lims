import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, session } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  toOfflineUpdateIpcReport,
  verifyOfflineUpdateBundle,
  type OfflineUpdateIpcReport,
} from './offline-update-verifier.js';
import { DesktopOrchestrator, type DesktopStatusSnapshot } from './orchestrator.js';
import { resolveDesktopPaths } from './paths.js';
import { createMacOsKeychainProtector, type SecretProtector } from './secrets.js';
import {
  isAllowedBackendOriginUrl,
  isAllowedWindowNavigationUrl,
  toPublicRendererStatus,
  type PublicRendererStatus,
} from './security-policy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const splashHtmlPath = path.join(__dirname, 'splash.html');
const splashFileUrl = pathToFileURL(splashHtmlPath).href;

// Allow custom userData override for isolated E2E / smoke tests of the packaged app
const customUserData = process.env.AGRO_LIMS_USER_DATA_DIR?.trim();
if (customUserData) {
  app.setPath('userData', path.resolve(customUserData));
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  console.warn('[desktop] İkinci uygulama örneği algılandı; mevcut örnek öne getiriliyor ve bu süreç sonlandırılıyor.');
  app.exit(0);
}

let mainWindow: BrowserWindow | null = null;
let orchestrator: DesktopOrchestrator | null = null;
let quittingCompleting = false;

function resolveResourcesRoot(): string {
  if (process.env.AGRO_LIMS_RESOURCES_ROOT?.trim()) {
    return path.resolve(process.env.AGRO_LIMS_RESOURCES_ROOT.trim());
  }
  if (app.isPackaged || __dirname.includes('.app/Contents/Resources/')) {
    return process.resourcesPath;
  }
  return path.resolve(__dirname, '../../dist-desktop/resources-staged');
}

function createElectronSecretProtector(): SecretProtector {
  const keychainFallback = createMacOsKeychainProtector();
  return {
    async isEncryptionAvailable() {
      if (safeStorage.isEncryptionAvailable()) {
        return true;
      }
      return keychainFallback.isEncryptionAvailable();
    },
    async encryptString(plainText: string) {
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.encryptString(plainText);
      }
      return keychainFallback.encryptString(plainText);
    },
    async decryptString(encrypted: Buffer) {
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(encrypted);
      }
      return keychainFallback.decryptString(encrypted);
    },
  };
}

function resolveWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#0b0d0e' : '#f6f8fa';
}

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'Agro-Biotech LIMS',
    backgroundColor: resolveWindowBackgroundColor(),
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 16 },
        }
      : {}),
    show: !process.env.AGRO_LIMS_HEADLESS_SMOKE,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  const handleNativeThemeUpdated = () => {
    if (!win.isDestroyed()) {
      win.setBackgroundColor(resolveWindowBackgroundColor());
    }
  };
  nativeTheme.on('updated', handleNativeThemeUpdated);

  // Block arbitrary popups / external windows
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const enforceNavigationGuard = (event: Electron.Event, targetUrl: string) => {
    const allowedBackend = orchestrator?.getStatus().backendUrl ?? null;
    if (!isAllowedWindowNavigationUrl(targetUrl, splashFileUrl, allowedBackend)) {
      event.preventDefault();
    }
  };

  // Restrict navigation and redirects strictly to the exact splash.html file and 127.0.0.1:<backendPort>
  win.webContents.on('will-navigate', enforceNavigationGuard);
  win.webContents.on('will-redirect', enforceNavigationGuard);

  win.on('closed', () => {
    nativeTheme.removeListener('updated', handleNativeThemeUpdated);
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  }
});

function assertAllowedIpcSender(event: Electron.IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url ?? '';
  const allowedBackend = orchestrator?.getStatus().backendUrl ?? null;
  if (!isAllowedWindowNavigationUrl(senderUrl, splashFileUrl, allowedBackend)) {
    throw new Error('UNAUTHORIZED_IPC_SENDER: Yalnızca yetkili pencereden gelen IPC istekleri kabul edilir.');
  }
}

function assertAllowedBackendIpcSender(event: Electron.IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url ?? '';
  const allowedBackend = orchestrator?.getStatus().backendUrl ?? null;
  if (!isAllowedBackendOriginUrl(senderUrl, allowedBackend)) {
    throw new Error(
      'UNAUTHORIZED_IPC_SENDER: Bu işlem yalnızca aktif yerel uygulama oturumundan (127.0.0.1) kabul edilir.'
    );
  }
}

ipcMain.handle('desktop:get-status', (event, ...args: unknown[]): PublicRendererStatus => {
  assertAllowedIpcSender(event);
  if (args.length > 0) {
    throw new Error('INVALID_IPC_ARGUMENTS: desktop:get-status argüman kabul etmez.');
  }
  if (!orchestrator) {
    return {
      phase: 'starting',
      message: 'Başlatılıyor...',
      errorCode: null,
      canRetry: false,
    };
  }
  return toPublicRendererStatus(orchestrator.getStatus());
});

ipcMain.handle('desktop:retry-startup', async (event, ...args: unknown[]): Promise<PublicRendererStatus> => {
  assertAllowedIpcSender(event);
  if (args.length > 0) {
    throw new Error('INVALID_IPC_ARGUMENTS: desktop:retry-startup argüman kabul etmez.');
  }
  if (!orchestrator) {
    throw new Error('ORCHESTRATOR_NOT_INITIALIZED');
  }
  const current = orchestrator.getStatus();
  if (current.phase !== 'error' || !current.canRetry) {
    return toPublicRendererStatus(current);
  }
  try {
    return toPublicRendererStatus(await orchestrator.start());
  } catch {
    return toPublicRendererStatus(orchestrator.getStatus());
  }
});

ipcMain.handle(
  'desktop:verify-offline-update',
  async (event, ...args: unknown[]): Promise<OfflineUpdateIpcReport> => {
    assertAllowedBackendIpcSender(event);
    if (args.length > 0) {
      throw new Error('INVALID_IPC_ARGUMENTS: desktop:verify-offline-update argüman kabul etmez.');
    }

    const currentVersion = app.getVersion();
    const cancelReport = (): OfflineUpdateIpcReport => ({
      canceled: true,
      ok: false,
      reasonCode: 'CANCELED',
      message: 'Çevrimdışı güncelleme doğrulaması iptal edildi.',
      targetVersion: null,
      currentVersion,
      artifactName: null,
      sha256: null,
      sizeBytes: null,
      downgradeBlocked: false,
      warnings: [],
    });

    const openFile = (options: Electron.OpenDialogOptions) =>
      mainWindow && !mainWindow.isDestroyed()
        ? dialog.showOpenDialog(mainWindow, options)
        : dialog.showOpenDialog(options);

    const manifestPick = await openFile({
      title: '1/3 — Sürüm Manifest Dosyasını Seçin (.json)',
      properties: ['openFile'],
      filters: [{ name: 'Sürüm Manifesti (JSON)', extensions: ['json'] }],
    });
    if (manifestPick.canceled || manifestPick.filePaths.length === 0) {
      return cancelReport();
    }

    const sigPick = await openFile({
      title: '2/3 — Sürüm İmza Dosyasını Seçin (.sig)',
      properties: ['openFile'],
      filters: [{ name: 'Sürüm İmzası', extensions: ['sig', 'agrolims-sig', 'json'] }],
    });
    if (sigPick.canceled || sigPick.filePaths.length === 0) {
      return cancelReport();
    }

    const artifactPick = await openFile({
      title: '3/3 — Güncelleme Paketini Seçin (.dmg / arşiv)',
      properties: ['openFile'],
      filters: [
        { name: 'Güncelleme Paketi', extensions: ['dmg', 'zip', 'gz', 'tgz', 'pkg'] },
        { name: 'Tüm Dosyalar', extensions: ['*'] },
      ],
    });
    if (artifactPick.canceled || artifactPick.filePaths.length === 0) {
      return cancelReport();
    }

    const manifestPath = manifestPick.filePaths[0]!;
    const sigPath = sigPick.filePaths[0]!;
    const artifactPath = artifactPick.filePaths[0]!;

    const verification = await verifyOfflineUpdateBundle({
      manifestPath,
      sigPath,
      artifactPath,
      currentVersion,
      currentMigration: orchestrator?.getCurrentMigrationNumber() ?? null,
    });

    return toOfflineUpdateIpcReport(verification, artifactPath);
  }
);

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });

  const paths = resolveDesktopPaths({
    userDataRoot: app.getPath('userData'),
    resourcesRoot: resolveResourcesRoot(),
  });

  orchestrator = new DesktopOrchestrator(paths, createElectronSecretProtector());
  mainWindow = createMainWindow();

  orchestrator.on('status', (snapshot: DesktopStatusSnapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:status-changed', toPublicRendererStatus(snapshot));
      if (snapshot.phase === 'ready' && snapshot.backendUrl) {
        void mainWindow.loadURL(snapshot.backendUrl);
      } else if (snapshot.phase === 'error') {
        const currentUrl = mainWindow.webContents.getURL();
        if (currentUrl !== splashFileUrl) {
          void mainWindow.loadFile(splashHtmlPath);
        }
      }
    }
  });

  await mainWindow.loadFile(splashHtmlPath);

  try {
    const readyStatus = await orchestrator.start();
    if (process.env.AGRO_LIMS_SMOKE_OUT_FILE) {
      await fs.writeFile(
        process.env.AGRO_LIMS_SMOKE_OUT_FILE,
        JSON.stringify({
          status: readyStatus,
          userDataRoot: paths.userDataRoot,
          resourcesRoot: paths.resourcesRoot,
          pid: process.pid,
        }),
        'utf8'
      );
    }
  } catch (err) {
    if (process.env.AGRO_LIMS_SMOKE_OUT_FILE) {
      await fs.writeFile(
        process.env.AGRO_LIMS_SMOKE_OUT_FILE,
        JSON.stringify({
          status: orchestrator.getStatus(),
          error: err instanceof Error ? err.message : String(err),
        }),
        'utf8'
      );
    }
  }
});

app.on('before-quit', (event) => {
  if (quittingCompleting || !orchestrator) {
    return;
  }
  event.preventDefault();
  quittingCompleting = true;
  void orchestrator.shutdown().finally(() => {
    app.exit(0);
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

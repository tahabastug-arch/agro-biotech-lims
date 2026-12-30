const { contextBridge, ipcRenderer } = require('electron');

// Strictly allowlisted status, retry, and offline update verifier IPC bridge.
// Never exposes Node.js primitives, raw filesystem paths, or arbitrary command execution.
contextBridge.exposeInMainWorld('agroDesktop', Object.freeze({
  platform: process.platform,
  getStatus: () => ipcRenderer.invoke('desktop:get-status'),
  retryStartup: () => ipcRenderer.invoke('desktop:retry-startup'),
  onStatusChanged: (callback) => {
    if (typeof callback !== 'function') return () => undefined;
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('desktop:status-changed', listener);
    return () => ipcRenderer.removeListener('desktop:status-changed', listener);
  },
  verifyOfflineUpdate: () => ipcRenderer.invoke('desktop:verify-offline-update'),
}));

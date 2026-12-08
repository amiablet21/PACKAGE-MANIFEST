const { contextBridge, ipcRenderer } = require('electron')

// Bridge exposed to the sandboxed renderer (contextIsolation: true,
// nodeIntegration: false). Only the explicitly listed functions are reachable
// from the React app — nothing else from Node/Electron leaks through.
contextBridge.exposeInMainWorld('electronAPI', {
  // Launches the Labelwright ("Label Printer") desktop app. Resolves to
  // { ok: true, path } on success, or { ok: false, error } if it can't be found.
  launchLabelPrinter: () => ipcRenderer.invoke('launch-label-printer'),

  // Opens an external URL (http/https) in the user's default browser.
  // Resolves to { ok: true } or { ok: false, error }.
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // In-app updates from the latest GitHub release.
  // checkForUpdate() -> { ok, current, latest, available, canInstall, name, notes, url } or { ok: false, error }
  checkForUpdate: () => ipcRenderer.invoke('update-check'),
  // installUpdate() downloads, swaps the app in and restarts. Progress arrives
  // through onUpdateProgress({ stage: 'downloading', percent } | { stage: 'installing' }).
  installUpdate: () => ipcRenderer.invoke('update-install'),
  onUpdateProgress: (cb) => {
    const handler = (_e, msg) => cb(msg)
    ipcRenderer.on('update-progress', handler)
    return () => ipcRenderer.removeListener('update-progress', handler)
  },
})

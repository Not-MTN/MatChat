/*
 * Preload — the whole renderer bridge. Nothing else crosses the wall: the
 * page (the MatChat web app) sees version info, the update trigger, and
 * download progress events. No node, no remote, no arbitrary IPC.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("matchatDesktop", {
  version: () => ipcRenderer.invoke("app-version"),
  checkForUpdates: () => ipcRenderer.invoke("check-updates"),
  onDownloadProgress: (cb) => ipcRenderer.on("download-progress", (_e, d) => cb(d)),
  onDownloadDone: (cb) => ipcRenderer.on("download-done", (_e, d) => cb(d)),
  onDeepLink: (cb) => ipcRenderer.on("deep-link", (_e, link) => cb(link)),
});

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("spike", {
  info: () => ipcRenderer.invoke("spike:info"),
  copyImage: () => ipcRenderer.invoke("spike:copy-image"),
  copyText: () => ipcRenderer.invoke("spike:copy-text"),
  copyValue: (text) => ipcRenderer.invoke("spike:copy-value", text),
  assetUrl: (name) => ipcRenderer.invoke("spike:asset-url", name),
  toggleTop: () => ipcRenderer.invoke("spike:toggle-top"),
  helperTrusted: () => ipcRenderer.invoke("spike:helper-trusted"),
  setFocusable: (focusable) => ipcRenderer.invoke("spike:set-focusable", focusable),
  pasteCurrent: (delayMs = 0) => ipcRenderer.invoke("spike:paste-current", delayMs),
  pasteDirect: (delayMs = 0) => ipcRenderer.invoke("spike:paste-direct", delayMs),
  helperPaste: () => ipcRenderer.invoke("spike:helper-paste"),
  helperInfo: () => ipcRenderer.invoke("spike:helper-info"),
  captureForeground: () => ipcRenderer.invoke("spike:capture-foreground"),
  restorePaste: () => ipcRenderer.invoke("spike:restore-paste"),
  targetInfo: () => ipcRenderer.invoke("spike:target-info"),
  onHelperStatus: (callback) => ipcRenderer.on("spike:helper-status", (_event, data) => callback(data)),
  drag: (fileName) => ipcRenderer.send("spike:drag", fileName),
});

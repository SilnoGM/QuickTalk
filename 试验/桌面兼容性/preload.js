const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("spike", {
  info: () => ipcRenderer.invoke("spike:info"),
  copyImage: () => ipcRenderer.invoke("spike:copy-image"),
  copyText: () => ipcRenderer.invoke("spike:copy-text"),
  copyValue: (text) => ipcRenderer.invoke("spike:copy-value", text),
  toggleTop: () => ipcRenderer.invoke("spike:toggle-top"),
  drag: (fileName) => ipcRenderer.send("spike:drag", fileName),
});

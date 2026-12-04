import { contextBridge, ipcRenderer } from 'electron';
import type { QuickTalkApi } from '../shared/types.js';

const api: QuickTalkApi = {
  getSession: () => ipcRenderer.invoke('session:get'),
  login: (input) => ipcRenderer.invoke('auth:login', input),
  changePassword: (input) => ipcRenderer.invoke('auth:change-password', input),
  logout: () => ipcRenderer.invoke('auth:logout'),
  listFiles: (path) => ipcRenderer.invoke('files:list', path),
  getThumbnail: (fileId, version) => ipcRenderer.invoke('files:thumb', fileId, version),
  uploadFile: (directory) => ipcRenderer.invoke('files:upload', directory),
  getPreview: (fileId, version) => ipcRenderer.invoke('files:preview', fileId, version),
  copyImage: (fileId) => ipcRenderer.invoke('files:copy-image', fileId),
  takeImage: (fileId) => ipcRenderer.invoke('files:take-image', fileId),
  getPasteTarget: () => ipcRenderer.invoke('paste:target'),
  deleteFile: (fileId) => ipcRenderer.invoke('files:delete', fileId)
};

contextBridge.exposeInMainWorld('quicktalk', api);

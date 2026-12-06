import { contextBridge, ipcRenderer } from 'electron';
import type { QuickTalkApi } from '../shared/types.js';

const api: QuickTalkApi = {
  getSession: () => ipcRenderer.invoke('session:get'),
  login: (input) => ipcRenderer.invoke('auth:login', input),
  changePassword: (input) => ipcRenderer.invoke('auth:change-password', input),
  logout: () => ipcRenderer.invoke('auth:logout'),
  listFiles: (path, query) => ipcRenderer.invoke('files:list', path, query),
  getThumbnail: (fileId, version) => ipcRenderer.invoke('files:thumb', fileId, version),
  uploadFile: (directory) => ipcRenderer.invoke('files:upload', directory),
  getPreview: (fileId, version) => ipcRenderer.invoke('files:preview', fileId, version),
  copyImage: (fileId) => ipcRenderer.invoke('files:copy-image', fileId),
  takeImage: (fileId) => ipcRenderer.invoke('files:take-image', fileId),
  getPasteTarget: () => ipcRenderer.invoke('paste:target'),
  togglePanel: () => ipcRenderer.invoke('panel:toggle'),
  ballDragStart: (offset) => ipcRenderer.invoke('ball:drag-start', offset),
  ballDragMove: (point) => ipcRenderer.invoke('ball:drag-move', point),
  ballDragEnd: () => ipcRenderer.invoke('ball:drag-end'),
  getPreferences: () => ipcRenderer.invoke('prefs:get'),
  setLaunchAtLogin: (enabled) => ipcRenderer.invoke('prefs:launch-at-login', enabled),
  listPhrases: (input) => ipcRenderer.invoke('phrases:list', input),
  listPhraseFolders: () => ipcRenderer.invoke('phrases:folders'),
  createPhraseFolder: (name) => ipcRenderer.invoke('phrases:create-folder', name),
  createPhrase: (input) => ipcRenderer.invoke('phrases:create', input),
  updatePhrase: (id, input) => ipcRenderer.invoke('phrases:update', id, input),
  deletePhrase: (id) => ipcRenderer.invoke('phrases:delete', id),
  usePhrase: (id) => ipcRenderer.invoke('phrases:use', id),
  copyText: (text) => ipcRenderer.invoke('clipboard:copy-text', text),
  takeText: (text) => ipcRenderer.invoke('clipboard:take-text', text),
  deleteFile: (fileId) => ipcRenderer.invoke('files:delete', fileId),
  updateFile: (fileId, input) => ipcRenderer.invoke('files:update', fileId, input),
  listFolders: (path) => ipcRenderer.invoke('files:folders', path),
  createFolder: (path, name) => ipcRenderer.invoke('folders:create', path, name),
  renameFolder: (path, name) => ipcRenderer.invoke('folders:rename', path, name),
  deleteFolder: (path) => ipcRenderer.invoke('folders:delete', path)
};

contextBridge.exposeInMainWorld('quicktalk', api);

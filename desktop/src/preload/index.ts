import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  PhraseUploadProgress,
  QuickTalkApi,
  UpdateState,
  UploadProgress
} from '../shared/types.js';

// 拖拽上传时 File.path 已被 Electron 45 移除，只能在预加载脚本里用 webUtils 取真实路径。
// 这里先捕获 drop 的路径，渲染层随后调用 uploadDropped 时再交给主进程。
let droppedPaths: string[] = [];
let droppedAt = 0;
window.addEventListener(
  'drop',
  (event) => {
    const files = Array.from(event.dataTransfer?.files ?? []);
    droppedPaths = files
      .map((file) => {
        try {
          return webUtils.getPathForFile(file);
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    droppedAt = Date.now();
  },
  true
);

const api: QuickTalkApi = {
  getSetupState: () => ipcRenderer.invoke('setup:get-state'),
  runHostsSetup: (input) => ipcRenderer.invoke('setup:run-hosts', input),
  testGateway: (address, port) => ipcRenderer.invoke('setup:test-gateway', address, port),
  diagnoseNetwork: (input) => ipcRenderer.invoke('setup:diagnose', input),
  saveGateway: (address, port, ip) => ipcRenderer.invoke('setup:save-gateway', address, port, ip),
  completeSetup: () => ipcRenderer.invoke('setup:complete'),
  getAccessibilityStatus: () => ipcRenderer.invoke('setup:accessibility-status'),
  requestAccessibility: () => ipcRenderer.invoke('setup:accessibility-request'),
  openAccessibilitySettings: () => ipcRenderer.invoke('setup:open-accessibility-settings'),
  relaunchApp: () => ipcRenderer.invoke('setup:relaunch'),
  getSession: () => ipcRenderer.invoke('session:get'),
  login: (input) => ipcRenderer.invoke('auth:login', input),
  changePassword: (input) => ipcRenderer.invoke('auth:change-password', input),
  logout: () => ipcRenderer.invoke('auth:logout'),
  listFiles: (path, query, recursive) => ipcRenderer.invoke('files:list', path, query, recursive),
  getFileUsage: () => ipcRenderer.invoke('files:usage'),
  getThumbnail: (fileId, version) => ipcRenderer.invoke('files:thumb', fileId, version),
  uploadFile: (directory) => ipcRenderer.invoke('files:upload', directory),
  uploadBatch: (directory) => ipcRenderer.invoke('files:upload-batch', directory),
  uploadDropped: (directory) => {
    const paths = Date.now() - droppedAt < 15_000 ? droppedPaths : [];
    droppedPaths = [];
    droppedAt = 0;
    if (paths.length === 0) {
      return Promise.resolve({
        ok: false as const,
        error: { code: 'NO_DROPPED_FILES', message: '没有读取到拖入的文件' }
      });
    }
    return ipcRenderer.invoke('files:upload-dropped', directory, paths);
  },
  retryUpload: (batchId) => ipcRenderer.invoke('files:upload-retry', batchId),
  cancelUpload: (batchId) => ipcRenderer.invoke('files:upload-cancel', batchId),
  onUploadProgress: (listener) => {
    const handler = (_event: unknown, progress: UploadProgress) => listener(progress);
    ipcRenderer.on('files:upload-progress', handler);
    return () => ipcRenderer.removeListener('files:upload-progress', handler);
  },
  getPreview: (fileId, version) => ipcRenderer.invoke('files:preview', fileId, version),
  copyImage: (fileId) => ipcRenderer.invoke('files:copy-image', fileId),
  takeImage: (fileId) => ipcRenderer.invoke('files:take-image', fileId),
  dragFile: (input) => ipcRenderer.invoke('files:drag', input),
  prepareDrag: (input) => ipcRenderer.invoke('files:drag-prepare', input),
  getPasteTarget: () => ipcRenderer.invoke('paste:target'),
  togglePanel: () => ipcRenderer.invoke('panel:toggle'),
  getPanelPinned: () => ipcRenderer.invoke('panel:pin-get'),
  setPanelPinned: (pinned) => ipcRenderer.invoke('panel:pin-set', pinned),
  onOpenGuide: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('onboarding:open', handler);
    return () => ipcRenderer.removeListener('onboarding:open', handler);
  },
  consumeGuide: () => ipcRenderer.invoke('guide:consume'),
  windowDragStart: () => ipcRenderer.invoke('window:drag-start'),
  windowDragEnd: () => ipcRenderer.invoke('window:drag-end'),
  openFilesWindow: () => ipcRenderer.invoke('window:open-files'),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  ballDragStart: (offset) => ipcRenderer.invoke('ball:drag-start', offset),
  ballDragMove: (point) => ipcRenderer.invoke('ball:drag-move', point),
  ballDragEnd: () => ipcRenderer.invoke('ball:drag-end'),
  getPreferences: () => ipcRenderer.invoke('prefs:get'),
  setLaunchAtLogin: (enabled) => ipcRenderer.invoke('prefs:launch-at-login', enabled),
  setPreference: (key, value) => ipcRenderer.invoke('prefs:set', key, value),
  listPhrases: (input) => ipcRenderer.invoke('phrases:list', input),
  listPhraseFolders: () => ipcRenderer.invoke('phrases:folders'),
  createPhraseFolder: (name, parentId) =>
    ipcRenderer.invoke('phrases:create-folder', name, parentId ?? null),
  createPhrase: (input) => ipcRenderer.invoke('phrases:create', input),
  updatePhrase: (id, input) => ipcRenderer.invoke('phrases:update', id, input),
  deletePhrase: (id) => ipcRenderer.invoke('phrases:delete', id),
  usePhrase: (id) => ipcRenderer.invoke('phrases:use', id),
  uploadPhraseImage: (hint) => ipcRenderer.invoke('phrases:upload-image', hint),
  onPhraseUploadProgress: (listener) => {
    const handler = (_event: unknown, progress: PhraseUploadProgress) => listener(progress);
    ipcRenderer.on('phrases:upload-progress', handler);
    return () => ipcRenderer.removeListener('phrases:upload-progress', handler);
  },
  takePhraseBlocks: (blocks) => ipcRenderer.invoke('phrases:take-blocks', blocks),
  copyText: (text) => ipcRenderer.invoke('clipboard:copy-text', text),
  takeText: (text) => ipcRenderer.invoke('clipboard:take-text', text),
  deleteFile: (fileId) => ipcRenderer.invoke('files:delete', fileId),
  updateFile: (fileId, input) => ipcRenderer.invoke('files:update', fileId, input),
  listFolders: (path) => ipcRenderer.invoke('files:folders', path),
  createFolder: (path, name) => ipcRenderer.invoke('folders:create', path, name),
  renameFolder: (path, name) => ipcRenderer.invoke('folders:rename', path, name),
  deleteFolder: (path) => ipcRenderer.invoke('folders:delete', path),
  getUpdateState: () => ipcRenderer.invoke('update:get-state'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateState: (listener) => {
    const handler = (_event: unknown, state: UpdateState) => listener(state);
    ipcRenderer.on('update:state', handler);
    return () => ipcRenderer.removeListener('update:state', handler);
  }
};

contextBridge.exposeInMainWorld('quicktalk', api);

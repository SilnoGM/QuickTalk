import path from 'node:path';
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from 'electron';
import { registerIpcHandlers, restoreSession } from './api.js';
import { captureForeground } from './paste.js';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

function createWindow() {
  const window = new BrowserWindow({
    width: 480,
    height: 640,
    useContentSize: true,
    resizable: false,
    show: false,
    title: 'QuickTalk-千树聊单助手',
    backgroundColor: '#EEF2F7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow = window;
  window.once('ready-to-show', () => window.show());
  let captureTimer: NodeJS.Timeout | null = null;
  window.on('blur', () => {
    if (captureTimer) clearTimeout(captureTimer);
    captureTimer = setTimeout(() => {
      if (!window.isFocused()) void captureForeground();
    }, 250);
  });
  window.on('focus', () => {
    if (captureTimer) {
      clearTimeout(captureTimer);
      captureTimer = null;
    }
  });
  window.on('closed', () => {
    if (captureTimer) clearTimeout(captureTimer);
  });
  window.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return window;
}

function trayPath() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(app.getAppPath(), 'resources', 'tray');
  return process.platform === 'win32'
    ? path.join(base, '托盘-Windows.ico')
    : path.join(base, 'trayTemplate.png');
}

async function showWindow(captureTarget = false) {
  // 必须先记录目标，再显示/聚焦面板；顺序反了会把 QuickTalk 记成目标。
  if (captureTarget) await captureForeground();
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (!mainWindow) return;
  mainWindow.show();
  mainWindow.focus();
  if (process.platform === 'darwin') app.focus({ steal: true });
}

async function toggleWindow() {
  if (mainWindow?.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
    return;
  }
  await showWindow(true);
}

function createTray() {
  const image = nativeImage.createFromPath(trayPath());
  if (image.isEmpty()) return;
  if (process.platform === 'darwin') image.setTemplateImage(true);
  tray = new Tray(image);
  tray.setToolTip('QuickTalk-千树聊单助手');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开面板', click: () => void showWindow(false) },
      { type: 'separator' },
      {
        label: '退出 QuickTalk',
        click: () => {
          quitting = true;
          app.quit();
        }
      }
    ])
  );
  tray.on('click', () => void showWindow(false));
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.qianshu.quicktalk');
  await restoreSession();
  registerIpcHandlers();
  createWindow();
  createTray();

  const registered = globalShortcut.register('Alt+Space', () => void toggleWindow());
  if (!registered) {
    console.error('globalShortcut Alt+Space registration failed');
  }

  app.on('activate', () => void showWindow(false));
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  tray?.destroy();
  tray = null;
});

app.on('second-instance', () => {
  void showWindow(false);
});

app.on('window-all-closed', () => {
  // 关闭窗口只隐藏；没有托盘时避免变成无入口后台进程。
  if (!tray && process.platform !== 'darwin') app.quit();
});

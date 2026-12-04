import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { registerIpcHandlers, restoreSession } from './api.js';
import { captureForeground } from './paste.js';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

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
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return window;
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.qianshu.quicktalk');
  await restoreSession();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  const [window] = BrowserWindow.getAllWindows();
  if (window) {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

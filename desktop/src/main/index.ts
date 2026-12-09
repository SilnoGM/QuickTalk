import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  screen,
  Tray,
  type MenuItemConstructorOptions
} from 'electron';
import { ensureDeviceId, registerIpcHandlers, restoreSession } from './api.js';
import { getGatewayUrl, loadGatewayConfig } from './gatewayConfig.js';
import { registerSetupIpc } from './setup.js';
import { startDragCache, stopDragCache } from './dragCache.js';
import {
  captureForeground,
  isCaptureSuppressed,
  startPasteTargetWatcher,
  stopPasteTargetWatcher
} from './paste.js';
import {
  checkForUpdates,
  getUpdateState,
  initUpdater,
  installUpdate,
  registerUpdateIpc,
  scheduleAutoUpdateCheck
} from './updater.js';
import {
  getPreferences,
  loadPreferences,
  updatePreferences,
  type LocalPreferences
} from './preferences.js';
import type { AppPreferences, PreferenceKey, UpdateState } from '../shared/types.js';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// 视频预览协议必须在 app ready 之前声明为特权协议，渲染层才能把它当作媒体源加载。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'qtmedia',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
]);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let ballWindow: BrowserWindow | null = null;
let quitting = false;
let ballDragOffset: { offsetX: number; offsetY: number } | null = null;
let windowDragOffset: { x: number; y: number } | null = null;
let windowDragTimer: NodeJS.Timeout | null = null;
let lastMainFocusAt = 0;
let ballPressedAt = 0;
let panelPinned = false;
let guidePending = false;
const ballSize = 64;

function stopWindowDrag() {
  if (windowDragTimer) {
    clearInterval(windowDragTimer);
    windowDragTimer = null;
  }
  windowDragOffset = null;
}

function startWindowDrag() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  stopWindowDrag();
  const cursor = screen.getCursorScreenPoint();
  const bounds = mainWindow.getBounds();
  windowDragOffset = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
  windowDragTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || !windowDragOffset) {
      stopWindowDrag();
      return;
    }
    const point = screen.getCursorScreenPoint();
    mainWindow.setPosition(
      Math.round(point.x - windowDragOffset.x),
      Math.round(point.y - windowDragOffset.y)
    );
  }, 16);
}

function createWindow() {
  const window = new BrowserWindow({
    width: 480,
    height: 720,
    minWidth: 480,
    maxWidth: 480,
    minHeight: 720,
    maxHeight: 720,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: process.platform !== 'darwin',
    frame: false,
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
  if (panelPinned) window.setAlwaysOnTop(true, 'floating');
  window.setResizable(false);
  window.setMaximizable(false);
  window.setFullScreenable(false);
  if (process.platform === 'darwin') window.setMovable(false);
  window.once('ready-to-show', () => {
    positionMainWindow();
    window.show();
  });
  let closeTimer: NodeJS.Timeout | null = null;
  let captureRetryTimer: NodeJS.Timeout | null = null;
  window.on('blur', () => {
    if (closeTimer) clearTimeout(closeTimer);
    // 失焦瞬间先记录一次，避免 250ms 防抖窗口内点话术仍落到旧窗口；
    // 目标应用激活可能略晚于 blur，150ms 后再补捕一次兜底。
    // captureForeground 会过滤掉自己，补捕失败时保留旧目标，不会误覆盖。
    void captureForeground();
    if (captureRetryTimer) clearTimeout(captureRetryTimer);
    captureRetryTimer = setTimeout(() => {
      captureRetryTimer = null;
      void captureForeground();
    }, 150);
    closeTimer = setTimeout(() => {
      if (window.isFocused()) return;
      if (getPreferences().clickOutsideClose && !panelPinned && !isCaptureSuppressed() && !quitting) {
        window.hide();
      }
    }, 250);
  });
  window.on('focus', () => {
    lastMainFocusAt = Date.now();
    // 只取消“点外面自动关闭”，不取消目标捕获：捕获已带自身 PID 过滤。
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  });
  window.on('closed', () => {
    if (closeTimer) clearTimeout(closeTimer);
    if (captureRetryTimer) clearTimeout(captureRetryTimer);
    stopWindowDrag();
  });
  window.on('hide', stopWindowDrag);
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

async function loadBallPosition() {
  const area = screen.getPrimaryDisplay().workArea;
  const fallback = {
    x: area.x + area.width - ballSize - 24,
    y: area.y + Math.round((area.height - ballSize) / 2)
  };
  try {
    const value = JSON.parse(
      await fs.readFile(path.join(app.getPath('userData'), 'ball-position.json'), 'utf8')
    ) as { x?: number; y?: number };
    if (typeof value.x === 'number' && typeof value.y === 'number') {
      return {
        x: Math.max(area.x, Math.min(value.x, area.x + area.width - ballSize)),
        y: Math.max(area.y, Math.min(value.y, area.y + area.height - ballSize))
      };
    }
  } catch {
    // 首次启动使用默认位置
  }
  return fallback;
}

async function saveBallPosition(position: { x: number; y: number }) {
  await fs
    .writeFile(
      path.join(app.getPath('userData'), 'ball-position.json'),
      JSON.stringify(position),
      'utf8'
    )
    .catch(() => undefined);
}

function clampBallPosition(x: number, y: number) {
  const display = screen.getDisplayMatching({ x, y, width: ballSize, height: ballSize });
  const area = display.workArea;
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - ballSize)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - ballSize))
  };
}

async function createBallWindow() {
  if (ballWindow) return;
  const position = await loadBallPosition();
  ballWindow = new BrowserWindow({
    width: ballSize,
    height: ballSize,
    x: position.x,
    y: position.y,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  ballWindow.setAlwaysOnTop(true, 'floating');
  ballWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  ballWindow.on('closed', () => {
    ballWindow = null;
  });
  ballWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (process.env.ELECTRON_RENDERER_URL) {
    void ballWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}?mode=ball`);
  } else {
    void ballWindow.loadFile(path.join(__dirname, '../renderer/index.html'), {
      query: { mode: 'ball' }
    });
  }
  ballWindow.once('ready-to-show', () => ballWindow?.showInactive());
  if (mainWindow && !mainWindow.isDestroyed()) positionMainWindow();
}

function trayPath() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(app.getAppPath(), 'resources', 'tray');
  return process.platform === 'win32'
    ? path.join(base, '托盘-Windows.ico')
    : path.join(base, 'trayTemplate.png');
}

function positionMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const display =
    ballWindow && !ballWindow.isDestroyed()
      ? screen.getDisplayMatching(ballWindow.getBounds())
      : screen.getPrimaryDisplay();
  const area = display.workArea;
  const bounds = mainWindow.getBounds();
  const margin = 24;
  const ballBounds = ballWindow && !ballWindow.isDestroyed() ? ballWindow.getBounds() : null;
  // 悬浮球常驻右侧时，面板右边缘停在球左侧 12px，避免球压住页面。
  const preferredRight = ballBounds ? ballBounds.x - 12 : area.x + area.width - margin;
  let x = preferredRight - bounds.width;
  if (x < area.x) x = area.x + area.width - bounds.width - margin;
  mainWindow.setPosition(
    Math.max(area.x, x),
    Math.max(area.y, area.y + Math.round((area.height - bounds.height) / 2))
  );
}

async function showWindow(captureTarget = false) {
  // 必须先记录目标，再显示/聚焦面板；顺序反了会把 QuickTalk 记成目标。
  if (captureTarget) await captureForeground();
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (!mainWindow) return;
  positionMainWindow();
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

async function openGuide() {
  guidePending = true;
  await showWindow(false);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const send = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('onboarding:open');
  };
  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', send);
  } else {
    send();
    guidePending = false;
  }
}

function trayMenuTemplate(): MenuItemConstructorOptions[] {
  const update = getUpdateState();
  const items: MenuItemConstructorOptions[] = [
    { label: '打开面板', click: () => void showWindow(false) },
    { label: '引导教程', click: () => void openGuide() },
    { type: 'separator' }
  ];
  if (update.status === 'downloaded') {
    items.push({
      label: `重启并安装 v${update.version ?? '新版本'}`,
      click: () => {
        installUpdate();
      }
    });
  } else if (update.status === 'downloading') {
    items.push({
      label: `正在下载更新${typeof update.percent === 'number' ? ` ${update.percent}%` : ''}…`,
      enabled: false
    });
  } else if (update.status === 'checking' || update.status === 'available') {
    items.push({ label: '正在检查更新…', enabled: false });
  } else {
    items.push({
      label: '检查更新',
      click: () => void checkForUpdates(true)
    });
  }
  items.push(
    { type: 'separator' },
    {
      label: '退出 QuickTalk',
      click: () => {
        quitting = true;
        app.quit();
      }
    }
  );
  return items;
}

let trayMenuSignature = '';

function refreshTrayMenu() {
  if (!tray) return;
  const update = getUpdateState();
  // download-progress 事件很密，只在状态、版本或整数百分比变化时重建菜单。
  const signature = `${update.status}:${update.version ?? ''}:${update.percent ?? ''}`;
  if (signature === trayMenuSignature) return;
  trayMenuSignature = signature;
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
  tray.setToolTip(
    update.status === 'downloaded'
      ? `QuickTalk-千树聊单助手 · 可更新到 v${update.version ?? '新版本'}`
      : 'QuickTalk-千树聊单助手'
  );
}

function broadcastUpdateState(state: UpdateState) {
  refreshTrayMenu();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('update:state', state);
  }
}

function createTray() {
  if (tray) return;
  const image = nativeImage.createFromPath(trayPath());
  if (image.isEmpty()) return;
  if (process.platform === 'darwin') image.setTemplateImage(true);
  tray = new Tray(image);
  // 新建托盘时强制重建一次菜单，避免沿用上一个托盘的签名而被跳过。
  trayMenuSignature = '';
  refreshTrayMenu();
  if (process.platform === 'win32') {
    // Windows 左键默认没有菜单，左键只弹出菜单，不直接显示面板。
    tray.on('click', () => tray?.popUpContextMenu());
  }
}

const preferenceKeys: PreferenceKey[] = [
  'showBall',
  'showTray',
  'autoPaste',
  'clickOutsideClose'
];

function preferenceView(): AppPreferences {
  return {
    ...getPreferences(),
    launchAtLogin: app.getLoginItemSettings().openAtLogin,
    version: app.getVersion()
  };
}

function applyPreference(key: PreferenceKey, value: boolean) {
  if (key === 'showBall') {
    if (value) {
      void createBallWindow();
    } else {
      ballWindow?.destroy();
      ballWindow = null;
    }
  }
  if (key === 'showTray') {
    if (value) createTray();
    else {
      tray?.destroy();
      tray = null;
    }
  }
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.qianshu.quicktalk');
  await loadPreferences();
  await loadGatewayConfig();
  // 先于网关配置初始化：向导保存地址后会在同一进程内直接登录，
  // 若等到 restoreSession 才生成，首次登录会带空 device_id。
  try {
    await ensureDeviceId();
  } catch (error) {
    // 不阻塞建窗；登录时会再次尝试并向前端返回错误。
    console.error('init device id failed', error);
  }
  if (getGatewayUrl()) await restoreSession();
  registerIpcHandlers();
  registerSetupIpc();
  // 面板隐藏时用户切换前台没有 blur 事件，靠定时轮询补齐目标。
  startPasteTargetWatcher();
  // 启动时清理上次中断留下的拖拽临时文件与过期缓存。
  startDragCache();
  createWindow();
  if (getPreferences().showBall) await createBallWindow();
  if (getPreferences().showTray) createTray();

  initUpdater(broadcastUpdateState, () => {
    quitting = true;
  });
  registerUpdateIpc();
  scheduleAutoUpdateCheck();

  ipcMain.handle('prefs:set', async (_event, key: PreferenceKey, value: boolean) => {
    if (!preferenceKeys.includes(key) || typeof value !== 'boolean') {
      return { ok: false, error: { code: 'INVALID_PREFERENCE', message: '设置项不合法' } };
    }
    const patch = { [key]: value } as Partial<LocalPreferences>;
    const next = await updatePreferences(patch);
    applyPreference(key, next[key]);
    return { ok: true, data: preferenceView() };
  });

  ipcMain.handle('window:drag-start', async () => {
    startWindowDrag();
    return { ok: true, data: true as const };
  });

  ipcMain.handle('window:drag-end', async () => {
    stopWindowDrag();
    return { ok: true, data: true as const };
  });

  ipcMain.handle('panel:toggle', async () => {
    if (mainWindow?.isVisible() && mainWindow.isFocused()) {
      // 点击悬浮球时 macOS 会先激活应用并聚焦主面板；若聚焦发生在本次按下前后，
      // 说明用户是想把后台面板带到前台，不能误判成“已打开，再点关闭”。
      const raisedByThisClick =
        lastMainFocusAt > 0 &&
        ballPressedAt > 0 &&
        Math.abs(lastMainFocusAt - ballPressedAt) < 400;
      ballPressedAt = 0;
      if (raisedByThisClick) {
        positionMainWindow();
        return { visible: true };
      }
      mainWindow.hide();
      return { visible: false };
    }
    await showWindow(true);
    ballPressedAt = 0;
    return { visible: true };
  });

  ipcMain.handle('panel:pin-get', async () => {
    return { ok: true, data: { pinned: panelPinned } };
  });
  ipcMain.handle('panel:pin-set', async (_event, pinned: boolean) => {
    if (typeof pinned !== 'boolean') {
      return { ok: false, error: { code: 'INVALID_PIN', message: '钉住状态不合法' } };
    }
    panelPinned = pinned;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (panelPinned) mainWindow.setAlwaysOnTop(true, 'floating');
      else mainWindow.setAlwaysOnTop(false);
    }
    return { ok: true, data: { pinned: panelPinned } };
  });

  ipcMain.handle('guide:consume', async () => {
    const pending = guidePending;
    guidePending = false;
    return { ok: true, data: { pending } };
  });

  ipcMain.handle('ball:drag-start', (_event, offset: { offsetX: number; offsetY: number }) => {
    ballPressedAt = Date.now();
    ballDragOffset = offset;
    return true;
  });

  ipcMain.handle('ball:drag-move', (_event, point: { screenX: number; screenY: number }) => {
    if (!ballWindow || !ballDragOffset) return true;
    ballWindow.setPosition(
      Math.round(point.screenX - ballDragOffset.offsetX),
      Math.round(point.screenY - ballDragOffset.offsetY)
    );
    return true;
  });

  ipcMain.handle('ball:drag-end', async () => {
    ballDragOffset = null;
    if (!ballWindow) return { x: 0, y: 0 };
    const bounds = ballWindow.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const area = display.workArea;
    let x = bounds.x;
    if (Math.abs(bounds.x - area.x) < 32) x = area.x + 12;
    else if (Math.abs(bounds.x + ballSize - (area.x + area.width)) < 32) {
      x = area.x + area.width - ballSize - 12;
    }
    const y = Math.max(area.y + 12, Math.min(bounds.y, area.y + area.height - ballSize - 12));
    const clamped = clampBallPosition(x, y);
    ballWindow.setPosition(clamped.x, clamped.y);
    await saveBallPosition(clamped);
    return clamped;
  });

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
  stopWindowDrag();
  stopPasteTargetWatcher();
  stopDragCache();
  globalShortcut.unregisterAll();
  ballWindow?.destroy();
  ballWindow = null;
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

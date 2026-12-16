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
import { createWindowDragTracker } from './windowDrag.js';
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
let filesWindow: BrowserWindow | null = null;
let filesWindowCreating: Promise<BrowserWindow> | null = null;
let tray: Tray | null = null;
let ballWindow: BrowserWindow | null = null;
let quitting = false;
let ballDragOffset: { offsetX: number; offsetY: number } | null = null;
let windowDragTimer: NodeJS.Timeout | null = null;
let filesWindowSaveTimer: NodeJS.Timeout | null = null;
let lastMainFocusAt = 0;
let ballPressedAt = 0;
let panelPinned = false;
let guidePending = false;
const ballSize = 64;
const mainWindowSize = { width: 480, height: 720 };

function stopWindowDrag() {
  if (windowDragTimer) {
    clearInterval(windowDragTimer);
    windowDragTimer = null;
  }
}

function startWindowDrag(targetWindow: BrowserWindow | null) {
  if (!targetWindow || targetWindow.isDestroyed()) return;
  stopWindowDrag();
  const tracker = createWindowDragTracker(
    screen.getCursorScreenPoint(),
    targetWindow.getBounds()
  );
  windowDragTimer = setInterval(() => {
    if (!targetWindow || targetWindow.isDestroyed()) {
      stopWindowDrag();
      return;
    }
    const next = tracker.nextBounds(screen.getCursorScreenPoint());
    if (next) targetWindow.setBounds(next);
  }, 16);
}

function createWindow() {
  const window = new BrowserWindow({
    width: mainWindowSize.width,
    height: mainWindowSize.height,
    minWidth: mainWindowSize.width,
    maxWidth: mainWindowSize.width,
    minHeight: mainWindowSize.height,
    maxHeight: mainWindowSize.height,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: process.platform !== 'darwin',
    frame: false,
    // 主面板固定尺寸，不需要 Windows 无边框窗口向窗口外扩展的 resize 热区；
    // 关闭 thickFrame 可避免 insets 在非 100% 缩放下随窗口移动累积舍入误差。
    ...(process.platform === 'win32' ? { thickFrame: false } : {}),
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

const filesWindowDefault = { width: 1040, height: 700 };
const filesWindowMin = { width: 800, height: 560 };

type WindowBounds = { x: number; y: number; width: number; height: number };

function filesWindowBoundsPath() {
  return path.join(app.getPath('userData'), 'files-window.json');
}

function clampFilesWindowBounds(value: WindowBounds): WindowBounds {
  const display = screen.getDisplayMatching(value);
  const area = display.workArea;
  const width = Math.min(area.width, Math.max(filesWindowMin.width, Math.round(value.width)));
  const height = Math.min(area.height, Math.max(filesWindowMin.height, Math.round(value.height)));
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(Math.round(value.x), area.x + area.width - width)),
    y: Math.max(area.y, Math.min(Math.round(value.y), area.y + area.height - height))
  };
}

function defaultFilesWindowBounds(): WindowBounds {
  const display =
    mainWindow && !mainWindow.isDestroyed()
      ? screen.getDisplayMatching(mainWindow.getBounds())
      : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = Math.min(filesWindowDefault.width, area.width);
  const height = Math.min(filesWindowDefault.height, area.height);
  return {
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2)
  };
}

async function loadFilesWindowBounds(): Promise<WindowBounds | null> {
  try {
    const value = JSON.parse(await fs.readFile(filesWindowBoundsPath(), 'utf8')) as Partial<WindowBounds>;
    if (
      ![value.x, value.y, value.width, value.height].every(
        (number) => typeof number === 'number' && Number.isFinite(number)
      )
    ) {
      return null;
    }
    return clampFilesWindowBounds(value as WindowBounds);
  } catch {
    // 首次打开或文件损坏时使用居中位置
    return null;
  }
}

async function saveFilesWindowBounds(targetWindow: BrowserWindow) {
  if (targetWindow.isDestroyed() || targetWindow.isMinimized()) return;
  await fs
    .writeFile(filesWindowBoundsPath(), JSON.stringify(targetWindow.getNormalBounds()), 'utf8')
    .catch(() => undefined);
}

function scheduleSaveFilesWindowBounds(targetWindow: BrowserWindow) {
  if (filesWindowSaveTimer) clearTimeout(filesWindowSaveTimer);
  filesWindowSaveTimer = setTimeout(() => {
    filesWindowSaveTimer = null;
    void saveFilesWindowBounds(targetWindow);
  }, 300);
}

async function createFilesWindow() {
  if (filesWindow && !filesWindow.isDestroyed()) return filesWindow;
  const bounds = (await loadFilesWindowBounds()) ?? defaultFilesWindowBounds();
  const window = new BrowserWindow({
    ...bounds,
    minWidth: filesWindowMin.width,
    minHeight: filesWindowMin.height,
    resizable: true,
    maximizable: true,
    fullscreenable: false,
    movable: process.platform !== 'darwin',
    frame: false,
    thickFrame: true,
    show: false,
    title: '素材管理 - QuickTalk-千树聊单助手',
    backgroundColor: '#EEF2F7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  filesWindow = window;
  if (process.platform === 'darwin') window.setMovable(false);
  window.once('ready-to-show', () => {
    window.show();
    window.focus();
  });
  window.on('move', () => scheduleSaveFilesWindowBounds(window));
  window.on('resize', () => scheduleSaveFilesWindowBounds(window));
  window.on('close', () => {
    void saveFilesWindowBounds(window);
  });
  window.on('closed', () => {
    if (filesWindow === window) filesWindow = null;
    if (filesWindowSaveTimer) {
      clearTimeout(filesWindowSaveTimer);
      filesWindowSaveTimer = null;
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}?mode=files`);
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'), {
      query: { mode: 'files' }
    });
  }

  return window;
}

async function openFilesWindow() {
  if (filesWindow && !filesWindow.isDestroyed()) {
    if (filesWindow.isMinimized()) filesWindow.restore();
    filesWindow.show();
    filesWindow.focus();
    return filesWindow;
  }
  // 连点入口时只建一个窗口：bounds 读取是异步的，不能让两次调用同时进入创建流程。
  if (!filesWindowCreating) {
    filesWindowCreating = createFilesWindow().finally(() => {
      filesWindowCreating = null;
    });
  }
  return filesWindowCreating;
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
  const { width, height } = mainWindowSize;
  const margin = 24;
  const ballBounds = ballWindow && !ballWindow.isDestroyed() ? ballWindow.getBounds() : null;
  // 悬浮球常驻右侧时，面板右边缘停在球左侧 12px，避免球压住页面。
  const preferredRight = ballBounds ? ballBounds.x - 12 : area.x + area.width - margin;
  let x = preferredRight - width;
  if (x < area.x) x = area.x + area.width - width - margin;
  mainWindow.setBounds({
    x: Math.max(area.x, x),
    y: Math.max(area.y, area.y + Math.round((area.height - height) / 2)),
    width,
    height
  });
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

  ipcMain.handle('window:drag-start', async (event) => {
    startWindowDrag(BrowserWindow.fromWebContents(event.sender));
    return { ok: true, data: true as const };
  });

  ipcMain.handle('window:drag-end', async () => {
    stopWindowDrag();
    return { ok: true, data: true as const };
  });

  ipcMain.handle('window:open-files', async () => {
    try {
      await openFilesWindow();
      return { ok: true, data: { opened: true as const } };
    } catch {
      return {
        ok: false,
        error: { code: 'WINDOW_OPEN_FAILED', message: '素材管理窗口打开失败' }
      };
    }
  });

  ipcMain.handle('window:minimize', async (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
    return { ok: true, data: true as const };
  });

  ipcMain.handle('window:toggle-maximize', async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) {
      return { ok: false, error: { code: 'WINDOW_NOT_FOUND', message: '窗口不存在' } };
    }
    const maximized = !window.isMaximized();
    if (maximized) window.maximize();
    else window.unmaximize();
    return { ok: true, data: { maximized } };
  });

  ipcMain.handle('window:close', async (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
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
  if (filesWindowSaveTimer) {
    clearTimeout(filesWindowSaveTimer);
    filesWindowSaveTimer = null;
  }
  stopPasteTargetWatcher();
  stopDragCache();
  globalShortcut.unregisterAll();
  filesWindow?.destroy();
  filesWindow = null;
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

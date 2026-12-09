import { app, dialog, ipcMain, Notification } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { getGatewayUrl } from './gatewayConfig.js';
import type { ApiResult, UpdateState, UpdateStatus } from '../shared/types.js';

// 更新包与清单由管理员放到 NAS updates 目录，经同一网关地址的 /updates/ 提供；
// 不使用公网更新服务器，也不在客户端硬编码版本地址。
const AUTO_CHECK_DELAY_MS = 60_000;
const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

let state: UpdateState = {
  status: app.isPackaged ? 'idle' : 'disabled',
  currentVersion: app.getVersion(),
  ...(app.isPackaged ? {} : { message: '开发模式不检查更新' })
};
let notifyStateChange: (next: UpdateState) => void = () => undefined;
let beforeInstall: () => void = () => undefined;
let manualCheck = false;
// 托盘入口用系统弹窗反馈结果；设置页入口只更新行内状态，避免重复打断。
let manualDialog = false;
let pendingDownloadVersion: string | null = null;
let activeFeedUrl: string | null = null;
let activeNotification: Notification | null = null;

function ok<T>(data: T): ApiResult<T> {
  return { ok: true, data };
}

function fail(code: string, message: string): ApiResult<never> {
  return { ok: false, error: { code, message } };
}

function setState(patch: Partial<UpdateState> & { status: UpdateStatus }) {
  state = { ...state, ...patch };
  notifyStateChange(state);
}

export function getUpdateState(): UpdateState {
  return { ...state };
}

function applyFeed(): boolean {
  const gateway = getGatewayUrl();
  if (!gateway) return false;
  // electron-updater 按 URL 目录解析 latest*.yml，末尾斜杠不能省；
  // 去掉会把清单请求解析到站点根路径。
  const feedUrl = `${gateway}/updates/`;
  if (activeFeedUrl !== feedUrl) {
    autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl });
    activeFeedUrl = feedUrl;
  }
  return true;
}

// 更新清单的 releaseNotes 可能是字符串或 GitHub 风格数组；统一成纯文本，
// 去掉 Markdown 标记，设置页与弹窗直接展示。
function normalizeReleaseNotes(value: UpdateInfo['releaseNotes']): string | undefined {
  if (typeof value === 'string') {
    const text = value
      .replace(/^#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]*[-*][ \t]+/gm, '• ')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .trim();
    return text || undefined;
  }
  if (Array.isArray(value)) {
    const text = value
      .map((item) => (item.note ?? '').trim())
      .filter(Boolean)
      .join('\n');
    return text || undefined;
  }
  return undefined;
}

// 系统通知只放一行摘要，完整文案在设置页展示。
function releaseNotesSummary(notes: string | undefined): string | undefined {
  if (!notes) return undefined;
  const line = notes.replace(/\s+/g, ' ').trim();
  if (!line) return undefined;
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

function showDownloadedNotification(version: string, releaseNotes?: string) {
  if (!Notification.isSupported()) return;
  activeNotification?.close();
  const summary = releaseNotesSummary(releaseNotes);
  const notification = new Notification({
    title: 'QuickTalk 更新已就绪',
    body: summary
      ? `v${version} 已下载：${summary}\n点击重启并安装`
      : `v${version} 已下载，点击重启并安装`
  });
  activeNotification = notification;
  notification.on('click', () => {
    installUpdate();
  });
  notification.on('close', () => {
    if (activeNotification === notification) activeNotification = null;
  });
  notification.show();
}

async function showManualResult(title: string, message: string, detail?: string) {
  await dialog.showMessageBox({
    type: 'info',
    title,
    message,
    ...(detail ? { detail } : {})
  });
}

export async function checkForUpdates(
  manual = false,
  showDialog = manual
): Promise<ApiResult<UpdateState>> {
  if (!app.isPackaged) {
    return ok(getUpdateState());
  }
  if (!applyFeed()) {
    setState({ status: 'disabled', message: '尚未完成初始化' });
    return ok(getUpdateState());
  }
  if (
    state.status === 'checking' ||
    state.status === 'available' ||
    state.status === 'downloading'
  ) {
    return ok(getUpdateState());
  }
  if (state.status === 'downloaded') {
    if (manual && showDialog) {
      const notes = state.releaseNotes ? `\n\n更新内容：${state.releaseNotes}` : '';
      await showManualResult(
        '检查更新',
        '更新已下载',
        `v${state.version ?? ''} 已下载，重启 QuickTalk 后安装。${notes}`
      );
    }
    return ok(getUpdateState());
  }

  manualCheck = manual;
  manualDialog = manual && showDialog;
  setState({ status: 'checking', message: undefined, releaseNotes: undefined });
  try {
    await autoUpdater.checkForUpdates();
    return ok(getUpdateState());
  } catch (error) {
    manualCheck = false;
    manualDialog = false;
    const message = error instanceof Error ? error.message : '检查更新失败';
    setState({ status: 'error', message, releaseNotes: undefined });
    return fail('UPDATE_CHECK_FAILED', message);
  }
}

export function installUpdate(): ApiResult<{ installing: true }> {
  if (!app.isPackaged) {
    return fail('UPDATE_DISABLED', '开发模式不安装更新');
  }
  if (state.status !== 'downloaded') {
    return fail('UPDATE_NOT_READY', '更新尚未下载完成');
  }
  // 关闭窗口只会隐藏；安装前必须放行退出，否则 quitAndInstall 会被 close 拦截。
  beforeInstall();
  // 先让 IPC 响应返回，再退出安装，避免渲染层收到进程中断。
  setImmediate(() => autoUpdater.quitAndInstall(false, true));
  return ok({ installing: true as const });
}

export function registerUpdateIpc() {
  ipcMain.handle('update:get-state', async () => ok(getUpdateState()));
  ipcMain.handle('update:check', async () => checkForUpdates(true, false));
  ipcMain.handle('update:install', async () => installUpdate());
}

export function initUpdater(
  onStateChange: (next: UpdateState) => void,
  onBeforeInstall: () => void = () => undefined
) {
  notifyStateChange = onStateChange;
  beforeInstall = onBeforeInstall;
  if (!app.isPackaged) {
    notifyStateChange(getUpdateState());
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = console;
  if (process.platform === 'win32') {
    // Windows 安装包当前未做代码签名；内网 HTTPS 更新源下关闭发布者签名校验，
    // 否则 electron-updater 会因缺少签名直接拒绝更新。以后补签名证书再放开。
    (autoUpdater as typeof autoUpdater & { verifyUpdateCodeSignature: boolean }
    ).verifyUpdateCodeSignature = false;
  }

  autoUpdater.on('checking-for-update', () => {
    setState({ status: 'checking', message: undefined, releaseNotes: undefined });
  });
  autoUpdater.on('update-available', (info: UpdateInfo) => {
    pendingDownloadVersion = info.version;
    setState({
      status: 'available',
      version: info.version,
      percent: undefined,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes)
    });
  });
  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    pendingDownloadVersion = null;
    setState({
      status: 'up-to-date',
      version: info.version,
      percent: undefined,
      releaseNotes: undefined
    });
    if (manualCheck && manualDialog) {
      void showManualResult(
        '检查更新',
        '当前已是最新版本',
        `当前版本 v${app.getVersion()}`
      );
    }
    manualCheck = false;
    manualDialog = false;
  });
  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    setState({
      status: 'downloading',
      ...(pendingDownloadVersion ? { version: pendingDownloadVersion } : {}),
      percent: Math.round(progress.percent)
    });
  });
  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    manualCheck = false;
    manualDialog = false;
    const releaseNotes = normalizeReleaseNotes(info.releaseNotes);
    setState({
      status: 'downloaded',
      version: info.version,
      percent: 100,
      message: undefined,
      releaseNotes
    });
    showDownloadedNotification(info.version, releaseNotes);
  });
  autoUpdater.on('error', (error: Error) => {
    const message = error.message || '检查更新失败';
    setState({ status: 'error', message, releaseNotes: undefined });
    if (manualCheck && manualDialog) {
      void dialog.showMessageBox({
        type: 'error',
        title: '检查更新',
        message: '检查更新失败',
        detail: message
      });
    }
    manualCheck = false;
    manualDialog = false;
  });

  notifyStateChange(getUpdateState());
}

export function scheduleAutoUpdateCheck() {
  if (!app.isPackaged) return;
  setTimeout(() => void checkForUpdates(false), AUTO_CHECK_DELAY_MS).unref();
  setInterval(() => void checkForUpdates(false), AUTO_CHECK_INTERVAL_MS).unref();
}

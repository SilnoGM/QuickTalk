import { app, dialog, ipcMain } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { getGatewayUrl } from './gatewayConfig.js';
import {
  buildSnoozeRecord,
  parseReminderRecord,
  shouldRemindUpdate,
  type UpdateReminderRecord
} from './updateReminder.js';
import type { ApiResult, UpdateState, UpdateStatus } from '../shared/types.js';

// 更新包与清单由管理员放到 NAS updates 目录，经同一网关地址的 /updates/ 提供；
// 不使用公网更新服务器，也不在客户端硬编码版本地址。
const AUTO_CHECK_DELAY_MS = 60_000;
const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const REMINDER_FILE = 'update-reminder.json';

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
let reminderRecord: UpdateReminderRecord | null = null;
let reminderLoadPromise: Promise<void> | null = null;
let reminderTimer: NodeJS.Timeout | null = null;
let reminderDialogOpen = false;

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

async function showManualResult(title: string, message: string, detail?: string) {
  await dialog.showMessageBox({
    type: 'info',
    title,
    message,
    ...(detail ? { detail } : {})
  });
}

function reminderPath() {
  return path.join(app.getPath('userData'), REMINDER_FILE);
}

// 「稍后更新」状态写入 userData，重启应用后仍遵守当天不再提醒和次日 10 点再提醒。
function ensureReminderLoaded(): Promise<void> {
  reminderLoadPromise ??= (async () => {
    try {
      const raw = await fs.readFile(reminderPath(), 'utf8');
      reminderRecord = parseReminderRecord(JSON.parse(raw));
    } catch {
      reminderRecord = null;
    }
  })();
  return reminderLoadPromise;
}

async function saveReminderRecord(record: UpdateReminderRecord) {
  reminderRecord = record;
  await fs
    .writeFile(reminderPath(), JSON.stringify(record, null, 2), 'utf8')
    .catch(() => undefined);
}

async function clearReminderRecord() {
  reminderRecord = null;
  await fs.rm(reminderPath(), { force: true }).catch(() => undefined);
}

function clearReminderTimer() {
  if (!reminderTimer) return;
  clearTimeout(reminderTimer);
  reminderTimer = null;
}

function scheduleReminderTimer() {
  clearReminderTimer();
  if (!reminderRecord || state.status !== 'downloaded' || !state.version) return;
  if (reminderRecord.version !== state.version) return;
  const due = Date.parse(reminderRecord.nextPromptAt);
  if (!Number.isFinite(due)) return;
  const delay = Math.min(Math.max(0, due - Date.now()), 2_147_000_000);
  reminderTimer = setTimeout(() => {
    reminderTimer = null;
    void promptDownloadedUpdate();
  }, delay);
  reminderTimer.unref();
}

async function promptDownloadedUpdate() {
  await ensureReminderLoaded();
  if (reminderDialogOpen) return;
  if (state.status !== 'downloaded' || !state.version) return;
  const version = state.version;
  if (!shouldRemindUpdate(reminderRecord, version, new Date())) {
    scheduleReminderTimer();
    return;
  }

  reminderDialogOpen = true;
  clearReminderTimer();
  const releaseNotes = state.releaseNotes;
  try {
    if (process.platform === 'darwin') app.focus({ steal: true });
    const result = await dialog.showMessageBox({
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 v${version}`,
      detail: releaseNotes
        ? `更新内容：${releaseNotes}\n\n是否立即重启并更新？`
        : '是否立即重启并更新？',
      buttons: ['立即更新', '稍后更新'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (result.response === 0) {
      await clearReminderRecord();
      const installed = installUpdate();
      if (!installed.ok) {
        await showManualResult('更新失败', installed.error.message);
      }
      return;
    }
    await saveReminderRecord(buildSnoozeRecord(version, new Date()));
    scheduleReminderTimer();
  } finally {
    reminderDialogOpen = false;
  }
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

  void ensureReminderLoaded();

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
    void promptDownloadedUpdate();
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

import { spawn } from 'node:child_process';
import path from 'node:path';
import { app, systemPreferences } from 'electron';
import koffi from 'koffi';

export type PasteTarget =
  | { kind: 'macos'; pid: number; bundleId: string; name: string }
  | {
      kind: 'windows';
      hwnd: string;
      pid: number;
      threadId: number;
      focusHwnd: string;
      title: string;
    };

type Win32Api = {
  allowForeground: (pid: number) => boolean;
  setForeground: (hwnd: bigint) => boolean;
  getForeground: () => bigint;
  getWindowThreadProcessId: (hwnd: bigint, pid: Buffer) => number;
  getWindowTextW: (hwnd: bigint, text: Buffer, max: number) => number;
  isIconic: (hwnd: bigint) => boolean;
  showWindow: (hwnd: bigint, command: number) => boolean;
  switchToThisWindow: (hwnd: bigint, alt: boolean) => void;
  getGUIThreadInfo: (threadId: number, info: Buffer) => boolean;
  setFocus: (hwnd: bigint) => bigint;
  attachThreadInput: (from: number, to: number, attach: boolean) => boolean;
  getCurrentThreadId: () => number;
  keybdEvent?: (key: number, scan: number, flags: number, extra: number) => void;
};

let target: PasteTarget | null = null;
let win32: Win32Api | null = null;
let captureSuppressed = false;
let foregroundPollTimer: NodeJS.Timeout | null = null;
let pollCaptureInFlight = false;

// macOS 每次查询要拉起 helper 子进程（约 10ms），1s 足够跟上切换；
// Windows 是进程内 API 调用，500ms 的开销可忽略。
const MAC_FOREGROUND_POLL_MS = 1000;
const WINDOWS_FOREGROUND_POLL_MS = 500;

function helperPath() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'helper')
    : path.join(app.getAppPath(), 'resources', 'helper');
  return path.join(base, 'macos', 'QuickTalkPasteHelper');
}

function runMacHelper(args: string[]): Promise<{ ok: boolean; stdout: string; error?: string }> {
  return new Promise((resolve) => {
    const helper = helperPath();
    const child = spawn(helper, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), 4000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, stdout, error: String(error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        stdout: stdout.trim(),
        error: code === 0 ? undefined : stderr.trim() || `helper exit ${code}`
      });
    });
  });
}

function toBigInt(value: unknown): bigint {
  try {
    return BigInt(value as bigint | number | string);
  } catch {
    return 0n;
  }
}

function initWin32() {
  if (process.platform !== 'win32' || win32) return;
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  win32 = {
    allowForeground: user32.func('bool __stdcall AllowSetForegroundWindow(uint32_t)'),
    setForeground: user32.func('bool __stdcall SetForegroundWindow(intptr_t)'),
    getForeground: user32.func('intptr_t __stdcall GetForegroundWindow()'),
    getWindowThreadProcessId: user32.func(
      'uint32_t __stdcall GetWindowThreadProcessId(intptr_t, void *)'
    ),
    getWindowTextW: user32.func('int __stdcall GetWindowTextW(intptr_t, void *, int)'),
    isIconic: user32.func('bool __stdcall IsIconic(intptr_t)'),
    showWindow: user32.func('bool __stdcall ShowWindow(intptr_t, int)'),
    switchToThisWindow: user32.func('void __stdcall SwitchToThisWindow(intptr_t, bool)'),
    getGUIThreadInfo: user32.func('bool __stdcall GetGUIThreadInfo(uint32_t, void *)'),
    setFocus: user32.func('intptr_t __stdcall SetFocus(intptr_t)'),
    attachThreadInput: user32.func('bool __stdcall AttachThreadInput(uint32_t, uint32_t, bool)'),
    getCurrentThreadId: kernel32.func('uint32_t __stdcall GetCurrentThreadId()'),
    keybdEvent: user32.func('void __stdcall keybd_event(uint8_t, uint8_t, uint32_t, uintptr_t)')
  };
}

function parseMacForeground(text: string): PasteTarget | null {
  try {
    const info = JSON.parse(text) as {
      pid?: number;
      bundleId?: string;
      name?: string;
    };
    if (!info.pid || info.pid === process.pid) return null;
    return {
      kind: 'macos',
      pid: info.pid,
      bundleId: info.bundleId ?? '',
      name: info.name ?? ''
    };
  } catch {
    return null;
  }
}

async function captureMac(): Promise<PasteTarget | null> {
  const result = await runMacHelper(['foreground']);
  if (!result.ok || !result.stdout) return null;
  return parseMacForeground(result.stdout);
}

function captureWindows(): PasteTarget | null {
  if (!win32) return null;
  const hwnd = toBigInt(win32.getForeground());
  if (hwnd === 0n) return null;

  const pidBuffer = Buffer.alloc(4);
  const threadId = Number(win32.getWindowThreadProcessId(hwnd, pidBuffer)) >>> 0;
  const pid = pidBuffer.readUInt32LE(0);
  if (pid === process.pid) return null;

  const titleBuffer = Buffer.alloc(2048);
  win32.getWindowTextW(hwnd, titleBuffer, 1024);
  const title = titleBuffer.toString('utf16le').replace(/\0.*$/s, '');

  let focusHwnd = 0n;
  if (threadId) {
    const info = Buffer.alloc(72);
    info.writeUInt32LE(72, 0);
    if (win32.getGUIThreadInfo(threadId, info)) {
      focusHwnd = info.readBigUInt64LE(16);
    }
  }

  return {
    kind: 'windows',
    hwnd: hwnd.toString(),
    pid,
    threadId,
    focusHwnd: focusHwnd.toString(),
    title
  };
}

async function directPasteWindows() {
  if (!win32?.keybdEvent) {
    return { ok: false, error: 'keybd_event unavailable' };
  }
  const VK_CONTROL = 0x11;
  const VK_V = 0x56;
  const KEYUP = 0x0002;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  let controlDown = false;
  try {
    win32.keybdEvent(VK_CONTROL, 0, 0, 0);
    controlDown = true;
    await wait(30);
    win32.keybdEvent(VK_V, 0, 0, 0);
    await wait(30);
    win32.keybdEvent(VK_V, 0, KEYUP, 0);
    await wait(30);
    win32.keybdEvent(VK_CONTROL, 0, KEYUP, 0);
    controlDown = false;
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error) };
  } finally {
    if (controlDown) {
      try {
        win32.keybdEvent(VK_CONTROL, 0, KEYUP, 0);
      } catch {
        // 保留原始错误
      }
    }
  }
}

async function restorePasteWindows(targetValue: Extract<PasteTarget, { kind: 'windows' }>) {
  if (!win32) return { ok: false, error: 'native win32 unavailable' };
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const hwnd = toBigInt(targetValue.hwnd);
  const targetThread = Number(targetValue.threadId) >>> 0;
  const focusHwnd = toBigInt(targetValue.focusHwnd);
  const currentThread = Number(win32.getCurrentThreadId()) >>> 0;

  const previousHwnd = toBigInt(win32.getForeground());
  const previousPidBuffer = Buffer.alloc(4);
  const previousThread = Number(
    win32.getWindowThreadProcessId(previousHwnd, previousPidBuffer)
  ) >>> 0;

  const attached: number[] = [];
  const attach = (threadId: number) => {
    if (!threadId || threadId === currentThread || attached.includes(threadId)) return;
    if (win32!.attachThreadInput(currentThread, threadId, true)) attached.push(threadId);
  };

  try {
    win32.allowForeground(0xffffffff);
    attach(previousThread);
    attach(targetThread);

    if (win32.isIconic(hwnd)) win32.showWindow(hwnd, 9);
    win32.setForeground(hwnd);
    await wait(300);

    let foreground = toBigInt(win32.getForeground());
    if (foreground !== hwnd) {
      win32.switchToThisWindow(hwnd, true);
      await wait(500);
      foreground = toBigInt(win32.getForeground());
    }
    if (foreground !== hwnd) {
      return { ok: false, error: `目标窗口未回到前台 (${foreground})` };
    }

    await wait(300);
    if (focusHwnd !== 0n && targetThread) {
      win32.setFocus(focusHwnd);
      await wait(200);
    }

    const pasted = await directPasteWindows();
    await wait(300);
    return pasted;
  } catch (error) {
    return { ok: false, error: String(error) };
  } finally {
    for (const threadId of attached) {
      try {
        win32.attachThreadInput(currentThread, threadId, false);
      } catch {
        // detach 失败不影响已完成的粘贴
      }
    }
  }
}

export function getPasteTarget() {
  return target;
}

export function describePasteTarget(): { name: string } | null {
  if (!target) return null;
  if (target.kind === 'macos') return { name: target.name || target.bundleId || '目标应用' };
  return { name: target.title || '目标窗口' };
}

export function setCaptureSuppressed(value: boolean) {
  captureSuppressed = value;
}

export function isCaptureSuppressed() {
  return captureSuppressed;
}

function applyCapturedTarget(next: PasteTarget | null) {
  if (!next) return;
  // 弹系统文件选择框等场景前台会短暂变化，此时不能覆盖聊天目标。
  if (captureSuppressed) return;
  target = next;
}

export async function captureForeground(): Promise<PasteTarget | null> {
  if (captureSuppressed) return target;
  try {
    let next: PasteTarget | null = null;
    if (process.platform === 'darwin') {
      next = await captureMac();
    } else if (process.platform === 'win32') {
      initWin32();
      next = captureWindows();
    }
    // 取不到新目标时保留上一次成功记录，避免一次临时失焦清空。
    applyCapturedTarget(next);
  } catch {
    // 平台 API/helper 不可用时保留已有目标，取用会回退为复制。
  }
  return target;
}

// helper 异常时会等满 4s 超时，避免轮询堆积子进程。
function pollMacForeground() {
  if (pollCaptureInFlight) return;
  pollCaptureInFlight = true;
  void captureForeground().finally(() => {
    pollCaptureInFlight = false;
  });
}

function startWindowsForegroundPolling() {
  if (foregroundPollTimer) return;
  initWin32();
  foregroundPollTimer = setInterval(() => {
    applyCapturedTarget(captureWindows());
  }, WINDOWS_FOREGROUND_POLL_MS);
  foregroundPollTimer.unref();
}

function startMacForegroundPolling() {
  if (foregroundPollTimer) return;
  foregroundPollTimer = setInterval(pollMacForeground, MAC_FOREGROUND_POLL_MS);
  foregroundPollTimer.unref();
}

/**
 * 常驻跟踪前台窗口：面板隐藏或点击悬浮球激活 QuickTalk 时没有 blur 事件，
 * 靠轮询补齐，保证取用时用的是最近一次前台目标。
 */
export function startPasteTargetWatcher() {
  if (process.platform === 'darwin') {
    startMacForegroundPolling();
  } else if (process.platform === 'win32') {
    startWindowsForegroundPolling();
  }
}

export function stopPasteTargetWatcher() {
  if (foregroundPollTimer) {
    clearInterval(foregroundPollTimer);
    foregroundPollTimer = null;
  }
}

export async function restoreAndPaste(): Promise<{
  ok: boolean;
  error?: string;
  method?: string;
}> {
  if (!target) {
    return { ok: false, error: '尚未记录聊天窗口' };
  }

  if (process.platform === 'darwin') {
    if (!systemPreferences.isTrustedAccessibilityClient(false)) {
      return { ok: false, error: '需要辅助功能权限才能自动粘贴' };
    }
    const result = await runMacHelper(['activate-paste', String(target.pid)]);
    return {
      ok: result.ok,
      method: 'macos-helper',
      error: result.ok ? undefined : result.error ?? '自动粘贴失败'
    };
  }

  if (process.platform === 'win32' && target.kind === 'windows') {
    return { ...(await restorePasteWindows(target)), method: 'windows-native' };
  }

  return { ok: false, error: '当前平台不支持自动粘贴' };
}

/**
 * 混排话术的后续片段：目标仍在前台时只发按键，避免每一段都重新激活窗口。
 */
export async function pasteWithoutActivation(): Promise<{
  ok: boolean;
  error?: string;
  method?: string;
}> {
  if (!target) {
    return { ok: false, error: '尚未记录聊天窗口' };
  }

  if (process.platform === 'darwin') {
    if (!systemPreferences.isTrustedAccessibilityClient(false)) {
      return { ok: false, error: '需要辅助功能权限才能自动粘贴' };
    }
    const result = await runMacHelper(['paste']);
    return {
      ok: result.ok,
      method: 'macos-helper',
      error: result.ok ? undefined : result.error ?? '自动粘贴失败'
    };
  }

  if (process.platform === 'win32' && target.kind === 'windows') {
    initWin32();
    return { ...(await directPasteWindows()), method: 'windows-native' };
  }

  return { ok: false, error: '当前平台不支持自动粘贴' };
}

/**
 * 后续片段粘贴前确认前台仍是记录的聊天窗口；不在前台时调用方应回退到完整恢复。
 */
export async function isTargetForeground(): Promise<boolean> {
  if (!target) return false;

  if (process.platform === 'darwin') {
    const result = await runMacHelper(['foreground']);
    if (!result.ok) return false;
    const foreground = parseMacForeground(result.stdout);
    return Boolean(foreground && foreground.pid === target.pid);
  }

  if (process.platform === 'win32' && target.kind === 'windows') {
    initWin32();
    if (!win32) return false;
    try {
      return win32.getForeground().toString() === target.hwnd;
    } catch {
      return false;
    }
  }

  return false;
}

const { app, BrowserWindow, ClipboardItem, clipboard, globalShortcut, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");

let mainWindow;
let runtimeAssetsDir;
let lastTarget = null;
let win32 = null;

if (process.platform === "win32") {
  try {
    const koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    const kernel32 = koffi.load("kernel32.dll");
    win32 = {
      allowForeground: user32.func("bool __stdcall AllowSetForegroundWindow(uint32_t)"),
      setForeground: user32.func("bool __stdcall SetForegroundWindow(intptr_t)"),
      getForeground: user32.func("intptr_t __stdcall GetForegroundWindow()"),
      getWindowThreadProcessId: user32.func(
        "uint32_t __stdcall GetWindowThreadProcessId(intptr_t, void *)"
      ),
      getWindowTextW: user32.func("int __stdcall GetWindowTextW(intptr_t, void *, int)"),
      getCursorPos: user32.func("bool __stdcall GetCursorPos(void *)"),
      isIconic: user32.func("bool __stdcall IsIconic(intptr_t)"),
      showWindow: user32.func("bool __stdcall ShowWindow(intptr_t, int)"),
      switchToThisWindow: user32.func("void __stdcall SwitchToThisWindow(intptr_t, bool)"),
      getGUIThreadInfo: user32.func("bool __stdcall GetGUIThreadInfo(uint32_t, void *)"),
      setFocus: user32.func("intptr_t __stdcall SetFocus(intptr_t)"),
      attachThreadInput: user32.func(
        "bool __stdcall AttachThreadInput(uint32_t, uint32_t, bool)"
      ),
      getCurrentThreadId: kernel32.func("uint32_t __stdcall GetCurrentThreadId()"),
    };
    try {
      // 直接在 Electron 主进程注入 Ctrl+V，避免启动子进程时创建/激活控制台窗口。
      win32.keybdEvent = user32.func("void __stdcall keybd_event(uint8_t, uint8_t, uint32_t, uintptr_t)");
    } catch (error) {
      console.error("koffi keybd_event unavailable", error);
    }
  } catch (error) {
    console.error("koffi windows api unavailable", error);
  }
}

function materializeAssets() {
  runtimeAssetsDir = path.join(app.getPath("temp"), "quicktalk-spike-assets");
  fs.mkdirSync(runtimeAssetsDir, { recursive: true });
  for (const name of ["test-image.png", "test-video.mp4", "test-hevc.mov", "test-file.txt"]) {
    fs.copyFileSync(path.join(__dirname, "assets", name), path.join(runtimeAssetsDir, name));
  }
}

function assetPath(name) {
  return path.join(runtimeAssetsDir || path.join(__dirname, "assets"), name);
}

function helperPath() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, "helper")
    : path.join(__dirname, "helper");
  if (process.platform === "win32") {
    return path.join(base, "windows", "QuickTalkPasteHelper.exe");
  }
  return path.join(base, "macos", "QuickTalkPasteHelper");
}

function runHelper(command, args = []) {
  return new Promise((resolve) => {
    const helper = helperPath();
    if (!fs.existsSync(helper)) {
      resolve({ ok: false, error: "helper not found", path: helper, command });
      return;
    }
    // Windows helper 以 winexe 编译，没有控制台；通过临时文件取回输出。
    // 同时保留 stdout/stderr，兼容 macOS helper。
    const outputPath = path.join(
      os.tmpdir(),
      `quicktalk-helper-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`
    );
    const child = spawn(helper, [command, ...args], {
      windowsHide: true,
      env: { ...process.env, QUICKTALK_HELPER_OUT: outputPath },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data.toString();
    });
    child.stderr.on("data", (data) => {
      stderr += data.toString();
    });
    child.on("error", (error) => {
      resolve({ ok: false, error: String(error), path: helper, command });
    });
    child.on("close", (code) => {
      let fileOutput = "";
      try {
        fileOutput = fs.readFileSync(outputPath, "utf8");
      } catch {
        // 文件不存在时继续使用管道输出
      }
      try {
        fs.unlinkSync(outputPath);
      } catch {
        // 临时文件清理失败不影响结果
      }
      const combined = (fileOutput.replace(/^\uFEFF/, "") || stdout).trim();
      resolve({
        ok: code === 0,
        code,
        stdout: combined,
        stderr: stderr.trim(),
        path: helper,
        command,
      });
    });
  });
}

function parseForeground(result) {
  if (!result.ok || !result.stdout) return null;
  if (process.platform === "darwin") {
    try {
      const info = JSON.parse(result.stdout);
      if (!info.pid) return null;
      return { pid: info.pid, bundleId: info.bundleId, name: info.name };
    } catch {
      return null;
    }
  }
  const match = result.stdout.match(
    /^hwnd=(\d+) pid=(\d+) thread=(\d+) focus=(\d+) cursorX=(-?\d+) cursorY=(-?\d+) title=(.*)$/s,
  );
  if (!match) return null;
  return {
    hwnd: match[1],
    pid: match[2],
    threadId: match[3],
    focusHwnd: match[4],
    cursorX: match[5],
    cursorY: match[6],
    name: match[7],
  };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 780,
    minWidth: 820,
    minHeight: 620,
    alwaysOnTop: true,
    title: "QuickTalk 桌面兼容性试验",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile("index.html");
}

app.whenReady().then(async () => {
  materializeAssets();

  if (process.argv.includes("--self-test")) {
    const os = require("node:os");
    const result = {
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      node: process.versions.node,
      koffiWin32: Boolean(win32),
    };
    try {
      const buffer = fs.readFileSync(assetPath("test-image.png"));
      await clipboard.write([
        new ClipboardItem({ "image/png": new Blob([buffer], { type: "image/png" }) }),
      ]);
      const items = await clipboard.read();
      result.image = {
        ok: true,
        types: [...new Set(items.flatMap((item) => item.types))],
      };
      await clipboard.writeText("QuickTalk self test");
      result.text = await clipboard.readText();
    } catch (error) {
      result.error = String(error && error.stack ? error.stack : error);
    }
    const output = path.join(os.tmpdir(), "quicktalk-spike-selftest.json");
    fs.writeFileSync(output, JSON.stringify(result, null, 2));
    console.log("SELFTEST " + output);
    app.quit();
    return;
  }

  createWindow();

  const registered = globalShortcut.register("Alt+Shift+V", async () => {
    const result = await runHelper("paste");
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("spike:helper-status", result);
    }
  });
  if (!registered) {
    console.error("globalShortcut Alt+Shift+V registration failed");
  }

  globalShortcut.register("Alt+Shift+S", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("spike:info", () => ({
  platform: process.platform,
  arch: process.arch,
  versions: process.versions,
  alwaysOnTop: mainWindow ? mainWindow.isAlwaysOnTop() : false,
  assets: {
    image: fs.existsSync(assetPath("test-image.png")),
    video: fs.existsSync(assetPath("test-video.mp4")),
    hevc: fs.existsSync(assetPath("test-hevc.mov")),
    file: fs.existsSync(assetPath("test-file.txt")),
  },
}));

ipcMain.handle("spike:copy-image", async () => {
  const p = assetPath("test-image.png");
  if (!fs.existsSync(p)) return { ok: false, error: "图片不存在" };
  const buffer = fs.readFileSync(p);
  const blob = new Blob([buffer], { type: "image/png" });
  await clipboard.write([new ClipboardItem({ "image/png": blob })]);
  return { ok: true, bytes: buffer.length };
});

ipcMain.handle("spike:copy-text", async () => {
  const text = "QuickTalk 剪贴板测试文本\n第二行：可用于测试多行粘贴。";
  await clipboard.writeText(text);
  return { ok: true, length: text.length };
});

ipcMain.handle("spike:toggle-top", () => {
  if (!mainWindow) return { ok: false };
  const next = !mainWindow.isAlwaysOnTop();
  mainWindow.setAlwaysOnTop(next);
  return { ok: true, alwaysOnTop: next };
});

ipcMain.handle("spike:copy-value", async (_event, text) => {
  await clipboard.writeText(String(text));
  return { ok: true, length: String(text).length };
});

const PREVIEW_FILES = new Set(["test-video.mp4", "test-hevc.mov"]);
ipcMain.handle("spike:asset-url", (_event, name) => {
  if (!PREVIEW_FILES.has(name)) return null;
  const file = assetPath(name);
  return fs.existsSync(file) ? pathToFileURL(file).href : null;
});

ipcMain.handle("spike:helper-trusted", () => runHelper("trusted"));
ipcMain.handle("spike:set-focusable", (_event, focusable) => {
  if (!mainWindow) return { ok: false };
  mainWindow.setFocusable(Boolean(focusable));
  return { ok: true, focusable: mainWindow.isFocusable() };
});
async function directPaste() {
  if (process.platform !== "win32" || !win32 || !win32.keybdEvent) {
    return { ok: false, error: "keybd_event unavailable" };
  }
  const VK_CONTROL = 0x11;
  const VK_V = 0x56;
  const KEYUP = 0x0002;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
    return { ok: true, method: "keybd_event", stdout: "direct" };
  } catch (error) {
    return { ok: false, error: String(error) };
  } finally {
    // 任何一步失败都确保不留下按下的 Ctrl 键。
    if (controlDown) {
      try {
        win32.keybdEvent(VK_CONTROL, 0, KEYUP, 0);
      } catch {
        // 释放失败时保留原始错误
      }
    }
  }
}

function toBigInt(value) {
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

function captureForegroundNative() {
  if (!win32 || !win32.getForeground) return null;
  const hwnd = toBigInt(win32.getForeground());
  if (hwnd === 0n) return null;

  const pidBuffer = Buffer.alloc(4);
  const threadId = Number(win32.getWindowThreadProcessId(hwnd, pidBuffer)) >>> 0;
  const pid = pidBuffer.readUInt32LE(0);

  const titleBuffer = Buffer.alloc(2048);
  win32.getWindowTextW(hwnd, titleBuffer, 1024);
  const title = titleBuffer.toString("utf16le").replace(/\0.*$/s, "");

  const cursorBuffer = Buffer.alloc(8);
  win32.getCursorPos(cursorBuffer);
  const cursorX = cursorBuffer.readInt32LE(0);
  const cursorY = cursorBuffer.readInt32LE(4);

  let focusHwnd = 0n;
  if (threadId) {
    // 64 位 GUITHREADINFO：cbSize 在 0，hwndFocus 在偏移 16。
    const info = Buffer.alloc(72);
    info.writeUInt32LE(72, 0);
    if (win32.getGUIThreadInfo(threadId, info)) {
      focusHwnd = info.readBigUInt64LE(16);
    }
  }

  return {
    hwnd: hwnd.toString(),
    pid,
    threadId,
    focusHwnd: focusHwnd.toString(),
    cursorX,
    cursorY,
    title,
  };
}

async function restorePasteNative(target) {
  if (!win32 || !win32.getForeground) {
    return { ok: false, error: "native win32 unavailable" };
  }
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const hwnd = toBigInt(target.hwnd);
  const targetThread = Number(target.threadId) >>> 0;
  const focusHwnd = toBigInt(target.focusHwnd || 0);
  const currentThread = Number(win32.getCurrentThreadId()) >>> 0;

  const previousHwnd = toBigInt(win32.getForeground());
  const previousPidBuffer = Buffer.alloc(4);
  const previousThread =
    Number(win32.getWindowThreadProcessId(previousHwnd, previousPidBuffer)) >>> 0;

  const attached = [];
  const attach = (threadId) => {
    if (!threadId || threadId === currentThread || attached.includes(threadId)) return;
    if (win32.attachThreadInput(currentThread, threadId, true)) {
      attached.push(threadId);
    }
  };

  try {
    win32.allowForeground(0xffffffff);
    attach(previousThread);
    attach(targetThread);

    if (win32.isIconic(hwnd)) {
      win32.showWindow(hwnd, 9);
    }
    win32.setForeground(hwnd);
    await wait(300);

    let foreground = toBigInt(win32.getForeground());
    if (foreground !== hwnd) {
      win32.switchToThisWindow(hwnd, true);
      await wait(500);
      foreground = toBigInt(win32.getForeground());
    }
    if (foreground !== hwnd) {
      return {
        ok: false,
        error: `target not foreground: ${foreground}`,
        stdout: `target=${hwnd} foreground=${foreground}`,
      };
    }

    await wait(300);
    let focusRestored = false;
    if (focusHwnd !== 0n && targetThread) {
      win32.setFocus(focusHwnd);
      await wait(200);
      const info = Buffer.alloc(72);
      info.writeUInt32LE(72, 0);
      if (win32.getGUIThreadInfo(targetThread, info)) {
        focusRestored = info.readBigUInt64LE(16) === focusHwnd;
      }
    }

    const paste = await directPaste();
    await wait(300);
    return {
      ...paste,
      stdout:
        `native isForeground=true focusRestored=${focusRestored} foreground=${foreground} ` +
        `target=${hwnd} focus=${focusHwnd} ${paste.stdout || ""}`.trim(),
    };
  } catch (error) {
    return { ok: false, error: String(error) };
  } finally {
    for (const threadId of attached) {
      try {
        win32.attachThreadInput(currentThread, threadId, false);
      } catch {
        // detach 失败不影响已经完成的粘贴
      }
    }
  }
}

ipcMain.handle("spike:paste-direct", async (_event, delayMs) => {
  const wait = Number(delayMs);
  if (Number.isFinite(wait) && wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return directPaste();
});

ipcMain.handle("spike:paste-current", async (_event, delayMs) => {
  // 延迟期间不操作窗口，让用户先切回目标应用；用于隔离“helper 注入”
  // 与“面板/快捷键抢焦点”两类问题。
  const wait = Number(delayMs);
  if (Number.isFinite(wait) && wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return runHelper("paste");
});
ipcMain.handle("spike:helper-paste", async () => {
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
    if (process.platform === "darwin") app.focus({ steal: true });
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return runHelper("paste");
});
ipcMain.handle("spike:helper-info", () => ({
  path: helperPath(),
  exists: fs.existsSync(helperPath()),
  platform: process.platform,
}));
ipcMain.handle("spike:capture-foreground", async () => {
  if (process.platform === "win32" && win32 && win32.getForeground) {
    try {
      const target = captureForegroundNative();
      if (target) lastTarget = target;
      return { ok: Boolean(target), target, helper: { stdout: "native" } };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }
  const result = await runHelper("foreground");
  const target = parseForeground(result);
  if (target) lastTarget = target;
  return { ok: Boolean(target), target, helper: result };
});
ipcMain.handle("spike:restore-paste", async () => {
  if (!lastTarget) return { ok: false, error: "尚未记录目标窗口" };

  // Windows：全部在 Electron 主进程内完成，避免 helper 进程启动/退出抢焦点。
  if (process.platform === "win32") {
    if (!win32 || !win32.getForeground) {
      return { ok: false, error: "native win32 api unavailable" };
    }
    return restorePasteNative(lastTarget);
  }

  // macOS 仍走原生 helper。
  return runHelper("activate-paste", [String(lastTarget.pid)]);
});
ipcMain.handle("spike:target-info", () => lastTarget);

ipcMain.on("spike:drag", (event, fileName) => {
  const file = assetPath(fileName);
  if (!fs.existsSync(file)) return;
  // Electron 45 在 Windows 和 macOS 上都要求 icon 非空；使用运行时临时目录中的真实文件。
  event.sender.startDrag({
    files: [file],
    icon: assetPath("test-image.png"),
  });
});

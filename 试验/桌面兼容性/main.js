const { app, BrowserWindow, ClipboardItem, clipboard, globalShortcut, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

let mainWindow;
let runtimeAssetsDir;
let lastTarget = null;
let win32 = null;

if (process.platform === "win32") {
  try {
    const koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    win32 = {
      allowForeground: user32.func("bool __stdcall AllowSetForegroundWindow(uint32_t)"),
      setForeground: user32.func("bool __stdcall SetForegroundWindow(intptr_t)"),
    };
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
    const child = spawn(helper, [command, ...args], { windowsHide: true });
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
      resolve({
        ok: code === 0,
        code,
        stdout: stdout.trim(),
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

ipcMain.handle("spike:helper-trusted", () => runHelper("trusted"));
ipcMain.handle("spike:set-focusable", (_event, focusable) => {
  if (!mainWindow) return { ok: false };
  mainWindow.setFocusable(Boolean(focusable));
  return { ok: true, focusable: mainWindow.isFocusable() };
});
ipcMain.handle("spike:paste-current", () => runHelper("paste"));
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
  const result = await runHelper("foreground");
  const target = parseForeground(result);
  if (target) lastTarget = target;
  return { ok: Boolean(target), target, helper: result };
});
ipcMain.handle("spike:restore-paste", async () => {
  if (!lastTarget) return { ok: false, error: "尚未记录目标窗口" };

  // Electron 当前是前台进程，先授予前台权限并直接激活目标窗口；
  // 这一步必须在隐藏面板之前执行，否则 Electron 已失去前台权限。
  if (process.platform === "win32" && win32) {
    try {
      win32.allowForeground(0xffffffff);
      const activated = win32.setForeground(BigInt(lastTarget.hwnd));
      console.log("win32 setForeground", activated, lastTarget.hwnd);
    } catch (error) {
      console.error("win32 foreground failed", error);
    }
  }

  // 保留面板可见，便于观察 helper 状态；不再自动隐藏。

  const result = process.platform === "darwin"
    ? await runHelper("activate-paste", [String(lastTarget.pid)])
    : await runHelper("activate", [
        String(lastTarget.hwnd),
        String(lastTarget.focusHwnd || 0),
        String(lastTarget.threadId || 0),
        String(lastTarget.cursorX ?? -1),
        String(lastTarget.cursorY ?? -1),
      ]);
  return result;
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

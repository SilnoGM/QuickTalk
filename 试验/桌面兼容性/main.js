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
let mixedRunning = false;
let mixedAbort = false;

// 混排测试场景：按顺序写出剪贴板并模拟粘贴。
// textA / textB 来自界面输入，图片使用 assets 下带编号的测试图。
const MIXED_SCENARIOS = {
  "text-image-text": {
    label: "文字 A → 图片 1 → 文字 B",
    steps: [
      { type: "text", key: "textA", label: "文字 A" },
      { type: "image", file: "test-image-1.png", label: "图片 1（蓝底白 1）" },
      { type: "text", key: "textB", label: "文字 B" },
    ],
  },
  "image-text": {
    label: "图片 1 → 文字 A",
    steps: [
      { type: "image", file: "test-image-1.png", label: "图片 1（蓝底白 1）" },
      { type: "text", key: "textA", label: "文字 A" },
    ],
  },
  "text-image": {
    label: "文字 A → 图片 1",
    steps: [
      { type: "text", key: "textA", label: "文字 A" },
      { type: "image", file: "test-image-1.png", label: "图片 1（蓝底白 1）" },
    ],
  },
  "text-2images-text": {
    label: "文字 A → 图片 1 → 图片 2 → 文字 B",
    steps: [
      { type: "text", key: "textA", label: "文字 A" },
      { type: "image", file: "test-image-1.png", label: "图片 1（蓝底白 1）" },
      { type: "image", file: "test-image-2.png", label: "图片 2（橙底白 2）" },
      { type: "text", key: "textB", label: "文字 B" },
    ],
  },
  "text-3images-text": {
    label: "文字 A → 图 1 → 图 2 → 图 1 → 文字 B",
    steps: [
      { type: "text", key: "textA", label: "文字 A" },
      { type: "image", file: "test-image-1.png", label: "图片 1（蓝底白 1）" },
      { type: "image", file: "test-image-2.png", label: "图片 2（橙底白 2）" },
      { type: "image", file: "test-image-1.png", label: "图片 1（蓝底白 1，重复）" },
      { type: "text", key: "textB", label: "文字 B" },
    ],
  },
};

const MIXED_LOG_FILE = "quicktalk-spike-mixed-paste.jsonl";

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitAbortable(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (mixedAbort) return;
    await wait(Math.min(50, end - Date.now()));
  }
}

function mixedLogPath() {
  return path.join(os.tmpdir(), MIXED_LOG_FILE);
}

function appendMixedRecord(record) {
  try {
    fs.appendFileSync(mixedLogPath(), JSON.stringify(record) + "\n", "utf8");
  } catch (error) {
    console.error("append mixed log failed", error);
  }
}

function sendMixedProgress(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("spike:mixed-progress", {
    at: new Date().toISOString(),
    ...payload,
  });
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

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
  for (const name of [
    "test-image.png",
    "test-image-1.png",
    "test-image-2.png",
    "test-video.mp4",
    "test-hevc.mov",
    "test-file.txt",
  ]) {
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

async function runUiSelfTest() {
  const result = {
    type: "ui-selftest",
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    startedAt: new Date().toISOString(),
    errors: [],
  };
  let window;

  try {
    window = new BrowserWindow({
      width: 1100,
      height: 900,
      show: false,
      title: "QuickTalk UI selftest",
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    window.webContents.on("console-message", (...args) => {
      const details = args[1];
      const message =
        typeof details === "object" && details ? details.message : args[2];
      const level = typeof details === "object" && details ? details.level : args[1];
      if (
        level === "error" ||
        level === 3 ||
        /uncaught|typeerror|referenceerror/i.test(String(message || ""))
      ) {
        result.errors.push(String(message || ""));
      }
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      result.errors.push(`renderer gone: ${details.reason}`);
    });

    await window.loadFile("index.html");
    await wait(1200);

    result.dom = await window.webContents.executeJavaScript(`(() => {
      const ids = [
        "mixed-scenario",
        "mixed-app",
        "mixed-start",
        "mixed-abort",
        "mixed-log",
        "mixed-target-info",
        "mixed-text-a",
        "mixed-text-b",
        "mixed-image-delay",
        "mixed-text-delay",
      ];
      return {
        title: document.title,
        missing: ids.filter((id) => !document.getElementById(id)),
        scenarios: document.getElementById("mixed-scenario")?.options.length ?? 0,
        apps: document.getElementById("mixed-app")?.options.length ?? 0,
        bridge: {
          mixedPaste: typeof window.spike?.mixedPaste,
          mixedAbort: typeof window.spike?.mixedAbort,
          mixedSaveResult: typeof window.spike?.mixedSaveResult,
        },
      };
    })()`);

    const screenshot = await window.capturePage();
    result.screenshotPath = path.join(os.tmpdir(), "quicktalk-spike-ui-selftest.png");
    fs.writeFileSync(result.screenshotPath, screenshot.toPNG());
    result.ok =
      result.errors.length === 0 &&
      result.dom.missing.length === 0 &&
      result.dom.scenarios === 5 &&
      result.dom.apps === 6 &&
      result.dom.bridge.mixedPaste === "function" &&
      result.dom.bridge.mixedAbort === "function" &&
      result.dom.bridge.mixedSaveResult === "function";
  } catch (error) {
    result.ok = false;
    result.error = String(error && error.stack ? error.stack : error);
  } finally {
    if (window && !window.isDestroyed()) window.destroy();
    const output = path.join(os.tmpdir(), "quicktalk-spike-ui-selftest.json");
    fs.writeFileSync(output, JSON.stringify(result, null, 2));
    console.log("UI_SELFTEST " + output);
    app.quit();
  }
}

async function runMixedSelfTest() {
  const result = {
    type: "mixed-selftest",
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    startedAt: new Date().toISOString(),
  };
  let targetWindow;

  try {
    const html = `<!doctype html>
<html><body style="margin:0;font:16px -apple-system,'Segoe UI',sans-serif;background:#f8fafc;">
<div id="input" contenteditable="true" style="margin:20px;min-height:360px;border:2px solid #2563eb;border-radius:8px;padding:14px;background:#fff;"></div>
<style>
  #input img { display: block; max-width: 100%; margin: 10px 0; }
</style>
<script>document.getElementById("input").focus();</script>
</body></html>`;
    targetWindow = new BrowserWindow({
      width: 760,
      height: 520,
      title: "QuickTalk Mixed Target",
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    await targetWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    );
    targetWindow.show();
    targetWindow.focus();
    await targetWindow.webContents.executeJavaScript(
      'document.getElementById("input").focus()',
    );
    await wait(500);

    const target = await readForeground();
    if (!target) {
      throw new Error("未识别前台窗口");
    }
    lastTarget = target;
    result.target = target;

    const cases = [
      {
        scenario: "text-image-text",
        expected: ["text:A", "image:1", "text:B"],
      },
      {
        scenario: "image-text",
        expected: ["image:1", "text:A"],
      },
      {
        scenario: "text-image",
        expected: ["text:A", "image:1"],
      },
      {
        scenario: "text-2images-text",
        expected: ["text:A", "image:1", "image:2", "text:B"],
      },
    ];

    result.cases = [];
    for (const testCase of cases) {
      await targetWindow.webContents.executeJavaScript(`(() => {
        const root = document.getElementById("input");
        root.innerHTML = "";
        root.focus();
        return true;
      })()`);
      await wait(250);

      const run = await runMixedPaste({
        scenario: testCase.scenario,
        textA: "【SELFTEST-A】第一段",
        textB: "【SELFTEST-B】第二段",
        textDelayMs: 400,
        imageDelayMs: 1000,
        countdownMs: 0,
        activateMode: "first",
        hideWindow: false,
      });

      // 给目标输入框一点时间处理图片粘贴。
      await wait(800);

      const snapshot = await targetWindow.webContents.executeJavaScript(`(() => {
        const root = document.getElementById("input");
        const items = [];
        const walker = document.createTreeWalker(
          root,
          NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
        );
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.nodeType === Node.TEXT_NODE) {
            const text = node.textContent.replace(/\\s+/g, " ").trim();
            if (!text) continue;
            const last = items[items.length - 1];
            if (last && last.type === "text") last.text += " " + text;
            else items.push({ type: "text", text });
          } else if (node.tagName === "IMG") {
            items.push({
              type: "image",
              width: node.naturalWidth,
              height: node.naturalHeight,
              src: (node.getAttribute("src") || "").slice(0, 32),
            });
          }
        }
        return {
          items,
          text: root.innerText,
          imageCount: root.querySelectorAll("img").length,
          htmlLength: root.innerHTML.length,
          html: root.innerHTML.slice(0, 4000),
        };
      })()`);

      const actual = [];
      for (const item of snapshot.items) {
        let label;
        if (item.type === "text") {
          if (item.text.includes("SELFTEST-A")) label = "text:A";
          else if (item.text.includes("SELFTEST-B")) label = "text:B";
          else label = `text:?(${item.text.slice(0, 20)})`;
        } else if (item.width === 480 && item.height === 240) {
          label = "image:1";
        } else if (item.width === 400 && item.height === 200) {
          label = "image:2";
        } else {
          label = `image:?(${item.width}x${item.height})`;
        }
        if (actual[actual.length - 1] !== label) actual.push(label);
      }
      const orderOk = JSON.stringify(actual) === JSON.stringify(testCase.expected);

      const screenshot = await targetWindow.capturePage();
      const screenshotPath = path.join(
        os.tmpdir(),
        `quicktalk-spike-mixed-${testCase.scenario}.png`,
      );
      fs.writeFileSync(screenshotPath, screenshot.toPNG());

      result.cases.push({
        scenario: testCase.scenario,
        expected: testCase.expected,
        actual,
        orderOk,
        runOk: Boolean(run.ok),
        status: run.status,
        steps: (run.record?.steps ?? []).map((step) => ({
          label: step.label,
          type: step.type,
          ok: step.ok,
          durationMs: step.durationMs,
          reactivated: step.reactivated,
          foregroundOk: step.foregroundOk,
          command: step.paste?.command ?? null,
        })),
        screenshotPath,
        snapshot,
      });
    }

    result.ok = result.cases.every((item) => item.runOk && item.orderOk);
  } catch (error) {
    result.ok = false;
    result.error = String(error && error.stack ? error.stack : error);
  } finally {
    if (targetWindow && !targetWindow.isDestroyed()) {
      targetWindow.destroy();
    }
    const output = path.join(os.tmpdir(), "quicktalk-spike-mixed-selftest.json");
    fs.writeFileSync(output, JSON.stringify(result, null, 2));
    console.log("MIXED_SELFTEST " + output);
    app.quit();
  }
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

  if (process.argv.includes("--ui-selftest")) {
    await runUiSelfTest();
    return;
  }

  if (process.argv.includes("--mixed-selftest")) {
    await runMixedSelfTest();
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

  // 窗口在混排测试期间会隐藏，用全局快捷键兜底中止。
  globalShortcut.register("Alt+Shift+X", () => {
    if (!mixedRunning) return;
    mixedAbort = true;
    sendMixedProgress({ phase: "abort", message: "收到中止请求" });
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
    image1: fs.existsSync(assetPath("test-image-1.png")),
    image2: fs.existsSync(assetPath("test-image-2.png")),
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

async function restorePasteOnce() {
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
}

async function readForeground() {
  if (process.platform === "win32" && win32 && win32.getForeground) {
    try {
      return captureForegroundNative();
    } catch {
      return null;
    }
  }
  const result = await runHelper("foreground");
  return parseForeground(result);
}

function foregroundMatchesTarget(foreground) {
  if (!foreground || !lastTarget) return false;
  if (process.platform === "win32") {
    return String(foreground.hwnd) === String(lastTarget.hwnd);
  }
  return String(foreground.pid) === String(lastTarget.pid);
}

async function writeMixedClipboard(step, textA, textB) {
  if (step.type === "text") {
    const text = step.key === "textA" ? textA : textB;
    await clipboard.writeText(text);
    return { ok: true, kind: "text", chars: text.length };
  }

  const file = assetPath(step.file);
  if (!fs.existsSync(file)) {
    return { ok: false, error: `测试图片不存在：${step.file}` };
  }
  const buffer = fs.readFileSync(file);
  await clipboard.write([
    new ClipboardItem({ "image/png": new Blob([buffer], { type: "image/png" }) }),
  ]);
  return { ok: true, kind: "image", file: step.file, bytes: buffer.length };
}

async function pasteWithoutActivation() {
  if (process.platform === "darwin") return runHelper("paste");
  if (process.platform === "win32") return directPaste();
  return { ok: false, error: "当前平台不支持自动粘贴" };
}

async function runMixedPaste(rawInput) {
  if (mixedRunning) return { ok: false, error: "已有混排任务在运行" };
  if (!lastTarget) return { ok: false, error: "尚未记录目标窗口" };

  const input = rawInput || {};
  const scenario = MIXED_SCENARIOS[input.scenario];
  if (!scenario) return { ok: false, error: "未知的混排场景" };

  const textA = String(input.textA ?? "").slice(0, 5000);
  const textB = String(input.textB ?? "").slice(0, 5000);
  const usesTextA = scenario.steps.some((step) => step.key === "textA");
  const usesTextB = scenario.steps.some((step) => step.key === "textB");
  if (usesTextA && !textA.trim()) return { ok: false, error: "文字 A 不能为空" };
  if (usesTextB && !textB.trim()) return { ok: false, error: "文字 B 不能为空" };

  const textDelay = clampNumber(input.textDelayMs, 0, 5000, 400);
  const imageDelay = clampNumber(input.imageDelayMs, 0, 5000, 1000);
  const countdown = clampNumber(input.countdownMs, 0, 10, 3);
  const activateMode = input.activateMode === "each" ? "each" : "first";
  const hideWindow = Boolean(input.hideWindow);

  const runId = `mix-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const record = {
    type: "run",
    runId,
    startedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    target: lastTarget,
    input: {
      scenario: input.scenario,
      scenarioLabel: scenario.label,
      textA,
      textB,
      textDelayMs: textDelay,
      imageDelayMs: imageDelay,
      countdownMs: countdown,
      activateMode,
      hideWindow,
    },
    steps: [],
    status: "running",
  };

  mixedRunning = true;
  mixedAbort = false;
  let failed = false;
  let didHide = false;

  try {
    for (let left = countdown; left > 0; left -= 1) {
      if (mixedAbort) break;
      sendMixedProgress({
        phase: "countdown",
        left,
        total: countdown,
        message: `${left} 秒后开始，请把光标放到目标输入框`,
      });
      await waitAbortable(1000);
    }
    if (mixedAbort) throw new Error("已取消");

    if (hideWindow && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
      didHide = true;
      await wait(200);
    }

    for (let index = 0; index < scenario.steps.length; index += 1) {
      if (mixedAbort) break;
      const step = scenario.steps[index];
      const stepStarted = Date.now();
      sendMixedProgress({
        phase: "step-start",
        index,
        total: scenario.steps.length,
        label: step.label,
        message: `准备粘贴：${step.label}`,
      });

      const stepRecord = {
        index,
        label: step.label,
        type: step.type,
        startedAt: new Date(stepStarted).toISOString(),
      };

      let write;
      try {
        write = await writeMixedClipboard(step, textA, textB);
      } catch (error) {
        write = {
          ok: false,
          error: String(error && error.message ? error.message : error),
        };
      }
      stepRecord.write = write;
      if (!write.ok) {
        stepRecord.ok = false;
        stepRecord.durationMs = Date.now() - stepStarted;
        record.steps.push(stepRecord);
        failed = true;
        break;
      }

      // 给剪贴板一点落定时间，再发按键。
      await wait(60);

      let paste;
      let reactivated = false;
      let foregroundOk = null;
      if (activateMode === "each" || index === 0) {
        paste = await restorePasteOnce();
      } else {
        const foreground = await readForeground();
        foregroundOk = foregroundMatchesTarget(foreground);
        stepRecord.foreground = foreground
          ? {
              name: foreground.name,
              pid: foreground.pid,
              hwnd: foreground.hwnd,
            }
          : null;
        if (!foregroundOk) {
          // 目标已经不在前台时回退到完整恢复，避免把内容粘到错误窗口。
          reactivated = true;
          paste = await restorePasteOnce();
        } else {
          paste = await pasteWithoutActivation();
        }
      }

      stepRecord.reactivated = reactivated;
      stepRecord.foregroundOk = foregroundOk;
      stepRecord.paste = paste;
      stepRecord.ok = Boolean(paste && paste.ok);
      stepRecord.durationMs = Date.now() - stepStarted;
      record.steps.push(stepRecord);

      sendMixedProgress({
        phase: "step-done",
        index,
        total: scenario.steps.length,
        label: step.label,
        ok: stepRecord.ok,
        reactivated,
        message: stepRecord.ok
          ? `完成（${stepRecord.durationMs}ms）`
          : `失败：${paste?.error || paste?.stderr || paste?.code || "未知错误"}`,
      });

      if (!stepRecord.ok) {
        failed = true;
        break;
      }

      if (index < scenario.steps.length - 1) {
        const delay = step.type === "image" ? imageDelay : textDelay;
        sendMixedProgress({
          phase: "delay",
          index,
          delayMs: delay,
          message: `等待 ${delay}ms`,
        });
        await waitAbortable(delay);
      }
    }
  } catch (error) {
    failed = true;
    record.error = String(error && error.message ? error.message : error);
  } finally {
    const aborted = mixedAbort;
    record.status = aborted ? "aborted" : failed ? "failed" : "completed";
    record.finishedAt = new Date().toISOString();
    record.logPath = mixedLogPath();
    appendMixedRecord(record);

    mixedRunning = false;
    mixedAbort = false;

    if (didHide && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.showInactive();
    }
    sendMixedProgress({
      phase: "done",
      status: record.status,
      recordPath: record.logPath,
      message:
        record.status === "completed"
          ? "全部片段已发送"
          : record.status === "aborted"
            ? "已中止"
            : record.error || "有片段失败",
    });
  }

  return {
    ok: record.status === "completed",
    status: record.status,
    runId,
    record,
    logPath: record.logPath,
  };
}

ipcMain.handle("spike:paste-direct", async (_event, delayMs) => {  const wait = Number(delayMs);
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
ipcMain.handle("spike:restore-paste", () => restorePasteOnce());
ipcMain.handle("spike:target-info", () => lastTarget);

ipcMain.handle("spike:mixed-scenarios", () =>
  Object.entries(MIXED_SCENARIOS).map(([id, scenario]) => ({
    id,
    label: scenario.label,
    steps: scenario.steps.map((step) => step.label),
  })),
);

ipcMain.handle("spike:mixed-paste", async (_event, input) => {
  try {
    return await runMixedPaste(input);
  } catch (error) {
    return {
      ok: false,
      error: String(error && error.message ? error.message : error),
    };
  }
});

ipcMain.handle("spike:mixed-abort", () => {
  mixedAbort = true;
  return { ok: true, running: mixedRunning };
});

ipcMain.handle("spike:mixed-log-path", () => mixedLogPath());

ipcMain.handle("spike:mixed-save-result", (_event, input) => {
  const value = input || {};
  const record = {
    type: "manual-result",
    savedAt: new Date().toISOString(),
    runId: typeof value.runId === "string" ? value.runId.slice(0, 120) : null,
    app: String(value.app ?? "").slice(0, 120),
    outcome: String(value.outcome ?? "").slice(0, 120),
    notes: String(value.notes ?? "").slice(0, 2000),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
  };
  appendMixedRecord(record);
  return { ok: true, path: mixedLogPath() };
});

ipcMain.on("spike:drag", (event, fileName) => {
  const file = assetPath(fileName);
  if (!fs.existsSync(file)) return;
  // Electron 45 在 Windows 和 macOS 上都要求 icon 非空；使用运行时临时目录中的真实文件。
  event.sender.startDrag({
    files: [file],
    icon: assetPath("test-image.png"),
  });
});

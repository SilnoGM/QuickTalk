const { app, BrowserWindow, ClipboardItem, clipboard, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

let mainWindow;
let runtimeAssetsDir;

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
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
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

ipcMain.on("spike:drag", (event, fileName) => {
  const file = assetPath(fileName);
  if (!fs.existsSync(file)) return;
  const item = { files: [file] };
  // macOS 要求 icon 非空；Windows 下不传 icon，避免 ICO/路径差异干扰拖拽。
  if (process.platform === "darwin") item.icon = assetPath("test-image.png");
  event.sender.startDrag(item);
});

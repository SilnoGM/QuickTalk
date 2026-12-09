# QuickTalk 桌面端（最小切片）

Electron 45 + React + TypeScript。当前实现双气泡悬浮球、托盘、全局快捷键、登录、首次登录强制改密、目录/文件浏览、图片缩略图与预览、上传、右键删除、图片复制、取用/自动粘贴与会话恢复，用于验证与网关的纵向链路；不是最终 UI。

## 运行

```bash
cd desktop
npm install
QT_GATEWAY_URL=http://127.0.0.1:8787 npm run dev
```

- 开发模式只允许 `QT_GATEWAY_URL` 指向本机回环地址；打包后固定生产地址。
- 默认生产地址：`https://quicktalk.qianshu.ltd:8443`。
- 不提供忽略证书错误的开关。

## 命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | electron-vite 开发模式 |
| `npm run build` | 构建 `out/` |
| `npm run typecheck` | 主进程、preload、渲染层类型检查 |

## 版本与更新文案

三端版本由仓库根 `VERSION` 统一管理，不在 `desktop/package.json` 单独升版：

```bash
# 在仓库根执行
node scripts/version.mjs set <x.y.z>        # 同步三端 package.json、lockfile、Compose tag
node scripts/version.mjs check              # 发版前校验
```

`set` 只在版本变化时把 `resources/release-notes.md` 重置为默认文案「软件功能常规优化」；同一版本重复执行会保留现有文案，升版时想保留可加 `--keep-notes`。文案由 `electron-builder` 写入 `latest*.yml` 的 `releaseNotes`，桌面端在设置页「关于 → 更新」和下载完成通知中展示。

## 安全边界

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- 渲染层不直接访问网关；所有请求走主进程 IPC。
- access token 只存主进程内存；refresh token 用 Electron `safeStorage` 加密后写入用户数据目录。
- 设备 ID 持久化在用户数据目录，用于 2 台设备上限。
- 拒绝新窗口与顶层导航；CSP 禁止远程脚本，仅放行 `qtmedia:` 媒体源。
- 自动粘贴只针对前台应用记录：面板失焦时即时记录，面板隐藏期间按 1s 轮询补齐；不读取聊天内容，无目标时回退为仅复制。
- 拖拽素材时主进程从 `/files/:id/download` 流式下载原文件到系统临时目录 `quicktalk-drag/`，再调用 `startDrag` 产生真实文件拖拽；缓存 24h、上限 1GiB、最近 10 分钟使用过的条目不淘汰，启动/每 30 分钟巡检清理过期与 `.part` 残留。
- 视频预览走主进程注册的 `qtmedia://` 协议：渲染层只拿文件 ID 与 mtime，主进程补 `Authorization` 并透传 `Range` 到网关 `/download`，令牌不会进入 URL。
- macOS helper 位于 `resources/helper/macos/`；托盘图标位于 `resources/tray/`。打包时需通过 `extraResources` 复制到 `Contents/Resources`。

## 已实现

- 登录；首次登录强制改密；密码规则与服务端一致。
- 目录/文件列表、面包屑、文件夹进入、图片与视频封面缩略图、空状态、加载骨架、错误重试。
- 素材：当前文件夹搜索；搜索为空时显示明确空状态。
- 快捷语：列表、搜索、文件夹筛选、新建/编辑/删除、收藏、标签；保存时自动转繁；取用支持自动粘贴或仅复制。
- 上传：系统文件选择器，单文件上传后自动刷新。
- 删除：文件卡右键菜单，确认后软删除并刷新。
- 重命名/移动：右键菜单；移动使用文件夹浏览弹层，目标与当前目录相同时拒绝。
- 文件夹：新建、右键重命名、删除空文件夹；非空文件夹返回明确错误。
- 设置：开机自启、快捷键说明、账号信息、修改密码、网关地址与版本；设置从顶栏进入，可重看新手引导。
- 首次打开引导：7 步（总览、找素材、预览取用、上传管理、快捷语、悬浮球/快捷键、状态设置），完成后本地记录，不再自动弹出。
- 预览：点击图片卡打开预览层；「取用」恢复上次聊天窗口并自动粘贴，失败时只复制；「仅复制」只写剪贴板。视频点击打开播放器，支持进度拖动；面板内不提供图片式取用，直接拖到聊天窗口发送；浏览器不支持的编码（如部分 HEVC/MOV）会提示改用拖拽。
- 拖拽：缩略图、列表行与预览大图都可拖出，走原生文件拖拽（图片/视频/文档）；悬停 300ms 或按下鼠标时预热原文件，未就绪时提示稍后再拖。拖出后再拖回面板会被识别为自家拖拽，不显示上传层、不重复上传；主进程同时拒绝缓存目录路径。
- 目标窗口：面板失焦时即时记录前台应用，面板隐藏期间按 1s 轮询补齐（忽略自身）；macOS 需要辅助功能权限，Windows 用 Koffi 原生恢复焦点。
- 入口：悬浮球、托盘菜单与 `Alt+Space`；悬浮球是非聚焦窗口，点击不抢聊天焦点，拖动后贴边吸附并记忆位置。快捷键唤起时先记录前台应用，再显示面板。关闭窗口只隐藏，退出走托盘菜单。
- 重启后使用 refresh token 恢复会话；退出登录清除本地 token。
- 设备信息自动注册（macOS/Windows）。

## 尚未实现

办公文档预览、跨目录搜索、悬浮球位置/多显示器细节。自动粘贴在 macOS 已真实验证，Windows 与托盘/快捷键/悬浮球待实机验证。

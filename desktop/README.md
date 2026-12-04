# QuickTalk 桌面端（最小切片）

Electron 45 + React + TypeScript。当前实现托盘、全局快捷键、登录、首次登录强制改密、目录/文件浏览、图片缩略图与预览、上传、右键删除、图片复制、取用/自动粘贴与会话恢复，用于验证与网关的纵向链路；不是最终 UI。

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

## 安全边界

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- 渲染层不直接访问网关；所有请求走主进程 IPC。
- access token 只存主进程内存；refresh token 用 Electron `safeStorage` 加密后写入用户数据目录。
- 设备 ID 持久化在用户数据目录，用于 2 台设备上限。
- 拒绝新窗口与顶层导航；CSP 禁止远程脚本。
- 自动粘贴只针对面板失焦时记录的前台应用，不读取聊天内容；无目标时回退为仅复制。
- macOS helper 位于 `resources/helper/macos/`；托盘图标位于 `resources/tray/`。打包时需通过 `extraResources` 复制到 `Contents/Resources`。

## 已实现

- 登录；首次登录强制改密；密码规则与服务端一致。
- 目录/文件列表、面包屑、文件夹进入、图片缩略图、空状态、加载骨架、错误重试。
- 素材：当前文件夹搜索；搜索为空时显示明确空状态。
- 快捷语：列表、搜索、文件夹筛选、新建/编辑/删除、收藏、标签；保存时自动转繁；取用支持自动粘贴或仅复制。
- 上传：系统文件选择器，单文件上传后自动刷新。
- 删除：文件卡右键菜单，确认后软删除并刷新。
- 重命名/移动：右键菜单；移动使用文件夹浏览弹层，目标与当前目录相同时拒绝。
- 文件夹：新建、右键重命名、删除空文件夹；非空文件夹返回明确错误。
- 预览：点击图片卡打开预览层；「取用」恢复上次聊天窗口并自动粘贴，失败时只复制；「仅复制」只写剪贴板。
- 目标窗口：面板失焦时记录前台应用（忽略自身）；macOS 需要辅助功能权限，Windows 用 Koffi 原生恢复焦点。
- 入口：托盘菜单与 `Alt+Space`；快捷键唤起时先记录前台应用，再显示面板。关闭窗口只隐藏，退出走托盘菜单。
- 重启后使用 refresh token 恢复会话；退出登录清除本地 token。
- 设备信息自动注册（macOS/Windows）。

## 尚未实现

视频与文件预览、跨目录搜索、文件夹重命名/删除、设置页、悬浮球。自动粘贴在 macOS 已真实验证，Windows 与托盘/快捷键待实机验证。

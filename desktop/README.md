# QuickTalk 桌面端（最小切片）

Electron 45 + React + TypeScript。当前实现登录、首次登录强制改密、目录/文件浏览、图片缩略图与预览、上传、右键删除、图片复制与会话恢复，用于验证与网关的纵向链路；不是最终 UI。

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

## 已实现

- 登录；首次登录强制改密；密码规则与服务端一致。
- 目录/文件列表、面包屑、文件夹进入、图片缩略图、空状态、加载骨架、错误重试。
- 上传：系统文件选择器，单文件上传后自动刷新。
- 删除：文件卡右键菜单，确认后软删除并刷新。
- 预览：点击图片卡打开预览层；「复制图片」写入系统剪贴板，用户手动粘贴。
- 重启后使用 refresh token 恢复会话；退出登录清除本地 token。
- 设备信息自动注册（macOS/Windows）。

## 尚未实现

移动/重命名 UI、自动粘贴/取用、视频与文件预览、搜索、快捷语、设置页、托盘与悬浮球。下一步接入自动粘贴与取用主流程。

# QuickTalk 管理后台 Web

React + Vite，开发时通过 Vite 代理访问网关。当前为最小可用闭环：登录/强制改密、概览、用户列表与新建、用户详情（目录/配额/设备/话术只读）、目录映射、审计、设置。

## 运行

网关先启动在 `http://127.0.0.1:8787`，并设置 `INITIAL_PASSWORD`：

```bash
cd admin
npm install
npm run dev
```

打开 `http://127.0.0.1:5173/admin/`。开发代理把 `/api` 转发到 `127.0.0.1:8787`，不需要 CORS。

## 构建

```bash
npm run build
```

产物在 `admin/dist/`，`base` 为 `/admin/`。生产环境由 `deploy/caddy` 镜像内置静态文件，在 `/admin/` 提供，并把 `/api` 反代到网关；本地部署验证见 `deploy/README.md`。

## 登录

- 管理员账号由部署脚本种子创建（`SilnoGM`、`admin2`）。
- 初始密码由网关 `INITIAL_PASSWORD` 提供；首次登录强制修改。
- Web 登录以 `platform=web` 注册设备；管理员账号同样受 2 台设备限制。
- 会话 token 存浏览器 `localStorage`；刷新时轮换 refresh token。

## 已实现页面

- 概览：用户/设备/容量/告警 + 最近审计。
- 用户：搜索/状态筛选、新建、禁用/启用、重置密码、批量操作、CSV 导出、详情抽屉（根目录、配额、设备解绑、话术只读）。
- 目录映射：左用户 + 右 NAS 目录树（逐级），映射到当前目录。
- 审计：动作筛选、分页、CSV 导出。
- 设置：审计保留、更新通道、管理员只读列表；系统状态（NAS/磁盘/证书/备份/版本）只读。

## 未实现

- 系统状态暂不含 Caddy admin API/备份新鲜度告警。
- 后台登录的独立 Web 会话模型（当前复用桌面设备会话）。

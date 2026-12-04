# QuickTalk 网关

纵向切片：认证、设备绑定、首次登录强制改密、目录/文件只读。用于验证桌面端与网关的接口契约，不是完整网关。

## 环境

- Node.js 24+
- SQLite（通过 `better-sqlite3`，随依赖安装）
- NAS 挂载目录：只读/读写 `users` 父目录下的用户目录

## 安装与运行

```bash
cd gateway
npm install
cp .env.example .env
# 编辑 .env：至少设置 JWT_SECRET、NAS_USERS_ROOT
npm run dev
```

`JWT_SECRET` 必须至少 32 个字符；不提供默认值，缺失时启动失败。初始密码只用于种子/重置，通过环境变量传入，不写入仓库。

## 命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发模式启动（启动时自动执行迁移） |
| `npm run build` | 编译到 `dist/` |
| `npm start` | 运行编译产物 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm test` | Vitest 集成测试（内存 SQLite + 临时目录） |
| `npm run seed` | 创建缺失管理员账号 |
| `npm run seed:demo` | 额外创建演示用户 `zhangsan` 和根目录映射 |
| `npm run db:generate` | 根据 schema 生成迁移 |

## 种子

```bash
INITIAL_PASSWORD='<部署初始密码>' \
NAS_USERS_ROOT='/nas/users' \
DATABASE_PATH='./data/quicktalk.db' \
SEED_ADMINS='SilnoGM,admin2' \
npm run seed
```

- 只创建缺失账号，不覆盖已有密码。
- 管理员与演示用户都带 `must_change_password = 1`。
- 演示目录需要自行创建：`$NAS_USERS_ROOT/zhangsan/...`。

## 已实现接口

- `POST /api/v1/auth/login`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/logout`
- `POST /api/v1/auth/change-password`
- `GET /api/v1/auth/me`
- `GET /api/v1/devices`
- `DELETE /api/v1/devices/:id`
- `GET /api/v1/folders?path=`
- `GET /api/v1/files?path=`
- `GET /health`

路径规则：数据库 `user_roots.relative_path` 相对 `NAS_USERS_ROOT`（例如 `zhangsan`），API 展示为 `users/zhangsan`；文件接口的 `path` 相对用户根目录。拒绝 `..`、绝对路径、反斜杠和 symlink 逃逸。

## 认证模型

- access token 15 分钟，refresh token 7 天，刷新时轮换。
- 旧 refresh token 重放：撤销该用户全部会话。
- 改密/解绑/退出只撤销对应 token，不误伤其他设备。
- 连续 5 次密码错误锁定 15 分钟。
- 审计记录登录、失败、改密、设备变更与退出，metadata 含 IP/UA。

## 尚未实现

上传、缩略图、全文搜索、标签/收藏、快捷语、管理后台、SSE、Caddy 部署、备份/证书状态。桌面端最小壳见 `../desktop/`。

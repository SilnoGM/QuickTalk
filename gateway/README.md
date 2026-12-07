# QuickTalk 网关

当前切片：认证、设备绑定、首次登录强制改密、文件索引、缩略图、上传/删除/移动。用于验证桌面端与网关的接口契约，不是完整网关。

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
- `POST /api/v1/folders`
- `PATCH /api/v1/folders`
- `DELETE /api/v1/folders?path=`
- `GET /api/v1/files?path=&q=`
- `GET /api/v1/files/usage`
- `GET /api/v1/files/:id/thumb`
- `GET /api/v1/files/:id/preview`
- `GET /api/v1/files/:id/content`
- `POST /api/v1/files/upload?path=`
- `PATCH /api/v1/files/:id`
- `DELETE /api/v1/files/:id`
- `GET /api/v1/phrases`
- `POST /api/v1/phrases`
- `PATCH /api/v1/phrases/:id`
- `DELETE /api/v1/phrases/:id`
- `POST /api/v1/phrases/:id/use`
- `GET /api/v1/phrase-folders`
- `POST /api/v1/phrase-folders`
- `PATCH /api/v1/phrase-folders/:id`
- `DELETE /api/v1/phrase-folders/:id`
- `GET /api/v1/phrase-tags`
- `GET /api/v1/admin/users`
- `GET /api/v1/admin/users/export`
- `POST /api/v1/admin/users/bulk`
- `POST /api/v1/admin/users`
- `PATCH /api/v1/admin/users/:id`
- `POST /api/v1/admin/users/:id/password-reset`
- `PATCH /api/v1/admin/users/:id/quota`
- `GET/PATCH /api/v1/admin/users/:id/root`
- `GET /api/v1/admin/users/:id/devices`
- `DELETE /api/v1/admin/users/:id/devices/:deviceId`
- `GET /api/v1/admin/users/:id/phrases`
- `GET /api/v1/admin/dashboard`
- `GET /api/v1/admin/audit`
- `GET /api/v1/admin/audit/export`
- `GET /api/v1/admin/admins`
- `GET /api/v1/admin/nas/tree`
- `GET/PATCH /api/v1/admin/settings`
- `GET /api/v1/admin/system/status`
- `GET /health`

路径规则：数据库 `user_roots.relative_path` 相对 `NAS_USERS_ROOT`（例如 `zhangsan`），API 展示为 `users/zhangsan`；文件接口的 `path` 相对用户根目录。拒绝 `..`、绝对路径、反斜杠和 symlink 逃逸。

## 文件索引与缩略图

- 请求目录列表时同步索引当前目录，写入 `folders`/`files` 表；不直接按请求路径读盘。
- `q` 按当前目录名称子串搜索；跨目录/标签检索后续接 FTS5。
- 缩略图由 sharp 生成 480×360 JPEG，缓存到 `CACHE_DIR/thumbs`；非图片返回 `THUMBNAIL_UNAVAILABLE`。
- 预览重编码为最长边 1600 的 JPEG；`/content` 返回原尺寸 JPEG，供桌面端复制到剪贴板。
- 上传单文件 multipart，扩展名白名单、文件名校验、大小上限与配额校验；先写临时文件，再原子落盘。
- 删除为软删除，文件移入用户根目录下 `.quicktalk-trash`；移动/重命名保持文件 ID。
- 文件夹支持创建/重命名/删除空文件夹；重命名同步更新子路径索引。

## 快捷语

- 标题、正文、标签、文件夹名保存前执行 `s2twp`；已是繁体跳过，搜索词同样转换。
- 话术按 `owner_id` 隔离；删除为软删除；标签自动创建/复用。
- 列表支持 `q`/`folder_id`/`favorite` 与分页；`use` 原子增加使用次数。

## 管理后台

- 所有 `/admin/*` 接口要求 `role=admin`；普通用户返回 403。
- 创建用户使用 `INITIAL_PASSWORD`，强制首次改密；重置密码提升 `token_version` 并撤销会话。
- 目录映射只能指向 `NAS_USERS_ROOT` 内已存在目录；`relative_path` 唯一，冲突返回 `PATH_IN_USE`。
- 话术只读；查看写 `admin_view_phrases` 审计。
- 用户/审计 CSV 导出写审计；公式注入前缀防护。
- 批量禁用/重置密码/解绑/配额逐用户返回成功/失败。
- 后台 Web UI、只读系统状态、批量操作与 CSV 导出已接入；审计分页与话术只读页签待实现。

## 认证模型

- access token 15 分钟，refresh token 7 天，刷新时轮换。
- 旧 refresh token 重放：撤销该用户全部会话。
- 改密/解绑/退出只撤销对应 token，不误伤其他设备。
- 连续 5 次密码错误锁定 15 分钟。
- 审计记录登录、失败、改密、设备变更与退出，metadata 含 IP/UA。
- 网关启动后每日 03:30（Asia/Shanghai）按 `app_settings.audit_retention_days` 清理过期审计，启动时补跑。

## 尚未实现

全文搜索（FTS5）、预览 Range、文件夹级文件操作、管理后台、SSE、Caddy 部署、备份/证书状态。桌面端最小壳见 `../desktop/`。

# QuickTalk 部署

网关与管理后台的 Docker + Caddy 部署文件。2026-12-06 已在飞牛 NAS `192.168.1.37` 实机跑通 HTTPS 健康检查、管理后台静态页与登录接口；当前 NAS 实际项目与仓库标准配置尚未完全合并，见文末「NAS 实机现状」。

## 文件

```text
deploy/
├── docker-compose.yml
├── .env.example
├── release-gateway.sh
├── windows/
│   ├── setup-hosts.cmd
│   ├── setup-hosts.ps1
│   └── README.md
├── macos/
│   ├── setup-hosts.command
│   ├── setup-hosts.sh
│   └── README.md
└── caddy/
    ├── Caddyfile
    └── Dockerfile
gateway/Dockerfile
```

## 准备

1. 复制环境变量：

```bash
cd deploy
cp .env.example .env
```

编辑 `.env`：

- `QT_ROOT`：NAS 上 QuickTalk 根目录，默认 `/vol1/1000/QuickTalk`。
- `NAS_IP`：Caddy 绑定地址。
- `JWT_SECRET`：至少 32 字符随机值。
- `INITIAL_PASSWORD`：部署初始密码（产品约定 123456）；不要提交真实值。

2. 证书放到 `${QT_ROOT}/caddy/certs/`：

```text
fullchain.pem
privkey.pem   # 600
```

3. 目录：

```text
${QT_ROOT}/
├── data/        # SQLite
├── cache/       # 缩略图/临时文件
├── users/       # 用户素材；每个用户一个子目录
└── caddy/certs/
```

## 构建与启动

```bash
docker compose -f deploy/docker-compose.yml build
docker compose -f deploy/docker-compose.yml up -d
```

- Caddy：`https://quicktalk.qianshu.ltd:8443/admin/`
- API：`/api/v1/*` 反代到 `quicktalk-gateway:8787`。
- 管理后台静态文件已打进网关镜像 `/app/public/admin`，由网关提供 `/admin/`；Caddy 只做 TLS 与反代，更新后台需重新构建网关镜像。

## 种子

首次部署创建管理员：

```bash
docker compose -f deploy/docker-compose.yml exec gateway \
  node dist/seed.js
```

演示用户：

```bash
docker compose -f deploy/docker-compose.yml exec gateway \
  node dist/seed.js --demo
```

种子只创建缺失账号，不覆盖已有密码。

## 批量创建用户目录（NAS 终端）

管理后台“新建用户”只写数据库，要求 `users/` 下目录已存在。批量建目录用脚本：

```bash
# 从 Mac 传到 NAS，然后在 NAS 终端执行（需要能访问 docker）
scp deploy/nas/create-folders.sh <NAS账号>@192.168.1.37:/tmp/
ssh <NAS账号>@192.168.1.37
sudo bash /tmp/create-folders.sh
```

- 默认创建脚本内置名单，目录名 = 用户名；也可追加参数只建指定目录：`bash /tmp/create-folders.sh alice bob`。
- 目录在运行中的网关容器内创建，读取容器的 `NAS_USERS_ROOT`，与网关看到的路径一致；脚本同时打印对应宿主机路径。
- 幂等：已存在的目录跳过；同名文件或符号链接报失败并以非 0 退出。
- 目录建好后，在管理后台“新建用户”选择对应目录；用户名与目录名保持一致。
- 容器按镜像名 `quicktalk-gateway` 自动查找，可用 `QT_GATEWAY_CONTAINER` 指定。
- 目录由容器用户创建（当前镜像为 root）；若需要人工通过 SMB 往用户目录放素材，先在 NAS 上调整属主/权限。

## 本地验证

```bash
docker build -f gateway/Dockerfile -t quicktalk-gateway:test .
docker build -f deploy/caddy/Dockerfile -t quicktalk-caddy:test .
```

本机已验证：

- 网关镜像启动、迁移、健康检查、登录成功。
- Caddy 镜像反代 `/health` 与 `/api/v1/auth/login` 成功；管理后台静态页由网关提供，`/admin/`、SPA 子路由和静态资源均返回 200。

## 更新发版（Mac 构建，NAS 只导入镜像）

无镜像仓库，后续更新不再在 NAS 上重新构建，改用本机构建 amd64 镜像后导入：

```bash
# 1. 在仓库根统一版本（三端 package.json、lockfile 根版本、Compose tag 与更新文案）
node scripts/version.mjs set <x.y.z>
node scripts/version.mjs check
# 2. 构建、容器内校验、导出
bash deploy/release-gateway.sh
# 产物：~/QuickTalk-releases/quicktalk-gateway-<version>-linux-amd64.tar
# 注意：飞牛 Docker 的“镜像 → 导入”不接受 .tar.gz，脚本直接导出未压缩 .tar
```

NAS 侧：

1. 备份数据库（活库用 sqlite backup）：`docker exec quicktalk-gateway-104 node -e "require('better-sqlite3')('/data/quicktalk.db').backup('/data/quicktalk.db.bak-<ts>')"`；
2. 飞牛 Docker → 镜像 → 导入 `.tar`；
3. Compose 的 `image` 改为新版本、`container_name` 加版本后缀，并删除 gateway 的 `build` 段；
4. 用命令行重建：`docker compose -p quicktalk-app5 -f docker-compose.yml up -d gateway2`（飞牛「启动」只 start，不会换镜像）；改了内联 `configs` 时 Caddy 需 `--force-recreate`；
5. 验证 `/health` 版本号、`/admin/`、`/api/v1/files/:id/download` 未授权返回 401。

`--skip-build` 可跳过构建，只校验并导出已有镜像。回滚即把 `image` 与 `container_name` 改回旧版本并重新部署，必要时恢复数据库备份。

### 桌面端应用内更新

网关镜像已包含 `/updates/` 只读静态服务（`UPDATES_DIR`，默认挂载 `${QT_ROOT}/updates`），桌面端 `electron-updater` 从自己的网关地址拉取更新：

```bash
node scripts/version.mjs set <x.y.z>        # 与网关同一产品版本
# 按需编辑 desktop/resources/release-notes.md；不写则默认「软件功能常规优化」
npm --prefix desktop run release:mac        # 签名 + 公证 + dmg/zip
npm --prefix desktop run dist:win           # Windows 安装包
npm --prefix desktop run stage:updates -- --platform all
# 产物在 ~/QuickTalk-releases/updates/
```

`stage-updates` 默认要求 mac 与 Windows 都有当前版本产物，缺一个直接失败；只发单平台时加 `--platform mac` 或 `--platform win`。脚本会校验 `latest*.yml` 版本与 `VERSION` 一致，并在文案为空时补默认文案。`release:mac` 在公证装订后会按最终 dmg 回写 `latest-mac.yml` 的 dmg 条目，并删除失配的 dmg blockmap；手工跑 `dist:mac` 不经过这步。把暂存目录上传到 NAS 的 `/vol1/1000/QuickTalk/updates/` 即可；脚本保留最近 3 个版本。验证：

```bash
curl -sk https://quicktalk.qianshu.ltd:8443/updates/latest-mac.yml
```

Compose 需要为 gateway 增加：

```yaml
environment:
  UPDATES_DIR: /updates
volumes:
  - ${QT_ROOT:-/vol1/1000/QuickTalk}/updates:/updates:ro
```

Windows 安装包当前未签名，更新器已关闭发布者签名校验；首次手工安装仍可能触发 SmartScreen。

## Windows 客户端 hosts

没有域控、不能用 GPO 时，使用 `deploy/windows/` 下的一次性脚本：

```text
双击 setup-hosts.cmd → 选择 1
```

脚本会备份、幂等写入 `192.168.1.37 quicktalk.qianshu.ltd`、刷新 DNS 缓存，并检查 hosts、DNS 和 `192.168.1.37:8443` 的 TCP 连接。重启后不需要重新运行；NAS IP 变化或电脑重装后重新运行。详细说明见 `deploy/windows/README.md`。

## macOS 客户端 hosts

没有 MDM 时使用 `deploy/macos/`：

```text
双击 setup-hosts.command → 选择 1 → 输入 sudo 密码
```

脚本会备份到 `/Library/Application Support/QuickTalk/backups/`，修改 `/etc/hosts`，刷新 DNS 缓存，并检查 hosts、DNS 和 TCP。详细说明见 `deploy/macos/README.md`。

## NAS 实机现状

**当前运行（2026-12-09 11:01 起）**：项目 `quicktalk-app5`，`/vol1/1000/QuickTalkApp5/docker-compose.yml`，镜像 `quicktalk-gateway:1.0.6`，容器 `quicktalk-gateway-106`、`quicktalk-caddy-102`，网络 `quicktalk-app5_default`，端口 `192.168.1.37:8443`。`/health` 返回 1.0.6，`/admin/` 200，`/api/v1/files/:id/download` 未授权返回 401（路由已生效）。

- 飞牛「启动」只 start 已有容器，不会按新 image 重建；换镜像必须删除旧容器或用新容器名部署。
- Caddy 的 `reverse_proxy` 必须指向服务名 `gateway2:8787`，不要写死容器名，否则换容器名后会 502。修改 `configs` 内联内容后需要 `docker compose up -d --force-recreate caddy` 才会生效。
- 旧项目 `quicktalk-app4` 已停止并保留用于回滚；1.0.2 容器 `quicktalk-gateway-102` 已被 1.0.6 替换。部署前备份：`quicktalk.db.bak-20261209-1101`、`docker-compose.yml.bak-20261209-1101`。
- `updates/` 已更新到 1.0.6：`latest-mac.yml`、`latest.yml` 与 dmg/zip/exe/blockmap 共 8 个文件，两个清单均含 `releaseNotes: 重命名文件时只允许修改文件名，扩展名保持不变`；保留 1.0.2、1.0.3、1.0.5 旧包用于回滚。

以下为 1.0.0 首次部署记录：

2026-12-06 在飞牛 NAS 上通过 Docker UI 创建项目 `quicktalk-app4`，2026-12-08 重建为 1.0.0：

- Compose 文件：`/vol1/1000/QuickTalkApp4/docker-compose.yml`
- 网关镜像：`quicktalk-gateway:1.0.0`（Compose 服务名 `gateway2`）；容器：`quicktalk-gateway`、`quicktalk-caddy`
- 网络：`quicktalk-app4_default`；端口：`192.168.1.37:8443`
- 数据卷仍为 `/vol1/1000/QuickTalk/{data,cache,users}`
- 验证结果：`https://quicktalk.qianshu.ltd:8443/health` 返回 `{"status":"ok","version":"1.0.0"}`；`/admin/` 与静态资源 200；登录接口返回参数校验错误而非 404。2026-12-06 另已验证种子管理员登录成功并返回 `must_change_password=true`（改密前管理接口返回 `PASSWORD_CHANGE_REQUIRED`）。

NAS 远程构建注意：

- Docker 远程 tar 构建上下文 + `dockerfile: 子路径` 会错误请求 `http://…/Dockerfile`，必须用 `build.dockerfile_inline`。
- Docker Hub 不可直连，基础镜像使用 `docker.m.daocloud.io/library/node:24-bookworm-slim`；node-gyp 头文件用 `npm_config_disturl=https://npmmirror.com/mirrors/node`；npm 11.21 的 allowScripts 门禁需 `npm ci --dangerously-allow-all-scripts`；apt 建议换 `mirrors.aliyun.com`。
- 构建包由 Mac 临时 HTTP 服务提供，构建完成后已停止；该方式仅用于 1.0.0 首次部署。2026-12-08 起后续更新改为「Mac 构建 amd64 镜像 → 导出 tar → NAS 导入」，见上文「更新发版」。
- 2026-12-08 重建使用 `quicktalk-src-20261208-1234.tar.gz`，镜像 tag 改为 `quicktalk-gateway:1.0.0`；网关 `/health` 与管理后台「系统状态」的版本号已改为读取 `package.json`，后续发版只需更新版本号。
- Mac 的 `/etc/hosts` 已把 `quicktalk.qianshu.ltd` 指向 `192.168.1.37`；如另有代理/fake-IP，仍需为该域名配置直连规则。
- 已用本地 HTTP→NAS HTTPS 回环代理完成桌面端跨机验证：`admin2/123456` 登录成功并进入强制改密页（未改密）；NAS 上因此登记了 1 台 macOS 测试设备。
- 四个失败项目 `quicktalk`、`quicktalk-app`、`quicktalk-app2`、`quicktalk-app3` 已删除；列表只剩运行中的 `quicktalk-app4` 和已停止的旧项目 `quicktalk-caddy`，旧项目容器已改名 `quicktalk-caddy-legacy`，不要误启动。

## 注意

- 网关镜像运行时保留 `python3/make/g++` 用于 `better-sqlite3` 原生模块安装；NAS 实际构建已改为只装编译依赖并在运行层复制 `npm prune --omit=dev` 后的 `node_modules`，可继续沿用。
- 管理后台登录仍复用设备会话（`platform=web`），管理员账号最多 2 台设备。
- 正式上线前仍需验证备份与恢复、NAS 目录权限和长时间运行稳定性。

# QuickTalk 部署

网关与管理后台的 Docker + Caddy 部署文件。2026-12-06 已在飞牛 NAS `192.168.1.37` 实机跑通 HTTPS 健康检查、管理后台静态页与登录接口；当前 NAS 实际项目与仓库标准配置尚未完全合并，见文末「NAS 实机现状」。

## 文件

```text
deploy/
├── docker-compose.yml
├── .env.example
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

## 本地验证

```bash
docker build -f gateway/Dockerfile -t quicktalk-gateway:test .
docker build -f deploy/caddy/Dockerfile -t quicktalk-caddy:test .
```

本机已验证：

- 网关镜像启动、迁移、健康检查、登录成功。
- Caddy 镜像反代 `/health` 与 `/api/v1/auth/login` 成功；管理后台静态页由网关提供，`/admin/`、SPA 子路由和静态资源均返回 200。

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

2026-12-06 在飞牛 NAS 上通过 Docker UI 创建项目 `quicktalk-app4`，2026-12-08 重建为 1.0.0：

- Compose 文件：`/vol1/1000/QuickTalkApp4/docker-compose.yml`
- 网关镜像：`quicktalk-gateway:1.0.0`（Compose 服务名 `gateway2`）；容器：`quicktalk-gateway`、`quicktalk-caddy`
- 网络：`quicktalk-app4_default`；端口：`192.168.1.37:8443`
- 数据卷仍为 `/vol1/1000/QuickTalk/{data,cache,users}`
- 验证结果：`https://quicktalk.qianshu.ltd:8443/health` 返回 `{"status":"ok","version":"1.0.0"}`；`/admin/` 与静态资源 200；登录接口返回参数校验错误而非 404。2026-12-06 另已验证种子管理员登录成功并返回 `must_change_password=true`（改密前管理接口返回 `PASSWORD_CHANGE_REQUIRED`）。

NAS 远程构建注意：

- Docker 远程 tar 构建上下文 + `dockerfile: 子路径` 会错误请求 `http://…/Dockerfile`，必须用 `build.dockerfile_inline`。
- Docker Hub 不可直连，基础镜像使用 `docker.m.daocloud.io/library/node:24-bookworm-slim`；node-gyp 头文件用 `npm_config_disturl=https://npmmirror.com/mirrors/node`；npm 11.21 的 allowScripts 门禁需 `npm ci --dangerously-allow-all-scripts`；apt 建议换 `mirrors.aliyun.com`。
- 构建包由 Mac 临时 HTTP 服务提供，构建完成后已停止；后续重新构建需重新启动该服务或改用 NAS 本地源码目录。
- 2026-12-08 重建使用 `quicktalk-src-20261208-1234.tar.gz`，镜像 tag 改为 `quicktalk-gateway:1.0.0`；网关 `/health` 与管理后台「系统状态」的版本号已改为读取 `package.json`，后续发版只需更新版本号。
- Mac 的 `/etc/hosts` 已把 `quicktalk.qianshu.ltd` 指向 `192.168.1.37`；如另有代理/fake-IP，仍需为该域名配置直连规则。
- 已用本地 HTTP→NAS HTTPS 回环代理完成桌面端跨机验证：`admin2/123456` 登录成功并进入强制改密页（未改密）；NAS 上因此登记了 1 台 macOS 测试设备。
- 四个失败项目 `quicktalk`、`quicktalk-app`、`quicktalk-app2`、`quicktalk-app3` 已删除；列表只剩运行中的 `quicktalk-app4` 和已停止的旧项目 `quicktalk-caddy`，旧项目容器已改名 `quicktalk-caddy-legacy`，不要误启动。

## 注意

- 网关镜像运行时保留 `python3/make/g++` 用于 `better-sqlite3` 原生模块安装；NAS 实际构建已改为只装编译依赖并在运行层复制 `npm prune --omit=dev` 后的 `node_modules`，可继续沿用。
- 管理后台登录仍复用设备会话（`platform=web`），管理员账号最多 2 台设备。
- 正式上线前仍需验证备份与恢复、NAS 目录权限和长时间运行稳定性。

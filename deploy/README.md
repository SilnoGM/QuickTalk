# QuickTalk 部署

网关与管理后台的 Docker + Caddy 部署文件。当前已在本地 Docker 验证镜像构建、管理员静态页与 API 反代；尚未部署到 NAS。

## 文件

```text
deploy/
├── docker-compose.yml
├── .env.example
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
- 管理后台静态文件已打进 Caddy 镜像；更新后台需重新构建 Caddy 镜像。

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
- Caddy 镜像 `/admin/` 返回 200，`/api/v1/auth/login` 反代 200，静态资源 200。

## 注意

- 网关镜像运行时保留 `python3/make/g++` 用于 `better-sqlite3` 原生模块安装；镜像较大，后续可改为多阶段复制已编译模块。
- 管理后台登录仍复用设备会话（`platform=web`），管理员账号最多 2 台设备。
- 正式上线前需验证 Caddy 证书挂载、NAS 目录权限、备份与恢复。

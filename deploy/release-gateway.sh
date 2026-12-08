#!/bin/bash
# 在 Mac 上构建网关镜像（linux/amd64），导出为 tar 供 NAS Docker 导入。
# 飞牛 Docker 的镜像导入不接受 .tar.gz，这里直接导出未压缩的 .tar。
# 用法：
#   bash deploy/release-gateway.sh              # 构建 + 校验 + 导出
#   bash deploy/release-gateway.sh --skip-build # 跳过构建，只校验并导出已有镜像
#   bash deploy/release-gateway.sh --output-dir ~/QuickTalk-releases
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE="quicktalk-gateway"
PLATFORM="linux/amd64"
OUT_DIR="${QT_RELEASE_DIR:-$HOME/QuickTalk-releases}"
SKIP_BUILD=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --output-dir)
      if [[ $# -lt 2 || -z "$2" ]]; then
        echo "错误：--output-dir 需要一个目录参数" >&2
        exit 1
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,6p' "$0"
      exit 0
      ;;
    *)
      echo "错误：未知参数 $1" >&2
      exit 1
      ;;
  esac
done

VERSION="$(node -p "require('./gateway/package.json').version")"
ADMIN_VERSION="$(node -p "require('./admin/package.json').version")"

fail() {
  echo "错误：$*" >&2
  exit 1
}

if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  fail "gateway/package.json 的版本号不合法：${VERSION}"
fi
if [[ "$VERSION" != "$ADMIN_VERSION" ]]; then
  echo "警告：gateway 版本 ${VERSION} 与 admin 版本 ${ADMIN_VERSION} 不一致。"
  echo "      管理后台静态文件打进网关镜像，两者通常应同步升版本。"
fi

echo "== QuickTalk 网关发版 =="
echo "版本：${VERSION}"
echo "平台：${PLATFORM}"
echo "输出：${OUT_DIR}"
echo

if [[ -n "$(git status --porcelain 2>/dev/null)" ]]; then
  echo "提示：工作区有未提交改动，镜像会包含当前工作区内容。"
  echo
fi

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "== 1/3 构建镜像 =="
  docker build --platform "$PLATFORM" -f gateway/Dockerfile -t "${IMAGE}:${VERSION}" .
  echo
else
  echo "== 1/3 跳过构建 =="
  docker image inspect "${IMAGE}:${VERSION}" >/dev/null 2>&1 \
    || fail "本机没有 ${IMAGE}:${VERSION} 镜像，无法跳过构建"
  echo
fi

echo "== 2/3 校验镜像 =="
IMAGE_PLATFORM="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "${IMAGE}:${VERSION}")"
[[ "$IMAGE_PLATFORM" == "$PLATFORM" ]] \
  || fail "镜像平台为 ${IMAGE_PLATFORM}，期望 ${PLATFORM}"

# 在目标平台容器里验证：版本号、管理后台产物、better-sqlite3 原生模块。
docker run --rm --platform "$PLATFORM" "${IMAGE}:${VERSION}" node -e "
const fs = require('fs');
const pkg = require('/app/package.json');
if (pkg.version !== '${VERSION}') {
  throw new Error('镜像内版本号不匹配：' + pkg.version);
}
if (!fs.existsSync('/app/public/admin/index.html')) {
  throw new Error('镜像内缺少管理后台 /app/public/admin/index.html');
}
require('better-sqlite3');
console.log('镜像校验通过：version=' + pkg.version + ', admin=ok, better-sqlite3=ok');
"
echo

echo "== 3/3 导出镜像 =="
mkdir -p "$OUT_DIR"
TARBALL="${OUT_DIR}/${IMAGE}-${VERSION}-linux-amd64.tar"
docker save "${IMAGE}:${VERSION}" > "$TARBALL"

SIZE="$(du -h "$TARBALL" | awk '{print $1}')"
SHA256="$(shasum -a 256 "$TARBALL" | awk '{print $1}')"
printf '%s  %s\n' "$SHA256" "$(basename "$TARBALL")" > "${TARBALL}.sha256"

echo "已导出：${TARBALL}（${SIZE}）"
echo "SHA256：${SHA256}"
echo
echo "== 接下来在 NAS 上操作 =="
cat <<EOF
1. 备份数据库（活库用 sqlite backup，避免直接 cp 不一致）：
   sudo docker exec quicktalk-gateway-102 node -e "require('better-sqlite3')('/data/quicktalk.db').backup('/data/quicktalk.db.bak-\$(date +%Y%m%d-%H%M)').then(()=>console.log('ok'))"
2. 打开飞牛 Docker → 镜像 → 导入，选择：
   ${TARBALL}
3. 编辑 Compose（当前项目 quicktalk-app5，/vol1/1000/QuickTalkApp5/docker-compose.yml）：
   - gateway 的 image 改为 ${IMAGE}:${VERSION}
   - gateway 的 container_name 同步改成带版本后缀，便于区分与回滚
   - 删除 gateway 的 build 段，避免误触发远程重新构建
   - 确认 gateway 已设置 UPDATES_DIR: /updates，并挂载
     \${QT_ROOT}/updates:/updates:ro（桌面端应用内更新需要）
4. 用命令行重建 gateway：飞牛「启动」只执行 start，不会按新镜像重建容器。
   sudo docker compose -p quicktalk-app5 -f /vol1/1000/QuickTalkApp5/docker-compose.yml up -d gateway2
   若仍运行旧镜像，强制重建：
   sudo docker compose -p quicktalk-app5 -f /vol1/1000/QuickTalkApp5/docker-compose.yml rm -sf gateway2
   sudo docker compose -p quicktalk-app5 -f /vol1/1000/QuickTalkApp5/docker-compose.yml up -d gateway2
5. 验证：
   curl -sk https://quicktalk.qianshu.ltd:8443/health
   预期包含 "version":"${VERSION}"；再打开 /admin/ 并登录抽查。

回滚：把 image 与 container_name 改回上一个版本并重新部署，必要时恢复第 1 步的数据库备份。
EOF

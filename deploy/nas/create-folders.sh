#!/bin/bash
# QuickTalk：在 NAS 上批量创建用户素材目录（目录名 = 用户名）。
#
# 需在 NAS 宿主机执行（能访问 docker）。脚本在运行中的网关容器内建目录，
# 读取容器的 NAS_USERS_ROOT，保证目录与网关看到的是同一个位置。
#
# 可重复执行：已存在的目录跳过，不改动已有内容。
#
# 用法：
#   bash create-folders.sh                    # 创建默认名单
#   bash create-folders.sh alice bob          # 只创建指定用户名
#   QT_GATEWAY_CONTAINER=xxx bash create-folders.sh   # 指定容器（默认按镜像名自动查找）
#
# 本地验证（不连 NAS）：
#   QT_CREATE_LOCAL=1 NAS_USERS_ROOT=/tmp/qt-users \
#   QT_CREATE_USERS="alice bob" bash create-folders.sh
set -euo pipefail

DEFAULT_USERS=(
  xiexinyu
  xuehongzhe
  kongfenglai
  zhangchuankai
  zhengfuke
  wangsiping
  wangyanglei
  zhaojipu
  xiuzexin
  zhangxianteng
)

if [ "$#" -gt 0 ]; then
  USERNAMES="$*"
else
  USERNAMES="${DEFAULT_USERS[*]}"
fi
export QT_CREATE_USERS="$USERNAMES"

# POSIX sh：在网关容器内执行，只依赖 NAS_USERS_ROOT 与用户名列表。
emit_payload() {
  cat <<'SH'
set -eu

root="${NAS_USERS_ROOT:?容器缺少 NAS_USERS_ROOT}"
names="${QT_CREATE_USERS:?没有提供用户名}"
[ -d "$root" ] || { echo "错误：素材根目录不存在：$root"; exit 1; }

created=0
skipped=0
failed=0

for name in $names; do
  case "$name" in
    ''|*[!A-Za-z0-9_]*)
      echo "  [失败] ${name}：用户名不合法（仅英文、数字、下划线）"
      failed=$((failed + 1))
      continue
      ;;
  esac
  if [ "${#name}" -lt 3 ] || [ "${#name}" -gt 32 ]; then
    echo "  [失败] ${name}：用户名长度需为 3-32 位"
    failed=$((failed + 1))
    continue
  fi

  target="$root/$name"
  if [ -L "$target" ]; then
    echo "  [失败] ${name}：路径是符号链接，拒绝创建"
    failed=$((failed + 1))
  elif [ -d "$target" ]; then
    echo "  [跳过] ${name}：目录已存在"
    skipped=$((skipped + 1))
  elif [ -e "$target" ]; then
    echo "  [失败] ${name}：同名路径不是目录"
    failed=$((failed + 1))
  else
    mkdir "$target"
    echo "  [新建] ${name}"
    created=$((created + 1))
  fi
done

echo ""
echo "汇总：新建 ${created}，跳过 ${skipped}，失败 ${failed}"
[ "$failed" -eq 0 ]
SH
}

if [ "${QT_CREATE_LOCAL:-0}" = "1" ]; then
  if [ -z "${NAS_USERS_ROOT:-}" ]; then
    echo "错误：本地模式需要设置 NAS_USERS_ROOT" >&2
    exit 1
  fi
  emit_payload | sh -s
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "错误：当前环境没有 docker，请在 NAS 宿主机上执行" >&2
    exit 1
  fi
  if [ -n "${QT_GATEWAY_CONTAINER:-}" ]; then
    CONTAINER="$QT_GATEWAY_CONTAINER"
  else
    CONTAINER="$(docker ps --format '{{.Names}} {{.Image}}' | awk '$2 ~ /quicktalk-gateway/ {print $1; exit}')"
  fi
  if [ -z "${CONTAINER:-}" ]; then
    echo "错误：找不到运行中的 quicktalk-gateway 容器；可用 QT_GATEWAY_CONTAINER 指定" >&2
    echo "当前容器：" >&2
    docker ps --format '  {{.Names}}  {{.Image}}' >&2 || true
    exit 1
  fi

  REMOTE_ROOT="$(docker exec "$CONTAINER" printenv NAS_USERS_ROOT)"
  HOST_ROOT="$(docker inspect --format '{{range .Mounts}}{{.Destination}}={{.Source}}{{"\n"}}{{end}}' "$CONTAINER" \
    | awk -F= -v dest="$REMOTE_ROOT" '$1 == dest {print $2; exit}')"

  echo "网关容器：${CONTAINER}"
  echo "容器内素材根：${REMOTE_ROOT}"
  if [ -n "${HOST_ROOT}" ]; then
    echo "宿主机素材根：${HOST_ROOT}"
  fi
  echo ""
  emit_payload | docker exec -i -e QT_CREATE_USERS="$QT_CREATE_USERS" "$CONTAINER" sh -s
fi

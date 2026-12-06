#!/bin/bash
set -euo pipefail

DOMAIN="quicktalk.qianshu.ltd"
IP="192.168.1.37"
PORT="8443"
ACTION=""
NON_INTERACTIVE=0
DRY_RUN=0
STRICT=0
SKIP_DNS=0
SKIP_TCP=0
HOSTS_FILE="${QT_HOSTS_FILE:-/etc/hosts}"
BACKUP_DIR="${TMPDIR:-/tmp}/quicktalk-hosts-backups"
LOG_DIR="${TMPDIR:-/tmp}/quicktalk-hosts-log"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename "$0")"

usage() {
    cat <<'EOF'
用法:
  ./setup-hosts.sh                 交互菜单
  ./setup-hosts.sh --install       安装或更新映射
  ./setup-hosts.sh --remove        移除映射
  ./setup-hosts.sh --verify        仅检查
  ./setup-hosts.sh --dry-run       只显示将要做的修改，不写入

可选参数:
  --domain <域名>                  默认 quicktalk.qianshu.ltd
  --ip <IPv4>                      默认 192.168.1.37
  --port <端口>                    默认 8443
  --non-interactive                不显示菜单
  --strict                         DNS/TCP 检查失败时返回非零退出码
  --skip-dns                       跳过 DNS 检查
  --skip-tcp                       跳过 TCP 检查
  --hosts-file <路径>              仅用于测试；默认 /etc/hosts
  -h, --help                       显示帮助
EOF
}

log() {
    local level="$1"
    shift
    local line
    line="$(date '+%Y-%m-%d %H:%M:%S') [$level] $*"
    printf '%s\n' "$line"
    if mkdir -p "$LOG_DIR" 2>/dev/null; then
        printf '%s\n' "$line" >> "$LOG_DIR/hosts-setup.log" 2>/dev/null || true
    fi
}

fail() {
    log ERROR "$*"
    exit 1
}

parse_args() {
    while [ "$#" -gt 0 ]; do
        case "$1" in
            --domain)
                [ "$#" -ge 2 ] || fail "--domain 缺少参数"
                DOMAIN="$2"
                shift 2
                ;;
            --ip)
                [ "$#" -ge 2 ] || fail "--ip 缺少参数"
                IP="$2"
                shift 2
                ;;
            --port)
                [ "$#" -ge 2 ] || fail "--port 缺少参数"
                PORT="$2"
                shift 2
                ;;
            --hosts-file)
                [ "$#" -ge 2 ] || fail "--hosts-file 缺少参数"
                HOSTS_FILE="$2"
                shift 2
                ;;
            --install)
                ACTION="install"
                shift
                ;;
            --remove)
                ACTION="remove"
                shift
                ;;
            --verify)
                ACTION="verify"
                shift
                ;;
            --non-interactive)
                NON_INTERACTIVE=1
                shift
                ;;
            --dry-run)
                DRY_RUN=1
                shift
                ;;
            --strict)
                STRICT=1
                shift
                ;;
            --skip-dns)
                SKIP_DNS=1
                shift
                ;;
            --skip-tcp)
                SKIP_TCP=1
                shift
                ;;
            -h|--help)
                usage
                exit 0
                ;;
            *)
                usage
                fail "未知参数: $1"
                ;;
        esac
    done
}

parse_args "$@"

if [ "$HOSTS_FILE" = "/etc/hosts" ]; then
    BACKUP_DIR="/Library/Application Support/QuickTalk/backups"
    LOG_DIR="/Library/Logs/QuickTalk"
else
    BACKUP_DIR="${TMPDIR:-/tmp}/quicktalk-hosts-backups"
    LOG_DIR="${TMPDIR:-/tmp}/quicktalk-hosts-log"
    SKIP_DNS=1
fi

if [ -z "$ACTION" ]; then
    if [ "$NON_INTERACTIVE" -eq 1 ]; then
        ACTION="install"
    else
        ACTION="menu"
    fi
fi

if ! printf '%s' "$DOMAIN" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$'; then
    fail "域名格式不正确: $DOMAIN"
fi

if ! printf '%s' "$IP" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then
    fail "地址不是有效的 IPv4: $IP"
fi
IFS='.' read -r -a OCTETS <<< "$IP"
for OCTET in "${OCTETS[@]}"; do
    if [ "$((10#$OCTET))" -gt 255 ]; then
        fail "地址不是有效的 IPv4: $IP"
    fi
done

case "$PORT" in
    ''|*[!0-9]*) fail "端口不是数字: $PORT" ;;
esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
    fail "端口超出范围: $PORT"
fi

if [ ! -f "$HOSTS_FILE" ]; then
    fail "hosts 文件不存在: $HOSTS_FILE"
fi

needs_root=0
if [ "$HOSTS_FILE" = "/etc/hosts" ] && [ "$DRY_RUN" -eq 0 ]; then
    case "$ACTION" in
        install|remove|menu) needs_root=1 ;;
    esac
fi

if [ "$needs_root" -eq 1 ] && [ "$(id -u)" -ne 0 ]; then
    printf '需要管理员权限，正在请求 sudo...\n'
    exec sudo -- "$SCRIPT_PATH" "$@"
fi

if [ "$ACTION" = "menu" ]; then
    printf '\nQuickTalk hosts 配置\n'
    printf '域名: %s\n' "$DOMAIN"
    printf '地址: %s\n\n' "$IP"
    printf '1. 安装或更新映射\n'
    printf '2. 移除映射\n'
    printf '3. 仅检查当前配置\n\n'
    printf '请选择 [1/2/3]: '
    read -r choice
    case "$choice" in
        1) ACTION="install" ;;
        2) ACTION="remove" ;;
        3) ACTION="verify" ;;
        *) printf '已取消\n'; exit 0 ;;
    esac
fi

check_expected_mapping() {
    awk -v ip="$IP" -v domain="$DOMAIN" '
        {
            line = $0
            sub(/^[ \t]+/, "", line)
            if (line ~ /^#/) next
            count = split(line, fields, /[ \t]+/)
            if (count < 2) next
            if (fields[1] != ip) next
            for (i = 2; i <= count; i++) {
                if (tolower(fields[i]) == tolower(domain)) {
                    found = 1
                    exit
                }
            }
        }
        END { exit(found ? 0 : 1) }
    ' "$HOSTS_FILE"
}

has_domain_mapping() {
    awk -v domain="$DOMAIN" '
        {
            line = $0
            sub(/^[ \t]+/, "", line)
            if (line ~ /^#/) next
            count = split(line, fields, /[ \t]+/)
            if (count < 2) next
            for (i = 2; i <= count; i++) {
                if (tolower(fields[i]) == tolower(domain)) {
                    found = 1
                    exit
                }
            }
        }
        END { exit(found ? 0 : 1) }
    ' "$HOSTS_FILE"
}

if [ "$ACTION" = "verify" ]; then
    log INFO "仅检查模式，不修改 hosts。"
    if ! check_expected_mapping; then
        log ERROR "hosts 中未找到 $DOMAIN -> $IP 的映射。"
        exit 3
    fi
    log INFO "hosts 映射正确: $DOMAIN -> $IP"
else
    TMP_FILE="$(mktemp "${TMPDIR:-/tmp}/quicktalk-hosts.XXXXXX")"
    trap 'rm -f "$TMP_FILE"' EXIT

    awk -v domain="$DOMAIN" '
        {
            line = $0
            trimmed = line
            sub(/^[ \t]+/, "", trimmed)
            if (trimmed ~ /^#/) {
                print
                next
            }
            count = split(trimmed, fields, /[ \t]+/)
            if (count >= 2) {
                found = 0
                for (i = 2; i <= count; i++) {
                    if (tolower(fields[i]) == tolower(domain)) {
                        found = 1
                        break
                    }
                }
                if (found) next
            }
            print
        }
    ' "$HOSTS_FILE" > "$TMP_FILE"

    if [ "$ACTION" = "install" ]; then
        printf '%s\t%s\n' "$IP" "$DOMAIN" >> "$TMP_FILE"
    fi

    if cmp -s "$HOSTS_FILE" "$TMP_FILE"; then
        log INFO "hosts 已是最新，无需修改。"
    elif [ "$DRY_RUN" -eq 1 ]; then
        if [ "$ACTION" = "remove" ]; then
            log INFO "将移除 $DOMAIN 的 hosts 映射。"
        else
            log INFO "将写入: $IP $DOMAIN"
        fi
        exit 0
    else
        mkdir -p "$BACKUP_DIR"
        chmod 700 "$BACKUP_DIR" 2>/dev/null || true
        BACKUP_FILE="$BACKUP_DIR/hosts-$(date '+%Y%m%d-%H%M%S')-$$.bak"
        cp -p "$HOSTS_FILE" "$BACKUP_FILE"
        log INFO "已备份 hosts 到 $BACKUP_FILE"

        cp "$TMP_FILE" "$HOSTS_FILE"
        if [ "$ACTION" = "remove" ]; then
            log INFO "已移除 hosts 映射: $DOMAIN"
        else
            log INFO "已写入 hosts: $IP $DOMAIN"
        fi

        dscacheutil -flushcache >/dev/null 2>&1 || true
        killall -HUP mDNSResponder >/dev/null 2>&1 || true
    fi

    if [ "$ACTION" = "remove" ]; then
        if has_domain_mapping; then
            log ERROR "hosts 中仍存在 $DOMAIN 的映射。"
            exit 3
        fi
        log INFO "已确认 hosts 中没有 $DOMAIN 的映射。"
        exit 0
    fi
fi

if ! check_expected_mapping; then
    log ERROR "hosts 中未找到 $DOMAIN -> $IP 的映射。"
    exit 3
fi
log INFO "hosts 映射正确: $DOMAIN -> $IP"

verification_failed=0

if [ "$SKIP_DNS" -eq 0 ]; then
    RESOLVED="$(dscacheutil -q host -a name "$DOMAIN" 2>/dev/null | awk '/ip_address:/{print $2}' | tr '\n' ' ' || true)"
    case " $RESOLVED " in
        *" $IP "*)
            log INFO "DNS 解析正确: $RESOLVED"
            ;;
        *)
            log WARN "DNS 解析未指向 $IP，当前结果: ${RESOLVED:-无结果}。请检查代理、DoH 或 DNS 缓存。"
            if [ "$STRICT" -eq 1 ]; then
                verification_failed=1
            fi
            ;;
    esac
fi

if [ "$SKIP_TCP" -eq 0 ]; then
    if nc -z -w 3 "$IP" "$PORT" >/dev/null 2>&1; then
        log INFO "TCP 连接正常: $IP:$PORT"
    else
        log WARN "TCP 连接失败: $IP:$PORT。请确认 NAS 已启动且端口可达。"
        if [ "$STRICT" -eq 1 ]; then
            verification_failed=1
        fi
    fi
fi

if [ "$verification_failed" -eq 1 ]; then
    exit 4
fi

log INFO "完成。"
exit 0

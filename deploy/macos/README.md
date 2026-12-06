# macOS 一次性 hosts 配置

用于没有 MDM、无法统一下发配置的 Mac。脚本只维护一条记录：

```text
192.168.1.37  quicktalk.qianshu.ltd
```

修改后写入 `/etc/hosts`，重启后仍然有效，不需要每次开机重新运行。

## 文件

```text
deploy/macos/
├── setup-hosts.command   # 双击入口，Terminal 中运行并请求 sudo
├── setup-hosts.sh        # 实际执行脚本
└── README.md
```

## 快速使用

1. 确认 NAS 的 IP 是 `192.168.1.37`，端口 `8443` 可访问。
2. 把整个 `deploy/macos` 目录复制到目标 Mac。
3. 双击 `setup-hosts.command`。
4. 在菜单里选择 `1`（安装或更新映射）。
5. 输入 sudo 密码。
6. 看到 `hosts 映射正确` 和 `TCP 连接正常` 即完成。

如果 macOS 提示无法打开（Gatekeeper）：

- 右键 `setup-hosts.command` → 打开
- 或执行：

```bash
xattr -d com.apple.quarantine setup-hosts.command
chmod +x setup-hosts.command setup-hosts.sh
```

## 命令行用法

```bash
# 安装/更新
sudo bash setup-hosts.sh --install --non-interactive

# 仅检查（不需要 sudo）
bash setup-hosts.sh --verify

# 移除映射
sudo bash setup-hosts.sh --remove --non-interactive

# 只预览，不写入
bash setup-hosts.sh --install --dry-run
```

`--strict` 会让 DNS 或 TCP 检查失败时返回非零退出码，适合批量部署时判断结果。

## 脚本会做什么

- 备份原 hosts 到 `/Library/Application Support/QuickTalk/backups/`
- 删除该域名的旧映射
- 写入唯一一条记录，保留其他 hosts 条目
- 刷新 DNS 缓存：
  - `dscacheutil -flushcache`
  - `killall -HUP mDNSResponder`
- 检查 hosts、DNS 解析和 `192.168.1.37:8443` 的 TCP 连接
- 日志写入 `/Library/Logs/QuickTalk/hosts-setup.log`

## 验证

```bash
dscacheutil -q host -a name quicktalk.qianshu.ltd
nc -z -w 3 192.168.1.37 8443
```

浏览器或桌面端验证：

```text
https://quicktalk.qianshu.ltd:8443/health
```

## 回滚

```bash
sudo bash setup-hosts.sh --remove
```

也可以从备份恢复：

```text
/Library/Application Support/QuickTalk/backups/hosts-*.bak
```

## 注意

- 安装/移除需要 sudo；仅检查不需要。
- NAS 必须使用静态 IP 或 DHCP 保留，否则 IP 变化后需要重新运行。
- 如果 Mac 使用代理、Clash/Surge 或 DoH，hosts 仍可能被绕过，需要把域名或 `192.168.1.37` 设为直连。
- 脚本只适用于 macOS；Windows 使用 `deploy/windows/`。
- `--hosts-file` 仅用于测试，不要指向系统 hosts 以外的生产文件。
- 分发前建议校验脚本哈希或签名。

## 验证状态

已完成 `bash -n` 语法检查、`--help` 和系统 hosts 的只读 `--verify`。安装/移除会修改 `/etc/hosts` 并需要 sudo，尚未在本机执行；建议先在测试 Mac 上运行 `--dry-run` 和 `--verify`，再执行安装。

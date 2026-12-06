# Windows 一次性 hosts 配置

用于没有域控、无法使用 GPO 的 Windows 办公电脑。脚本只维护一条记录：

```text
192.168.1.37  quicktalk.qianshu.ltd
```

修改后写入系统 hosts，重启后仍然有效，不需要每次开机重新运行。

## 文件

```text
deploy/windows/
├── setup-hosts.cmd   # 双击入口，自动请求管理员权限
├── setup-hosts.ps1   # 实际执行脚本
└── README.md
```

## 快速使用

1. 确认 NAS 的 IP 是 `192.168.1.37`，并且端口 `8443` 可访问。
2. 把整个 `deploy/windows` 目录复制到目标电脑。
3. 双击 `setup-hosts.cmd`。
4. 在菜单里选择 `1`（安装或更新映射）。
5. 看到 `hosts 映射正确` 和 `TCP 连接正常` 即完成。

脚本会：

- 备份原 hosts 到 `C:\ProgramData\QuickTalk\backup\`
- 删除该域名的旧 IPv4 映射
- 写入唯一一条新记录
- 保留 hosts 中的其他条目和注释
- 刷新 DNS 缓存
- 检查 hosts、DNS 解析和 `192.168.1.37:8443` 的 TCP 连接
- 记录日志到 `C:\ProgramData\QuickTalk\logs\hosts-setup.log`

## 命令行用法

在管理员 PowerShell 中运行：

```powershell
# 安装/更新
powershell -ExecutionPolicy Bypass -File .\setup-hosts.ps1 -NonInteractive

# 仅检查
powershell -ExecutionPolicy Bypass -File .\setup-hosts.ps1 -VerifyOnly

# 移除映射
powershell -ExecutionPolicy Bypass -File .\setup-hosts.ps1 -Remove -NonInteractive

# 自定义域名/IP/端口
powershell -ExecutionPolicy Bypass -File .\setup-hosts.ps1 `
  -Domain quicktalk.qianshu.ltd `
  -Address 192.168.1.37 `
  -Port 8443 `
  -NonInteractive
```

`-Strict` 会让 DNS 或 TCP 检查失败时返回非零退出码，适合批量部署时判断结果。

## 验证

```powershell
Resolve-DnsName quicktalk.qianshu.ltd
Test-NetConnection 192.168.1.37 -Port 8443
```

浏览器或桌面端验证：

```text
https://quicktalk.qianshu.ltd:8443/health
```

## 回滚

优先使用脚本移除：

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-hosts.ps1 -Remove
```

也可以从备份恢复：

```text
C:\ProgramData\QuickTalk\backup\hosts-*.bak
```

## 注意

- 需要 Windows 管理员权限。
- hosts 使用 ASCII 编码；如果原文件中包含非 ASCII 注释，重写时可能无法保留。
- NAS 必须使用静态 IP 或 DHCP 保留，否则 IP 变化后需要重新运行脚本。
- 如果客户端使用代理、Clash/Surge 或 DoH，hosts 仍可能被绕过，需要把域名或 `192.168.1.37` 设为直连。
- 脚本只适用于 Windows；macOS 需要单独修改 `/etc/hosts` 或使用 MDM。
- 分发前建议校验脚本哈希或签名，不要从不可信共享目录运行。

## 验证状态

已在 Windows 11 虚拟机验证：安装、重复运行（幂等）、移除，以及 hosts/DNS/TCP 检查，均通过；VM 的 hosts 已恢复。尚未在 12 台真实办公机上批量验证。

[CmdletBinding()]
param(
    [string]$Domain = 'quicktalk.qianshu.ltd',
    [string]$Address = '192.168.1.37',
    [int]$Port = 8443,
    [switch]$Remove,
    [switch]$VerifyOnly,
    [switch]$DryRun,
    [switch]$NonInteractive,
    [switch]$SkipDnsCheck,
    [switch]$SkipConnectivityCheck,
    [switch]$Strict
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Log {
    param(
        [string]$Message,
        [string]$Level = 'INFO'
    )

    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Message
    Write-Host $line
    try {
        $logDir = Join-Path $env:ProgramData 'QuickTalk\logs'
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
        Add-Content -LiteralPath (Join-Path $logDir 'hosts-setup.log') -Value $line -Encoding UTF8
    } catch {
        # 日志失败不影响 hosts 修改。
    }
}

function Test-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal -ArgumentList $identity
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-TcpPort {
    param(
        [string]$Target,
        [int]$TargetPort,
        [int]$TimeoutMs = 2000
    )

    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $async = $client.BeginConnect($Target, $TargetPort, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return $false
        }
        $client.EndConnect($async)
        return $true
    } catch {
        return $false
    } finally {
        if ($client) {
            $client.Close()
        }
    }
}

$interactive = -not $NonInteractive -and -not $Remove -and -not $VerifyOnly -and -not $DryRun

if ($interactive) {
    Write-Host ''
    Write-Host 'QuickTalk hosts 配置' -ForegroundColor Cyan
    Write-Host ('域名: {0}' -f $Domain)
    Write-Host ('地址: {0}' -f $Address)
    Write-Host ''
    Write-Host '1. 安装或更新映射'
    Write-Host '2. 移除映射'
    Write-Host '3. 仅检查当前配置'
    Write-Host ''
    $choice = Read-Host '请选择 [1/2/3]'
    switch ($choice) {
        '1' { }
        '2' { $Remove = $true }
        '3' { $VerifyOnly = $true }
        default {
            Write-Log '已取消'
            exit 0
        }
    }
}

if ([string]::IsNullOrWhiteSpace($Domain) -or $Domain -notmatch '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$') {
    Write-Log ('域名格式不正确: {0}' -f $Domain) 'ERROR'
    exit 1
}

$ipObject = $null
if (-not [System.Net.IPAddress]::TryParse($Address, [ref]$ipObject) -or
    $ipObject.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    Write-Log ('地址不是有效的 IPv4: {0}' -f $Address) 'ERROR'
    exit 1
}

if ($Port -lt 1 -or $Port -gt 65535) {
    Write-Log ('端口不正确: {0}' -f $Port) 'ERROR'
    exit 1
}

$isAdministrator = Test-Administrator
if (-not $VerifyOnly -and -not $isAdministrator) {
    Write-Log '需要管理员权限。请右键 setup-hosts.cmd 选择“以管理员身份运行”。' 'ERROR'
    exit 2
}

$hostsPath = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
if (-not (Test-Path -LiteralPath $hostsPath)) {
    Write-Log ('hosts 文件不存在: {0}' -f $hostsPath) 'ERROR'
    exit 1
}

$escapedDomain = [regex]::Escape($Domain)
$mappingPattern = '^\s*\d{1,3}(\.\d{1,3}){3}\s+' + $escapedDomain + '(\s|$)'
$expectedPattern = '^\s*' + [regex]::Escape($Address) + '\s+' + $escapedDomain + '(\s|$)'
$entry = "{0}`t{1}" -f $Address, $Domain

$lines = @([System.IO.File]::ReadAllLines($hostsPath))
$filtered = @($lines | Where-Object { $_ -notmatch $mappingPattern })
$newLines = if ($Remove) { @($filtered) } else { @($filtered + $entry) }

$oldText = $lines -join "`r`n"
$newText = $newLines -join "`r`n"
$changed = $oldText -ne $newText

if ($VerifyOnly) {
    Write-Log '仅检查模式，不修改 hosts。'
} elseif ($DryRun) {
    if ($changed) {
        if ($Remove) {
            Write-Log ('将移除 {0} 的 hosts 映射。' -f $Domain) 'INFO'
        } else {
            Write-Log ('将写入: {0}' -f $entry) 'INFO'
        }
    } else {
        Write-Log 'hosts 已是最新，无需修改。'
    }
    exit 0
} elseif (-not $changed) {
    Write-Log 'hosts 已是最新，无需修改。'
} else {
    $backupDir = Join-Path $env:ProgramData 'QuickTalk\backup'
    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
    $backupPath = Join-Path $backupDir ('hosts-{0}.bak' -f (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    Copy-Item -LiteralPath $hostsPath -Destination $backupPath -Force
    Write-Log ('已备份 hosts 到 {0}' -f $backupPath)

    [System.IO.File]::WriteAllLines($hostsPath, [string[]]$newLines, [System.Text.Encoding]::ASCII)
    if ($Remove) {
        Write-Log ('已移除 hosts 映射: {0}' -f $Domain)
    } else {
        Write-Log ('已写入 hosts: {0}' -f $entry)
    }

    & ipconfig.exe /flushdns | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Log '刷新 DNS 缓存失败，请手动执行 ipconfig /flushdns。' 'WARN'
    }
}

$hasExpectedMapping = [bool](Select-String -LiteralPath $hostsPath -Pattern $expectedPattern -Quiet)
$hasAnyDomainMapping = [bool](Select-String -LiteralPath $hostsPath -Pattern $mappingPattern -Quiet)

if ($Remove) {
    if ($hasAnyDomainMapping) {
        Write-Log ('hosts 中仍存在 {0} 的映射。' -f $Domain) 'ERROR'
        exit 3
    }
    Write-Log ('已确认 hosts 中没有 {0} 的映射。' -f $Domain)
    exit 0
}

if (-not $hasExpectedMapping) {
    Write-Log ('hosts 中未找到 {0} -> {1} 的映射。' -f $Domain, $Address) 'ERROR'
    exit 3
}

Write-Log ('hosts 映射正确: {0} -> {1}' -f $Domain, $Address)
$verificationFailed = $false

if (-not $SkipDnsCheck) {
    try {
        $resolved = @([System.Net.Dns]::GetHostAddresses($Domain) |
            Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork } |
            ForEach-Object { $_.IPAddressToString })
        if ($resolved -contains $Address) {
            Write-Log ('DNS 解析正确: {0}' -f ($resolved -join ', '))
        } else {
            $resolvedText = if ($resolved.Count -gt 0) { $resolved -join ', ' } else { '无结果' }
            Write-Log ('DNS 解析未指向 {0}，当前结果: {1}。请检查代理、DoH 或 DNS 缓存。' -f $Address, $resolvedText) 'WARN'
            if ($Strict) {
                $verificationFailed = $true
            }
        }
    } catch {
        Write-Log ('DNS 解析失败: {0}' -f $_.Exception.Message) 'WARN'
        if ($Strict) {
            $verificationFailed = $true
        }
    }
}

if (-not $SkipConnectivityCheck) {
    if (Test-TcpPort -Target $Address -TargetPort $Port) {
        Write-Log ('TCP 连接正常: {0}:{1}' -f $Address, $Port)
    } else {
        Write-Log ('TCP 连接失败: {0}:{1}。请确认 NAS 已启动且端口可达。' -f $Address, $Port) 'WARN'
        if ($Strict) {
            $verificationFailed = $true
        }
    }
}

if ($verificationFailed) {
    exit 4
}

Write-Log '完成。'
exit 0

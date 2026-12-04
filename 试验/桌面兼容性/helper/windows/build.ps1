$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
  $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
if (-not (Test-Path $csc)) {
  throw "csc.exe not found"
}
# winexe：不创建控制台窗口，避免启动 helper 时抢走目标窗口焦点。
& $csc /nologo /target:winexe /out:"$scriptDir\QuickTalkPasteHelper.exe" "$scriptDir\QuickTalkPasteHelper.cs"
if ($LASTEXITCODE -ne 0) { throw "csc failed with $LASTEXITCODE" }
Write-Output "built $scriptDir\QuickTalkPasteHelper.exe"

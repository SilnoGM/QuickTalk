$paths = @(
  "C:\Program Files\Tencent\WeChat\WeChat.exe",
  "C:\Program Files (x86)\Tencent\WeChat\WeChat.exe",
  "C:\Program Files\Tencent\Weixin\Weixin.exe",
  "C:\Program Files\WXWork\WXWork.exe",
  "C:\Program Files (x86)\WXWork\WXWork.exe",
  "$env:LOCALAPPDATA\Tencent\WeChat\WeChat.exe",
  "$env:LOCALAPPDATA\Programs\WeChat\WeChat.exe",
  "$env:LOCALAPPDATA\LINE\bin\LineLauncher.exe",
  "C:\Program Files\LINE\LINE.exe",
  "C:\Program Files (x86)\LINE\LINE.exe"
)
foreach ($p in $paths) {
  if (Test-Path $p) { Write-Output "FOUND $p" }
}
Write-Output "DONE"

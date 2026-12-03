$ErrorActionPreference = "Stop"
Get-Process QuickTalkSpike -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path "C:\QuickTalkSpike2") {
  Remove-Item "C:\QuickTalkSpike2" -Recurse -Force -ErrorAction SilentlyContinue
}
Copy-Item "\\Mac\Home\Documents\quicktalk-spike-win32-arm64" "C:\QuickTalkSpike2" -Recurse -Force
Remove-Item "$env:TEMP\quicktalk-spike-selftest.json" -ErrorAction SilentlyContinue
Start-Process "C:\QuickTalkSpike2\QuickTalkSpike.exe" -ArgumentList "--self-test" -Wait
Get-Content "$env:TEMP\quicktalk-spike-selftest.json"

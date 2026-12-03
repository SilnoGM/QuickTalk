$ErrorActionPreference = "Stop"
Get-Process QuickTalkSpike -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path "C:\QuickTalkSpikeX64") {
  Remove-Item "C:\QuickTalkSpikeX64" -Recurse -Force -ErrorAction SilentlyContinue
}
Copy-Item "\\Mac\Home\Documents\quicktalk-spike-win32-x64" "C:\QuickTalkSpikeX64" -Recurse -Force
Remove-Item "$env:TEMP\quicktalk-spike-selftest.json" -ErrorAction SilentlyContinue
Start-Process "C:\QuickTalkSpikeX64\QuickTalkSpike.exe" -ArgumentList "--self-test" -Wait
Get-Content "$env:TEMP\quicktalk-spike-selftest.json"

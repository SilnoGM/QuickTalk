$ErrorActionPreference = "Stop"
Get-Process QuickTalkSpike -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path "C:\QuickTalkSpikeARM") {
  Remove-Item "C:\QuickTalkSpikeARM" -Recurse -Force -ErrorAction SilentlyContinue
}
Copy-Item "\\Mac\Home\Documents\quicktalk-spike-win32-arm64" "C:\QuickTalkSpikeARM" -Recurse -Force
Start-Process "C:\QuickTalkSpikeARM\QuickTalkSpike.exe"
Start-Sleep -Seconds 3
Get-Process QuickTalkSpike -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,Responding

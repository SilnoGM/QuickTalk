@echo off
setlocal
cd /d "%~dp0"

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting administrator privileges...
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'powershell.exe' -Verb RunAs -WorkingDirectory (Get-Location).Path -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File .\setup-hosts.ps1' -Wait"
) else (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\setup-hosts.ps1"
)

echo.
pause

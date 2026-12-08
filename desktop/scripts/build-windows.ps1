$ErrorActionPreference = 'Continue'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Output "QuickTalk Windows build"
Write-Output "node=$(& node -v)"
Write-Output "npm=$(& npm -v)"

& npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "npm ci failed: $LASTEXITCODE" }

& npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed: $LASTEXITCODE" }

& npm run dist:win
if ($LASTEXITCODE -ne 0) { throw "npm run dist:win failed: $LASTEXITCODE" }

$installer = Get-ChildItem (Join-Path $root 'dist') -Filter '*.exe' |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if (-not $installer) { throw 'Windows installer not found' }

Write-Output "installer=$($installer.FullName)"
Write-Output "size=$($installer.Length)"

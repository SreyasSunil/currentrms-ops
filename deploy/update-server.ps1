<#
.SYNOPSIS
  Update Current RMS Ops on the server to the latest version from GitHub.

.DESCRIPTION
  Run as Administrator from the project folder on the server:
      powershell -ExecutionPolicy Bypass -File deploy\update-server.ps1

  Stops the app, takes a database backup, pulls the latest code (fast-forward
  only, never overwriting local changes), rebuilds, and starts it again.
  The database, .env and certificate are left untouched.
#>
$ErrorActionPreference = "Stop"
$TaskName = "CurrentRMS Ops"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
function Step($text) { Write-Host ""; Write-Host "==> $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host ""; Write-Host "ERROR: $text" -ForegroundColor Red; exit 1 }

if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) { Fail "'$TaskName' is not installed. Run deploy\install-server.ps1 first." }

Step "Stopping the app"
Stop-ScheduledTask -TaskName $TaskName
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*server\dist\index.js*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Seconds 2

Step "Backing up the database first"
& node --disable-warning=ExperimentalWarning (Join-Path $Root "server\dist\cli\backup.js")

Step "Getting the latest code"
& git pull --ff-only
if ($LASTEXITCODE -ne 0) { Start-ScheduledTask -TaskName $TaskName; Fail "git pull failed (local changes on the server?). The previous version was started again." }

Step "Installing dependencies and building"
& npm ci
if ($LASTEXITCODE -ne 0) { Fail "npm ci failed. Fix the error, then run this script again." }
& npm run build
if ($LASTEXITCODE -ne 0) { Fail "Build failed. Fix the error, then run this script again." }

Step "Starting the app"
Start-ScheduledTask -TaskName $TaskName
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Seconds 3
  try { if ((Invoke-WebRequest -Uri "http://localhost:4000/health" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) {
    Write-Host ""; Write-Host "Updated and running." -ForegroundColor Green; exit 0 } } catch { }
}
Fail "The app did not answer within 2 minutes. See logs\server.log"

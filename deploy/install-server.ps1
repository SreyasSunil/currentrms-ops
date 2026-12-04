<#
.SYNOPSIS
  Install Current RMS Ops on an office server PC as an always-on service.

.DESCRIPTION
  Run once, as Administrator, from the project folder on the server:
      powershell -ExecutionPolicy Bypass -File deploy\install-server.ps1

  It will:
    1. check Node.js (22.5 or newer) and the .env file
    2. install dependencies and build the app (production mode)
    3. create an HTTPS certificate for this server's address and name
    4. allow ports 4443 (HTTPS) and 4000 (HTTP) from the local network only
    5. register Windows scheduled tasks:
         "CurrentRMS Ops"         starts the app at boot (no login needed), restarts it if it stops
         "CurrentRMS Ops Backup"  daily database backup at 02:00
    6. start the app and check it answers

  Nothing here talks to Current RMS except the app's own read-only sync.

.PARAMETER KeepCertificate
  Keep an existing data\cert.pem instead of generating a new one.
.PARAMETER ExtraNames
  Extra addresses or host names the certificate should cover (e.g. a DNS name).
#>
param(
  [switch]$KeepCertificate,
  [string[]]$ExtraNames = @()
)

$ErrorActionPreference = "Stop"
$TaskName = "CurrentRMS Ops"
$BackupTaskName = "CurrentRMS Ops Backup"
$Root = Split-Path -Parent $PSScriptRoot

function Step($text) { Write-Host ""; Write-Host "==> $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host ""; Write-Host "ERROR: $text" -ForegroundColor Red; exit 1 }

# --- 0. Administrator --------------------------------------------------------
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Fail "Run this from an Administrator PowerShell (right-click > Run as administrator)." }
Set-Location $Root

# --- 1. Prerequisites --------------------------------------------------------
Step "Checking prerequisites"
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Fail "Node.js is not installed. Install Node.js 22 LTS (22.5 or newer) from https://nodejs.org and run this again." }
$Node = $nodeCmd.Source
$version = (& $Node --version).TrimStart("v")
$parts = $version.Split(".") | ForEach-Object { [int]$_ }
if ($parts[0] -lt 22 -or ($parts[0] -eq 22 -and $parts[1] -lt 5)) { Fail "Node.js $version is too old; 22.5 or newer is required (built-in SQLite)." }
Write-Host "Node.js $version at $Node"
if (-not (Test-Path (Join-Path $Root ".env"))) {
  Fail ".env is missing. Copy it from the current PC (it holds the Current RMS key and the super admin login), or create it from .env.example."
}
$dataDb = Join-Path $Root "data\currentrms-ops.sqlite"
if (Test-Path $dataDb) { Write-Host "Existing database found - no full re-sync needed." }
else { Write-Host "No database yet: the first sync will build it (can take hours). Copying the data folder from the current PC avoids that." -ForegroundColor Yellow }

# --- 2. Build ----------------------------------------------------------------
Step "Installing dependencies (npm ci)"
& npm ci
if ($LASTEXITCODE -ne 0) { Fail "npm ci failed." }
Step "Building the app (npm run build)"
& npm run build
if ($LASTEXITCODE -ne 0) { Fail "Build failed." }

# --- 3. Certificate ------------------------------------------------------------
$ip = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up" } |
  Select-Object -First 1).IPv4Address.IPAddress
$names = @($ip, $env:COMPUTERNAME, "$($env:COMPUTERNAME).local") + $ExtraNames | Where-Object { $_ } | Select-Object -Unique
if ($KeepCertificate -and (Test-Path (Join-Path $Root "data\cert.pem"))) {
  Step "Keeping the existing certificate"
} else {
  Step "Creating the HTTPS certificate for: $($names -join ', ')"
  & npm run cert:generate -w server -- @names
  if ($LASTEXITCODE -ne 0) { Fail "Certificate generation failed." }
}

# --- 4. Firewall ---------------------------------------------------------------
Step "Allowing ports 4443 and 4000 from the local network"
Get-NetFirewallRule -DisplayName "$TaskName (web)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName "$TaskName (web)" -Direction Inbound -Action Allow -Protocol TCP `
  -LocalPort 4443, 4000 -RemoteAddress LocalSubnet -Profile Any | Out-Null
$profiles = Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq "Public" }
if ($profiles) {
  Write-Host "Note: this network is classed 'Public'. The rule above still applies, but setting it to 'Private' is recommended:" -ForegroundColor Yellow
  Write-Host "      Settings > Network & internet > (your network) > Network profile type > Private" -ForegroundColor Yellow
}

# --- 5. Scheduled tasks ----------------------------------------------------------
Step "Registering the '$TaskName' task (starts at boot, restarts if it stops)"
New-Item -ItemType Directory -Force (Join-Path $Root "logs") | Out-Null
$serverJs = Join-Path $Root "server\dist\index.js"
$log = Join-Path $Root "logs\server.log"
$cmdArgs = "/c `"`"$Node`" --disable-warning=ExperimentalWarning `"$serverJs`" >> `"$log`" 2>&1`""
$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument $cmdArgs -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description "Current RMS Monitoring & Operations (read-only dashboard). Logs: $log" | Out-Null

Step "Registering the '$BackupTaskName' task (daily at 02:00, keeps 3 copies in backups\)"
$backupJs = Join-Path $Root "server\dist\cli\backup.js"
$backupLog = Join-Path $Root "logs\backup.log"
$bArgs = "/c `"`"$Node`" --disable-warning=ExperimentalWarning `"$backupJs`" >> `"$backupLog`" 2>&1`""
$bAction = New-ScheduledTaskAction -Execute "cmd.exe" -Argument $bArgs -WorkingDirectory $Root
$bTrigger = New-ScheduledTaskTrigger -Daily -At 2am
$bSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Unregister-ScheduledTask -TaskName $BackupTaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $BackupTaskName -Action $bAction -Trigger $bTrigger -Principal $principal -Settings $bSettings `
  -Description "Daily backup of the Current RMS Ops database" | Out-Null

# --- 6. Start and check --------------------------------------------------------------
Step "Starting the app"
Start-ScheduledTask -TaskName $TaskName
$ok = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Seconds 3
  try { if ((Invoke-WebRequest -Uri "http://localhost:4000/health" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) { $ok = $true; break } } catch { }
}
if (-not $ok) { Fail "The app did not answer on port 4000 within 2 minutes. See $log" }

Write-Host ""
Write-Host "Current RMS Ops is running." -ForegroundColor Green
Write-Host "  Open on this server:      https://localhost:4443"
Write-Host "  Open from other devices:  https://$($ip):4443/local-login"
Write-Host "  First visit: accept the certificate once, or run trust-cert.cmd on each PC (as administrator)."
Write-Host "  Logs: $log"
Write-Host "  Update later with: deploy\update-server.ps1"

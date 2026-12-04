<#
.SYNOPSIS
  Remove the Current RMS Ops service tasks and firewall rule from this PC.
  The project folder, database, backups and .env are NOT deleted.
#>
$ErrorActionPreference = "Stop"
$TaskName = "CurrentRMS Ops"
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*server\dist\index.js*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "$TaskName Backup" -Confirm:$false -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName "$TaskName (web)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Write-Host "Removed the scheduled tasks and firewall rule. Files and data were left in place." -ForegroundColor Green

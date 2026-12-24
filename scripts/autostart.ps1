# Keeps the site running on this PC: starts it after sign-in and restarts it within a minute if it stops.
# Install or restart: powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1
# Remove:             powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Remove
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$name = 'receipt-ledger'
$root = Split-Path $PSScriptRoot

if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $name
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
}
# Stopping the task can leave node behind, so stop the one started by this task (marked by --$name)
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*server.js --$name*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
if ($Remove) { 'Removed.'; return }

New-Item -ItemType Directory -Force "$root\data" | Out-Null
# No quotes in here: conhost --headless breaks nested quotes, so paths stay relative to the working directory
$run = "node --env-file-if-exists=.env server.js --$name >> data\server.log 2>&1"
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless cmd.exe /d /c $run" -WorkingDirectory $root
# While the site is running, the every-minute trigger is ignored; once it has stopped, the trigger starts it again
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $name
'Started: http://localhost:3000'

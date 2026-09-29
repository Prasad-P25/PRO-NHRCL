<#
  setup-backend-service.ps1   -   RUN AS ADMINISTRATOR

  Migrates the PROTECTHER backend (:5000) from the boot-task `node dist\index.js`
  process (which a normal shell can't stop) to a proper Windows SERVICE that:
    - starts on boot,
    - restarts cleanly with `Restart-Service`,
    - auto-restarts if it crashes.

  Safe + reversible: if anything fails, `node service\uninstall-backend-service.js`
  removes the service and boot-start.bat resumes launching the backend.
#>
$ErrorActionPreference = 'Continue'
$BACKEND = 'C:\PROJECTS\PRO-NHRCL\backend'

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
      [Security.Principal.WindowsBuiltinRole]::Administrator)) {
  Write-Host "NOT elevated - open PowerShell as Administrator and re-run." -ForegroundColor Red; exit 1
}

Write-Host "1) Stopping the current boot-task backend on :5000 (so the service can bind it)..." -ForegroundColor Cyan
$p = (Get-NetTCPConnection -LocalPort 5000 -State Listen -EA SilentlyContinue | Select-Object -First 1).OwningProcess
if ($p) { taskkill /PID $p /F /T | Out-Null; Write-Host "   stopped pid $p"; Start-Sleep 2 } else { Write-Host "   nothing on :5000" }

Write-Host "2) Installing + starting the Windows service (node-windows)..." -ForegroundColor Cyan
Push-Location $BACKEND
node service\install-backend-service.js
Pop-Location

Write-Host "3) Waiting for :5000 to come healthy..." -ForegroundColor Cyan
$ok = $false
for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep 2
  try { if ((Invoke-WebRequest 'http://localhost:5000/health' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) { $ok = $true; break } } catch {}
}

Write-Host "`n--- Services matching *rotecther* ---"
Get-Service | Where-Object { $_.Name -like '*rotecther*' -or $_.DisplayName -like '*ROTECTHER*' } | Format-Table Name, DisplayName, Status, StartType -AutoSize
$owner = (Get-NetTCPConnection -LocalPort 5000 -State Listen -EA SilentlyContinue | Select-Object -First 1).OwningProcess
Write-Host ":5000 now held by pid $owner"

if ($ok) {
  Write-Host "`nSUCCESS - backend is running as a service and healthy on :5000." -ForegroundColor Green
} else {
  Write-Host "`nService installed but :5000 not healthy within ~50s. Check logs\ and 'Get-Service *rotecther*'." -ForegroundColor Yellow
  Write-Host "To revert: node service\uninstall-backend-service.js  (then run boot-start.bat)." -ForegroundColor Yellow
}

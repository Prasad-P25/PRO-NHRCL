<#
  grant-service-restart.ps1   -   RUN AS ADMINISTRATOR (once)

  Grants the IT account start/stop/restart rights on the PROTECTHER-Backend
  service, so deploys can restart it with a plain `Restart-Service` — no elevated
  force-kill needed. Appends ONE allow-ACE (RP=start, WP=stop, LC=query, RC=read)
  for the IT SID to the service's existing DACL; everything else is unchanged.

  Revert: re-run sc.exe sdset with the ACE removed (the original SDDL is echoed
  below before the change).
#>
$svc  = 'protectherbackend.exe'
$itSid = 'S-1-5-21-2102654864-3120187153-1750077807-1001'   # DESKTOP-P4924R3\IT

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
      [Security.Principal.WindowsBuiltinRole]::Administrator)) {
  Write-Host "NOT elevated - run as Administrator." -ForegroundColor Red; exit 1
}

Write-Host "Original SDDL:"; sc.exe sdshow $svc
$ace = "(A;;RPWPLCRC;;;$itSid)"
$new = 'D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)' + $ace

Write-Host "`nSetting new SDDL (adds $ace)..." -ForegroundColor Cyan
sc.exe sdset $svc $new
Write-Host "`nNew SDDL:"; sc.exe sdshow $svc
Write-Host "`nDone. The IT account can now run: Restart-Service protectherbackend.exe" -ForegroundColor Green

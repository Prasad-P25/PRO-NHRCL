@echo off
REM ================================================
REM PROTECTHER Audit Panel - Headless boot startup
REM Launched by the "PROTECTHER-AutoStart" scheduled task at system startup
REM (runs whether or not anyone is logged in). Starts the ALREADY-BUILT app:
REM   - backend  : node dist\index.js          (:5000)
REM   - frontend : npx serve dist -l 3000 -s    (:3000)
REM The Cloudflare tunnel runs as its OWN Windows service (cloudflared) - NOT here.
REM This script does NOT build; deploys/builds are a manual step. Output is logged
REM to logs\ because there is no console at boot.
REM ================================================
setlocal
set ROOT=C:\PROJECTS\PRO-NHRCL
set PG_ISREADY="C:\Program Files\PostgreSQL\17\bin\pg_isready.exe"
if not exist "%ROOT%\logs" mkdir "%ROOT%\logs"
set LOG=%ROOT%\logs\boot.log

echo [%DATE% %TIME%] boot-start invoked >> "%LOG%"

REM --- Wait up to ~60s for PostgreSQL to accept connections (service may still be starting) ---
set PGREADY=
for /l %%i in (1,1,30) do (
    %PG_ISREADY% -h localhost -p 5432 >nul 2>&1
    if not errorlevel 1 ( set PGREADY=1 & goto :pgok )
    timeout /t 2 /nobreak >nul
)
:pgok
if defined PGREADY (
    echo [%DATE% %TIME%] postgres ready >> "%LOG%"
) else (
    echo [%DATE% %TIME%] WARN postgres not ready after 60s, starting backend anyway >> "%LOG%"
)

REM --- Backend --- now runs as the "PROTECTHER-Backend" Windows service
REM (Automatic start + auto-restart on crash; installed via setup-backend-service.ps1).
REM boot-start.bat NO LONGER launches the backend, to avoid a double-bind on :5000.
REM To revert to the old way: node service\uninstall-backend-service.js, then re-add a
REM `start ... node dist\index.js` block here.
echo [%DATE% %TIME%] backend handled by PROTECTHER-Backend service (not started here) >> "%LOG%"

REM --- Frontend (skip if :3000 already listening) ---
netstat -ano | findstr ":3000 " | findstr LISTENING >nul 2>&1
if errorlevel 1 (
    echo [%DATE% %TIME%] starting frontend >> "%LOG%"
    cd /d "%ROOT%\frontend"
    start "PROTECTHER Frontend" /min cmd /c "npx serve dist -l 3000 -s >> ""%ROOT%\logs\boot-frontend.log"" 2>&1"
) else (
    echo [%DATE% %TIME%] frontend already running on :3000, skipping >> "%LOG%"
)

REM --- Cloudflare tunnel FALLBACK ---
REM Preferred: the "cloudflared" Windows service (installed by setup-autostart.ps1)
REM runs the tunnel. But if that service isn't running (not installed, or failed),
REM start the tunnel here so the site is still reachable after an unattended reboot.
sc query cloudflared 2>nul | findstr /i "RUNNING" >nul 2>&1
if not errorlevel 1 (
    echo [%DATE% %TIME%] cloudflared service running, not starting tunnel here >> "%LOG%"
) else (
    tasklist /fi "imagename eq cloudflared.exe" 2>nul | findstr /i "cloudflared.exe" >nul 2>&1
    if not errorlevel 1 (
        echo [%DATE% %TIME%] cloudflared.exe already running, skipping >> "%LOG%"
    ) else (
        echo [%DATE% %TIME%] no cloudflared service/process - starting tunnel as fallback >> "%LOG%"
        start "PROTECTHER Tunnel" /min cmd /c "C:\Users\IT\Downloads\cloudflared.exe tunnel run mahsr-safety >> ""%ROOT%\logs\boot-tunnel.log"" 2>&1"
    )
)

echo [%DATE% %TIME%] boot-start done >> "%LOG%"
endlocal

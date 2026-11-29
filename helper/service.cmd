@echo off
rem BiliHelper control entry (keep this file ASCII-only: cmd reads it as GBK)
rem   service.cmd                     show status
rem   service.cmd install             enable autostart + start now
rem   service.cmd start               start
rem   service.cmd stop                stop
rem   service.cmd restart             restart
rem   service.cmd log                 tail log
rem   service.cmd open                open output folder
rem   service.cmd autostart on^|off    toggle autostart
rem   service.cmd uninstall           disable autostart + stop
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "NODE=%~dp0node.exe"
if not exist "%NODE%" set "NODE=node"

if "%~1"=="" goto :status

"%NODE%" "%~dp0service.js" %*
exit /b %ERRORLEVEL%

:status
"%NODE%" "%~dp0service.js" status
echo.
echo Commands: install ^| start ^| stop ^| restart ^| status ^| log ^| open ^| autostart on^|off ^| uninstall
pause
exit /b 0

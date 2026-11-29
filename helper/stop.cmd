@echo off
rem Double-click me: stop the helper
chcp 65001 >nul
cd /d "%~dp0"
call "%~dp0service.cmd" stop
echo.
pause

@echo off
rem Double-click me: enable autostart + start the helper right now
chcp 65001 >nul
cd /d "%~dp0"
call "%~dp0service.cmd" install
echo.
pause

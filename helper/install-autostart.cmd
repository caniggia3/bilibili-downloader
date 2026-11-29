@echo off
rem Kept for compatibility: now just calls service.cmd install
chcp 65001 >nul
cd /d "%~dp0"
call "%~dp0service.cmd" install
echo.
pause

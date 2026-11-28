@echo off
setlocal
cd /d "%~dp0"
set "NODE=%~dp0node.exe"
if not exist "%NODE%" set "NODE=node.exe"
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v BiliDownloadHelper /t REG_SZ /d "\"%NODE%\" \"%~dp0launch.js\"" /f >nul 2>&1
if errorlevel 1 (
  echo [FAIL] could not write registry Run key
  pause
  exit /b 1
)
echo [OK] autostart enabled
echo      "%NODE%" "%~dp0launch.js"
echo.
echo The helper will start automatically next time you log in.
pause

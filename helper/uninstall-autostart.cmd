@echo off
setlocal
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v BiliDownloadHelper /f >nul 2>&1
if errorlevel 1 (
  echo [INFO] autostart entry not found
) else (
  echo [OK] autostart removed
)
pause

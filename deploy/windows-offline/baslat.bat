@echo off
chcp 65001 >nul
setlocal
echo ========================================================================
echo   Agro-Biotech LIMS — Windows Cevrimdisi Baslatici (Offline Launcher)
echo ========================================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0baslat.ps1"
if errorlevel 1 (
  echo.
  echo [HATA] Baslatma sirasinda bir sorun olustu. Yukaridaki mesaji inceleyin.
  pause
  exit /b 1
)
endlocal

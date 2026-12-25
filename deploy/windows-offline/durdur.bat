@echo off
chcp 65001 >nul
setlocal
echo ========================================================================
echo   Agro-Biotech LIMS — Guvenli Durdurma (Verileriniz Korunur)
echo ========================================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$dir = '%~dp0'.TrimEnd('\');" ^
  "$root = $dir; if (-not (Test-Path -LiteralPath (Join-Path $root 'docker-compose.prod.yml'))) { $root = Split-Path -Parent (Split-Path -Parent $dir) };" ^
  "$override = Join-Path $dir 'docker-compose.windows.override.yml'; if (-not (Test-Path -LiteralPath $override)) { $override = Join-Path $root 'deploy\windows-offline\docker-compose.windows.override.yml' };" ^
  "$eng = if (Get-Command docker -ErrorAction SilentlyContinue) { (Get-Command docker).Source } elseif (Get-Command podman -ErrorAction SilentlyContinue) { (Get-Command podman).Source } else { throw 'Docker veya Podman bulunamadi.' };" ^
  "& $eng compose -f (Join-Path $root 'docker-compose.prod.yml') -f $override --env-file (Join-Path $root '.env') stop;" ^
  "Write-Host 'Servisler durduruldu. PostgreSQL ve dosya verileriniz (volumes) korundu.' -ForegroundColor Green"
if errorlevel 1 (
  echo [HATA] Durdurma sirasinda bir sorun olustu.
  pause
  exit /b 1
)
pause
endlocal

@echo off
chcp 65001 >nul
setlocal
echo ========================================================================
echo   Agro-Biotech LIMS — Yerel PostgreSQL Yedekleme (pg_dump)
echo ========================================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$dir = '%~dp0'.TrimEnd('\');" ^
  "$root = $dir; if (-not (Test-Path -LiteralPath (Join-Path $root 'docker-compose.prod.yml'))) { $root = Split-Path -Parent (Split-Path -Parent $dir) };" ^
  "$envFile = Join-Path $root '.env';" ^
  "$backupsDir = Join-Path $root 'backups';" ^
  "New-Item -ItemType Directory -Force -Path $backupsDir | Out-Null;" ^
  "$pgUser = 'postgres'; $pgDb = 'agro_lims_prod';" ^
  "if (Test-Path -LiteralPath $envFile) { foreach ($line in Get-Content -LiteralPath $envFile) { if ($line -match '^POSTGRES_SUPERUSER=(.+)$') { $pgUser = $Matches[1].Trim() } elseif ($line -match '^POSTGRES_DB=(.+)$') { $pgDb = $Matches[1].Trim() } } };" ^
  "$eng = if (Get-Command docker -ErrorAction SilentlyContinue) { (Get-Command docker).Source } elseif (Get-Command podman -ErrorAction SilentlyContinue) { (Get-Command podman).Source } else { throw 'Docker veya Podman bulunamadi.' };" ^
  "$stamp = Get-Date -Format 'yyyyMMdd-HHmmss';" ^
  "$outFile = Join-Path $backupsDir ('agro-lims-backup-' + $stamp + '.dump');" ^
  "$tmpInContainer = '/tmp/agro-lims-' + $stamp + '.dump';" ^
  "& $eng exec agro-lims-postgres-prod pg_dump -U $pgUser -d $pgDb -Fc -f $tmpInContainer;" ^
  "if ($LASTEXITCODE -ne 0) { throw 'pg_dump basarisiz oldu. Uygulamanin acik oldugundan emin olun.' };" ^
  "& $eng cp ('agro-lims-postgres-prod:' + $tmpInContainer) $outFile;" ^
  "& $eng exec agro-lims-postgres-prod rm -f $tmpInContainer | Out-Null;" ^
  "$sizeBytes = (Get-Item -LiteralPath $outFile).Length;" ^
  "if ($sizeBytes -le 0) { throw 'Olusturulan yedek dosyasi bos (0 bayt).' };" ^
  "$sizeKb = [Math]::Round($sizeBytes / 1024, 1);" ^
  "Write-Host ('Yedekleme basarili: ' + $outFile + ' (' + $sizeKb + ' KB)') -ForegroundColor Green"
if errorlevel 1 (
  echo [HATA] Yedekleme basarisiz oldu.
  pause
  exit /b 1
)
pause
endlocal

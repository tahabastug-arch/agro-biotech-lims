$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = $ScriptDir
if (-not (Test-Path -LiteralPath (Join-Path $RootDir 'docker-compose.prod.yml'))) {
  $ParentDir = Split-Path -Parent (Split-Path -Parent $ScriptDir)
  if (Test-Path -LiteralPath (Join-Path $ParentDir 'docker-compose.prod.yml')) {
    $RootDir = $ParentDir
  }
}

$ComposeProd = Join-Path $RootDir 'docker-compose.prod.yml'
$ComposeOverride = Join-Path $ScriptDir 'docker-compose.windows.override.yml'
if (-not (Test-Path -LiteralPath $ComposeOverride)) {
  $ComposeOverride = Join-Path $RootDir 'deploy\windows-offline\docker-compose.windows.override.yml'
}
$EnvFile = Join-Path $RootDir '.env'
$ImagesDir = Join-Path $RootDir 'images'
$BackupsDir = Join-Path $RootDir 'backups'

function New-CryptoToken {
  param([int]$ByteLength = 24)
  $bytes = New-Object byte[] $ByteLength
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return ([Convert]::ToBase64String($bytes) -replace '\+', '-' -replace '/', '_' -replace '=', '')
}

function Find-ContainerEngine {
  $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
  if ($dockerCmd) {
    return @{ Name = 'docker'; Path = $dockerCmd.Source }
  }
  $podmanCmd = Get-Command podman -ErrorAction SilentlyContinue
  if ($podmanCmd) {
    return @{ Name = 'podman'; Path = $podmanCmd.Source }
  }
  return $null
}

Write-Host '[1/5] Konteyner motoru (Docker / Rancher Desktop / Podman) kontrol ediliyor...' -ForegroundColor Cyan
$Engine = Find-ContainerEngine
if (-not $Engine) {
  Write-Host ''
  Write-Host '[HATA / ERROR] Sistemde Docker veya Podman bulunamadi.' -ForegroundColor Red
  Write-Host '  TR: Kurumsal lisans engeli olmayan ucretsiz Rancher Desktop (https://rancherdesktop.io)'
  Write-Host '      veya Docker Desktop / Podman Desktop kurup acik biraktiktan sonra baslat.bat dosyasini yeniden calistirin.'
  Write-Host '  EN: Install free Rancher Desktop (https://rancherdesktop.io, no corporate licensing fees)'
  Write-Host '      or Docker Desktop / Podman Desktop, start it, and re-run baslat.bat.'
  exit 1
}

$EngineExe = $Engine.Path
$EngineName = $Engine.Name

try {
  & "$EngineExe" info *> $null
  if ($LASTEXITCODE -ne 0) { throw 'ENGINE_NOT_READY' }
} catch {
  Write-Host ''
  Write-Host "[HATA / ERROR] $EngineName kurulu ancak arka plan servisi calismiyor." -ForegroundColor Red
  Write-Host '  TR: Rancher Desktop (ucretsiz) veya Docker Desktop uygulamasini baslatin, hazir olmasini bekleyin ve tekrar deneyin.'
  Write-Host '  EN: Start Rancher Desktop (free) or Docker Desktop, wait until the engine is running, then retry.'
  exit 1
}

Write-Host "  -> Algilanan motor: $EngineName" -ForegroundColor Green

New-Item -ItemType Directory -Force -Path "$BackupsDir" | Out-Null

if (-not (Test-Path -LiteralPath "$EnvFile")) {
  Write-Host '[2/5] .env dosyasi bulunamadi; guclu rastgele parolalar ile yerel kurulum icin uretiliyor...' -ForegroundColor Cyan
  $SessionSecret = New-CryptoToken -ByteLength 32
  $CsrfSecret = New-CryptoToken -ByteLength 32
  $PgSuperPass = New-CryptoToken -ByteLength 24
  $OwnerPass = New-CryptoToken -ByteLength 24
  $AppPass = New-CryptoToken -ByteLength 24

  $EnvLines = @(
    '# Agro-Biotech LIMS — Otomatik Uretilen Yerel Windows Yapilandirmasi',
    'NODE_ENV=production',
    'DOMAIN_NAME=agro.localhost',
    'TLS_ACME_EMAIL=local@agro.localhost',
    'ALLOWED_ORIGINS=https://agro.localhost',
    'VITE_API_BASE_URL=/api/v1',
    'TRUST_PROXY=loopback,uniquelocal',
    'SESSION_COOKIE_NAME=lims_session',
    'SESSION_TTL_HOURS=12',
    "SESSION_SECRET=$SessionSecret",
    "CSRF_SECRET=$CsrfSecret",
    'POSTGRES_DB=agro_lims_prod',
    'POSTGRES_SUPERUSER=postgres',
    "POSTGRES_SUPERUSER_PASSWORD=$PgSuperPass",
    "LIMS_OWNER_PASSWORD=$OwnerPass",
    "LIMS_APP_PASSWORD=$AppPass",
    "DATABASE_APP_URL=postgres://lims_app:${AppPass}@postgres:5432/agro_lims_prod",
    "DATABASE_MIGRATE_URL=postgres://lims_owner:${OwnerPass}@postgres:5432/agro_lims_prod",
    'ENABLE_IN_PROCESS_WORKER=false',
    'WORKER_POLL_INTERVAL_MS=3000',
    'STORAGE_PROVIDER=local_fs',
    'STORAGE_LOCAL_ROOT=/app/.storage',
    'S3_ENDPOINT=',
    'S3_BUCKET=',
    'S3_REGION=us-east-1',
    'S3_ACCESS_KEY_ID=',
    'S3_SECRET_ACCESS_KEY=',
    'S3_FORCE_PATH_STYLE=true',
    'BACKUP_DIR=/var/backups/agro-lims',
    'BACKUP_RETENTION_DAYS=30',
    'BACKUP_OFFSITE_URI='
  )
  $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText("$EnvFile", (($EnvLines -join "`n") + "`n"), $Utf8NoBom)
  Write-Host '  -> .env guvenli sekilde olusturuldu (Agro-Biotech LIMS GNU AGPL-3.0 yerel kurulum hazir).' -ForegroundColor Green
} else {
  Write-Host '[2/5] Mevcut .env dosyasi kullaniliyor.' -ForegroundColor Cyan
}

$LoadedOfflineImages = $false
if (Test-Path -LiteralPath "$ImagesDir") {
  $ArchiveFiles = Get-ChildItem -LiteralPath "$ImagesDir" -File | Where-Object {
    $_.Name -like '*.tar' -or $_.Name -like '*.tar.gz'
  }
  if ($ArchiveFiles.Count -gt 0) {
    Write-Host "[3/5] Cevrimdisi imaj arsivleri yukleniyor ($($ArchiveFiles.Count) dosya)..." -ForegroundColor Cyan
    foreach ($Archive in $ArchiveFiles) {
      Write-Host "  -> Yukleniyor: $($Archive.Name)"
      & "$EngineExe" load -i "$($Archive.FullName)"
      if ($LASTEXITCODE -ne 0) {
        throw "Imaj arsivi yuklenemedi: $($Archive.Name)"
      }
    }
    $LoadedOfflineImages = $true
  } else {
    Write-Host '[3/5] images/ klasorunde arsiv bulunamadi; yerel/mevcut imajlar kullanilacak.' -ForegroundColor Yellow
  }
} else {
  Write-Host '[3/5] images/ klasoru bulunamadi; yerel/mevcut imajlar kullanilacak.' -ForegroundColor Yellow
}

Write-Host '[4/5] Agro-Biotech LIMS servisleri baslatiliyor...' -ForegroundColor Cyan
$ComposeArgs = @('compose', '-f', "$ComposeProd", '-f', "$ComposeOverride", '--env-file', "$EnvFile", 'up', '-d')
if ($LoadedOfflineImages) {
  $ComposeArgs += '--no-build'
}
& "$EngineExe" @ComposeArgs
if ($LASTEXITCODE -ne 0) {
  throw 'Servisler baslatilamadi. Port 80/443 cakismasi veya bellek yetersizligi olabilir.'
}

Write-Host '[5/5] Uygulama saglik kontrolu (/api/v1/health/ready) bekleniyor...' -ForegroundColor Cyan
$MaxWaitSeconds = 120
$Elapsed = 0
$Ready = $false
while ($Elapsed -lt $MaxWaitSeconds) {
  & "$EngineExe" exec agro-lims-backend-prod node -e "fetch('http://127.0.0.1:4000/api/v1/health/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" *> $null
  if ($LASTEXITCODE -eq 0) {
    $Ready = $true
    break
  }
  Start-Sleep -Seconds 3
  $Elapsed += 3
}

$DomainLine = Get-Content -LiteralPath "$EnvFile" | Where-Object { $_ -match '^DOMAIN_NAME=' } | Select-Object -First 1
$DomainName = if ($DomainLine) { ($DomainLine -split '=', 2)[1].Trim() } else { 'agro.localhost' }
$AppUrl = "https://$DomainName"

if ($Ready) {
  Write-Host ''
  Write-Host "Agro-Biotech LIMS hazir: $AppUrl" -ForegroundColor Green
  Write-Host 'Not: Yerel HTTPS sertifikasi tarayicida ilk acilista uyari gosterirse "Gelismis -> Devam et" secenegi ile gecebilirsiniz.'
  Start-Process "$AppUrl"
} else {
  Write-Host ''
  Write-Host "[UYARI] Servisler $MaxWaitSeconds saniye icinde hazir olmadi. Loglari gormek icin:" -ForegroundColor Yellow
  Write-Host "  $EngineName compose -f `"$ComposeProd`" -f `"$ComposeOverride`" logs --tail=50 backend"
  exit 1
}

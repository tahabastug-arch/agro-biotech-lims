# Geri Yükleme Sonrası Depolama Kurtarma Kilidi ve Operatör Runbook'u

> [!IMPORTANT]
> Bu kılavuz, Agro-Biotech LIMS yedek geri yükleme (`restorePlatformBackup`) işlemi sırasında PostgreSQL geri yüklemesinin başarılı olduğu ancak dosya deposu (`LocalFileStorageAdapter`) değişiminin hata veya süreç kesintisi nedeniyle tamamlanamadığı kısmi arıza durumlarında operatörlerin güvenli kurtarma adımlarını tanımlar.

---

## 1. Sorunun Nedeni ve Fail-Closed Kurtarma Kilidi

PostgreSQL veritabanı geri yüklemesi (`pg_restore --clean --if-exists --single-transaction --exit-on-error`) ile dosya sistemi nesnelerinin (`backend/.storage/...` veya yapılandırılmış `STORAGE_LOCAL_ROOT`) değiştirilmesi iki farklı depolama katmanında gerçekleştiğinden tek bir dağıtık atomik işlem (2PC) altında birleşemez.

Bu tutarsızlık penceresini yönetmek için sistem **kalıcı durum dosyası** kullanır:

- Durum dosyası: `<STORAGE_LOCAL_ROOT>/.restore-recovery-state.json` (dosya izni `0o600`, atomik geçici dosya + `chmod 0o600` + `fsync` + `rename` + üst dizin `fsync`)
- Aşamalar (`phase`):
  1. `db_restoring`: Ön hazırlık (`storage` staging) tamamlanmış, `pg_restore` başlatılmıştır.
  2. `storage_swapping`: `pg_restore` veritabanı işlemini tamamlamış, dosya deposu atomik adlandırma (`fs.rename`) aşamasına geçmiştir.
  3. `recovery_required`: Dosya deposu değişiminde hata oluşmuş (`failedPhase: "storage_swap"`) veya süreç `db_restoring`/`storage_swapping` aşamasındayken çökmüş ve açılışta yükseltilmiştir (`failedPhase: "interrupted_on_restart"`).

Açılışta `buildApp()` (`inspectAndInitializeRestoreRecoveryState()`), `<STORAGE_LOCAL_ROOT>/.restore-recovery-state.json` dosyasını okur:
- Dosya `db_restoring` veya `storage_swapping` aşamasında kalmışsa otomatik olarak `recovery_required` durumuna yükseltir, yarım kalan `.restore-staged-*` ve `.restore-prev-*` geçici dosyalarını temizler.
- Dosya bozuksa (`RESTORE_RECOVERY_STATE_CORRUPT`) veya sembolik bağlantıysa (`RESTORE_RECOVERY_STATE_SYMLINK`) sistem **fail-closed** davranarak kurtarma kilidini etkinleştirir.

---

## 2. Kurtarma Modunda Engellenen ve İzin Verilen İşlemler

Sistem kurtarma kilidindeyken (`RESTORE_RECOVERY_REQUIRED`, HTTP `503`) veritabanı ile dosya deposu arasındaki ek ayrışmayı önlemek için normal çalışma tamamen durdurulur:

### Engellenen İşlemler (`503 RESTORE_RECOVERY_REQUIRED`)
- Tüm veri okuma/yazma API uç noktaları (`/api/v1/samples`, `/api/v1/projects`, `/api/v1/datasets`, `/api/v1/experiments`, `/api/v1/eln`, `/api/v1/analyses`, `/api/v1/inventory`, `/api/v1/equipment`, `/api/v1/admin/*`, `/api/v1/workflows/*`)
- Dosya yükleme, yeni sürüm yükleme ve arşivleme (`POST /api/v1/ops/files`, `uploadAuthorizedFile`, `uploadNewFileVersion`, `archiveAuthorizedFile`)
- Yeni yedek alma (`POST /api/v1/ops/backups`, `createPlatformBackup`, `exportLimitedMetadataSnapshot`)
- Arka plan iş kuyruğu (`enqueueBackgroundJob` engellenir; `processNextBackgroundJob` ve worker döngüsü yeni iş almaz)

### Yalnızca Kurtarma İçin Açık Bırakılan Uç Noktalar
- Sağlık uç noktaları:
  - `GET /health/live` ve `GET /api/v1/health/live` -> `200` (`recoveryRequired: true` bayrağını bildirir)
  - `GET /health/ready` ve `GET /api/v1/health/ready` -> **`503`** (`status: "degraded"`, `recoveryRequired: true`)
  - Desktop orkestratörü (`desktop/src/orchestrator.ts`) `/health/ready` yanıtında `503` + `recoveryRequired: true` gördüğünde masaüstü arayüzünün açılmasına izin verir.
- Kimlik doğrulama ve statik masaüstü varlıkları: `/auth/*`, `GET /me`, `/`, `/assets/*`, `/version`
- Kurtarma API'leri (Platform Yöneticisi):
  - `GET /api/v1/ops/backups/recovery-status`
  - `GET /api/v1/ops/backups`
  - `POST /api/v1/ops/backups/:backupId/verify`
  - `POST /api/v1/ops/backups/:backupId/preflight`
  - `POST /api/v1/ops/backups/:backupId/restore`

---

## 3. Teşhis Adımları

1. **Hazırlık ve canlılık durumunu kontrol edin:**
   ```sh
   curl -sS http://127.0.0.1:4000/health/live
   curl -i -sS http://127.0.0.1:4000/health/ready
   ```
   `/health/ready` yanıtında `HTTP 503` ve `"recoveryRequired": true` görünüyorsa kurtarma kilidi etkindir.

2. **Platform Yöneticisi oturumuyla sterilize kurtarma durumunu sorgulayın:**
   ```sh
   curl -sS -b cookies.txt http://127.0.0.1:4000/api/v1/ops/backups/recovery-status
   ```
   Yanıtta şu alanlar yer alır (mutlak dosya sistemi yolları döndürülmez):
   - `recoveryRequired`: `true`
   - `phase`: `"recovery_required"`
   - `failedPhase`: `"storage_swap"` veya `"interrupted_on_restart"`
   - `backupId`: Arızalanan geri yüklemenin hedef yedeği
   - `safetyBackupId`: Geri yükleme öncesi otomatik alınmış ve doğrulanmış güvenlik yedeğinin kimliği
   - `safetyBackupAvailable`: `true` ise güvenli tam geri dönüş yedeği hazırdır
   - `errorCode` / `errorMessage`: Hata nedeni

3. **Güvenlik yedeğinin listede olduğunu doğrulayın:**
   ```sh
   curl -sS -b cookies.txt http://127.0.0.1:4000/api/v1/ops/backups
   ```

---

## 4. Kurtarma Prosedürü (Otomatik Güvenlik Yedeği ile)

> [!CAUTION]
> Geri yükleme işlemi kesintiden **önce** alınan tutarlı `safetyBackupId` görüntüsüne döner. Kurtarma modundayken aynı anda yeni bir güvenlik yedeği oluşturulmaz (`createSafetyBackup` varsayılanı kurtarma sırasında `false` olur ve ilk olaydaki `safetyBackupId` korunur). Durum değiştiren (`POST`) kurtarma çağrıları hem `ALLOWED_ORIGINS` ile eşleşen bir `Origin` başlığı hem de geçerli `X-CSRF-Token` başlığı gerektirir.

1. **Ön kontrol (`preflight`) çalıştırın:**
   ```sh
   curl -sS -X POST \
     -b cookies.txt \
     -H "Origin: <ALLOWED_ORIGIN>" \
     -H "X-CSRF-Token: <CSRF_TOKEN>" \
     "http://127.0.0.1:4000/api/v1/ops/backups/<SAFETY_BACKUP_ID>/preflight"
   ```
   Kontrol edin: `pgRestoreTocVerified: true`, `dbDumpSha256Verified: true`, `storageFilesSha256Verified: true`, `sufficientDiskSpace: true`, `issues: []`.

2. **Güvenlik yedeği ile tam geri yüklemeyi başlatın:**
   ```sh
   curl -sS -X POST \
     -b cookies.txt \
     -H "Origin: <ALLOWED_ORIGIN>" \
     -H "X-CSRF-Token: <CSRF_TOKEN>" \
     -H "Content-Type: application/json" \
     -d '{"confirmOverwrite": true}' \
     "http://127.0.0.1:4000/api/v1/ops/backups/<SAFETY_BACKUP_ID>/restore"
   ```
   - `PG_RESTORE` tekil işlemde (`--single-transaction --exit-on-error`) veritabanını geri yükler.
   - Tüm depolama nesneleri yeniden doğrulanıp yerlerine taşındıktan sonra `.restore-recovery-state.json` kilidi kaldırılır.

3. **Normal çalışmaya dönüşü doğrulayın:**
   - `GET /health/ready` -> `200 OK` (`status: "ready"`, `recoveryRequired: false`)
   - `GET /api/v1/ops/backups/recovery-status` -> `recoveryRequired: false`
   - Örnek bir proje/örnek listesi (`GET /api/v1/samples`) ile normal işleyişin döndüğünü teyit edin.

---

## 5. Kurtarma Denemesi Tekrar Başarısız Olursa

Bir kurtarma denemesi sırasında hata oluşursa (örneğin disk alanı yetersizse, dosya izni hatası varsa veya hedef arşiv bozuksa):
- Sistem kurtarma kilidini (`recovery_required`) **kesinlikle kaldırmaz**.
- Olay başlangıcındaki özgün `safetyBackupId` değerini korur (`executeBackupInternal` kilitteyken üzerine yeni/bozuk güvenlik yedeği yazılmaz).

Yapılacaklar:
1. Boş disk alanını ve hedef dosya deposu izinlerini kontrol edin (`df -h`, `<STORAGE_LOCAL_ROOT>` yazma izinleri, sembolik bağlantı olup olmadığı).
2. Yedek arşiv bütünlüğünü doğrulayın (`POST /api/v1/ops/backups/<SAFETY_BACKUP_ID>/verify`).
3. Sorun çözüldükten sonra `POST /api/v1/ops/backups/<SAFETY_BACKUP_ID>/restore` isteğini yeniden çalıştırın.

---

## 6. Çevrimdışı / Acil Manuel Geri Dönüş (Tüm Otomatik Yedekler Ulaşılamazsa)

Eğer güvenlik yedeği de hasarlıysa veya `.restore-recovery-state.json` bozuk/sembolik bağlantı hatası (`RESTORE_RECOVERY_STATE_CORRUPT` / `RESTORE_RECOVERY_STATE_SYMLINK`) veriyorsa:
1. API ve masaüstü süreçlerini durdurun; eşzamanlı yazma olmadığından emin olun.
2. Doğrulanmış en son harici/yerel tam yedeği (`manifest.json` + `db.dump` + `storage/`) geçici bir dizinde `sha256sum`/`shasum -a 256` ve `pg_restore --list db.dump` ile doğrulayın.
3. PostgreSQL veritabanını `pg_restore --clean --if-exists --single-transaction --exit-on-error` ile geri yükleyin ve `storage/` içeriğini veritabanındaki `stored_file_versions.storage_key` kayıtlarıyla karşılaştırarak geri yükleyin.
4. Veritabanı ile dosya deposunun `SHA-256` ve sürüm sayılarının birebir eşleştiğini doğruladıktan **sonra** yalnızca operatör onayıyla `<STORAGE_LOCAL_ROOT>/.restore-recovery-state.json` dosyasını kaldırıp uygulamayı başlatın.

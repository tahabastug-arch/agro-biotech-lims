# Agro-Biotech LIMS — Operasyonel Altyapı ve Sistem Güvenilirliği

## 1. Operasyonel Mimari
- **Uygulama**: Fastify v5 + TypeScript (`backend/src/index.ts`, `backend/src/app.ts`) — sıfır R bağımlılıklı saf LIMS çekirdeği
- **Veritabanı**: PostgreSQL 16 (`001`–`031` sürümlü SQL migration; `lims_owner` migration/SECURITY DEFINER sahibi, `lims_app` en az ayrıcalıklı çalışma rolü, tüm tenant tablolarında `ENABLE + FORCE ROW LEVEL SECURITY`)
- **Operasyonel Modül**: `backend/src/modules/ops/` (`storage.adapter.ts`, `files.service.ts`, `jobs.service.ts`, `logger.ts`, `backup.service.ts`, `diagnostics.service.ts`, `ops.routes.ts`)

## 2. Dosya Depolama Mimarisi
- Dosyalar doğrudan PostgreSQL `bytea` sütunları yerine `StorageAdapter` soyutlaması üzerinden saklanır (`stored_files` ve değişmez `stored_file_versions`).
- **Mevcut Sağlayıcı**: `LocalFileStorageAdapter` (`STORAGE_LOCAL_ROOT`, varsayılan `.storage/`). Dosya yolları tahmin edilemeyen UUID anahtarları (`<labId>/<yyyy-mm>/<uuid>.bin`) kullanır; doğrudan disk yoluyla erişim yoktur, tüm indirmeler backend yetkilendirmesi ve SHA-256 doğrulaması üzerinden yapılır.
- **Doğrulama**: Magic-byte + beyan edilen MIME türü karşılaştırması, çalıştırılabilir ikili dosya engellemesi (MZ/ELF/Mach-O) ve 25 MB boyut sınırı uygulanır.
- **S3 Uyumlu Depolama**: `StorageAdapter` arayüzü S3 uyumlu geçiş için hazırdır; ancak mevcut ortamda `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID` yapılandırılmamıştır.

## 3. Arka Plan Görev Sistemi
- Harici Redis bağımlılığı eklemeden PostgreSQL üzerinde `FOR UPDATE SKIP LOCKED` ve `SECURITY DEFINER` (`ops_claim_next_job`, `ops_complete_job`, `ops_fail_job`, `ops_recover_stale_running_jobs`) ile çalışır.
- **Özellikler**: Kuyruğa ekleme, idempotency anahtarı ile tekilleştirme, ilerleme takibi, zaman aşımı (`timeout_ms`), kontrollü yeniden deneme (`max_attempts`), iptal/manuel yeniden çalıştırma, değişmez olay geçmişi (`background_job_events`) ve başlangıçta yarım kalan görev kurtarma.
- **Sıfır R Bağımlılığı ve Veri Özeti Mimarisi**: Platform harici R çalışma zamanı veya ayrı bir R işçi konteyneri kullanmaz. Tanımlayıcı veri özeti hesaplamaları, inline SVG grafikler ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımları doğrudan TypeScript + PostgreSQL üzerinde yürütülür; geçmiş istatistiksel analiz kayıtları `031` migration sonrası salt-okunur arşiv/provenance uyumluluğuyla korunur.

## 4. Sistem Sağlık Kontrolleri ve Tanılama
- **Liveness**: `GET /health/live` (süreç canlılığı)
- **Readiness**: `GET /health/ready` (PostgreSQL bağlantısı + `schema_migrations` + depolama yazılabilirliği)
- **Yönetici Tanılaması**: `GET /api/v1/ops/diagnostics` (yalnızca `platform_admin`, `lab_admin`, `principal_investigator`; parola, token ve bağlantı dizeleri kesinlikle döndürülmez)

## 5. Merkezi Loglama ve Hata Takibi
- Yapılandırılmış operasyonel loglar `system_logs` tablosunda tutulur (`audit_logs` güvenlik denetim kayıtlarından ayrıdır).
- `sanitizeLogMetadata` / `sanitizeLogString` ile parola, token, cookie, CSRF ve PostgreSQL bağlantı dizeleri maskelenir.
- `fatal` hatalar veya 10 dakika içinde 3 kez tekrarlanan hatalar otomatik olarak `admin_notifications` tablosuna yükseltilir.

## 6. Veritabanı Yedekleme ve Kurtarma
- **Üretim Scriptleri**: `scripts/backup.sh` (`pg_dump --format=custom`) ve `scripts/restore-verify.sh` (`pg_restore` ile yalnızca ayrı bir test veritabanına doğrulama).
- **Uygulama İçi Mantıksal Yedekleme**: `POST /api/v1/ops/backups` ve `POST /api/v1/ops/backups/:id/verify` ile tutarlı anlık görüntü + dosya depolama paketi + SHA-256 manifesti üretilir.
- **Önemli Uyarı**:
  - Yedeklerin yalnızca uygulama sunucusuyla aynı diskte tutulması tek başına güvenli değildir; üretimde harici (off-site / S3) hedefe replikasyon yapılmalıdır.
  - Kurtarma prosedürü asla canlı veritabanına otomatik uygulanmaz; önce ayrı bir test veritabanında doğrulanır.

## 7. Geliştirme ve Üretim Geçişi Notları
- **Geliştirme Ortamı**: `npm run db:migrate`, `npm run dev:backend`, `npm run dev:frontend`.
- **Üretim Ortamı Ön Koşulları**:
  1. Veritabanı yedekleme ve kurtarma betikleri için hedef ortamda PostgreSQL 16+ uyumlu `pg_dump` ve `pg_restore` CLI araçları bulunmalıdır (macOS `.app` paketinde gömülü olarak gelir).
  2. Harici (off-site) yedekleme hedefi (`BACKUP_OFFSITE_URI`) ve isteğe bağlı S3 uyumlu nesne depolama (`S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`) kurum altyapısına göre `.env.production` içinde yapılandırılır.

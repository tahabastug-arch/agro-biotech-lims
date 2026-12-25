# Agro-Biotech LIMS — Linux Üretim Sunucusu Teslim Kılavuzu (`PRODUCTION_HANDOFF.md`)

**Sürüm Adayı:** `1.0.0-rc.6`  
**Lisans:** GNU Affero General Public License v3.0 (`AGPL-3.0-only`) — sınırsız, açık kaynak, yerel-öncelikli LIMS  
**Kaynak Kod & Sürümler:** https://github.com/tahabastug-arch/agro-biotech-lims · https://github.com/tahabastug-arch/agro-biotech-lims/releases  
**Canlı Vitrin:** https://lims.tahabastug.com

Bu doküman, `agro-biotech-lims` platformunu ilk kez bir Linux üretim sunucusuna kuracak sistem yöneticisi için uçtan uca kurulum, doğrulama, yedekleme ve işletim adımlarını içerir.

---

## 1. Önerilen Linux Sunucu ve Kaynak Gereksinimleri *(Tahmini)*

> **Not:** Aşağıdaki CPU, RAM ve disk değerleri laboratuvar ölçeği için **tahmini** başlangıç önerileridir; gerçek yük altında ölçülmüş performans verisi değildir.

- **İşletim Sistemi:** Ubuntu 22.04 / 24.04 LTS veya Debian 12 (x86_64 veya arm64)
- **Asgari / Önerilen Kaynaklar *(Tahmini)*:**
  - **CPU:** 2 vCPU asgari, 4 vCPU önerilen (sıfır R bağımlılığı; tanımlayıcı veri özeti ve `tidy` dışa aktarım doğrudan API/PostgreSQL üzerinde çalışır)
  - **RAM:** 4 GB asgari, 8 GB önerilen
  - **Disk:** 40 GB+ SSD/NVMe (işletim sistemi + Docker imajları + PostgreSQL `pgdata_prod` + yüklenen dosyalar `storage_data_prod` + yerel yedekler)
- **Gerekli Yazılımlar:**
  - Docker Engine `>= 24.0`
  - Docker Compose v2 (`docker compose`)
  - `openssl`, `curl`, `bash` (ve sunucu düzeyinde `scripts/backup.sh` çalıştırılacaksa `postgresql-client` / `pg_dump`, `pg_restore`)

### 1.1. Referans Yük ve Performans Ölçüm Özeti (`npm run bench:load`, Yerel `embedded-postgres`)

> **Ölçüm Kapsamı ve Sınırları:**
> 1. Aşağıdaki veriler canlı bir Linux üretim sunucusu yük testi **değildir**; yerel `embedded-postgres` + gerçek Fastify üzerinde `BENCH_SCALE=standard npm run bench:load` ile alınan tekrarlanabilir referans ölçümleridir.
> 2. Platform sıfır R bağımlılığı ile çalışır; temel tanımlayıcı veri özeti (TypeScript + PostgreSQL), inline SVG grafikler ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı harici bir analiz işçisi konteyneri gerektirmez.

- **Ölçüm Tarihi:** `2026-12-21T20:13:36Z` (`BENCH_SCALE=standard`, `028` RLS/indeks optimizasyonu, `rlsLeakCount = 0`, `error5xxCount = 0`)
- **Ölçüm Donanımı / Ortamı:** Apple M1 Pro (8 çekirdek), 16 GB RAM, `darwin/arm64` (27.3.0), Node `v22.20.0`, PostgreSQL `18.4`, API DB Pool `max = 10`

**Senaryo 1 — Çoklu Laboratuvar RLS Altında Eşzamanlı API Yükü (3 Lab, 300'er İstek, %75 Okuma / %25 Yazma):**

| Eşzamanlılık | Throughput (req/s) | 5xx / RLS Kaçak | Tepe Pool Wait | Tepe Node RSS (MB) | Event Loop p99 (ms) | `GET /samples` p50 / p95 / p99 (ms) | `POST /samples` p50 / p95 / p99 (ms) |
| ---: | ---: | :---: | ---: | ---: | ---: | :---: | :---: |
| `10` | `321.20` | `0 / 0` | `0` | `236.67` | `15.09` | `29.27 / 56.04 / 83.86` | `26.95 / 78.43 / 90.88` |
| `25` | `383.10` | `0 / 0` | `15` | `241.44` | `12.66` | `62.24 / 85.64 / 95.63` | `59.59 / 74.17 / 84.96` |

*(Not: `concurrency=25` altında diğer uç noktalar — `GET /experiments` p95 `80.86 ms`, `GET /datasets` p95 `81.54 ms`, `GET /admin/audit-logs` p95 `96.45 ms`; `pool.waitingCount` tepe `15` değeri `max=10` havuzunun doygunluk eşiğini gösterir.)*

**Senaryo 2 — Büyük Veri Hacmi, Disk Büyümesi ve `EXPLAIN (ANALYZE, BUFFERS)` (`samples=10.215`, `experiments=2.016`, `datasets=1.011`, `observations=20.001`, `audit_logs=50.161`, `job_events=5.001`):**
- **Disk Büyümesi:** Toplam veritabanı **`61.63 MB`** (`audit_logs=22.65 MB`, `dataset_observations=8.61 MB`, `samples=7.56 MB`, `experiments=1.95 MB`, `background_job_events=1.69 MB`, `scientific_datasets=0.68 MB`).
- **`EXPLAIN (ANALYZE, BUFFERS)` Plan Özeti (`lims_app` RLS altında, `028` RLS/indeks optimizasyonuyla):**
  - `background_job_events_general`: **`0.56 ms`** (`Index Scan` — `idx_background_job_events_created_at`, Seq Scan: Hayır; öncesi `937.40 ms` `Seq Scan`)
  - `experiments_default_sort`: **`0.67 ms`** (`Index Scan` — `idx_experiments_lab_created_nl_code`, Seq Scan: Hayır; öncesi `717.25 ms`)
  - `audit_logs_platform_admin_page1`: **`1.57 ms`** (`Index Scan` — `idx_audit_logs_created_at`, Seq Scan: Hayır)
  - `samples_page1` / `samples_offset_3000`: **`1.81 ms` / `2.00 ms`** (`Index Scan` — `idx_samples_lab_created_nl_code` / `idx_samples_lab_scope`, Seq Scan: Hayır; öncesi `4745.78 ms` / `4742.98 ms`)
  - `scientific_datasets_default_sort`: **`7.43 ms`** (`Index Scan` — `idx_scientific_datasets_lab_created_at`, Seq Scan: Hayır; öncesi `21.14 ms`)
  - `audit_logs_lab_admin_page1`: **`18.36 ms`** (`Index Scan` — `idx_audit_logs_created_at`, Seq Scan: Hayır)
  - `audit_logs_platform_admin_offset_10000`: **`639.90 ms`** (`Index Scan` — `idx_audit_logs_created_at`)
  - Büyük hacimli HTTP uç noktaları (p95): `GET /ops/job-events` **`8.04 ms`**, `GET /experiments` **`20.03 ms`**, `GET /samples (page 1)` **`22.12 ms`**, `GET /samples (page 151)` **`28.48 ms`**, `GET /admin/audit-logs (platform_admin)` `3311.82 ms`, `GET /datasets` `5393.63 ms`, `GET /admin/audit-logs (lab_admin)` `12986.25 ms`.

---

## 2. Sunucuya Taşınacak Dosyalar

Başka bir Linux sunucusuna taşırken yalnızca aşağıdaki kaynak ve dağıtım dosyaları yeterlidir (`.env.production`, `.pgdata/`, `.storage/`, `.backups/`, `node_modules/` taşınmaz):
- `package.json`, `package-lock.json`, `tsconfig.base.json`
- `backend/` (`src/`, `migrations/`, `package.json`, `tsconfig.json`, `Dockerfile`)
- `frontend/` (`src/`, `index.html`, `package.json`, `tsconfig.json`, `vite.config.ts`, `Dockerfile`)
- `deploy/` (`caddy/Caddyfile`, `nginx/frontend.conf`)
- `scripts/` (`docker-init-db.sh`, `backup.sh`, `restore-verify.sh`, `deployment-preflight.sh`, `release-verify.sh`, `create-release-manifest.sh`)
- `docker-compose.prod.yml`, `.dockerignore`, `.env.production.example`, `DEPLOYMENT.md`, `PRODUCTION_HANDOFF.md`

---

## 3. DNS ve Firewall Yapılandırması

1. Alan adınız için (ör. `lims.kurumunuz.org`) DNS `A` (ve varsa `AAAA`) kaydını sunucunun genel IP adresine yönlendirin.
2. Sunucu güvenlik duvarında (`ufw` / bulut Security Group):
   - **Açık portlar:** `80/tcp` (ACME doğrulama + HTTPS yönlendirme), `443/tcp` ve `443/udp` (HTTPS / HTTP3), ayrıca yönetim için kısıtlı IP'den `22/tcp` (SSH).
   - **Kapalı port:** PostgreSQL (`5432`) **kesinlikle dış ağa açılmamalıdır**. `docker-compose.prod.yml` içinde `postgres` yalnızca `internal: true` Docker ağındadır ve host portuna bağlanmaz.

---

## 4. Secret Üretimi ve `.env.production` Oluşturulması

```bash
cp .env.production.example .env.production
chmod 600 .env.production
```

Her biri için benzersiz rastgele değer üretip `.env.production` içine yazın:
```bash
openssl rand -base64 32   # SESSION_SECRET
openssl rand -base64 32   # CSRF_SECRET
openssl rand -base64 24   # POSTGRES_SUPERUSER_PASSWORD
openssl rand -base64 24   # LIMS_OWNER_PASSWORD (migration rolü)
openssl rand -base64 24   # LIMS_APP_PASSWORD (çalışma zamanı RLS rolü — owner ile farklı olmalı)
```

Ayrıca `.env.production` içinde şunları gerçek değerlerle güncelleyin:
- `DOMAIN_NAME=lims.kurumunuz.org`
- `TLS_ACME_EMAIL=devops@kurumunuz.org`
- `ALLOWED_ORIGINS=https://lims.kurumunuz.org`
- `TRUST_PROXY=loopback,uniquelocal` (üretimde `true` veya `*` kesinlikle kullanmayın)
- `DATABASE_APP_URL` ve `DATABASE_MIGRATE_URL` içindeki parolalar

---

## 5. Preflight Kontrolü

Kuruluma başlamadan önce tüm ön koşulları doğrulayın (`FAIL: 0` olmalıdır):
```bash
./scripts/deployment-preflight.sh .env.production
```

---

## 6. İmajların Derlenmesi, İlk Migration ve Platform Yöneticisi

```bash
# 1. Üretim imajlarını derle
docker compose -f docker-compose.prod.yml --env-file .env.production build --pull

# 2. PostgreSQL'i başlat ve sağlıklı olmasını bekle
docker compose -f docker-compose.prod.yml --env-file .env.production up -d postgres

# 3. Tek seferlik migration (001..031) çalıştır
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm migrate

# 4. İlk platform yöneticisini ve başlangıç laboratuvarını oluştur (yalnızca ilk kurulumda)
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm \
  -e ADMIN_EMAIL="admin@kurumunuz.org" \
  -e ADMIN_FULL_NAME="Platform Yöneticisi" \
  -e ADMIN_PASSWORD="EnAz12KarakterGucluParola!" \
  -e LAB_CODE="LAB-01" \
  -e LAB_NAME="Ana Tarımsal Biyoteknoloji Laboratuvarı" \
  migrate node dist/db/bootstrap-admin.js
```

---

## 7. Servislerin Başlatılması, Health Check ve TLS Sertifikası

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
docker compose -f docker-compose.prod.yml ps
```

- **TLS Sertifikası:** Caddy (`reverse-proxy`) DNS yönlendirmesi doğruysa `80/443` üzerinden Let's Encrypt sertifikasını otomatik alır ve `caddy_data` volume'unda saklayarak yeniler.
- **Health Check Doğrulaması:**
  ```bash
  curl -fsS https://lims.kurumunuz.org/api/v1/health/live
  curl -fsS https://lims.kurumunuz.org/api/v1/health/ready
  curl -fsS https://lims.kurumunuz.org/api/v1/version
  ```

---

## 8. İlk Yedekleme ve İzole Restore Testi

> **Kritik Not:** PostgreSQL yedeği (`database.dump`) ile dosya depolama yedeği (`storage_data_prod` veya S3) **birlikte** alınmalıdır; yalnızca veritabanı yedeği yüklenmiş dosyaları ve ekleri kurtarmaz.

1. İlk yedeği alın (`scripts/backup.sh` veya `docker compose exec postgres pg_dump` + `storage_data_prod` tar arşivi) ve `BACKUP_OFFSITE_URI` ile sunucu dışına aktarın.
2. Yedek bütünlüğünü **canlı veritabanına değil**, izole bir test veritabanına geri yükleyerek doğrulayın:
   ```bash
   TEST_RESTORE_DATABASE_URL="postgres://lims_owner:PAROLA@127.0.0.1:5433/agro_lims_restore_test" \
     ./scripts/restore-verify.sh /var/backups/agro-lims/pg-ZAMAN_DAMGASI
   ```

---

## 9. Güncelleme ve Rollback Sınırları

- **Güncelleme:** Yeni sürüm dosyaları sunucuya alındıktan sonra yedek alın → `deployment-preflight.sh` çalıştırın → `build` → `run --rm migrate` → `up -d --no-deps backend frontend`.
- **Rollback Sınırları:** Veritabanı şeması (`001`–`031`+) ileri yönlü migration ile güncellendikten sonra yalnızca eski uygulama konteynerine dönmek **her zaman güvenli değildir**. Yeni bir migration uygulanmışsa ve geriye dönük şema uyumluluğu doğrulanmadıysa, güncelleme öncesi alınan `database.dump` + `storage.tar.gz` yedeğinden tam geri yükleme yapılmalıdır.

---

## 10. Log İnceleme, Disk Doluluğu ve Sistem Tanı Takibi

- **Loglar:** `docker compose -f docker-compose.prod.yml logs -f --tail=100 backend reverse-proxy`
- **Disk Doluluğu & Volume Takibi:** `df -h` ve `docker system df -v` ile `pgdata_prod` / `storage_data_prod` doluluğunu izleyin.
- **Sistem Tanı Ekranı:** `platform_admin` hesabıyla arayüzdeki **Sistem Operasyonları** sekmesinden veya `GET /api/v1/ops/diagnostics` üzerinden bekleyen/başarısız iş sayısını, HTTP `5xx` hata oranını, p95 yanıt süresini, DB bağlantı havuzu durumunu ve son yedekleme durumunu düzenli kontrol edin.

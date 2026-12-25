# Agro-Biotech LIMS — Üretim Dağıtım ve İşletim Kılavuzu (`DEPLOYMENT.md`)

**Sürüm:** `1.0.0-rc.7`  
**Lisans:** GNU Affero General Public License v3.0 (`AGPL-3.0-only`) — sınırsız, açık kaynak, yerel-öncelikli LIMS  
**Kaynak Kod & Sürümler:** https://github.com/tahabastug-arch/agro-biotech-lims · https://github.com/tahabastug-arch/agro-biotech-lims/releases  
**Canlı Vitrin:** https://lims.tahabastug.com

Bu doküman, `agro-biotech-lims` platformunun üretim ortamında konteyner tabanlı (Docker/Web) olarak kurulması, başlatılması, yedeklenmesi, güncellenmesi ve sorun giderilmesi için hazırlanmıştır. Geliştirme ortamı kurulumu ve macOS arm64 Electron masaüstü paketleme adımları için [README.md](./README.md) dosyasına bakın; üretim ve geliştirme ortamı adımları birbirinden ayrı tutulmalıdır. Tüm modüller, 14 bilimsel disiplin, QMS/CAPA, kullanıcı ve laboratuvar sayısı hiçbir ek lisans dosyası gerektirmeden sınırsız çalışır.

---

## 1. Gereksinimler

- **Sunucu / VM:** Linux x86_64 veya arm64 (en az 4 GB RAM, 2 vCPU, kalıcı disk).
- **Konteyner Çalışma Zamanı:** Docker Engine `>= 24.0` ve Docker Compose v2 (`docker compose`).
- **Ağ & DNS:** Alan adınızın (`DOMAIN_NAME`) sunucunun genel IP adresine yönlendirilmiş olması ve güvenlik duvarında yalnızca `80/tcp`, `443/tcp` ve `443/udp` portlarının açık olması (`5432` PostgreSQL portu dışarıya açılmamalıdır).

---

## 2. İlk Kurulum ve Ortam Değişkenleri

1. Depoyu sunucuya alın ve üretim ortam dosyasını oluşturun:
   ```bash
   cp .env.production.example .env.production
   chmod 600 .env.production
   ```
2. `.env.production` içinde şu alanları eksiksiz doldurun:
   - `DOMAIN_NAME` (ör. `lims.kurumunuz.org`) ve `TLS_ACME_EMAIL`
   - `ALLOWED_ORIGINS` (mutlaka `https://` ile başlamalıdır, ör. `https://lims.kurumunuz.org`)
   - `TRUST_PROXY` (`loopback,uniquelocal` veya ters vekil IP/CIDR adresi; `true` veya `*` üretimde reddedilir)

---

## 3. Secret Üretimi

Her gizli anahtar ve veritabanı parolası için en az 32 baytlık benzersiz rastgele değer üretin:

```bash
# SESSION_SECRET ve CSRF_SECRET için
openssl rand -base64 32

# POSTGRES_SUPERUSER_PASSWORD, LIMS_OWNER_PASSWORD ve LIMS_APP_PASSWORD için
openssl rand -base64 24
```

- `lims_owner` (migration) ve `lims_app` (çalışma zamanı RLS) parolaları mutlaka farklı olmalıdır.
- Gerçek secret değerlerini Git deposuna, Dockerfile'a veya kaynak koduna asla yazmayın.

---

## 4. Docker İmajlarının Oluşturulması

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production build --pull
```

Bu komut multi-stage build ile:
- `backend` (`runtime-api` hedefi): Yalnızca üretim Node bağımlılıkları, root olmayan `node` kullanıcısı. Sıfır R bağımlılığı ile TypeScript + PostgreSQL tabanlı tanımlayıcı veri özeti, inline SVG grafikler ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı doğrudan bu servis içinde çalışır.
- `frontend`: Vite üretim derlemesi + root olmayan `nginx-unprivileged` statik sunucusu.

---

## 5. PostgreSQL Başlatılması ve Migration Çalıştırılması

Üretimde migration işlemi çoklu backend replikaları tarafından eşzamanlı çalıştırılmaz; tek seferlik `migrate` servisi üzerinden sıralı yürütülür:

```bash
# 1. PostgreSQL'i başlat ve sağlıklı olmasını bekle
docker compose -f docker-compose.prod.yml --env-file .env.production up -d postgres

# 2. Tek seferlik migration servisini çalıştır (001..031)
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm migrate
```

Migration çıktısında `[migrations] Uygulanan migration dosyaları` veya `Veritabanı şeması güncel` mesajı doğrulanmalıdır.

---

## 6. İlk Platform Yöneticisinin Oluşturulması (`db:bootstrap-admin`)

`db:bootstrap-admin` otomatik başlangıç akışına gömülü değildir; ilk kurulumda açıkça bir kez çalıştırılır:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm \
  -e ADMIN_EMAIL="admin@kurumunuz.org" \
  -e ADMIN_FULL_NAME="Platform Yöneticisi" \
  -e ADMIN_PASSWORD="EnAz12KarakterGucluParola!" \
  -e LAB_CODE="LAB-01" \
  -e LAB_NAME="Ana Tarımsal Biyoteknoloji Laboratuvarı" \
  migrate node dist/db/bootstrap-admin.js
```

---

## 7. Tüm Servislerin Başlatılması

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

Başlatma sırası `docker-compose.prod.yml` içinde tanımlıdır:
`postgres (healthy)` → `migrate (completed_successfully)` → `backend (healthy)` & `frontend` → `reverse-proxy (Caddy)`.

---

## 8. TLS / HTTPS Sertifikası

- `reverse-proxy` (Caddy) `{$DOMAIN_NAME}` için Let's Encrypt / ACME üzerinden otomatik TLS sertifikası alır ve yeniler; HTTP (`80`) isteklerini otomatik olarak HTTPS (`443`) üzerine yönlendirir.
- Sertifika durumu `caddy_data` kalıcı volume'unda saklanır.
- Alan adı ve DNS kaydı tanımlanmadan gerçek HTTPS sertifikası alınamaz.

---

## 9. Health Check ve Logların İncelenmesi

```bash
# Konteyner durumları
docker compose -f docker-compose.prod.yml ps

# Backend canlılık ve hazırlık (veritabanı + depolama) kontrolü
docker compose -f docker-compose.prod.yml exec backend \
  node -e "fetch('http://127.0.0.1:4000/api/v1/health/ready').then(async r => { console.log(r.status, await r.text()); })"

# Servis logları
docker compose -f docker-compose.prod.yml logs -f backend reverse-proxy
```

---

## 10. Yedekleme (PostgreSQL + Dosya Depolama)

> **Önemli:** Yalnızca veritabanı yedeği bütün sistemi kurtarmaya yetmez. Yüklenen ham dosyalar, ekler ve üretilen rapor/dışa aktarım dosyaları `storage_data_prod` (veya S3 uyumlu depolama) üzerinde tutulduğundan **veritabanı dump'ı ile dosya depolama yedeği eşzamanlı alınmalıdır**.

```bash
# PostgreSQL dump + /app/.storage arşivi + SHA256SUMS üretimi
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T postgres \
  pg_dump --format=custom --no-owner --no-acl -U lims_owner agro_lims_prod > /var/backups/agro-lims/db-$(date -u +%Y%m%dT%H%M%SZ).dump
```

Tam otomasyon için sunucu üzerinde `scripts/backup.sh` betiği (`DATABASE_MIGRATE_URL`, `STORAGE_LOCAL_ROOT`, `BACKUP_RETENTION_DAYS=30`, `BACKUP_OFFSITE_URI=s3://...`) cron/systemd timer ile çalıştırılmalıdır.

---

## 11. Geri Yükleme ve Doğrulama

Geri yükleme doğrulaması **asla canlı veritabanı üzerinde test edilmez**; ayrı bir izole veritabanında doğrulanır:

```bash
TEST_RESTORE_DATABASE_URL="postgres://lims_owner:PAROLA@127.0.0.1:5433/agro_lims_restore_test" \
  ./scripts/restore-verify.sh /var/backups/agro-lims/pg-20261115T120000Z
```

Tam kurtarma için hem `database.dump` (`pg_restore`) hem de `storage.tar.gz` (veya S3 yedeği) geri yüklenmeli ve ardından `/api/v1/health/ready` ile dosya SHA-256 bütünlüğü doğrulanmalıdır.

---

## 12. Güncelleme, Geri Dönüş (Rollback) ve Secret Rotasyonu

### Mevcut Kurulumun Güncellenmesi
Güncelleme öncesi mutlaka güncel veritabanı + dosya yedeği alın ve ardından sırayla uygulayın:
```bash
./scripts/deployment-preflight.sh .env.production
docker compose -f docker-compose.prod.yml --env-file .env.production build
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm migrate
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --no-deps backend frontend
```

### Geri Dönüş Planı (Rollback)
> **Önemli Uyarı:** Yeni bir veritabanı migration'ı uygulandıktan sonra yalnızca eski uygulama imajına (`backend`/`frontend`) geri dönmek **her zaman güvenli değildir**. Eski uygulama kodu yeni şema sütunları, kısıtları veya RLS politikalarıyla uyumsuz olabilir.
- Migration içermeyen bir güncellemede önceki imaj etiketine dönüp `up -d` çalıştırılabilir.
- Migration uygulandıktan sonra geri dönüş gerekiyorsa önce şema geriye dönük uyumluluğu doğrulanmalı; uyumlu değilse güncelleme öncesi alınan `database.dump` + `storage.tar.gz` yedeğinden tam geri yükleme yapılmalıdır. Otomatik şema geri alma komutu çalıştırılmaz.

### Secret Rotasyonu
1. `SESSION_SECRET` / `CSRF_SECRET` değiştirildiğinde `.env.production` güncellenip `backend` yeniden başlatılır (`up -d --force-recreate backend`); aktif oturumların yeniden giriş yapması gerekir.
2. `LIMS_APP_PASSWORD` veya `LIMS_OWNER_PASSWORD` rotasyonunda önce PostgreSQL'de `ALTER ROLE ... WITH PASSWORD ...` uygulanır, ardından `.env.production` güncellenip `backend` yeniden başlatılır.

---

## 13. Güvenli Kapatma (Graceful Shutdown)

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production down
```

`backend` (`30s`) konteyneri `SIGTERM` aldığında aktif HTTP isteklerini, arka plan işlerini ve veritabanı bağlantı havuzunu düzgün şekilde kapatır (`pgdata_prod` ve `storage_data_prod` volume'ları korunur).

---

## 14. Sorun Giderme

- **Backend `ConfigError` ile başlamıyor:** `.env.production` içinde eksik veya örnek/zayıf secret olup olmadığını kontrol edin (`ALLOWED_ORIGINS` `https://` olmalı, `lims_owner` ve `lims_app` parolaları farklı olmalıdır).
- **S3 depolama hatası:** `STORAGE_PROVIDER=s3_compatible` kullanılıyorsa `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` ve `S3_SECRET_ACCESS_KEY` değişkenlerinin geçerli olduğunu kontrol edin.

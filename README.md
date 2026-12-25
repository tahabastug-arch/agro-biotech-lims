<p align="center">
  <img src="https://lims.tahabastug.com/assets/og-card.png" alt="Agro-Biotech LIMS — GNU AGPL-3.0" width="100%" />
</p>

# Agro-Biotech LIMS (Sürüm 1.0.0-rc.6)

**Lisans:** GNU Affero General Public License v3.0 (`AGPL-3.0-only`) — [LICENSE](./LICENSE) · [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt)  
**Kaynak Kod & Sürümler:** [github.com/tahabastug-arch/agro-biotech-lims](https://github.com/tahabastug-arch/agro-biotech-lims) · [GitHub Releases](https://github.com/tahabastug-arch/agro-biotech-lims/releases)  
**Canlı Vitrin:** [https://lims.tahabastug.com](https://lims.tahabastug.com)

Tarımsal biyoteknoloji ve çok disiplinli araştırma laboratuvarları için modüler monolit mimarisinde geliştirilen, **GNU AGPL-3.0 açık kaynaklı, sınırsız, yerel-öncelikli (local-first)**, PostgreSQL Row-Level Security (RLS) ve en az yetki (least-privilege) ilkelerine dayalı laboratuvar araştırma ve yönetim platformu. Tüm çekirdek ve disiplin modülleri, 14 bilimsel disiplin, QMS/CAPA, kullanıcı ve laboratuvar sayısı herhangi bir lisans kilidi veya kota olmadan koşulsuz sınırsız çalışır.

Platform iki dağıtım kipini destekler (sıfır R bağımlılığı; TypeScript + PostgreSQL tabanlı tanımlayıcı veri özeti, inline SVG grafikler ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı):
- **Docker / Web (Sunucu Üretim Dağıtımı):** Linux sunucuda `docker-compose.prod.yml` ile Caddy TLS ters vekili, Nginx statik arayüzü, `runtime-api` backend ve PostgreSQL konteynerleri.
- **macOS arm64 Electron Masaüstü (`desktop/`):** Yerel PostgreSQL 16 veritabanını paketleyen tekil macOS arm64 masaüstü uygulaması (`npm run package:macos-arm64`).

## Arayüz Önizlemesi / Interface Preview

| Numune Yönetimi + Sağ Çekmece | ELN Bölünmüş Görünüm |
| :---: | :---: |
| ![Numune Yönetimi + Sağ Çekmece](https://lims.tahabastug.com/assets/screen-samples-drawer-light.png) | ![ELN Bölünmüş Görünüm](https://lims.tahabastug.com/assets/screen-eln-light.png) |
| **Veri Özeti & SVG Grafikler — Açık Tema** | **Veri Özeti — Koyu Tema / Instrument Studio** |
| ![Veri Özeti & SVG Grafikler — Açık Tema](https://lims.tahabastug.com/assets/screen-data-summary-light.png) | ![Veri Özeti — Koyu Tema / Instrument Studio](https://lims.tahabastug.com/assets/screen-data-summary-dark.png) |

Tam galeri ve indirme sayfası: [https://lims.tahabastug.com](https://lims.tahabastug.com)

## 1. Mimari ve Modül Sınırları

- **Frontend (`frontend/`)**: React 19 + TypeScript + Vite
- **Masaüstü (`desktop/`)**: Electron + TypeScript (macOS arm64 yerel masaüstü kabuğu, gömülü PostgreSQL 16 yaşam döngüsü yönetimi ve paketleme betiği)
- **Backend (`backend/`)**: Node.js + TypeScript + Fastify (Modüler Monolit — **21 modül**, `001`–`031` arası **31** sürümlü SQL migration)
  - `src/config/`: Fail-closed çevre değişkeni doğrulaması (`NODE_ENV`, `DATABASE_APP_URL`, `DATABASE_MIGRATE_URL` ve üretim ortamında `ALLOWED_ORIGINS` + güçlü kimlik bilgileri zorunluluğu; sabit parola geri dönüşü yoktur) ve test veritabanı güvenlik kilidi (`127.0.0.1`, geçici port, `*_test` zorunluluğu, `5432`/`54329` port engeli)
  - `src/db/`: Ayrı bağlantı havuzları (`lims_owner` migration havuzu ve `lims_app` çalışma zamanı havuzu), işlem-yerel RLS bağlam yönetimi (`withAuthenticatedDbContext`), advisory lock ve SHA-256 sağlama toplamlı (checksum) sürümlü migration yürütücüsü (`001`–`031`)
  - `src/security/`: Bellek-yoğun `scrypt` (`N=16384, r=8, p=1`) parola hashleme, CSPRNG oturum/CSRF belirteç üretimi, SHA-256 belirteç özeti doğrulaması, `Origin` ve oturuma bağlı `X-CSRF-Token` kontrolleri
  - **Backend Modülleri (`backend/src/modules/`, 21 modül):**
    - `activities/`: Laboratuvar faaliyetleri çekirdeği ve faaliyet kapsamı yönetimi
    - `admin/`: Sistem yönetimi, kullanıcı/rol ve erişim yönetişimi
    - `analyses/`: Sıfır R bağımlılıklı, TypeScript + PostgreSQL tabanlı tanımlayıcı veri özeti, inline SVG grafikler ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı
    - `analytical-chemistry/`: Analitik kimya modülü, kalibrasyon yöntemleri ve analitik hesaplamalar
    - `audit/`: Değiştirilemez (`append-only`) denetim kayıtları
    - `auth/`: Kimlik doğrulama (`/auth/login`, `/auth/logout`, `/me`, `/auth/switch-lab`) ve ince taneli izinler (`permissions`)
    - `datasets/`: Bilimsel veri setleri, ölçümler ve CSV içe/dışa aktarım
    - `eln/`: Elektronik laboratuvar defteri (ELN) protokolleri ve defter kayıtları
    - `equipment/`: Cihaz ve ekipman yönetimi
    - `experiments/`: Deney yönetimi ve PostgreSQL RLS politikaları
    - `health/`: Canlılık (`/health`, `/health/live`), hazırlık (`/health/ready`) ve sürüm (`/version`) uç noktaları
    - `inventory/`: Envanter ve sarf malzeme yönetimi
    - `labs/`: Çoklu laboratuvar üyeliği ve aktif laboratuvar bağlamı sorguları
    - `ops/`: Platform operasyonları — yedekleme/geri yükleme (`backup`), sistem tanılama (`diagnostics`), dosya depolama (`files`, `storage.adapter`), arka plan işleri (`jobs`) ve yapısal günlükleme (`logger`)
    - `plant-materials/`: Bitki materyali ve germplazm yönetimi
    - `platform/`: Disiplin ve modül kayıt defteri (`platform-registry`), birimler (`units`), tipli alan tanımları (`fields`) ve disiplin entegrasyonu
    - `projects/`: Proje yönetimi ve PostgreSQL RLS korumalı proje kapsamı
    - `quality/`: Kalite yönetimi
    - `samples/`: Biyolojik numune yönetimi (`/samples`), laboratuvar içi benzersiz numune kodu, filtreleme/sayfalama, arşivleme ve denetim izi
    - `setup/`: İlk kurulum sihirbazı (First-Run Setup) uç noktaları
    - `workflows/`: Bilimsel iş akışları, köken izleme (provenance) ve rapor üretimi

## 2. Güvenlik ve PostgreSQL RLS Tasarımı

1. **Veritabanı Rol Ayrımı**:
   - `lims_owner`: Şema/tablo sahibi ve migration rolü (`DATABASE_MIGRATE_URL`).
   - `lims_app`: Uygulamanın çalışma zamanı rolü (`DATABASE_APP_URL`). `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS` niteliklerine sahiptir ve hiçbir tablonun sahibi değildir. Uygulama açılışında `verifyRuntimeRoleSecurity` ile bu nitelikler çalışma zamanında doğrulanır.
2. **Sütun Düzeyinde Yetki Kısıtlaması**:
   - `lims_app` rolüne `public.users` tablosunda `password_hash` sütunu için `SELECT` izni **verilmemiştir**.
   - Kimlik doğrulama öncesi kullanıcı sorgusu ve oturum doğrulaması yalnızca `search_path = pg_catalog, public` sabitlenmiş, dar kapsamlı `SECURITY DEFINER` fonksiyonları (`auth_lookup_user_for_login`, `auth_verify_session_token`) üzerinden yapılır.
3. **İşlem-Yerel (Transaction-Local) Oturum Doğrulamalı RLS Bağlamı**:
   - Kimliği doğrulanmış her veritabanı işlemi `BEGIN` sonrasında `set_config('app.current_session_token_hash', $1, true)` çağrısıyla yürütülür (`is_local = true`). RLS kimlik fonksiyonları (`current_authenticated_user_id()`, `current_authenticated_lab_id()`) kullanıcı ve laboratuvar bağlamını doğrudan `public.sessions`, `public.users`, `public.lab_memberships` ve `public.labs` üzerinden doğrular. İşlem bittiğinde (`COMMIT`/`ROLLBACK`) bağlam otomatik sıfırlanır; havuzdaki bağlantılar arasında bağlam sızıntısı oluşmaz.
4. **Oturum ve CSRF Güvenliği**:
   - Veritabanında (`public.sessions`) ham oturum veya CSRF belirteci tutulmaz; yalnızca 64 karakterlik SHA-256 özetleri (`token_hash`, `csrf_token_hash`) saklanır.
   - Oturum çerezleri `HttpOnly`, `SameSite=Lax` ve üretim ortamında `Secure` bayraklarıyla iletilir.
   - Durum değiştiren tüm isteklerde (`POST`, `PUT`, `PATCH`, `DELETE`) `Origin` doğrulaması ve oturuma bağlı `X-CSRF-Token` başlığı zorunludur.
5. **Değiştirilemez Denetim Kayıtları (`audit_logs`)**:
   - `lims_app` rolünün `audit_logs` üzerinde yalnızca `SELECT` ve `INSERT` yetkisi vardır; ayrıca `trg_audit_logs_immutable` tetikleyicisi tablo sahibi dahil tüm roller için `UPDATE` ve `DELETE` işlemlerini engeller.

## 3. Yerel Geliştirme Ortamında Çalıştırma

- **Gereksinim**: **Node.js `>=20.12.0`** (`--env-file-if-exists` bayrağı desteği için zorunludur; Node.js `v22.20.0` ile doğrulanmıştır).
- Uygulama ve geliştirme betikleri **fail-closed** çalışır; eksik yapılandırma durumunda sabit geliştirme parolalarına geri dönmez. Geliştirme komutları (`db:local`, `db:migrate`, `db:seed:dev`, `dev:backend`, `verify:stack`) kök dizindeki `.env` dosyasını Node.js `--env-file-if-exists=.env` bayrağı ile yükler.
- **Backend / Frontend Port ve API İletişimi (`VITE_API_BASE_URL`)**:
  - Backend varsayılan olarak `http://127.0.0.1:4000`, Frontend Vite sunucusu `http://127.0.0.1:5173` üzerinde çalışır.
  - **Geliştirme ortamı (varsayılan)**: `VITE_API_BASE_URL=/api/v1` (veya tanımsız bırakıldığında `/api/v1`) kullanılır. Vite geliştirme sunucusu (`frontend/vite.config.ts`), `/api/v1` (ve `/health`, `/auth`, `/me`, `/projects`) isteklerini aynı-origin (same-origin) olarak `VITE_DEV_API_PROXY_TARGET` (`http://127.0.0.1:4000`) adresine yönlendirir (`changeOrigin: false`); böylece `Origin` başlığı, `HttpOnly; SameSite=Lax` çerezleri ve `X-CSRF-Token` doğrulaması korunur.
  - **Üretim ortamı**: Aynı-origin ters vekil (Nginx/Caddy vb.) arkasında `VITE_API_BASE_URL=/api/v1` bırakılır; API ayrı bir alt alan adında barındırılıyorsa `VITE_API_BASE_URL=https://api.<alan-adi>/api/v1` olarak tanımlanır ve frontend HTTPS origin'i backend `ALLOWED_ORIGINS` listesine eklenir.

### Seçenek A: Docker Compose ile PostgreSQL
```bash
cp .env.example .env
# İsteğe bağlı olarak .env içindeki yerel geliştirme parolalarını özelleştirin
docker compose up -d
npm run db:migrate
npm run db:seed:dev
```

### Seçenek B: Docker Olmadan Yerel PostgreSQL (Embedded Native PG)
```bash
cp .env.example .env
npm run db:local
# Ayrı bir terminalde:
npm run db:migrate
npm run db:seed:dev
```

### Uygulamaları, Derlemeyi ve Testleri Çalıştırma
```bash
# TypeScript tür kontrolü (backend + frontend + desktop)
npm run typecheck

# Üretim derlemesi (backend + frontend + desktop)
npm run build

# Birim, gerçek PostgreSQL RLS ve API entegrasyon testleri (backend)
# Not: Testler .env dosyasını veya 54329 portunu KULLANMAZ; os.tmpdir() altında
# rastgele boş loopback portta tek kullanımlık (persistent: false) geçici PG kümesi başlatır.
# PostgreSQL 18 yedekleme/kurtarma testleri (`y23-pg18-backup-restore`, `y23-restore-recovery`)
# için ortamda PG 18 istemci araçları (`postgresql-client-18` / macOS `postgresql@18`) bulunmalı
# veya `PG_DUMP_BIN` / `PG_RESTORE_BIN` (`PG18_DUMP_BIN` / `PG18_RESTORE_BIN`) ile belirtilmelidir.
npm test

# Masaüstü (Electron) yaşam döngüsü testleri ve macOS arm64 uygulama paketleme
npm run test:desktop
npm run package:macos-arm64

# Kurumsal pilot / demo veri paketi (idempotent; 2 lab, 24 numune, örnek veri setleri ve tanımlayıcı veri özeti)
# Not: Yalnızca pilot/demo ortamları içindir; üretimde fail-closed engellenir.
npm run seed:demo

# Geliştirme yığını doğrulama ve geliştirme sunucuları
# Backend (http://127.0.0.1:4000) ve Frontend (http://127.0.0.1:5173)
npm run verify:stack
npm run dev:backend
npm run dev:frontend
```

## Üretim Ortamı Kurulumu ve İlk Yönetici Başlatma

Üretim ortamında demo verisi (`db:seed:dev` veya `seed:demo`) çalıştırılmamalıdır. Bunun yerine migration sonrası ilk `platform_admin` kullanıcısını ve başlangıç laboratuvarını güvenli biçimde oluşturmak için `db:bootstrap-admin` komutu kullanılır:

```bash
npm run db:migrate

ADMIN_EMAIL=admin@kurumunuz.org \
ADMIN_FULL_NAME="Platform Yöneticisi" \
ADMIN_PASSWORD="EnAz12KarakterGucluParola!" \
LAB_CODE="LAB-01" \
LAB_NAME="Ana Tarımsal Biyoteknoloji Laboratuvarı" \
npm run db:bootstrap-admin
```

### Üretim Geçişi İçin Harici Altyapı Gereksinimleri
- **TLS / HTTPS Reverse Proxy:** Üretimde uygulamanın önünde TLS sonlandıran bir ters vekil (Nginx, Caddy veya bulut load balancer) bulunmalı ve `X-Forwarded-*` başlıkları iletilmelidir (`trustProxy` üretim modunda etkindir).
- **Güçlü Secret Yapılandırması:** `SESSION_SECRET`, `CSRF_SECRET` ve veritabanı parolaları en az 16+ karakterlik rastgele üretim değerleriyle ayarlanmalıdır.
- **Sıfır Harici İstatistik Çalışma Zamanı Bağımlılığı:** Tanımlayıcı veri özeti, inline SVG grafikler ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı doğrudan TypeScript + PostgreSQL üzerinde çalışır; harici R kurulumu gerektirmez.
- **Harici Dosya Depolama & Off-site Yedekleme:** Kalıcı medya ve yedek arşivleri için S3 uyumlu nesne depolama ve zamanlanmış PostgreSQL (`pg_dump`) off-site yedekleme yapılandırılmalıdır.

Ayrıntılı konteynerleştirme, ters vekil, yedekleme ve devreye alma adımları için [DEPLOYMENT.md](./DEPLOYMENT.md), [PRODUCTION_HANDOFF.md](./PRODUCTION_HANDOFF.md) ve yönetici/kurulum el kitabı için [docs/CUSTOMER_ADMIN_GUIDE.md](./docs/CUSTOMER_ADMIN_GUIDE.md) dosyalarına bakın.

## Lisans

Bu yazılım **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** altında açık kaynak olarak lisanslanmıştır (`Copyright (C) 2026 Taha Baştuğ`). Tam metin için [LICENSE](./LICENSE), gömülü ve üçüncü taraf açık kaynak bileşen bildirimleri için [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt) dosyasına bakın.

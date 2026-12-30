<p align="center">
  <img src="https://lims.tahabastug.com/assets/og-card.png" alt="Agro-Biotech LIMS — GNU AGPL-3.0" width="100%" />
</p>

# Agro-Biotech LIMS (v1.1.0)

**License / Lisans:** GNU Affero General Public License v3.0 (`AGPL-3.0-only`) — [LICENSE](./LICENSE) · [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt) · [CHANGELOG.md](./CHANGELOG.md)  
**Source & Releases / Kaynak Kod & Sürümler:** [github.com/tahabastug-arch/agro-biotech-lims](https://github.com/tahabastug-arch/agro-biotech-lims) · [v1.1.0 Release](https://github.com/tahabastug-arch/agro-biotech-lims/releases/tag/v1.1.0)  
**Showcase / Canlı Vitrin:** [https://lims.tahabastug.com](https://lims.tahabastug.com)

---

## English Overview

**Agro-Biotech LIMS** is an open-source (`GNU AGPL-3.0`), local-first, modular-monolith Laboratory Information Management System for agricultural biotechnology and multidisciplinary research laboratories. It is built on PostgreSQL with **44 versioned SQL migrations (`001`–`044`)**, least-privilege role separation (`lims_owner` / `lims_app`), and mandatory **`ENABLE + FORCE ROW LEVEL SECURITY` (RLS)** across tenant tables.

All core and discipline modules, 14 scientific disciplines, QMS/CAPA workflows, users, and laboratories run without commercial license locks, quotas, or activation files.

### What's New in v1.1.0

- **Native macOS Desktop Shell & Visual Polish:** Unified macOS `hiddenInset` titlebar framing, toned sidebar navigation, streamlined `48px` toolbar, accessible custom `UiSelect` controls, and consistent Light/Dark dual-theme parity.
- **Full `lab_admin` CRUD Governance (`042`–`044`):** Complete edit, reopen, and `409` dependency-guarded delete flows across 12 laboratory modules and storage containers, while strictly preserving electronic signature (`e-signature`) immutability and append-only audit logs.
- **Keyboard-First UX & Scientific Visualization:** Instant `⌘K` command palette (`cmdk`) for cross-module navigation, interactive **Apache ECharts** scientific charts (box + jitter and time-series plots), shared drag-and-drop file upload (`react-dropzone`), and direct well insertion from the interactive 96-well plate map.

### Core Capabilities

- **Zero-R Data Summary & Tidy Export:** Descriptive statistics (TypeScript + PostgreSQL), interactive Apache ECharts scientific plots, and R/SPSS/GraphPad/Python-compatible `tidy` CSV/TSV export with no external R runtime dependency.
- **Phase 1 — Visual Storage & Sample Lineage:** Interactive box/grid and 96-well plate maps (`storage_containers`, `storage_positions`), sample lineage trees, aliquoting, and pooling (`sample_lineage`).
- **Phase 2 — Labels, Bilingual PDF/CoA, Optional E-Signature, Notifications & Bulk Imports:**
  - Barcode (Code128), QR, DataMatrix, and Zebra ZPL II (`^CI28` UTF-8) label generation and quick-scan lookup.
  - UTF-8 Turkish and English PDF reports and Certificates of Analysis (CoA) with specification limit checks.
  - **ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)** with immutable audit logging (`audit_logs`) and configurable enforcement policies.
  - Unified notification center and background bulk CSV migration/import jobs with drag-and-drop upload (`react-dropzone`).
- **Phase 3A — Worklists & Template Instrument Parsers:** Batch worklists, 96-well batch result entry with direct well insertion and well-collision guards, and template-based instrument file parsing (CSV/TSV/plate output).
- **Phase 3B — Media Recipes, Contamination Analytics & Spatial Layouts:** Tissue-culture media recipes, preparation lots, contamination rate analytics, and 2D greenhouse/field plot maps (`experiment_spatial_layouts`).
- **Phase 4A — OpenAPI 3.1, PATs, Webhooks, SMTP & Scheduler:** Built-in OpenAPI 3.1 specification and interactive docs viewer, scoped Personal Access Tokens (PAT), HMAC-signed webhooks with SSRF protection, SMTP notifications, and scheduled background jobs.
- **Phase 4B — Resource Reservations & Optional Molecular Biology Module:** Recurring room, growth-chamber, cabinet, and equipment reservations with `.ics` (iCalendar) export, plus an optional Molecular Biology module (primers with automatic bp/GC%/Tm calculation, plasmids/vectors, constructs, and links to plant materials, samples, and experiments).
- **Full Turkish / English UI & PDF Localization:** Runtime TR/EN language switching across all screens, forms, drawers, and generated PDF/CoA documents, with dual light and dark themes.

### Distribution Modes

- **Docker / Web (Linux Production Server):** `docker-compose.prod.yml` with Caddy TLS reverse proxy, Nginx static frontend, `runtime-api` backend, and PostgreSQL 16.
- **macOS `arm64` Electron Desktop (`.dmg`):** Self-contained desktop application with embedded PostgreSQL 16 (`npm run package:macos-arm64 && npm run package:dmg:macos-arm64`) — downloadable from [v1.1.0 Release](https://github.com/tahabastug-arch/agro-biotech-lims/releases/tag/v1.1.0).
- **Windows 10/11 Offline Bundle (`.zip`):** Offline container archive (`linux/amd64`) with one-click start/stop/backup scripts (`baslat.bat`, `durdur.bat`, `yedekle.bat`) for Rancher Desktop or Docker Desktop — downloadable from [v1.1.0 Release](https://github.com/tahabastug-arch/agro-biotech-lims/releases/tag/v1.1.0).

---

## Türkçe Genel Bakış

Tarımsal biyoteknoloji ve çok disiplinli araştırma laboratuvarları için modüler monolit mimarisinde geliştirilen, **GNU AGPL-3.0 açık kaynaklı, ticari kilitsiz, yerel-öncelikli (local-first)**, PostgreSQL Row-Level Security (`ENABLE + FORCE ROW LEVEL SECURITY`) ve en az yetki (`least-privilege`) ilkelerine dayalı laboratuvar araştırma ve yönetim platformu. Tüm çekirdek ve disiplin modülleri, 14 bilimsel disiplin, QMS/CAPA, kullanıcı ve laboratuvar sayısı herhangi bir lisans kilidi veya kota olmadan çalışır.

### v1.1.0 Yenilikleri

- **Yerel macOS Masaüstü Kabuğu ve Arayüz İyileştirmeleri:** Birleşik macOS `hiddenInset` pencere kabuğu, tonlu kenar çubuğu, sadeleştirilmiş `48px` araç çubuğu, tutarlı `UiSelect` seçim bileşenleri ve Açık/Koyu çift tema uyumu.
- **12 Modül ve Depolama Konteynerlerinde `lab_admin` Tam CRUD (`042`–`044`):** Yönetici rolü için düzenleme, yeniden açma ve `409` bağımlılık korumalı silme akışları; elektronik imza (e-imza) dokunulmazlığı ve değiştirilemez denetim kayıtları korunur.
- **Klavye-Öncelikli Kullanım ve Etkileşimli Bilimsel Grafikler:** Modüller arası hızlı geçiş için `⌘K` komut paleti (`cmdk`), etkileşimli **Apache ECharts** bilimsel grafikleri (kutu+jitter ve zaman serisi), ortak sürükle-bırak dosya yükleme (`react-dropzone`) ve 96-kuyulu plaka haritasından doğrudan kuyu ekleme.

### Kapsam ve Temel Özellikler

- **Şema ve Veri İzolasyonu (`001`–`044`):** 44 sürümlü SQL migration, `lims_owner` / `lims_app` rol ayrımı ve tenant tablolarında `FORCE RLS`.
- **Sıfır R Bağımlılıklı Veri Özeti & Tidy Dışa Aktarım:** Harici R kurulumu gerektirmeden TypeScript + PostgreSQL tabanlı tanımlayıcı istatistik özeti, etkileşimli Apache ECharts bilimsel grafikleri ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı.
- **Faz 1 — Görsel Depolama & Numune Soy Ağacı:** Etkileşimli kutu/ızgara ve 96-well plaka haritası, numune soy ağacı, alikotlama ve havuzlama (pooling).
- **Faz 2 — Barkod/ZPL, UTF-8 PDF/CoA, Opsiyonel E-İmza, Bildirimler & Toplu CSV Göçü:**
  - Code128, QR, DataMatrix ve Zebra ZPL II (`^CI28` UTF-8) etiket üretimi ve hızlı tarama.
  - Türkçe ve İngilizce UTF-8 PDF raporları ve spesifikasyon kontrollü Analiz Sertifikası (CoA).
  - **ISO/IEC 17025 Madde 7.11 veri kontrolü destekli (opsiyonel e-imza)** ve değiştirilemez (`append-only`) denetim kayıtları.
  - Birleşik bildirim merkezi ve ortak sürükle-bırak (`react-dropzone`) destekli toplu CSV veri göçü.
- **Faz 3A — Çalışma Listeleri (Worklist) & Cihaz Dosya Ayrıştırıcı:** Çalışma listeleri, 96-kuyulu plaka haritasından doğrudan kuyu ekleme, kuyu çakışma kontrollü toplu sonuç girişi ve şablonlu cihaz dosya ayrıştırıcı.
- **Faz 3B — Besi Ortamı Analitiği & 2D Parsel Haritası:** Doku kültürü besi ortamı reçeteleri, hazırlama lotları, kontaminasyon analitiği ve sera/tarla 2D parsel haritası.
- **Faz 4A — OpenAPI 3.1, PAT, Webhook, SMTP & Zamanlanmış Görevler:** OpenAPI 3.1 şeması ve yerleşik etkileşimli dokümantasyon, kapsamlı Kişisel Erişim Belirteçleri (PAT), SSRF korumalı ve HMAC imzalı webhook'lar, SMTP bildirimleri ve zamanlanmış görevler.
- **Faz 4B — Tekrarlayan Rezervasyonlar & Opsiyonel Moleküler Biyoloji Modülü:** Oda, iklim kabini ve cihazlar için tekrarlayan rezervasyonlar ve `.ics` takvim dışa aktarımı; opsiyonel Moleküler Biyoloji modülü (otomatik bp/GC%/Tm hesaplı primerler, plazmidler/vektörler, konstrüktler ve materyal/numune/deney bağlantıları).
- **Tam TR/EN Arayüz & PDF Dil Desteği:** Tüm ekranlarda, formlarda, çekmecelerde ve üretilen PDF/CoA dokümanlarında çalışma zamanında Türkçe/İngilizce dil geçişi ve açık/koyu çift tema.

### Dağıtım Kipleri

- **Docker / Web (Linux Üretim Sunucusu):** `docker-compose.prod.yml` ile Caddy TLS ters vekili, Nginx statik arayüzü, `runtime-api` backend ve PostgreSQL 16 konteynerleri.
- **macOS `arm64` Electron Masaüstü (`.dmg`):** Yerel PostgreSQL 16 veritabanını paketleyen tekil macOS arm64 masaüstü uygulaması (`npm run package:macos-arm64 && npm run package:dmg:macos-arm64`) — [v1.1.0 Sürüm Sayfası](https://github.com/tahabastug-arch/agro-biotech-lims/releases/tag/v1.1.0).
- **Windows 10/11 Çevrimdışı Paket (`.zip`):** İnternet bağlantısı olmadan Rancher Desktop veya Docker Desktop ile `baslat.bat` üzerinden tek tıkla başlatılabilen `linux/amd64` konteyner arşivi — [v1.1.0 Sürüm Sayfası](https://github.com/tahabastug-arch/agro-biotech-lims/releases/tag/v1.1.0).

## Arayüz Önizlemesi / Interface Preview (`v1.1.0`)

| Numune Yönetimi & Sağ Çekmece (Açık Tema) | 96-Kuyulu Çalışma Listesi & Plaka Haritası (Açık Tema) |
| :---: | :---: |
| ![Numune Yönetimi ve Sağ Çekmece — Açık Tema](./docs/screenshots/samples-drawer-light.png) | ![96-Kuyulu Çalışma Listesi ve Plaka Haritası — Açık Tema](./docs/screenshots/worklists-plate-light.png) |
| **Veri Özeti & Apache ECharts Grafikleri (Açık Tema)** | **Veri Özeti & Apache ECharts Grafikleri (Koyu Tema)** |
| ![Veri Özeti ve Apache ECharts Grafikleri — Açık Tema](./docs/screenshots/data-summary-light.png) | ![Veri Özeti ve Apache ECharts Grafikleri — Koyu Tema](./docs/screenshots/data-summary-dark.png) |
| **Görsel Depolama & 96-Kuyulu Plaka Haritası (Koyu Tema)** | **Klavye-Öncelikli `⌘K` Komut Paleti (Açık Tema)** |
| ![Görsel Depolama ve 96-Kuyulu Plaka Haritası — Koyu Tema](./docs/screenshots/storage-plate-dark.png) | ![Klavye-Öncelikli Komut Paleti — Açık Tema](./docs/screenshots/command-palette-light.png) |

Sürüm indirmeleri ve notları: [v1.1.0 Release](https://github.com/tahabastug-arch/agro-biotech-lims/releases/tag/v1.1.0) · Canlı vitrin: [https://lims.tahabastug.com](https://lims.tahabastug.com)

## 1. Mimari ve Modül Sınırları

- **Frontend (`frontend/`)**: React 19 + TypeScript + Vite (TR/EN i18n, açık/koyu tema, Apache ECharts, `cmdk`, `react-dropzone`)
- **Masaüstü (`desktop/`)**: Electron + TypeScript (macOS arm64 `hiddenInset` yerel masaüstü kabuğu, gömülü PostgreSQL 16 yaşam döngüsü yönetimi ve `.app`/`.dmg` paketleme betikleri)
- **Backend (`backend/`)**: Node.js + TypeScript + Fastify (Modüler Monolit — **35 alan/altyapı modülü** + `shared`, `001`–`044` arası **44** sürümlü SQL migration)
  - `src/config/`: Fail-closed çevre değişkeni doğrulaması (`NODE_ENV`, `DATABASE_APP_URL`, `DATABASE_MIGRATE_URL` ve üretim ortamında `ALLOWED_ORIGINS` + güçlü kimlik bilgileri zorunluluğu; sabit parola geri dönüşü yoktur) ve test veritabanı güvenlik kilidi (`127.0.0.1`, geçici port, `*_test` zorunluluğu, `5432`/`54329` port engeli)
  - `src/db/`: Ayrı bağlantı havuzları (`lims_owner` migration havuzu ve `lims_app` çalışma zamanı havuzu), işlem-yerel RLS bağlam yönetimi (`withAuthenticatedDbContext`), advisory lock ve SHA-256 sağlama toplamlı (checksum) sürümlü migration yürütücüsü (`001`–`044`)
  - `src/security/`: Bellek-yoğun `scrypt` (`N=16384, r=8, p=1`) parola hashleme, CSPRNG oturum/CSRF belirteç üretimi, SHA-256 belirteç özeti doğrulaması, `Origin` ve oturuma bağlı `X-CSRF-Token` kontrolleri
  - **Backend Modülleri (`backend/src/modules/`):**
    - Çekirdek & Yönetim: `activities`, `admin`, `audit`, `auth`, `health`, `labs`, `licensing`, `ops`, `platform`, `projects`, `setup`, `workflows`
    - Laboratuvar & Numune: `samples` (soy ağacı, alikotlama, havuzlama), `experiments` (2D sera/tarla parsel haritası), `eln`, `datasets`, `analyses` (sıfır R bağımlılıklı veri özeti & `tidy` dışa aktarım), `inventory` (kutu/96-well plaka depolama haritası), `equipment`, `worklists`, `instrument-parsers`, `labels`, `resources` (tekrarlayan rezervasyon & `.ics`)
    - Kalite, Uyumluluk & Raporlama: `quality`, `compliance` (opsiyonel ISO/IEC 17025 Madde 7.11 e-imza ve CoA spesifikasyonları), `pdf` (UTF-8 TR/EN PDF & CoA), `notifications`, `imports` (toplu CSV göçü)
    - Disiplin Modülleri: `plant-materials` (germplazm, besi ortamı reçete/lot ve kontaminasyon analitiği), `analytical-chemistry`, `molecular-biology` (opsiyonel primer, plazmid, konstrükt modülü)
    - Entegrasyon & Otomasyon: `openapi` (OpenAPI 3.1), `api-tokens` (PAT), `integrations` (HMAC webhook & SMTP), `scheduler` (zamanlanmış görevler)

## 2. Güvenlik ve PostgreSQL RLS Tasarımı

1. **Veritabanı Rol Ayrımı**:
   - `lims_owner`: Şema/tablo sahibi ve migration rolü (`DATABASE_MIGRATE_URL`).
   - `lims_app`: Uygulamanın çalışma zamanı rolü (`DATABASE_APP_URL`). `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS` niteliklerine sahiptir ve hiçbir tablonun sahibi değildir. Uygulama açılışında `verifyRuntimeRoleSecurity` ile bu nitelikler çalışma zamanında doğrulanır.
2. **Sütun Düzeyinde Yetki Kısıtlaması**:
   - `lims_app` rolüne `public.users` tablosunda `password_hash` sütunu için `SELECT` izni **verilmemiştir**.
   - Kimlik doğrulama öncesi kullanıcı sorgusu ve oturum doğrulaması yalnızca `search_path = pg_catalog, public` sabitlenmiş, dar kapsamlı `SECURITY DEFINER` fonksiyonları (`auth_lookup_user_for_login`, `auth_verify_session_token`) üzerinden yapılır.
3. **İşlem-Yerel (Transaction-Local) Oturum Doğrulamalı RLS Bağlamı**:
   - Kimliği doğrulanmış her veritabanı işlemi `BEGIN` sonrasında `set_config('app.current_session_token_hash', $1, true)` çağrısıyla yürütülür (`is_local = true`). RLS kimlik fonksiyonları (`current_authenticated_user_id()`, `current_authenticated_lab_id()`) kullanıcı ve laboratuvar bağlamını doğrudan `public.sessions`, `public.users`, `public.lab_memberships` ve `public.labs` üzerinden doğrular. İşlem bittiğinde (`COMMIT`/`ROLLBACK`) bağlam otomatik sıfırlanır; havuzdaki bağlantılar arasında bağlam sızıntısı oluşmaz.
4. **Oturum, PAT ve CSRF Güvenliği**:
   - Veritabanında (`public.sessions`, `public.api_tokens`) ham oturum, API veya CSRF belirteci tutulmaz; yalnızca SHA-256 özetleri saklanır.
   - Oturum çerezleri `HttpOnly`, `SameSite=Lax` ve üretim ortamında `Secure` bayraklarıyla iletilir.
   - Çerez tabanlı durum değiştiren tüm isteklerde (`POST`, `PUT`, `PATCH`, `DELETE`) `Origin` doğrulaması ve oturuma bağlı `X-CSRF-Token` başlığı zorunludur.
5. **Değiştirilemez Denetim Kayıtları (`audit_logs`) ve Opsiyonel E-İmza**:
   - `lims_app` rolünün `audit_logs` üzerinde yalnızca `SELECT` ve `INSERT` yetkisi vardır; ayrıca `trg_audit_logs_immutable` tetikleyicisi tablo sahibi dahil tüm roller için `UPDATE` ve `DELETE` işlemlerini engeller.
   - Laboratuvar yöneticileri gerektiğinde **ISO/IEC 17025 Madde 7.11 veri kontrolü destekli (opsiyonel e-imza)** politikasını etkinleştirerek kritik onay adımlarında parola doğrulamalı elektronik imza zorunluluğu uygulayabilir.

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
npm --workspace=backend run test

# Frontend birim ve arayüz/i18n testleri
npm --workspace=frontend run test

# Masaüstü (Electron) yaşam döngüsü testleri ve macOS arm64 uygulama/DMG paketleme
npm run test:desktop
npm run package:macos-arm64
npm run package:dmg:macos-arm64

# Üçüncü taraf lisans bildirimlerini güncelleme ve doğrulama
npm run notices:generate && npm run notices:check

# Kurumsal pilot / demo veri paketi (idempotent; üretimde fail-closed engellenir)
npm run seed:demo

# Geliştirme yığını doğrulama ve geliştirme sunucuları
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
- **Sıfır Harici İstatistik Çalışma Zamanı Bağımlılığı:** Tanımlayıcı veri özeti, etkileşimli Apache ECharts bilimsel grafikleri ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı doğrudan TypeScript + PostgreSQL üzerinde çalışır; harici R kurulumu gerektirmez.
- **Harici Dosya Depolama & Off-site Yedekleme:** Kalıcı medya ve yedek arşivleri için S3 uyumlu nesne depolama ve zamanlanmış PostgreSQL (`pg_dump`) off-site yedekleme yapılandırılmalıdır.

Ayrıntılı konteynerleştirme, ters vekil, yedekleme ve devreye alma adımları için [DEPLOYMENT.md](./DEPLOYMENT.md), [PRODUCTION_HANDOFF.md](./PRODUCTION_HANDOFF.md) ve yönetici/kurulum el kitabı için [docs/CUSTOMER_ADMIN_GUIDE.md](./docs/CUSTOMER_ADMIN_GUIDE.md) dosyalarına bakın.

## Lisans

Bu yazılım **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** altında açık kaynak olarak lisanslanmıştır (`Copyright (C) 2026 Taha Baştuğ`). Tam metin için [LICENSE](./LICENSE), gömülü ve üçüncü taraf açık kaynak bileşen bildirimleri için [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt) dosyasına bakın.

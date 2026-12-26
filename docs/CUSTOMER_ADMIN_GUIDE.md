# Agro-Biotech LIMS — Yönetici ve Kurulum El Kitabı

**Sürüm:** `1.0.0`  
**Lisans:** GNU Affero General Public License v3.0 (`AGPL-3.0-only`)  
**Kaynak Kod & Sürümler:** https://github.com/tahabastug-arch/agro-biotech-lims · https://github.com/tahabastug-arch/agro-biotech-lims/releases  
**Canlı Vitrin:** https://lims.tahabastug.com  
**Hedef Kitle:** Laboratuvar Yöneticileri (`platform_admin`, `lab_admin`) ve BT / Sistem Sorumluları

Bu el kitabı, **GNU AGPL-3.0 açık kaynaklı, sınırsız, yerel-öncelikli** Agro-Biotech LIMS platformunun kurulumunu, ilk yapılandırmasını, açık kaynak lisans bilgilerini, kapalı ağ (air-gapped) güncellemelerini, yedekleme/kurtarma süreçlerini ve demo ortamının hazırlanmasını adım adım açıklar.

---

## 1. Sistem Gereksinimleri ve Dağıtım Modelleri

Agro-Biotech LIMS iki desteklenen dağıtım modelinde çalışır. Kurumunuzun çalışma düzenine göre uygun modeli seçin:

### Model A: macOS `arm64` Masaüstü Uygulaması (`.dmg`)
Tek laboratuvarlı veya tek iş istasyonu merkezli kurulumlar için sıfır harici veritabanı kurulumu gerektirir.

- **Donanım / İşletim Sistemi:** Apple Silicon (`arm64` — M1/M2/M3/M4) macOS
- **Paket İçeriği:** Electron masaüstü kabuğu, gömülü **PostgreSQL 16** veritabanı, Node.js backend ve React arayüzü (sıfır R bağımlılığı; TypeScript + PostgreSQL tabanlı tanımlayıcı veri özeti, inline SVG grafikler ve R/SPSS/GraphPad/Python uyumlu `tidy` CSV/TSV dışa aktarımı).
- **Önerilen Kaynaklar:** En az 8 GB RAM (16 GB önerilir), en az 10 GB boş SSD alanı (yedekler ve yüklenen dosyalar dahil).
- **Ağ İhtiyacı:** Tamamen yerel ve çevrimdışı çalışabilir (`127.0.0.1` loopback); dış internet bağlantısı gerektirmez.

### Model B: Kurumsal Sunucu / Docker Dağıtımı
Çoklu kullanıcı, merkezi erişim ve kurumsal yedekleme altyapısı gerektiren kurumlar içindir.

- **İşletim Sistemi:** Ubuntu 22.04 / 24.04 LTS veya Debian 12 (`x86_64` veya `arm64`)
- **Bileşenler:** `docker-compose.prod.yml` ile Caddy TLS ters vekili, Nginx statik arayüzü, `runtime-api` backend ve **PostgreSQL 16** (`internal: true` izole ağda; harici R çalışma zamanı gerektirmez).
- **Önerilen Kaynaklar:** En az 2 vCPU / 4 GB RAM (4 vCPU / 8 GB RAM önerilir), 40 GB+ SSD/NVMe disk.
- **Ayrıntılı Sunucu Devreye Alma:** TLS, DNS, `.env.production` gizli anahtar üretimi, güvenlik duvarı ve `scripts/deployment-preflight.sh` adımları için [PRODUCTION_HANDOFF.md](../PRODUCTION_HANDOFF.md) ve [DEPLOYMENT.md](../DEPLOYMENT.md) dokümanlarına başvurun.

---

## 2. macOS `.dmg` Kurulumu ve İlk Açılış

1. Size teslim edilen `Agro-Biotech-LIMS-1.0.0-arm64.dmg` (veya imzasız dağıtım için `Agro-Biotech-LIMS-1.0.0-arm64-unsigned.dmg`) dosyasını çift tıklayarak açın.
2. Açılan pencerede **Agro-Biotech LIMS.app** simgesini **Applications** (`/Applications`) klasörüne sürükleyin.
3. `.dmg` disk görüntüsünü çıkarın ve uygulamayı `/Applications/Agro-Biotech LIMS.app` üzerinden başlatın.

### İmzasız Sürümde macOS Gatekeeper Notu
Kurumsal pilot veya Apple Developer notarization uygulanmamış yerel `.dmg` dağıtımlarında macOS ilk açılışta güvenlik uyarısı gösterebilir:
- Uygulama simgesine **Sağ Tık → Aç** seçeneğini kullanın veya **Sistem Ayarları → Gizlilik ve Güvenlik** ekranından **"Yine de Aç"** düğmesine basın.
- Kurumsal BT ekibi tarafından doğrulanmış paketlerde gerekirse Terminal üzerinden karantina özniteliği kaldırılabilir:
  ```bash
  xattr -dr com.apple.quarantine "/Applications/Agro-Biotech LIMS.app"
  ```

### Kullanıcı Verilerinin Saklanması ve Güncelleme Güvenliği
- Uygulama **hiçbir kullanıcı verisini `.app` paketinin içine yazmaz** (`desktop/src/paths.ts` bunu zorunlu kılar ve aksi durumda başlatmayı reddeder).
- Veritabanı, yüklenen dosyalar ve yedekler macOS `Application Support` dizini altında (Electron `userData` kökü, örn. `~/Library/Application Support/Agro-Biotech LIMS/data/`) saklanır.
- Bu sayede `/Applications/Agro-Biotech LIMS.app` uygulamasını yeni bir `.dmg` sürümüyle değiştirdiğinizde verileriniz, projeleriniz, numuneleriniz ve veri özetleriniz korunur.

---

## 3. İlk Kurulum Sihirbazı ve Çoklu Laboratuvar Rolleri

Veritabanında henüz hiç kullanıcı bulunmadığında uygulama açılışta **İlk Kurulum Sihirbazı** ekranını gösterir:

1. **Sistem Hazırlık Kontrolü:** Veritabanı bağlantısı, şema migration sayısı (`001`–`041`), dosya depolama yazılabilirliği ve `pg_dump`/`pg_restore` araçları otomatik doğrulanır.
2. **İlk Laboratuvar ve Disiplin Seçimi:** Laboratuvar adı, kodu (ör. `LAB-01`), bölümü ve kullanılacak bilimsel disiplinler (ör. `plant_biotech`) seçilir. Uyumlu modüller (ör. `plant_materials`) otomatik etkinleştirilir.
3. **İlk Yönetici Hesabı:** İlk `platform_admin` + `lab_admin` hesabı oluşturulur ve otomatik oturum açılır. En az 1 kullanıcı oluşturulduktan sonra kurulum uç noktası kalıcı olarak kapanır (`409 SETUP_ALREADY_COMPLETED`).
   - *Sunucu/CLI alternatifi:* Üretim sunucusunda ilk yönetici `npm run db:bootstrap-admin` komutuyla da oluşturulabilir.

### Çoklu Laboratuvar ve Rol Matrisi
Agro-Biotech LIMS tüm verileri **PostgreSQL Row-Level Security (RLS)** ile laboratuvar düzeyinde izole eder. Bir kullanıcı yalnızca üyesi olduğu laboratuvarın kayıtlarını görebilir.

| Rol | Kapsam | Temel Yetkiler |
| :--- | :--- | :--- |
| **`platform_admin`** | Platform geneli | Yeni laboratuvar oluşturma, sistem geneli kullanıcı/rol yönetimi, yedekleme/geri yükleme, çevrimdışı güncelleme doğrulaması ve sistem denetim günlükleri. |
| **`lab_admin`** | Kendi laboratuvarı | Laboratuvar içi kullanıcı üyelikleri, proje ve faaliyet erişim düzeyi (`lab_members` / `restricted`) yönetimi, disiplin/modül etkinleştirme ve laboratuvar içi operasyonlar. |
| **`principal_investigator`** | Kendi laboratuvarı / projeleri | Proje ve faaliyet liderliği, `restricted` projelerde ekip yetkilendirme, veri seti kesinleştirme (`finalize`), tanımlayıcı veri özeti oluşturma, `tidy` CSV/TSV dışa aktarma ve raporlama. |
| **`researcher`** | Yetkili olduğu proje/faaliyetler | Numune, deney, ELN defter kaydı, veri seti ölçümü oluşturma ve yetkili olduğu projelerde tanımlayıcı veri özeti ile inline SVG grafiklerini görüntüleme. Kısıtlı (`restricted`) projeleri yalnızca üye ise görür. |
| **`quality_manager`** | Kendi laboratuvarı | Kalite olayları, CAPA, sapma/uygunsuzluk takibi, standart protokol ve izlenebilirlik denetimi. |

*(Not: İhtiyaca göre `analyst`, `technician` ve salt-okunur `viewer` laboratuvar rolleri de tanımlanabilir.)*

---

## 4. Açık Kaynak Lisansı (GNU AGPL-3.0) ve Özellik Kapsamı

Agro-Biotech LIMS, **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** altında özgür ve açık kaynaklı bir yerel-öncelikli LIMS olarak dağıtılır (`Copyright (C) 2026 Taha Baştuğ`).

- **Koşulsuz Sınırsız Erişim:** Tüm çekirdek ve disiplin modülleri (`plant_materials`, `analytical_chemistry` dahil), 14 bilimsel disiplin, Kalite Yönetimi (QMS/CAPA), kullanıcı sayısı ve laboratuvar sayısı herhangi bir lisans dosyası, anahtar veya abonelik gerektirmeden sınırsız çalışır.
- **Lisans ve Üçüncü Taraf Bildirimleri:** Uygulama içinde **Sistem Yönetimi → İşletim (`Ops`) → Sürüm & Lisans** ekranından veya depo/paket kökündeki [LICENSE](../LICENSE) ve [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt) dosyalarından tam lisans metnine ve gömülü bileşen bildirimlerine erişebilirsiniz.
- **Ağ Kullanımı Kaynak Kodu Yükümlülüğü (AGPL-3.0 Bölüm 13):** Değiştirilmiş bir sürümü ağ üzerinden kullanıcılara sunmanız hâlinde, karşılık gelen kaynak kodun aynı AGPL-3.0 koşullarıyla kullanıcılara sağlanması gerekir.

---

## 5. Çevrimdışı Güncelleme Prosedürü (Air-Gapped)

İnternete kapalı kurumsal ağlarda sürüm güncellemesi şu doğrulama sırasıyla yapılır:

1. **Güncelleme Paketini Edinin:** Yeni sürüm paketini (macOS için `.dmg` veya sunucu kaynak/imaj arşivi) ve eşlik eden imzalı sürüm manifestini (`release-manifest-<sürüm>.json` + `.sig` veya `releases/SHA256SUMS`) edinin.
2. **Güncelleme Öncesi Tek Tık Yedekleme:**
   - **Operasyonlar (`Ops`) → `Yedekleme Geçmişi`** sekmesinden (veya `Sürüm & Lisans` ön kontrol ekranından) tam veritabanı + depolama yedeği alın.
3. **Manifest ve İmza Doğrulaması:**
   - **Operasyonlar (`Ops`) → `Sürüm & Lisans`** sekmesindeki çevrimdışı güncelleme doğrulama alanına `release-manifest-*.json` ve `.sig` bilgisini yükleyerek gömülü Ed25519 açık anahtarıyla sürüm bütünlüğünü doğrulayın.
   - Komut satırından dosya sağlama toplamı doğrulaması:
     ```bash
     shasum -a 256 -c releases/SHA256SUMS
     ```
4. **Sürüm / Şema Downgrade Koruması:**
   - Sistem mevcut uygulama sürümünü ve uygulanan en son SQL migration numarasını (`schema_migrations`, örn. `041`) kontrol eder. Daha eski bir sürüme veya daha düşük şema sürümüne geçiş (downgrade) otomatik olarak reddedilir.
5. **Uygulamayı Güncelleyin:**
   - *macOS Masaüstü:* Uygulamayı tamamen kapatın, yeni `.dmg` içindeki `Agro-Biotech LIMS.app` dosyasını `/Applications` üzerine kopyalayın ve açın. Yeni migration'lar (varsa) açılışta otomatik ve atomik olarak uygulanır.
   - *Sunucu/Docker:* [PRODUCTION_HANDOFF.md](../PRODUCTION_HANDOFF.md) içindeki `docker compose -f docker-compose.prod.yml up -d --build` ve `npm run db:migrate` adımlarını izleyin.

---

## 6. Yedekleme, Geri Yükleme ve Felaket Kurtarma

Agro-Biotech LIMS, veritabanını (`pg_dump` özel/arşiv biçimi) ve dosya deposunu (`storage` — yüklenen belgeler, ekler ve dışa aktarım dosyaları) birlikte yedekler.

### Yedekleme
- **Arayüzden:** `Ops → Yedekleme Geçmişi` sekmesinden anlık yedek alın ve durumunu doğrulayın.
- **Sunucu CLI / Zamanlanmış Görev:** `scripts/backup.sh` ve doğrulama için `scripts/restore-verify.sh` betiklerini kullanın.

### Preflight Doğrulama ve Geri Yükleme
- Geri yükleme başlatılmadan önce sistem yedek arşivinin bütünlüğünü, SHA-256 özetini ve hedef şema uyumluluğunu (**preflight**) doğrular.
- Normal koşullarda geri yükleme öncesinde otomatik bir güvenlik yedeği (`safetyBackup`) alınır.

### Kurtarma Modu (`RESTORE_RECOVERY_REQUIRED`)
- Geri yükleme sırasında PostgreSQL geri yüklemesi tamamlanıp dosya deposu değişimi elektrik/süreç kesintisiyle yarıda kalırsa sistem açılışta **fail-closed** davranarak kurtarma kilidine girer (`/health/ready` → `503`, `recoveryRequired: true`).
- Bu durumda veri tutarsızlığını önlemek için normal yazma trafiği durdurulur; `platform_admin` hesabıyla `GET /api/v1/ops/backups/recovery-status` üzerinden durum incelenip güvenlik yedeğine dönüş tamamlanır.
- Ayrıntılı operatör prosedürü için [RESTORE_RECOVERY_RUNBOOK.md](./RESTORE_RECOVERY_RUNBOOK.md) kılavuzuna bakın.

---

## 7. Pilot / Demo Ortamı Hazırlama (`npm run seed:demo`)

Kurumsal değerlendirme, eğitim veya kullanıcı kabul testleri (UAT) için gerçekçi tarımsal biyoteknoloji verileri ve örnek tanımlayıcı veri özetleri tek komutla yüklenebilir:

```bash
npm run db:migrate
npm run seed:demo
```

### Yüklenen Pilot Senaryosu
- **2 Laboratuvar (RLS izolasyonu için):**
  - `DEMO-BIOTECH-01` — *Trakya Bitki Biyoteknolojisi Pilot Laboratuvarı*
  - `DEMO-BREED-02` — *Marmara Moleküler Islah Birimi*
- **Projeler ve Faaliyetler:** Lab 1'de `lab_members` erişimli *Mısır Kuraklık Toleransı ve Sentetik Tohum Optimizasyonu* ve `restricted` erişimli *Doku Kültürü Haploid İndüksiyon Protokolü*; Lab 2'de *Marmara Kışlık Buğday Moleküler Markör Seleksiyonu*.
- **Veriler:** 24 gerçekçi numune, 4 yapılandırılmış deney (grup/tekerrür/numune bağlantılarıyla), 2 kesinleştirilmiş (`finalized`) sayısal veri seti ve sıfır R bağımlılıklı tanımlayıcı veri özeti + `tidy` CSV/TSV dışa aktarım örnekleri.

### Pilot / Demo Hesapları *(YALNIZCA PİLOT/DEMO AMAÇLIDIR)*
> **UYARI:** Bu hesaplar ve varsayılan parola **yalnızca pilot, eğitim ve test ortamları içindir**. Gerçek üretim veritabanlarında kesinlikle kullanılmamalıdır.

- `admin.pilot@demo.agrolims.local` — `platform_admin` + `lab_admin` (`DEMO-BIOTECH-01`)
- `pi.pilot@demo.agrolims.local` — `principal_investigator` (`DEMO-BIOTECH-01`)
- `researcher.pilot@demo.agrolims.local` — `researcher` (`DEMO-BIOTECH-01`; kısıtlı projeyi ve Lab 2'yi görmez)
- `marmara.admin@demo.agrolims.local` — `lab_admin` (`DEMO-BREED-02`)
- Varsayılan parola komut çıktısında yazdırılır (`DEMO_SEED_PASSWORD` çevre değişkeniyle özelleştirilebilir).

### Güvenlik Kilitleri ve İdempotency
- Betik tamamen **idempotent**tir; aynı veritabanında tekrar çalıştırıldığında mükerrer kayıt oluşturmaz.
- `NODE_ENV=production` ortamında açık `--allow-demo-seed` bayrağı verilmeden çalışmayı reddeder (fail-closed).
- Veritabanında demo dışı mevcut laboratuvar veya kullanıcı verisi varsa mevcut kayıtları silmez/bozmaz; `--append-to-existing` bayrağı verilmedikçe güvenli uyarı vererek çıkar.

---

## 8. Sorun Giderme Hızlı Başvuru Tablosu

| Belirti / Hata Kodu | Olası Neden | Çözüm Adımı |
| :--- | :--- | :--- |
| **HTTP `503 RESTORE_RECOVERY_REQUIRED`** | Yarım kalmış geri yükleme nedeniyle sistem güvenlik kilidinde. | `Ops → Yedekleme Geçmişi` veya `GET /api/v1/ops/backups/recovery-status` üzerinden durumu kontrol edin ve [RESTORE_RECOVERY_RUNBOOK.md](./RESTORE_RECOVERY_RUNBOOK.md) adımlarını uygulayın. |
| **Açık Kaynak Lisansı ve Üçüncü Taraf Bildirimleri** | Denetim veya uyum için AGPL-3.0 lisans metni veya üçüncü taraf açık kaynak bildirimleri gerekiyor. | Depo kökündeki [LICENSE](../LICENSE) ve [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt) dosyalarına (macOS `.app` paketinde `Contents/Resources/legal/` altında veya `Ops → Sürüm & Lisans` ekranından) erişebilirsiniz. |

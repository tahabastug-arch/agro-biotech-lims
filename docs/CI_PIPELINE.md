# Agro-Biotech LIMS — CI/CD Pipeline Kılavuzu

Doğrulama ve paketleme süreçleri hem GitHub Actions iş akışları (`.github/workflows/ci.yml`, `.github/workflows/build-windows-offline.yml`) hem de sağlayıcıdan bağımsız yerel betikler ([scripts/ci-verify.sh](../scripts/ci-verify.sh), [scripts/deployment-preflight.sh](../scripts/deployment-preflight.sh)) üzerinden yürütülür.

- **Kaynak Kod ve Sürümler:** https://github.com/tahabastug-arch/agro-biotech-lims · https://github.com/tahabastug-arch/agro-biotech-lims/releases
- **Canlı Vitrin:** https://lims.tahabastug.com

## Pipeline Aşamaları

1. **Bağımlılık Kurulumu:** `npm ci` (lockfile üzerinden deterministik kurulum)
2. **Typecheck (Tüm Çalışma Alanları):** `npm run typecheck` (`backend`, `frontend`, `desktop`)
3. **Frontend Birim ve Arayüz Testleri:** `npm --workspace=frontend run test`
4. **Backend Birim, PostgreSQL RLS ve API Testleri:** `npm test` (geçici izole PostgreSQL kümesi üzerinde `001`–`031` migration + RLS + tanımlayıcı veri özeti + smoke testler; sıfır R bağımlılığı)
5. **Üçüncü Taraf Lisans Bildirim Doğrulaması:** `npm run notices:check`
6. **Production Build:** `npm run build` (`backend`, `frontend`, `desktop`)
7. **Kabuk Betiği Sözdizimi Kontrolü:** `bash -n scripts/*.sh`
8. **Dağıtım Öncesi Güvenlik & Yapılandırma Kontrolü:** `./scripts/deployment-preflight.sh`
9. **Docker İmaj Derlemesi (Docker runner üzerinde):** `backend/Dockerfile` (`runtime-api`) ve `frontend/Dockerfile` (PostgreSQL 16.4 Alpine + Caddy 2.8 Alpine)
10. **Compose Yapılandırma Doğrulaması (Docker runner üzerinde):** `docker compose -f docker-compose.prod.yml --env-file ... config -q`
11. **Windows 10/11 Çevrimdışı Paket Derlemesi:** `.github/workflows/build-windows-offline.yml` (`scripts/package-windows-offline.sh --platform linux/amd64`)
12. **Dağıtım Kabulü:** Yalnızca staging/üretim runner üzerinde geçici olmayan gerçek gizli anahtarlar (CI secret store) ile çalıştırılır; pipeline dosyalarına asla gerçek secret yazılmaz.

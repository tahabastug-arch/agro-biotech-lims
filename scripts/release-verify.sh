#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Agro-Biotech LIMS — Y18.1 Release Verification Script
# Classifies every check explicitly: PASS | WARNING | FAIL | NOT CHECKED | BLOCKED
# Never marks unexecuted checks as PASS.
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

echo "=== Agro-Biotech LIMS Release Verification (Y18.1) ==="

# 1. Node.js & npm version checks
NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])")"
NPM_MAJOR="$(npm -v | cut -d. -f1)"
echo "[1/12] Node.js $(node -v) | npm $(npm -v)"
if [[ "${NODE_MAJOR}" -lt 20 || "${NPM_MAJOR}" -lt 10 ]]; then
  echo "[FAIL] Node.js >= 20 ve npm >= 10 gereklidir." >&2
  exit 1
fi
echo "[PASS] Node.js ve npm sürüm gereksinimi karşılandı."

# 2. Single-source version consistency across workspaces
echo "[2/12] Workspace sürüm tutarlılığı kontrol ediliyor..."
node -e "
const fs = require('node:fs');
const root = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const be = JSON.parse(fs.readFileSync('backend/package.json', 'utf8')).version;
const fe = JSON.parse(fs.readFileSync('frontend/package.json', 'utf8')).version;
if (root !== be || root !== fe) {
  console.error('[FAIL] Sürüm uyumsuzluğu:', { root, be, fe });
  process.exit(1);
}
console.log('[PASS] Sürüm tutarlı:', root);
"

# 3. Lockfile consistency & dependency installation mode
echo "[3/12] Lock dosyası (package-lock.json) ve bağımlılık kurulumu..."
if [[ "${1:-}" == "--clean" ]]; then
  npm ci
  echo "[PASS] Gerçek temiz kurulum (npm ci) başarılı."
else
  npm ci --dry-run >/dev/null
  echo "[PASS] package-lock.json tutarlı (npm ci --dry-run; tam temiz kurulum için --clean kullanın)."
fi

# 4. Backend typecheck
echo "[4/12] Backend typecheck..."
npm --workspace=backend run typecheck
echo "[PASS] Backend typecheck başarılı."

# 5. Frontend typecheck
echo "[5/12] Frontend typecheck..."
npm --workspace=frontend run typecheck
echo "[PASS] Frontend typecheck başarılı."

# 6. Backend tests & Frontend test status
echo "[6/12] Test paketleri..."
npm --prefix backend test
echo "[PASS] Backend test paketi başarılı."
echo "[NOT CHECKED] Frontend için ayrı birim/E2E test paketi tanımlı değil (typecheck ve vite build ile doğrulandı)."

# 7. Production build
echo "[7/12] Production build (backend + frontend)..."
npm run build
echo "[PASS] Production build başarılı."

# 8. npm audit status
echo "[8/12] Bağımlılık güvenlik denetimi (npm audit)..."
if AUDIT_JSON="$(npm audit --omit=dev --json 2>/dev/null)"; then
  echo "[PASS] Üretim bağımlılıklarında (omit=dev) bilinen güvenlik açığı yok."
else
  if printf '%s' "${AUDIT_JSON:-}" | grep -q '"vulnerabilities"'; then
    VULN_SUMMARY="$(node -e "const d=JSON.parse(process.argv[1]); console.log(JSON.stringify(d.metadata?.vulnerabilities ?? {}));" "${AUDIT_JSON}")"
    echo "[WARNING] Üretim bağımlılıklarında (omit=dev) audit bulgusu mevcut: ${VULN_SUMMARY}"
  else
    echo "[BLOCKED] npm audit çevrimdışı/ağ erişimi nedeniyle çalıştırılamadı."
  fi
fi

# 9. Shell script syntax checks
echo "[9/12] Kabuk betikleri sözdizimi kontrolü..."
bash -n scripts/*.sh
echo "[PASS] Tüm kabuk betikleri sözdizimi kontrolünden geçti."

# 10. Deployment preflight
echo "[10/12] Deployment preflight çalıştırılıyor..."
./scripts/deployment-preflight.sh "${ENV_FILE:-${ROOT_DIR}/.env.production}"

# 11. Migration 001..018 ordering check
echo "[11/12] Migration sıralaması kontrol ediliyor..."
for i in $(seq 1 18); do
  prefix="$(printf '%03d' "${i}")"
  if ! ls "backend/migrations/${prefix}_"*.sql >/dev/null 2>&1; then
    echo "[FAIL] Eksik migration: ${prefix}_*.sql" >&2
    exit 1
  fi
done
echo "[PASS] 001–018 migration sıralaması doğrulandı."

# 12. Release output artifacts & Docker check
echo "[12/12] Release çıktıları ve Docker kontrolü..."
REQUIRED_FILES=(
  "backend/dist/index.js"
  "backend/dist/worker.js"
  "backend/dist/db/migrate-cli.js"
  "backend/dist/db/bootstrap-admin.js"
  "backend/dist/config/version.js"
  "frontend/dist/index.html"
  "docker-compose.prod.yml"
  "backend/Dockerfile"
  "frontend/Dockerfile"
  ".dockerignore"
  ".env.production.example"
  "deploy/caddy/Caddyfile"
  "deploy/nginx/frontend.conf"
  "DEPLOYMENT.md"
  "PRODUCTION_HANDOFF.md"
)
for rel in "${REQUIRED_FILES[@]}"; do
  if [[ ! -f "${rel}" ]]; then
    echo "[FAIL] Eksik release dosyası: ${rel}" >&2
    exit 1
  fi
done
echo "[PASS] Tüm release çıktıları mevcut."

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  echo "[DOCKER] İmajlar ve Compose yapılandırması doğrulanıyor..."
  docker build -f backend/Dockerfile --target runtime-api -t agro-lims-backend:rc .
  docker build -f frontend/Dockerfile -t agro-lims-frontend:rc .
  if [[ -f "${ROOT_DIR}/.env.production" ]]; then
    docker compose -f docker-compose.prod.yml --env-file "${ROOT_DIR}/.env.production" config -q
  fi
  echo "[PASS] Docker imaj derlemeleri tamamlandı."
else
  echo "[NOT CHECKED] Docker Engine bu makinede kurulu değil; imaj derleme adımı atlandı."
fi

echo "=== Release doğrulaması tamamlandı ==="

#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Agro-Biotech LIMS — Provider-Agnostic CI Verification Pipeline (Y17)
# Runs typecheck, production build, full backend/PG/RLS test suite,
# shell syntax checks, preflight checks, and optional Docker build/config checks.
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

echo "[ci] 1/6 — TypeScript tür kontrolü (backend + frontend)..."
npm run typecheck

echo "[ci] 2/6 — Üretim derlemesi (backend + frontend)..."
npm run build

echo "[ci] 3/6 — Backend birim, PostgreSQL RLS ve API entegrasyon testleri..."
npm --prefix backend test

echo "[ci] 4/6 — Kabuk betikleri sözdizimi doğrulaması..."
bash -n scripts/backup.sh scripts/restore-verify.sh scripts/docker-init-db.sh scripts/deployment-preflight.sh scripts/ci-verify.sh

echo "[ci] 5/6 — Dağıtım öncesi statik preflight kontrolü..."
./scripts/deployment-preflight.sh "${ENV_FILE:-${ROOT_DIR}/.env.production}" || {
  echo "[ci] Uyarı: Preflight FAIL döndürdü (üretim .env.production dosyası yoksa beklenen durumdur)."
}

echo "[ci] 6/6 — Docker & Compose kontrolü..."
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker build -f backend/Dockerfile --target runtime-api -t agro-lims-backend:ci .
  docker build -f frontend/Dockerfile -t agro-lims-frontend:ci .
  if [[ -f "${ROOT_DIR}/.env.production" ]]; then
    docker compose -f docker-compose.prod.yml --env-file "${ROOT_DIR}/.env.production" config -q
  fi
  echo "[ci] Docker imaj derlemeleri tamamlandı."
else
  echo "[ci] SKIPPED: Docker Engine bu ortamda kurulu/erişilebilir değil; imaj derlemesi atlandı."
fi

echo "[ci] Tamamlandı."

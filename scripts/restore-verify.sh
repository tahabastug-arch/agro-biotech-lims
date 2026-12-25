#!/usr/bin/env bash
set -euo pipefail

# Agro-Biotech LIMS — Isolated Restore Verification Script
# SECURITY RULE: Never restores onto the live production database automatically.
# Always targets a separate, explicitly provided TEST_RESTORE_DATABASE_URL.

if ! command -v pg_restore >/dev/null 2>&1; then
  echo "HATA: pg_restore sistemde kurulu değil." >&2
  exit 1
fi

BACKUP_DIR_PATH="${1:-}"
TARGET_DB_URL="${TEST_RESTORE_DATABASE_URL:-}"

if [[ -z "${BACKUP_DIR_PATH}" || -z "${TARGET_DB_URL}" ]]; then
  echo "Kullanım: TEST_RESTORE_DATABASE_URL=postgres://... ./scripts/restore-verify.sh <yedek-klasoru>" >&2
  exit 1
fi

if [[ "${TARGET_DB_URL}" == "${DATABASE_MIGRATE_URL:-}" || "${TARGET_DB_URL}" == "${DATABASE_APP_URL:-}" ]]; then
  echo "GÜVENLİK ENGELİ: Geri yükleme doğrulaması canlı veritabanı URL'sine uygulanamaz!" >&2
  exit 1
fi

if [[ -f "${BACKUP_DIR_PATH}/SHA256SUMS" ]]; then
  echo "[restore-verify] SHA-256 bütünlük kontrolü yapılıyor..."
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -c "${BACKUP_DIR_PATH}/SHA256SUMS"
  else
    sha256sum -c "${BACKUP_DIR_PATH}/SHA256SUMS"
  fi
fi

echo "[restore-verify] Test veritabanına geri yükleniyor..."
pg_restore --clean --if-exists --no-owner --no-acl --dbname="${TARGET_DB_URL}" "${BACKUP_DIR_PATH}/database.dump"

echo "[restore-verify] Geri yükleme doğrulaması tamamlandı."

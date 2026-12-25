#!/usr/bin/env bash
set -euo pipefail

# Agro-Biotech LIMS — Production PostgreSQL + Storage Backup Script
# Usage: DATABASE_MIGRATE_URL=... STORAGE_LOCAL_ROOT=./.storage BACKUP_DIR=./.backups ./scripts/backup.sh

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "HATA: pg_dump sistemde kurulu değil. Üretim ortamında PostgreSQL client araçları (pg_dump/pg_restore) gereklidir." >&2
  exit 1
fi

if [[ -z "${DATABASE_MIGRATE_URL:-}" ]]; then
  echo "HATA: DATABASE_MIGRATE_URL ortam değişkeni tanımlı olmalıdır." >&2
  exit 1
fi

STORAGE_ROOT="${STORAGE_LOCAL_ROOT:-./.storage}"
BACKUP_ROOT="${BACKUP_DIR:-./.backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_DIR="${BACKUP_ROOT}/pg-${STAMP}"

mkdir -p "${OUT_DIR}"

echo "[backup] PostgreSQL dump alınıyor (${OUT_DIR}/database.dump)..."
pg_dump --format=custom --no-owner --no-acl --file="${OUT_DIR}/database.dump" "${DATABASE_MIGRATE_URL}"

if [[ -d "${STORAGE_ROOT}" ]]; then
  echo "[backup] Dosya depolama arşivi oluşturuluyor (${OUT_DIR}/storage.tar.gz)..."
  tar -czf "${OUT_DIR}/storage.tar.gz" -C "${STORAGE_ROOT}" .
fi

if command -v shasum >/dev/null 2>&1; then
  (cd "${OUT_DIR}" && shasum -a 256 ./* > SHA256SUMS)
elif command -v sha256sum >/dev/null 2>&1; then
  (cd "${OUT_DIR}" && sha256sum ./* > SHA256SUMS)
fi

RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
if [[ "${RETENTION_DAYS}" =~ ^[0-9]+$ ]] && [[ "${RETENTION_DAYS}" -gt 0 ]]; then
  find "${BACKUP_ROOT}" -maxdepth 1 -type d -name 'pg-*' -mtime "+${RETENTION_DAYS}" -exec rm -rf {} + || true
fi

if [[ -n "${BACKUP_OFFSITE_URI:-}" ]] && command -v aws >/dev/null 2>&1; then
  echo "[backup] Harici hedefe aktarılıyor (${BACKUP_OFFSITE_URI}/pg-${STAMP}/)..."
  aws s3 cp "${OUT_DIR}" "${BACKUP_OFFSITE_URI%/}/pg-${STAMP}/" --recursive
else
  echo "[uyarı] BACKUP_OFFSITE_URI tanımlı değil veya aws CLI bulunamadı; yedekler yalnızca yerel diskte tutuldu."
fi

echo "[backup] Tamamlandı: ${OUT_DIR}"

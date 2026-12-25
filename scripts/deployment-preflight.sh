#!/usr/bin/env bash
set -uo pipefail

# ==============================================================================
# Agro-Biotech LIMS — Y17 Deployment Preflight Check Tool
# Read-only verification: never modifies databases, deletes files, or alters state.
# Classifications: PASS | WARNING | FAIL | NOT CHECKED
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${ROOT_DIR}/docker-compose.prod.yml"
ENV_FILE="${1:-${ENV_FILE:-${ROOT_DIR}/.env.production}}"

PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0
NOT_CHECKED_COUNT=0

log_pass()        { PASS_COUNT=$((PASS_COUNT + 1)); printf '[PASS]        %s\n' "$1"; }
log_warn()        { WARN_COUNT=$((WARN_COUNT + 1)); printf '[WARNING]     %s\n' "$1"; }
log_fail()        { FAIL_COUNT=$((FAIL_COUNT + 1)); printf '[FAIL]        %s\n' "$1"; }
log_not_checked() { NOT_CHECKED_COUNT=$((NOT_CHECKED_COUNT + 1)); printf '[NOT CHECKED] %s\n' "$1"; }

echo "=== Agro-Biotech LIMS Deployment Preflight ==="
echo "Proje dizini : ${ROOT_DIR}"
echo "Ortam dosyası: ${ENV_FILE}"
echo ""

# 1. Docker Engine & Compose v2
DOCKER_AVAILABLE=0
if command -v docker >/dev/null 2>&1; then
  if docker info >/dev/null 2>&1; then
    log_pass "Docker Engine erişilebilir."
    DOCKER_AVAILABLE=1
  else
    log_warn "docker CLI kurulu ancak Docker daemon erişilemiyor."
  fi
  if docker compose version >/dev/null 2>&1; then
    log_pass "Docker Compose v2 kullanılabilir."
  else
    log_fail "Docker Compose v2 bulunamadı."
  fi
else
  log_not_checked "Docker Engine kurulu değil; konteyner çalışma zamanı denetlenemedi."
  log_not_checked "Docker Compose v2 kurulu değil; compose config komutu çalıştırılamadı."
fi

# 2. Compose dosyası & kalıcı volume tanımları
if [[ -f "${COMPOSE_FILE}" ]]; then
  log_pass "Üretim Compose dosyası mevcut: docker-compose.prod.yml"
  for vol in pgdata_prod storage_data_prod caddy_data caddy_config; do
    if grep -qE "^[[:space:]]*${vol}:" "${COMPOSE_FILE}"; then
      log_pass "Kalıcı volume tanımı mevcut: ${vol}"
    else
      log_fail "Kalıcı volume tanımı eksik: ${vol}"
    fi
  done
else
  log_fail "docker-compose.prod.yml bulunamadı."
fi

# 3. Reverse proxy yapılandırma dosyaları
for cfg in "${ROOT_DIR}/deploy/caddy/Caddyfile" "${ROOT_DIR}/deploy/nginx/frontend.conf" "${ROOT_DIR}/backend/Dockerfile" "${ROOT_DIR}/frontend/Dockerfile"; do
  if [[ -f "${cfg}" ]]; then
    log_pass "Yapılandırma dosyası mevcut: ${cfg#${ROOT_DIR}/}"
  else
    log_fail "Yapılandırma dosyası eksik: ${cfg#${ROOT_DIR}/}"
  fi
done

# 4. Migration dosyaları (001..018)
MIG_DIR="${ROOT_DIR}/backend/migrations"
if [[ -d "${MIG_DIR}" ]]; then
  MIG_COUNT="$(find "${MIG_DIR}" -maxdepth 1 -type f -name '*.sql' | wc -l | tr -d ' ')"
  if [[ "${MIG_COUNT}" -ge 18 ]]; then
    log_pass "Migration dosyaları mevcut (${MIG_COUNT} adet SQL dosyası)."
  else
    log_fail "Eksik migration dosyaları (beklenen >= 18, bulunan ${MIG_COUNT})."
  fi
  MISSING_SEQ=0
  for i in $(seq 1 18); do
    prefix="$(printf '%03d' "${i}")"
    if ! ls "${MIG_DIR}/${prefix}_"*.sql >/dev/null 2>&1; then
      log_fail "Eksik sıralı migration: ${prefix}_*.sql"
      MISSING_SEQ=1
    fi
  done
  if [[ "${MISSING_SEQ}" -eq 0 ]]; then
    log_pass "001–018 migration sıralaması eksiksiz."
  fi
else
  log_fail "Migration dizini bulunamadı: ${MIG_DIR}"
fi

# 5. Port çakışma kontrolü (80, 443)
if command -v lsof >/dev/null 2>&1; then
  for p in 80 443; do
    if lsof -nP -iTCP:"${p}" -sTCP:LISTEN >/dev/null 2>&1; then
      log_warn "Port ${p} şu anda başka bir süreç tarafından dinleniyor."
    else
      log_pass "Port ${p} boş (çakışma yok)."
    fi
  done
else
  log_not_checked "Port çakışma kontrolü (lsof bulunamadı)."
fi

# 6. Ortam değişkenleri & secret kontrolleri
if [[ -f "${ENV_FILE}" ]]; then
  log_pass "Ortam dosyası okunuyor: ${ENV_FILE}"
  # Güvenli anahtar=değer ayrıştırma (dosyayı source etmeden veya yan etki olmadan)
  get_env_val() {
    local key="$1"
    local line
    line="$(grep -E "^[[:space:]]*${key}=" "${ENV_FILE}" | tail -n 1 || true)"
    line="${line#*=}"
    line="${line%\"}"
    line="${line#\"}"
    printf '%s' "${line}"
  }

  NODE_ENV_VAL="$(get_env_val NODE_ENV)"
  [[ "${NODE_ENV_VAL}" == "production" ]] && log_pass "NODE_ENV=production" || log_fail "NODE_ENV 'production' olmalıdır (bulunan: '${NODE_ENV_VAL}')."

  DOMAIN_VAL="$(get_env_val DOMAIN_NAME)"
  EMAIL_VAL="$(get_env_val TLS_ACME_EMAIL)"
  if [[ -n "${DOMAIN_VAL}" && "${DOMAIN_VAL}" != "lims.kurumunuz.org" ]]; then
    log_pass "DOMAIN_NAME tanımlı: ${DOMAIN_VAL}"
  else
    log_warn "DOMAIN_NAME varsayılan veya boş ('${DOMAIN_VAL}'); gerçek alan adı gereklidir."
  fi
  if [[ -n "${EMAIL_VAL}" && "${EMAIL_VAL}" != "devops@kurumunuz.org" ]]; then
    log_pass "TLS_ACME_EMAIL tanımlı."
  else
    log_warn "TLS_ACME_EMAIL varsayılan veya boş; ACME bildirimleri için gerçek e-posta girin."
  fi

  ORIGINS_VAL="$(get_env_val ALLOWED_ORIGINS)"
  if [[ "${ORIGINS_VAL}" == https://* && "${ORIGINS_VAL}" != *"*"* ]]; then
    log_pass "ALLOWED_ORIGINS HTTPS olarak yapılandırılmış."
  else
    log_fail "ALLOWED_ORIGINS üretimde https:// ile başlamalı ve joker (*) içermemelidir."
  fi

  TRUST_VAL="$(get_env_val TRUST_PROXY)"
  if [[ "${TRUST_VAL}" == "true" || "${TRUST_VAL}" == "*" ]]; then
    log_fail "TRUST_PROXY üretimde koşulsuz '${TRUST_VAL}' olamaz."
  else
    log_pass "TRUST_PROXY güvenli yapılandırılmış: '${TRUST_VAL:-loopback,uniquelocal}'"
  fi

  for sec_key in SESSION_SECRET CSRF_SECRET POSTGRES_SUPERUSER_PASSWORD LIMS_OWNER_PASSWORD LIMS_APP_PASSWORD; do
    sec_val="$(get_env_val "${sec_key}")"
    if [[ -z "${sec_val}" ]]; then
      log_fail "${sec_key} boş."
    elif [[ "${sec_val}" =~ REPLACE_WITH|CHANGE_ME|example|dev_only|local_dev ]]; then
      log_fail "${sec_key} yer tutucu/örnek değer içeriyor."
    elif [[ "${#sec_val}" -lt 16 ]]; then
      log_fail "${sec_key} uzunluğu 16 karakterden kısa."
    elif [[ "${#sec_val}" -lt 32 && ( "${sec_key}" == "SESSION_SECRET" || "${sec_key}" == "CSRF_SECRET" ) ]]; then
      log_warn "${sec_key} 16+ karakter ancak üretim için >= 32 karakter önerilir."
    else
      log_pass "${sec_key} uzunluk ve biçim kontrolünden geçti."
    fi
  done

  OWNER_PW="$(get_env_val LIMS_OWNER_PASSWORD)"
  APP_PW="$(get_env_val LIMS_APP_PASSWORD)"
  if [[ -n "${OWNER_PW}" && -n "${APP_PW}" && "${OWNER_PW}" == "${APP_PW}" ]]; then
    log_fail "LIMS_OWNER_PASSWORD ve LIMS_APP_PASSWORD birbirinden farklı olmalıdır."
  elif [[ -n "${OWNER_PW}" && -n "${APP_PW}" ]]; then
    log_pass "lims_owner ve lims_app parolaları birbirinden farklı."
  fi

  STORAGE_PROV="$(get_env_val STORAGE_PROVIDER)"
  STORAGE_DIR="$(get_env_val STORAGE_LOCAL_ROOT)"
  if [[ "${STORAGE_PROV}" == "s3_compatible" ]]; then
    S3_EP="$(get_env_val S3_ENDPOINT)"
    S3_BK="$(get_env_val S3_BUCKET)"
    if [[ -n "${S3_EP}" && -n "${S3_BK}" ]]; then
      log_pass "S3 uyumlu depolama değişkenleri tanımlı (canlı bağlantı bu betikte test edilmez)."
    else
      log_fail "STORAGE_PROVIDER=s3_compatible ancak S3_ENDPOINT veya S3_BUCKET eksik."
    fi
  else
    TARGET_STORAGE="${STORAGE_DIR:-${ROOT_DIR}/.storage}"
    if [[ -d "${TARGET_STORAGE}" && -w "${TARGET_STORAGE}" ]]; then
      log_pass "Yerel depolama dizini yazılabilir: ${TARGET_STORAGE}"
    else
      log_warn "Yerel depolama dizini henüz yok veya yazılabilir değil: ${TARGET_STORAGE} (konteyner volume'u ilk başlatmada oluşturulacaktır)."
    fi
  fi

  BACKUP_OUT="$(get_env_val BACKUP_DIR)"
  OFFSITE_URI="$(get_env_val BACKUP_OFFSITE_URI)"
  if [[ -n "${BACKUP_OUT}" ]]; then
    log_pass "BACKUP_DIR tanımlı: ${BACKUP_OUT}"
  else
    log_warn "BACKUP_DIR tanımlı değil."
  fi
  if [[ -n "${OFFSITE_URI}" ]]; then
    log_pass "BACKUP_OFFSITE_URI tanımlı."
  else
    log_warn "BACKUP_OFFSITE_URI tanımlı değil; yedekler yalnızca yerel diskte tutulacaktır."
  fi

  if [[ "${DOCKER_AVAILABLE}" -eq 1 ]] && docker compose version >/dev/null 2>&1; then
    if docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" config -q >/dev/null 2>&1; then
      log_pass "docker compose -f docker-compose.prod.yml config doğrulaması geçti."
    else
      log_fail "docker compose config doğrulaması başarısız."
    fi
  fi
else
  log_warn "Üretim ortam dosyası bulunamadı (${ENV_FILE}); secret ve env kontrolleri atlandı (.env.production.example şablonunu kopyalayın)."
fi

echo ""
echo "=== Özet ==="
printf 'PASS: %d | WARNING: %d | FAIL: %d | NOT CHECKED: %d\n' \
  "${PASS_COUNT}" "${WARN_COUNT}" "${FAIL_COUNT}" "${NOT_CHECKED_COUNT}"

if [[ "${FAIL_COUNT}" -gt 0 ]]; then
  exit 1
fi
exit 0

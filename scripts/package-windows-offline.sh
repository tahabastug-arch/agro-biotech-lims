#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Agro-Biotech LIMS — Windows 10/11 Offline Package Builder
# Produces:
#   <out-dir>/agro-biotech-lims-windows-v<version>/
#   <out-dir>/agro-biotech-lims-windows-v<version>.zip
#   <out-dir>/agro-biotech-lims-windows-v<version>.zip.sha256
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

PLATFORM="linux/amd64"
SCRIPTS_ONLY=0
OUT_DIR="${ROOT_DIR}/dist-windows-offline"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --platform)
      if [[ $# -lt 2 || -z "${2}" ]]; then
        echo "[win-pkg] Hata: --platform bir değer gerektirir (ör. linux/amd64)." >&2
        exit 1
      fi
      PLATFORM="$2"
      shift 2
      ;;
    --scripts-only|--dry-run)
      SCRIPTS_ONLY=1
      shift
      ;;
    --out-dir)
      if [[ $# -lt 2 || -z "${2}" ]]; then
        echo "[win-pkg] Hata: --out-dir bir dizin yolu gerektirir." >&2
        exit 1
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      echo "Kullanım: ./scripts/package-windows-offline.sh [--platform linux/amd64] [--scripts-only|--dry-run] [--out-dir <dizin>]"
      exit 0
      ;;
    *)
      echo "[win-pkg] Hata: Bilinmeyen argüman: $1" >&2
      exit 1
      ;;
  esac
done

VERSION="$(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).version")"
PKG_NAME="agro-biotech-lims-windows-v${VERSION}"
STAGE_DIR="${OUT_DIR}/${PKG_NAME}"
ZIP_PATH="${OUT_DIR}/${PKG_NAME}.zip"
SHA_PATH="${ZIP_PATH}.sha256"

echo "[win-pkg] Paket hazırlanıyor: ${PKG_NAME} (platform=${PLATFORM}, scriptsOnly=${SCRIPTS_ONLY})"
rm -rf "${STAGE_DIR}" "${ZIP_PATH}" "${SHA_PATH}"
mkdir -p \
  "${STAGE_DIR}/deploy/windows-offline" \
  "${STAGE_DIR}/scripts" \
  "${STAGE_DIR}/images" \
  "${STAGE_DIR}/backups"

# Copy launcher scripts, guides, license notices, and compose files
cp "${ROOT_DIR}/LICENSE" "${STAGE_DIR}/LICENSE"
cp "${ROOT_DIR}/THIRD_PARTY_NOTICES.txt" "${STAGE_DIR}/THIRD_PARTY_NOTICES.txt"
cp "${ROOT_DIR}/deploy/windows-offline/baslat.bat" "${STAGE_DIR}/baslat.bat"
cp "${ROOT_DIR}/deploy/windows-offline/baslat.ps1" "${STAGE_DIR}/baslat.ps1"
cp "${ROOT_DIR}/deploy/windows-offline/durdur.bat" "${STAGE_DIR}/durdur.bat"
cp "${ROOT_DIR}/deploy/windows-offline/yedekle.bat" "${STAGE_DIR}/yedekle.bat"
cp "${ROOT_DIR}/deploy/windows-offline/KURULUM-TR.txt" "${STAGE_DIR}/KURULUM-TR.txt"
cp "${ROOT_DIR}/deploy/windows-offline/INSTALL-EN.txt" "${STAGE_DIR}/INSTALL-EN.txt"
cp "${ROOT_DIR}/deploy/windows-offline/docker-compose.windows.override.yml" "${STAGE_DIR}/docker-compose.windows.override.yml"
cp "${ROOT_DIR}/deploy/windows-offline/Caddyfile.local" "${STAGE_DIR}/deploy/windows-offline/Caddyfile.local"

cp "${ROOT_DIR}/docker-compose.prod.yml" "${STAGE_DIR}/docker-compose.prod.yml"
cp "${ROOT_DIR}/.env.production.example" "${STAGE_DIR}/.env.production.example"
cp "${ROOT_DIR}/scripts/docker-init-db.sh" "${STAGE_DIR}/scripts/docker-init-db.sh"
chmod +x "${STAGE_DIR}/scripts/docker-init-db.sh"

if [[ "${SCRIPTS_ONLY}" -eq 0 ]]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "[win-pkg] Hata: Tam imaj paketlemesi için docker CLI gereklidir (yalnızca betikler için --scripts-only kullanın)." >&2
    exit 1
  fi

  echo "[win-pkg] Konteyner imajları çapraz derleniyor (${PLATFORM})..."
  docker buildx build --platform "${PLATFORM}" --load \
    -f "${ROOT_DIR}/backend/Dockerfile" --target runtime-api \
    -t agro-biotech-lims-backend:offline "${ROOT_DIR}"

  docker buildx build --platform "${PLATFORM}" --load \
    -f "${ROOT_DIR}/frontend/Dockerfile" \
    -t agro-biotech-lims-frontend:offline "${ROOT_DIR}"

  docker pull --platform "${PLATFORM}" postgres:16.4-alpine
  docker pull --platform "${PLATFORM}" caddy:2.8.4-alpine

  ARCHIVE_PATH="${STAGE_DIR}/images/agro-biotech-lims-images-${PLATFORM//\//-}.tar.gz"
  echo "[win-pkg] İmaj arşivi sıkıştırılıyor: ${ARCHIVE_PATH}"
  docker save \
    agro-biotech-lims-backend:offline \
    agro-biotech-lims-frontend:offline \
    postgres:16.4-alpine \
    caddy:2.8.4-alpine | gzip -c > "${ARCHIVE_PATH}"
else
  cat <<'EOF' > "${STAGE_DIR}/images/README.txt"
Bu paket --scripts-only modu ile üretilmiştir; çevrimdışı konteyner imaj arşivleri (.tar.gz) içermez.
Tam çevrimdışı dağıtım için: ./scripts/package-windows-offline.sh --platform linux/amd64
EOF
fi

if ! command -v zip >/dev/null 2>&1; then
  echo "[win-pkg] Hata: zip komutu bulunamadı." >&2
  exit 1
fi

echo "[win-pkg] ZIP arşivi oluşturuluyor: ${ZIP_PATH}"
(
  cd "${OUT_DIR}"
  zip -rq -n .gz:.tgz "${PKG_NAME}.zip" "${PKG_NAME}"
)

if command -v shasum >/dev/null 2>&1; then
  (cd "${OUT_DIR}" && shasum -a 256 "${PKG_NAME}.zip" > "${PKG_NAME}.zip.sha256")
elif command -v sha256sum >/dev/null 2>&1; then
  (cd "${OUT_DIR}" && sha256sum "${PKG_NAME}.zip" > "${PKG_NAME}.zip.sha256")
else
  echo "[win-pkg] Hata: shasum veya sha256sum bulunamadı." >&2
  exit 1
fi

ZIP_BYTES="$(wc -c < "${ZIP_PATH}" | tr -d '[:space:]')"
ZIP_SIZE_HUMAN="$(node -e '
  const bytes = Number(process.argv[1]);
  const mb = (bytes / (1024 * 1024)).toFixed(2);
  const gb = (bytes / (1024 * 1024 * 1024)).toFixed(3);
  console.log(`${mb} MB (${gb} GB, ${bytes} bayt)`);
' "${ZIP_BYTES}")"
GH_RELEASE_LIMIT_BYTES=2147483648

echo "[win-pkg] Tamamlandı:"
echo "  Klasör : ${STAGE_DIR}"
echo "  ZIP    : ${ZIP_PATH}"
echo "  Boyut  : ${ZIP_SIZE_HUMAN}"
echo "  SHA256 : $(cat "${SHA_PATH}")"
if [[ "${ZIP_BYTES}" -ge "${GH_RELEASE_LIMIT_BYTES}" ]]; then
  echo "[win-pkg] UYARI: ZIP boyutu GitHub Release 2 GB (2147483648 bayt) sınırını aşıyor!" >&2
else
  echo "[win-pkg] Bilgi: ZIP boyutu GitHub Release 2 GB sınırının altında."
fi

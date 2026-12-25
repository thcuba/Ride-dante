#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VERSION="${1:-$(node -e "import('fs').then(fs => console.log(JSON.parse(fs.readFileSync('${PKG_ROOT}/package.json', 'utf8')).version))")}"

if [[ ! "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid package version: ${VERSION}" >&2
  exit 1
fi

BUILD_DIR="${PKG_ROOT}/build-archive"
STAGE_NAME="aes67-virtual-soundcard-${VERSION}"
STAGE_DIR="${BUILD_DIR}/${STAGE_NAME}"
OUT_DIR="${BUILD_DIR}/out"
ARCHIVE_NAME="${STAGE_NAME}.tar.gz"

node "${SCRIPT_DIR}/check-isolation.mjs"

if [[ ! -f "${PKG_ROOT}/dist/index.html" ]]; then
  echo "Missing dist/index.html — running standalone UI build first..."
  (cd "${PKG_ROOT}" && npm run build)
fi

rm -rf "${BUILD_DIR}"
mkdir -p "${STAGE_DIR}/src" "${OUT_DIR}"

cp "${PKG_ROOT}/package.json" "${PKG_ROOT}/tsconfig.json" "${PKG_ROOT}/README.md" "${STAGE_DIR}/"
cp -r "${PKG_ROOT}/dist" "${STAGE_DIR}/dist"
cp -r "${PKG_ROOT}/src"/* "${STAGE_DIR}/src/"
find "${STAGE_DIR}/src" -type f -name '*.test.ts' -delete

tar -C "${BUILD_DIR}" -czf "${OUT_DIR}/${ARCHIVE_NAME}" "${STAGE_NAME}"
(cd "${OUT_DIR}" && sha256sum "${ARCHIVE_NAME}" > "${ARCHIVE_NAME}.sha256")

echo "Created archive: ${OUT_DIR}/${ARCHIVE_NAME}"
echo "Created checksum: ${OUT_DIR}/${ARCHIVE_NAME}.sha256"

#!/usr/bin/env bash
# Backup PostgreSQL database from the running Docker container in custom compressed format.
# Never prints credentials or config.env contents.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-pos-postgres}"
POSTGRES_USER="${POSTGRES_USER:-pos}"
POSTGRES_DB="${POSTGRES_DB:-pos}"
BACKUP_DIR="${BACKUP_DIR:-${REPO_ROOT}/backups}"
VERIFY_AFTER=0

usage() {
  cat <<'EOF'
Usage: scripts/backup-db.sh [--dir <path>] [--container <name>] [--verify]

Creates a timestamped PostgreSQL custom-format (.dump) backup plus a SHA-256
checksum file and checks archive integrity via pg_restore --list.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      BACKUP_DIR="$2"
      shift 2
      ;;
    --container)
      POSTGRES_CONTAINER="$2"
      shift 2
      ;;
    --verify)
      VERIFY_AFTER=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

mkdir -p "${BACKUP_DIR}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/satisfecho_${POSTGRES_DB}_${TS}.dump"
TMP_FILE="${OUT_FILE}.tmp"

cleanup() {
  rm -f "${TMP_FILE}"
}
trap cleanup EXIT

if ! docker inspect -f '{{.State.Running}}' "${POSTGRES_CONTAINER}" 2>/dev/null | grep -q "true"; then
  echo "ERROR: Container '${POSTGRES_CONTAINER}' is not running." >&2
  exit 1
fi

echo "Creating PostgreSQL custom backup from '${POSTGRES_CONTAINER}' database '${POSTGRES_DB}'..."
docker exec -i "${POSTGRES_CONTAINER}" \
  pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc --no-owner --no-privileges \
  > "${TMP_FILE}"

if [[ ! -s "${TMP_FILE}" ]]; then
  echo "ERROR: Backup archive is empty." >&2
  exit 1
fi

# Verify custom-format archive TOC inside container
cat "${TMP_FILE}" | docker exec -i "${POSTGRES_CONTAINER}" pg_restore --list >/dev/null

mv "${TMP_FILE}" "${OUT_FILE}"

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "${OUT_FILE}" > "${OUT_FILE}.sha256"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "${OUT_FILE}" > "${OUT_FILE}.sha256"
fi

SIZE_BYTES="$(wc -c < "${OUT_FILE}" | tr -d ' ')"
echo "BACKUP_OK file=${OUT_FILE} bytes=${SIZE_BYTES}"

if [[ "${VERIFY_AFTER}" -eq 1 ]]; then
  "${SCRIPT_DIR}/verify-backup.sh" "${OUT_FILE}" --container "${POSTGRES_CONTAINER}"
fi

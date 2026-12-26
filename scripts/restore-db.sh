#!/usr/bin/env bash
# Restore a PostgreSQL custom-format (.dump) archive into a target database inside pos-postgres.
# Requires --yes to avoid accidental overwrite of live data.
set -euo pipefail

POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-pos-postgres}"
POSTGRES_USER="${POSTGRES_USER:-pos}"
TARGET_DB="${POSTGRES_DB:-pos}"
CONFIRM_YES=0
BACKUP_FILE=""

usage() {
  cat <<'EOF'
Usage: scripts/restore-db.sh <backup.dump> --yes [--target-db <db>] [--container <name>]

Verifies checksum (when <backup>.sha256 exists) and archive TOC, then restores
the custom-format dump using pg_restore --clean --if-exists --no-owner.
EOF
}

if [[ $# -eq 0 ]]; then
  usage >&2
  exit 2
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --yes)
      CONFIRM_YES=1
      shift
      ;;
    --target-db)
      TARGET_DB="$2"
      shift 2
      ;;
    --container)
      POSTGRES_CONTAINER="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -n "${BACKUP_FILE}" ]]; then
        echo "ERROR: Multiple backup paths given." >&2
        exit 2
      fi
      BACKUP_FILE="$1"
      shift
      ;;
  esac
done

if [[ -z "${BACKUP_FILE}" ]] || [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "ERROR: Backup file not found: '${BACKUP_FILE}'" >&2
  exit 1
fi

if [[ "${CONFIRM_YES}" -ne 1 ]]; then
  echo "ERROR: Refusing destructive restore into '${TARGET_DB}' without --yes." >&2
  exit 2
fi

if [[ -f "${BACKUP_FILE}.sha256" ]]; then
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$(dirname "${BACKUP_FILE}")" && sha256sum -c "$(basename "${BACKUP_FILE}").sha256")
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$(dirname "${BACKUP_FILE}")" && shasum -a 256 -c "$(basename "${BACKUP_FILE}").sha256")
  fi
fi

if ! docker inspect -f '{{.State.Running}}' "${POSTGRES_CONTAINER}" 2>/dev/null | grep -q "true"; then
  echo "ERROR: Container '${POSTGRES_CONTAINER}' is not running." >&2
  exit 1
fi

cat "${BACKUP_FILE}" | docker exec -i "${POSTGRES_CONTAINER}" pg_restore --list >/dev/null

echo "Restoring '${BACKUP_FILE}' into '${POSTGRES_CONTAINER}' database '${TARGET_DB}'..."
cat "${BACKUP_FILE}" | docker exec -i "${POSTGRES_CONTAINER}" \
  pg_restore -U "${POSTGRES_USER}" -d "${TARGET_DB}" --clean --if-exists --no-owner --no-privileges --exit-on-error

echo "RESTORE_OK target_db=${TARGET_DB}"

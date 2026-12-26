#!/usr/bin/env bash
# Non-destructive PostgreSQL backup verification: restores into an isolated temporary DB,
# verifies schema_version + critical POS tables, then drops the temporary DB on exit.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-pos-postgres}"
POSTGRES_USER="${POSTGRES_USER:-pos}"
POSTGRES_DB="${POSTGRES_DB:-pos}"
BACKUP_FILE=""
CREATED_TEMP_BACKUP=0

usage() {
  cat <<'EOF'
Usage: scripts/verify-backup.sh [<backup.dump>] [--container <name>]

If <backup.dump> is omitted, creates a temporary backup first, restores it into
an isolated temporary database inside pos-postgres, checks core POS tables and
schema_version, and cleans up the temporary DB afterward.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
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
      BACKUP_FILE="$1"
      shift
      ;;
  esac
done

TEMP_DB="pos_verify_restore_$(date -u +%Y%m%d%H%M%S)_$$"

cleanup() {
  docker exec "${POSTGRES_CONTAINER}" \
    psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -v ON_ERROR_STOP=0 \
    -c "DROP DATABASE IF EXISTS \"${TEMP_DB}\" WITH (FORCE);" >/dev/null 2>&1 || true
  if [[ "${CREATED_TEMP_BACKUP}" -eq 1 ]] && [[ -n "${BACKUP_FILE}" ]]; then
    rm -f "${BACKUP_FILE}" "${BACKUP_FILE}.sha256"
  fi
}
trap cleanup EXIT

if ! docker inspect -f '{{.State.Running}}' "${POSTGRES_CONTAINER}" 2>/dev/null | grep -q "true"; then
  echo "ERROR: Container '${POSTGRES_CONTAINER}' is not running." >&2
  exit 1
fi

if [[ -z "${BACKUP_FILE}" ]]; then
  TMP_DIR="${REPO_ROOT}/backups/.verify_tmp"
  mkdir -p "${TMP_DIR}"
  BACKUP_OUT="$(POSTGRES_CONTAINER="${POSTGRES_CONTAINER}" POSTGRES_USER="${POSTGRES_USER}" POSTGRES_DB="${POSTGRES_DB}" "${SCRIPT_DIR}/backup-db.sh" --dir "${TMP_DIR}")"
  BACKUP_FILE="$(printf '%s\n' "${BACKUP_OUT}" | sed -n 's/^BACKUP_OK file=\([^ ]*\) .*/\1/p' | tail -n 1)"
  CREATED_TEMP_BACKUP=1
fi

if [[ -z "${BACKUP_FILE}" ]] || [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "ERROR: Backup archive missing." >&2
  exit 1
fi

if [[ -f "${BACKUP_FILE}.sha256" ]] && command -v sha256sum >/dev/null 2>&1; then
  (cd "$(dirname "${BACKUP_FILE}")" && sha256sum -c "$(basename "${BACKUP_FILE}").sha256")
fi

echo "Creating temporary verification database '${TEMP_DB}'..."
docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
  -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${TEMP_DB}\";"

echo "Restoring archive into isolated database '${TEMP_DB}'..."
cat "${BACKUP_FILE}" | docker exec -i "${POSTGRES_CONTAINER}" \
  pg_restore -U "${POSTGRES_USER}" -d "${TEMP_DB}" --no-owner --no-privileges --exit-on-error

echo "Validating restored schema and core tables..."
docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d "${TEMP_DB}" -v ON_ERROR_STOP=1 -tAc "
SELECT
  (SELECT COUNT(*) FROM schema_version),
  (SELECT COUNT(*) FROM tenant),
  (SELECT COUNT(*) FROM \"user\"),
  (SELECT COUNT(*) FROM product),
  (SELECT COUNT(*) FROM \"table\"),
  (SELECT COUNT(*) FROM \"order\"),
  (SELECT COUNT(*) FROM guest_assistance_request),
  (SELECT COUNT(*) FROM inventory_order_ledger);
" | awk -F'|' '{
  if ($1 + 0 < 180) { exit 1 }
  printf "BACKUP_VERIFY_OK migrations=%s tenants=%s users=%s products=%s tables=%s orders=%s assistance=%s ledger=%s\n", $1, $2, $3, $4, $5, $6, $7, $8
}'

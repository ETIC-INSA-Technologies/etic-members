#!/bin/sh
# Daily PostgreSQL backup with retention (cahier §21.4).
# Runs pg_dump once per 24h and prunes dumps older than BACKUP_RETENTION_DAYS.
# Backups are stored on the db_backups volume (outside the postgres container).
set -eu

BACKUP_DIR="/backups"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
PGHOST="${PGHOST:-postgres}"
DB_USER="${POSTGRES_USER:-etic}"
DB_NAME="${POSTGRES_DB:-etic}"

# pg_dump reads the password from PGPASSWORD.
export PGPASSWORD="${POSTGRES_PASSWORD:-etic}"

mkdir -p "$BACKUP_DIR"

echo "[backup] service started; retention=${RETENTION_DAYS}d target=${PGHOST}/${DB_NAME}"

while true; do
  TS="$(date +%Y%m%d-%H%M%S)"
  OUT="${BACKUP_DIR}/${DB_NAME}-${TS}.sql.gz"
  echo "[backup] dumping to ${OUT}"
  if pg_dump -h "$PGHOST" -U "$DB_USER" "$DB_NAME" | gzip > "$OUT"; then
    echo "[backup] ok"
  else
    echo "[backup] FAILED" >&2
    rm -f "$OUT"
  fi
  # Prune old backups.
  find "$BACKUP_DIR" -name "${DB_NAME}-*.sql.gz" -mtime "+${RETENTION_DAYS}" -delete || true
  # Sleep 24h.
  sleep 86400
done

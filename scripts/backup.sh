#!/bin/sh
# Periodic PostgreSQL backup with retention (cahier §21.4).
# Runs pg_dump every BACKUP_INTERVAL_SECONDS (default: weekly) and prunes dumps
# older than BACKUP_RETENTION_DAYS. Because member photos/PDFs live on the
# filesystem (MEDIA_ROOT), not in Postgres, each dump is small text-only data —
# so a weekly cadence with a ~2-month retention keeps only a handful of well
# spaced-out backups that take very little space.
# Backups are stored on the db_backups volume (outside the postgres container).
set -eu

BACKUP_DIR="/backups"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-56}"
# Interval between two dumps, in seconds. Default: 604800 = 7 days (weekly).
INTERVAL_SECONDS="${BACKUP_INTERVAL_SECONDS:-604800}"
PGHOST="${PGHOST:-postgres}"
DB_USER="${POSTGRES_USER:-etic}"
DB_NAME="${POSTGRES_DB:-etic}"

# pg_dump reads the password from PGPASSWORD.
export PGPASSWORD="${POSTGRES_PASSWORD:-etic}"

mkdir -p "$BACKUP_DIR"

echo "[backup] service started; interval=${INTERVAL_SECONDS}s retention=${RETENTION_DAYS}d target=${PGHOST}/${DB_NAME}"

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
  # Wait until the next dump (weekly by default).
  sleep "$INTERVAL_SECONDS"
done

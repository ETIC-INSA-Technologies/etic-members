#!/bin/sh
# Periodic PostgreSQL backup with retention (cahier §21.4).
# Runs pg_dump every BACKUP_INTERVAL_SECONDS (default: weekly) and keeps only the
# BACKUP_MAX_COUNT most recent dumps (older ones are pruned). Because member
# photos/PDFs live on the filesystem (MEDIA_ROOT), not in Postgres, each dump is
# small text-only data — so a weekly cadence keeping a handful of dumps takes
# very little space and stays predictable regardless of how long the service runs.
# Backups are stored on the db_backups volume (outside the postgres container).
set -eu

BACKUP_DIR="/backups"
# How many dumps to keep. Older ones are pruned after each new dump.
MAX_COUNT="${BACKUP_MAX_COUNT:-8}"
# Interval between two dumps, in seconds. Default: 604800 = 7 days (weekly).
INTERVAL_SECONDS="${BACKUP_INTERVAL_SECONDS:-604800}"
PGHOST="${PGHOST:-postgres}"
DB_USER="${POSTGRES_USER:-etic}"
DB_NAME="${POSTGRES_DB:-etic}"

# pg_dump reads the password from PGPASSWORD.
export PGPASSWORD="${POSTGRES_PASSWORD:-etic}"

mkdir -p "$BACKUP_DIR"

echo "[backup] service started; interval=${INTERVAL_SECONDS}s max_count=${MAX_COUNT} target=${PGHOST}/${DB_NAME}"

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
  # Prune old backups, keeping only the MAX_COUNT most recent dumps.
  ls -1t "${BACKUP_DIR}/${DB_NAME}-"*.sql.gz 2>/dev/null | tail -n "+$((MAX_COUNT + 1))" | while IFS= read -r old; do
    rm -f "$old"
  done
  # Wait until the next dump (weekly by default).
  sleep "$INTERVAL_SECONDS"
done

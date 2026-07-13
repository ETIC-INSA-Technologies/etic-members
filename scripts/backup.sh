#!/bin/sh
# Periodic PostgreSQL backup with retention (cahier §21.4).
#
# The cadence (`db_backup_cron`) and how many dumps to keep (`db_backup_max_count`)
# are NOT baked into this container's environment: they live in the `app_settings`
# table and are edited from the admin "Paramètres" page. This script asks the app for
# the effective value before every cycle (`app.maintenance.schedule`), so a cadence
# changed in the UI applies without a redeploy. The .env values are only the defaults
# used when the row is absent or the database is unreachable.
#
# Because member photos/PDFs live on the filesystem (MEDIA_ROOT), not in Postgres,
# each dump is small text-only data — a weekly cadence keeping a handful of dumps
# takes very little space. Dumps are stored on the db_backups volume (outside the
# postgres container); scripts/media_backup.sh covers the media.
set -eu

BACKUP_DIR="/backups"
PGHOST="${PGHOST:-postgres}"
DB_USER="${POSTGRES_USER:-etic}"
DB_NAME="${POSTGRES_DB:-etic}"
SCHEDULE="python -m app.maintenance.schedule"

# pg_dump reads the password from PGPASSWORD.
export PGPASSWORD="${POSTGRES_PASSWORD:-etic}"

# Docker only applies the image's ownership to a *fresh* named volume, so a db_backups
# volume created back when this service ran as root (from the postgres image) stays
# root-owned forever. Compose therefore starts us as uid 0 just long enough to adopt it,
# and we drop back to appuser (10001) for everything else — including pg_dump.
if [ "$(id -u)" = 0 ]; then
  if [ "$(stat -c %u "$BACKUP_DIR")" != 10001 ]; then
    echo "[backup] adopting root-owned ${BACKUP_DIR}"
    chown -R 10001:10001 "$BACKUP_DIR"
  fi
  exec setpriv --reuid=10001 --regid=10001 --init-groups /bin/sh "$0" "$@"
fi

mkdir -p "$BACKUP_DIR"
if [ ! -w "$BACKUP_DIR" ]; then
  echo "[backup] FATAL: ${BACKUP_DIR} is not writable by uid $(id -u)" >&2
  exit 1
fi

run_dump() {
  MAX_COUNT="$($SCHEDULE get db_backup_max_count)"
  TS="$(date -u +%Y%m%d-%H%M%S)"
  OUT="${BACKUP_DIR}/${DB_NAME}-${TS}.sql.gz"
  echo "[backup] dumping to ${OUT}"
  if pg_dump -h "$PGHOST" -U "$DB_USER" "$DB_NAME" | gzip > "$OUT"; then
    echo "[backup] ok"
  else
    echo "[backup] FAILED" >&2
    rm -f "$OUT"
    return 1
  fi
  # Prune old backups, keeping only the MAX_COUNT most recent dumps.
  ls -1t "${BACKUP_DIR}/${DB_NAME}-"*.sql.gz 2>/dev/null | tail -n "+$((MAX_COUNT + 1))" |
    while IFS= read -r old; do
      echo "[backup] pruning ${old}"
      rm -f "$old"
    done
}

echo "[backup] service started; cron=$($SCHEDULE get db_backup_cron) target=${PGHOST}/${DB_NAME}"

# A fresh deployment must not sit unprotected until the first tick — with a weekly
# cadence that is up to seven days without a single dump.
if [ -z "$(ls -1 "${BACKUP_DIR}/${DB_NAME}-"*.sql.gz 2>/dev/null)" ]; then
  echo "[backup] no dump on the volume yet — taking one now"
  run_dump || true
fi

while true; do
  # Blocks until the current minute matches the CRON stored in app_settings, which it
  # re-reads while waiting: shortening the cadence from the UI takes effect right away.
  # It also returns when an admin forces a backup from the "Sauvegardes" page — the queued
  # run is claimed here and its id printed, so we can report the outcome back to the UI.
  RUN_ID="$($SCHEDULE wait db_backup_cron database)"
  if run_dump; then
    STATUS=success
  else
    STATUS=failed
  fi
  if [ -n "$RUN_ID" ]; then
    if [ "$STATUS" = failed ]; then
      $SCHEDULE finish "$RUN_ID" failed "pg_dump a échoué — voir les journaux du service backup." || true
    else
      $SCHEDULE finish "$RUN_ID" success || true
    fi
  fi
done

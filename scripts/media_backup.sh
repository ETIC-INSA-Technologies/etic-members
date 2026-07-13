#!/bin/sh
# Periodic media backup with reaping + space-efficient hardlinked snapshots.
#
# Member photos and membership-form PDFs live on the filesystem (MEDIA_ROOT), on a
# persistent Docker volume shared with the api service. Because Postgres dumps don't
# capture them (cahier §21.4), they need their own backup — otherwise they are lost
# on every redeploy and have no redundant copy.
#
# The cadence (`media_backup_cron`) and the number of snapshots to keep
# (`media_backup_max_count`) come from the `app_settings` table, edited in the admin
# "Paramètres" page: this script reads the effective value before every cycle rather
# than from its environment, so a change in the UI applies with no redeploy. The .env
# values are the defaults used when the row is absent or the database is unreachable.
#
# Each cycle:
#   1. REAP  — delete media no longer referenced by the DB (replaced photos of a
#              purged member, cleared references...) so nothing useless accumulates
#              on the live volume or in the backups.
#   2. MIRROR — rsync the live media into /backups/mirror. This is the always-present
#              redundant copy: it exists in full at all times (redundancy) and mirrors
#              deletions (--delete), so it never grows beyond what is actually in use.
#   3. SNAPSHOT — take a dated snapshot with --link-dest=mirror. Unchanged files are
#              hardlinked to the mirror, so a snapshot of unchanged media costs ~0
#              extra bytes; only changed/new files consume space. This gives
#              point-in-time recovery (protection against accidental deletion) at a
#              fraction of the storage of full copies.
#   4. PRUNE — keep only the newest `media_backup_max_count` snapshots.
#
# The mirror guarantees "at least one backup at all times"; the hardlinked snapshots
# add cheap history. Storage stays proportional to the media actually in use.
set -eu

MEDIA_ROOT="${MEDIA_ROOT:-/app/var/media}"
BACKUP_DIR="/backups"
MIRROR_DIR="${BACKUP_DIR}/mirror"
SNAP_DIR="${BACKUP_DIR}/snapshots"
SCHEDULE="python -m app.maintenance.schedule"

# Same volume adoption as scripts/backup.sh: an existing media_backups volume may still
# be root-owned, and Docker never re-applies the image's ownership to it. Compose starts
# us as uid 0 for this, and we immediately drop back to appuser (10001). MEDIA_ROOT is
# left alone — it is shared read-write with the api, which already owns it.
if [ "$(id -u)" = 0 ]; then
  if [ "$(stat -c %u "$BACKUP_DIR")" != 10001 ]; then
    echo "[media-backup] adopting root-owned ${BACKUP_DIR}"
    chown -R 10001:10001 "$BACKUP_DIR"
  fi
  exec setpriv --reuid=10001 --regid=10001 --init-groups /bin/sh "$0" "$@"
fi

if [ ! -w "$BACKUP_DIR" ]; then
  echo "[media-backup] FATAL: ${BACKUP_DIR} is not writable by uid $(id -u)" >&2
  exit 1
fi
mkdir -p "$MIRROR_DIR" "$SNAP_DIR"

run_cycle() {
  SNAPSHOTS="$($SCHEDULE get media_backup_max_count)"

  # 1. Reap orphaned media (uses the app ORM + DATABASE_URL from .env).
  echo "[media-backup] reaping orphaned media"
  python -m app.maintenance.media || echo "[media-backup] reap FAILED (continuing)" >&2

  mkdir -p "$MEDIA_ROOT"
  TS="$(date -u +%Y%m%d-%H%M%S)"

  # Safety guard: `rsync --delete` mirrors deletions, so a source that is empty
  # because the media volume failed to mount would WIPE the whole backup. Refuse to
  # mirror when the live media is empty but the mirror still holds files — this keeps
  # the redundant copy intact and turns a mount failure into a loud, recoverable
  # error instead of silent data loss. (A genuinely empty media dir on a fresh
  # install has an empty mirror too, so normal startup is unaffected.)
  SRC_FILES="$(find "$MEDIA_ROOT" -type f 2>/dev/null | wc -l)"
  MIRROR_FILES="$(find "$MIRROR_DIR" -type f 2>/dev/null | wc -l)"
  if [ "$SRC_FILES" -eq 0 ] && [ "$MIRROR_FILES" -gt 0 ]; then
    echo "[media-backup] ABORT: live media is empty but mirror holds ${MIRROR_FILES} file(s) — refusing to wipe the backup (volume not mounted?)" >&2
    return 1
  fi

  # 2. Refresh the always-present redundant mirror.
  echo "[media-backup] mirroring ${MEDIA_ROOT} -> ${MIRROR_DIR}"
  if rsync -a --delete "${MEDIA_ROOT}/" "${MIRROR_DIR}/"; then
    # 3. Dated snapshot, hardlinked against the mirror (near-zero cost if unchanged).
    rsync -a --delete --link-dest="$MIRROR_DIR" "${MEDIA_ROOT}/" "${SNAP_DIR}/${TS}/"
    # `rsync -a` copies the *source* directory's mtime onto its destination, so both the
    # mirror and the fresh snapshot would claim to date from the last media change (weeks
    # ago) instead of from now. Stamp them with the instant of the cycle: that is what the
    # "Sauvegardes" page reports as their age. (Snapshots also carry the date in their name,
    # which the page trusts first; the mirror has nothing but this mtime.)
    touch "$MIRROR_DIR" "${SNAP_DIR}/${TS}"
    echo "[media-backup] snapshot ${TS} ok"
  else
    echo "[media-backup] mirror FAILED — skipping snapshot" >&2
    return 1
  fi

  # 4. Prune old snapshots, keeping the newest ${SNAPSHOTS}.
  ls -1d "${SNAP_DIR}"/*/ 2>/dev/null | sort | head -n "-${SNAPSHOTS}" | while read -r old; do
    echo "[media-backup] pruning old snapshot ${old}"
    rm -rf "$old"
  done
}

echo "[media-backup] service started; cron=$($SCHEDULE get media_backup_cron) media=${MEDIA_ROOT}"

# The mirror is the redundancy guarantee, so a fresh deployment builds it immediately
# instead of waiting for the first tick.
if [ -z "$(ls -1d "${SNAP_DIR}"/*/ 2>/dev/null)" ]; then
  echo "[media-backup] no snapshot on the volume yet — running a cycle now"
  run_cycle || true
fi

while true; do
  # Blocks until the current minute matches the CRON stored in app_settings, which it
  # re-reads while waiting: shortening the cadence from the UI takes effect right away.
  # It also returns when an admin forces a backup from the "Sauvegardes" page — the queued
  # run is claimed here and its id printed, so we can report the outcome back to the UI.
  RUN_ID="$($SCHEDULE wait media_backup_cron media)"
  if run_cycle; then
    STATUS=success
  else
    STATUS=failed
  fi
  if [ -n "$RUN_ID" ]; then
    if [ "$STATUS" = failed ]; then
      $SCHEDULE finish "$RUN_ID" failed "Le cycle media (miroir + snapshot) a échoué — voir les journaux du service media-backup." || true
    else
      $SCHEDULE finish "$RUN_ID" success || true
    fi
  fi
done

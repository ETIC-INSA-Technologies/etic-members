#!/bin/sh
# Periodic media reaper.
#
# Member photos and membership-form PDFs live on the filesystem (MEDIA_ROOT), on a
# persistent Docker volume shared with the api service. Files become orphaned when the
# row that referenced them disappears or the reference is cleared (replaced photo of a
# purged member, profile_picture_url reset to NULL...). This service deletes those
# orphans so nothing useless accumulates on the live volume — and therefore never gets
# copied into Dokploy's off-site Volume Backup of that volume.
#
# The actual reaping is the app's ORM-based, idempotent, age-guarded routine
# (app.maintenance.media / reap_orphans). This wrapper just runs it on a loop.
#
# Off-site backup of the media is handled by Dokploy's Volume Backup of `media_data`,
# NOT here (cahier §21.4: Postgres dumps don't capture these files).
set -eu

# Interval between two reap cycles, in seconds. Default: 86400 = daily.
INTERVAL_SECONDS="${MEDIA_REAP_INTERVAL_SECONDS:-86400}"

echo "[media-reaper] service started; interval=${INTERVAL_SECONDS}s media=${MEDIA_ROOT:-/app/var/media}"

while true; do
  echo "[media-reaper] reaping orphaned media"
  python -m app.maintenance.media || echo "[media-reaper] reap FAILED (continuing)" >&2
  sleep "$INTERVAL_SECONDS"
done

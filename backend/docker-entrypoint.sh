#!/bin/bash
# Backend container entrypoint. Applies DB migrations and (idempotently) seeds RBAC
# before starting the API, so a plain Dockerfile-based deploy (e.g. Dokploy building
# this image directly) stays schema-consistent without a separate migration step.
# Matches the `command:` used in docker-compose.yml. `alembic upgrade head` is a no-op
# when already at head; the RBAC seed upserts.
set -euo pipefail

MEDIA_ROOT="${MEDIA_ROOT:-/app/var/media}"

# Docker only applies the image's ownership to a volume mount point when that path
# already exists in the image; /app/var/media doesn't (it's created by the media_data
# volume itself), so a fresh volume — and any volume created before this image baked
# the mountpoint in — is mounted root:root. The container starts as root for exactly
# long enough to adopt it, then drops to appuser (10001) for everything else, same
# dance as scripts/backup.sh and scripts/media_backup.sh use for their own volumes.
if [ "$(id -u)" = 0 ]; then
  mkdir -p "$MEDIA_ROOT"
  if [ "$(stat -c %u "$MEDIA_ROOT")" != 10001 ]; then
    echo "[entrypoint] adoption du volume ${MEDIA_ROOT} appartenant à root"
    chown -R 10001:10001 "$MEDIA_ROOT"
  fi
  exec setpriv --reuid=10001 --regid=10001 --init-groups /bin/bash "$0" "$@"
fi

echo "[entrypoint] Applying database migrations (alembic upgrade head)…"
alembic upgrade head

echo "[entrypoint] Seeding RBAC (idempotent)…"
python -m seeds.seed_rbac

echo "[entrypoint] Starting API server…"
exec uvicorn app.main:app --host 0.0.0.0 --port 8000

#!/bin/sh
# Backend container entrypoint. Applies DB migrations and (idempotently) seeds RBAC
# before starting the API, so a plain Dockerfile-based deploy (e.g. Dokploy building
# this image directly) stays schema-consistent without a separate migration step.
# Matches the `command:` used in docker-compose.yml. `alembic upgrade head` is a no-op
# when already at head; the RBAC seed upserts.
set -e

echo "[entrypoint] Applying database migrations (alembic upgrade head)…"
alembic upgrade head

echo "[entrypoint] Seeding RBAC (idempotent)…"
python -m seeds.seed_rbac

echo "[entrypoint] Starting API server…"
exec uvicorn app.main:app --host 0.0.0.0 --port 8000

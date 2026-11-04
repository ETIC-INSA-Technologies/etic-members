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

# Garde de configuration AVANT la base et les migrations : `check_startup_configuration`
# est aussi appelée par le lifespan d'uvicorn, mais c'est trop tard — `alembic upgrade head`
# serait déjà passé, et une configuration refusée (API_PUBLIC_URL absente depuis le
# durcissement SSO, secret placeholder…) laisserait une base migrée derrière une API qui ne
# démarre pas. Ici, rien n'est touché tant que la configuration est invalide. Les
# avertissements ne sont pas affichés ici : le lifespan les journalise au démarrage.
echo "[entrypoint] Checking startup configuration…"
python - <<'PY'
import sys

from app.core.config import StartupConfigurationError, check_startup_configuration, settings

try:
    check_startup_configuration(settings)
except StartupConfigurationError as exc:
    print(f"[entrypoint] FATAL: {exc}", file=sys.stderr)
    sys.exit(1)
PY

# La base est EXTERNE au compose (instance mutualisée ETIC Data) : plus aucun
# `depends_on` ne garantit qu'elle réponde quand ce conteneur démarre — et un
# redémarrage de l'instance ne doit pas laisser l'api en crash-loop côté migrations.
# On attend donc qu'elle accepte une connexion (rôle app, DATABASE_URL) avant de lancer
# quoi que ce soit. Échec franc après ~2 min : mieux vaut un conteneur qui meurt
# bruyamment (et que restart: unless-stopped relève) qu'un uvicorn sans schéma.
echo "[entrypoint] Waiting for the database to accept connections…"
python - <<'PY'
import sys
import time

from sqlalchemy import create_engine, text

from app.core.config import settings

url = settings.DATABASE_URL
if url.startswith("sqlite"):
    sys.exit(0)  # dev/tests sans postgres : rien à attendre

deadline = time.monotonic() + 120
attempt = 0
while True:
    attempt += 1
    try:
        engine = create_engine(url, pool_pre_ping=True)
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        engine.dispose()
        print(f"[entrypoint] database reachable (attempt {attempt})")
        sys.exit(0)
    except Exception as exc:  # noqa: BLE001 - on retente jusqu'à l'échéance
        if time.monotonic() >= deadline:
            print(f"[entrypoint] FATAL: database unreachable after {attempt} attempts: {exc}")
            sys.exit(1)
        time.sleep(2)
PY

echo "[entrypoint] Applying database migrations (alembic upgrade head)…"
# alembic/env.py utilise DATABASE_URL_OWNER (rôle eticmembers_owner, DDL) et retombe sur
# DATABASE_URL avec un avertissement si elle est absente.
alembic upgrade head

echo "[entrypoint] Seeding RBAC (idempotent)…"
python -m seeds.seed_rbac

echo "[entrypoint] Starting API server…"
# --proxy-headers : uvicorn réécrit l'IP cliente (et le schéma) depuis X-Forwarded-For /
# X-Forwarded-Proto, mais SEULEMENT quand la connexion vient d'un proxy listé dans
# --forwarded-allow-ips (IP ou CIDR, séparés par des virgules). C'est cette IP que lisent le
# limiteur de débit et le journal d'audit. Défaut 127.0.0.1 : derrière Traefik, tant que
# FORWARDED_ALLOW_IPS n'est pas renseigné, toutes les requêtes semblent venir de Traefik —
# les plafonds par IP se confondent alors avec le plafond global (voir .env.example).
# Même variable et même défaut que Settings.FORWARDED_ALLOW_IPS (core/config.py), qui la
# contrôle au démarrage : « * » refusé en production, 127.0.0.1 averti.
#
# UN SEUL processus (pas de --workers) : l'historique de charge processeur de la page Serveur
# (services/cpu_history.py) vit en mémoire du processus. Avec plusieurs workers, chacun aurait
# le sien et la courbe changerait d'une requête à l'autre — passer alors à un stockage partagé.
exec uvicorn app.main:app --host 0.0.0.0 --port 8000 \
  --proxy-headers --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-127.0.0.1}"

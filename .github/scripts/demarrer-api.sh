#!/usr/bin/env bash
# Démarre une image api contre une base jetable initialisée comme ETIC Data, et sonde /api/health.
#
# La base : l'image postgres du service `postgres` de docker-compose.yml (profil `dev`, celle que
# suivent Dependabot et cycles-images.sh), avec les mêmes montages que lui : bases eticmembers et
# eticdocs, rôles d'ETIC Data, mots de passe de dev égaux au nom du rôle.
#
# L'api : le chemin d'un déploiement. `docker-entrypoint.sh` adopte le volume média en root (comme
# le compose, `user: "0:0"`), passe la garde de configuration, attend la base, joue
# `alembic upgrade head` (rôle owner) et le seed RBAC (rôle app), puis lance uvicorn. N'est PAS
# éprouvé ce que seule la production exige (`APP_ENV=production` : identifiants Google,
# AUTH_MODE, API_PUBLIC_URL, FORWARDED_ALLOW_IPS, bucket S3), ni le réseau réel (Traefik, ETIC
# Data). Secrets aléatoires, jamais réutilisés.
#
# Réseau Docker jetable, port publié au hasard sur 127.0.0.1 ; conteneurs et réseau supprimés à
# la sortie, ainsi que les anciennes images postgres détaguées par `--pull always`. Lancé par le
# job images de la CI et par scripts/tester-images.sh.
#
# Usage : .github/scripts/demarrer-api.sh <image api>   (depuis la racine du dépôt)
set -euo pipefail
image=${1:?Usage : $0 <image api>}

postgres=$(sed -nE 's/^ *image: *["'"'"']?(postgres:[^ "'"'"'#]+).*$/\1/p' docker-compose.yml | head -1)
[[ -n "$postgres" ]] || { echo "::error::docker-compose.yml : image postgres introuvable" >&2; exit 2; }

nom="etic-members-api-test-$$"
base="$nom-pg"
# `--volumes` : le volume anonyme des données de postgres part avec le conteneur.
# `--pull always` laisse l'ancienne version de l'image sans tag à chaque mise à jour : les images
# postgres sans tag partent aussi. `docker image rm` refuse celles qu'un conteneur utilise encore
# (le postgres de dev du compose, par exemple) : elles partiront à un passage suivant.
trap 'docker rm --force --volumes "$nom" "$base" > /dev/null 2>&1
      docker network rm "$nom" > /dev/null 2>&1
      docker image ls --quiet --filter dangling=true --filter "reference=${postgres%%:*}" |
        xargs --no-run-if-empty docker image rm > /dev/null 2>&1 || true' EXIT

journaux() { docker logs "$1" 2>&1 | tail -n 40 >&2; }

echo "── $postgres jetable, initialisée comme ETIC Data"
docker network create "$nom" > /dev/null
# `--pull always` : l'image du jour, comme les builds `--pull` des autres images.
docker run --detach --pull always --quiet --name "$base" --network "$nom" \
  --env POSTGRES_PASSWORD="$(openssl rand -hex 32)" \
  --volume "$PWD/scripts/init-dev-etic-data.sh:/docker-entrypoint-initdb.d/10-init-etic-data.sh:ro" \
  --volume "$PWD/scripts/init_db_roles.sql:/init_db_roles.sql:ro" \
  "$postgres" > /dev/null
# En TCP (`-h`) : le serveur temporaire de l'initdb n'écoute que sur la socket Unix ; une réponse
# en TCP vient du serveur définitif, une fois les bases créées.
pret() { docker exec "$base" pg_isready -h 127.0.0.1 -U postgres -d eticmembers -q; }
for _ in $(seq 1 60); do
  pret && break
  sleep 1
done
pret || {
  echo "::error::la base initialisée comme ETIC Data n'a pas démarré en 60 s" >&2
  journaux "$base"
  exit 1
}

echo "── $image migre, seede et répond sur /api/health"
url="$base:5432/eticmembers"
docker run --detach --name "$nom" --network "$nom" --publish 127.0.0.1::8000 \
  --user 0:0 --env APP_ENV=development \
  --env SESSION_SECRET="$(openssl rand -hex 32)" \
  --env INTERNAL_JWT_SECRET="$(openssl rand -hex 32)" \
  --env DATABASE_URL="postgresql+psycopg://eticmembers_app:eticmembers_app@$url" \
  --env DATABASE_URL_OWNER="postgresql+psycopg://eticmembers_owner:eticmembers_owner@$url" \
  "$image" > /dev/null

# /api/health répond 200 même base injoignable : on exige `"status":"ok"` et `"database":"ok"`
# (README « Supervision »). Un conteneur sorti (garde de configuration, migration, seed) arrête
# l'attente aussitôt.
port=""
for _ in $(seq 1 90); do
  if [[ "$(docker inspect --format '{{.State.Running}}' "$nom" 2> /dev/null)" != true ]]; then
    echo "::error::le conteneur api s'est arrêté avant de répondre sur /api/health" >&2
    journaux "$nom"
    exit 1
  fi
  [[ -n "$port" ]] || port=$(docker port "$nom" 8000/tcp 2> /dev/null | head -1 | sed 's/.*://')
  if [[ -n "$port" ]]; then
    sante=$(curl --fail --silent "http://127.0.0.1:$port/api/health" 2> /dev/null || true)
    if [[ $sante == *'"status":"ok"'* && $sante == *'"database":"ok"'* ]]; then
      echo "✔ api : migrée, seedée, /api/health en 200 avec la base"
      exit 0
    fi
  fi
  sleep 1
done
echo "::error::le conteneur api n'a pas répondu sur /api/health (base ok) en 90 s" >&2
journaux "$nom"
exit 1

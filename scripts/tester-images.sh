#!/usr/bin/env bash
# =============================================================================
# Rejoue localement le job « images » de la CI (.github/workflows/ci.yml).
# =============================================================================
# Même séquence : versions des images alignées sur la CI, construction des trois images comme le
# compose (api, backup = étage `pgclient`, admin-frontend), scan Trivy, cycles de vie, démarrage
# du conteneur admin-frontend et sonde de `/`. Modèle : scripts/tester-images.sh d'ETIC Docs.
#
# Différence voulue avec la CI : un port publié au hasard sur la boucle locale plutôt qu'un port
# fixe, pour ne pas gêner un serveur lancé sur le poste. Conteneur et images sont supprimés à la
# sortie.
#
# Usage : scripts/tester-images.sh
set -euo pipefail

racine=$(git rev-parse --show-toplevel)
command -v docker > /dev/null || { echo "✘ Docker est introuvable" >&2; exit 2; }

suffixe="etic-members-images-$$"
api="$suffixe-api" backup="$suffixe-backup" front="$suffixe-front"
nettoyer() {
  docker rm --force "$front" > /dev/null 2>&1 || true
  docker image rm "$api" "$backup" "$front" > /dev/null 2>&1 || true
}
trap nettoyer EXIT

etape() { echo "── $*"; }
echec() {
  echo "✘ $1" >&2
  [[ -n "${2:-}" ]] && docker logs "$2" 2>&1 | tail -n 40 >&2
  exit 1
}

cd "$racine"

etape "Versions des images alignées sur la CI"
bash .github/scripts/versions-images.sh > /dev/null || echec "image désalignée sur la CI"

# Comme sur le runner de la CI, qui n'a aucun cache : `--pull`, l'image de base du jour ;
# `--no-cache-filter systeme`, la mise à jour des paquets système (`apt-get upgrade`,
# `apk upgrade`) rejouée plutôt que reprise d'un build ancien. Les autres étages gardent leur
# cache (dépendances, build du front) : ils ne dépendent que du dépôt.
construire() { docker build --pull --no-cache-filter systeme --quiet "$@" > /dev/null; }
etape "docker build — api, backup, admin-frontend"
construire --tag "$api" backend
construire --target pgclient --tag "$backup" backend
construire --tag "$front" admin-frontend

etape "Scan Trivy des trois images"
code=0
bash .github/scripts/scanner-images.sh "$api" "$backup" "$front" || code=$?
((code != 1)) || echec "faille corrigible dans une image (tableau ci-dessus)"
((code == 0)) || echec "scan Trivy non abouti (réseau, base de failles) : relancer"

etape "Cycles de vie : dernière version du cycle dans chaque image"
code=0
bash .github/scripts/cycles-images.sh backend/Dockerfile="$api" \
  admin-frontend/Dockerfile="$front" || code=$?
((code != 1)) || echec "image en fin de vie ou en retard sur son cycle (lignes ✘ ci-dessus)"
((code == 0)) || echec "contrôle des cycles non abouti (réseau, endoflife.date) : relancer"

etape "Le conteneur admin-frontend démarre et répond sur /"
docker run --detach --name "$front" --publish 127.0.0.1::80 \
  --env VITE_API_BASE_URL=https://auth.etic-insa.com/api/v1 "$front" > /dev/null
port=$(docker port "$front" 80/tcp | head -1 | sed 's/.*://')
curl --fail --silent --output /dev/null --retry 30 --retry-delay 1 --retry-max-time 30 \
  --retry-all-errors "http://127.0.0.1:$port/" ||
  echec "le conteneur admin-frontend n'a pas répondu sur / en 30 s" "$front"

echo "✔ Images : construites, scannées et sondées comme dans la CI"

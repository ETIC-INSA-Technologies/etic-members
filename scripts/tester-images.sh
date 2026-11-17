#!/usr/bin/env bash
# =============================================================================
# Rejoue localement le job « images » de la CI (.github/workflows/ci.yml).
# =============================================================================
# Même séquence : versions des images alignées sur la CI, construction des trois images comme le
# compose (api, backup = étage `pgclient`, admin-frontend), scan Trivy, démarrage du conteneur
# admin-frontend, sonde de `/` et refus de `/api/…`, démarrage de l'api contre une base
# initialisée comme ETIC Data (.github/scripts/demarrer-api.sh). Modèle : scripts/tester-images.sh
# d'ETIC Docs. Les cycles de vie des images de base, sans Docker, sont au contrôle `images-cycles`
# de scripts/verifier.sh.
#
# Différence voulue avec la CI : un port publié au hasard sur la boucle locale pour l'admin, pour
# ne pas gêner un serveur lancé sur le poste. Conteneurs et images sont supprimés à la sortie,
# ainsi que les versions de Trivy antérieures à celle épinglée.
#
# Usage : scripts/tester-images.sh
set -euo pipefail

racine=$(git rev-parse --show-toplevel)
command -v docker > /dev/null || { echo "✘ Docker est introuvable" >&2; exit 2; }

# Trivy est épinglé par digest (.github/trivy/Dockerfile) : à chaque montée, l'image précédente
# resterait sur le poste. Ne part que ce qui est plus ancien que l'image épinglée : une plus
# récente peut être celle d'un autre dépôt du poste (ETIC Docs), en avance sur celui-ci.
anciens_trivy() {
  # Par référence (`aquasec/trivy@<digest>` ou `:<tag>`), jamais par identifiant : une image
  # qui porte aussi un autre nom ne perd que celui de Trivy.
  local epinglee seuil cree refs
  epinglee=$(sed -n 's|^FROM \(aquasec/trivy:[^ ]*@sha256:[0-9a-f]*\)$|\1|p' \
    "$racine/.github/trivy/Dockerfile")
  [[ -n "$epinglee" ]] || return 0
  # En secondes : `Created` vient en UTC (`Z`) ou à l'heure locale (`+01:00`) selon le build.
  seuil=$(docker image inspect --format '{{.Created}}' "$epinglee" 2> /dev/null) || return 0
  seuil=$(date -d "$seuil" +%s) || return 0
  docker image ls --digests --format '{{.Repository}}@{{.Digest}} {{.Repository}}:{{.Tag}}' \
    aquasec/trivy |
    while read -r par_digest par_tag; do
      refs=()
      [[ "$par_digest" == *@sha256:* ]] && refs+=("$par_digest")
      [[ "$par_tag" == *:"<none>" ]] || refs+=("$par_tag")
      ((${#refs[@]})) || continue
      cree=$(docker image inspect --format '{{.Created}}' "${refs[0]}" 2> /dev/null) || continue
      cree=$(date -d "$cree" +%s) || continue
      if ((cree < seuil)); then docker image rm "${refs[@]}" > /dev/null 2>&1 || true; fi
    done
  return 0
}

suffixe="etic-members-images-$$"
api="$suffixe-api" backup="$suffixe-backup" front="$suffixe-front"
nettoyer() {
  # `--volumes` : un VOLUME déclaré un jour par l'image partirait avec le conteneur.
  docker rm --force --volumes "$front" > /dev/null 2>&1 || true
  docker image rm "$api" "$backup" "$front" > /dev/null 2>&1 || true
  anciens_trivy || true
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

etape "Le conteneur admin-frontend démarre, répond sur / et refuse /api/…"
docker run --detach --name "$front" --publish 127.0.0.1::80 \
  --env VITE_API_BASE_URL=https://auth.etic-insa.com/api/v1 "$front" > /dev/null
port=$(docker port "$front" 80/tcp | head -1 | sed 's/.*://')
curl --fail --silent --output /dev/null --retry 30 --retry-delay 1 --retry-max-time 30 \
  --retry-all-errors "http://127.0.0.1:$port/" ||
  echec "le conteneur admin-frontend n'a pas répondu sur / en 30 s" "$front"
# Une requête d'API mal routée vers l'admin : 404 JSON, jamais l'admin en 200 HTML.
for chemin in /api/route-inexistante /health; do
  reponse=$(curl --silent --output /dev/null --write-out '%{http_code} %{content_type}' \
    "http://127.0.0.1:$port$chemin" || true)
  [[ $reponse == "404 application/json" ]] ||
    echec "l'admin répond « $reponse » à $chemin" "$front"
done

etape "Le conteneur api, contre une base initialisée comme ETIC Data"
bash .github/scripts/demarrer-api.sh "$api" || echec "l'api n'a pas démarré (journaux ci-dessus)"

echo "✔ Images : construites, scannées et sondées comme dans la CI"

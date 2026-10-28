#!/usr/bin/env bash
# Scanne des images Docker locales avec Trivy : failles HIGH et CRITICAL qui ont un correctif,
# paquets du système (Debian, Alpine…) comme des langages. Toutes les images sont scannées, puis
# le script sort en 1 si l'une porte une faille, en 2 si un scan n'a pas abouti (base de failles
# injoignable, archive illisible) — une panne ne se lit pas comme une faille.
# Lancé par le job de CI qui construit les images et par le test local des images.
#
# Gabarit du plugin `methode` (dépôt claude-outils), à copier en `.github/scripts/`.
#
# Angle mort : Trivy juge les paquets que la distribution de l'image rattache à sa base. Un
# logiciel installé autrement — nginx des images officielles `nginx:*`, qui vient des paquets de
# nginx.org — n'est pas jugé : un nginx d'une branche morte et vulnérable passe ce scan.
# `.github/scripts/cycles-images.sh` comble ce trou (cycles de vie et dernière version publiée).
#
# `--ignore-unfixed` : une faille sans correctif publié ne se corrige pas en reconstruisant ;
# la compter rendrait le job rouge en permanence (Debian en porte toujours). Toute exception
# future (`.trivyignore`) porte en commentaire sa justification d'atteignabilité et son échéance.
#
# L'image est passée à Trivy en archive (`docker save`, `--input`) : le conteneur de Trivy n'a
# pas accès au démon Docker. La base de failles se garde entre deux passages dans le volume
# `trivy-cache-<dépôt>` (voir plus bas).
# Version de Trivy, épinglée par digest : `.github/trivy/Dockerfile`.
#
# Usage : .github/scripts/scanner-images.sh <image>…   (depuis la racine du dépôt)
set -euo pipefail
trivy=$(sed -n 's|^FROM \(aquasec/trivy:[^ ]*@sha256:[0-9a-f]*\)$|\1|p' .github/trivy/Dockerfile)
[[ -n "$trivy" ]] || {
  echo "::error::.github/trivy/Dockerfile : ligne FROM aquasec/trivy:<tag>@sha256:… introuvable" >&2
  exit 2
}
(($#)) || { echo "Usage : $0 <image>…" >&2; exit 2; }

# Base de failles : un volume par dépôt, nommé d'après son checkout principal (`git rev-parse
# --git-common-dir`), que tous ses worktrees partagent — leurs scans sont déjà sérialisés par le
# verrou `--lourd` de scripts/verifier.sh. Un volume commun à tous les dépôts du poste ferait se
# disputer le verrou de la base à deux scans simultanés (code 2).
depot=$(git rev-parse --path-format=absolute --git-common-dir 2> /dev/null) &&
  depot=$(dirname "$depot") || depot=$PWD
depot=$(basename "$depot" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_.\n-' '-')
volume_cache="trivy-cache-$depot"

archives=$(mktemp -d)
trap 'rm -rf "$archives"' EXIT
# Lisible par le root du conteneur, même remappé (`userns-remap`, Docker rootless).
chmod 755 "$archives"

faille=0 panne=0
for image in "$@"; do
  echo "── Trivy : $image"
  if ! docker save --output "$archives/image.tar" "$image"; then
    echo "::error::$image : docker save a échoué, image non scannée" >&2
    panne=1
    continue
  fi
  chmod 644 "$archives/image.tar"
  code=0
  docker run --rm --volume "$archives:/scan:ro" --volume "$volume_cache:/root/.cache/trivy" \
    "$trivy" image --quiet --input /scan/image.tar --scanners vuln \
    --severity HIGH,CRITICAL --ignore-unfixed --exit-code 3 || code=$?
  case $code in
    0) ;;
    3) faille=1 ;;
    *) echo "::error::$image : le scan Trivy n'a pas abouti (code $code)" >&2; panne=1 ;;
  esac
  rm -f "$archives/image.tar"
done
((panne)) && exit 2
((faille)) && exit 1
exit 0

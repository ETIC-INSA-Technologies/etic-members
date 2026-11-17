#!/usr/bin/env bash
# Sonde les réponses du nginx d'un conteneur admin-frontend déjà démarré : statut, type et un
# extrait du corps, chemin par chemin.
#
# - `/api` mal routé jusqu'à l'admin : 404 JSON `api_not_routed`, jamais l'admin en 200 HTML ;
# - l'ancien `/health` : 404 JSON `not_found` (route inexistante, pas un défaut de routage) ;
# - le reste, `/apiculture` compris : repli SPA, l'admin en 200 HTML.
#
# Lancé par le job images de la CI et par scripts/tester-images.sh. Le premier écart arrête la
# sonde ; l'appelant affiche les journaux du conteneur.
#
# Usage : .github/scripts/sonder-admin.sh <port publié sur 127.0.0.1>
set -euo pipefail

port=$1
while read -r chemin statut type extrait; do
  corps=$(curl --silent --write-out '\n%{http_code} %{content_type}' \
    "http://127.0.0.1:$port$chemin" || true)
  reponse=${corps##*$'\n'}
  if [[ $reponse != "$statut $type"* || $corps != *"$extrait"* ]]; then
    echo "l'admin répond « $reponse » à $chemin, sans « $extrait » dans le corps :" >&2
    printf '%.300s\n' "${corps%$'\n'*}" >&2
    exit 1
  fi
done << 'CHEMINS'
/api/route-inexistante 404 application/json "code":"api_not_routed"
/api 404 application/json "code":"api_not_routed"
/health 404 application/json "code":"not_found"
/health/ 404 application/json "code":"not_found"
/ 200 text/html <title>ETIC Members | Administration</title>
/members/route/profonde 200 text/html <title>ETIC Members | Administration</title>
/apiculture 200 text/html <title>ETIC Members | Administration</title>
CHEMINS
echo "✔ admin-frontend : /api et /health refusés en JSON, repli SPA ailleurs"

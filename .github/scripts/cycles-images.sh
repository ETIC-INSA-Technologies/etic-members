#!/usr/bin/env bash
# Cycles de vie des images de base : comble l'angle mort du scan Trivy.
#
# Trivy ne juge que les paquets que la distribution d'une image rattache à sa base. Un logiciel
# installé autrement n'est pas jugé : nginx des images officielles `nginx:*-alpine` vient des
# paquets de nginx.org, et un `nginx:1.27-alpine` (branche morte, vulnérable) passe le scan sans
# une ligne sur nginx. Ce script juge donc le logiciel lui-même, par son cycle de vie.
#
# Chaque ligne FROM des Dockerfile du dépôt et chaque `image:` des fichiers compose donne un
# produit et un cycle (`nginx:1.31-alpine` → nginx 1.31, `python:3.12-slim` → python 3.12,
# `node:24-alpine` → nodejs 24, `postgres:18` → postgresql 18 ; le suffixe `-alpine3.22`,
# `-bookworm`… juge aussi la distribution). Un cycle en fin de vie selon https://endoflife.date
# est un problème ; une fin de vie dans les 90 jours, un avertissement. Une image dont le produit
# n'est pas dans la table (image d'un éditeur, image construite par le projet) ou dont
# l'étiquette ne dit pas de cycle (`latest`, `mainline`) est ignorée, avec une ligne
# d'information.
#
# La dernière version DANS le cycle n'est pas contrôlée : une étiquette de cycle
# (`nginx:1.31-alpine`) désigne toujours sa dernière version publiée, et une image construite
# avec `--pull` (CI, déploiement sans cache) la reçoit dès que l'image officielle est republiée.
# L'exiger plus tôt rendrait la CI rouge sans correction possible.
#
# Sortie : une ligne par image — `✔` maintenu, `⚠` avertissement, `✘` problème, `·` ignorée ;
# dans GitHub Actions, `::error::` et `::warning::` à la place de `✘` et `⚠`. Les pannes (réseau,
# API) vont sur la sortie d'erreur.
# Code de sortie : 0 rien à corriger (avertissements compris) ; 1 au moins un problème ; 2 rien
# de tel, mais une vérification n'a pas abouti — une panne ne se lit pas comme un problème.
#
# Gabarit du plugin `methode` (dépôt claude-outils), à copier en `.github/scripts/`. Lit `curl`
# et `python3` (JSON de l'API).
#
# Usage : .github/scripts/cycles-images.sh   (depuis la racine du dépôt)
set -uo pipefail

api=https://endoflife.date/api/v1/products
alerte_jours=90

ci=0
[[ "${GITHUB_ACTIONS:-}" == true ]] && ci=1
probleme=0
panne=0
aujourdhui=$(date -u +%F)
cache=$(mktemp -d)
trap 'rm -rf "$cache"' EXIT

ko() {
  probleme=1
  if ((ci)); then echo "::error::$*"; else echo "✘ $*"; fi
}
alerte() { if ((ci)); then echo "::warning::$*"; else echo "⚠ $*"; fi; }
ok() { echo "✔ $*"; }
info() { echo "· $*"; }
en_panne() {
  panne=1
  echo "✘ panne : $*" >&2
}

# produit <nom d'image officielle> : « <produit endoflife.date> <chiffres du cycle> » — 1 pour
# une majeure (node 24), 2 pour majeure.mineure (nginx 1.31). Code 1 : produit non suivi.
produit() {
  case $1 in
    nginx | python | ubuntu | redis | valkey | mariadb | mysql | ruby | php | rabbitmq | traefik \
      | haproxy | memcached | deno) echo "$1 2" ;;
    node) echo "nodejs 1" ;;
    postgres) echo "postgresql 1" ;;
    alpine) echo "alpine-linux 2" ;;
    debian) echo "debian 1" ;;
    golang) echo "go 2" ;;
    mongo) echo "mongodb 2" ;;
    httpd) echo "apache-http-server 2" ;;
    eclipse-temurin | caddy | bun) echo "$1 1" ;;
    *) return 1 ;;
  esac
}

# Noms de code des distributions, tels qu'ils apparaissent dans les étiquettes (`-bookworm`).
debian_codes=" buster bullseye bookworm trixie forky duke "
ubuntu_codes=" focal jammy noble oracular plucky questing resolute "

# cycles <produit> : écrit "$cache/<produit>" (une ligne par cycle : nom|fin de vie 0/1|date de
# fin|nom de code), un seul appel par produit.
# Code 1 : panne (retenue : le produit n'est pas redemandé) ; 3 : produit inconnu de l'API.
cycles() {
  local fichier="$cache/$1" http
  [[ -f "$fichier" ]] && return 0
  [[ -f "$fichier.inconnu" ]] && return 3
  [[ -f "$fichier.panne" ]] && return 1
  http=$(curl --silent --show-error --location --max-time 20 --retry 2 \
    --output "$fichier.json" --write-out '%{http_code}' "$api/$1/") ||
    { touch "$fichier.panne"; return 1; }
  [[ "$http" == 404 ]] && { touch "$fichier.inconnu"; return 3; }
  [[ "$http" == 200 ]] || { echo "HTTP $http" >&2; touch "$fichier.panne"; return 1; }
  python3 -I -c '
import json, sys

for cycle in json.load(open(sys.argv[1]))["result"]["releases"]:
    code = (cycle.get("codename") or "").split(" ")[0].lower()
    fin = cycle.get("eolFrom")
    print("|".join([
        cycle["name"], "1" if cycle.get("isEol") is True else "0",
        fin if isinstance(fin, str) else "", code,
    ]))
' "$fichier.json" > "$fichier.tmp" && mv "$fichier.tmp" "$fichier" ||
    { touch "$fichier.panne"; return 1; }
}

# cycle_de <version ou étiquette> <chiffres> : « 1.31 » de « 1.31.2-alpine » (2 chiffres),
# « 24 » de « 24-alpine » (1), un nom de code tel quel ; vide si rien.
cycle_de() {
  local premier=${1%%-*}
  if [[ "$premier" =~ ^([0-9]+)(\.([0-9]+))? ]]; then
    if (($2 == 1)); then
      echo "${BASH_REMATCH[1]}"
    elif [[ -n "${BASH_REMATCH[3]}" ]]; then
      echo "${BASH_REMATCH[1]}.${BASH_REMATCH[3]}"
    fi
  elif [[ "$premier" =~ ^[a-z]+$ ]]; then
    echo "$premier"
  fi
}

# juger <lieux> <image> <produit> <cycle ou nom de code> : verdict de fin de vie, écrit.
juger() {
  local lieux=$1 image=$2 produit=$3 cycle=$4 code=0 ligne nom_cycle eol fin_vie maintenus jours
  cycles "$produit" || code=$?
  case $code in
    0) ;;
    3) info "$lieux : $image → $produit inconnu de endoflife.date, ignoré"; return ;;
    *) en_panne "$lieux : $image → endoflife.date injoignable ($api/$produit/)"; return ;;
  esac
  ligne=$(awk -F'|' -v c="$cycle" '$1 == c || ($4 != "" && $4 == c) { print; exit }' \
    "$cache/$produit")
  if [[ -z "$ligne" ]]; then
    info "$lieux : $image → $produit $cycle : cycle inconnu de endoflife.date, ignoré"
    return
  fi
  IFS='|' read -r nom_cycle eol fin_vie _ <<< "$ligne"
  if [[ "$eol" == 1 || (-n "$fin_vie" && ! "$fin_vie" > "$aujourdhui") ]]; then
    maintenus=$(awk -F'|' '$2 == 0 { print $1 }' "$cache/$produit" | head -n 3 | paste -sd ',')
    ko "$lieux : $image → $produit $nom_cycle en fin de vie depuis le ${fin_vie:-?}" \
      "(cycles maintenus : ${maintenus//,/, })"
    return
  fi
  if [[ -n "$fin_vie" ]]; then
    jours=$((($(date -ud "$fin_vie" +%s) - $(date -ud "$aujourdhui" +%s)) / 86400))
    if ((jours <= alerte_jours)); then
      alerte "$lieux : $image → $produit $nom_cycle en fin de vie le $fin_vie (dans $jours jours)"
      return
    fi
  fi
  ok "$lieux : $image → $produit $nom_cycle, maintenu (fin de vie : ${fin_vie:-non annoncée})"
}

# nom_officiel <référence> : « nginx 1.31-alpine » pour `nginx:1.31-alpine`,
# `docker.io/library/nginx:1.31-alpine@sha256:…` ; code 1 pour une image d'éditeur
# (`ghcr.io/astral-sh/uv`, `bitnami/redis`) ou d'un autre registre.
nom_officiel() {
  local ref=${1%%@*} etiquette="" premier
  if [[ "${ref##*/}" == *:* ]]; then
    etiquette=${ref##*:}
    ref=${ref%:*}
  fi
  premier=${ref%%/*}
  if [[ "$ref" == */* &&
    ("$premier" == *.* || "$premier" == *:* || "$premier" == localhost) ]]; then
    [[ "$premier" == docker.io || "$premier" == index.docker.io ]] || return 1
    ref=${ref#*/}
  fi
  ref=${ref#library/}
  [[ "$ref" == */* ]] && return 1
  echo "$ref $etiquette"
}

# examiner <lieux> <référence> : juge le produit et, d'après les suffixes de l'étiquette, la
# distribution.
examiner() {
  local lieux=$1 ref=$2 nom etiquette p chiffres cycle mot
  if [[ "$ref" == *'$'* ]]; then
    info "$lieux : $ref → variable non résolue, ignorée"
    return
  fi
  if ! read -r nom etiquette <<< "$(nom_officiel "$ref")" || [[ -z "$nom" ]]; then
    info "$lieux : $ref → image hors des images officielles, ignorée"
    return
  fi
  if ! read -r p chiffres <<< "$(produit "$nom")" || [[ -z "$p" ]]; then
    info "$lieux : $ref → produit non suivi, ignoré"
    return
  fi
  cycle=$(cycle_de "${etiquette:-latest}" "$chiffres")
  if [[ -z "$cycle" || "$cycle" =~ ^(latest|stable|mainline|lts|current|alpine|slim)$ ]]; then
    info "$lieux : $ref → étiquette sans cycle (${etiquette:-aucune}), ignorée"
  else
    juger "$lieux" "$ref" "$p" "$cycle"
  fi
  # Distribution nommée par l'étiquette (`-alpine3.22`, `-bookworm`, `21-jammy`).
  [[ "$etiquette" == *-* ]] || return
  IFS='-' read -ra mots <<< "${etiquette#*-}"
  for mot in "${mots[@]}"; do
    if [[ "$mot" =~ ^alpine([0-9]+\.[0-9]+)$ ]]; then
      juger "$lieux" "$ref" alpine-linux "${BASH_REMATCH[1]}"
    elif [[ "$debian_codes" == *" $mot "* ]]; then
      juger "$lieux" "$ref" debian "$mot"
    elif [[ "$ubuntu_codes" == *" $mot "* ]]; then
      juger "$lieux" "$ref" ubuntu "$mot"
    fi
  done
}

# lire_from <Dockerfile> : une ligne « <référence>|<nom d'étage> » par FROM, ARG globaux (ceux
# d'avant le premier FROM) substitués.
lire_from() {
  local ligne vu_from=0 val ref alias i k
  local motif_arg='^[[:space:]]*[Aa][Rr][Gg][[:space:]]+([A-Za-z_][A-Za-z0-9_]*)=([^[:space:]]*)'
  local -A args=()
  local -a mots
  while IFS= read -r ligne || [[ -n "$ligne" ]]; do
    ligne=${ligne%$'\r'}
    if ((!vu_from)) && [[ "$ligne" =~ $motif_arg ]]; then
      val=${BASH_REMATCH[2]//\"/}
      args[${BASH_REMATCH[1]}]=${val//\'/}
    elif [[ "$ligne" =~ ^[[:space:]]*[Ff][Rr][Oo][Mm][[:space:]]+(.*)$ ]]; then
      vu_from=1
      read -ra mots <<< "${BASH_REMATCH[1]}"
      i=0
      while [[ "${mots[i]:-}" == --* ]]; do i=$((i + 1)); done
      ref=${mots[i]:-}
      alias=""
      [[ "${mots[i + 1]:-}" =~ ^[Aa][Ss]$ ]] && alias=${mots[i + 2]:-}
      for k in "${!args[@]}"; do
        ref=${ref//"\${$k}"/${args[$k]}}
        ref=${ref//"\$$k"/${args[$k]}}
      done
      echo "$ref|${alias,,}"
    fi
  done < "$1"
}

# Fichiers lus : Dockerfile et compose présents, suivis ou non suivis (non ignorés), hors
# node_modules — un fichier suivi supprimé n'est plus à lire. Mêmes motifs que le contrôle
# `dependabot-couverture` de scripts/verifier.sh (MOTIF_MANIFESTES), même filtre que son
# `fichiers_depot`.
motif_dockerfile='(^|/)(Dockerfile[^/]*|[^/]+\.[Dd]ockerfile)$'
motif_compose='(^|/)(docker-)?compose[^/]*\.ya?ml$'
fichiers=$(git ls-files --cached --others --exclude-standard |
  grep -Ev '(^|/)node_modules/' | grep -E "$motif_dockerfile|$motif_compose" |
  LC_ALL=C sort -u | while IFS= read -r f; do [[ -f "$f" ]] && printf '%s\n' "$f"; done)
mapfile -t dockerfiles < <(grep -E "$motif_dockerfile" <<< "$fichiers" | grep -v '\.dockerignore$')
mapfile -t composes < <(grep -E "$motif_compose" <<< "$fichiers")

# Occurrences : chaque référence externe n'est jugée qu'une fois, avec la liste de ses lieux.
declare -A lieux_de=()
ordre=()
noter() {
  [[ -n "${lieux_de[$2]+x}" ]] || ordre+=("$2")
  [[ ", ${lieux_de[$2]:-}, " == *", $1, "* ]] || lieux_de[$2]+="${lieux_de[$2]:+, }$1"
}
# Les FROM qui nomment un étage du même Dockerfile (`FROM systeme AS runtime`) ne sont pas des
# images de base.
declare -A etages
for f in "${dockerfiles[@]}"; do
  etages=()
  while IFS='|' read -r ref alias; do
    [[ -z "$ref" || "${ref,,}" == scratch || -n "${etages[${ref,,}]+x}" ]] ||
      noter "$f" "$ref"
    [[ -n "$alias" ]] && etages[$alias]=1
  done < <(lire_from "$f")
done
for f in "${composes[@]}"; do
  while IFS= read -r val; do
    val=$(sed -E "s/[[:space:]]+#.*$//; s/^[\"']//; s/[\"']$//" <<< "$val")
    # `${VAR:-défaut}` : la valeur par défaut, celle d'un déploiement sans la variable.
    [[ "$val" =~ ^\$\{[A-Za-z_][A-Za-z0-9_]*:?-(.+)\}$ ]] && val=${BASH_REMATCH[1]}
    [[ -n "$val" ]] && noter "$f" "$val"
  done < <(sed -nE 's/^[[:space:]]*image:[[:space:]]*(.*)$/\1/p' "$f")
done

if ((${#ordre[@]} == 0)); then
  info "aucune image de base trouvée (Dockerfile, compose)"
fi
for ref in "${ordre[@]}"; do
  examiner "${lieux_de[$ref]}" "$ref"
done

((probleme)) && exit 1
((panne)) && exit 2
exit 0

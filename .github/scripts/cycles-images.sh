#!/usr/bin/env bash
# Cycles de vie des images de base : comble l'angle mort du scan Trivy.
#
# Trivy ne juge que les paquets que la distribution d'une image rattache à sa base. Un logiciel
# installé autrement n'est pas jugé : nginx des images officielles `nginx:*-alpine` vient des
# paquets de nginx.org, et un `nginx:1.27-alpine` (branche morte, vulnérable) passe le scan sans
# une ligne sur nginx. Ce script juge donc le logiciel lui-même, par son cycle :
#
# 1. Cycle de vie (sans Docker). Chaque ligne FROM des Dockerfile du dépôt et chaque `image:`
#    des fichiers compose donne un produit et un cycle (`nginx:1.31-alpine` → nginx 1.31,
#    `python:3.12-slim` → python 3.12, `node:24-alpine` → nodejs 24, `postgres:18` →
#    postgresql 18 ; le suffixe `-alpine3.22`, `-bookworm`… juge aussi la distribution). Un
#    cycle en fin de vie selon https://endoflife.date est un problème ; une fin de vie dans les
#    90 jours, un avertissement. Une image dont le produit n'est pas dans la table (image d'un
#    éditeur, image construite par le projet) ou dont l'étiquette ne dit pas de cycle (`latest`,
#    `mainline`) est ignorée, avec une ligne d'information.
# 2. Dernière version du cycle (Docker). Pour chaque paire `<Dockerfile>=<image construite>`
#    passée en argument, la version réelle du logiciel de l'étage final (`nginx -v`, `python
#    --version`, `node --version`…, lancée dans l'image) doit être la dernière publiée de son
#    cycle : sinon un correctif est publié et absent de l'image — problème, même si l'image
#    officielle n'a pas encore été republiée avec lui (en général sous deux jours) : la prod est
#    exposée tant qu'il manque, et la CI le dit. Reconstruire avec `--pull` une fois l'image
#    officielle à jour. Une version plus récente que l'index de endoflife.date est acceptée ;
#    un cycle de la version réelle absent de l'index (branche trop récente pour lui) est une
#    panne : sans lui, la dernière version n'est pas contrôlée.
#
# Sortie : une ligne par image — `✔` maintenu, `⚠` avertissement, `✘` problème, `·` ignorée ;
# dans GitHub Actions, `::error::` et `::warning::` à la place de `✘` et `⚠`. Les pannes (réseau,
# API, image absente, cycle de la version réelle inconnu) vont sur la sortie d'erreur.
# Code de sortie : 0 rien à corriger (avertissements compris) ; 1 au moins un problème ; 2 rien
# de tel, mais une vérification n'a pas abouti — une panne ne se lit pas comme un problème, ni
# une image saine comme une image vérifiée.
#
# Gabarit du plugin `methode` (dépôt claude-outils), à copier en `.github/scripts/`. Lit
# `curl`, `python3` (JSON de l'API) et, pour les arguments, `docker`.
#
# Usage : .github/scripts/cycles-images.sh [<Dockerfile>=<image>…]   (depuis la racine du dépôt)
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

# version_dans_image <produit> : la commande qui affiche la version du logiciel dans l'image.
version_dans_image() {
  case $1 in
    nginx) echo "nginx -v" ;;
    python) echo "python --version" ;;
    nodejs) echo "node --version" ;;
    postgresql) echo "postgres --version" ;;
    redis) echo "redis-server --version" ;;
    valkey) echo "valkey-server --version" ;;
    php) echo "php --version" ;;
    ruby) echo "ruby --version" ;;
    go) echo "go version" ;;
    apache-http-server) echo "httpd -v" ;;
    haproxy) echo "haproxy -v" ;;
    *) return 1 ;;
  esac
}

# Noms de code des distributions, tels qu'ils apparaissent dans les étiquettes (`-bookworm`).
debian_codes=" buster bullseye bookworm trixie forky duke "
ubuntu_codes=" focal jammy noble oracular plucky questing resolute "

# cycles <produit> : écrit "$cache/<produit>" (une ligne par cycle : nom|fin de vie 0/1|date de
# fin|dernière version|date de la dernière version|nom de code), un seul appel par produit.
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
    derniere = cycle.get("latest") or {}
    code = (cycle.get("codename") or "").split(" ")[0].lower()
    fin = cycle.get("eolFrom")
    print("|".join([
        cycle["name"], "1" if cycle.get("isEol") is True else "0",
        fin if isinstance(fin, str) else "", derniere.get("name") or "",
        derniere.get("date") or "", code,
    ]))
' "$fichier.json" > "$fichier.tmp" && mv "$fichier.tmp" "$fichier" ||
    { touch "$fichier.panne"; return 1; }
}

# cycle_de <version ou étiquette> <chiffres> : « 1.31 » de « 1.31.2-alpine » (2 chiffres),
# « 24 » de « 24-alpine » ou « v24.11.0 » (1), un nom de code tel quel ; vide si rien.
cycle_de() {
  local premier=${1%%-*}
  if [[ "$premier" =~ ^v?([0-9]+)(\.([0-9]+))? ]]; then
    if (($2 == 1)); then
      echo "${BASH_REMATCH[1]}"
    elif [[ -n "${BASH_REMATCH[3]}" ]]; then
      echo "${BASH_REMATCH[1]}.${BASH_REMATCH[3]}"
    fi
  elif [[ "$premier" =~ ^[a-z]+$ ]]; then
    echo "$premier"
  fi
}

# Dernier cycle jugé (pour le contrôle de version) : sa ligne de "$cache/<produit>".
nom_cycle="" fin_vie="" derniere="" date_derniere=""

# juger <lieux> <image> <produit> <cycle ou nom de code> : verdict de fin de vie, écrit.
# Code 0 : cycle maintenu ; 1 : pas de verdict (panne, cycle inconnu) ; 2 : fin de vie.
juger() {
  local lieux=$1 image=$2 produit=$3 cycle=$4 code=0 ligne eol maintenus jours
  cycles "$produit" || code=$?
  case $code in
    0) ;;
    3) info "$lieux : $image → $produit inconnu de endoflife.date, ignoré"; return 1 ;;
    *) en_panne "$lieux : $image → endoflife.date injoignable ($api/$produit/)"; return 1 ;;
  esac
  ligne=$(awk -F'|' -v c="$cycle" '$1 == c || ($6 != "" && $6 == c) { print; exit }' \
    "$cache/$produit")
  if [[ -z "$ligne" ]]; then
    info "$lieux : $image → $produit $cycle : cycle inconnu de endoflife.date, ignoré"
    return 1
  fi
  IFS='|' read -r nom_cycle eol fin_vie derniere date_derniere _ <<< "$ligne"
  if [[ "$eol" == 1 || (-n "$fin_vie" && ! "$fin_vie" > "$aujourdhui") ]]; then
    maintenus=$(awk -F'|' '$2 == 0 { print $1 }' "$cache/$produit" | head -n 3 | paste -sd ',')
    ko "$lieux : $image → $produit $nom_cycle en fin de vie depuis le ${fin_vie:-?}" \
      "(cycles maintenus : ${maintenus//,/, })"
    return 2
  fi
  if [[ -n "$fin_vie" ]]; then
    jours=$((($(date -ud "$fin_vie" +%s) - $(date -ud "$aujourdhui" +%s)) / 86400))
    if ((jours <= alerte_jours)); then
      alerte "$lieux : $image → $produit $nom_cycle en fin de vie le $fin_vie (dans $jours jours)"
      return 0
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
    juger "$lieux" "$ref" "$p" "$cycle" || true
  fi
  # Distribution nommée par l'étiquette (`-alpine3.22`, `-bookworm`, `21-jammy`).
  [[ "$etiquette" == *-* ]] || return
  IFS='-' read -ra mots <<< "${etiquette#*-}"
  for mot in "${mots[@]}"; do
    if [[ "$mot" =~ ^alpine([0-9]+\.[0-9]+)$ ]]; then
      juger "$lieux" "$ref" alpine-linux "${BASH_REMATCH[1]}" || true
    elif [[ "$debian_codes" == *" $mot "* ]]; then
      juger "$lieux" "$ref" debian "$mot" || true
    elif [[ "$ubuntu_codes" == *" $mot "* ]]; then
      juger "$lieux" "$ref" ubuntu "$mot" || true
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
for f in "${dockerfiles[@]}"; do
  declare -A etages=()
  while IFS='|' read -r ref alias; do
    [[ -z "$ref" || "${ref,,}" == scratch || -n "${etages[${ref,,}]+x}" ]] ||
      noter "$f" "$ref"
    [[ -n "$alias" ]] && etages[$alias]=1
  done < <(lire_from "$f")
  unset etages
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

# Dernière version du cycle, dans les images construites passées en argument.
for paire in "$@"; do
  f=${paire%%=*}
  image=${paire#*=}
  if [[ "$paire" != *=* || ! -f "$f" || -z "$image" ]]; then
    en_panne "argument « $paire » : <Dockerfile>=<image> attendu"
    continue
  fi
  # Étage final : la dernière ligne FROM, en suivant les étages qu'elle nomme.
  declare -A etages=()
  final=""
  while IFS='|' read -r ref alias; do
    [[ -n "$ref" && -n "${etages[${ref,,}]+x}" ]] && ref=${etages[${ref,,}]}
    [[ -n "$alias" ]] && etages[$alias]=$ref
    final=$ref
  done < <(lire_from "$f")
  unset etages
  p="" chiffres=""
  read -r nom _ <<< "$(nom_officiel "$final")"
  [[ -n "$nom" ]] && read -r p chiffres <<< "$(produit "$nom")"
  if [[ -z "$p" ]] || ! commande=$(version_dans_image "$p"); then
    info "$image : version non contrôlée (étage final ${final:-introuvable} : produit non suivi)"
    continue
  fi
  if ! command -v docker > /dev/null || ! docker image inspect "$image" > /dev/null 2>&1; then
    en_panne "$image : image absente (la construire d'abord)"
    continue
  fi
  read -r binaire options <<< "$commande"
  # shellcheck disable=SC2086 # options : un mot ou aucun
  version=$(docker run --rm --entrypoint "$binaire" "$image" $options 2>&1 |
    grep -oE '[0-9]+(\.[0-9]+)+' | head -n 1)
  if [[ -z "$version" ]]; then
    en_panne "$image : « $commande » n'a pas donné de version"
    continue
  fi
  # Le cycle de la version réelle, pas celui de l'étiquette (`nginx:mainline`) : sa fin de vie
  # n'est affichée que si elle pose problème (le cycle de l'étiquette est déjà jugé plus haut).
  code=0
  cycle=$(cycle_de "$version" "$chiffres")
  juger "$image" "$image ($p $version)" "$p" "$cycle" > "$cache/verdict" || code=$?
  if ((code == 1)); then
    # Pas de verdict : sans le cycle, la dernière version n'est pas contrôlée — une panne, pas une
    # image ignorée (une panne de l'API est déjà signalée par juger ; reste le cycle ou le produit
    # absent de endoflife.date, par exemple une branche nginx trop récente pour son index).
    grep -q '^·' "$cache/verdict" &&
      en_panne "$image : $p $version → cycle ${cycle:-?} absent de endoflife.date, dernière" \
        "version non contrôlée"
    continue
  fi
  grep -v '^✔' "$cache/verdict"
  ((code == 0)) || continue
  plus_recente=$(printf '%s\n%s\n' "$version" "$derniere" | sort -V | tail -n 1)
  if [[ -z "$derniere" || "$plus_recente" == "$version" ]]; then
    ok "$image : $p $version, dernière version du cycle $nom_cycle"
  else
    ko "$image : $p $version, alors que $derniere est publiée depuis le ${date_derniere:-?} —" \
      "reconstruire avec --pull ; si l'image officielle ne l'a pas encore, relancer quand elle" \
      "sera republiée (en général sous deux jours)"
  fi
done

((probleme)) && exit 1
((panne)) && exit 2
exit 0

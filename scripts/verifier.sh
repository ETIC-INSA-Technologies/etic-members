#!/usr/bin/env bash
# =============================================================================
# Rejoue localement les contrôles de la CI, sans refaire ce qui n'a pas changé.
# =============================================================================
# Gabarit du plugin `methode` (dépôt claude-outils). Seul le bloc PROJET ci-dessous est propre
# à ce dépôt ; le moteur qui le suit est commun à tous les projets : pour le mettre à jour,
# recopier le moteur du gabarit plutôt que le modifier ici.
#
# Chaque étape déclare ce qu'elle lit : des chemins de l'arbre de travail (fichiers suivis,
# modifiés ou non suivis) et des marqueurs de dépendances installées (`@nom`, voir MARQUEURS).
# Son empreinte couvre ce contenu et le texte de sa commande : une étape passée au vert sur la
# même empreinte n'est pas relancée.
#
# Les succès sont mis en cache sous le répertoire git commun (`git rev-parse --git-common-dir`) :
# la clé étant un hash de contenu, un worktree profite des succès d'un autre (rien n'est rejoué
# après fusion d'un code déjà vérifié). Les étapes lourdes prennent un verrou commun à tous les
# worktrees, pour que des agents parallèles ne saturent pas la machine. Deux vérifications dans
# le même worktree s'attendent.
#
# Un échec laisse son journal complet dans le répertoire git du worktree — `.git/verifier/` sur
# le checkout principal, `.git/worktrees/<nom>/verifier/` ailleurs ; le chemin exact est
# affiché : le lire plutôt que relancer l'étape pour voir la sortie.
#
# Des contrôles complètent les étapes : ce qui ne fait pas échouer la CI aujourd'hui mais la
# fera mentir ou rougir — dépendances installées en retard sur leur déclaration, vulnérabilité
# publiée depuis le dernier push. Leurs constats sont des avertissements. Un contrôle
# `--quotidien` (réseau) tourne en arrière-plan pendant les étapes, au plus une fois par jour et
# par état de ce qu'il lit.
#
# Trois contrôles du moteur s'y ajoutent sans rien déclarer, lors d'une vérification complète
# (`tout`), chacun seulement si le dépôt a les fichiers qu'il lit ; sans réseau, ils coûtent
# quelques millisecondes et sont rejoués à chaque exécution :
#   dependabot-couverture   chaque manifeste suivi (lockfile npm, uv.lock, requirements*.txt,
#                           pyproject.toml, Dockerfile*, compose*.yml avec `image:`, workflow
#                           ou action GitHub) a son entrée `package-ecosystem` + `directory`
#                           ou `directories` dans .github/dependabot.yml
#   dependabot-echeances    chaque `ignore` de dependabot.yml est précédé de
#                           `# échéance : AAAA-MM-JJ — <condition de levée>`, non dépassée
#   deploiement-sans-cache  chaque service `build:` de (docker-)compose.y(a)ml a `pull: true`
#                           et `no_cache: true` : la prod reconstruite ne réutilise ni image de
#                           base ni couche `apk/apt upgrade` en cache
# Le bloc PROJET peut en écarter, comme tout contrôle (CONTROLES_EXCLUS), raison en commentaire.
#
# Dernière ligne et code de sortie :
#   ✔ Tout est vert : …    0
#   ⚠ Vert, mais : …       0 — une étape n'a pas pu être jouée, des fichiers régénérés sont à
#                          commiter, ou un contrôle a des constats ; 3 si l'étape non jouée
#                          relève d'une cible demandée explicitement (pas `tout`)
#   ✘ … en échec …         1
#   usage, préparation du worktree (dépendances différentes de main) : 2
#
# Usage : scripts/verifier.sh [cible…] [--force] [--corriger]
#   cibles      celles du projet (--help les liste) ; `tout` (défaut) les joue toutes
#   --force     ignore les résultats en cache
#   --corriger  applique d'abord les correcteurs (formateurs) des cibles demandées ;
#               refusé sur le checkout principal (worktrees seulement)
set -uo pipefail

# ┌─ PROJET ───────────────────────────────────────────────────────────────────────────────
# Cibles, dans l'ordre d'exécution : « nom  description » (la description sert à --help).
# Noms sans tiret. L'identifiant de chaque étape commence par le nom de sa cible (`tests`,
# `tests-unitaires`…) : c'est ainsi qu'une étape non jouée est rattachée à sa cible.
#
# ETIC Members : chaque étape reprend une commande de `.github/workflows/ci.yml` (jobs backend,
# frontend, images), de sorte que `✔` sur toutes les cibles implique une CI verte — sauf le build
# Docker des images, trop long, joué seulement par `verifier.sh images` ; `⚠` nomme ce
# qui la rougirait (audit du job audits, node_modules en retard sur le lockfile, openapi.gen.ts
# régénéré à commiter, cycle de vie d'une image) ou une étape non jouée (images sans Docker :
# code 3 si la cible est demandée explicitement). Le contrat d'API (gen:api), étape du job
# frontend, est une cible à part : il lit le backend et le front.
# Non couverts : ce qui ne s'exerce que sur GitHub (résolution des actions, cache, concurrence),
# et un avis de sécurité publié entre ce passage et le push.
CIBLES=(
  "backend   uv.lock à jour, ruff check, ruff format --check, pytest -n <workers>  (job backend)"
  "contrat   gen:api — régénère openapi.gen.ts s'il est périmé  (job frontend)"
  "frontend  oxlint, tsc -b, vitest, vite build                 (job frontend)"
  "images    versions, build, scan Trivy, cycles, démarrage (Docker)  (job images)"
)

# Le venv du backend (celui de main dans un worktree, par lien) porte python, ruff et pytest ;
# gen:api y trouve `python3`. Node natif Linux par nvm, dans la majeure de admin-frontend/.nvmrc
# (celle de la CI et de l'image).
export PATH="$(git rev-parse --show-toplevel)/backend/.venv/bin:$PATH"

# pytest en parallèle (xdist) : la moitié des cœurs, entre 2 et 4 — l'étape est lourde, une seule
# tourne à la fois sur le poste. Mesuré sur 16 cœurs : ~27 s en série, ~14 s à 4. La CI reste en
# série. Même règle qu'ETIC Docs.
workers=$(($(nproc) / 2))
((workers < 2)) && workers=2
((workers > 4)) && workers=4
if [[ -s "$HOME/.nvm/nvm.sh" ]]; then
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" > /dev/null 2>&1
  node_ci=$(< "$(git rev-parse --show-toplevel)/admin-frontend/.nvmrc")
  if ! nvm use --silent "$node_ci" > /dev/null; then
    # Bloquant seulement pour les cibles qui exécutent Node (contrat, frontend, ou toutes).
    case " ${*:-tout} " in
      *" tout "* | *" contrat "* | *" frontend "*)
        echo "✘ Node $node_ci absent du poste : nvm install $node_ci" >&2
        exit 2
        ;;
    esac
  fi
fi

# Marqueurs de dépendances installées : une commande, lancée depuis la racine, dont la sortie
# entre dans l'empreinte des étapes qui citent le marqueur (une mise à jour des dépendances
# invalide leur cache). Évaluée une fois par exécution ; elle peut appeler les aides du moteur
# (`npm_versions`…). Une sortie vide est une erreur : le cache ne reposerait sur rien.
declare -A MARQUEURS=(
  [@venv]="python -m pip freeze --all --exclude-editable"
  [@node]="npm_versions admin-frontend"
)

# Contrôles à ne pas jouer (identifiants, ceux du moteur compris : voir l'en-tête), chacun avec
# sa raison. Facultatif.
# CONTROLES_EXCLUS=(
#   deploiement-sans-cache   # compose de développement seulement, rien n'est déployé
# )

# Correcteurs appliqués par --corriger, avant toute empreinte, pour les cibles demandées.
corriger_projet() {
  if veut backend; then
    (cd backend && ruff check --fix --quiet app tests seeds > /dev/null 2>&1
    ruff format --quiet app tests seeds)
  fi
}

# Étapes : etape [options] <id> <libellé> <motif du résumé> <commande> -- <lus…>
#   <motif>  regex étendue : la dernière ligne du journal qui y répond sert de résumé
#   <lus>    chemins (fichiers ou dossiers) et marqueurs `@…` que la commande lit
#   --lourd                 prend le verrou commun à tous les worktrees pendant l'exécution
#   --sur-demande           jouée seulement si sa cible est nommée (`verifier.sh images`), ni
#                           par `tout` ni par `--force` : une ligne `–` la signale, sans
#                           avertissement. Pour une étape de plusieurs minutes que la CI
#                           rejoue à chaque push et au passage planifié (build Docker des images)
#   --si <test> <raison>    jouée seulement si la commande <test> réussit ; sinon ⚠, sauf si
#                           un succès est déjà en cache pour la même empreinte
#   --ecrit <chemin>        la commande régénère ce chemin suivi, qu'elle lit aussi (code
#                           généré) : s'il change, c'est l'état qu'elle laisse qui est mis en
#                           cache, et il est signalé (à commiter)
#   --couverte-par <id> <commande>
#                           étape incluse dans une autre, qui lit les mêmes entrées : un succès
#                           de celle-ci pour la même empreinte vaut succès
# Contrôles : controle [options] <id> <libellé> <commande> -- <lus…>
#   <commande>  chaque ligne de sa sortie est un constat, aucune = rien à signaler ; un code non
#               nul = contrôle impossible. Évaluée dans le script : elle peut appeler les aides
#               du moteur. Sa sortie d'erreur va au journal `<id>.log`.
#   <lus>       comme pour une étape ; n'entrent que dans la clé d'un contrôle `--quotidien`
#   --quotidien  au plus une fois par jour et par empreinte de <lus> (commande réseau) ; un
#                échec est silencieux et retenu une heure. Sans cette option, joué à chaque
#                exécution, et un échec est signalé.
#   --conseil <texte>  affiché sous les constats (la commande qui y remédie)
# Aides du moteur (voir « Aides ») : npm_versions <dossier>, npm_retard <dossier>,
# npm_audit <dossier> [niveau], pip_audit <python>, cycles_images (brique images).
# npm_audit_prod : l'audit du job audits, `npm audit --omit=dev --audit-level=high` (voir
# ci.yml : seules les dépendances servies au navigateur bloquent). Même sortie que `npm_audit`
# du moteur, qui n'a pas d'option `--omit` : un paquet par ligne ; code 1 si l'audit n'a pas
# abouti.
npm_audit_prod() {
  local rapport
  rapport=$(cd admin-frontend && timeout 60 npm audit --package-lock-only --omit=dev --json \
    2> /dev/null)
  node -e '
const niveaux = ["info", "low", "moderate", "high", "critical"];
let rapport;
try { rapport = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch { process.exit(1); }
if (rapport.error || !rapport.vulnerabilities) process.exit(1);
for (const [nom, avis] of Object.entries(rapport.vulnerabilities).sort())
  if (niveaux.indexOf(avis.severity) >= niveaux.indexOf("high"))
    console.log(`${nom} ${avis.range} (${avis.severity})`);
' <<< "$rapport"
}

# Venv différent du lock : la CI et l'image installent backend/uv.lock. Une synchronisation à
# blanc (`uv sync --dry-run`, rien n'est installé ni téléchargé) liste ce qu'il faudrait changer
# au venv ; les paquets qui diffèrent sont des constats — le paquet du projet excepté, éditable
# et installé depuis un autre chemin dans un worktree relié. Un lock en retard sur
# pyproject.toml est aussi un constat (l'étape backend-lock le fait échouer). Repris d'ETIC Docs.
venv_ecart() {
  local sortie
  sortie=$(cd backend && timeout 90 uv sync --locked --extra dev --dry-run --offline 2>&1) || {
    if grep -q 'needs to be updated' <<< "$sortie"; then
      echo "uv.lock en retard sur pyproject.toml : cd backend && uv lock, puis commiter uv.lock"
      return 0
    fi
    echo "$sortie" >&2
    return 1
  }
  python -I -c '
import re, sys

avant, apres = {}, {}
for ligne in sys.stdin:
    trouve = re.match(r"^ ([-+~]) ([A-Za-z0-9._-]+)(?:==| @ )(\S+)", ligne)
    if trouve and trouve[2] != "etic-members":
        (avant if trouve[1] == "-" else apres)[trouve[2]] = trouve[3]
for nom in sorted(avant.keys() | apres.keys()):
    installe, cible = avant.get(nom, "absent"), apres.get(nom, "à retirer")
    print(f"{nom} {installe} → {cible}")
' <<< "$sortie"
}

# uv_ecart : le uv qui écrit le lock sur le poste n'est pas celui qui le lit en CI et dans
# l'image (version de backend/Dockerfile) — un autre uv peut l'écrire autrement.
uv_ecart() {
  local poste ci
  ci=$(bash .github/scripts/version-uv.sh) || return 1
  poste=$(uv --version | cut -d ' ' -f 2) || return 1
  [[ "$poste" == "$ci" ]] || echo "uv $poste sur le poste, $ci dans backend/Dockerfile"
}

# pip_audit_lock : l'audit du job audits — `pip-audit --strict` de backend/uv.lock exporté
# (extra `dev` compris, sans le paquet du projet), et non du venv : l'export porte aussi les
# paquets d'autres plateformes, que la CI audite. Même sortie que `pip_audit` du moteur : une
# vulnérabilité par ligne ; code 1 si l'audit n'a pas abouti. Sous-shell : son `trap` retire le
# gel même quand le contrôle est interrompu (Ctrl-C, arrêt du verifier).
pip_audit_lock() (
  gel=$(mktemp)
  trap 'rm -f "$gel"' EXIT
  (cd backend && uv export --locked --extra dev --no-emit-project --format requirements-txt \
    --quiet --output-file "$gel") &&
    rapport=$(timeout 180 python -m pip_audit --strict --progress-spinner off --disable-pip \
      -r "$gel" -f json 2> /dev/null)
  python -I -c '
import json, sys

try:
    paquets = json.load(sys.stdin)["dependencies"]
except (ValueError, KeyError):
    sys.exit(1)
for paquet in paquets:
    nom, version = paquet["name"], paquet["version"]
    for avis in paquet.get("vulns", []):
        ident, correctif = avis["id"], ", ".join(avis.get("fix_versions", [])) or "aucun"
        print(f"{nom} {version} : {ident} (corrigé en {correctif})")
' <<< "${rapport:-}"
)

controles_projet() {
  # Cycles de vie des images de base (endoflife.date, réseau, sans Docker), à chaque exécution :
  # une fin de vie publiée depuis la veille est vue, une panne réseau signalée.
  if veut images; then
    controle --conseil "Monter l'image (ligne FROM ou image:) sur un cycle maintenu" \
      images-cycles "images : cycles de vie des images de base" cycles_images \
      -- backend/Dockerfile admin-frontend/Dockerfile docker-compose.yml .github/trivy/Dockerfile
  fi
  if veut backend || veut contrat; then
    # Le conseil vise la vraie installation : celle de main par le lien, ou celle du worktree.
    # Sans réseau, à chaque exécution : des tests joués sur un autre venv que le lock ne
    # prédisent pas la CI.
    local venv
    venv=$(dirname "$(readlink -f backend/.venv)")
    controle \
      --conseil "Rien n'est installé automatiquement : cd $venv && uv sync --locked --extra dev" \
      backend-venv "backend : venv différent de uv.lock" venv_ecart \
      -- backend/uv.lock backend/pyproject.toml @venv
  fi
  if veut backend; then
    controle --conseil "uv self update <la version de backend/Dockerfile>" \
      backend-uv "backend : uv du poste différent de la CI" uv_ecart -- backend/Dockerfile
  fi
  if veut contrat || veut frontend; then
    # Le conseil vise la vraie installation : celle de main par le lien, ou celle du worktree.
    local installe
    installe=$(dirname "$(readlink -f admin-frontend/node_modules)")
    controle --conseil "Réinstaller depuis le lockfile : cd $installe && npm ci" \
      frontend-node "frontend : node_modules en retard sur le lockfile" \
      "npm_retard admin-frontend" -- admin-frontend/package-lock.json @node
  fi
  if veut frontend; then
    controle --quotidien \
      --conseil "Dans un worktree : cd admin-frontend && npm audit fix --package-lock-only" \
      frontend-audit "frontend : npm audit --omit=dev (job audits)" npm_audit_prod \
      -- admin-frontend/package-lock.json
  fi
  if veut backend; then
    controle --quotidien --conseil "Dans un worktree : cd backend && uv lock --upgrade-package \
<paquet> (et la borne de pyproject.toml si le correctif la dépasse)." \
      backend-audit "backend : pip-audit (job audits)" pip_audit_lock \
      -- backend/uv.lock backend/pyproject.toml
  fi
}

etapes_projet() {
  if veut backend; then
    # La CI installe par `uv sync --locked` (et l'image par `uv export --locked`) : un lock en
    # retard sur pyproject.toml les fait échouer. Sans réseau.
    etape backend-lock "backend : uv.lock à jour" 'Resolved|needs to be updated|error' \
      'cd backend && uv lock --check --offline' -- backend/pyproject.toml backend/uv.lock
    etape backend-lint "backend : ruff" 'All checks passed|files? (would be|already|left)|error' \
      "cd backend && ruff check app tests seeds && ruff format --check app tests seeds" \
      -- backend/app backend/tests backend/seeds backend/pyproject.toml @venv
    etape --lourd backend-tests "backend : pytest" '[0-9]+ (passed|failed|error)' \
      "cd backend && python -m pytest -q -n $workers" -- backend @venv
  fi

  if veut contrat; then
    # Le fichier généré est commité : régénéré ici s'il est périmé, il rejoint le diff.
    etape --ecrit admin-frontend/src/types/openapi.gen.ts contrat "contrat : gen:api" \
      'openapi-typescript [0-9]|rror' \
      'cd admin-frontend && npm run -s gen:api' \
      -- backend/app backend/seeds backend/pyproject.toml admin-frontend/scripts \
      admin-frontend/src/types/openapi.gen.ts @venv @node
  fi

  if veut frontend; then
    etape frontend-lint "frontend : oxlint" '^Found|^ *x ' \
      'cd admin-frontend && npm run -s lint' -- admin-frontend @node
    etape frontend-tsc "frontend : tsc -b" 'error|^$' \
      'cd admin-frontend && npx --no-install tsc -b' -- admin-frontend @node
    etape --lourd frontend-tests "frontend : vitest" '^ +Tests ' \
      'cd admin-frontend && npm test' -- admin-frontend @node
    etape --lourd frontend-build "frontend : vite build" 'built in|error' \
      'cd admin-frontend && npx --no-install vite build' -- admin-frontend @node
  fi

  if veut images; then
    # Sans Docker : les runtimes des images sur ceux de la CI.
    etape images-versions "images : versions alignées sur la CI" 'python [0-9]|error' \
      'bash .github/scripts/versions-images.sh' \
      -- backend/Dockerfile backend/.python-version admin-frontend/Dockerfile \
      admin-frontend/.nvmrc admin-frontend/package.json .github/scripts/versions-images.sh
    # Build, scan et démarrage des images : plusieurs minutes, joués seulement par
    # `verifier.sh images` (`--sur-demande`) ; le test complet des images à jour est celui de la
    # CI, à chaque push et au passage planifié. Ce que lisent les deux contextes Docker
    # (.dockerignore compris) et les scripts. En cache par contenu : une faille publiée depuis le
    # dernier succès ne la relance pas (le passage planifié de la CI la voit).
    etape --lourd --sur-demande --si 'docker info' 'Docker indisponible' \
      images "images : build, scan Trivy, démarrage" '✔|✘' 'scripts/tester-images.sh' \
      -- backend/Dockerfile backend/.dockerignore backend/.python-version backend/pyproject.toml \
      backend/uv.lock backend/app backend/seeds backend/alembic backend/alembic.ini \
      backend/docker-entrypoint.sh admin-frontend .github/scripts/versions-images.sh \
      .github/scripts/scanner-images.sh .github/scripts/demarrer-api.sh \
      .github/scripts/sonder-admin.sh .github/trivy \
      scripts/tester-images.sh scripts/init-dev-etic-data.sh scripts/init_db_roles.sql \
      docker-compose.yml
  fi
}
# └─ fin du bloc PROJET ─────────────────────────────────────────────────────────────────

# ═══ Moteur commun (gabarit methode) ═════════════════════════════════════════════════════

racine=$(git rev-parse --show-toplevel) || exit 2
# Le premier worktree listé est toujours le checkout principal.
principal=$(git worktree list --porcelain | awk 'NR == 1 { print $2 }')

noms=()
for c in "${CIBLES[@]}"; do noms+=("${c%% *}"); done

force=0
corriger=0
cibles=()
for argument in "$@"; do
  case "$argument" in
    --force) force=1 ;;
    --corriger) corriger=1 ;;
    -h | --help)
      sed -n '2,/^set -uo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
      echo
      echo "Cibles de ce projet :"
      printf '  %s\n' "${CIBLES[@]}" "tout  toutes les cibles (défaut)"
      exit 0
      ;;
    *)
      if [[ "$argument" == tout || " ${noms[*]} " == *" $argument "* ]]; then
        cibles+=("$argument")
      else
        echo "Argument inconnu : $argument (voir --help)" >&2
        exit 2
      fi
      ;;
  esac
done

# Les correcteurs réécrivent des arborescences entières : sur le checkout principal, partagé
# entre sessions, ils toucheraient aussi le chantier des autres. Refus avant toute action.
if ((corriger)) && [[ "$racine" == "$principal" ]]; then
  echo "✘ --corriger réécrit des arborescences entières, y compris les fichiers d'autres" >&2
  echo "  sessions : réservé aux worktrees. Sur le checkout principal, corriger ses propres" >&2
  echo "  fichiers un par un." >&2
  exit 2
fi

((${#cibles[@]})) || cibles=(tout)
veut() { [[ " ${cibles[*]} " == *" $1 "* || " ${cibles[*]} " == *" tout "* ]]; }

cd "$racine" || exit 2
# Journaux et verrou du worktree ; cache des succès et verrou lourd : communs.
etat="$(git rev-parse --absolute-git-dir)/verifier"
commun="$(git rev-parse --path-format=absolute --git-common-dir)/verifier"
mkdir -p "$etat" "$commun/ok" "$commun/controles"

# Une seule vérification à la fois par worktree.
exec 9> "$etat/verrou"
if ! flock -n 9; then
  echo "… une autre vérification tourne dans ce worktree : attente de sa fin"
  flock 9
fi

# Partout : refuser le Node de Windows sous WSL. Dans un worktree : relier les dépendances
# installées de main, et refuser des dépendances déclarées différentes de celles de main (le
# script le dit sur la sortie d'erreur). Sous le verrou : le script peut installer une copie
# propre au worktree, deux à la fois la casseraient.
if [[ -x scripts/preparer-worktree.sh ]]; then
  scripts/preparer-worktree.sh --silencieux 9>&- || exit 2
fi

# Les succès de plus de deux semaines ne servent plus, ni les contrôles de plus de deux jours.
find "$commun/ok" -type f -mtime +14 -delete 2> /dev/null
find "$commun/controles" -type f -mtime +2 -delete 2> /dev/null

declare -a avertissements=()

# --- Aides ---------------------------------------------------------------------------------
# Pour les marqueurs et les contrôles du bloc PROJET.

# npm_versions <dossier> : chaque paquet de <dossier>/package-lock.json et sa version installée,
# lue dans son package.json (« absent » sinon). Pas node_modules/.package-lock.json : npm peut
# le laisser annoncer une version que node_modules n'a pas (constaté : vitest 5 annoncé, 4
# installé), et un cache fondé sur lui ne verrait pas une réinstallation.
# npm_retard <dossier> : les paquets dont la version installée n'est pas celle du lockfile,
# dépendances directes d'abord ; un optionnel absent n'est pas un écart (npm n'installe que
# ceux de la plateforme).
npm_versions() { _npm_installes "$1" versions; }
npm_retard() { _npm_installes "$1" retard; }
_npm_installes() {
  node -e '
const fs = require("fs"), path = require("path");
const [dossier, mode] = process.argv.slice(1);
// Pas de node_modules : aucune version (le marqueur vide arrête le script), un seul constat.
if (!fs.existsSync(path.join(dossier, "node_modules"))) {
  if (mode !== "versions") console.log("node_modules absent");
  process.exit(0);
}
const paquets = JSON.parse(fs.readFileSync(path.join(dossier, "package-lock.json"))).packages;
const racine = paquets[""] || {};
const directs = new Set(["dependencies", "devDependencies", "optionalDependencies"]
  .flatMap((cle) => Object.keys(racine[cle] || {})).map((nom) => "node_modules/" + nom));
const ecarts = [];
for (const [chemin, paquet] of Object.entries(paquets)) {
  if (!chemin || paquet.link) continue;
  let installe;
  try {
    installe = JSON.parse(fs.readFileSync(path.join(dossier, chemin, "package.json"))).version;
  } catch (erreur) {
    if (erreur.code !== "ENOENT") throw erreur;
    installe = "absent";
  }
  if (mode === "versions") console.log(chemin, installe);
  else if (installe !== paquet.version && !(installe === "absent" && paquet.optional))
    ecarts.push([directs.has(chemin) ? 0 : 1, chemin.replace(/^node_modules\//, ""),
      `${installe} → ${paquet.version}`]);
}
ecarts.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
for (const [, nom, versions] of ecarts) console.log(nom, versions);
' "$1" "$2"
}

# npm_audit <dossier> [niveau] : `npm audit --package-lock-only` du lockfile, un paquet
# vulnérable par ligne, au niveau donné (défaut high, celui de `--audit-level`) et au-dessus.
# Code 1 si l'audit n'a pas abouti (réseau) ; npm, lui, sort en 1 dès qu'il trouve.
npm_audit() {
  local rapport
  rapport=$(cd "$1" && timeout 60 npm audit --package-lock-only --json 2> /dev/null)
  node -e '
const niveaux = ["info", "low", "moderate", "high", "critical"];
const seuil = niveaux.indexOf(process.argv[1]);
let rapport;
try { rapport = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch { process.exit(1); }
if (rapport.error || !rapport.vulnerabilities) process.exit(1);
for (const [nom, avis] of Object.entries(rapport.vulnerabilities).sort())
  if (niveaux.indexOf(avis.severity) >= seuil)
    console.log(`${nom} ${avis.range} (${avis.severity})`);
' "${2:-high}" <<< "$rapport"
}

# pip_audit <python> : `pip-audit --strict` de l'environnement figé (`pip freeze
# --exclude-editable` : le paquet du projet, installé en éditable, n'est pas sur PyPI), une
# vulnérabilité par ligne ; pip-audit doit être installé dans cet environnement. Le gel est
# complet : `--no-deps --disable-pip` évite à pip-audit un venv temporaire et une résolution
# (0,4 s au lieu de 8). Code 1 si l'audit n'a pas abouti. Sous-shell : son `trap` retire le gel
# même quand le contrôle est interrompu (Ctrl-C, arrêt du verifier).
pip_audit() (
  rapport=
  gel=$(mktemp)
  trap 'rm -f "$gel"' EXIT
  "$1" -m pip freeze --exclude-editable > "$gel" 2> /dev/null &&
    rapport=$(timeout 180 "$1" -m pip_audit --strict --progress-spinner off --no-deps \
      --disable-pip -r "$gel" -f json 2> /dev/null)
  "$1" -I -c '
import json, sys

try:
    paquets = json.load(sys.stdin)["dependencies"]
except (ValueError, KeyError):
    sys.exit(1)
for paquet in paquets:
    nom, version = paquet["name"], paquet["version"]
    for avis in paquet.get("vulns", []):
        ident, correctif = avis["id"], ", ".join(avis.get("fix_versions", [])) or "aucun"
        print(f"{nom} {version} : {ident} (corrigé en {correctif})")
' <<< "${rapport:-}"
)

# cycles_images : `.github/scripts/cycles-images.sh` sans argument (brique images, sans Docker,
# réseau) ; ses lignes ✘ et ⚠ sont les constats, son code 2 (réseau, API) rend le contrôle
# impossible. Hors GitHub Actions, où il écrirait des annotations à la place.
cycles_images() {
  local sortie code=0
  sortie=$(GITHUB_ACTIONS= bash .github/scripts/cycles-images.sh) || code=$?
  ((code == 2)) && return 1
  sed -nE 's/^(✘|⚠) //p' <<< "$sortie"
}

# État des dépendances installées : évalué à la première étape ou au premier contrôle qui cite
# le marqueur, puis gardé ; un marqueur qu'aucune cible demandée ne cite ne coûte rien.
declare -A etat_marqueurs=()

# lus_valides <id> <lus…> : chaque marqueur cité existe et a rendu quelque chose.
lus_valides() {
  local id=$1 a
  shift
  for a in "$@"; do
    [[ "$a" == @* ]] || continue
    if [[ ! -v "MARQUEURS[$a]" ]]; then
      echo "✘ $id : marqueur $a absent de MARQUEURS" >&2
      exit 2
    fi
    [[ -v "etat_marqueurs[$a]" ]] ||
      etat_marqueurs[$a]=$(eval "${MARQUEURS[$a]}" 2> /dev/null 8>&- 9>&-)
    if [[ -z "${etat_marqueurs[$a]}" ]]; then
      echo "✘ $id : le marqueur $a ne rend rien (${MARQUEURS[$a]}) — dépendances installées ?" >&2
      exit 2
    fi
  done
}

# --- Empreinte -----------------------------------------------------------------------------
# empreinte <commande> <chemin ou marqueur…>
# Texte de la commande, liste triée des fichiers (suivis + non suivis non ignorés, hors
# node_modules) puis hash de leur contenu courant : une suppression, un ajout ou une
# modification change l'empreinte ; puis l'état des marqueurs cités.
empreinte() {
  local commande=$1 a f
  shift
  local -a chemins=() marqueurs=() fichiers=() presents=()
  for a in "$@"; do
    if [[ "$a" == @* ]]; then marqueurs+=("$a"); else chemins+=("$a"); fi
  done
  # node_modules filtré en sortie, pas par un pathspec `:(exclude)` : avec `-c -o`, git 2.43
  # rend une liste VIDE dès qu'un motif d'exclusion est donné — l'empreinte ne couvrirait
  # plus aucun fichier.
  if ((${#chemins[@]})); then
    mapfile -d '' fichiers < <(git ls-files -z -c -o --exclude-standard -- "${chemins[@]}" |
      grep -zEv '(^|/)node_modules(/|$)' | LC_ALL=C sort -zu)
  fi
  for f in "${fichiers[@]}"; do [[ -f "$f" ]] && presents+=("$f"); done
  {
    printf '%s\n' "$commande"
    printf '%s\n' "${fichiers[@]}"
    ((${#presents[@]})) && printf '%s\n' "${presents[@]}" | git hash-object --stdin-paths
    for a in "${marqueurs[@]}"; do printf '%s\n' "$a" "${etat_marqueurs[$a]}"; done
  } | sha256sum | cut -c1-16
}

# --- Exécution d'une étape ------------------------------------------------------------------
# Options : voir le bloc PROJET.
declare -i en_cache=0 executees=0 echecs=0
declare -a non_jouees=() # identifiants des étapes sautées faute de leur condition --si
etape() {
  local lourd=0 sur_demande=0 ecrit="" si="" raison="" id_large="" commande_large=""
  while [[ "$1" == --* ]]; do
    case "$1" in
      --lourd) lourd=1 && shift ;;
      --sur-demande) sur_demande=1 && shift ;;
      --ecrit) ecrit=$2 && shift 2 ;;
      --si) si=$2 raison=$3 && shift 3 ;;
      --couverte-par) id_large=$2 commande_large=$3 && shift 3 ;;
      *)
        echo "✘ etape : option inconnue $1" >&2
        exit 2
        ;;
    esac
  done
  local id=$1 libelle=$2 motif=$3 commande=$4 a
  if [[ "${5:-}" != -- ]]; then
    echo "✘ etape $id : « -- » attendu avant les chemins lus" >&2
    exit 2
  fi
  shift 5
  lus_valides "etape $id" "$@"
  if ((sur_demande)) && [[ " ${cibles[*]} " != *" ${id%%-*} "* ]]; then
    printf '– %-26s non demandée : scripts/verifier.sh %s\n' "$libelle" "${id%%-*}"
    return 0
  fi
  local avant succes large
  # Un succès par empreinte, conservé : revenir à un état déjà vérifié (retrait d'un essai,
  # bascule de branche, fusion) ne relance rien non plus.
  en_cache_pour() {
    avant=$(empreinte "$commande" "$@")
    succes="$commun/ok/$id.$avant"
    ((!force)) || return 1
    [[ -f "$succes" ]] && return 0
    [[ -n "$id_large" ]] || return 1
    large="$commun/ok/$id_large.$(empreinte "$commande_large" "$@")"
    [[ -f "$large" ]] && succes=$large
  }
  afficher_cache() {
    printf '✔ %-26s inchangé, vert à %s — %s\n' "$libelle" \
      "$(sed -n 1p "$succes")" "$(sed -n 2p "$succes")"
    en_cache+=1
  }
  if en_cache_pour "$@"; then
    afficher_cache
    return 0
  fi
  if [[ -n "$si" ]] && ! bash -c "$si" > /dev/null 2>&1 8>&- 9>&-; then
    printf '⚠ %-26s non jouée : %s\n' "$libelle" "$raison"
    avertissements+=("$libelle non jouée ($raison)")
    non_jouees+=("$id")
    return 0
  fi
  if ((lourd)); then
    exec 8> "$commun/verrou-lourd"
    if ! flock -n 8; then
      echo "… $libelle : une étape lourde tourne déjà (autre worktree ou session) —" \
        "attente du verrou commun"
      flock 8
      # L'autre vérification portait peut-être sur le même contenu.
      if en_cache_pour "$@"; then
        exec 8>&-
        afficher_cache
        return 0
      fi
    fi
  fi
  local debut=${EPOCHREALTIME%.*} journal="$etat/$id.log" code genere_avant=""
  [[ -z "$ecrit" ]] || genere_avant=$(empreinte "" "$ecrit")
  bash -c "$commande" > "$journal" 2>&1 8>&- 9>&-
  code=$?
  ((lourd)) && exec 8>&-
  executees+=1
  local duree=$((${EPOCHREALTIME%.*} - debut)) resume apres note="" regenere=0
  resume=$(grep -E -- "$motif" "$journal" | tail -1 |
    sed -E 's/\x1b\[[0-9;]*m//g; s/^[[:space:]=]+//; s/[[:space:]=]+$//')
  [[ -n "$resume" ]] || resume="ok"
  if ((code == 0)); then
    apres=$(empreinte "$commande" "$@")
    if [[ -n "$ecrit" && "$(empreinte "" "$ecrit")" != "$genere_avant" ]]; then
      # L'étape a régénéré ce qu'elle vérifie : c'est l'état qu'elle laisse qui est vert.
      regenere=1
      succes="$commun/ok/$id.$apres"
      note=" (fichiers régénérés : à inclure dans le diff)"
      avertissements+=("$libelle : fichiers régénérés, à commiter")
    fi
    # Un autre fichier lu, modifié pendant l'exécution (autre session, autre agent), rend le
    # résultat douteux : il n'est pas mis en cache.
    if ((regenere)) || [[ "$apres" == "$avant" ]]; then
      printf '%s\n%s\n' "$(date '+%d/%m %H:%M')" "$resume" > "$succes"
      printf '✔ %-26s %3ss — %s%s\n' "$libelle" "$duree" "$resume" "$note"
    else
      printf '✔ %-26s %3ss — %s (fichiers modifiés pendant l’étape : non mis en cache)\n' \
        "$libelle" "$duree" "$resume"
    fi
  else
    echecs+=1
    printf '✘ %-26s %3ss — journal complet : %s\n' "$libelle" "$duree" "$journal"
    tail -n 30 "$journal" | sed -E 's/\x1b\[[0-9;]*m//g; s/^/    /'
  fi
}

# --- Contrôles ------------------------------------------------------------------------------
# Options : voir le bloc PROJET. Tous tournent en arrière-plan pendant les étapes ; leurs
# constats sont affichés après elles, dans l'ordre de déclaration.
# Un contrôle déclaré par élément : identifiant, libellé, conseil, sortie, pid, quotidien,
# séparés par \x1f (aucun champ ne contient de saut de ligne).
declare -a controles=()
controle() {
  local quotidien=0 conseil=""
  while [[ "$1" == --* ]]; do
    case "$1" in
      --quotidien) quotidien=1 && shift ;;
      --conseil) conseil=$2 && shift 2 ;;
      *)
        echo "✘ controle : option inconnue $1" >&2
        exit 2
        ;;
    esac
  done
  local id=$1 libelle=$2 commande=$3 sortie pid=""
  if [[ "${4:-}" != -- ]]; then
    echo "✘ controle $id : « -- » attendu avant les chemins lus" >&2
    exit 2
  fi
  shift 4
  lus_valides "controle $id" "$@"
  [[ " ${CONTROLES_EXCLUS[*]-} " == *" $id "* ]] && return 0
  if ((quotidien)); then
    sortie="$commun/controles/$id.$(date +%F).$(empreinte "$commande" "$@")"
  else
    sortie="$etat/controle-$id"
    rm -f "$sortie"
  fi
  # Un contrôle quotidien est rejoué faute de résultat du jour et d'échec de moins d'une heure :
  # retenu pour la journée, un échec réseau masquerait un avis publié dans l'après-midi.
  if ((!quotidien || force)) ||
    [[ ! -f "$sortie" && -z $(find "$sortie.echec" -mmin -60 2> /dev/null) ]]; then
    # --force : un échec ne doit pas laisser afficher le résultat d'avant comme s'il était neuf.
    ((force)) && rm -f "$sortie"
    (
      # Un autre lancement (autre worktree, autre agent) fait peut-être le même contrôle :
      # l'attendre, puis reprendre son résultat plutôt que refaire l'audit.
      flock 7
      ((quotidien && !force)) && [[ -f "$sortie" ]] && exit 0
      if eval "$commande" > "$sortie.$BASHPID" 2> "$etat/$id.log"; then
        mv "$sortie.$BASHPID" "$sortie"
      else
        rm -f "$sortie.$BASHPID"
        ((quotidien)) && touch "$sortie.echec"
      fi
    ) 7> "$sortie.lock" 8>&- 9>&- &
    pid=$!
  fi
  local s=$'\x1f'
  controles+=("$id$s$libelle$s$conseil$s$sortie$s$pid$s$quotidien")
}

constats_controles() {
  local c id libelle conseil sortie pid quotidien nombre
  for c in "${controles[@]}"; do
    IFS=$'\x1f' read -r id libelle conseil sortie pid quotidien <<< "$c"
    if [[ -n "$pid" ]]; then
      if ((quotidien)) && kill -0 "$pid" 2> /dev/null; then
        echo "… $libelle : contrôle quotidien en cours (réseau)"
      fi
      wait "$pid"
    fi
    if [[ ! -f "$sortie" ]]; then
      # Un contrôle quotidien échoue faute de réseau : silencieux. Les autres ne doivent pas
      # échouer, et un contrôle muet passerait pour un contrôle sans constat.
      ((quotidien)) && continue
      echo "⚠ $libelle : contrôle impossible — journal : $etat/$id.log"
      avertissements+=("$libelle : contrôle impossible")
      continue
    fi
    [[ -s "$sortie" ]] || continue
    nombre=$(wc -l < "$sortie")
    echo "⚠ $libelle : $nombre constat(s)"
    head -8 "$sortie" | sed 's/^/    /'
    ((nombre > 8)) && echo "    … et $((nombre - 8)) autre(s) : $sortie"
    [[ -z "$conseil" ]] || echo "  $conseil"
    avertissements+=("$libelle : $nombre constat(s)")
  done
}

# --- Contrôles du moteur ----------------------------------------------------------------------
# Dependabot et déploiement (voir l'en-tête) : ce que la CI ne voit pas, et qui laisse la prod
# sur une version vulnérable ou différente de celle testée — un manifeste que Dependabot ne
# surveille pas, un report oublié, une image reconstruite sur un cache. Lecture ligne à ligne
# en python3 standard (PyYAML n'est pas toujours là) : les formes courantes de dependabot.yml
# et de compose, pas tout YAML (ancres, `extends` ignorés).

# fichiers_depot <regex> : fichiers présents, suivis ou non suivis non ignorés, hors
# node_modules (un fichier suivi supprimé n'est plus à lire).
fichiers_depot() {
  local f
  git ls-files -c -o --exclude-standard | grep -Ev '(^|/)node_modules/' |
    grep -E "$1" | LC_ALL=C sort -u | while IFS= read -r f; do
    [[ -f "$f" ]] && printf '%s\n' "$f"
  done
}
MOTIF_DEPENDABOT='^\.github/dependabot\.ya?ml$'
MOTIF_MANIFESTES='(^|/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml'
MOTIF_MANIFESTES+='|uv\.lock|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Pipfile\.lock'
MOTIF_MANIFESTES+='|Dockerfile[^/]*|[^/]+\.[Dd]ockerfile|(docker-)?compose[^/]*\.ya?ml)$'
MOTIF_MANIFESTES+='|^\.github/workflows/[^/]+\.ya?ml$|^\.github/actions/.+/action\.ya?ml$'
# Compose de la racine seulement : celui que le serveur déploie (la couverture Dependabot, elle,
# lit tous les compose qui ont un `image:`).
MOTIF_COMPOSE='^(docker-)?compose\.ya?ml$'

# dependabot_couverture | dependabot_echeances | compose_sans_cache : un constat par ligne. Ils
# lisent les listes `config`, `manifestes`, `composes` de controles_moteur, qui les déclare.
dependabot_couverture() {
  python3 -I -c "$PY_DEPLOIEMENT" couverture "${config[0]-}" "${manifestes[@]}"
}
dependabot_echeances() {
  python3 -I -c "$PY_DEPLOIEMENT" echeances "${config[0]}"
}
compose_sans_cache() {
  python3 -I -c "$PY_DEPLOIEMENT" compose "${composes[@]}"
}

read -r -d '' PY_DEPLOIEMENT << 'PY'
import datetime, os, re, sys

mode, fichiers = sys.argv[1], sys.argv[2:]


def lire(chemin):
    with open(chemin, encoding="utf-8") as f:
        return f.read().splitlines()


def sans_commentaire(ligne):
    guillemet = None
    for i, c in enumerate(ligne):
        if guillemet:
            guillemet = None if c == guillemet else guillemet
        elif c in "'\"":
            guillemet = c
        elif c == "#" and (i == 0 or ligne[i - 1] in " \t"):
            return ligne[:i].rstrip()
    return ligne.rstrip()


def scalaire(valeur):
    return valeur.strip().strip("'\"").strip()


def flux(valeur):  # `[a, "b"]` -> ["a", "b"]
    return [scalaire(v) for v in valeur.strip()[1:-1].split(",") if v.strip()]


def retrait(ligne):
    return len(ligne) - len(ligne.lstrip(" "))


def cle_valeur(texte):
    m = re.match(r"""(["']?)([\w.-]+)\1\s*:(?:\s+(.*))?$""", texte)
    return (m.group(2), (m.group(3) or "").strip()) if m else (None, None)


def entrees_dependabot(lignes):
    """Entrées de `updates` : écosystème, répertoires, ignores (nom, n° de ligne)."""
    entrees, dans_updates = [], False
    retrait_entree = None
    for n, brute in enumerate(lignes):
        ligne = sans_commentaire(brute)
        if not ligne.strip():
            continue
        r, texte = retrait(ligne), ligne.strip()
        # Les éléments de `updates` peuvent être au retrait 0 (`updates:` puis `- …`).
        if r == 0 and not (dans_updates and texte.startswith("-")):
            dans_updates = cle_valeur(texte)[0] == "updates"
            continue
        if not dans_updates:
            continue
        if retrait_entree is None and texte.startswith("-"):
            retrait_entree = r
        if r == retrait_entree and texte.startswith("-"):
            entree = {"eco": None, "reps": [], "ignores": [], "ligne": n + 1}
            entrees.append(entree)
            reste = texte[1:].lstrip()
            if not reste:
                continue
            r, texte = r + len(texte) - len(reste), reste
            entree["retrait"] = r
        if not entrees:
            continue
        entree = entrees[-1]
        entree.setdefault("retrait", r)
        if r == entree["retrait"] and not texte.startswith("-"):
            cle, valeur = cle_valeur(texte)
            entree["cle"], entree["sous"] = cle, None
            if cle == "package-ecosystem":
                entree["eco"] = scalaire(valeur)
            elif cle == "directory":
                entree["reps"].append(scalaire(valeur))
            elif cle == "directories" and valeur.startswith("["):
                entree["reps"] += flux(valeur)
            continue
        cle = entree.get("cle")
        if cle == "directories" and texte.startswith("-"):
            entree["reps"].append(scalaire(texte[1:]))
        elif cle == "ignore":
            if texte.startswith("-") and entree["sous"] in (None, r):
                entree["sous"] = r
                entree["ignores"].append([None, n])
                texte = texte[1:].lstrip()
            nom, valeur = cle_valeur(texte)
            if nom == "dependency-name" and entree["ignores"]:
                entree["ignores"][-1][0] = scalaire(valeur)
    return entrees


def repertoire(chemin):  # forme de Dependabot : `/`, `/backend`
    return "/" + chemin.strip().strip("/")


def couvre(motif, rep):
    motif = repertoire(motif)
    regex = re.escape(motif).replace(r"\*\*", ".*").replace(r"\*", "[^/]*")
    return re.fullmatch(regex.replace(r"\?", "[^/]"), rep) is not None


def ecosystemes(chemin):
    nom, rep = os.path.basename(chemin), repertoire(os.path.dirname(chemin))
    if chemin.startswith(".github/workflows/"):
        return ("github-actions",), ("/", "/.github/workflows")
    if chemin.startswith(".github/actions/"):
        return ("github-actions",), (rep,)
    if nom in ("package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"):
        return ("npm",), (rep,)
    if nom == "uv.lock":
        return ("uv",), (rep,)
    if nom == "pyproject.toml" and os.path.exists(os.path.join(os.path.dirname(chemin), "uv.lock")):
        return None  # couvert par l'entrée uv de son uv.lock
    if nom in ("poetry.lock", "Pipfile.lock"):  # lus par l'écosystème pip seulement
        return ("pip",), (rep,)
    if re.fullmatch(r"requirements.*\.txt|pyproject\.toml", nom):
        return ("pip", "uv"), (rep,)
    if nom.endswith(".dockerignore"):
        return None
    if re.fullmatch(r"Dockerfile.*|.+\.[Dd]ockerfile", nom):
        return ("docker",), (rep,)
    if re.fullmatch(r"(docker-)?compose.*\.ya?ml", nom):
        # Sans `image:`, rien à mettre à jour (services tous construits).
        if not any(re.match(r"\s+image\s*:", sans_commentaire(l)) for l in lire(chemin)):
            return None
        return ("docker-compose",), (rep,)
    return None


def couverture(config, manifestes):
    entrees = entrees_dependabot(lire(config)) if config else []
    if not config and manifestes:
        print(".github/dependabot.yml absent : aucun manifeste n'est surveillé")
    manquants = {}
    for chemin in manifestes:
        attendu = ecosystemes(chemin)
        if attendu is None:
            continue
        ecos, reps = attendu
        if any(e["eco"] in ecos and any(couvre(m, r) for m in e["reps"] for r in reps)
               for e in entrees):
            continue
        manquants.setdefault((ecos, reps[0]), []).append(chemin)
    for (ecos, rep), chemins in manquants.items():
        eco = " (ou ".join(ecos) + (")" if len(ecos) > 1 else "")
        print(f"{', '.join(chemins)} : pas d'entrée — package-ecosystem: {eco}, "
              f"directory: {rep}")


ECHEANCE = re.compile(r"#\s*échéance\s*:\s*(\d{4}-\d{2}-\d{2})\s+—\s+(\S.*)$")


def echeances(config):
    if not config:
        return
    lignes = lire(config)
    aujourdhui = datetime.date.today()
    for entree in entrees_dependabot(lignes):
        ou = f"{entree['eco']} {', '.join(entree['reps'])}"
        for nom, n in entree["ignores"]:
            nom = nom or "(sans dependency-name)"
            commentaires = []
            i = n - 1
            while i >= 0 and lignes[i].strip().startswith("#"):
                commentaires.append(lignes[i].strip())
                i -= 1
            trouvees = [m for m in map(ECHEANCE.match, commentaires) if m]
            if not trouvees:
                approche = any(re.match(r"#\s*[ée]ch[ée]ance", c, re.I) for c in commentaires)
                defaut = "mal formée" if approche else "absente"
                print(f"{nom} ({ou}, ligne {n + 1}) : échéance {defaut} — ajouter juste "
                      f"au-dessus « # échéance : AAAA-MM-JJ — <condition de levée> »")
                continue
            date, condition = trouvees[0].groups()
            try:
                jour = datetime.date.fromisoformat(date)
            except ValueError:
                print(f"{nom} ({ou}, ligne {n + 1}) : échéance illisible ({date})")
                continue
            if jour < aujourdhui:
                print(f"{nom} ({ou}, ligne {n + 1}) : échéance dépassée ({date}) — à lever "
                      f"ou à reporter : {condition}")


def compose(chemins):
    for chemin in chemins:
        services, dans_services, retrait_service = [], False, None
        for brute in lire(chemin):
            ligne = sans_commentaire(brute)
            if not ligne.strip():
                continue
            r, texte = retrait(ligne), ligne.strip()
            if r == 0:
                dans_services = cle_valeur(texte)[0] == "services"
                continue
            if not dans_services:
                continue
            retrait_service = r if retrait_service is None else retrait_service
            cle, valeur = cle_valeur(texte)
            if r == retrait_service:
                services.append({"nom": cle, "retrait": None, "build": None, "dans": False,
                                 "enfant": None})
                continue
            s = services[-1] if services else None
            if s is None or r < retrait_service:
                continue
            s["retrait"] = s["retrait"] or r
            if r == s["retrait"]:
                s["dans"], s["enfant"] = cle == "build", None
                if s["dans"]:
                    s["build"] = {"forme": valeur}
                    if valeur.startswith("{"):
                        for c, v in re.findall(r"([\w.-]+)\s*:\s*([^,}]+)", valeur):
                            s["build"][c] = scalaire(v)
            elif s["dans"]:
                # Clés directes de build: seulement (retrait de son premier enfant), pas un
                # `no_cache` dans `args:` ou `labels:`.
                s["enfant"] = s["enfant"] or r
                if r == s["enfant"] and cle in ("pull", "no_cache"):
                    s["build"][cle] = scalaire(valeur)
        for s in services:
            build = s["build"]
            if build is None:
                continue
            if build["forme"] and not build["forme"].startswith("{"):
                print(f"{s['nom']} ({chemin}) : build en forme courte ({build['forme']}) — "
                      f"forme longue avec context, pull: true et no_cache: true")
                continue
            manque = [c for c in ("pull", "no_cache") if build.get(c, "").lower() != "true"]
            if manque:
                print(f"{s['nom']} ({chemin}) : build sans "
                      + " ni ".join(f"{c}: true" for c in manque))


if mode == "couverture":
    couverture(fichiers[0], fichiers[1:])
elif mode == "echeances":
    echeances(fichiers[0])
else:
    compose(fichiers)
PY

# Déclarés pour une vérification complète, si le dépôt a les fichiers lus (CONTROLES_EXCLUS les
# écarte dans `controle`, comme tout contrôle).
controles_moteur() {
  veut tout || return 0
  local tous
  local -a config manifestes composes
  tous=$(fichiers_depot "$MOTIF_DEPENDABOT|$MOTIF_MANIFESTES|$MOTIF_COMPOSE")
  mapfile -t config < <(grep -E "$MOTIF_DEPENDABOT" <<< "$tous" | head -1)
  mapfile -t manifestes < <(grep -E "$MOTIF_MANIFESTES" <<< "$tous")
  mapfile -t composes < <(grep -E "$MOTIF_COMPOSE" <<< "$tous")
  if ((${#config[@]} + ${#manifestes[@]})); then
    controle --conseil "Ajouter l'entrée à .github/dependabot.yml (ou le répertoire aux \
directories d'une entrée du même écosystème)." \
      dependabot-couverture "dependabot : manifestes non surveillés" dependabot_couverture \
      -- "${config[@]}" "${manifestes[@]}"
  fi
  if ((${#config[@]})) && grep -q 'dependency-name' "${config[@]}"; then
    controle --conseil "Lever l'ignore, ou le reporter avec une nouvelle échéance, dans un \
commit relu (/methode:dependabot)." \
      dependabot-echeances "dependabot : échéances des ignores" dependabot_echeances \
      -- "${config[@]}"
  fi
  if ((${#composes[@]})) && grep -qE '^[[:space:]]+build[[:space:]]*:' "${composes[@]}"; then
    controle --conseil "Dans le bloc build de chaque service : pull: true et no_cache: true." \
      deploiement-sans-cache "déploiement : image construite sur cache" compose_sans_cache \
      -- "${composes[@]}"
  fi
}

# --- Exécution ------------------------------------------------------------------------------
# Un bloc PROJET d'avant les contrôles : aucun contrôle.
declare -F controles_projet > /dev/null || controles_projet() { :; }
((corriger)) && corriger_projet
controles_projet
controles_moteur
etapes_projet
constats_controles

# --- Bilan ------------------------------------------------------------------------------
total=$((en_cache + executees))
if ((echecs)); then
  echo "✘ $echecs étape(s) en échec sur $total ($en_cache en cache)"
  exit 1
fi
if ((${#avertissements[@]})); then
  liste=$(printf '%s ; ' "${avertissements[@]}")
  echo "⚠ Vert, mais : ${liste% ; } — $total étape(s), dont $en_cache en cache"
  # Une étape sautée d'une cible demandée explicitement (un agent qui a écrit une migration)
  # n'est pas un succès : le code de sortie le dit à qui ne lit que lui.
  for id in "${non_jouees[@]}"; do
    [[ " ${cibles[*]} " == *" ${id%%-*} "* ]] && exit 3
  done
  exit 0
fi
echo "✔ Tout est vert : $total étape(s), dont $en_cache en cache"

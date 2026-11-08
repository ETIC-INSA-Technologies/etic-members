#!/usr/bin/env bash
# =============================================================================
# Prépare un worktree git pour les tests et les vérifications.
# =============================================================================
# Gabarit du plugin `methode` (dépôt claude-outils). Seul le bloc PROJET est propre à ce dépôt.
#
# Un worktree ne contient que les fichiers suivis : ni venv, ni `node_modules`. Plutôt que de
# tout réinstaller (plusieurs minutes et des centaines de Mo par worktree), ce script les relie
# par lien symbolique à ceux du checkout principal. Sans effet dans le checkout principal ;
# idempotent ailleurs.
#
# Un lien partage les dépendances avec main : on n'installe jamais rien à travers lui (un
# `pip install` ou un `npm install` dans le worktree écrirait dans les dépendances de main).
# À chaque exécution, les déclarations de dépendances du worktree sont comparées à celles de
# main. Une déclaration différente dont le bloc PROJET donne la commande d'installation
# (`npm ci` pour un package-lock.json, quelques secondes) : le lien est retiré et une copie
# propre au worktree est installée. Toute autre divergence rend la vérification impossible avec
# les dépendances partagées : le script échoue.
# `scripts/verifier.sh` l'appelle à chaque démarrage.
#
# Code de sortie : 0 si tout est relié ou installé et conforme, 1 sinon.
# Usage : scripts/preparer-worktree.sh [--silencieux]
set -euo pipefail

# ┌─ PROJET ───────────────────────────────────────────────────────────────────────────────
# Répertoire relié (relatif à la racine) → fichier de déclaration dont une divergence avec
# main interdit le partage.
declare -A DEPENDANCES=(
  ["backend/.venv"]="backend/uv.lock"
  ["admin-frontend/node_modules"]="admin-frontend/package-lock.json"
)
# Répertoire relié → commande qui l'installe depuis son fichier de déclaration, lancée dans son
# dossier parent. Une déclaration différente de main (mise à jour, correctif d'audit) : le lien
# est retiré et la commande installe une copie propre au worktree. Sans commande, la divergence
# fait échouer. Une commande lente n'a pas sa place ici : le venv s'installe en quelques secondes
# depuis le cache de uv.
declare -A INSTALLATION=(
  ["backend/.venv"]="uv sync --locked --extra dev --quiet"
  ["admin-frontend/node_modules"]="npm ci --no-audit --no-fund"
)
# └─ fin du bloc PROJET ─────────────────────────────────────────────────────────────────

silencieux=0
[[ "${1:-}" == "--silencieux" ]] && silencieux=1
dire() { ((silencieux)) || echo "$@"; }

racine=$(git rev-parse --show-toplevel)
# Le premier worktree listé est toujours le checkout principal.
principal=$(git worktree list --porcelain | awk 'NR == 1 { print $2 }')

# Sous WSL, le PATH se termine par celui de Windows : sans Node Linux actif (alias `default` de
# nvm vers une version non installée, nvm non chargé), `npm` et `npx` sont ceux de Windows. Ils
# tournent, mais installent des `node_modules` inutilisables sous Linux (binaires `.cmd`, sans
# bit d'exécution). Refus avant tout lien ou installation, checkout principal compris
# (`verifier.sh` passe par ici), si le dépôt suit un package.json.
if grep -qi microsoft /proc/sys/kernel/osrelease 2> /dev/null &&
  git -C "$racine" ls-files -- '*package.json' | grep -q .; then
  node_linux=1
  for outil in node npm npx; do
    chemin=$(command -v "$outil" || true)
    if [[ -z "$chemin" || "$chemin" == /mnt/* ]]; then
      echo "✘ $outil : ${chemin:-absent du PATH}${chemin:+ (Windows)}" >&2
      node_linux=0
    fi
  done
  if ((!node_linux)); then
    echo "  Un Node Linux est requis. Avec nvm : \`nvm alias default <version installée>\`" >&2
    echo "  (\`nvm ls\` les liste ; \`N/A\` = aucune), puis rouvrir la session." >&2
    exit 1
  fi
fi

if [[ "$racine" == "$principal" ]]; then
  dire "Checkout principal : rien à préparer."
  exit 0
fi

# Ce qui, dans un fichier de déclaration, détermine ce qui est installé. Pour pyproject.toml,
# seule la table `[project]` (dépendances, extras, version de Python) compte : une règle ruff
# ou pytest modifiée dans le worktree ne change pas le venv. Sans Python 3.11 (tomllib), le
# fichier entier.
declarations() {
  local fichier=$1
  if [[ "$fichier" == *pyproject.toml ]] && python3 -I -c 'import tomllib' 2> /dev/null; then
    python3 -I - "$fichier" << 'EOF'
import json, sys, tomllib

projet = tomllib.load(open(sys.argv[1], "rb")).get("project", {})
cles = ("requires-python", "dependencies", "optional-dependencies")
print(json.dumps({cle: projet.get(cle) for cle in cles}, sort_keys=True))
EOF
  else
    cat "$fichier"
  fi
}

# memes_declarations <fichier de déclaration> : le worktree déclare ce que main déclare.
# Fichiers identiques d'abord : rien à analyser (le cas courant).
memes_declarations() {
  cmp -s "$racine/$1" "$principal/$1" ||
    cmp -s <(declarations "$racine/$1") <(declarations "$principal/$1")
}

# Un bloc PROJET d'avant INSTALLATION : aucune installation déclarée.
declare -p INSTALLATION > /dev/null 2>&1 || declare -A INSTALLATION=()

code=0
for chemin in "${!DEPENDANCES[@]}"; do
  cible="$racine/$chemin"
  source="$principal/$chemin"
  verrou="${DEPENDANCES[$chemin]}"
  if [[ -L "$cible" && ! -e "$cible" ]]; then
    echo "✘ $chemin : lien cassé (cible absente : $(readlink "$cible"))" >&2
    code=1
    continue
  elif [[ -e "$cible" ]]; then
    dire "✔ $chemin déjà présent"
  elif [[ -d "$source" ]]; then
    if ! ln -s "$source" "$cible"; then
      echo "✘ $chemin : lien vers $source impossible à créer" >&2
      code=1
      continue
    fi
    dire "✔ $chemin → lien vers le checkout principal"
  else
    echo "✘ $chemin absent du checkout principal : à installer d'abord dans $principal" >&2
    code=1
    continue
  fi
  # Copie propre au worktree installée par ce script (sa marque garde le hash de la déclaration
  # installée) : réinstallée quand la déclaration change encore, rendue au lien de main quand
  # elle y revient. Une installation locale faite à la main (sans marque) a le droit de différer
  # de main : laissée telle quelle. Les messages d'action s'affichent même en --silencieux.
  marque="$cible/.preparer-worktree"
  if [[ ! -L "$cible" ]]; then
    [[ -f "$marque" ]] || continue
    if memes_declarations "$verrou"; then
      rm -rf "$cible"
      ln -s "$source" "$cible"
      echo "… $verrou revenu à celui de main : $chemin relié de nouveau au checkout principal"
      continue
    fi
    [[ "$(cat "$marque")" == "$(git hash-object "$racine/$verrou")" ]] && continue
  elif memes_declarations "$verrou"; then
    continue
  fi
  installation=${INSTALLATION[$chemin]:-}
  if [[ -n "$installation" ]]; then
    echo "… $verrou différent de main : $chemin propre au worktree ($installation)"
    # Le lien d'abord (unlink ne suit jamais sa cible : celle de main reste intacte), ou la copie
    # périmée.
    if [[ -L "$cible" ]]; then unlink "$cible"; else rm -rf "$cible"; fi
    if journal=$(cd "$(dirname "$cible")" && bash -c "$installation" 2>&1); then
      git hash-object "$racine/$verrou" > "$marque"
      echo "✔ $chemin installé dans le worktree"
    else
      # Une installation partielle passerait ensuite pour « déjà présente ».
      rm -rf "$cible"
      echo "✘ $chemin : installation en échec" >&2
      tail -n 15 <<< "$journal" | sed 's/^/    /' >&2
      code=1
    fi
  else
    echo "✘ $verrou : dépendances différentes de main." >&2
    echo "  Impossible de vérifier avec $chemin partagé (lien vers main) ;" >&2
    echo "  ne rien installer dans le worktree : demander à l'utilisateur." >&2
    code=1
  fi
done
exit "$code"

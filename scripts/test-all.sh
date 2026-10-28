#!/usr/bin/env bash
# Rejoue en local EXACTEMENT les contrôles de la CI (.github/workflows/ci.yml), job par job.
# Un contrôle ajouté ou modifié dans la CI doit l'être ici aussi : c'est ce qui garantit
# qu'un vert local est un vert en CI.
#
# Usage :
#   scripts/test-all.sh              # tous les jobs (sans Docker : code 3, images non rejouées)
#   scripts/test-all.sh backend      # uv.lock à jour + ruff check + format --check + pytest
#   scripts/test-all.sh frontend     # oxlint + contrat d'API + tsc + vitest + build
#   scripts/test-all.sh audits       # pip-audit (export du lock) + npm audit (prod)
#   scripts/test-all.sh images       # scripts/tester-images.sh (Docker)
#
# Prérequis : uv, et le venv backend/.venv du lock (cd backend && uv sync --locked --extra dev)
# et Node natif Linux via nvm, dans la majeure de admin-frontend/.nvmrc (nvm install <majeure>).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-all}"

# Charge le Node natif Linux (nvm) — évite le node.exe Windows lent sur un FS Linux — dans la
# version de la CI (setup-node lit le même .nvmrc).
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
fi

# Le venv du lock, utilisé aussi par gen:api (via `python3`), comme dans la CI.
[ -x "$ROOT/backend/.venv/bin/python" ] ||
  { echo "backend/.venv absent : cd backend && uv sync --locked --extra dev" >&2; exit 2; }
export PATH="$ROOT/backend/.venv/bin:$PATH"

run_backend() {
  cd "$ROOT/backend"
  # La CI installe par `uv sync --locked` : un lock en retard sur pyproject.toml la fait échouer.
  echo "=== BACKEND : uv.lock à jour ===";      uv lock --check --offline
  echo "=== BACKEND : ruff check ===";          ruff check app tests seeds
  echo "=== BACKEND : ruff format --check ==="; ruff format --check app tests seeds
  echo "=== BACKEND : pytest ===";              python -m pytest -q
}

node_ci() {
  local version
  version=$(< "$ROOT/admin-frontend/.nvmrc")
  nvm use --silent "$version" >/dev/null ||
    { echo "Node $version absent du poste : nvm install $version" >&2; exit 2; }
}

run_frontend() {
  node_ci
  cd "$ROOT/admin-frontend"
  echo "=== FRONTEND : oxlint ===";            npm run lint
  echo "=== FRONTEND : contrat d'API ==="
  npm run gen:api >/dev/null
  if ! git diff --exit-code -- src/types/openapi.gen.ts; then
    echo "openapi.gen.ts a changé : committez le fichier régénéré." >&2
    exit 1
  fi
  echo "=== FRONTEND : tsc ===";               npx tsc -b
  echo "=== FRONTEND : vitest ===";            npm test
  echo "=== FRONTEND : vite build ===";        npx vite build --logLevel warn
}

# Mêmes options que la CI (voir le commentaire du job audits) : rien n'est écarté. Les deux
# audits sont joués même si le premier échoue, comme les deux étapes du job.
run_audits() {
  local echec=0
  echo "=== AUDITS : pip-audit (uv.lock) ==="
  (
    cd "$ROOT/backend"
    gel=$(mktemp)
    trap 'rm -f "$gel"' EXIT
    uv export --locked --extra dev --no-emit-project --format requirements-txt --quiet \
      --output-file "$gel"
    python -m pip_audit --strict --progress-spinner off --disable-pip --requirement "$gel"
  ) || echec=1
  echo "=== AUDITS : npm audit (prod) ==="
  (
    node_ci
    cd "$ROOT/admin-frontend"
    npm audit --omit=dev --audit-level=high --package-lock-only
  ) || echec=1
  return "$echec"
}

run_images() {
  echo "=== IMAGES ==="; "$ROOT/scripts/tester-images.sh"
  # Comme l'étape « Cycles de vie des images » : endoflife.date injoignable (code 2) avertit.
  echo "=== IMAGES : cycles de vie ==="
  cd "$ROOT"
  local code=0
  bash .github/scripts/cycles-images.sh || code=$?
  if ((code == 2)); then
    echo "⚠ cycles de vie non vérifiés : endoflife.date injoignable" >&2
    code=0
  fi
  return "$code"
}

case "$TARGET" in
  backend)  ( run_backend ) ;;
  frontend) ( run_frontend ) ;;
  audits)   ( run_audits ) ;;
  images)   ( run_images ) ;;
  all)
    ( run_backend ); ( run_frontend ); ( run_audits )
    if ! docker info >/dev/null 2>&1; then
      # Pas de vert sans les images : code 3, comme une étape non jouée de verifier.sh.
      echo "⚠ Docker ne répond pas : job images non rejoué (scripts/test-all.sh images)." >&2
      exit 3
    fi
    ( run_images )
    ;;
  *) echo "Cible inconnue : $TARGET (attendu : all | backend | frontend | audits | images)" >&2
     exit 2 ;;
esac

echo
echo "✅ Toutes les vérifications sont passées."

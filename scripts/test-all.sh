#!/usr/bin/env bash
# Rejoue en local EXACTEMENT les contrôles de la CI (.github/workflows/ci.yml), job par job.
# Un contrôle ajouté ou modifié dans la CI doit l'être ici aussi : c'est ce qui garantit
# qu'un vert local est un vert en CI.
#
# Usage :
#   scripts/test-all.sh              # les deux jobs
#   scripts/test-all.sh backend      # uv.lock à jour + ruff check + format --check + pytest
#                                    # + pip-audit (export du lock)
#   scripts/test-all.sh frontend     # versions des images + oxlint + contrat d'API + tsc + vitest
#                                    # + build + npm audit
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
  # Mêmes options que la CI (voir le commentaire de l'étape pip-audit) : rien n'est écarté.
  echo "=== BACKEND : pip-audit ==="
  local gel code=0
  gel=$(mktemp)
  uv export --locked --extra dev --no-emit-project --format requirements-txt --quiet \
    --output-file "$gel" &&
    python -m pip_audit --strict --progress-spinner off --disable-pip --requirement "$gel" ||
    code=$?
  rm -f "$gel"
  return "$code"
}

run_frontend() {
  local node_ci
  node_ci=$(< "$ROOT/admin-frontend/.nvmrc")
  nvm use --silent "$node_ci" >/dev/null ||
    { echo "Node $node_ci absent du poste : nvm install $node_ci" >&2; exit 2; }
  cd "$ROOT"
  echo "=== FRONTEND : versions des images ==="; bash .github/scripts/versions-images.sh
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
  echo "=== FRONTEND : npm audit (prod) ===";  npm audit --omit=dev --audit-level=high
}

case "$TARGET" in
  backend)  ( run_backend ) ;;
  frontend) ( run_frontend ) ;;
  all)      ( run_backend ); ( run_frontend ) ;;
  *) echo "Cible inconnue : $TARGET (attendu : all | backend | frontend)" >&2; exit 2 ;;
esac

echo
echo "✅ Toutes les vérifications sont passées."

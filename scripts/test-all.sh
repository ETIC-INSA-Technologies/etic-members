#!/usr/bin/env bash
# Lance toute la vérification du projet : tests + lint backend et frontend.
#
# Usage :
#   scripts/test-all.sh            # tout : backend + frontend (tests + lint)
#   scripts/test-all.sh backend    # backend seul (pytest + ruff)
#   scripts/test-all.sh frontend   # frontend seul (vitest + oxlint + tsc)
#
# Prérequis installés par ce dépôt :
#   - backend/.venv  (python -m venv + pip install -e ".[dev]")
#   - Node natif Linux via nvm  (nvm install 24)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-all}"

# Charge le Node natif Linux (nvm) — évite le node.exe Windows lent sur un FS Linux.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
fi

run_backend() {
  echo "=== BACKEND : pytest ==="
  ( cd "$ROOT/backend" && .venv/bin/python -m pytest -q )
  echo "=== BACKEND : ruff ==="
  ( cd "$ROOT/backend" && .venv/bin/ruff check app tests )
}

run_frontend() {
  echo "=== FRONTEND : vitest ==="
  ( cd "$ROOT/admin-frontend" && npm test )
  echo "=== FRONTEND : oxlint ==="
  ( cd "$ROOT/admin-frontend" && npm run lint )
  echo "=== FRONTEND : tsc ==="
  ( cd "$ROOT/admin-frontend" && npx tsc -b )
}

case "$TARGET" in
  backend)  run_backend ;;
  frontend) run_frontend ;;
  all)      run_backend; run_frontend ;;
  *) echo "Cible inconnue : $TARGET (attendu : all | backend | frontend)" >&2; exit 2 ;;
esac

echo
echo "✅ Toutes les vérifications sont passées."

#!/usr/bin/env bash
# Rejoue en local EXACTEMENT les contrôles de la CI (.github/workflows/ci.yml), job par job.
# Un contrôle ajouté ou modifié dans la CI doit l'être ici aussi : c'est ce qui garantit
# qu'un vert local est un vert en CI.
#
# Usage :
#   scripts/test-all.sh              # tous les jobs
#   scripts/test-all.sh backend      # ruff check + ruff format --check + pytest
#   scripts/test-all.sh contract     # openapi.gen.ts à jour + tsc
#   scripts/test-all.sh security     # pip-audit + npm audit
#   scripts/test-all.sh frontend     # vitest + oxlint + tsc
#
# Prérequis : venv Python (.venv à la racine ou backend/.venv, avec pip install -e ".[dev]")
# et Node natif Linux via nvm (nvm install 24).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-all}"

# Charge le Node natif Linux (nvm) — évite le node.exe Windows lent sur un FS Linux.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
fi

# Le venv utilisé par gen:api (via `python`) doit être le même que celui des contrôles.
for venv in "$ROOT/.venv" "$ROOT/backend/.venv"; do
  if [ -x "$venv/bin/python" ]; then
    export PATH="$venv/bin:$PATH"
    break
  fi
done

run_backend() {
  echo "=== BACKEND : ruff check ==="
  ( cd "$ROOT/backend" && ruff check app tests seeds )
  echo "=== BACKEND : ruff format --check ==="
  ( cd "$ROOT/backend" && ruff format --check app tests seeds )
  echo "=== BACKEND : pytest ==="
  ( cd "$ROOT/backend" && python -m pytest -q )
}

run_contract() {
  echo "=== CONTRAT : openapi.gen.ts à jour ==="
  ( cd "$ROOT/admin-frontend" && npm run gen:api >/dev/null )
  if ! git -C "$ROOT" diff --exit-code -- admin-frontend/src/types/openapi.gen.ts; then
    echo "openapi.gen.ts a changé : committez le fichier régénéré." >&2
    exit 1
  fi
  echo "=== CONTRAT : tsc ==="
  ( cd "$ROOT/admin-frontend" && npx tsc -b )
}

run_security() {
  # Même ignore motivé que la CI (voir le commentaire du job `security`).
  echo "=== SÉCURITÉ : pip-audit ==="
  ( cd "$ROOT/backend" && python -m pip_audit --version >/dev/null 2>&1 \
      || python -m pip install -q pip-audit )
  ( cd "$ROOT/backend" && python -m pip_audit --skip-editable --progress-spinner off \
      --ignore-vuln PYSEC-2026-1325 )
  echo "=== SÉCURITÉ : npm audit ==="
  ( cd "$ROOT/admin-frontend" && npm audit --audit-level=high )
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
  contract) run_contract ;;
  security) run_security ;;
  frontend) run_frontend ;;
  all)      run_backend; run_contract; run_security; run_frontend ;;
  *) echo "Cible inconnue : $TARGET (attendu : all | backend | contract | security | frontend)" >&2; exit 2 ;;
esac

echo
echo "✅ Toutes les vérifications sont passées."

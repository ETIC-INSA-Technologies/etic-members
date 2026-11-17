#!/usr/bin/env bash
# Démarre en une commande l'API (AUTH_MODE=mock) + l'admin Vite, prêts pour une vérification
# dans le navigateur (MCP Playwright ou à la main) : migrations, superadmin de dev au profil
# complet (seeds/seed_dev_admin.py), données factices (seeds/seed_dev_data.py : membres, groupes,
# pôles, postes, mandats, applications), puis attente que les deux répondent. Idempotent : une API
# qui écoute déjà sur son port est réutilisée (le seed vise alors SA base) si elle est en mock.
#
# Usage :
#   scripts/dev-ui.sh          # démarre (ou réutilise) et affiche l'URL
#   scripts/dev-ui.sh stop     # arrête les serveurs lancés par ce script
#
# Variables : API_PORT (8000), UI_PORT (5173), DATABASE_URL (+ DATABASE_URL_OWNER pour les
# migrations). Sans DATABASE_URL : le postgres du compose de ce dépôt (profil "dev"), rôles
# eticmembers_app/eticmembers_owner, base eticmembers — ou, à défaut, l'ancien conteneur
# etic/etic. Journaux : backend/var/dev-ui/. Ensuite, sur /login : « Connexion développeur (mock) ».
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_PORT="${API_PORT:-8000}"
UI_PORT="${UI_PORT:-5173}"
RUN_DIR="$ROOT/backend/var/dev-ui"
mkdir -p "$RUN_DIR"

# PID du processus qui écoute sur un port (vide si personne, ou s'il n'est pas à nous).
port_pid() { ss -ltnpH "sport = :$1" 2>/dev/null | grep -o 'pid=[0-9]*' | head -n1 | cut -d= -f2; }
listening() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; }
proc_env() { tr '\0' '\n' < "/proc/$1/environ" 2>/dev/null | sed -n "s/^$2=//p"; }

if [ "${1:-}" = "stop" ]; then
  # Chaque serveur est lancé dans son propre groupe (setsid) : tuer le groupe emporte aussi
  # les enfants (npx → node vite), que tuer le seul wrapper laisserait écouter.
  for name in api ui; do
    if [ -f "$RUN_DIR/$name.pgid" ]; then
      kill -- "-$(cat "$RUN_DIR/$name.pgid")" 2>/dev/null || true
      rm -f "$RUN_DIR/$name.pgid"
    fi
  done
  sleep 0.5
  for port in "$API_PORT" "$UI_PORT"; do
    if listening "$port"; then
      echo "Le port $port écoute encore (serveur non lancé par ce script ?) : non arrêté." >&2
    fi
  done
  echo "Serveurs lancés par ce script arrêtés."
  exit 0
fi

# Même résolution des outils que scripts/verifier.sh : Node natif (nvm) dans la version de
# admin-frontend/.nvmrc, et venv du lock (backend/.venv). Sourcer nvm ne suffit pas : sans
# `nvm use`, le PATH ne reçoit que la version de l'alias `default`, et si celle-ci n'est pas
# installée, c'est le Node de Windows (WSL) qui répond, incapable d'écrire dans un chemin UNC.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
  node_projet=$(<"$ROOT/admin-frontend/.nvmrc")
  if ! nvm use --silent "$node_projet" >/dev/null; then
    echo "ÉCHEC : Node $node_projet absent du poste : nvm install $node_projet" >&2
    exit 1
  fi
fi
# Sans nvm, le npm du PATH ne doit pas être celui de Windows.
npm_trouve=$(command -v npm || true)
case "$npm_trouve" in
  "" | /mnt/*)
    echo "ÉCHEC : pas de Node Linux dans le PATH (npm : ${npm_trouve:-absent})." \
      "Installer nvm puis : nvm install $(<"$ROOT/admin-frontend/.nvmrc")" >&2
    exit 1
    ;;
esac
export PATH="$ROOT/backend/.venv/bin:$PATH"

wait_for() {
  local url="$1" label="$2" log="$3"
  for _ in $(seq 1 40); do
    curl -sf -o /dev/null "$url" && return 0
    sleep 0.5
  done
  echo "ÉCHEC : $label ne répond pas sur $url. Fin du journal :" >&2
  tail -n 20 "$log" >&2 || true
  exit 1
}

can_connect() {
  python - "$1" <<'EOF' >/dev/null 2>&1
import sys
from sqlalchemy import create_engine, text
with create_engine(sys.argv[1]).connect() as c:
    c.execute(text("select 1"))
EOF
}

# --- API ----------------------------------------------------------------------------
API_STARTED=0
if listening "$API_PORT"; then
  pid="$(port_pid "$API_PORT")"
  if [ -z "$pid" ] || ! tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q 'uvicorn.*app\.main'; then
    echo "Le port $API_PORT est pris par autre chose que l'API (API_PORT=... pour en changer)." >&2
    exit 1
  fi
  if [ "$(proc_env "$pid" AUTH_MODE)" != "mock" ] || [ "$(proc_env "$pid" APP_ENV)" != "development" ]; then
    echo "L'API sur :$API_PORT (pid $pid) ne tourne pas en APP_ENV=development AUTH_MODE=mock :" >&2
    echo "la connexion mock y serait refusée. L'arrêter, ou choisir un autre API_PORT." >&2
    exit 1
  fi
  DATABASE_URL="$(proc_env "$pid" DATABASE_URL)"
  DATABASE_URL_OWNER="$(proc_env "$pid" DATABASE_URL_OWNER)"
  if [ -z "$DATABASE_URL" ]; then
    echo "Impossible de lire la base de l'API sur :$API_PORT (lancée via un .env ?) :" >&2
    echo "relancer avec DATABASE_URL=... pour que le seed vise la même base." >&2
    exit 1
  fi
  echo "API déjà lancée sur :$API_PORT (pid $pid), réutilisée."
else
  if [ -z "${DATABASE_URL:-}" ]; then
    # Compose nomme le projet d'après le dossier où il est lancé (minuscules, sans les
    # caractères hors [a-z0-9_-]) : celui du checkout principal, même depuis un worktree.
    main_checkout="$(dirname "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)")"
    project="$(basename "$main_checkout" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
    container="$(docker ps --filter "label=com.docker.compose.project=$project" \
      --filter label=com.docker.compose.service=postgres --format '{{.Names}}' 2>/dev/null | head -n1)"
    if [ -z "$container" ]; then
      echo "Aucun postgres de dev du projet compose « $project » en cours" >&2
      echo "(cd $main_checkout && docker compose --profile dev up -d postgres), ou fournir DATABASE_URL." >&2
      exit 1
    fi
    ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$container" | awk '{print $1}')"
    if can_connect "postgresql+psycopg://eticmembers_app:eticmembers_app@$ip:5432/eticmembers"; then
      DATABASE_URL="postgresql+psycopg://eticmembers_app:eticmembers_app@$ip:5432/eticmembers"
      DATABASE_URL_OWNER="postgresql+psycopg://eticmembers_owner:eticmembers_owner@$ip:5432/eticmembers"
    elif can_connect "postgresql+psycopg://etic:etic@$ip:5432/etic"; then
      # Volume antérieur au passage à ETIC Data (un seul rôle etic, base etic).
      DATABASE_URL="postgresql+psycopg://etic:etic@$ip:5432/etic"
    else
      echo "Connexion impossible au postgres $container ($ip) : fournir DATABASE_URL." >&2
      exit 1
    fi
  fi
  API_STARTED=1
fi
export APP_ENV=development AUTH_MODE=mock DATABASE_URL
if [ -n "${DATABASE_URL_OWNER:-}" ]; then export DATABASE_URL_OWNER; else unset DATABASE_URL_OWNER; fi
export ALLOWED_ORIGINS="http://localhost:$UI_PORT" ADMIN_FRONTEND_URL="http://localhost:$UI_PORT"
export SESSION_SECRET="${SESSION_SECRET:-dev-ui-session-secret-0123456789abcdef0123456789}"
export INTERNAL_JWT_SECRET="${INTERNAL_JWT_SECRET:-dev-ui-internal-jwt-secret-0123456789abcdef01}"

cd "$ROOT/backend"
alembic upgrade head > "$RUN_DIR/migrate.log" 2>&1 || {
  echo "ÉCHEC des migrations :" >&2
  tail -n 20 "$RUN_DIR/migrate.log" >&2
  exit 1
}
python -m seeds.seed_dev_admin
# Facultatives : leur échec (base de dev modifiée à la main) ne bloque pas le démarrage.
python -m seeds.seed_dev_data ||
  echo "⚠ Données factices non créées (voir l'erreur ci-dessus) ; l'admin démarre sans elles." >&2

if [ "$API_STARTED" = 1 ]; then
  setsid nohup uvicorn app.main:app --port "$API_PORT" > "$RUN_DIR/api.log" 2>&1 &
  echo $! > "$RUN_DIR/api.pgid"
fi
wait_for "http://localhost:$API_PORT/api/health" "l'API" "$RUN_DIR/api.log"

# --- Admin (Vite) ---------------------------------------------------------------------
if listening "$UI_PORT"; then
  echo "Admin déjà lancée sur :$UI_PORT, réutilisée."
else
  cd "$ROOT/admin-frontend"
  # Script de démarrage du thème copié depuis @etic-insa/ui (le `predev` de `npm run dev`,
  # que l'appel direct de Vite ne joue pas).
  npm run -s theme-boot
  VITE_API_BASE_URL="http://localhost:$API_PORT/api/v1" \
    setsid nohup npx vite --port "$UI_PORT" --strictPort > "$RUN_DIR/ui.log" 2>&1 &
  echo $! > "$RUN_DIR/ui.pgid"
fi
wait_for "http://localhost:$UI_PORT/" "l'admin" "$RUN_DIR/ui.log"

echo "Prêt : http://localhost:$UI_PORT/login → « Connexion développeur (mock) »."

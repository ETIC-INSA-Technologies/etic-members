#!/bin/bash
# RESTAURATION — base de données + médias APPARIÉS. Le jour du sinistre, c'est ce script.
#
#   docker compose exec backup /usr/local/bin/restore.sh --list      # que puis-je restaurer ?
#   docker compose exec backup /usr/local/bin/restore.sh --dry-run   # ce qui serait fait
#   docker compose exec backup /usr/local/bin/restore.sh             # le faire (confirmation demandée)
#
# Une sauvegarde qu'on ne sait pas restaurer n'est pas une sauvegarde. Ce script existe pour
# que la restauration soit une CAPACITÉ, testée (backend/tests/test_system.py rejoue un
# aller-retour complet sur une base jetable), et pas un TODO dans un README.
#
# ── Ce qu'il fait, et pourquoi dans cet ordre ─────────────────────────────────────────
# 1. VÉRIFIE le dump avant tout : gzip intègre, marqueur de fin de pg_dump, et sha256 du
#    manifeste s'il existe. On ne détruit jamais une base vivante sur la foi d'un fichier
#    qu'on n'a pas contrôlé.
# 2. APPARIE le dump avec le snapshot média le plus proche dans le temps, et DIT l'écart à
#    l'opérateur. La base et les médias sont deux sauvegardes indépendantes : elles ne sont
#    JAMAIS parfaitement cohérentes entre elles. Le script minimise l'écart et le montre.
# 3. NE RESTAURE JAMAIS DEPUIS LE MIROIR (`/backups/mirror`). Le miroir suit les médias
#    VIVANTS : il a déjà perdu les fichiers purgés depuis le dump, et contient la version
#    ACTUELLE des photos remplacées depuis (même chemin `<member_id>.bin`). Restaurer un
#    dump de dimanche avec le miroir d'aujourd'hui produit des références cassées, de façon
#    systématique. Le miroir est une REDONDANCE, pas un point de restauration.
# 4. SIGNALE (et, avec --clear-dangling, RÉPARE) les références pendantes qui subsistent
#    après restauration — un membre dont le dump garde la photo mais dont le fichier ne
#    figure pas dans le snapshot.
# ── Depuis la bascule sur l'instance mutualisée ETIC Data (2026-08-30) ────────────────
# Les dumps sont au format custom (`<base>_<horodatage>.dump`, pg_dump -Fc, un par base),
# restaurés par pg_restore. La restauration d'une BASE est une opération d'OPÉRATEUR :
# elle exige le superuser de l'instance, que ni ce conteneur ni l'application ne
# détiennent — l'opérateur fournit RESTORE_PGUSER / RESTORE_PGPASSWORD à l'exécution :
#
#   docker compose exec -e RESTORE_PGUSER=<superuser> -e RESTORE_PGPASSWORD=<secret> \
#     backup /usr/local/bin/restore.sh
#
# (`--list` et `--dry-run` n'ont pas besoin d'identifiants.) Les globals (rôles/GRANTs)
# se rejouent à part : `psql -f globals_<ts>.sql` puis re-saisie des mots de passe — ils
# ne figurent pas dans le dump, c'est voulu. Les dumps HISTORIQUES de l'ancienne base
# locale (`etic-*.sql.gz`) restent lisibles et restaurables (période de rollback).
set -euo pipefail

DUMP_DIR="${DB_BACKUPS_DIR:-/backups}"
MEDIA_BACKUPS="${MEDIA_BACKUPS_DIR:-/app/var/backups/media}"
SNAP_DIR="${MEDIA_BACKUPS}/snapshots"
MEDIA_ROOT="${MEDIA_ROOT:-/app/var/media}"
# Hôte de l'instance : celui du service backup par défaut (etic-data-cb7s2d en prod).
PGHOST="${RESTORE_PGHOST:-${PGHOST:-${BACKUP_PGHOST:-postgres}}}"
PGPORT="${RESTORE_PGPORT:-${BACKUP_PGPORT:-5432}}"
# Identifiants d'OPÉRATEUR, fournis à l'exécution (jamais stockés dans l'env du service).
# Les replis POSTGRES_* ne servent qu'à la période de rollback (ancienne base locale).
DB_USER="${RESTORE_PGUSER:-${POSTGRES_USER:-}}"
export PGPASSWORD="${RESTORE_PGPASSWORD:-${POSTGRES_PASSWORD:-}}"
# Base cible des dumps HISTORIQUES uniquement ; un artefact `.dump` porte sa base dans
# son nom (`eticmembers_…` -> base eticmembers, rôle eticmembers_owner).
DB_NAME="${POSTGRES_DB:-etic}"

END_MARKER='-- PostgreSQL database dump complete'

DUMP=""
SNAPSHOT=""
DRY_RUN=0
ASSUME_YES=0
DO_DB=1
DO_MEDIA=1
CLEAR_DANGLING=0
LIST_ONLY=0

log()  { echo "[restore] $*"; }
warn() { echo "[restore] $*" >&2; }
die()  { warn "FATAL: $*"; exit 1; }

usage() {
  cat <<'EOF'
Usage : restore.sh [options]

  --list                Lister les dumps et snapshots disponibles, avec l'appariement, puis quitter.
  --dry-run             Tout vérifier et tout annoncer, sans rien écrire.
  --dump <fichier>      Dump à restaurer (défaut : le plus récent qui passe la vérification).
  --snapshot <horodat.> Snapshot média à restaurer (défaut : le plus proche du dump).
  --db-only             Ne restaurer que la base.
  --media-only          Ne restaurer que les médias.
  --clear-dangling      Après restauration, effacer les références média pendantes (fichier absent).
  --yes                 Ne pas demander de confirmation (scripts / tests).
  -h, --help            Cette aide.

Le jour du sinistre :
  docker compose stop api                                  # personne n'écrit pendant la restauration
  docker compose exec backup /usr/local/bin/restore.sh --list
  docker compose exec backup /usr/local/bin/restore.sh --dry-run
  docker compose exec backup /usr/local/bin/restore.sh     # tape le nom de la base pour confirmer
  docker compose start api
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --list) LIST_ONLY=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --dump) DUMP="${2:?--dump attend un fichier}"; shift ;;
    --snapshot) SNAPSHOT="${2:?--snapshot attend un horodatage}"; shift ;;
    --db-only) DO_MEDIA=0 ;;
    --media-only) DO_DB=0 ;;
    --clear-dangling) CLEAR_DANGLING=1 ;;
    --yes|-y) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "option inconnue : $1" ;;
  esac
  shift
done

# --- Vérification d'intégrité (identique à scripts/backup.sh et services/system.py) ------

verify_dump() {
  local file="$1" tail_bytes expected actual manifest="$1.manifest"
  [ -s "$file" ] || return 1

  case "$file" in
    *.dump)
      # Format custom (ETIC Data). Le manifeste est OBLIGATOIRE : backup.sh ne l'écrit
      # qu'après un `pg_restore --list` réussi — un .dump sans manifeste n'a jamais été
      # vérifié. Taille + sha256 doivent concorder (fichier inchangé depuis).
      [ -f "$manifest" ] || { warn "  ${file##*/} : manifeste absent (jamais vérifié)"; return 1; }
      expected="$(grep -m1 '^size_bytes=' "$manifest" | cut -d= -f2 || true)"
      if [ -n "$expected" ] && [ "$expected" != "$(stat -c %s "$file")" ]; then
        warn "  ${file##*/} : taille ≠ manifeste (fichier altéré/tronqué depuis sa création)"
        return 1
      fi
      expected="$(grep -m1 '^sha256=' "$manifest" | cut -d= -f2 || true)"
      [ -n "$expected" ] || return 1
      if [ "$expected" != "$(sha256sum "$file" | cut -d' ' -f1)" ]; then
        warn "  ${file##*/} : sha256 ≠ manifeste (fichier altéré depuis sa création)"
        return 1
      fi
      # Et, quand le client pg est là (conteneur backup), on revérifie la TOC.
      if command -v pg_restore >/dev/null 2>&1; then
        pg_restore --list "$file" >/dev/null 2>&1 || {
          warn "  ${file##*/} : pg_restore --list échoue (dump illisible)"
          return 1
        }
      fi
      return 0
      ;;
  esac

  # Format historique (.sql.gz, ancienne base locale) : gzip intègre + marqueur de fin.
  gzip -t "$file" 2>/dev/null || return 1
  tail_bytes="$(gzip -cd "$file" 2>/dev/null | tail -c 4096)" || return 1
  grep -qF -- "$END_MARKER" <<< "$tail_bytes" || return 1
  # Le manifeste (écrit par backup.sh après vérification) atteste en plus que l'octet n'a
  # pas bougé depuis. Un dump sans manifeste reste acceptable : les dumps antérieurs à la
  # mise en place des manifestes n'en ont pas.
  if [ -f "$manifest" ]; then
    expected="$(grep -m1 '^sha256=' "$manifest" | cut -d= -f2 || true)"
    actual="$(sha256sum "$file" | cut -d' ' -f1)"
    if [ -n "$expected" ] && [ "$expected" != "$actual" ]; then
      warn "  ${file##*/} : sha256 ≠ manifeste (fichier altéré depuis sa création)"
      return 1
    fi
  fi
  return 0
}

# Base couverte par un dump : dans son nom pour le format custom
# (`eticmembers_20260830-030000.dump` -> eticmembers), $DB_NAME pour l'historique.
dump_database() {
  local b="${1##*/}"
  case "$b" in
    *.dump) b="${b%.dump}"; echo "${b%_*}" ;;
    *) echo "$DB_NAME" ;;
  esac
}

# Horodatage « YYYYMMDD-HHMMSS » -> époque UNIX, pour mesurer l'écart dump ↔ snapshot.
ts_to_epoch() {
  local ts="$1"
  date -u -d "${ts:0:4}-${ts:4:2}-${ts:6:2} ${ts:9:2}:${ts:11:2}:${ts:13:2}" +%s
}

# « eticmembers_20260830-030000.dump » ou « etic-20260707-030000.sql.gz »
# -> « 20260830-030000 » (les 15 derniers caractères du nom sans extension).
dump_ts() { local b="${1##*/}"; b="${b%.sql.gz}"; b="${b%.dump}"; echo "${b: -15}"; }

# Dumps de BASES, tous formats, du plus récent au plus ancien. Les globals_*.sql n'en
# font pas partie : ils se rejouent avec psql, pas avec ce script (voir l'en-tête).
list_dumps()     { ls -1t "${DUMP_DIR}/"*.dump "${DUMP_DIR}/"*.sql.gz 2>/dev/null || true; }
list_snapshots() { ls -1d "${SNAP_DIR}"/*/ 2>/dev/null | sort -r || true; }

# --- Appariement base ↔ médias (M2) ------------------------------------------------------
#
# Il n'existe pas de couple parfaitement cohérent : ce sont deux sauvegardes indépendantes.
# On choisit le snapshot qui MINIMISE l'écart temporel avec le dump — c'est ce qui minimise
# la fenêtre pendant laquelle un média a pu naître ou être purgé sans que l'autre côté le
# sache — et on ANNONCE cet écart, parce que c'est lui qui explique les éventuelles
# références pendantes signalées en fin de restauration.
closest_snapshot() {
  local dump_epoch="$1" best="" best_gap="" snap ts gap
  while IFS= read -r snap; do
    [ -n "$snap" ] || continue
    ts="$(basename "$snap")"
    [[ "$ts" =~ ^[0-9]{8}-[0-9]{6}$ ]] || continue
    gap=$(( $(ts_to_epoch "$ts") - dump_epoch ))
    [ "$gap" -lt 0 ] && gap=$(( -gap ))
    if [ -z "$best" ] || [ "$gap" -lt "$best_gap" ]; then
      best="$ts"; best_gap="$gap"
    fi
  done < <(list_snapshots)
  echo "$best"
}

human_gap() {
  local s="$1" sign="après"
  [ "$s" -lt 0 ] && { s=$(( -s )); sign="avant"; }
  printf '%dh%02dm %s le dump' $(( s / 3600 )) $(( (s % 3600) / 60 )) "$sign"
}

# --- Inventaire ---------------------------------------------------------------------------

show_inventory() {
  log "dumps disponibles (${DUMP_DIR}) :"
  local f state
  if [ -z "$(list_dumps)" ]; then
    log "  (aucun)"
  else
    while IFS= read -r f; do
      if verify_dump "$f"; then state="OK"; else state="INVALIDE (tronqué/corrompu) — INUTILISABLE"; fi
      printf '  %-42s %10s octets  %s\n' "${f##*/}" "$(stat -c %s "$f")" "$state"
    done < <(list_dumps)
  fi

  log "snapshots média disponibles (${SNAP_DIR}) :"
  if [ -z "$(list_snapshots)" ]; then
    log "  (aucun)"
  else
    local snap ts
    while IFS= read -r snap; do
      ts="$(basename "$snap")"
      printf '  %-42s %s fichier(s)\n' "$ts" "$(find "$snap" -type f | wc -l)"
    done < <(list_snapshots)
  fi
  log "RAPPEL : le miroir (${MEDIA_BACKUPS}/mirror) n'est PAS un point de restauration —"
  log "         il suit les médias vivants. On restaure toujours depuis un SNAPSHOT."
}

if [ "$LIST_ONLY" = 1 ]; then
  show_inventory
  exit 0
fi

# --- Choix du dump -------------------------------------------------------------------------

if [ "$DO_DB" = 1 ] || [ -z "$SNAPSHOT" ]; then
  if [ -z "$DUMP" ]; then
    # Le plus récent qui passe la vérification. Un dump tronqué n'est PAS un candidat :
    # c'est très exactement le piège que ce script doit refuser de tendre à l'opérateur.
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      if verify_dump "$f"; then DUMP="$f"; break; fi
      warn "dump ignoré (invalide) : ${f##*/}"
    done < <(list_dumps)
    [ -n "$DUMP" ] || die "aucun dump VALIDE dans ${DUMP_DIR}. Utilisez --list pour voir l'état des fichiers."
  else
    [ -f "$DUMP" ] || DUMP="${DUMP_DIR}/${DUMP}"
    [ -f "$DUMP" ] || die "dump introuvable : ${DUMP}"
    verify_dump "$DUMP" || die "le dump ${DUMP##*/} ne passe PAS la vérification d'intégrité (gzip et/ou marqueur de fin de pg_dump). Refus de restaurer depuis un dump tronqué."
  fi
fi

# --- Appariement --------------------------------------------------------------------------

DUMP_TS=""
GAP_SECONDS=0
if [ -n "$DUMP" ]; then
  DUMP_TS="$(dump_ts "$DUMP")"
fi

# Base cible : portée par le nom du dump (format custom), $DB_NAME pour l'historique.
TARGET_DB="$DB_NAME"
if [ -n "$DUMP" ]; then
  TARGET_DB="$(dump_database "$DUMP")"
fi

# Les médias (photos/bulletins) appartiennent à ETIC Members : un dump d'une AUTRE base
# de l'instance (eticdocs…) se restaure base seule, sans toucher à MEDIA_ROOT.
if [ "$DO_MEDIA" = 1 ] && [ -n "$DUMP" ]; then
  case "$TARGET_DB" in
    eticmembers | "$DB_NAME") : ;;
    *)
      log "base ${TARGET_DB} : aucun média associé — restauration de la base seule."
      DO_MEDIA=0
      ;;
  esac
fi

if [ "$DO_MEDIA" = 1 ]; then
  if [ -z "$SNAPSHOT" ] && [ -n "$DUMP_TS" ]; then
    SNAPSHOT="$(closest_snapshot "$(ts_to_epoch "$DUMP_TS")")"
  fi
  if [ -z "$SNAPSHOT" ]; then
    warn "aucun snapshot média disponible — la base sera restaurée SANS ses médias."
    warn "Les photos et bulletins référencés par le dump seront des références pendantes."
    DO_MEDIA=0
  else
    [ -d "${SNAP_DIR}/${SNAPSHOT}" ] || die "snapshot introuvable : ${SNAPSHOT}"
    if [ -n "$DUMP_TS" ]; then
      GAP_SECONDS=$(( $(ts_to_epoch "$SNAPSHOT") - $(ts_to_epoch "$DUMP_TS") ))
    fi
  fi
fi

# --- Plan + confirmation --------------------------------------------------------------------

echo
log "PLAN DE RESTAURATION"
log "  base cible     : ${DB_USER:-<RESTORE_PGUSER non fourni>}@${PGHOST}/${TARGET_DB}"
if [ "$DO_DB" = 1 ]; then
  case "$DUMP" in
    *.dump) log "  dump           : ${DUMP##*/}  (vérifié: manifeste sha256 + pg_restore --list)" ;;
    *)      log "  dump           : ${DUMP##*/}  (vérifié: gzip + marqueur de fin de pg_dump)" ;;
  esac
else
  log "  dump           : (ignoré, --media-only)"
fi
if [ "$DO_MEDIA" = 1 ]; then
  log "  snapshot média : ${SNAPSHOT}  ->  ${MEDIA_ROOT}"
  log "                   $(find "${SNAP_DIR}/${SNAPSHOT}" -type f | wc -l) fichier(s)"
  if [ -n "$DUMP_TS" ]; then
    log "  APPARIEMENT    : snapshot pris $(human_gap "$GAP_SECONDS")"
    if [ "${GAP_SECONDS#-}" -gt 21600 ]; then
      warn "  ATTENTION : plus de 6 h séparent le dump du snapshot. Les médias créés ou"
      warn "  purgés dans cet intervalle manqueront (ou seront en trop). Les références"
      warn "  pendantes seront listées à la fin."
    fi
  fi
else
  log "  snapshot média : (ignoré)"
fi
log "  ÉCRASE         : le schéma « public » de ${TARGET_DB}$([ "$DO_MEDIA" = 1 ] && echo " ET le contenu de ${MEDIA_ROOT}")"
echo

if [ "$DRY_RUN" = 1 ]; then
  log "--dry-run : rien n'a été modifié."
  exit 0
fi

# La restauration d'une base exige les identifiants de l'OPÉRATEUR (superuser de
# l'instance) : ce service n'en détient aucun qui puisse écrire quoi que ce soit
# (etic_backup est en lecture seule, et c'est voulu).
if [ "$DO_DB" = 1 ] && { [ -z "$DB_USER" ] || [ -z "$PGPASSWORD" ]; }; then
  die "identifiants opérateur manquants : relancez avec -e RESTORE_PGUSER=… -e RESTORE_PGPASSWORD=… (voir l'en-tête de ce script)."
fi

if [ "$ASSUME_YES" != 1 ]; then
  warn "CETTE OPÉRATION EST DESTRUCTIVE ET IRRÉVERSIBLE."
  warn "L'API doit être arrêtée (docker compose stop api) pour qu'elle n'écrive pas pendant la restauration."
  printf '[restore] Tapez le nom de la base pour confirmer (%s) : ' "$TARGET_DB" >&2
  read -r answer
  [ "$answer" = "$TARGET_DB" ] || die "confirmation refusée — rien n'a été modifié."
fi

# --- Restauration de la base ---------------------------------------------------------------

psql_run() { psql -h "$PGHOST" -p "$PGPORT" -U "$DB_USER" -d "$TARGET_DB" -v ON_ERROR_STOP=1 "$@"; }

if [ "$DO_DB" = 1 ]; then
  log "coupure des connexions restantes sur ${TARGET_DB}"
  psql_run -qAt -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                    WHERE datname = current_database() AND pid <> pg_backend_pid();" >/dev/null

  case "$DUMP" in
    *.dump)
      # Format custom : pg_restore fait place nette lui-même (--clean --if-exists) et la
      # restauration est ATOMIQUE (--single-transaction : la moindre erreur annule tout).
      # --no-owner --no-privileges + --role=<base>_owner : les objets sont recréés au nom
      # du rôle owner de la base, quels que soient les propriétaires d'origine du dump —
      # les GRANT par défaut owner->app (init_db_roles.sql) s'appliquent alors d'eux-mêmes.
      log "restauration du dump (pg_restore, transaction unique)…"
      if ! pg_restore -h "$PGHOST" -p "$PGPORT" -U "$DB_USER" -d "$TARGET_DB" \
          --clean --if-exists --no-owner --no-privileges \
          --role="${TARGET_DB}_owner" --single-transaction "$DUMP"; then
        die "la restauration a ÉCHOUÉ et a été annulée (transaction unique). Le dump reste intact."
      fi
      ;;
    *)
      # Format historique (texte SANS DROP) : il faut faire place nette, sinon les CREATE
      # TABLE échouent sur des objets existants et l'on obtient une base à moitié restaurée.
      log "remise à zéro du schéma public"
      psql_run -q -c "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public AUTHORIZATION ${DB_USER};"

      # --single-transaction + ON_ERROR_STOP : la restauration est ATOMIQUE. La moindre erreur
      # annule tout et laisse une base vide plutôt qu'une base à moitié peuplée dont personne ne
      # saurait dire ce qu'elle contient.
      log "restauration du dump (transaction unique)…"
      if ! gzip -cd "$DUMP" | psql_run -q --single-transaction -f -; then
        die "la restauration a ÉCHOUÉ et a été annulée. La base est vide, pas à moitié restaurée. Le dump reste intact."
      fi
      ;;
  esac
  log "base restaurée."

  # ── Durcissement post-restauration ──────────────────────────────────────────────────
  # `pg_restore --no-privileges` recrée les tables avec les seuls privilèges PAR DÉFAUT
  # (owner -> app, DML complet) : le REVOKE d'immutabilité du journal d'audit (migration
  # 0029_logs_append_only) ne survit donc PAS à une restauration — et Alembic ne le
  # rejouera pas, la table alembic_version restaurée étant déjà à head. On le re-applique
  # ici, sinon le runtime récupérerait silencieusement le droit de réécrire l'historique.
  if [ "$TARGET_DB" = "eticmembers" ]; then
    log "durcissement post-restauration : journal d'audit de nouveau immuable pour le runtime"
    psql_run -q -c "REVOKE UPDATE, DELETE, TRUNCATE ON logs FROM eticmembers_app;" \
      || warn "REVOKE sur logs impossible (table ou rôle absent ?) — à re-appliquer À LA MAIN."
  fi
fi

# --- Restauration des médias -----------------------------------------------------------------

if [ "$DO_MEDIA" = 1 ]; then
  log "restauration des médias depuis le snapshot ${SNAPSHOT}"
  mkdir -p "$MEDIA_ROOT"
  # --delete : MEDIA_ROOT doit être l'image exacte du snapshot. Laisser traîner les fichiers
  # d'un état antérieur, c'est réintroduire par la bande le problème du miroir.
  # Le snapshot est hardlinké contre le miroir. On copie le CONTENU (surtout PAS `-H`) : les
  # médias restaurés ne doivent partager aucun inode avec la sauvegarde, sinon une photo
  # réécrite après la restauration modifierait le snapshot lui-même.
  rsync -a --delete "${SNAP_DIR}/${SNAPSHOT}/" "${MEDIA_ROOT}/" \
    || die "le rsync des médias a échoué. La base EST restaurée ; relancez avec --media-only."
  log "médias restaurés."
fi

# --- Contrôle de cohérence base ↔ médias -------------------------------------------------------

if [ "$DO_DB" = 1 ] && [ "$DO_MEDIA" = 1 ]; then
  log "contrôle des références média pendantes…"
  dangling_photos=0
  dangling_forms=0
  while IFS= read -r mid; do
    [ -n "$mid" ] || continue
    [ -f "${MEDIA_ROOT}/photos/${mid}.bin" ] || { dangling_photos=$((dangling_photos + 1)); echo "  photo manquante : $mid"; }
  done < <(psql_run -qAt -c "SELECT id FROM members WHERE profile_picture_url IS NOT NULL;")
  while IFS= read -r mid; do
    [ -n "$mid" ] || continue
    [ -f "${MEDIA_ROOT}/membership_forms/${mid}.pdf" ] || { dangling_forms=$((dangling_forms + 1)); echo "  bulletin manquant : $mid"; }
  done < <(psql_run -qAt -c "SELECT id FROM members WHERE membership_form_url IS NOT NULL;")

  total=$((dangling_photos + dangling_forms))
  if [ "$total" -eq 0 ]; then
    log "cohérence OK : chaque référence média du dump a son fichier dans le snapshot."
  else
    warn "${total} référence(s) pendante(s) : ${dangling_photos} photo(s), ${dangling_forms} bulletin(s)."
    warn "C'est la conséquence directe de l'écart dump ↔ snapshot ($(human_gap "$GAP_SECONDS"))."
    if [ "$CLEAR_DANGLING" = 1 ]; then
      log "--clear-dangling : effacement des références sans fichier."
      while IFS= read -r mid; do
        [ -n "$mid" ] || continue
        [ -f "${MEDIA_ROOT}/photos/${mid}.bin" ] || psql_run -q -c \
          "UPDATE members SET profile_picture_url = NULL WHERE id = '${mid}';"
      done < <(psql_run -qAt -c "SELECT id FROM members WHERE profile_picture_url IS NOT NULL;")
      while IFS= read -r mid; do
        [ -n "$mid" ] || continue
        [ -f "${MEDIA_ROOT}/membership_forms/${mid}.pdf" ] || psql_run -q -c \
          "UPDATE members SET membership_form_url = NULL WHERE id = '${mid}';"
      done < <(psql_run -qAt -c "SELECT id FROM members WHERE membership_form_url IS NOT NULL;")
      log "références pendantes effacées (les membres concernés n'ont plus de photo/bulletin)."
    else
      warn "Relancez avec --clear-dangling pour effacer ces références (les documents sont perdus,"
      warn "mais la base redevient cohérente et l'UI cesse de pointer vers des fichiers absents)."
    fi
  fi
fi

echo
log "RESTAURATION TERMINÉE."
log "Redémarrez l'API : docker compose start api"

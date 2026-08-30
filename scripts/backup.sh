#!/bin/bash
# Sauvegarde périodique, vérifiée, avec rétention PAR BASE, de TOUTE l'instance
# mutualisée ETIC Data (cahier §21.4 + choix produit : le service backup d'ETIC Members
# est le plan de sauvegarde et de supervision central de l'association).
#
# À chaque exécution planifiée (ou forcée depuis la page « Sauvegardes ») :
#   1. pour CHAQUE base de l'instance — DÉCOUVERTES dans le catalogue (pg_database, hors
#      templates et `postgres`) à chaque cycle quand BACKUP_DATABASES=auto (défaut), ou
#      listées explicitement — : `pg_dump -Fc` -> `<base>_<horodatage>.dump`, vérifié par
#      `pg_restore --list`. Une base créée sur l'instance est donc dumpée au cycle suivant
#      (au démarrage du service si elle n'a encore aucun dump), sans redéploiement — il
#      suffit que etic_backup ait CONNECT dessus ; sinon le dump ÉCHOUE bruyamment ;
#   2. une fois par exécution : `pg_dumpall --globals-only --no-role-passwords`
#      -> `globals_<horodatage>.sql` (rôles et GRANTs de l'instance ; les mots de passe
#      n'y figurent pas, c'est voulu — ils vivent dans le gestionnaire de secrets) ;
#   3. un run est enregistré PAR base dans `backup_runs` (statut, taille, durée), via
#      `schedule record --database …` : l'échec d'une base ne masque jamais le succès
#      de l'autre ;
#   4. la rétention (db_backup_max_count) s'applique PAR base : N dumps de eticmembers,
#      N de eticdocs, N de globals ;
#   5. COPIE HORS SITE : chaque artefact vérifié est CHIFFRÉ (AES-256-GCM, clé
#      BACKUP_S3_ENCRYPTION_KEY) et poussé dans le bucket S3 « ETIC Data » (OVH), avec la
#      même rétention par base (`app.maintenance.offsite sync database`). Idempotent et
#      rattrapant : un envoi raté est retenté au cycle suivant, et l'échec de la copie
#      fait échouer le BILAN du cycle (incident critique) sans toucher aux runs par base
#      — le dump local, lui, est bon. Bucket non configuré (dev) : étape sautée.
#
# Le service n'utilise QUE le rôle `etic_backup` (lecture seule, pg_read_all_data) : ni
# le superuser de l'instance, ni les rôles owner/app. Il tourne avec des binaires client
# PostgreSQL 18 (étage `pgclient` du Dockerfile) : un client plus ancien que le serveur
# refuse de dumper.
#
# La cadence (`db_backup_cron`) et le nombre de dumps conservés (`db_backup_max_count`) ne
# sont PAS figés dans l'environnement du conteneur : ils vivent dans la table `app_settings`
# et s'éditent depuis la page « Paramètres ». Ce script les redemande à l'application
# (`app.maintenance.schedule`) avant chaque cycle. Les valeurs du .env ne sont que les défauts.
#
# ── Vérification AVANT confiance ─────────────────────────────────────────────────────
# Leçon apprise à la dure (huit pannes silencieuses, voir l'historique de ce fichier) :
# un dump interrompu peut laisser un fichier non vide, d'horodatage frais, que rien ne
# distingue à l'œil. Ici : `pg_restore --list` doit réussir ET lister des entrées avant
# qu'un artefact ne prenne son nom définitif ; le `.manifest` (taille + sha256) n'est écrit
# QU'APRÈS — c'est lui que l'API (services/system.py) contrôle, faute d'un client pg dans
# son conteneur. Un artefact sans manifeste n'est pas une sauvegarde. Et la rétention ne
# compte que des artefacts vérifiés : un dump invalide est supprimé sans occuper un
# « emplacement », sinon il pousserait un bon dump hors de la fenêtre.
#
# ── bash, pas sh ─────────────────────────────────────────────────────────────────────
# /bin/sh est dash dans python:3.12-slim et ne connaît pas `set -o pipefail` ; on garde
# bash par uniformité avec les autres scripts (-Fc compresse nativement, aucun pipe).
set -euo pipefail

BACKUP_DIR="/backups"
# Instance ETIC Data — en prod : etic-data-cb7s2d (via dokploy-network) ; en dev : le
# service `postgres` du profil dev, qui la simule (mêmes bases, mêmes rôles).
PGHOST="${BACKUP_PGHOST:-postgres}"
PGPORT="${BACKUP_PGPORT:-5432}"
PGUSER="${BACKUP_PGUSER:-etic_backup}"
# `auto` (défaut) : découverte dans le catalogue à chaque cycle (discover_databases) —
# MÊME requête que services/system.supervised_databases côté API, pour que le service et
# la page « Gestion serveur » voient les mêmes bases. Sinon : liste explicite, virgules.
DATABASES_SETTING="${BACKUP_DATABASES:-auto}"
DATABASES=""
# Base de RATTACHEMENT des requêtes de catalogue (découverte, pg_dumpall --globals-only) :
# etic_backup n'a PAS le droit de se connecter à `postgres` (CONNECT révoqué à l'init,
# cloisonnement voulu) — on passe par une base applicative, pg_database étant global.
CATALOG_DB="${BACKUP_PGDATABASE:-eticmembers}"
SCHEDULE=(python -m app.maintenance.schedule)
OFFSITE=(python -m app.maintenance.offsite)
# Fichiers chiffrés en transit vers le bucket : sur le volume (qui a la place), dans un
# répertoire caché que ni l'API ni les globs de ce script ne regardent. Nettoyé par le CLI.
export BACKUP_S3_STAGING_DIR="${BACKUP_DIR}/.offsite"

# pg_dump/pg_dumpall lisent le mot de passe dans PGPASSWORD. Le défaut ne vaut que pour le
# postgres jetable du profil dev (scripts/init_db_roles.sql) — en prod, l'opérateur fournit
# BACKUP_PGPASSWORD via l'environnement Dokploy.
export PGPASSWORD="${BACKUP_PGPASSWORD:-etic_backup}"

log()  { echo "[backup] $*"; }
warn() { echo "[backup] $*" >&2; }

# Docker n'applique la propriété de l'image qu'à un volume nommé *neuf* : un volume
# db_backups créé du temps où ce service tournait en root reste root pour toujours. Compose
# nous démarre donc en uid 0 le temps de l'adopter, puis on redescend en appuser (10001)
# pour tout le reste — y compris pg_dump.
if [ "$(id -u)" = 0 ]; then
  if [ "$(stat -c %u "$BACKUP_DIR")" != 10001 ]; then
    log "adoption du volume ${BACKUP_DIR} appartenant à root"
    chown -R 10001:10001 "$BACKUP_DIR"
  fi
  exec setpriv --reuid=10001 --regid=10001 --init-groups /bin/bash "$0" "$@"
fi

mkdir -p "$BACKUP_DIR"
if [ ! -w "$BACKUP_DIR" ]; then
  warn "FATAL: ${BACKUP_DIR} n'est pas accessible en écriture pour l'uid $(id -u)"
  exit 1
fi

# Vérifie qu'un dump custom (-Fc) est RESTAURABLE : `pg_restore --list` doit réussir et
# lister au moins une entrée de TOC. C'est le seul contrôle qui distingue « fichier
# présent » de « sauvegarde restaurable » pour ce format.
verify_dump() {
  local file="$1" toc
  [ -s "$file" ] || { warn "vérification: ${file} est vide"; return 1; }
  if ! toc="$(pg_restore --list "$file" 2>/dev/null)"; then
    warn "vérification: pg_restore --list échoue sur ${file} (dump tronqué ou corrompu)"
    return 1
  fi
  # Des entrées de TOC : lignes « NNN; … », ou à défaut l'en-tête « TOC Entries: N » avec
  # N >= 1 — c'est le cas d'une base VIDE (dev : eticdocs fraîchement créée), dont le dump
  # est valide mais dont aucune entrée n'est « sélectionnée » dans la liste.
  if ! grep -qE '^[0-9]+;' <<< "$toc" \
      && ! grep -qE '^;[[:space:]]+TOC Entries: [1-9]' <<< "$toc"; then
    warn "vérification: ${file} ne liste aucune entrée — dump vide ou illisible"
    return 1
  fi
  return 0
}

# Vérifie le dump des globals (SQL en clair produit par pg_dumpall --globals-only) :
# en-tête du cluster dump présent, et au moins un CREATE ROLE.
verify_globals() {
  local file="$1"
  [ -s "$file" ] || { warn "vérification: ${file} est vide"; return 1; }
  if ! head -c 4096 "$file" | grep -qF -- "PostgreSQL database cluster dump"; then
    warn "vérification: ${file} ne porte pas l'en-tête de pg_dumpall"
    return 1
  fi
  if ! grep -qE '^CREATE ROLE' "$file"; then
    warn "vérification: ${file} ne contient aucun CREATE ROLE"
    return 1
  fi
  return 0
}

# Empreinte à côté de l'artefact, écrite APRÈS une vérification réussie : un manifeste =
# un artefact bon. C'est ce que contrôlent l'API (services/system.py — son conteneur n'a
# pas de client pg) et restore.sh avant de faire confiance au fichier.
write_manifest() {
  local file="$1" kind="$2" database="$3" ts="$4" verified="$5"
  {
    echo "kind=${kind}"
    echo "database=${database}"
    echo "taken_at_utc=${ts}"
    echo "file=$(basename "$file")"
    echo "size_bytes=$(stat -c %s "$file")"
    echo "sha256=$(sha256sum "$file" | cut -d' ' -f1)"
    echo "verified=${verified}"
  } > "${file}.manifest"
}

# Contrôle d'un artefact déjà en place, via son manifeste (même règle que l'API) :
# manifeste présent, taille et sha256 concordants.
verify_manifest() {
  local file="$1" manifest="$1.manifest" expected size
  [ -f "$manifest" ] || return 1
  size="$(grep -m1 '^size_bytes=' "$manifest" | cut -d= -f2 || true)"
  [ -n "$size" ] && [ "$size" != "$(stat -c %s "$file")" ] && return 1
  expected="$(grep -m1 '^sha256=' "$manifest" | cut -d= -f2 || true)"
  [ -n "$expected" ] || return 1
  [ "$expected" = "$(sha256sum "$file" | cut -d' ' -f1)" ]
}

# N'élague QUE des artefacts vérifiés (manifeste concordant), et seulement quand il en
# reste assez de bons — PAR motif, donc par base.
prune() {
  local max_count="$1" pattern="$2"
  # Défensif : une valeur non numérique ferait exploser le compteur — on préfère ne pas élaguer.
  if ! [[ "$max_count" =~ ^[0-9]+$ ]] || [ "$max_count" -lt 1 ]; then
    warn "rétention illisible (« ${max_count} ») — élagage annulé par précaution"
    return 0
  fi

  local kept=0 file
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    if ! verify_manifest "$file"; then
      warn "élagage: suppression de l'artefact INVALIDE ${file} (manifeste absent/discordant)"
      rm -f "$file" "${file}.manifest"
      continue
    fi
    kept=$((kept + 1))
    if [ "$kept" -gt "$max_count" ]; then
      log "élagage: ${file}"
      rm -f "$file" "${file}.manifest"
    fi
  done < <(ls -1t ${BACKUP_DIR}/${pattern} 2>/dev/null || true)
}

# Renseigné par dump_one_database / dump_globals, remonté à l'UI en cas d'échec.
FAILURE=""

# Liste des bases à dumper -> DATABASES (virgules). En mode auto, lue dans pg_database ;
# une instance injoignable est un échec de cycle (rien à dumper de toute façon), tracé
# comme tel — jamais un cycle « réussi » qui n'aurait rien sauvegardé.
discover_databases() {
  local list
  if [ "${DATABASES_SETTING,,}" != "auto" ]; then
    DATABASES="$DATABASES_SETTING"
    return 0
  fi
  if ! list="$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$CATALOG_DB" -qAt -v ON_ERROR_STOP=1 -c \
      "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY datname" \
      2>/dev/null | paste -sd, -)"; then
    FAILURE="Découverte des bases impossible (pg_database illisible via ${CATALOG_DB} avec le rôle ${PGUSER}) : aucun dump ce cycle."
    warn "ÉCHEC: ${FAILURE}"
    return 1
  fi
  if [ -z "$list" ]; then
    FAILURE="Aucune base applicative trouvée dans le catalogue de l'instance : rien à dumper."
    warn "ÉCHEC: ${FAILURE}"
    return 1
  fi
  if [ "$list" != "$DATABASES" ]; then
    log "bases de l'instance : ${list}"
  fi
  DATABASES="$list"
  return 0
}

# Dump vérifié d'UNE base -> artefact `<base>_<ts>.dump`. Enregistre lui-même son run
# (statut, taille, durée) : une ligne backup_runs PAR base, succès comme échec.
dump_one_database() {
  local db="$1" max_count="$2" ts="$3"
  local out tmp started duration size
  out="${BACKUP_DIR}/${db}_${ts}.dump"
  # Fichier temporaire d'abord : tant qu'il n'est pas vérifié, il ne porte pas le nom d'un
  # dump — ni compté par la rétention, ni proposé à la restauration, ni « à jour » pour la
  # page « Sauvegardes ». Suffixe .partial : ignoré par les globs de l'API et d'ici.
  tmp="${BACKUP_DIR}/.${db}_${ts}.dump.partial"
  started="$(date +%s)"

  log "dump de ${db} vers ${out}"
  if ! pg_dump -Fc -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$db" -f "$tmp"; then
    FAILURE="pg_dump a échoué pour la base ${db} (voir les journaux du service backup)."
    warn "ÉCHEC: ${FAILURE}"
    rm -f "$tmp"
    duration=$(( $(date +%s) - started ))
    "${SCHEDULE[@]}" record database failed "$FAILURE" \
      --database "$db" --duration "$duration" || true
    return 1
  fi

  if ! verify_dump "$tmp"; then
    FAILURE="Le dump de ${db} est tronqué ou corrompu (pg_restore --list) : il a été supprimé, et AUCUN dump valide n'a été élagué."
    warn "ÉCHEC: ${FAILURE}"
    rm -f "$tmp"
    duration=$(( $(date +%s) - started ))
    "${SCHEDULE[@]}" record database failed "$FAILURE" \
      --database "$db" --duration "$duration" || true
    return 1
  fi

  mv "$tmp" "$out"
  write_manifest "$out" database "$db" "$ts" "pg_restore_list"
  size="$(stat -c %s "$out")"
  duration=$(( $(date +%s) - started ))
  log "ok — dump de ${db} vérifié (${size} octets, ${duration}s)"
  "${SCHEDULE[@]}" record database success "Dump vérifié (pg_restore --list)." \
    --database "$db" --size "$size" --duration "$duration" || true

  # Élaguer seulement maintenant, et seulement CETTE base : jamais sur la foi d'un dump
  # non vérifié, jamais les artefacts des autres bases.
  prune "$max_count" "${db}_*.dump"
  return 0
}

# Rôles + GRANTs de l'instance (une fois par exécution). Mots de passe exclus, c'est
# voulu : ils vivent dans le gestionnaire de secrets, pas sur le volume de sauvegardes.
dump_globals() {
  local max_count="$1" ts="$2"
  local out tmp started duration size
  out="${BACKUP_DIR}/globals_${ts}.sql"
  tmp="${BACKUP_DIR}/.globals_${ts}.sql.partial"
  started="$(date +%s)"

  log "dump des globals (rôles/GRANTs) vers ${out}"
  if ! pg_dumpall --globals-only --no-role-passwords \
      -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -l "$CATALOG_DB" > "$tmp"; then
    FAILURE="pg_dumpall --globals-only a échoué (voir les journaux du service backup)."
    warn "ÉCHEC: ${FAILURE}"
    rm -f "$tmp"
    duration=$(( $(date +%s) - started ))
    "${SCHEDULE[@]}" record database failed "$FAILURE" \
      --database globals --duration "$duration" || true
    return 1
  fi

  if ! verify_globals "$tmp"; then
    FAILURE="Le dump des globals est illisible : il a été supprimé."
    warn "ÉCHEC: ${FAILURE}"
    rm -f "$tmp"
    duration=$(( $(date +%s) - started ))
    "${SCHEDULE[@]}" record database failed "$FAILURE" \
      --database globals --duration "$duration" || true
    return 1
  fi

  mv "$tmp" "$out"
  write_manifest "$out" globals globals "$ts" "pg_dumpall_header"
  size="$(stat -c %s "$out")"
  duration=$(( $(date +%s) - started ))
  log "ok — globals vérifiés (${size} octets)"
  "${SCHEDULE[@]}" record database success "Globals de l'instance (sans mots de passe)." \
    --database globals --size "$size" --duration "$duration" || true

  prune "$max_count" "globals_*.sql"
  return 0
}

# Copie hors site de TOUS les artefacts vérifiés du volume (pas seulement ceux du cycle :
# un envoi raté hier part aujourd'hui). Code 3 = bucket non configuré : rien à faire, on ne
# crie pas. Tout autre échec est remonté dans FAILURE — mais n'annule évidemment pas les
# dumps locaux, déjà écrits et vérifiés.
sync_offsite() {
  local summary status=0
  summary="$("${OFFSITE[@]}" sync database)" || status=$?
  case "$status" in
    0) log "copie hors site : ${summary}"; OFFSITE_RESULT="hors site: ok (${summary})"; return 0 ;;
    3) OFFSITE_RESULT=""; return 0 ;;
    *)
      FAILURE="La copie hors site (S3) a échoué : ${summary:-voir les journaux du service backup}. Les dumps locaux sont bons ; le prochain cycle réessaie."
      warn "ÉCHEC: ${FAILURE}"
      OFFSITE_RESULT="hors site: ÉCHEC — ${summary:-?}"
      return 1
      ;;
  esac
}

# Un cycle complet : toutes les bases + les globals, puis la copie hors site. Statuts
# INDÉPENDANTS (l'échec d'une base ne saute pas les suivantes) ; retourne un échec si au
# moins un artefact — ou la copie hors site — a échoué. AGG_MESSAGE résume le cycle pour
# le run agrégé d'une sauvegarde forcée.
AGG_MESSAGE=""
OFFSITE_RESULT=""
run_cycle() {
  local max_count ts db ok=1 results=()
  FAILURE=""
  OFFSITE_RESULT=""
  if ! discover_databases; then
    AGG_MESSAGE="ÉCHEC — ${FAILURE}"
    "${SCHEDULE[@]}" record database failed "$FAILURE" --database discovery || true
    return 1
  fi
  max_count="$("${SCHEDULE[@]}" get db_backup_max_count)"
  ts="$(date -u +%Y%m%d-%H%M%S)"

  for db in ${DATABASES//,/ }; do
    if dump_one_database "$db" "$max_count" "$ts"; then
      results+=("${db}: ok")
    else
      results+=("${db}: ÉCHEC — ${FAILURE}")
      ok=0
    fi
  done

  if dump_globals "$max_count" "$ts"; then
    results+=("globals: ok")
  else
    results+=("globals: ÉCHEC — ${FAILURE}")
    ok=0
  fi

  # Après les dumps, jamais avant : on ne copie que des artefacts vérifiés et manifestés.
  if ! sync_offsite; then
    ok=0
  fi
  [ -n "$OFFSITE_RESULT" ] && results+=("$OFFSITE_RESULT")

  AGG_MESSAGE="$(printf '%s; ' "${results[@]}")"
  AGG_MESSAGE="${AGG_MESSAGE%; }"
  [ "$ok" = 1 ]
}

discover_databases || warn "démarrage sans liste de bases — nouvelle tentative à chaque cycle"
log "service démarré; cron=$("${SCHEDULE[@]}" get db_backup_cron) cible=${PGHOST}:${PGPORT} bases=${DATABASES:-?} (${DATABASES_SETTING})"

# Un déploiement neuf (ou une base nouvellement créée sur l'instance) ne doit pas rester
# sans protection jusqu'au premier tick — avec une cadence hebdomadaire, cela ferait
# jusqu'à sept jours sans le moindre dump. On vérifie base PAR base.
FIRST_MAX="$("${SCHEDULE[@]}" get db_backup_max_count)"
FIRST_TS="$(date -u +%Y%m%d-%H%M%S)"
NEED_GLOBALS=0
for db in ${DATABASES//,/ }; do
  if [ -z "$(ls -1 "${BACKUP_DIR}/${db}_"*.dump 2>/dev/null || true)" ]; then
    log "aucun dump de ${db} sur le volume — on en prend un tout de suite"
    dump_one_database "$db" "$FIRST_MAX" "$FIRST_TS" || true
    NEED_GLOBALS=1
  fi
done
if [ "$NEED_GLOBALS" = 1 ] && [ -z "$(ls -1 "${BACKUP_DIR}/globals_"*.sql 2>/dev/null || true)" ]; then
  dump_globals "$FIRST_MAX" "$FIRST_TS" || true
fi
# Et un rattrapage hors site au démarrage : un conteneur redéployé après une panne réseau
# ne doit pas attendre le prochain tick pour pousser ce qui manque dans le bucket.
sync_offsite || true

while true; do
  # Bloque jusqu'à ce que la minute courante corresponde au CRON stocké dans app_settings,
  # relu pendant l'attente : raccourcir la cadence depuis l'UI s'applique immédiatement.
  # Retourne aussi quand un admin force une sauvegarde depuis la page « Sauvegardes » — le
  # run mis en file est réclamé ici et son id imprimé, pour rendre compte à l'UI.
  RUN_ID="$("${SCHEDULE[@]}" wait db_backup_cron database)"

  if run_cycle; then
    STATUS=success
  else
    STATUS=failed
  fi

  # Chaque base a déjà laissé SA ligne backup_runs (dump_one_database / dump_globals).
  # S'y ajoute le BILAN AGRÉGÉ du cycle — la seule ligne que le bouton « Sauvegarder
  # maintenant » reflète (services/backup_runs.latest_run), pour qu'un « globals : ok »
  # écrit en dernier ne masque jamais l'échec d'une autre base du même cycle. Forcée :
  # on clôt le run réclamé ; planifiée : on écrit une ligne agrégée équivalente.
  if [ -n "$RUN_ID" ]; then
    "${SCHEDULE[@]}" finish "$RUN_ID" "$STATUS" ${AGG_MESSAGE:+"$AGG_MESSAGE"} || true
  else
    "${SCHEDULE[@]}" record database "$STATUS" ${AGG_MESSAGE:+"$AGG_MESSAGE"} || true
  fi
done

#!/bin/bash
# Sauvegarde PostgreSQL périodique, vérifiée, avec rétention (cahier §21.4).
#
# La cadence (`db_backup_cron`) et le nombre de dumps conservés (`db_backup_max_count`) ne
# sont PAS figés dans l'environnement du conteneur : ils vivent dans la table `app_settings`
# et s'éditent depuis la page « Paramètres ». Ce script les redemande à l'application
# (`app.maintenance.schedule`) avant chaque cycle, donc une cadence changée dans l'UI
# s'applique sans redéploiement. Les valeurs du .env ne sont que les défauts.
#
# Les photos et bulletins des membres vivent sur le disque (MEDIA_ROOT), pas dans Postgres :
# chaque dump est du texte pur, léger. Voir scripts/media_backup.sh pour les médias, et
# scripts/restore.sh pour la restauration (dump + snapshot média APPARIÉ).
#
# ── bash, pas sh ──────────────────────────────────────────────────────────────────────
# L'image est `python:3.12-slim` (Debian) : /bin/sh y est **dash**, qui ne connaît pas
# `set -o pipefail`. Or ce script pipe pg_dump dans gzip. Sans pipefail, `if pg_dump … |
# gzip > "$OUT"` teste le statut de **gzip** — qui réussit toujours, même en compressant
# les zéro octet d'un pg_dump mort en cours de route. Résultat historique : un `.sql.gz`
# gzip-valide, non vide (74 octets), d'horodatage frais, rapporté « ok » à l'UI... et la
# rétention qui élague un VRAI dump derrière lui. Huit pannes silencieuses et il ne restait
# que des dumps tronqués. D'où : bash + pipefail, ET une vérification d'intégrité du dump
# AVANT de le conserver et AVANT d'élaguer quoi que ce soit.
set -euo pipefail

BACKUP_DIR="/backups"
PGHOST="${PGHOST:-postgres}"
DB_USER="${POSTGRES_USER:-etic}"
DB_NAME="${POSTGRES_DB:-etic}"
SCHEDULE=(python -m app.maintenance.schedule)

# pg_dump lit le mot de passe dans PGPASSWORD.
export PGPASSWORD="${POSTGRES_PASSWORD:-etic}"

# Marqueur écrit par pg_dump sur la dernière ligne d'un dump COMPLET. Son absence signe une
# troncature — c'est le seul contrôle qui distingue « archive gzip lisible » de « sauvegarde
# restaurable ». `services/system.py` applique exactement le même test côté API.
END_MARKER='-- PostgreSQL database dump complete'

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

# Vérifie qu'un fichier est une sauvegarde RESTAURABLE : archive gzip intègre (`gzip -t`)
# ET marqueur de fin de pg_dump présent. Les deux sont nécessaires : un dump tronqué reste
# très souvent une archive gzip parfaitement valide.
verify_dump() {
  local file="$1" tail_bytes
  [ -s "$file" ] || { warn "vérification: ${file} est vide"; return 1; }
  if ! gzip -t "$file" 2>/dev/null; then
    warn "vérification: ${file} n'est pas une archive gzip intègre"
    return 1
  fi
  # Substitution de commande plutôt qu'un pipe vers `grep -q` : grep quitterait dès la
  # correspondance trouvée, gzip prendrait un SIGPIPE, et `pipefail` transformerait cette
  # réussite en échec. `tail` lit tout son flux, donc rien ne casse le tuyau.
  tail_bytes="$(gzip -cd "$file" 2>/dev/null | tail -c 4096)" || {
    warn "vérification: ${file} n'a pas pu être décompressé intégralement"
    return 1
  }
  if ! grep -qF -- "$END_MARKER" <<< "$tail_bytes"; then
    warn "vérification: ${file} ne porte pas le marqueur de fin de pg_dump (dump TRONQUÉ)"
    return 1
  fi
  return 0
}

# Empreinte à côté du dump : permet à restore.sh de contrôler l'intégrité sans tout
# décompresser, et d'APPARIER le dump avec le snapshot média le plus proche (voir M2 /
# restore.sh). Écrit seulement après une vérification réussie : un manifeste = un dump bon.
write_manifest() {
  local file="$1" ts="$2"
  {
    echo "kind=database"
    echo "database=${DB_NAME}"
    echo "taken_at_utc=${ts}"
    echo "file=$(basename "$file")"
    echo "size_bytes=$(stat -c %s "$file")"
    echo "sha256=$(sha256sum "$file" | cut -d' ' -f1)"
    echo "verified=gzip+pg_dump_end_marker"
  } > "${file}.manifest"
}

# N'élague QUE des dumps vérifiés, et seulement quand il en reste assez de bons.
prune() {
  local max_count="$1"
  # Défensif : `get` imprime sur stdout et le logger écrit sur stderr (core/logging), mais
  # une valeur non numérique ferait exploser `tail -n +N` — on préfère ne pas élaguer.
  if ! [[ "$max_count" =~ ^[0-9]+$ ]] || [ "$max_count" -lt 1 ]; then
    warn "rétention illisible (« ${max_count} ») — élagage annulé par précaution"
    return 0
  fi

  # On ne compte, et on ne conserve, QUE les dumps qui passent la vérification. Un dump
  # tronqué n'occupe pas un « emplacement » de rétention : il est supprimé sans compter,
  # sinon il pousserait un bon dump hors de la fenêtre — c'est exactement le mécanisme qui
  # détruisait les sauvegardes valides.
  local kept=0 file
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    if ! verify_dump "$file"; then
      warn "élagage: suppression du dump INVALIDE ${file}"
      rm -f "$file" "${file}.manifest"
      continue
    fi
    kept=$((kept + 1))
    if [ "$kept" -gt "$max_count" ]; then
      log "élagage: ${file}"
      rm -f "$file" "${file}.manifest"
    fi
  done < <(ls -1t "${BACKUP_DIR}/${DB_NAME}-"*.sql.gz 2>/dev/null || true)
}

# Renseigné par run_dump, remonté à l'UI en cas d'échec.
FAILURE=""

run_dump() {
  FAILURE=""
  local max_count ts out tmp
  max_count="$("${SCHEDULE[@]}" get db_backup_max_count)"
  ts="$(date -u +%Y%m%d-%H%M%S)"
  out="${BACKUP_DIR}/${DB_NAME}-${ts}.sql.gz"
  # On écrit d'abord un fichier temporaire : tant qu'il n'est pas vérifié, il ne porte pas
  # le nom d'un dump et ne peut donc ni être compté par la rétention, ni être proposé à la
  # restauration, ni faire croire à la page « Sauvegardes » que tout va bien.
  tmp="${BACKUP_DIR}/.${DB_NAME}-${ts}.sql.gz.partial"

  log "dump vers ${out}"
  if ! pg_dump -h "$PGHOST" -U "$DB_USER" "$DB_NAME" | gzip > "$tmp"; then
    # pipefail : ce test voit bien l'échec de pg_dump, pas celui de gzip.
    FAILURE="pg_dump a échoué (voir les journaux du service backup)."
    warn "ÉCHEC: ${FAILURE}"
    rm -f "$tmp"
    return 1
  fi

  if ! verify_dump "$tmp"; then
    FAILURE="Le dump produit est tronqué ou corrompu : il a été supprimé, et AUCUN dump valide n'a été élagué."
    warn "ÉCHEC: ${FAILURE}"
    rm -f "$tmp"
    return 1
  fi

  mv "$tmp" "$out"
  write_manifest "$out" "$ts"
  log "ok — dump vérifié ($(stat -c %s "$out") octets)"

  # Élaguer seulement maintenant : jamais sur la foi d'un dump non vérifié.
  prune "$max_count"
}

log "service démarré; cron=$("${SCHEDULE[@]}" get db_backup_cron) cible=${PGHOST}/${DB_NAME}"

# Un déploiement neuf ne doit pas rester sans protection jusqu'au premier tick — avec une
# cadence hebdomadaire, cela ferait jusqu'à sept jours sans le moindre dump.
if [ -z "$(ls -1 "${BACKUP_DIR}/${DB_NAME}-"*.sql.gz 2>/dev/null || true)" ]; then
  log "aucun dump sur le volume — on en prend un tout de suite"
  run_dump || true
fi

while true; do
  # Bloque jusqu'à ce que la minute courante corresponde au CRON stocké dans app_settings,
  # relu pendant l'attente : raccourcir la cadence depuis l'UI s'applique immédiatement.
  # Retourne aussi quand un admin force une sauvegarde depuis la page « Sauvegardes » — le
  # run mis en file est réclamé ici et son id imprimé, pour rendre compte à l'UI.
  RUN_ID="$("${SCHEDULE[@]}" wait db_backup_cron database)"

  if run_dump; then
    STATUS=success
    MESSAGE=""
  else
    STATUS=failed
    MESSAGE="$FAILURE"
  fi

  # Une sauvegarde PLANIFIÉE laisse désormais exactement la même trace qu'une forcée : ligne
  # `backup_runs` + `ServerEvent` critique en cas d'échec. Auparavant, RUN_ID étant vide sur
  # un tick CRON, `finish` n'était jamais appelé : une sauvegarde planifiée qui échouait ne
  # laissait AUCUNE trace hors stderr, et l'UI n'affichait que les sauvegardes forcées.
  if [ -n "$RUN_ID" ]; then
    "${SCHEDULE[@]}" finish "$RUN_ID" "$STATUS" ${MESSAGE:+"$MESSAGE"} || true
  else
    "${SCHEDULE[@]}" record database "$STATUS" ${MESSAGE:+"$MESSAGE"} || true
  fi
done

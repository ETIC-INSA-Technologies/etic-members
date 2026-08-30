#!/bin/bash
# Sauvegarde média périodique : purge + miroir redondant + snapshots hardlinkés.
#
# Les photos de profil et les bulletins d'adhésion vivent sur le disque (MEDIA_ROOT), sur un
# volume Docker partagé avec le service api. Les dumps Postgres ne les capturent pas (cahier
# §21.4) : sans sauvegarde propre, ils disparaissent à chaque redéploiement.
#
# La cadence (`media_backup_cron`) et le nombre de snapshots conservés
# (`media_backup_max_count`) viennent de la table `app_settings`, éditable depuis la page
# « Paramètres » : ce script les relit avant chaque cycle, sans redéploiement.
#
# Chaque cycle :
#   1. PURGE    — supprime les médias que la base ne référence plus (photo remplacée d'un
#                 membre supprimé, référence effacée…). Voir `app.maintenance.media`.
#   2. MIROIR   — rsync des médias vivants vers /backups/mirror. C'est la copie redondante
#                 toujours présente : complète en permanence, et qui répercute les
#                 suppressions (--delete) pour ne pas grossir indéfiniment.
#   3. SNAPSHOT — copie datée avec --link-dest=mirror. Les fichiers inchangés sont des liens
#                 durs vers le miroir : un snapshot sans changement coûte ~0 octet.
#                 C'est lui, et lui seul, qui donne la récupération à un instant T.
#   4. ÉLAGAGE  — ne garder que les `media_backup_max_count` snapshots les plus récents.
#   5. HORS SITE — chaque snapshot manifesté est archivé (tar.gz), CHIFFRÉ (AES-256-GCM,
#                 clé BACKUP_S3_ENCRYPTION_KEY) et poussé dans le bucket S3 « ETIC Data »
#                 (OVH), même rétention (`app.maintenance.offsite sync media`). Idempotent
#                 et rattrapant. L'échec de la copie fait échouer le cycle (incident) mais
#                 le snapshot local, lui, existe. Bucket non configuré (dev) : sauté.
#
# ── ON NE RESTAURE JAMAIS DEPUIS LE MIROIR ────────────────────────────────────────────
# Le miroir suit les médias VIVANTS. Restaurer un dump de dimanche avec le miroir
# d'aujourd'hui ressuscite les membres supprimés depuis dimanche, avec des
# `profile_picture_url` pointant vers des fichiers que la purge a retirés du miroir entre
# temps : référence cassée, systématiquement. Et toute photo remplacée depuis revient dans
# sa version ACTUELLE (le chemin est `<member_id>.bin`), pas celle du dump.
# Le miroir est une REDONDANCE, pas un point de restauration. `scripts/restore.sh` restaure
# depuis le SNAPSHOT le plus proche du dump, et refuse de faire autrement.
#
# ── bash, pas sh ──────────────────────────────────────────────────────────────────────
# Même raison que scripts/backup.sh : /bin/sh est dash dans python:3.12-slim. Et surtout,
# `set -e` ne rattrapait RIEN ici : `run_cycle` était appelé depuis `if run_cycle;`, ce qui
# désactive errexit dans TOUT le corps de la fonction. Le rsync du snapshot n'était pas
# testé : disque plein → pas de snapshot → « snapshot ok » → succès affiché dans l'UI. Ce
# script ne s'appuie donc plus du tout sur errexit : chaque commande dont le résultat compte
# est testée explicitement, et `fail` porte la cause jusqu'à l'UI.
set -euo pipefail

MEDIA_ROOT="${MEDIA_ROOT:-/app/var/media}"
BACKUP_DIR="/backups"
MIRROR_DIR="${BACKUP_DIR}/mirror"
SNAP_DIR="${BACKUP_DIR}/snapshots"
SCHEDULE=(python -m app.maintenance.schedule)
OFFSITE=(python -m app.maintenance.offsite)
# Archives/chiffrés en transit vers le bucket : sur le volume, hors de snapshots/ (donc
# jamais pris pour un snapshot), nettoyé par le CLI.
export BACKUP_S3_STAGING_DIR="${BACKUP_DIR}/.offsite"

# Contrat avec le « reaper » (app/maintenance/media.py) :
#   0            = ok
#   2            = REFUS d'agir : anomalie détectée (base vide alors que le stock est plein,
#                  plafond de suppression dépassé…). RIEN n'a été supprimé.
#   autre non-nul = erreur d'exécution.
# Le code 2 est le verrou qui empêche une destruction de se propager au miroir : on saute
# ENTIÈREMENT le `rsync --delete` (donc aussi le snapshot) et le cycle est un ÉCHEC.
REAP_REFUSED=2

log()  { echo "[media-backup] $*"; }
warn() { echo "[media-backup] $*" >&2; }

FAILURE=""
fail() { FAILURE="$1"; warn "ÉCHEC: $1"; return 1; }

# Adoption de volume identique à scripts/backup.sh : un volume media_backups existant peut
# encore appartenir à root, et Docker ne réapplique jamais la propriété de l'image dessus.
# Compose nous démarre en uid 0 pour cela, puis on redescend en appuser (10001). MEDIA_ROOT
# n'est pas touché : il est partagé en lecture-écriture avec l'api, qui le possède déjà.
if [ "$(id -u)" = 0 ]; then
  if [ "$(stat -c %u "$BACKUP_DIR")" != 10001 ]; then
    log "adoption du volume ${BACKUP_DIR} appartenant à root"
    chown -R 10001:10001 "$BACKUP_DIR"
  fi
  exec setpriv --reuid=10001 --regid=10001 --init-groups /bin/bash "$0" "$@"
fi

if [ ! -w "$BACKUP_DIR" ]; then
  warn "FATAL: ${BACKUP_DIR} n'est pas accessible en écriture pour l'uid $(id -u)"
  exit 1
fi
mkdir -p "$MIRROR_DIR" "$SNAP_DIR"

# Manifeste du snapshot, écrit à côté (et non dedans : le contenu du snapshot doit rester
# une image fidèle de MEDIA_ROOT, restaurable telle quelle). Il porte l'horodatage et une
# empreinte du contenu, ce qui permet à restore.sh d'APPARIER un snapshot avec un dump et de
# contrôler qu'il n'a pas été altéré. `ls -1d */` et `p.is_dir()` (services/system.py)
# ignorent ces fichiers : ils ne sont jamais pris pour des snapshots.
write_manifest() {
  local snap="$1" ts="$2"
  {
    echo "kind=media_snapshot"
    echo "taken_at_utc=${ts}"
    echo "snapshot=${ts}"
    echo "media_root=${MEDIA_ROOT}"
    echo "file_count=$(find "$snap" -type f | wc -l)"
    echo "total_bytes=$(du -sb "$snap" 2>/dev/null | cut -f1)"
    # Empreinte du contenu (chemin + sha256 de chaque fichier), triée pour être stable.
    echo "content_sha256=$( (cd "$snap" && find . -type f -print0 | sort -z |
        xargs -0 -r sha256sum) | sha256sum | cut -d' ' -f1)"
  } > "${SNAP_DIR}/${ts}.manifest"
}

prune() {
  local keep="$1" old ts
  if ! [[ "$keep" =~ ^[0-9]+$ ]] || [ "$keep" -lt 1 ]; then
    warn "rétention illisible (« ${keep} ») — élagage annulé par précaution"
    return 0
  fi
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    ts="$(basename "$old")"
    log "élagage du snapshot ${ts}"
    rm -rf "$old" "${SNAP_DIR}/${ts}.manifest"
  done < <(ls -1d "${SNAP_DIR}"/*/ 2>/dev/null | sort | head -n "-${keep}" || true)
}

run_cycle() {
  FAILURE=""
  local snapshots ts src_files mirror_files reap_status snap
  snapshots="$("${SCHEDULE[@]}" get media_backup_max_count)"

  # 1. Purge des médias orphelins (ORM de l'app + DATABASE_URL du .env).
  log "purge des médias orphelins"
  reap_status=0
  python -m app.maintenance.media || reap_status=$?
  if [ "$reap_status" -eq "$REAP_REFUSED" ]; then
    # C'EST LE VERROU. Le reaper a détecté une anomalie et n'a RIEN supprimé. Si l'on
    # mirroir-ait quand même, `rsync --delete` propagerait au miroir une destruction que le
    # reaper vient précisément de refuser de faire. On saute donc tout : ni miroir, ni
    # snapshot. Le miroir de la veille reste intact — c'est tout l'intérêt.
    fail "Le nettoyage des médias a REFUSÉ d'agir (anomalie détectée, code ${REAP_REFUSED}) : le miroir et le snapshot sont sautés pour ne pas propager une destruction. Voir les journaux du service media-backup."
    return 1
  fi
  if [ "$reap_status" -ne 0 ]; then
    # Erreur d'exécution du reaper : rien n'a été détruit à tort, la source est intacte.
    # Mirrorer reste sûr et vaut mieux que ne pas sauvegarder ; on crie, et on continue.
    warn "la purge a échoué (code ${reap_status}) — on continue: la source est intacte, la sauvegarde prime"
  fi

  mkdir -p "$MEDIA_ROOT" || { fail "MEDIA_ROOT (${MEDIA_ROOT}) est inaccessible."; return 1; }
  ts="$(date -u +%Y%m%d-%H%M%S)"

  # Garde-fou : `rsync --delete` répercute les suppressions ; une source vide parce que le
  # volume média n'est pas monté EFFACERAIT toute la sauvegarde. On refuse de mirrorer quand
  # les médias vivants sont vides mais que le miroir contient encore des fichiers : la copie
  # redondante reste intacte et une erreur de montage devient une panne bruyante et
  # rattrapable au lieu d'une perte de données silencieuse. (Sur une installation neuve,
  # média vide ⇒ miroir vide : le démarrage normal n'est pas affecté.)
  src_files="$(find "$MEDIA_ROOT" -type f 2>/dev/null | wc -l)"
  mirror_files="$(find "$MIRROR_DIR" -type f 2>/dev/null | wc -l)"
  if [ "$src_files" -eq 0 ] && [ "$mirror_files" -gt 0 ]; then
    fail "ABANDON : les médias vivants sont vides alors que le miroir contient ${mirror_files} fichier(s) — refus d'effacer la sauvegarde (volume non monté ?)."
    return 1
  fi

  # 2. Rafraîchissement du miroir redondant, toujours présent.
  #    --checksum : les photos sont écrasées EN PLACE (`<member_id>.bin`). Une photo
  #    remplacée par une autre de même taille dans la même seconde est invisible pour
  #    l'heuristique taille+mtime de rsync — reproduit — et la sauvegarde garderait
  #    silencieusement l'ancienne image. Le volume média est petit (photos + PDF) : le coût
  #    du checksum est négligeable devant une sauvegarde fausse.
  log "miroir ${MEDIA_ROOT} -> ${MIRROR_DIR}"
  if ! rsync -a --checksum --delete "${MEDIA_ROOT}/" "${MIRROR_DIR}/"; then
    fail "Le rsync du miroir a échoué (disque plein ? volume en lecture seule ?) — snapshot sauté."
    return 1
  fi

  # 3. Snapshot daté, hardlinké contre le miroir (coût ~nul si rien n'a changé).
  #    CE rsync N'ÉTAIT PAS TESTÉ : disque plein → pas de snapshot → « snapshot ok » →
  #    succès affiché dans l'UI. Il l'est maintenant, et son échec fait échouer le cycle.
  snap="${SNAP_DIR}/${ts}"
  log "snapshot ${ts}"
  if ! rsync -a --checksum --delete --link-dest="$MIRROR_DIR" "${MEDIA_ROOT}/" "${snap}/"; then
    fail "Le rsync du snapshot ${ts} a échoué (disque plein ?) — aucun point de restauration n'a été créé pour ce cycle."
    rm -rf "$snap"
    return 1
  fi
  if ! write_manifest "$snap" "$ts"; then
    fail "Le manifeste du snapshot ${ts} n'a pas pu être écrit — snapshot supprimé (un snapshot sans manifeste n'est pas appariable à un dump)."
    rm -rf "$snap" "${SNAP_DIR}/${ts}.manifest"
    return 1
  fi

  # `rsync -a` recopie la mtime du répertoire SOURCE sur la destination : le miroir et le
  # snapshot tout frais prétendraient donc dater de la dernière modification des médias
  # (des semaines plus tôt) au lieu de maintenant. On les horodate à l'instant du cycle,
  # car c'est cette mtime que la page « Sauvegardes » présente comme leur âge — sans quoi
  # la détection de retard se remettrait à mentir. Le snapshot porte aussi la date dans son
  # nom (ce que _snapshot_created_at lit en premier) ; le miroir, lui, n'a que sa mtime.
  touch "$MIRROR_DIR" "$snap"

  log "snapshot ${ts} ok"

  # 4. Élagage : ne garder que les ${snapshots} plus récents. Après le snapshot, jamais avant.
  prune "$snapshots"

  # 5. Copie hors site de tous les snapshots manifestés (rattrape ceux qui manquent).
  sync_offsite || return 1
  return 0
}

# Code 3 = bucket non configuré : rien à faire. Autre échec : le cycle est un échec (le
# snapshot local est là, mais la protection contre la perte de l'hôte, elle, n'y est pas).
sync_offsite() {
  local summary status=0
  summary="$("${OFFSITE[@]}" sync media)" || status=$?
  case "$status" in
    0) log "copie hors site : ${summary}"; return 0 ;;
    3) return 0 ;;
    *) fail "La copie hors site (S3) des snapshots a échoué : ${summary:-voir les journaux du service media-backup}. Le snapshot local existe ; le prochain cycle réessaie." ;;
  esac
}

log "service démarré; cron=$("${SCHEDULE[@]}" get media_backup_cron) media=${MEDIA_ROOT}"

# Le miroir est la garantie de redondance : un déploiement neuf le construit tout de suite
# plutôt que d'attendre le premier tick.
if [ -z "$(ls -1d "${SNAP_DIR}"/*/ 2>/dev/null || true)" ]; then
  log "aucun snapshot sur le volume — cycle immédiat"
  run_cycle || true
fi

while true; do
  # Bloque jusqu'au tick CRON (relu en base pendant l'attente) ou jusqu'à une sauvegarde
  # forcée depuis la page « Sauvegardes ».
  RUN_ID="$("${SCHEDULE[@]}" wait media_backup_cron media)"

  if run_cycle; then
    STATUS=success
    MESSAGE=""
  else
    STATUS=failed
    MESSAGE="${FAILURE:-Le cycle média a échoué — voir les journaux du service media-backup.}"
  fi

  # Planifiée comme forcée : même ligne `backup_runs`, même `ServerEvent` critique en cas
  # d'échec. Un tick CRON ne disparaît plus dans stderr.
  if [ -n "$RUN_ID" ]; then
    "${SCHEDULE[@]}" finish "$RUN_ID" "$STATUS" ${MESSAGE:+"$MESSAGE"} || true
  else
    "${SCHEDULE[@]}" record media "$STATUS" ${MESSAGE:+"$MESSAGE"} || true
  fi
done

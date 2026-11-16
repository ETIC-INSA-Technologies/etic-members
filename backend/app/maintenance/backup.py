"""Le service de sauvegarde d'ETIC Members — UN conteneur, ZÉRO volume de sauvegarde.

Périmètre : TOUTE l'instance mutualisée ETIC Data (une base par application de
l'association, découvertes dans le catalogue) + les médias d'ETIC Members (photos,
bulletins d'adhésion). Destination : le bucket S3 « ETIC Data » (OVH), chiffré côté client
— la SEULE copie qui existe, et celle qui survit à l'hôte (cahier §21.4). Ce module remplace
les anciens ``scripts/backup.sh`` + ``scripts/media_backup.sh`` et leurs volumes
``db_backups`` / ``media_backups`` (miroir + snapshots) : rien ne subsiste sur l'hôte.

    python -m app.maintenance.backup run        # la boucle du service (docker-compose.yml)
    python -m app.maintenance.backup database   # un cycle base de données, tout de suite
    python -m app.maintenance.backup media      # un cycle média, tout de suite
    python -m app.maintenance.backup check      # sonde : identifiants, bucket, droits, clé
    python -m app.maintenance.backup list       # inventaire du bucket (--plain : TSV)

Cycle « database » (cadence ``db_backup_cron``, rétention ``db_backup_max_count`` PAR base) :

1. découverte des bases de l'instance (``pg_database`` via BACKUP_PGDATABASE, hors templates
   et ``postgres`` — MÊME requête que la page « Gestion serveur ») quand
   ``BACKUP_DATABASES=auto`` ; sinon la liste explicite ;
2. pour CHAQUE base : ``pg_dump -Fc`` dans le répertoire de travail → **vérification**
   ``pg_restore --list`` (un dump interrompu laisse un fichier non vide, d'horodatage frais,
   que rien ne distingue à l'œil : seule la TOC le trahit) → manifeste (taille, sha256) →
   chiffrement (``core/backup_crypto``) → envoi → relecture (``HEAD``, taille identique) →
   manifeste déposé **en dernier** (pas de manifeste = pas de sauvegarde) → élagage de SA
   seule cible → une ligne ``backup_runs`` pour cette base ;
3. les globals (``pg_dumpall --globals-only --no-role-passwords`` : rôles/GRANTs, sans mots de
   passe — ils vivent dans le gestionnaire de secrets), même chaîne ;
4. le bilan agrégé du cycle (ligne ``backup_runs`` sans ``database_name``) — c'est LUI que le
   bouton « Sauvegarder maintenant » reflète, pour qu'un « globals : ok » écrit en dernier ne
   masque jamais l'échec d'une autre base.

L'échec d'une base ne saute pas les suivantes, et **n'élague jamais rien** : la cible en
échec garde ses anciennes copies. Un envoi coupé laisse un objet sans manifeste, que le
prochain élagage de la cible retire.

Cycle « media » (cadence ``media_backup_cron``, rétention ``media_backup_max_count``) :

1. purge des orphelins (``app.maintenance.media``) — un REFUS d'agir (anomalie : base vide
   alors que le stock est plein, plafond dépassé) est un échec de cycle et rien n'est
   archivé : intervention humaine ; une simple erreur d'exécution est bruyante mais
   n'empêche pas l'archive (la source est intacte, la sauvegarde prime) ;
2. garde-fous : la sentinelle ``.media-root`` doit être là (sinon le volume n'est pas monté,
   et archiver une arborescence vide en élaguant les bonnes archives serait une perte de
   données SILENCIEUSE) ; refus d'archiver un stock vide alors que la dernière archive du
   bucket contenait des fichiers ;
3. archive ``tar.gz`` complète de MEDIA_ROOT → manifeste (nombre de fichiers, empreinte du
   contenu) → même chaîne chiffrée → élagage. Une archive est COMPLÈTE (pas de liens durs ni
   de miroir dans un bucket) : c'est un point de restauration à elle seule.

Supervision externe : ``app.maintenance.heartbeat`` (signal de vie sortant, optionnel —
``BACKUP_HEARTBEAT_URL``), envoyé par son propre fil et après chaque cycle de ``run``. Les
commandes ponctuelles (``database``, ``media``…) n'envoient aucun signal.

Le service n'utilise QUE le rôle ``etic_backup`` (lecture seule, ``pg_read_all_data``) et
des binaires client PostgreSQL 18 (étage ``pgclient`` du Dockerfile : un client plus ancien
que le serveur refuse de dumper). Répertoire de travail : ``BACKUP_WORK_DIR`` (sinon le tmp
du conteneur), nettoyé après chaque artefact, échec compris.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from app.core.backup_crypto import BackupCryptoError, encrypt_file, parse_key
from app.core.config import settings
from app.core.logging import configure_logging, get_logger
from app.maintenance import heartbeat, schedule
from app.services import backup_storage as storage

logger = get_logger("maintenance.backup")

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_UNCONFIGURED = 3  # stockage non configuré (BACKUP_S3_BUCKET vide) : rien à faire
EXIT_MISCONFIGURED = 4  # réglage invalide (signal de vie) : le service refuse de démarrer

# Temps maximal d'un pg_dump / d'une archive : au-delà, quelque chose est bloqué.
_COMMAND_TIMEOUT = 3600

# La base d'ETIC Members : la seule à laquelle les médias appartiennent (restauration).
MEMBERS_DATABASE = "eticmembers"


class BackupError(RuntimeError):
    """Un artefact n'a pas pu être produit, vérifié ou envoyé. Le message est montré tel
    quel sous le bouton et dans l'incident : il doit se suffire à lui-même."""


def _text(exc: BaseException) -> str:
    return (
        str(exc) if isinstance(exc, (BackupError, BackupCryptoError)) else storage.error_text(exc)
    )


# ── Instance ETIC Data (rôle etic_backup) ─────────────────────────────────────────────────


def _pg_args() -> list[str]:
    return [
        "-h",
        settings.BACKUP_PGHOST,
        "-p",
        str(settings.BACKUP_PGPORT),
        "-U",
        settings.BACKUP_PGUSER,
    ]


def _pg_env() -> dict[str, str]:
    # pg_dump/pg_dumpall lisent le mot de passe dans PGPASSWORD : jamais sur la ligne de
    # commande (visible dans `ps`).
    return {**os.environ, "PGPASSWORD": settings.BACKUP_PGPASSWORD}


def _stderr(res: subprocess.CompletedProcess) -> str:
    err = (res.stderr or b"").decode(errors="replace").strip()
    return err.splitlines()[-1][:300] if err else f"code {res.returncode}"


def discover_databases() -> list[str]:
    """Les bases à dumper : ``BACKUP_DATABASES`` explicite, ou le catalogue de l'instance.

    Lu via ``BACKUP_PGDATABASE`` (une base applicative) : ``etic_backup`` n'a PAS le droit de
    se connecter à ``postgres`` (CONNECT révoqué à l'init, cloisonnement voulu), et
    ``pg_database`` est global. Une instance injoignable ou vide est un échec de cycle —
    jamais un cycle « réussi » qui n'aurait rien sauvegardé.
    """
    if not settings.backup_databases_auto:
        return settings.backup_databases_list
    import psycopg

    from app.services.system import DISCOVERY_SQL

    try:
        with psycopg.connect(
            host=settings.BACKUP_PGHOST,
            port=settings.BACKUP_PGPORT,
            user=settings.BACKUP_PGUSER,
            password=settings.BACKUP_PGPASSWORD,
            dbname=settings.BACKUP_PGDATABASE,
            connect_timeout=15,
        ) as conn:
            names = [str(row[0]) for row in conn.execute(DISCOVERY_SQL).fetchall()]
    except Exception as exc:  # noqa: BLE001 - psycopg lève une famille ouverte
        raise BackupError(
            f"Découverte des bases impossible (pg_database illisible via "
            f"{settings.BACKUP_PGDATABASE} avec le rôle {settings.BACKUP_PGUSER}) : "
            f"{storage.error_text(exc)}. Aucun dump ce cycle."
        ) from exc
    if not names:
        raise BackupError(
            "Aucune base applicative trouvée dans le catalogue de l'instance : rien à dumper."
        )
    return names


# ── Production et vérification des artefacts (fonctions substituables en test) ───────────


def pg_dump(database: str, out: Path) -> None:
    res = subprocess.run(
        ["pg_dump", "-Fc", *_pg_args(), "-d", database, "-f", str(out)],
        env=_pg_env(),
        capture_output=True,
        timeout=_COMMAND_TIMEOUT,
    )
    if res.returncode != 0:
        raise BackupError(f"pg_dump a échoué pour la base {database} : {_stderr(res)}")


def pg_dumpall_globals(out: Path) -> None:
    with open(out, "wb") as fh:
        res = subprocess.run(
            [
                "pg_dumpall",
                "--globals-only",
                "--no-role-passwords",
                *_pg_args(),
                "-l",
                settings.BACKUP_PGDATABASE,
            ],
            env=_pg_env(),
            stdout=fh,
            stderr=subprocess.PIPE,
            timeout=_COMMAND_TIMEOUT,
        )
    if res.returncode != 0:
        raise BackupError(f"pg_dumpall --globals-only a échoué : {_stderr(res)}")


def verify_dump(path: Path) -> None:
    """Un dump custom (-Fc) est RESTAURABLE si ``pg_restore --list`` réussit ET liste des
    entrées. C'est le seul contrôle qui distingue « fichier présent » de « sauvegarde »."""
    if not path.is_file() or path.stat().st_size == 0:
        raise BackupError(f"{path.name} est vide")
    res = subprocess.run(["pg_restore", "--list", str(path)], capture_output=True, timeout=600)
    if res.returncode != 0:
        raise BackupError(
            f"{path.name} : pg_restore --list échoue (dump tronqué ou corrompu) — {_stderr(res)}"
        )
    toc = res.stdout.decode(errors="replace")
    # Des entrées de TOC : lignes « NNN; … », ou à défaut l'en-tête « TOC Entries: N » avec
    # N >= 1 — c'est le cas d'une base VIDE (dev : eticdocs fraîchement créée), dont le dump
    # est valide mais dont aucune entrée n'est « sélectionnée » dans la liste.
    if not re.search(r"^\d+;", toc, re.M) and not re.search(r"^;\s+TOC Entries: [1-9]", toc, re.M):
        raise BackupError(f"{path.name} ne liste aucune entrée — dump vide ou illisible")


def verify_globals(path: Path) -> None:
    """Le SQL de ``pg_dumpall --globals-only`` : en-tête du cluster dump + au moins un rôle."""
    if not path.is_file() or path.stat().st_size == 0:
        raise BackupError(f"{path.name} est vide")
    data = path.read_bytes()
    if b"PostgreSQL database cluster dump" not in data[:4096]:
        raise BackupError(f"{path.name} ne porte pas l'en-tête de pg_dumpall")
    if not re.search(rb"^CREATE ROLE", data, re.M):
        raise BackupError(f"{path.name} ne contient aucun CREATE ROLE")


# ── Envoi, élagage ───────────────────────────────────────────────────────────────────────


@dataclass
class _Storage:
    s3: object
    key: bytes


def _open_storage() -> _Storage:
    """Client + clé, ou une erreur qui dit pourquoi RIEN ne partira (jamais en clair)."""
    if not storage.is_configured():
        raise BackupError(
            "Stockage des sauvegardes non configuré (BACKUP_S3_BUCKET vide) : aucune "
            "sauvegarde possible."
        )
    problem = storage.configuration_problem()
    if problem:
        raise BackupError(f"Stockage des sauvegardes inopérant : {problem}")
    return _Storage(s3=storage.client(), key=parse_key(settings.BACKUP_S3_ENCRYPTION_KEY))


def _work_dir() -> Path:
    root = settings.BACKUP_WORK_DIR.strip() or tempfile.gettempdir()
    d = Path(root) / f"etic-backup-{os.getpid()}"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _artifact_manifest(kind: str, database: str, ts: str, path: Path, verified: str) -> str:
    return (
        f"kind={kind}\ndatabase={database}\ntaken_at_utc={ts}\nfile={path.name}\n"
        f"size_bytes={path.stat().st_size}\nsha256={storage.sha256_file(path)}\n"
        f"verified={verified}\n"
    )


def _upload_verified(s3, local: Path, name: str, *, metadata: dict[str, str]) -> None:
    """Envoie ``local`` sous ``name`` puis relit la taille : un envoi coupé n'est pas une copie."""
    key = storage.full_key(name)
    size = local.stat().st_size
    s3.upload_file(
        str(local),
        storage.bucket(),
        key,
        ExtraArgs={"ContentType": "application/octet-stream", "Metadata": metadata},
    )
    head = s3.head_object(Bucket=storage.bucket(), Key=key)
    if int(head.get("ContentLength", -1)) != size:
        s3.delete_object(Bucket=storage.bucket(), Key=key)
        raise BackupError(
            f"{name} : taille relue {head.get('ContentLength')} ≠ {size} envoyée — objet supprimé"
        )


def push(
    st: _Storage, work: Path, plain: Path, manifest_text: str, obj_name: str, man_name: str
) -> int:
    """Chiffre, envoie, vérifie, puis dépose le manifeste. Retourne la taille chiffrée."""
    enc = work / (plain.name + ".enc")
    try:
        enc_size = encrypt_file(plain, enc, st.key)
        enc_sha = storage.sha256_file(enc)
        _upload_verified(
            st.s3,
            enc,
            obj_name,
            metadata={"encryption": "ETICBKP1-aes256gcm", "sha256-encrypted": enc_sha},
        )
    finally:
        enc.unlink(missing_ok=True)
    manifest = manifest_text.rstrip("\n") + (
        f"\nencrypted_file={obj_name.rsplit('/', 1)[-1]}"
        f"\nencrypted_size_bytes={enc_size}"
        f"\nencrypted_sha256={enc_sha}"
        "\nencryption=ETICBKP1-aes256gcm"
        f"\nuploaded_at_utc={datetime.now(UTC):%Y%m%d-%H%M%S}\n"
    )
    st.s3.put_object(
        Bucket=storage.bucket(),
        Key=storage.full_key(man_name),
        Body=manifest.encode(),
        ContentType="text/plain",
    )
    storage.invalidate_cache()
    return enc_size


def prune(s3, target: str, keep: int) -> list[str]:
    """Ne garde que les ``keep`` artefacts COMPLETS les plus récents de ``target`` ; retire
    aussi ses envois incomplets (objet sans manifeste, manifeste sans objet) — appelé juste
    après un envoi réussi de cette cible, donc rien n'y est en cours. Les autres cibles ne
    sont jamais touchées : une base disparue de l'instance garde ses copies."""
    if keep < 1:
        logger.warning("rétention illisible (%r) pour %s — élagage annulé", keep, target)
        return []
    objects = storage.list_objects(force=True, s3=s3)
    cat = storage.build_catalogue(objects)
    mine = cat.for_target(target)  # du plus récent au plus ancien
    doomed = [a for a in mine if a.complete][keep:] + [a for a in mine if not a.complete]
    names = [n for a in doomed for n in (a.key, a.manifest_key)]
    payloads = {a.name for a in mine}
    for o in objects:  # manifestes orphelins (objet jamais arrivé)
        d = storage.describe(o.name)
        if d and d["manifest"] and d["target"] == target and d["artifact"] not in payloads:
            names.append(o.name)
    for name in names:
        s3.delete_object(Bucket=storage.bucket(), Key=storage.full_key(name))
        logger.info("élagage %s : %s", target, name)
    if names:
        storage.invalidate_cache()
    return names


def _retention(key: str) -> int:
    try:
        return int(schedule.effective(key))
    except (TypeError, ValueError):
        return 0


def _close(target: str, run_id: uuid.UUID | None, ok: bool, message: str) -> None:
    """Le bilan du cycle : clôture du run forcé, ou ligne agrégée d'un tick CRON."""
    status = "success" if ok else "failed"
    (logger.info if ok else logger.error)("cycle %s %s — %s", target, status, message)
    if run_id is not None:
        schedule.report(run_id, status, message)
    else:
        schedule.record(target, status, message)


# ── Cycle « database » ───────────────────────────────────────────────────────────────────


def _database_artifact(st: _Storage, work: Path, name: str, ts: str, keep: int) -> str | None:
    """Dump vérifié + envoi d'UNE base (ou des globals). Rend None en cas de succès, sinon
    le message d'échec — après avoir laissé SA ligne backup_runs dans les deux cas."""
    started = time.monotonic()
    is_globals = name == storage.GLOBALS_TARGET
    plain = work / (f"globals_{ts}.sql" if is_globals else f"{name}_{ts}.dump")
    logger.info("dump de %s", name)
    try:
        if is_globals:
            pg_dumpall_globals(plain)
            verify_globals(plain)
            manifest = _artifact_manifest("globals", name, ts, plain, "pg_dumpall_header")
        else:
            pg_dump(name, plain)
            verify_dump(plain)
            manifest = _artifact_manifest("database", name, ts, plain, "pg_restore_list")
        size = plain.stat().st_size
        obj_name, man_name = storage.db_object_names(plain.name)
        enc_size = push(st, work, plain, manifest, obj_name, man_name)
    except Exception as exc:  # noqa: BLE001 - toute cause d'échec doit laisser sa trace
        message = _text(exc)
        logger.error("ÉCHEC %s : %s", name, message)
        schedule.record(
            "database",
            "failed",
            message,
            database_name=name,
            duration_seconds=time.monotonic() - started,
        )
        return message
    finally:
        plain.unlink(missing_ok=True)
    duration = time.monotonic() - started
    logger.info(
        "ok — %s vérifié et envoyé (%d octets, %d chiffrés, %.1fs)", name, size, enc_size, duration
    )
    schedule.record(
        "database",
        "success",
        "Vérifié (pg_dumpall header)." if is_globals else "Dump vérifié (pg_restore --list).",
        database_name=name,
        size_bytes=size,
        duration_seconds=duration,
    )
    # Élaguer seulement maintenant, et seulement CETTE cible : jamais sur la foi d'un dump
    # non vérifié, jamais les artefacts des autres bases.
    try:
        prune(st.s3, name, keep)
    except Exception as exc:  # noqa: BLE001 - une copie en trop n'est pas une sauvegarde en moins
        logger.warning("élagage de %s impossible (%s) — au prochain cycle", name, _text(exc))
    return None


def run_database_cycle(run_id: uuid.UUID | None = None) -> bool:
    """Toutes les bases + les globals. Statuts INDÉPENDANTS ; échec si au moins un artefact
    a échoué. Retourne le succès du cycle."""
    ts = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    try:
        st = _open_storage()
        databases = discover_databases()
    except Exception as exc:  # noqa: BLE001
        _close("database", run_id, False, f"ÉCHEC — {_text(exc)}")
        return False
    keep = _retention("db_backup_max_count")
    logger.info("cycle database %s : bases=%s", ts, ",".join(databases))
    work = _work_dir()
    results: list[str] = []
    ok = True
    try:
        for name in [*databases, storage.GLOBALS_TARGET]:
            failure = _database_artifact(st, work, name, ts, keep)
            results.append(f"{name}: ok" if failure is None else f"{name}: ÉCHEC — {failure}")
            ok = ok and failure is None
    finally:
        shutil.rmtree(work, ignore_errors=True)
        storage.invalidate_cache()
    _close("database", run_id, ok, "; ".join(results))
    return ok


# ── Cycle « media » ──────────────────────────────────────────────────────────────────────


def _reap_orphans() -> None:
    """Purge des médias que la base ne référence plus. Un REFUS (anomalie) est fatal au
    cycle ; une erreur d'exécution ne l'est pas."""
    from app.core.db import SessionLocal
    from app.maintenance.media import ReapRefused, reap_orphans

    try:
        with SessionLocal() as db:
            deleted, freed = reap_orphans(db)
        logger.info("purge des médias : %d orphelin(s) supprimé(s), %d octets", deleted, freed)
    except ReapRefused as exc:
        raise BackupError(
            f"Le nettoyage des médias a REFUSÉ d'agir (anomalie détectée : {exc}). Aucune "
            "archive prise ce cycle — intervention humaine requise."
        ) from exc
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "purge des médias impossible (%s) — on continue : la source est intacte, la "
            "sauvegarde prime",
            exc,
        )


def _guard_media_root(root: Path, st: _Storage) -> None:
    from app.services.files import MEDIA_SENTINEL

    if not root.is_dir() or not (root / MEDIA_SENTINEL).exists():
        raise BackupError(
            f"MEDIA_ROOT ({root}) sans sentinelle {MEDIA_SENTINEL} : volume média non monté "
            "(ou mauvais chemin) — refus d'archiver une arborescence qui n'est pas le stock."
        )
    live = sum(1 for p in root.rglob("*") if p.is_file() and p.name != MEDIA_SENTINEL)
    if live:
        return
    # Stock vide : normal sur une installation neuve, suspect si la dernière archive
    # contenait des fichiers (la sentinelle comprise, d'où le « > 1 »).
    newest = storage.build_catalogue(storage.list_objects(force=True, s3=st.s3)).newest_complete(
        storage.MEDIA_TARGET
    )
    if newest is None:
        return
    previous = storage.read_manifest(newest, s3=st.s3).get("file_count", "")
    if previous.isdigit() and int(previous) > 1:
        raise BackupError(
            f"ABANDON : les médias vivants sont vides alors que la dernière archive "
            f"({newest.name}) contenait {previous} fichier(s) — refus d'archiver et d'élaguer "
            "(volume non monté ?)."
        )


def _archive_media(root: Path, archive: Path) -> tuple[int, int]:
    """Archive complète de MEDIA_ROOT (sentinelle comprise : elle revient à la restauration).
    Retourne (nombre de fichiers, octets en clair)."""
    count = total = 0
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(root, arcname=".")
    for p in root.rglob("*"):
        if p.is_file():
            count += 1
            total += p.stat().st_size
    return count, total


def run_media_cycle(run_id: uuid.UUID | None = None) -> bool:
    ts = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    root = Path(settings.MEDIA_ROOT)
    work = _work_dir()
    ok = False
    try:
        st = _open_storage()
        _reap_orphans()
        _guard_media_root(root, st)
        archive = work / f"{ts}{storage.MEDIA_ARCHIVE_SUFFIX}"
        logger.info("archive des médias %s (%s)", ts, root)
        count, total = _archive_media(root, archive)
        manifest = (
            f"kind=media_snapshot\ntaken_at_utc={ts}\nsnapshot={ts}\nmedia_root={root}\n"
            f"file_count={count}\ntotal_bytes={total}\n"
            f"content_sha256={storage.content_sha256(root)}\n"
            f"archive={archive.name}\narchive_size_bytes={archive.stat().st_size}\n"
            f"archive_sha256={storage.sha256_file(archive)}\n"
        )
        obj_name, man_name = storage.media_object_names(ts)
        enc_size = push(st, work, archive, manifest, obj_name, man_name)
        message = f"Archive {ts} : {count} fichier(s), {total} octets ({enc_size} chiffrés)."
        ok = True
        try:
            prune(st.s3, storage.MEDIA_TARGET, _retention("media_backup_max_count"))
        except Exception as exc:  # noqa: BLE001
            logger.warning("élagage des archives média impossible (%s)", _text(exc))
    except Exception as exc:  # noqa: BLE001
        message = _text(exc)
    finally:
        shutil.rmtree(work, ignore_errors=True)
        storage.invalidate_cache()
    _close("media", run_id, ok, message)
    return ok


# ── Boucle du service ────────────────────────────────────────────────────────────────────

_TARGETS: list[tuple[str | None, str]] = [
    ("database", "db_backup_cron"),
    ("media", "media_backup_cron"),
]


def _bootstrap(hb: heartbeat.Heartbeat | None = None) -> None:
    """Un déploiement neuf (ou une base nouvellement créée sur l'instance) ne doit pas rester
    sans protection jusqu'au premier tick — avec une cadence hebdomadaire, cela ferait
    jusqu'à sept jours sans le moindre dump. On vérifie cible PAR cible dans le bucket."""
    try:
        st = _open_storage()
    except BackupError as exc:
        logger.error("%s — le service attend ; toute sauvegarde échouera d'ici là.", exc)
        return
    cat = storage.catalogue(force=True, s3=st.s3)
    if not cat.reachable:
        logger.error("bucket injoignable au démarrage (%s) — on réessaie à chaque cycle", cat.error)
        return
    try:
        databases = discover_databases()
    except BackupError as exc:
        logger.error("%s", exc)
        databases = []
    missing = [d for d in [*databases, storage.GLOBALS_TARGET] if cat.newest_complete(d) is None]
    if databases and missing:
        logger.info("aucune sauvegarde de %s dans le bucket — cycle immédiat", ", ".join(missing))
        _run_cycle("database", None, hb)
    if cat.newest_complete(storage.MEDIA_TARGET) is None:
        logger.info("aucune archive média dans le bucket — cycle immédiat")
        _run_cycle("media", None, hb)


def _run_cycle(target: str, run_id: uuid.UUID | None, hb: heartbeat.Heartbeat | None) -> bool:
    """Un cycle de ``target``, puis le signal de vie qui en reflète l'issue."""
    ok = run_database_cycle(run_id) if target == "database" else run_media_cycle(run_id)
    if hb is not None:
        hb.backup_finished(target, ok)
    return ok


def _announce_heartbeat(hb: heartbeat.Heartbeat) -> None:
    """Dit au démarrage ce que fait le signal de vie — sans jamais citer ses URL."""
    if hb.enabled:
        logger.info(
            "signal de vie activé : toutes les %d s et après chaque sauvegarde (échec %s)",
            hb.interval,
            "signalé" if hb.fail_url else "signalé par l'absence de signal",
        )
    elif settings.BACKUP_HEARTBEAT_FAIL_URL.strip():
        logger.warning(
            "BACKUP_HEARTBEAT_FAIL_URL est renseignée sans BACKUP_HEARTBEAT_URL : "
            "signal de vie désactivé"
        )


def serve() -> int:
    logger.info(
        "service démarré ; instance=%s:%s bucket=%s bases=%s",
        settings.BACKUP_PGHOST,
        settings.BACKUP_PGPORT,
        storage.bucket() or "(non configuré)",
        settings.BACKUP_DATABASES,
    )
    hb = heartbeat.Heartbeat.from_settings()
    _announce_heartbeat(hb)
    hb.start()  # avant le bootstrap : le signal bat aussi pendant un premier cycle long
    _bootstrap(hb)
    while True:
        for target, run_id in schedule.wait_for_any(_TARGETS):
            _run_cycle(target, run_id, hb)


# ── Outils opérateur ─────────────────────────────────────────────────────────────────────


def check(s3=None) -> str:
    """Sonde de bout en bout : identifiants, bucket, droits d'écriture, clé de chiffrement."""
    st = _open_storage()
    s3 = s3 or st.s3
    cat = storage.build_catalogue(storage.list_objects(force=True, s3=s3))
    probe = storage.full_key(f"_probe/{uuid.uuid4()}")
    s3.put_object(Bucket=storage.bucket(), Key=probe, Body=b"etic-members backup probe\n")
    try:
        body = s3.get_object(Bucket=storage.bucket(), Key=probe)["Body"].read()
        if body != b"etic-members backup probe\n":
            raise BackupError("la sonde relue diffère de la sonde écrite")
    finally:
        s3.delete_object(Bucket=storage.bucket(), Key=probe)
    complete = sum(1 for a in cat.artifacts if a.complete)
    return (
        f"OK — bucket {storage.bucket()} ({settings.BACKUP_S3_ENDPOINT_URL.strip()}) : "
        f"lecture/écriture/suppression vérifiées, clé de chiffrement valide, "
        f"{complete} sauvegarde(s) complète(s) ({len(cat.artifacts) - complete} incomplète(s))."
    )


def list_bucket(*, plain: bool = False, s3=None) -> None:
    """Inventaire du bucket. ``plain`` : une ligne TSV par artefact
    (cible, nom, horodatage, complet, taille chiffrée, envoyé le)."""
    st = _open_storage()
    cat = storage.build_catalogue(storage.list_objects(force=True, s3=s3 or st.s3))
    for a in cat.artifacts:
        if plain:
            print(
                f"{a.target}\t{a.name}\t{a.timestamp}\t{'yes' if a.complete else 'no'}"
                f"\t{a.size_bytes}\t{a.uploaded_at:%Y-%m-%dT%H:%M:%SZ}"
            )
        else:
            state = "complet" if a.complete else "INCOMPLET (envoi interrompu)"
            when = f"{a.uploaded_at:%Y-%m-%d %H:%M}"
            print(f"{when}  {a.size_bytes:>12}  {a.target:<14} {a.name}  {state}")
    for o in cat.foreign:
        if plain:
            print(f"?\t{o.name}\t\tno\t{o.size}\t{o.last_modified:%Y-%m-%dT%H:%M:%SZ}")
        else:
            print(f"{o.last_modified:%Y-%m-%d %H:%M}  {o.size:>12}  {'(étranger)':<14} {o.name}")


def main(argv: list[str]) -> int:
    configure_logging()
    parser = argparse.ArgumentParser(prog="python -m app.maintenance.backup", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("run")
    sub.add_parser("database")
    sub.add_parser("media")
    sub.add_parser("check")
    p_list = sub.add_parser("list")
    p_list.add_argument("--plain", action="store_true")
    args = parser.parse_args(argv)

    try:
        if args.command == "run":
            problem = settings.backup_heartbeat_problem()
            if problem:
                logger.error("configuration refusée, le service ne démarre pas : %s", problem)
                print(f"ÉCHEC : {problem}")
                return EXIT_MISCONFIGURED
            return serve()
        if args.command == "database":
            return EXIT_OK if run_database_cycle() else EXIT_FAILED
        if args.command == "media":
            return EXIT_OK if run_media_cycle() else EXIT_FAILED
        if not storage.is_configured():
            print("Stockage des sauvegardes non configuré (BACKUP_S3_BUCKET vide).")
            return EXIT_UNCONFIGURED
        if args.command == "check":
            print(check())
        else:
            list_bucket(plain=args.plain)
        return EXIT_OK
    except (BackupError, BackupCryptoError) as exc:
        logger.error("%s", exc)
        print(f"ÉCHEC : {exc}")
        return EXIT_FAILED
    except Exception as exc:  # noqa: BLE001 - boto3 lève une famille d'exceptions ouverte
        logger.error("%s", storage.error_text(exc))
        print(f"ÉCHEC : {storage.error_text(exc)}")
        return EXIT_FAILED


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

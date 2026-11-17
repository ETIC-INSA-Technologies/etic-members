"""System introspection for the "Gestion serveur" page: health metrics, the inventory
of the backups — read from the S3 bucket, the only place they exist — and of the internal
media storage.

Everything here is read-only and stdlib-based (no psutil): load average and memory come
from the OS, disks (system and media, one entry per distinct disk) from ``os.statvfs``,
the database size from ``pg_database_size`` (PostgreSQL only). The bucket is read through
``services/backup_storage`` (boto3, listage en cache 60 s) and degrades — ``available:
False`` + the error — instead of failing the page when the endpoint does not answer.

Disposition des sauvegardes : voir ``services/backup_storage.py``. Cadences et rétentions
viennent de ``app_settings`` — les mêmes lignes que le service backup obéit — donc la page
décrit toujours la cadence réellement en vigueur.

**La fraîcheur n'est pas la validité.** Un envoi interrompu laisse dans le bucket un objet
chiffré non vide, d'horodatage frais, sans manifeste. Le service backup ne dépose le
manifeste QU'APRÈS avoir vérifié l'artefact (``pg_restore --list``) et relu l'objet envoyé :
un artefact sans manifeste n'est PAS une sauvegarde. Toute décision de fraîcheur ne regarde
donc que les artefacts COMPLETS, datés par l'horodatage porté par leur nom (l'instant du
dump, pas celui de l'envoi).

**Vue par base ET agrégat.** Le service backup sauvegarde toute l'instance ETIC Data : la
fraîcheur se mesure PAR base (``supervised_databases`` + les globals), et l'agrégat n'est au
vert que si toutes les bases sont à jour — une base jamais sauvegardée le laisse « inconnu »,
jamais « à jour ».
"""

from __future__ import annotations

import os
import platform
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import Request
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core import cron
from app.core.config import settings
from app.core.errors import forbidden, not_found
from app.core.logging import get_logger
from app.models import Member, ServerEvent
from app.services import (
    app_settings,
    audit,
    backup_runs,
    backup_storage,
    cpu_history,
    rbac,
    server_events,
)
from app.services.backup_storage import GLOBALS_TARGET, MEDIA_TARGET, Catalogue
from app.services.files import (
    _FORM_SUBDIR,
    _PHOTO_SUBDIR,
    _download_filename,
    _sniff_photo_content_type,
)

logger = get_logger("app.system")

# Imported at app startup (router -> service), so this is the process start time.
_PROCESS_STARTED = time.time()

# Slack between a scheduled instant and the moment we call the backup late: it covers
# the job's own runtime (dump + chiffrement + envoi) plus clock skew, so a backup still in
# flight never raises an alarm.
_OVERDUE_GRACE = timedelta(hours=2)


def _is_overdue(last: datetime | None, cron_expr: str) -> bool | None:
    """Whether the last *complete* backup predates the run the schedule expected by now.

    - ``True``  : la cadence attendait une sauvegarde plus récente — ou l'expression CRON
      est impossible / illisible, auquel cas plus AUCUNE sauvegarde ne partira jamais.
      Une expression qui ne se déclenche jamais est une alarme, pas une inconnue.
    - ``None``  : aucune sauvegarde complète trouvée pour l'instant (installation neuve) —
      affiché comme tel, sans alarme.
    - ``False`` : à jour.
    """
    if not cron.is_reachable(cron_expr):
        return True
    if last is None:
        return None
    try:
        expected = cron.previous_occurrence(cron_expr, datetime.now(UTC) - _OVERDUE_GRACE)
    except cron.CronError:  # pragma: no cover - déjà couvert par is_reachable
        return True
    return last < expected


def _next_run_at(cron_expr: str) -> datetime | None:
    try:
        return cron.next_run_at(cron_expr)
    except cron.CronError:
        return None


def _memory_info() -> dict[str, int | None]:
    """Total/available RAM from /proc/meminfo (Linux); None elsewhere."""
    total = available = None
    try:
        with open("/proc/meminfo") as fh:
            for line in fh:
                if line.startswith("MemTotal:"):
                    total = int(line.split()[1]) * 1024
                elif line.startswith("MemAvailable:"):
                    available = int(line.split()[1]) * 1024
                if total is not None and available is not None:
                    break
    except OSError:
        pass
    return {"total_bytes": total, "available_bytes": available}


def _db_metrics(db: Session) -> dict[str, Any]:
    """Reachability + latency, and size/connections on PostgreSQL."""
    engine_name = db.get_bind().dialect.name
    info: dict[str, Any] = {
        "engine": engine_name,
        "reachable": False,
        "latency_ms": None,
        "size_bytes": None,
        "active_connections": None,
    }
    try:
        started = time.perf_counter()
        db.execute(text("SELECT 1"))
        info["latency_ms"] = round((time.perf_counter() - started) * 1000, 2)
        info["reachable"] = True
    except Exception:
        logger.exception("Database health probe failed")
        return info

    if engine_name == "postgresql":
        try:
            info["size_bytes"] = db.execute(
                text("SELECT pg_database_size(current_database())")
            ).scalar_one()
            info["active_connections"] = db.execute(
                text("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()")
            ).scalar_one()
        except Exception:  # metrics are best-effort; reachability already known
            logger.exception("Failed to collect PostgreSQL size/connection metrics")
    return info


# ── Sauvegardes ─────────────────────────────────────────────────────────────────────────

# Bases du catalogue qui ne sont pas des bases applicatives : jamais dumpées. MÊME requête
# côté service backup (app.maintenance.backup.discover_databases) : le service et la page
# voient les mêmes bases.
DISCOVERY_SQL = (
    "SELECT datname FROM pg_database "
    "WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY datname"
)
_DISCOVERY_SQL = text(DISCOVERY_SQL)


def supervised_databases(db: Session, catalogue: Catalogue | None = None) -> tuple[list[str], str]:
    """Les bases de l'instance à dumper et à surveiller, et d'où vient cette liste.

    - ``BACKUP_DATABASES`` explicite → cette liste (source ``env``) ;
    - ``auto`` (défaut) → le catalogue de l'instance (source ``instance``) : même requête
      que le service backup, donc le service et la page voient les mêmes bases — une base
      créée sur l'instance apparaît ici sans redéploiement ;
    - instance injoignable, ou pas un PostgreSQL (tests, dev SQLite) → les bases dont le
      bucket porte au moins un artefact (source ``bucket``) : en panne de base, on continue
      de surveiller ce qu'on sait exister — c'est précisément là qu'un retard compte.
    """
    if not settings.backup_databases_auto:
        return settings.backup_databases_list, "env"
    try:
        if db.get_bind().dialect.name == "postgresql":
            return [str(name) for name in db.execute(_DISCOVERY_SQL).scalars()], "instance"
    except Exception as exc:  # noqa: BLE001 - la supervision doit survivre à l'instance
        logger.warning("découverte des bases impossible (%s) — repli sur le bucket", exc)
    cat = catalogue if catalogue is not None else backup_storage.catalogue()
    return cat.databases(), "bucket"


def _db_backup_statuses(
    cron_expr: str, databases: list[str], cat: Catalogue
) -> tuple[list[dict[str, Any]], bool | None]:
    """Fraîcheur PAR base de l'instance ETIC Data, et verdict agrégé.

    Retourne ``(statuts, overdue_agrégé)`` où chaque statut décrit une base supervisée
    (``databases`` + les globals) : dernière sauvegarde complète, retard vis-à-vis de la
    cadence, nombre et taille des artefacts dans le bucket. L'agrégat « ETIC Data » n'est
    au vert que si TOUTES les bases sont à jour : un seul retard le fait basculer, une base
    jamais sauvegardée le laisse inconnu.
    """
    statuses: list[dict[str, Any]] = []
    for name in [*databases, GLOBALS_TARGET]:
        artifacts = cat.for_target(name)
        newest = cat.newest_complete(name)
        last_at = newest.taken_at if newest else None
        statuses.append(
            {
                "name": name,
                "count": len(artifacts),
                "total_size_bytes": sum(a.size_bytes for a in artifacts),
                "last_size_bytes": newest.size_bytes if newest else None,
                "last_backup_at": last_at,
                "overdue": _is_overdue(last_at, cron_expr),
            }
        )

    verdicts = [s["overdue"] for s in statuses]
    aggregated: bool | None
    if any(v is True for v in verdicts):
        aggregated = True
    elif any(v is None for v in verdicts):
        aggregated = None  # au moins une base jamais sauvegardée : inconnu, pas « à jour »
    else:
        aggregated = False
    return statuses, aggregated


def _usage(st: os.statvfs_result) -> dict[str, int]:
    """Mêmes calculs que ``shutil.disk_usage``, depuis un ``statvfs`` déjà lu."""
    return {
        "total_bytes": st.f_blocks * st.f_frsize,
        "used_bytes": (st.f_blocks - st.f_bfree) * st.f_frsize,
        "free_bytes": st.f_bavail * st.f_frsize,
    }


def _disk_usage(path: str | Path) -> dict[str, int]:
    return _usage(os.statvfs(path))


def _disks() -> list[dict[str, Any]]:
    """Un relevé par disque distinct parmi ceux que l'application occupe : celui du système
    (``/`` du conteneur) et celui des médias (``MEDIA_ROOT``, un volume).

    En production, le volume des médias est sur un second disque : mesurer ``/`` seul
    l'ignorait. Deux chemins sur un même disque n'en font qu'un relevé, qui porte les deux
    rôles. Le critère est ``f_fsid`` : ``/`` d'un conteneur est un overlay au ``st_dev``
    propre, mais son ``statfs`` rend l'identifiant du système de fichiers sous-jacent (vérifié
    sur le VPS). ``st_dev`` sert de secours là où ``f_fsid`` vaut 0 (non fourni).

    ``/`` rend le disque qui porte la couche inscriptible du conteneur, qui dépend du stockage
    de Docker : sur le VPS (images containerd sous ``/var/lib/containerd``), le disque système,
    tandis que les volumes (médias, mais aussi la base ETIC Data) sont sur le second disque.

    Volume des médias absent ou illisible : le disque système seul, sans rôle « médias »
    usurpé ; la page Stockage signale déjà l'absence (``available: False``), et l'instantané
    ne doit pas échouer pour autant.
    """
    sys_st = os.statvfs("/")
    try:
        media = Path(settings.MEDIA_ROOT)
        media_st = os.statvfs(media) if media.is_dir() else None
        same = media_st is not None and (
            (sys_st.f_fsid != 0 and sys_st.f_fsid == media_st.f_fsid)
            or os.stat("/").st_dev == os.stat(media).st_dev
        )
    except OSError:  # montage défaillant (EIO, droits) : on ne le mesure pas
        media_st, same = None, False
    if same:
        return [{"roles": ["system", "media"], **_usage(sys_st)}]
    disks: list[dict[str, Any]] = [{"roles": ["system"], **_usage(sys_st)}]
    if media_st is not None:
        disks.append({"roles": ["media"], **_usage(media_st)})
    return disks


def _last_db_backup_at(cat: Catalogue) -> datetime | None:
    """Horodatage de la sauvegarde de base COMPLÈTE la plus récente, toutes bases confondues."""
    return max(
        (a.taken_at for a in cat.artifacts if a.complete and a.target != MEDIA_TARGET),
        default=None,
    )


def _last_media_backup_at(cat: Catalogue) -> datetime | None:
    newest = cat.newest_complete(MEDIA_TARGET)
    return newest.taken_at if newest else None


def storage_status(cat: Catalogue) -> dict[str, Any]:
    """Ce que la page montre du bucket lui-même : configuration, joignabilité, contenu."""
    complete = [a for a in cat.artifacts if a.complete]
    return {
        "configured": backup_storage.is_configured(),
        "problem": backup_storage.configuration_problem(),
        "endpoint_url": settings.BACKUP_S3_ENDPOINT_URL.strip() or None,
        "bucket": backup_storage.bucket() or None,
        "prefix": backup_storage.prefix() or None,
        "encrypted": True,
        "reachable": cat.reachable,
        "error": cat.error,
        "checked_at": cat.checked_at,
        "artifact_count": len(complete),
        "incomplete_count": len(cat.artifacts) - len(complete),
        "total_size_bytes": sum(a.size_bytes for a in cat.artifacts),
        "last_upload_at": max((a.uploaded_at for a in cat.artifacts), default=None),
        "foreign": [
            {"key": o.name, "size_bytes": o.size, "last_modified": o.last_modified}
            for o in cat.foreign
        ],
    }


def collect_metrics(db: Session) -> dict[str, Any]:
    """One readable snapshot: app, system, database, incidents, backup freshness."""
    # Avant de compter les incidents ouverts : une panne de sauvegarde silencieuse doit en
    # devenir un, et être comptée dans le même instantané.
    check_backup_health(db)

    load = cpu_history.read_loadavg()  # la même lecture que la courbe de la page

    # Open incidents by level + volume of the last 24h (server_events table).
    open_by_level = dict(
        db.execute(
            select(ServerEvent.level, func.count())
            .where(ServerEvent.resolved.is_(False))
            .group_by(ServerEvent.level)
        ).all()
    )
    last_24h = db.execute(
        select(func.count())
        .select_from(ServerEvent)
        .where(ServerEvent.created_at >= datetime.now(UTC) - timedelta(hours=24))
    ).scalar_one()

    live = app_settings.get_all(db)  # the cadences an admin set, not the .env defaults
    cat = backup_storage.catalogue()
    databases, _source = supervised_databases(db, cat)
    last_media = _last_media_backup_at(cat)

    return {
        "generated_at": datetime.now(UTC),
        "app": {
            "environment": settings.APP_ENV,
            "python_version": platform.python_version(),
            "uptime_seconds": int(time.time() - _PROCESS_STARTED),
        },
        "system": {
            "cpu_count": os.cpu_count(),
            "load_1m": load[0] if load else None,
            "load_5m": load[1] if load else None,
            "load_15m": load[2] if load else None,
            "memory": _memory_info(),
            "disks": _disks(),
        },
        "database": _db_metrics(db),
        "incidents": {
            "open_critical": open_by_level.get("critical", 0),
            "open_error": open_by_level.get("error", 0),
            "open_warning": open_by_level.get("warning", 0),
            "last_24h": last_24h,
        },
        "backups": {
            # Le bucket est le seul lieu des sauvegardes : non configuré = aucune sauvegarde.
            "storage_configured": backup_storage.is_configured(),
            "storage_reachable": cat.reachable if backup_storage.is_configured() else None,
            "last_db_backup_at": _last_db_backup_at(cat),
            # Agrégat ETIC Data : au vert seulement si TOUTES les bases sont à jour.
            "db_backup_overdue": (
                _db_backup_statuses(str(live["db_backup_cron"]), databases, cat)[1]
                if cat.reachable
                else None
            ),
            "last_media_backup_at": last_media,
            "media_backup_overdue": (
                _is_overdue(last_media, live["media_backup_cron"]) if cat.reachable else None
            ),
        },
    }


def db_backups_inventory(db: Session, cat: Catalogue) -> dict[str, Any]:
    cron_expr = app_settings.get_value(db, "db_backup_cron")
    info: dict[str, Any] = {
        # False : bucket non configuré, mal configuré ou injoignable — la page montre
        # alors l'état du stockage (``storage``), pas un inventaire vide.
        "available": cat.reachable,
        "max_count": app_settings.get_value(db, "db_backup_max_count"),
        "cron": cron_expr,
        "next_run_at": _next_run_at(cron_expr),
        "count": 0,
        "total_size_bytes": 0,
        "last_backup_at": None,
        "overdue": None,
        # Statut PAR base de l'instance ETIC Data (bases supervisées + globals) : le front
        # n'a rien à deviner, le back expose la fraîcheur de chaque base ET l'agrégat.
        "databases": [],
        # D'où vient la liste des bases supervisées : "instance" (catalogue, mode auto),
        # "env" (BACKUP_DATABASES explicite) ou "bucket" (repli, instance injoignable).
        "databases_source": None,
        # Last forced run (« Sauvegarder maintenant »), so the page can show it still
        # pending/running and report a failure the bucket alone cannot reveal.
        "last_run": backup_runs.run_summary(backup_runs.latest_run(db, "database")),
        "backups": [],
    }
    if not info["available"]:
        return info

    artifacts = [a for a in cat.artifacts if a.target != MEDIA_TARGET]
    info["backups"] = [
        {
            "name": a.name,
            "database": a.target,
            "taken_at": a.taken_at,
            "uploaded_at": a.uploaded_at,
            "size_bytes": a.size_bytes,
            # Un objet sans manifeste est un envoi interrompu : il existe, sa date est
            # fraîche, mais il ne restaurera rien. C'est ce champ qui permet à la page de
            # dire lequel.
            "complete": a.complete,
        }
        for a in artifacts
    ]
    info["count"] = len(artifacts)
    info["total_size_bytes"] = sum(a.size_bytes for a in artifacts)
    # La fraîcheur se mesure sur la dernière sauvegarde COMPLÈTE : un envoi interrompu a un
    # horodatage frais et ferait passer le badge au vert alors qu'il n'y a rien à restaurer.
    info["last_backup_at"] = _last_db_backup_at(cat)
    databases, info["databases_source"] = supervised_databases(db, cat)
    info["databases"], info["overdue"] = _db_backup_statuses(str(cron_expr), databases, cat)
    return info


def media_backups_inventory(db: Session, cat: Catalogue) -> dict[str, Any]:
    cron_expr = app_settings.get_value(db, "media_backup_cron")
    info: dict[str, Any] = {
        "available": cat.reachable,
        "cron": cron_expr,
        "next_run_at": _next_run_at(cron_expr),
        "max_count": app_settings.get_value(db, "media_backup_max_count"),
        "count": 0,
        "total_size_bytes": 0,
        "last_backup_at": None,
        "overdue": None,
        "last_run": backup_runs.run_summary(backup_runs.latest_run(db, "media")),
        "archives": [],
    }
    if not info["available"]:
        return info

    archives = cat.for_target(MEDIA_TARGET)
    # Les manifestes en UN lot : la page affiche le nombre de fichiers de chaque archive, et
    # les lire un par un ferait attendre autant d'allers-retours qu'il y a d'archives.
    manifests = backup_storage.read_manifests(archives)
    rows = []
    for a in archives:
        count = manifests[a.name].get("file_count", "")
        rows.append(
            {
                "name": a.name,
                "taken_at": a.taken_at,
                "uploaded_at": a.uploaded_at,
                "size_bytes": a.size_bytes,
                "file_count": int(count) if count.isdigit() else None,
                "complete": a.complete,
            }
        )
    info["archives"] = rows
    info["count"] = len(archives)
    info["total_size_bytes"] = sum(a.size_bytes for a in archives)
    info["last_backup_at"] = _last_media_backup_at(cat)
    info["overdue"] = _is_overdue(info["last_backup_at"], cron_expr)
    return info


# Surveillance des sauvegardes, indépendante de la page : une sauvegarde en retard, un
# artefact incomplet, une cadence impossible ou un bucket injoignable deviennent des
# ``ServerEvent`` critiques dès leur détection, sans attendre qu'un admin ouvre la page.
# Appelé par la page (metrics + overview) et par la boucle d'attente du service backup
# (toutes les 10 min) — la surveillance ne dépend donc pas de la survie de l'API, ni
# l'inverse.
_HEALTH_CHECK_MIN_INTERVAL = 600.0  # s — ne pas réécrire le même incident à chaque poll
# ``None`` = jamais contrôlé, et c'est le seul sentinelle correct : ``time.monotonic()``
# compte depuis le DÉMARRAGE DE LA MACHINE. Un 0.0 initial voudrait donc dire « contrôlé à
# l'instant du boot », ce qui SAUTE le premier contrôle pendant les dix premières minutes de
# vie de l'hôte — exactement le moment où l'on veut savoir si les sauvegardes vont bien.
_last_health_check: float | None = None


def _has_open_backup_event(db: Session, message: str) -> bool:
    return (
        db.execute(
            select(ServerEvent.id)
            .where(ServerEvent.source == "backup")
            .where(ServerEvent.message == message)
            .where(ServerEvent.resolved.is_(False))
            .limit(1)
        ).first()
        is not None
    )


def check_backup_health(db: Session, *, force: bool = False) -> list[str]:
    """Détecte les pannes silencieuses de la sauvegarde et les transforme en incidents.

    Anomalies, toutes invisibles avant : (1) une expression CRON impossible — plus aucune
    sauvegarde ne partira jamais ; (2) un stockage non configuré (en production),
    inopérant ou injoignable — plus aucune sauvegarde n'existe nulle part ; (3) la dernière
    sauvegarde complète d'une base (ou des médias) est plus ancienne que ce que la cadence
    exigeait ; (4) le dernier artefact d'une cible est incomplet — l'envoi a été coupé.

    Idempotent : tant qu'un incident identique est ouvert, il n'en crée pas un second.
    Retourne les messages émis (pour les tests).
    """
    global _last_health_check
    now = time.monotonic()
    if (
        not force
        and _last_health_check is not None
        and now - _last_health_check < _HEALTH_CHECK_MIN_INTERVAL
    ):
        return []
    _last_health_check = now

    live = app_settings.get_all(db)
    emitted: list[str] = []

    def raise_incident(message: str, detail: str) -> None:
        if _has_open_backup_event(db, message):
            return
        server_events.record(level="critical", source="backup", message=message, detail=detail)
        emitted.append(message)

    cron_ok: dict[str, bool] = {}
    for key, label in (("db_backup_cron", "base de données"), ("media_backup_cron", "médias")):
        # La valeur BRUTE (ligne app_settings, sinon .env), pas la valeur effective :
        # ``get_all`` masque silencieusement une cadence illisible en retombant sur le
        # défaut. Ce repli protège le service — mais personne n'en est averti, et la page
        # affiche une cadence que l'exploitant n'a jamais saisie. C'est ici qu'on le dit.
        raw = str(app_settings.raw_value(db, key))
        expr = str(live[key])
        cron_ok[key] = cron.is_reachable(raw)
        if not cron_ok[key]:
            raise_incident(
                f"Cadence de sauvegarde impossible ({label})",
                f"L'expression CRON configurée, « {raw} », est syntaxiquement correcte mais "
                "ne se déclenche JAMAIS (par ex. le 30 février) : telle quelle, plus aucune "
                f"sauvegarde ne partirait. La cadence de repli « {expr} » s'applique en "
                "attendant. Corrigez la valeur dans « Paramètres ».",
            )

    # Le bucket est le SEUL lieu des sauvegardes : non configuré = aucune sauvegarde.
    # Toléré en développement (pas de bucket sur un poste), dénoncé en production.
    if not backup_storage.is_configured():
        if settings.is_production:
            raise_incident(
                "Stockage des sauvegardes non configuré",
                "BACKUP_S3_BUCKET est vide : le service backup ne peut RIEN sauvegarder — il "
                "n'existe plus de volume de sauvegarde sur l'hôte. Renseignez BACKUP_S3_* et "
                "BACKUP_S3_ENCRYPTION_KEY (voir .env.example).",
            )
        return emitted
    problem = backup_storage.configuration_problem()
    if problem:
        raise_incident(
            "Stockage des sauvegardes inopérant (configuration)",
            f"{problem} Aucune sauvegarde ne part tant que ce n'est pas corrigé : le "
            "service backup refuse d'envoyer quoi que ce soit en clair.",
        )
        return emitted
    cat = backup_storage.catalogue()
    if not cat.reachable:
        raise_incident(
            "Stockage des sauvegardes injoignable",
            f"Le bucket « {backup_storage.bucket()} » "
            f"({settings.BACKUP_S3_ENDPOINT_URL.strip()}) ne répond pas : {cat.error}. "
            "Aucune sauvegarde ne peut être prise ni restaurée tant que ça dure.",
        )
        return emitted

    databases, _source = supervised_databases(db, cat)
    if cron_ok["db_backup_cron"]:
        # Un verdict PAR base de l'instance ETIC Data — l'échec d'une base ne doit pas se
        # cacher derrière la fraîcheur d'une autre.
        statuses, _aggregated = _db_backup_statuses(str(live["db_backup_cron"]), databases, cat)
        for status in statuses:
            if status["overdue"] is True:
                raise_incident(
                    f"Sauvegarde en retard (base de données — {status['name']})",
                    "Aucune sauvegarde complète plus récente que l'occurrence attendue par la "
                    f"cadence « {live['db_backup_cron']} ». Service de sauvegarde arrêté, dumps "
                    "en échec, ou envois interrompus — voir ses journaux.",
                )
    if cron_ok["media_backup_cron"]:
        if _is_overdue(_last_media_backup_at(cat), str(live["media_backup_cron"])) is True:
            raise_incident(
                "Sauvegarde en retard (médias)",
                "Aucune archive média complète plus récente que l'occurrence attendue par la "
                f"cadence « {live['media_backup_cron']} ». Service de sauvegarde arrêté, "
                "archive en échec, ou envoi interrompu — voir ses journaux.",
            )

    # Dernier artefact de CHAQUE cible : un envoi interrompu d'eticdocs ne doit pas passer
    # inaperçu parce qu'un dump d'eticmembers, plus récent, est lui complet.
    for name in [*databases, GLOBALS_TARGET, MEDIA_TARGET]:
        artifacts = cat.for_target(name)
        if artifacts and not artifacts[0].complete:
            label = "médias" if name == MEDIA_TARGET else name
            raise_incident(
                f"Dernière sauvegarde incomplète ({label})",
                f"« {artifacts[0].name} » est dans le bucket sans son manifeste : l'envoi a "
                "été interrompu (réseau, conteneur arrêté). L'objet existe, sa date est "
                "fraîche, mais il n'est PAS restaurable. Le prochain cycle réussi le retire.",
            )
    return emitted


def backups_overview(db: Session) -> dict[str, Any]:
    # A forced run whose service never answered would otherwise stay "en cours" forever
    # (and keep the button disabled): time it out before reporting it.
    backup_runs.sweep_stale(db)
    check_backup_health(db)
    cat = backup_storage.catalogue()
    return {
        "generated_at": datetime.now(UTC),
        "storage": storage_status(cat),
        "database": db_backups_inventory(db, cat),
        "media": media_backups_inventory(db, cat),
    }


# On-disk layout (services/files.py): MEDIA_ROOT/photos/<member_id>.bin and
# MEDIA_ROOT/membership_forms/<member_id>.pdf. New media kinds must be added here.
_STORAGE_KINDS: tuple[tuple[str, str], ...] = (
    ("photo", _PHOTO_SUBDIR),
    ("membership_form", _FORM_SUBDIR),
)


def _photo_content_type(path: Path) -> str | None:
    """Sniff the real photo format from the magic bytes (files are stored as .bin)."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(16)
    except OSError:
        return None
    return _sniff_photo_content_type(head)


def storage_inventory(db: Session) -> dict[str, Any]:
    """Every file in the internal media store (MEDIA_ROOT), joined with the member
    that owns it and whether the database still references it.

    Statuses:
    - ``referenced``: a member row still points at the file (normal case);
    - ``orphan``: no live reference — the media reaper will delete it on its next run;
    - ``temp``: in-progress atomic-write temp file (transient, normally short-lived).
    """
    root = Path(settings.MEDIA_ROOT)
    available = root.is_dir()
    info: dict[str, Any] = {
        "generated_at": datetime.now(UTC),
        "available": available,
        "directory": str(root),
        "total_count": 0,
        "total_size_bytes": 0,
        "photos": {"count": 0, "size_bytes": 0},
        "membership_forms": {"count": 0, "size_bytes": 0},
        # Le disque où sont les fichiers, pas celui du système (un autre en production).
        "disk": _disk_usage(root if available else "/"),
        "files": [],
    }
    if not info["available"]:
        return info

    entries: list[dict[str, Any]] = []
    member_ids: set[uuid.UUID] = set()
    for kind, subdir in _STORAGE_KINDS:
        directory = root / subdir
        if not directory.is_dir():
            continue
        for path in directory.iterdir():
            if not path.is_file():
                continue
            try:
                st = path.stat()
            except OSError:
                continue
            is_temp = path.name.startswith(".") and path.name.endswith(".tmp")
            member_id: uuid.UUID | None = None
            if not is_temp:
                try:
                    member_id = uuid.UUID(path.stem)
                except ValueError:
                    pass
            if member_id:
                member_ids.add(member_id)
            if is_temp:
                content_type = None
            elif kind == "photo":
                content_type = _photo_content_type(path)
            else:
                content_type = "application/pdf"
            entries.append(
                {
                    "kind": kind,
                    "filename": path.name,
                    "size_bytes": st.st_size,
                    "modified_at": datetime.fromtimestamp(st.st_mtime, tz=UTC),
                    "content_type": content_type,
                    "member_id": member_id,
                    "member_label": None,
                    "member_account_type": None,
                    "status": "temp" if is_temp else "orphan",
                }
            )

    members = (
        {m.id: m for m in db.execute(select(Member).where(Member.id.in_(member_ids))).scalars()}
        if member_ids
        else {}
    )
    for entry in entries:
        member = members.get(entry["member_id"]) if entry["member_id"] else None
        if member is None:
            continue
        entry["member_label"] = member.display_label
        entry["member_account_type"] = member.account_type
        # Show the same human-readable name as the download (files.py), instead of the
        # opaque on-disk UUID. Orphans without a member row keep their raw disk name.
        entry["filename"] = _download_filename(
            member, kind=entry["kind"], content_type=entry["content_type"]
        )
        # Same referenced-ness rule as the media reaper (maintenance/media.py).
        url = member.profile_picture_url if entry["kind"] == "photo" else member.membership_form_url
        if entry["status"] != "temp" and url:
            entry["status"] = "referenced"

    entries.sort(key=lambda e: e["modified_at"], reverse=True)
    info["files"] = entries
    info["total_count"] = len(entries)
    info["total_size_bytes"] = sum(e["size_bytes"] for e in entries)
    for kind, key in (("photo", "photos"), ("membership_form", "membership_forms")):
        kind_entries = [e for e in entries if e["kind"] == kind]
        info[key] = {
            "count": len(kind_entries),
            "size_bytes": sum(e["size_bytes"] for e in kind_entries),
        }
    return info


def storage_file(
    db: Session,
    *,
    kind: str,
    member_id: uuid.UUID,
    actor: Member,
    request: Request | None = None,
) -> tuple[Path, str, str]:
    """Resolve a stored media file (keyed on disk by the member UUID stem) for inline
    preview in the storage tab.

    Returns ``(path, content_type, download_filename)``. Works for orphan files too —
    those whose owning member row is gone — in which case the raw on-disk name is used.
    Journalised like the member-facing document endpoints (files.py): documents yes, photos
    no, and deduped — see ``files.get_photo_file``.

    **Un bulletin d'adhésion exige AUSSI ``members.manage``.** ``system.manage`` est un rôle
    d'infrastructure (metrics, volumes, incidents) ; il ne donne aucun droit sur les données
    nominatives. Or le bulletin d'adhésion est une pièce signée qui porte adresse, date de
    naissance et signature : servir ce document sur la seule foi de ``system.manage``
    laissait un administrateur « serveur » aspirer les pièces de tous les membres depuis
    l'onglet « Stockage », sans passer par le contrôle d'accès des documents. Le chemin de
    suppression exigeait déjà les deux droits (``delete_storage_file``) : la lecture
    s'aligne dessus. Les photos, elles, restent accessibles (elles sont déjà servies
    largement).
    """
    subdirs = dict(_STORAGE_KINDS)
    subdir = subdirs.get(kind)
    if subdir is None:
        raise not_found("Type de fichier inconnu.")

    if kind == "membership_form" and not rbac.has_permission(
        db, actor.id, "eticmembers.members.manage"
    ):
        raise forbidden(
            "Permission insuffisante pour consulter un bulletin d'adhésion "
            "(document nominatif signé).",
            required_permission="eticmembers.members.manage",
        )

    root = Path(settings.MEDIA_ROOT)
    if kind == "photo":
        path = root / subdir / f"{member_id}.bin"
        content_type = _photo_content_type(path) or "application/octet-stream"
    else:
        path = root / subdir / f"{member_id}.pdf"
        content_type = "application/pdf"

    if not path.is_file():
        raise not_found("Fichier introuvable.")

    member = db.get(Member, member_id)
    filename = (
        _download_filename(member, kind=kind, content_type=content_type)
        if member is not None
        else path.name
    )

    if kind != "photo":
        audit.record_deduped(
            db,
            actor_member_id=actor.id,
            action="member.storage_file.accessed",
            resource_type="member",
            resource_id=member_id,
            new_value={"kind": kind},
            request=request,
        )
    return path, content_type, filename


def delete_storage_file(
    db: Session,
    *,
    kind: str,
    member_id: uuid.UUID,
    actor: Member,
    request: Request | None = None,
) -> dict[str, Any]:
    """Permanently delete a stored media file from the storage tab.

    Deleting an **orphan** (unreferenced) file is pure maintenance — the same thing the
    media reaper does automatically, only immediately. Deleting a file a member row
    still **references** also removes that member's document, so it requires the stronger
    ``members.manage`` right and clears the reference to keep the database consistent (no
    dangling URL pointing at a missing file). The action is journalised.
    """
    subdirs = dict(_STORAGE_KINDS)
    subdir = subdirs.get(kind)
    if subdir is None:
        raise not_found("Type de fichier inconnu.")

    root = Path(settings.MEDIA_ROOT)
    path = root / subdir / (f"{member_id}.bin" if kind == "photo" else f"{member_id}.pdf")
    if not path.is_file():
        raise not_found("Fichier introuvable.")

    member = db.get(Member, member_id)
    url_attr = "profile_picture_url" if kind == "photo" else "membership_form_url"
    referenced = member is not None and getattr(member, url_attr) is not None

    if referenced:
        if not rbac.has_permission(db, actor.id, "eticmembers.members.manage"):
            raise forbidden(
                "Permission insuffisante pour supprimer un fichier encore référencé par un membre.",
                required_permission="eticmembers.members.manage",
            )
        old_url = getattr(member, url_attr)
        setattr(member, url_attr, None)
        db.flush()
        audit.record(
            db,
            actor_member_id=actor.id,
            action=f"member.{'photo' if kind == 'photo' else 'membership_form'}.deleted",
            resource_type="member",
            resource_id=member_id,
            old_value={url_attr: old_url},
            new_value={url_attr: None},
            request=request,
        )
    else:
        audit.record(
            db,
            actor_member_id=actor.id,
            action="storage.file.deleted",
            resource_type="member",
            resource_id=member_id,
            new_value={"kind": kind},
            request=request,
        )

    # Unlink last: if it raises, get_db rolls back the reference change above so the
    # filesystem and database stay consistent.
    path.unlink()
    return {
        "deleted": True,
        "kind": kind,
        "member_id": str(member_id),
        "was_referenced": referenced,
    }

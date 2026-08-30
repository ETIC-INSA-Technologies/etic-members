"""System introspection for the "Gestion serveur" page: health metrics, an
inventory of the backup volumes and of the internal media storage.

Everything here is read-only and stdlib-based (no psutil): load average and
memory come from the OS, disk from ``shutil.disk_usage``, the database size from
``pg_database_size`` (PostgreSQL only). Filesystem scans of the backup volumes
are defensive — a missing mount (local dev, misconfigured compose) degrades to
``available: False`` instead of erroring.

Backup layout (see docker-compose.yml + scripts/):
- DB dumps:   ``DB_BACKUPS_DIR/<base>_YYYYMMDD-HHMMSS.dump`` (pg_dump -Fc, un par base de
              l'instance ETIC Data — découvertes dans le catalogue, élagués par base)
              ``DB_BACKUPS_DIR/globals_YYYYMMDD-HHMMSS.sql`` (rôles/GRANTs de l'instance,
              pg_dumpall --globals-only, un par exécution)
              ``DB_BACKUPS_DIR/<artefact>.manifest`` (empreinte, écrit APRÈS vérification)
- Media:      ``MEDIA_BACKUPS_DIR/mirror/`` (full copy, always current)
              ``MEDIA_BACKUPS_DIR/snapshots/YYYYMMDD-HHMMSS/`` (hardlinked)
- Hors site : bucket S3 (``services/offsite.py``) — copie chiffrée des deux volumes,
              inventoriée ici (présence, manifeste, taille chiffrée attendue) et surveillée
              par ``check_backup_health``.

Cadences and retention counts are read from ``app_settings`` — the same rows the backup
services obey — so the page always describes the schedule that is actually in force.

**La fraîcheur n'est pas la validité.** Un `pg_dump` interrompu laisse derrière lui un
fichier non vide, d'horodatage frais, que rien ne distingue à l'œil : la page le verrait
« à jour » (badge vert) alors qu'il ne contient rien. Toute décision de fraîcheur passe
donc par ``_dump_is_valid`` et un dump qui ne passe pas la vérification n'est PAS une
sauvegarde. Ce conteneur n'embarque pas de client PostgreSQL : la vérification
``pg_restore --list`` est faite par le service backup, qui n'écrit le ``.manifest``
QU'APRÈS l'avoir réussie. Côté API, un artefact est valide si son manifeste existe et que
taille + sha256 correspondent toujours au fichier : manifeste absent = jamais vérifié ;
empreinte différente = altéré depuis.

**Vue par base ET agrégat.** Le service backup sauvegarde toute l'instance ETIC Data :
la fraîcheur se mesure PAR base (``supervised_databases`` + les globals), et l'agrégat n'est
au vert que si toutes les bases sont à jour — une base jamais sauvegardée le laisse
« inconnu », jamais « à jour ».
"""

from __future__ import annotations

import hashlib
import os
import platform
import re
import shutil
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import Request
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core import cron
from app.core.backup_crypto import encrypted_size
from app.core.config import settings
from app.core.errors import forbidden, not_found
from app.core.logging import get_logger
from app.models import Member, ServerEvent
from app.services import app_settings, audit, backup_runs, offsite, rbac, server_events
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
# the job's own runtime plus clock skew, so a dump still in flight never raises an alarm.
_OVERDUE_GRACE = timedelta(hours=2)

# Vérifier un artefact = le relire en entier (sha256). C'est le seul contrôle un peu coûteux
# de la page, d'où le cache — clé (chemin, taille, mtime), donc un fichier réécrit est
# revérifié, et une vérification n'a lieu qu'une fois par dump.
_dump_validity_cache: dict[tuple[str, int, float], bool] = {}


def _mtime_dt(path: Path) -> datetime:
    return datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)


def _snapshot_created_at(path: Path) -> datetime:
    """When a media snapshot was actually taken.

    Read from the directory *name* — the ``YYYYMMDD-HHMMSS`` UTC stamp
    scripts/media_backup.sh gives it — and **not** from its mtime: ``rsync -a`` copies the
    source directory's modification time onto the destination, so a snapshot taken today of
    media untouched for a week carries a week-old mtime and would be reported as a week-old
    backup. The name is the only trace of the real instant. Fall back to the mtime for a
    directory that does not follow the convention (hand-made, restored by other means).
    """
    try:
        return datetime.strptime(path.name, "%Y%m%d-%H%M%S").replace(tzinfo=UTC)
    except ValueError:
        return _mtime_dt(path)


def _read_manifest(path: Path) -> dict[str, str]:
    """Lit un ``.manifest`` (lignes ``clé=valeur``, écrit par scripts/backup.sh)."""
    out: dict[str, str] = {}
    try:
        for line in path.read_text().splitlines():
            key, sep, value = line.partition("=")
            if sep:
                out[key.strip()] = value.strip()
    except (OSError, UnicodeDecodeError):
        pass
    return out


def _verify_manifest(path: Path) -> bool:
    """Validité d'un artefact (``.dump`` custom ou ``globals_*.sql``).

    L'API n'embarque pas de client PostgreSQL : ``pg_restore --list`` est exécuté par le
    service backup, qui n'écrit le manifeste QU'APRÈS une vérification réussie. Ici on
    contrôle que le manifeste existe (sinon : artefact jamais vérifié) et que taille +
    sha256 correspondent toujours au fichier (sinon : altéré/tronqué depuis).
    """
    manifest = _read_manifest(Path(f"{path}.manifest"))
    expected_sha = manifest.get("sha256")
    if not expected_sha or not manifest.get("verified"):
        return False
    try:
        st = path.stat()
        if manifest.get("size_bytes") and int(manifest["size_bytes"]) != st.st_size:
            return False
        digest = hashlib.sha256()
        with open(path, "rb") as fh:
            while chunk := fh.read(1 << 20):
                digest.update(chunk)
    except (OSError, ValueError):
        return False
    return digest.hexdigest() == expected_sha


def _dump_is_valid(path: Path) -> bool:
    try:
        st = path.stat()
    except OSError:
        return False
    key = (str(path), st.st_size, st.st_mtime)
    cached = _dump_validity_cache.get(key)
    if cached is None:
        cached = _verify_manifest(path)
        if len(_dump_validity_cache) > 256:  # borne mémoire ; la rétention est de ~8 dumps
            _dump_validity_cache.clear()
        _dump_validity_cache[key] = cached
    return cached


# Artefacts : `<base>_YYYYMMDD-HHMMSS.dump` et `globals_YYYYMMDD-HHMMSS.sql`.
_DUMP_NAME_RE = re.compile(r"^(?P<base>[A-Za-z0-9][A-Za-z0-9_-]*)_(?P<ts>\d{8}-\d{6})\.dump$")
_GLOBALS_NAME_RE = re.compile(r"^globals_(?P<ts>\d{8}-\d{6})\.sql$")

# Pseudo-base sous laquelle la page range le dump des rôles/GRANTs de l'instance
# (pg_dumpall --globals-only, un artefact par exécution, rétention propre).
GLOBALS_NAME = "globals"


def _artifact_database(path: Path) -> str | None:
    """Base couverte par un artefact du volume (``GLOBALS_NAME`` pour les globals), ou None
    si le nom ne suit pas la convention (fichier étranger : jamais compté)."""
    if _GLOBALS_NAME_RE.match(path.name):
        return GLOBALS_NAME
    if m := _DUMP_NAME_RE.match(path.name):
        return m.group("base")
    return None


def _is_overdue(last: datetime | None, cron_expr: str) -> bool | None:
    """Whether the last *valid* backup predates the run the schedule expected by now.

    - ``True``  : la cadence attendait une sauvegarde plus récente — ou l'expression CRON
      est impossible / illisible, auquel cas plus AUCUNE sauvegarde ne partira jamais.
      Une expression qui ne se déclenche jamais est une alarme, pas une inconnue.
    - ``None``  : aucune sauvegarde valide trouvée pour l'instant (installation neuve) —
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


def _dump_files() -> list[Path]:
    """Tous les artefacts du volume de sauvegardes DB, du plus récent au plus ancien :
    dumps (``*.dump``) et globals (``globals_*.sql``). Les fichiers temporaires du service
    backup portent un suffixe ``.partial`` et n'apparaissent donc jamais ici."""
    d = Path(settings.DB_BACKUPS_DIR)
    try:
        files = [
            p
            for pattern in ("*.dump", "globals_*.sql")
            for p in d.glob(pattern)
            if not p.name.startswith(".")
        ]
        return sorted(set(files), key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        return []


def _last_db_backup_at() -> datetime | None:
    """Horodatage du dump **valide** le plus récent (les dumps tronqués ne comptent pas),
    toutes bases confondues."""
    try:
        return max((_mtime_dt(p) for p in _dump_files() if _dump_is_valid(p)), default=None)
    except OSError:
        return None


# Bases du catalogue qui ne sont pas des bases applicatives : jamais dumpées.
_DISCOVERY_SQL = text(
    "SELECT datname FROM pg_database "
    "WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY datname"
)


def supervised_databases(db: Session) -> tuple[list[str], str]:
    """Les bases de l'instance à dumper et à surveiller, et d'où vient cette liste.

    - ``BACKUP_DATABASES`` explicite → cette liste (source ``env``) ;
    - ``auto`` (défaut) → le catalogue de l'instance (source ``instance``) : même requête
      que scripts/backup.sh, donc le service et la page voient les mêmes bases — une base
      créée sur l'instance apparaît ici sans redéploiement ;
    - instance injoignable, ou pas un PostgreSQL (tests, dev SQLite) → les bases dont le
      volume porte au moins un artefact (source ``volume``) : en panne de base, on
      continue de surveiller ce qu'on sait exister — c'est précisément là qu'un retard de
      sauvegarde compte.
    """
    if not settings.backup_databases_auto:
        return settings.backup_databases_list, "env"
    try:
        if db.get_bind().dialect.name == "postgresql":
            return [str(name) for name in db.execute(_DISCOVERY_SQL).scalars()], "instance"
    except Exception as exc:  # noqa: BLE001 - la supervision doit survivre à l'instance
        logger.warning("découverte des bases impossible (%s) — repli sur le volume", exc)
    known = {base for p in _dump_files() if (base := _artifact_database(p)) != GLOBALS_NAME}
    return sorted(b for b in known if b), "volume"


def _db_backup_statuses(
    cron_expr: str, databases: list[str]
) -> tuple[list[dict[str, Any]], bool | None]:
    """Fraîcheur PAR base de l'instance ETIC Data, et verdict agrégé.

    Retourne ``(statuts, overdue_agrégé)`` où chaque statut décrit une base supervisée
    (``databases`` + les globals) : dernier artefact valide, retard vis-à-vis de la
    cadence, nombre et taille des artefacts. L'agrégat « ETIC Data » n'est au vert que si
    TOUTES les bases sont à jour : un seul retard le fait basculer, une base jamais
    sauvegardée le laisse inconnu.
    """
    by_base: dict[str, list[Path]] = {}
    for p in _dump_files():  # déjà triés du plus récent au plus ancien
        base = _artifact_database(p)
        if base is not None:
            by_base.setdefault(base, []).append(p)

    statuses: list[dict[str, Any]] = []
    for name in [*databases, GLOBALS_NAME]:
        artifacts = by_base.get(name, [])
        valid = [p for p in artifacts if _dump_is_valid(p)]
        last_at = _mtime_dt(valid[0]) if valid else None
        try:
            sizes = [p.stat().st_size for p in artifacts]
            last_size = valid[0].stat().st_size if valid else None
        except OSError:
            sizes, last_size = [], None
        statuses.append(
            {
                "name": name,
                "count": len(artifacts),
                "total_size_bytes": sum(sizes),
                "last_size_bytes": last_size,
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


def _last_media_snapshot_at() -> datetime | None:
    d = Path(settings.MEDIA_BACKUPS_DIR) / "snapshots"
    try:
        snaps = [p for p in d.iterdir() if p.is_dir()]
        return max((_snapshot_created_at(p) for p in snaps), default=None)
    except OSError:
        return None


_SNAPSHOT_NAME_RE = re.compile(r"^\d{8}-\d{6}$")


def _local_db_newest(databases: list[str]) -> dict[str, Path | None]:
    """Par base supervisée (+ globals) : l'artefact local VALIDE le plus récent — ce que la
    copie hors site est censée détenir."""
    newest: dict[str, Path | None] = dict.fromkeys([*databases, GLOBALS_NAME])
    for p in _dump_files():  # du plus récent au plus ancien
        base = _artifact_database(p)
        if base in newest and newest[base] is None and _dump_is_valid(p):
            newest[base] = p
    return newest


def _local_media_newest() -> tuple[str | None, datetime | None]:
    """(horodatage, date) du snapshot média local le plus récent porteur d'un manifeste."""
    d = Path(settings.MEDIA_BACKUPS_DIR) / "snapshots"
    try:
        snaps = sorted(
            (
                p
                for p in d.iterdir()
                if p.is_dir()
                and _SNAPSHOT_NAME_RE.match(p.name)
                and (d / f"{p.name}.manifest").is_file()
            ),
            reverse=True,
        )
    except OSError:
        return None, None
    if not snaps:
        return None, None
    return snaps[0].name, _snapshot_created_at(snaps[0])


def offsite_inventory(databases: list[str]) -> dict[str, Any]:
    """État de la copie hors site (bucket S3), confrontée aux artefacts locaux."""
    ts, at = _local_media_newest()
    return offsite.inventory(
        local_db_newest=_local_db_newest(databases),
        local_media_newest_ts=ts,
        local_media_newest_at=at,
    )


def collect_metrics(db: Session) -> dict[str, Any]:
    """One readable snapshot: app, system, database, incidents, backup freshness."""
    # Avant de compter les incidents ouverts : une panne de sauvegarde silencieuse doit en
    # devenir un, et être comptée dans le même instantané.
    check_backup_health(db)

    load: tuple[float, float, float] | None
    try:
        load = os.getloadavg()
    except OSError:  # not available on some platforms
        load = None

    disk = shutil.disk_usage("/")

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

    last_db_backup = _last_db_backup_at()
    last_media_snapshot = _last_media_snapshot_at()
    live = app_settings.get_all(db)  # the cadences an admin set, not the .env defaults
    databases, _source = supervised_databases(db)
    offsite_info = offsite_inventory(databases)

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
            "disk": {
                "total_bytes": disk.total,
                "used_bytes": disk.used,
                "free_bytes": disk.free,
            },
        },
        "database": _db_metrics(db),
        "incidents": {
            "open_critical": open_by_level.get("critical", 0),
            "open_error": open_by_level.get("error", 0),
            "open_warning": open_by_level.get("warning", 0),
            "last_24h": last_24h,
        },
        "backups": {
            "last_db_backup_at": last_db_backup,
            # Agrégat ETIC Data : au vert seulement si TOUTES les bases sont à jour.
            "db_backup_overdue": _db_backup_statuses(str(live["db_backup_cron"]), databases)[1],
            "last_media_snapshot_at": last_media_snapshot,
            "media_backup_overdue": _is_overdue(last_media_snapshot, live["media_backup_cron"]),
            # Copie hors site (S3) : None si désactivée / injoignable, True si un artefact
            # local valide attend sa copie depuis plus longtemps que la tolérance.
            "offsite_enabled": offsite_info["enabled"],
            "offsite_backup_overdue": offsite_info["overdue"],
            "last_offsite_upload_at": offsite_info["last_upload_at"],
        },
    }


def _dir_inventory(root: Path) -> tuple[int, int, datetime | None, set[int]]:
    """Walk ``root``: (file_count, logical_size, latest_mtime, inodes seen)."""
    count = 0
    size = 0
    latest: datetime | None = None
    inodes: set[int] = set()
    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            p = Path(dirpath) / name
            try:
                st = p.stat()
            except OSError:
                continue
            count += 1
            size += st.st_size
            inodes.add(st.st_ino)
            mtime = datetime.fromtimestamp(st.st_mtime, tz=UTC)
            if latest is None or mtime > latest:
                latest = mtime
    return count, size, latest, inodes


def _real_disk_usage(root: Path) -> int:
    """Real bytes consumed under ``root``, counting each hardlinked inode once.

    Media snapshots are hardlinked against the mirror (scripts/media_backup.sh),
    so summing logical sizes would overstate usage ~15x.
    """
    seen: set[int] = set()
    total = 0
    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            p = Path(dirpath) / name
            try:
                st = p.stat()
            except OSError:
                continue
            if st.st_ino in seen:
                continue
            seen.add(st.st_ino)
            total += st.st_size
    return total


def _offsite_target(offsite_info: dict[str, Any] | None, name: str) -> dict[str, Any]:
    """Les champs « hors site » d'une cible (base, globals, média) fusionnés dans sa ligne
    locale : la page n'affiche qu'UNE ligne par base, avec ses deux états."""
    target = next((t for t in (offsite_info or {}).get("targets", []) if t["name"] == name), None)
    return {
        "offsite_count": target["count"] if target else None,
        "offsite_in_sync": target["in_sync"] if target else None,
        "offsite_overdue": target["overdue"] if target else None,
    }


def db_backups_inventory(db: Session, offsite_info: dict[str, Any] | None = None) -> dict[str, Any]:
    root = Path(settings.DB_BACKUPS_DIR)
    cron_expr = app_settings.get_value(db, "db_backup_cron")
    info: dict[str, Any] = {
        "available": root.is_dir(),
        "directory": str(root),
        "max_count": app_settings.get_value(db, "db_backup_max_count"),
        "cron": cron_expr,
        "next_run_at": _next_run_at(cron_expr),
        "count": 0,
        "total_size_bytes": 0,
        "last_backup_at": None,
        "overdue": None,
        # Statut PAR base de l'instance ETIC Data (BACKUP_DATABASES + globals) : le front
        # n'a rien à deviner, le back expose la fraîcheur de chaque base ET l'agrégat.
        "databases": [],
        # D'où vient la liste des bases supervisées : "instance" (catalogue, mode auto),
        # "env" (BACKUP_DATABASES explicite) ou "volume" (repli, instance injoignable).
        "databases_source": None,
        # Last forced run (« Sauvegarder maintenant »), so the page can show it still
        # pending/running and report a failure the volume alone cannot reveal.
        "last_run": backup_runs.run_summary(backup_runs.latest_run(db, "database")),
        "backups": [],
    }
    if not info["available"]:
        return info

    dumps = []
    last_valid_at: datetime | None = None
    for p in _dump_files():
        st = p.stat()
        created_at = datetime.fromtimestamp(st.st_mtime, tz=UTC)
        valid = _dump_is_valid(p)
        if valid and last_valid_at is None:
            last_valid_at = created_at
        dumps.append(
            {
                "filename": p.name,
                "size_bytes": st.st_size,
                "created_at": created_at,
                # La validité était déjà calculée ici, puis jetée : seule la date du dernier dump
                # valide survivait. L'exploitant voyait donc « sauvegarde en retard » sans pouvoir
                # dire QUEL fichier est corrompu — or c'est précisément ce qu'il doit savoir pour
                # choisir depuis quel dump restaurer. Le coût est nul (résultat mémoïsé).
                "valid": valid,
                # Quelle base de l'instance cet artefact couvre ("globals" = rôles/GRANTs).
                "database": _artifact_database(p),
                # Sa copie dans le bucket : complète, interrompue, absente — ou None si le
                # bucket n'est pas consultable. La taille chiffrée attendue est déterministe.
                "offsite": (
                    offsite.artifact_status(
                        offsite_info,
                        _artifact_database(p) or "",
                        p.name,
                        encrypted_size(st.st_size),
                    )
                    if offsite_info is not None
                    else None
                ),
            }
        )
    info["backups"] = dumps
    info["count"] = len(dumps)
    info["total_size_bytes"] = sum(d["size_bytes"] for d in dumps)
    # La fraîcheur se mesure sur le dernier dump VALIDE : un dump tronqué a un mtime frais
    # et ferait passer le badge au vert alors qu'il n'y a rien à restaurer. Le verdict
    # global vient de la vue par base : toutes à jour, sinon rien.
    info["last_backup_at"] = last_valid_at
    databases, info["databases_source"] = supervised_databases(db)
    info["databases"], info["overdue"] = _db_backup_statuses(str(cron_expr), databases)
    for status in info["databases"]:
        status.update(_offsite_target(offsite_info, status["name"]))
    return info


def media_backups_inventory(
    db: Session, offsite_info: dict[str, Any] | None = None
) -> dict[str, Any]:
    root = Path(settings.MEDIA_BACKUPS_DIR)
    mirror = root / "mirror"
    snap_dir = root / "snapshots"
    cron_expr = app_settings.get_value(db, "media_backup_cron")
    info: dict[str, Any] = {
        "available": root.is_dir(),
        "directory": str(root),
        "cron": cron_expr,
        "next_run_at": _next_run_at(cron_expr),
        "max_snapshots": app_settings.get_value(db, "media_backup_max_count"),
        "mirror_file_count": 0,
        "mirror_size_bytes": 0,
        "mirror_updated_at": None,
        "snapshots": [],
        "last_snapshot_at": None,
        "overdue": None,
        "last_run": backup_runs.run_summary(backup_runs.latest_run(db, "media")),
        "real_disk_usage_bytes": 0,
        **_offsite_target(offsite_info, offsite.MEDIA_TARGET),
    }
    if not info["available"]:
        return info

    if mirror.is_dir():
        count, size, _latest, _ = _dir_inventory(mirror)
        info["mirror_file_count"] = count
        info["mirror_size_bytes"] = size
        # When the mirror was last *refreshed*, which is the mtime the backup script stamps
        # on the directory at the end of each cycle — not the mtime of the files it holds
        # (``rsync -a`` preserves those from the source, so they date the media, not the copy).
        info["mirror_updated_at"] = _mtime_dt(mirror)

    snapshots = []
    if snap_dir.is_dir():
        for p in sorted((d for d in snap_dir.iterdir() if d.is_dir()), reverse=True):
            count, size, _latest, _ = _dir_inventory(p)
            snapshots.append(
                {
                    "name": p.name,
                    "created_at": _snapshot_created_at(p),
                    "file_count": count,
                    "size_bytes": size,
                    # L'archive chiffrée est construite côté service : taille inattendue ici,
                    # on ne contrôle que présence + manifeste.
                    "offsite": (
                        offsite.artifact_status(offsite_info, offsite.MEDIA_TARGET, p.name, None)
                        if offsite_info is not None
                        else None
                    ),
                }
            )
    info["snapshots"] = snapshots
    info["last_snapshot_at"] = snapshots[0]["created_at"] if snapshots else None
    info["overdue"] = _is_overdue(info["last_snapshot_at"], cron_expr)
    # Snapshots hardlink into the mirror: dedupe by inode for the true footprint.
    info["real_disk_usage_bytes"] = _real_disk_usage(root)
    return info


# Surveillance des sauvegardes, indépendante de la page : une sauvegarde en retard, un dump
# tronqué ou une cadence impossible deviennent des ``ServerEvent`` critiques dès leur
# détection, sans attendre qu'un admin ouvre la page. Appelé par la page (metrics + overview)
# et par la boucle d'attente des deux services de sauvegarde (toutes les 10 min) — chacun
# surveille aussi la cible de l'autre, donc un conteneur mort est signalé par son pair.
_HEALTH_CHECK_MIN_INTERVAL = 600.0  # s — ne pas réécrire le même incident à chaque poll
_last_health_check: float = 0.0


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

    Trois anomalies, toutes invisibles avant : (1) une expression CRON impossible — plus
    aucune sauvegarde ne partira jamais ; (2) le dump le plus récent est tronqué — le badge
    était vert parce que son mtime était frais ; (3) la dernière sauvegarde valide est plus
    ancienne que ce que la cadence exigeait.

    Idempotent : tant qu'un incident identique est ouvert, il n'en crée pas un second.
    Retourne les messages émis (pour les tests).
    """
    global _last_health_check
    now = time.monotonic()
    if not force and now - _last_health_check < _HEALTH_CHECK_MIN_INTERVAL:
        return []
    _last_health_check = now

    live = app_settings.get_all(db)
    databases, _source = supervised_databases(db)
    emitted: list[str] = []

    def raise_incident(message: str, detail: str) -> None:
        if _has_open_backup_event(db, message):
            return
        server_events.record(level="critical", source="backup", message=message, detail=detail)
        emitted.append(message)

    def _db_verdicts(expr: str) -> list[tuple[str, bool | None]]:
        """Un verdict PAR base de l'instance ETIC Data — l'échec d'une base ne doit pas
        se cacher derrière la fraîcheur d'une autre."""
        statuses, _aggregated = _db_backup_statuses(expr, databases)
        return [(f"base de données — {s['name']}", s["overdue"]) for s in statuses]

    targets = (
        ("db_backup_cron", "base de données", Path(settings.DB_BACKUPS_DIR), _db_verdicts),
        (
            "media_backup_cron",
            "médias",
            Path(settings.MEDIA_BACKUPS_DIR),
            lambda expr: [("médias", _is_overdue(_last_media_snapshot_at(), expr))],
        ),
    )
    for key, label, directory, verdicts in targets:
        # La valeur BRUTE (ligne app_settings, sinon .env), pas la valeur effective :
        # ``get_all`` masque silencieusement une cadence illisible en retombant sur le
        # défaut. Ce repli protège le service — mais personne n'en est averti, et la page
        # affiche une cadence que l'exploitant n'a jamais saisie. C'est ici qu'on le dit.
        raw = str(app_settings.raw_value(db, key))
        expr = str(live[key])
        if not cron.is_reachable(raw):
            raise_incident(
                f"Cadence de sauvegarde impossible ({label})",
                f"L'expression CRON configurée, « {raw} », est syntaxiquement correcte mais "
                "ne se déclenche JAMAIS (par ex. le 30 février) : telle quelle, plus aucune "
                f"sauvegarde ne partirait. La cadence de repli « {expr} » s'applique en "
                "attendant. Corrigez la valeur dans « Paramètres ».",
            )
            continue  # inutile de crier « en retard » par-dessus : la cause est identifiée
        if not directory.is_dir():
            continue  # volume non monté (dev/tests) : rien à dire
        for verdict_label, overdue in verdicts(expr):
            if overdue is True:
                raise_incident(
                    f"Sauvegarde en retard ({verdict_label})",
                    f"Aucune sauvegarde valide plus récente que l'occurrence attendue par la "
                    f"cadence « {expr} ». Service de sauvegarde arrêté, ou dumps "
                    "inexploitables.",
                )

    # Dernier artefact de CHAQUE base : un dump tronqué de eticdocs ne doit pas passer
    # inaperçu parce qu'un dump de eticmembers, plus récent, est lui valide.
    newest_by_base: dict[str, Path] = {}
    for p in _dump_files():  # du plus récent au plus ancien
        if (base := _artifact_database(p)) is not None:
            newest_by_base.setdefault(base, p)
    for base, newest in newest_by_base.items():
        if not _dump_is_valid(newest):
            raise_incident(
                f"Dernier dump de base inexploitable ({base})",
                f"« {newest.name} » ne passe pas la vérification d'intégrité (archive "
                "corrompue/tronquée, ou manifeste absent ou discordant) : le fichier existe, "
                "sa date est fraîche, mais il n'est PAS restaurable.",
            )

    # Copie hors site (bucket S3). Trois pannes silencieuses de plus : configuration
    # inopérante (bucket sans clé…), bucket injoignable, et un artefact local valide qui
    # attend sa copie au-delà de la tolérance — c'est-à-dire un hôte dont la perte, ce
    # jour-là, emporterait la dernière sauvegarde. Désactivée (dev) : rien à dire.
    if offsite.is_enabled():
        problem = offsite.configuration_problem()
        if problem:
            raise_incident(
                "Copie hors site inopérante (configuration)",
                f"{problem} Aucun artefact ne quitte l'hôte tant que ce n'est pas corrigé : "
                "les sauvegardes existent, mais sur le même serveur que les données.",
            )
        else:
            inv = offsite_inventory(databases)
            if not inv["reachable"]:
                raise_incident(
                    "Stockage hors site injoignable",
                    f"Le bucket « {inv['bucket']} » ({inv['endpoint_url']}) ne répond pas : "
                    f"{inv['error']}. Les sauvegardes locales continuent, mais plus aucune "
                    "copie ne quitte l'hôte.",
                )
            else:
                for target in inv["targets"]:
                    if target["overdue"] is True:
                        name = target["name"]
                        label = "médias" if name == offsite.MEDIA_TARGET else name
                        raise_incident(
                            f"Copie hors site en retard ({label})",
                            f"L'artefact local « {target['local_newest']} » est vérifié mais n'a "
                            "toujours pas sa copie complète (objet + manifeste, taille attendue) "
                            "dans le bucket. Envoi en échec — voir les journaux du service de "
                            "sauvegarde concerné ; le prochain cycle réessaie.",
                        )
    return emitted


def backups_overview(db: Session) -> dict[str, Any]:
    # A forced run whose service never answered would otherwise stay "en cours" forever
    # (and keep the button disabled): time it out before reporting it.
    backup_runs.sweep_stale(db)
    check_backup_health(db)
    disk = shutil.disk_usage("/")
    off = offsite_inventory(supervised_databases(db)[0])
    database = db_backups_inventory(db, off)
    media = media_backups_inventory(db, off)
    # Chaque artefact local porte désormais son statut hors site : la section « Copie hors
    # site » ne liste plus que ce qui n'existe QUE dans le bucket (élagué localement, ou
    # envoyé par une autre source) — sinon chaque fichier apparaîtrait deux fois.
    local_names = {b["filename"] for b in database["backups"]} | {
        s["name"] for s in media["snapshots"]
    }
    off["bucket_only"] = [
        o
        for o in off.pop("objects", [])
        if o["target"] is None
        or (
            o["key"]
            .rsplit("/", 1)[-1]
            .removesuffix(offsite.ENC_SUFFIX)
            .removesuffix(offsite.MEDIA_ARCHIVE_SUFFIX)
            not in local_names
        )
    ]
    off.pop("_index", None)
    return {
        "generated_at": datetime.now(UTC),
        "database": database,
        "media": media,
        "offsite": off,
        "disk": {
            "total_bytes": disk.total,
            "used_bytes": disk.used,
            "free_bytes": disk.free,
        },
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
    disk = shutil.disk_usage("/")
    info: dict[str, Any] = {
        "generated_at": datetime.now(UTC),
        "available": root.is_dir(),
        "directory": str(root),
        "total_count": 0,
        "total_size_bytes": 0,
        "photos": {"count": 0, "size_bytes": 0},
        "membership_forms": {"count": 0, "size_bytes": 0},
        "disk": {
            "total_bytes": disk.total,
            "used_bytes": disk.used,
            "free_bytes": disk.free,
        },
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

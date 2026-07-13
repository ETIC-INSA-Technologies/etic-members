"""System introspection for the "Gestion serveur" page: health metrics, an
inventory of the backup volumes and of the internal media storage.

Everything here is read-only and stdlib-based (no psutil): load average and
memory come from the OS, disk from ``shutil.disk_usage``, the database size from
``pg_database_size`` (PostgreSQL only). Filesystem scans of the backup volumes
are defensive — a missing mount (local dev, misconfigured compose) degrades to
``available: False`` instead of erroring.

Backup layout (see docker-compose.yml + scripts/):
- DB dumps:   ``DB_BACKUPS_DIR/<db>-YYYYMMDD-HHMMSS.sql.gz`` (pruned)
- Media:      ``MEDIA_BACKUPS_DIR/mirror/`` (full copy, always current)
              ``MEDIA_BACKUPS_DIR/snapshots/YYYYMMDD-HHMMSS/`` (hardlinked)

Cadences and retention counts are read from ``app_settings`` — the same rows the backup
services obey — so the page always describes the schedule that is actually in force.
"""

from __future__ import annotations

import os
import platform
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
from app.core.config import settings
from app.core.errors import forbidden, not_found
from app.core.logging import get_logger
from app.models import Member, ServerEvent
from app.services import app_settings, audit, backup_runs, rbac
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


def _is_overdue(last: datetime | None, cron_expr: str) -> bool | None:
    """Whether the last backup predates the run the schedule expected by now.

    None = unknown: either no backup was found yet (shown as such, not as an alarm) or
    the admin stored a CRON we cannot parse — in both cases we have nothing to compare.
    """
    if last is None:
        return None
    try:
        expected = cron.previous_occurrence(cron_expr, datetime.now(UTC) - _OVERDUE_GRACE)
    except cron.CronError:
        return None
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


def _last_db_backup_at() -> datetime | None:
    d = Path(settings.DB_BACKUPS_DIR)
    try:
        dumps = list(d.glob("*.sql.gz"))
        return max((_mtime_dt(p) for p in dumps), default=None)
    except OSError:
        return None


def _last_media_snapshot_at() -> datetime | None:
    d = Path(settings.MEDIA_BACKUPS_DIR) / "snapshots"
    try:
        snaps = [p for p in d.iterdir() if p.is_dir()]
        return max((_snapshot_created_at(p) for p in snaps), default=None)
    except OSError:
        return None


def collect_metrics(db: Session) -> dict[str, Any]:
    """One readable snapshot: app, system, database, incidents, backup freshness."""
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
            "db_backup_overdue": _is_overdue(last_db_backup, live["db_backup_cron"]),
            "last_media_snapshot_at": last_media_snapshot,
            "media_backup_overdue": _is_overdue(last_media_snapshot, live["media_backup_cron"]),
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


def db_backups_inventory(db: Session) -> dict[str, Any]:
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
        # Last forced run (« Sauvegarder maintenant »), so the page can show it still
        # pending/running and report a failure the volume alone cannot reveal.
        "last_run": backup_runs.run_summary(backup_runs.latest_run(db, "database")),
        "backups": [],
    }
    if not info["available"]:
        return info

    dumps = []
    for p in sorted(root.glob("*.sql.gz"), key=lambda p: p.stat().st_mtime, reverse=True):
        st = p.stat()
        dumps.append(
            {
                "filename": p.name,
                "size_bytes": st.st_size,
                "created_at": datetime.fromtimestamp(st.st_mtime, tz=UTC),
            }
        )
    info["backups"] = dumps
    info["count"] = len(dumps)
    info["total_size_bytes"] = sum(d["size_bytes"] for d in dumps)
    info["last_backup_at"] = dumps[0]["created_at"] if dumps else None
    info["overdue"] = _is_overdue(info["last_backup_at"], cron_expr)
    return info


def media_backups_inventory(db: Session) -> dict[str, Any]:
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
                }
            )
    info["snapshots"] = snapshots
    info["last_snapshot_at"] = snapshots[0]["created_at"] if snapshots else None
    info["overdue"] = _is_overdue(info["last_snapshot_at"], cron_expr)
    # Snapshots hardlink into the mirror: dedupe by inode for the true footprint.
    info["real_disk_usage_bytes"] = _real_disk_usage(root)
    return info


def backups_overview(db: Session) -> dict[str, Any]:
    # A forced run whose service never answered would otherwise stay "en cours" forever
    # (and keep the button disabled): time it out before reporting it.
    backup_runs.sweep_stale(db)
    disk = shutil.disk_usage("/")
    return {
        "generated_at": datetime.now(UTC),
        "database": db_backups_inventory(db),
        "media": media_backups_inventory(db),
        "disk": {
            "total_bytes": disk.total,
            "used_bytes": disk.used,
            "free_bytes": disk.free,
        },
    }


# --- Internal media storage -------------------------------------------------------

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
    """
    subdirs = dict(_STORAGE_KINDS)
    subdir = subdirs.get(kind)
    if subdir is None:
        raise not_found("Type de fichier inconnu.")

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

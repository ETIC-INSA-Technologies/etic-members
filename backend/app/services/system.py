"""System introspection for the "Gestion serveur" page: health metrics and an
inventory of the backup volumes.

Everything here is read-only and stdlib-based (no psutil): load average and
memory come from the OS, disk from ``shutil.disk_usage``, the database size from
``pg_database_size`` (PostgreSQL only). Filesystem scans of the backup volumes
are defensive — a missing mount (local dev, misconfigured compose) degrades to
``available: False`` instead of erroring.

Backup layout (see docker-compose.yml + scripts/):
- DB dumps:   ``DB_BACKUPS_DIR/<db>-YYYYMMDD-HHMMSS.sql.gz`` (weekly, pruned)
- Media:      ``MEDIA_BACKUPS_DIR/mirror/`` (full copy, always current)
              ``MEDIA_BACKUPS_DIR/snapshots/YYYYMMDD-HHMMSS/`` (hardlinked)
"""

from __future__ import annotations

import os
import platform
import shutil
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.logging import get_logger
from app.models import ServerEvent

logger = get_logger("app.system")

# Imported at app startup (router -> service), so this is the process start time.
_PROCESS_STARTED = time.time()

# A backup older than 1.5x its cadence means the backup service is likely broken.
_OVERDUE_FACTOR = 1.5


def _mtime_dt(path: Path) -> datetime:
    return datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)


def _is_overdue(last: datetime | None, interval_seconds: int) -> bool | None:
    """None = unknown (no backup found yet — shown as such, not as an alarm)."""
    if last is None:
        return None
    age = datetime.now(timezone.utc) - last
    return age > timedelta(seconds=interval_seconds * _OVERDUE_FACTOR)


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


def _mount_device(path: str) -> tuple[str | None, str | None]:
    """Best-effort (mountpoint, device) backing ``path`` from /proc/mounts.

    Returns the mountpoint whose path is the longest prefix of ``path`` and the
    device mounted there (e.g. ("/", "/dev/sda1")). Both None off Linux or when
    /proc/mounts is unreadable — the UI then just omits the volume label.
    """
    try:
        real = os.path.realpath(path)
        best_mp: str | None = None
        best_dev: str | None = None
        with open("/proc/mounts") as fh:
            for line in fh:
                parts = line.split()
                if len(parts) < 2:
                    continue
                device, mountpoint = parts[0], parts[1].replace("\\040", " ")
                # Longest matching mountpoint wins (e.g. "/app/var" over "/").
                if (real == mountpoint or real.startswith(mountpoint.rstrip("/") + "/")) and (
                    best_mp is None or len(mountpoint) > len(best_mp)
                ):
                    best_mp, best_dev = mountpoint, device
        return best_mp, best_dev
    except OSError:
        return None, None


def _disk_metrics(path: str = "/") -> dict[str, Any]:
    """Usage of the filesystem holding ``path`` plus its mountpoint/device label."""
    usage = shutil.disk_usage(path)
    mountpoint, device = _mount_device(path)
    return {
        "total_bytes": usage.total,
        "used_bytes": usage.used,
        "free_bytes": usage.free,
        "mountpoint": mountpoint,
        "device": device,
    }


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
        return max((_mtime_dt(p) for p in snaps), default=None)
    except OSError:
        return None


def collect_metrics(db: Session) -> dict[str, Any]:
    """One readable snapshot: app, system, database, incidents, backup freshness."""
    load: tuple[float, float, float] | None
    try:
        load = os.getloadavg()
    except OSError:  # not available on some platforms
        load = None

    disk = _disk_metrics("/")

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
        .where(ServerEvent.created_at >= datetime.now(timezone.utc) - timedelta(hours=24))
    ).scalar_one()

    last_db_backup = _last_db_backup_at()
    last_media_snapshot = _last_media_snapshot_at()

    return {
        "generated_at": datetime.now(timezone.utc),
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
            "disk": disk,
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
            "db_backup_overdue": _is_overdue(last_db_backup, settings.BACKUP_INTERVAL_SECONDS),
            "last_media_snapshot_at": last_media_snapshot,
            "media_backup_overdue": _is_overdue(
                last_media_snapshot, settings.MEDIA_BACKUP_INTERVAL_SECONDS
            ),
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
            mtime = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc)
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


def db_backups_inventory() -> dict[str, Any]:
    root = Path(settings.DB_BACKUPS_DIR)
    info: dict[str, Any] = {
        "available": root.is_dir(),
        "directory": str(root),
        "retention_days": settings.BACKUP_RETENTION_DAYS,
        "interval_seconds": settings.BACKUP_INTERVAL_SECONDS,
        "count": 0,
        "total_size_bytes": 0,
        "last_backup_at": None,
        "overdue": None,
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
                "created_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc),
            }
        )
    info["backups"] = dumps
    info["count"] = len(dumps)
    info["total_size_bytes"] = sum(d["size_bytes"] for d in dumps)
    info["last_backup_at"] = dumps[0]["created_at"] if dumps else None
    info["overdue"] = _is_overdue(info["last_backup_at"], settings.BACKUP_INTERVAL_SECONDS)
    return info


def media_backups_inventory() -> dict[str, Any]:
    root = Path(settings.MEDIA_BACKUPS_DIR)
    mirror = root / "mirror"
    snap_dir = root / "snapshots"
    info: dict[str, Any] = {
        "available": root.is_dir(),
        "directory": str(root),
        "interval_seconds": settings.MEDIA_BACKUP_INTERVAL_SECONDS,
        "max_snapshots": settings.MEDIA_BACKUP_SNAPSHOTS,
        "mirror_file_count": 0,
        "mirror_size_bytes": 0,
        "mirror_updated_at": None,
        "snapshots": [],
        "last_snapshot_at": None,
        "overdue": None,
        "real_disk_usage_bytes": 0,
    }
    if not info["available"]:
        return info

    if mirror.is_dir():
        count, size, latest, _ = _dir_inventory(mirror)
        info["mirror_file_count"] = count
        info["mirror_size_bytes"] = size
        info["mirror_updated_at"] = latest

    snapshots = []
    if snap_dir.is_dir():
        for p in sorted((d for d in snap_dir.iterdir() if d.is_dir()), reverse=True):
            count, size, _latest, _ = _dir_inventory(p)
            snapshots.append(
                {
                    "name": p.name,
                    "created_at": _mtime_dt(p),
                    "file_count": count,
                    "size_bytes": size,
                }
            )
    info["snapshots"] = snapshots
    info["last_snapshot_at"] = snapshots[0]["created_at"] if snapshots else None
    info["overdue"] = _is_overdue(
        info["last_snapshot_at"], settings.MEDIA_BACKUP_INTERVAL_SECONDS
    )
    # Snapshots hardlink into the mirror: dedupe by inode for the true footprint.
    info["real_disk_usage_bytes"] = _real_disk_usage(root)
    return info


def backups_overview() -> dict[str, Any]:
    return {
        "generated_at": datetime.now(timezone.utc),
        "database": db_backups_inventory(),
        "media": media_backups_inventory(),
        "disk": _disk_metrics("/"),
    }

"""System introspection for the "Gestion serveur" page: health metrics, an
inventory of the off-site backups and of the internal media storage.

Everything here is read-only: load average and memory come from the OS, disk from
``shutil.disk_usage``, the database size from ``pg_database_size`` (PostgreSQL only).

Backups are produced off-site by Dokploy (Database Backup of the ``postgres`` service
+ Volume Backup of the ``media_data`` volume) and stored on S3-compatible storage. We
report their state by LISTING the bucket read-only (``BACKUP_S3_*`` settings, a
read-only key). All S3 access is best-effort and defensive: not configured or an
unreachable bucket degrades to ``available: False`` instead of erroring.
"""

from __future__ import annotations

import os
import platform
import shutil
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.logging import get_logger
from app.models import Member, ServerEvent
from app.services.files import (
    _FORM_SUBDIR,
    _PHOTO_SUBDIR,
    _download_filename,
    _sniff_photo_content_type,
)

logger = get_logger("app.system")

# Imported at app startup (router -> service), so this is the process start time.
_PROCESS_STARTED = time.time()

# A backup older than 1.5x its cadence means the backup service is likely broken.
_OVERDUE_FACTOR = 1.5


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


def _s3_location(prefix: str) -> str:
    """Human-readable ``s3://bucket/prefix`` shown in the admin UI."""
    return f"s3://{settings.BACKUP_S3_BUCKET or '?'}/{prefix}"


def _list_s3_backups(prefix: str) -> list[dict[str, Any]] | None:
    """List backup archives under ``prefix`` in the configured S3 bucket.

    Returns a list of ``{"name", "size_bytes", "created_at"}`` sorted newest-first,
    or ``None`` when S3 is not configured or unreachable (the page then shows "non
    configuré" rather than failing). Best-effort — never raises.
    """
    if not settings.backup_s3_configured:
        return None
    try:
        import boto3
        from botocore.config import Config

        client = boto3.client(
            "s3",
            endpoint_url=settings.BACKUP_S3_ENDPOINT_URL or None,
            region_name=settings.BACKUP_S3_REGION or None,
            aws_access_key_id=settings.BACKUP_S3_ACCESS_KEY_ID,
            aws_secret_access_key=settings.BACKUP_S3_SECRET_ACCESS_KEY,
            config=Config(retries={"max_attempts": 2, "mode": "standard"}),
        )
        archives: list[dict[str, Any]] = []
        paginator = client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=settings.BACKUP_S3_BUCKET, Prefix=prefix):
            for obj in page.get("Contents", []):
                key = obj["Key"]
                if key.endswith("/"):  # skip "directory" placeholder keys
                    continue
                name = key[len(prefix) :] if key.startswith(prefix) else key
                archives.append(
                    {
                        "name": name,
                        "size_bytes": obj["Size"],
                        "created_at": obj["LastModified"].astimezone(timezone.utc),
                    }
                )
        archives.sort(key=lambda a: a["created_at"], reverse=True)
        return archives
    except Exception:  # best-effort: any S3/credential/network error -> unavailable
        logger.exception("Failed to list S3 backups under prefix %s", prefix)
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
        .where(ServerEvent.created_at >= datetime.now(timezone.utc) - timedelta(hours=24))
    ).scalar_one()

    db_archives = _list_s3_backups(settings.BACKUP_S3_DB_PREFIX)
    media_archives = _list_s3_backups(settings.BACKUP_S3_MEDIA_PREFIX)
    last_db_backup = db_archives[0]["created_at"] if db_archives else None
    last_media_backup = media_archives[0]["created_at"] if media_archives else None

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
            "db_backup_overdue": _is_overdue(last_db_backup, settings.BACKUP_INTERVAL_SECONDS),
            "last_media_backup_at": last_media_backup,
            "media_backup_overdue": _is_overdue(
                last_media_backup, settings.MEDIA_BACKUP_INTERVAL_SECONDS
            ),
        },
    }


def _backups_inventory(prefix: str, interval_seconds: int) -> dict[str, Any]:
    """Inventory of the S3 archives under ``prefix`` (shared by DB + media).

    ``available`` is False when S3 is not configured or unreachable; True (with an
    empty list) when the bucket is reachable but no archive exists yet.
    """
    archives = _list_s3_backups(prefix)
    info: dict[str, Any] = {
        "available": archives is not None,
        "location": _s3_location(prefix),
        "interval_seconds": interval_seconds,
        "count": 0,
        "total_size_bytes": 0,
        "last_backup_at": None,
        "overdue": None,
        "backups": [],
    }
    if not archives:  # None (unavailable) or [] (reachable but empty)
        if archives is not None:
            info["overdue"] = _is_overdue(None, interval_seconds)
        return info

    info["backups"] = archives
    info["count"] = len(archives)
    info["total_size_bytes"] = sum(a["size_bytes"] for a in archives)
    info["last_backup_at"] = archives[0]["created_at"]
    info["overdue"] = _is_overdue(info["last_backup_at"], interval_seconds)
    return info


def db_backups_inventory() -> dict[str, Any]:
    return _backups_inventory(settings.BACKUP_S3_DB_PREFIX, settings.BACKUP_INTERVAL_SECONDS)


def media_backups_inventory() -> dict[str, Any]:
    return _backups_inventory(
        settings.BACKUP_S3_MEDIA_PREFIX, settings.MEDIA_BACKUP_INTERVAL_SECONDS
    )


def backups_overview() -> dict[str, Any]:
    disk = shutil.disk_usage("/")
    return {
        "generated_at": datetime.now(timezone.utc),
        "database": db_backups_inventory(),
        "media": media_backups_inventory(),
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


def _member_display_label(m: Member) -> str:
    if m.account_type == "functional":
        return m.role or m.email
    full_name = f"{m.first_name or ''} {m.last_name or ''}".strip()
    return full_name or m.email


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
        "generated_at": datetime.now(timezone.utc),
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
                    "modified_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc),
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
        entry["member_label"] = _member_display_label(member)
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

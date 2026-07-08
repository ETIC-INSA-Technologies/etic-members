"""Media reaper: permanently delete media files no longer referenced by the DB.

Profile photos and membership-form PDFs live on the filesystem under
``settings.MEDIA_ROOT`` (see ``services/files.py``). Each file is keyed by the
member id, so *replacing* a photo overwrites the same path and never accumulates.
Files DO become orphaned, however, when the row that referenced them disappears or
the reference is cleared — e.g. a member purged from the database, or a
``profile_picture_url`` / ``membership_form_url`` reset to ``NULL``.

This module computes the exact set of files the database still points at and
deletes everything else under the media subdirectories. It is reference-based and
idempotent: running it repeatedly is safe, and it only ever removes files that no
live row references. It is invoked periodically by the ``media-reaper`` service
(scripts/media_reaper.sh), so unused bytes are pruned on the live volume and never
propagate into Dokploy's off-site Volume Backup of that volume.
"""

from __future__ import annotations

import time
from pathlib import Path

from sqlalchemy import select

from app.core.config import settings
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.models import Member
from app.services.files import _FORM_SUBDIR, _PHOTO_SUBDIR

logger = get_logger("maintenance.media")


def _referenced_files(db) -> set[Path]:
    """Absolute paths of every media file the database currently references."""
    root = Path(settings.MEDIA_ROOT)
    referenced: set[Path] = set()
    rows = db.execute(
        select(Member.id, Member.profile_picture_url, Member.membership_form_url)
    ).all()
    for member_id, photo_url, form_url in rows:
        if photo_url:
            referenced.add(root / _PHOTO_SUBDIR / f"{member_id}.bin")
        if form_url:
            referenced.add(root / _FORM_SUBDIR / f"{member_id}.pdf")
    return referenced


def reap_orphans(db, *, min_age_seconds: float | None = None) -> tuple[int, int]:
    """Delete media files not referenced by any member row.

    A file is only reaped when it is BOTH unreferenced AND older than
    ``min_age_seconds`` (defaults to ``settings.MEDIA_REAP_MIN_AGE_SECONDS``). The
    age guard is a safety valve: an upload writes the file before committing its DB
    reference, and this reaper reads the DB in a separate transaction, so a
    just-uploaded file can transiently look unreferenced — the grace period prevents
    us from ever deleting it in that window. Genuine orphans are simply reaped on a
    later cycle.

    Returns ``(deleted_count, freed_bytes)``.
    """
    if min_age_seconds is None:
        min_age_seconds = settings.MEDIA_REAP_MIN_AGE_SECONDS
    cutoff = time.time() - min_age_seconds

    root = Path(settings.MEDIA_ROOT)
    referenced = _referenced_files(db)

    deleted = 0
    freed = 0
    for subdir in (_PHOTO_SUBDIR, _FORM_SUBDIR):
        directory = root / subdir
        if not directory.is_dir():
            continue
        for path in directory.iterdir():
            if not path.is_file() or path in referenced:
                continue
            try:
                stat = path.stat()
            except OSError as exc:  # pragma: no cover - filesystem race
                logger.warning("media reaper: could not stat %s: %s", path, exc)
                continue
            # Never reap a file that was written very recently (see docstring).
            if stat.st_mtime > cutoff:
                logger.info("media reaper: skipping recent unreferenced file %s", path.name)
                continue
            try:
                path.unlink()
            except OSError as exc:  # pragma: no cover - filesystem race
                logger.warning("media reaper: could not delete %s: %s", path, exc)
                continue
            deleted += 1
            freed += stat.st_size
            logger.info("media reaper: deleted orphan %s (%d bytes)", path.name, stat.st_size)
    return deleted, freed


def main() -> None:
    with SessionLocal() as db:
        deleted, freed = reap_orphans(db)
    logger.info("media reaper: done — %d orphan file(s) removed, %d bytes freed", deleted, freed)


if __name__ == "__main__":
    main()

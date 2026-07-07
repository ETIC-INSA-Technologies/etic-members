"""Media reaper tests: unused files are permanently deleted, referenced files kept."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.maintenance.media import reap_orphans
from app.services.files import _FORM_SUBDIR, _PHOTO_SUBDIR


@pytest.fixture(autouse=True)
def _media_tmp(monkeypatch, tmp_path):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    yield tmp_path


def _write(root: Path, subdir: str, name: str, data: bytes = b"x") -> Path:
    directory = root / subdir
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / name
    path.write_bytes(data)
    return path


def test_reaper_deletes_orphans_and_keeps_referenced(db, make_member, _media_tmp):
    root = _media_tmp

    # A member that references both a photo and a membership form.
    kept = make_member()
    member = db.get(type(kept), kept.id)
    member.profile_picture_url = f"/api/v1/members/{kept.id}/photo"
    member.membership_form_url = f"/api/v1/members/{kept.id}/membership-form"
    db.commit()

    kept_photo = _write(root, _PHOTO_SUBDIR, f"{kept.id}.bin")
    kept_form = _write(root, _FORM_SUBDIR, f"{kept.id}.pdf")
    # Orphans: no member row references these ids.
    orphan_photo = _write(root, _PHOTO_SUBDIR, "00000000-0000-0000-0000-000000000000.bin", b"zzz")
    orphan_form = _write(root, _FORM_SUBDIR, "11111111-1111-1111-1111-111111111111.pdf", b"zz")

    deleted, freed = reap_orphans(db, min_age_seconds=0)

    assert deleted == 2
    assert freed == len(b"zzz") + len(b"zz")
    assert kept_photo.exists() and kept_form.exists()
    assert not orphan_photo.exists() and not orphan_form.exists()


def test_reaper_deletes_file_when_reference_cleared(db, make_member, _media_tmp):
    root = _media_tmp
    member = make_member()
    # File exists on disk but the member's reference is NULL (e.g. photo removed).
    orphan = _write(root, _PHOTO_SUBDIR, f"{member.id}.bin")

    deleted, _ = reap_orphans(db, min_age_seconds=0)

    assert deleted == 1
    assert not orphan.exists()


def test_reaper_is_noop_when_nothing_orphaned(db, _media_tmp):
    deleted, freed = reap_orphans(db, min_age_seconds=0)
    assert deleted == 0
    assert freed == 0


def test_reaper_never_deletes_recent_files(db, _media_tmp):
    """Grace period: a just-written unreferenced file (a fresh upload whose DB
    reference isn't committed yet) must survive, even though it looks orphaned."""
    root = _media_tmp
    fresh = _write(root, _PHOTO_SUBDIR, "22222222-2222-2222-2222-222222222222.bin")

    # Default grace period (1h) applies: the file was written just now.
    deleted, freed = reap_orphans(db)

    assert deleted == 0
    assert freed == 0
    assert fresh.exists()


def test_reaper_deletes_old_orphan_past_grace_period(db, _media_tmp, monkeypatch):
    """An orphan older than the grace period is reaped on a later cycle."""
    import time

    root = _media_tmp
    orphan = _write(root, _PHOTO_SUBDIR, "33333333-3333-3333-3333-333333333333.bin")
    # Backdate the file well beyond the grace period.
    old = time.time() - 7200
    import os

    os.utime(orphan, (old, old))

    deleted, _ = reap_orphans(db, min_age_seconds=3600)

    assert deleted == 1
    assert not orphan.exists()

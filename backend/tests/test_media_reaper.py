"""Tests du reaper média : les orphelins sont supprimés, les fichiers référencés gardés, et
tout scénario destructeur (base vide, divergence anormale, volume non monté) provoque un REFUS
global — rien n'est supprimé et la sortie CLI vaut 2."""

from __future__ import annotations

import os
import time
from pathlib import Path

import pytest

from app.maintenance.media import ReapRefused, main, reap_orphans
from app.services.files import _FORM_SUBDIR, _PHOTO_SUBDIR, MEDIA_SENTINEL, ensure_media_root


@pytest.fixture(autouse=True)
def _media_tmp(monkeypatch, tmp_path):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    # Volume média « normalement monté » : sa sentinelle est présente.
    ensure_media_root()
    yield tmp_path


def _write(root: Path, subdir: str, name: str, data: bytes = b"x") -> Path:
    directory = root / subdir
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / name
    path.write_bytes(data)
    return path


def _link(db, member, root: Path) -> tuple[Path, Path]:
    """Référence en base la photo + le bulletin du membre, et écrit les fichiers correspondants."""
    row = db.get(type(member), member.id)
    row.profile_picture_url = f"/api/v1/members/{member.id}/photo"
    row.membership_form_url = f"/api/v1/members/{member.id}/membership-form"
    db.commit()
    return (
        _write(root, _PHOTO_SUBDIR, f"{member.id}.bin"),
        _write(root, _FORM_SUBDIR, f"{member.id}.pdf"),
    )


def test_reaper_deletes_orphans_and_keeps_referenced(db, make_member, _media_tmp):
    root = _media_tmp
    kept = make_member()
    kept_photo, kept_form = _link(db, kept, root)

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
    # Un membre référencé (sinon le garde-fou « aucune référence » refuserait le cycle).
    _link(db, make_member(), root)

    other = make_member()
    # Fichier présent sur disque alors que la référence du membre est NULL (photo retirée).
    orphan = _write(root, _PHOTO_SUBDIR, f"{other.id}.bin")

    deleted, _ = reap_orphans(db, min_age_seconds=0)

    assert deleted == 1
    assert not orphan.exists()


def test_reaper_is_noop_when_nothing_orphaned(db, _media_tmp):
    deleted, freed = reap_orphans(db, min_age_seconds=0)
    assert deleted == 0
    assert freed == 0


def test_reaper_never_deletes_recent_files(db, make_member, _media_tmp):
    """Délai de grâce : un fichier non référencé tout juste écrit (upload dont la référence
    n'est pas encore committée) doit survivre, même s'il a l'air orphelin."""
    root = _media_tmp
    _link(db, make_member(), root)
    fresh = _write(root, _PHOTO_SUBDIR, "22222222-2222-2222-2222-222222222222.bin")

    # Délai par défaut (1 h) : le fichier vient d'être écrit.
    deleted, freed = reap_orphans(db)

    assert deleted == 0
    assert freed == 0
    assert fresh.exists()


def test_reaper_deletes_old_orphan_past_grace_period(db, make_member, _media_tmp):
    """Un orphelin plus vieux que le délai de grâce est réapé au cycle suivant."""
    root = _media_tmp
    _link(db, make_member(), root)
    orphan = _write(root, _PHOTO_SUBDIR, "33333333-3333-3333-3333-333333333333.bin")
    old = time.time() - 7200
    os.utime(orphan, (old, old))

    deleted, _ = reap_orphans(db, min_age_seconds=3600)

    assert deleted == 1
    assert not orphan.exists()


# --- Garde-fous : scénarios destructeurs ------------------------------------------


def test_reaper_refuses_when_database_is_empty_and_stock_is_full(db, _media_tmp):
    """LE scénario catastrophe : la base a été perdue/recréée (table members vide) mais le
    volume média a survécu. Le reaper ne doit RIEN supprimer et sortir en code 2 — sans quoi le
    rsync --delete propagerait la destruction jusque dans le miroir de sauvegarde."""
    root = _media_tmp
    files = [
        _write(root, _PHOTO_SUBDIR, f"0000000{i}-0000-0000-0000-000000000000.bin") for i in range(5)
    ]
    files.append(_write(root, _FORM_SUBDIR, "11111111-1111-1111-1111-111111111111.pdf"))
    old = time.time() - 7200
    for path in files:
        os.utime(path, (old, old))

    with pytest.raises(ReapRefused):
        reap_orphans(db, min_age_seconds=0)

    assert all(path.exists() for path in files)
    # Contrat avec l'agent Sauvegardes : le point d'entrée CLI sort en 2 (refus, rien supprimé).
    assert main() == 2
    assert all(path.exists() for path in files)


def test_reaper_refuses_when_no_member_references_media(db, make_member, _media_tmp):
    """Variante : la table members n'est pas vide, mais plus aucune ligne ne référence de
    média alors que le stock est plein — divergence tout aussi suspecte, même refus."""
    root = _media_tmp
    make_member()
    orphan = _write(root, _PHOTO_SUBDIR, "44444444-4444-4444-4444-444444444444.bin")

    with pytest.raises(ReapRefused):
        reap_orphans(db, min_age_seconds=0)
    assert orphan.exists()


def test_reaper_refuses_over_deletion_ceiling(db, make_member, _media_tmp):
    """Plafond de volume : au-delà de max(10, 10 % du stock) suppressions, refus global — même
    les orphelins « légitimes » du cycle restent en place, en attente d'un humain."""
    root = _media_tmp
    _link(db, make_member(), root)  # 2 fichiers référencés -> l'ensemble référencé n'est pas vide

    old = time.time() - 7200
    orphans = []
    for i in range(11):  # 11 > plafond max(10, 10 % de 13)
        path = _write(root, _PHOTO_SUBDIR, f"5{i:07d}-0000-0000-0000-000000000000.bin")
        os.utime(path, (old, old))
        orphans.append(path)

    with pytest.raises(ReapRefused):
        reap_orphans(db, min_age_seconds=0)

    assert all(path.exists() for path in orphans)
    assert main() == 2


def test_reaper_under_ceiling_still_deletes(db, make_member, _media_tmp):
    """Le plafond ne gêne pas une purge ordinaire : 10 orphelins passent (plancher = 10)."""
    root = _media_tmp
    _link(db, make_member(), root)
    old = time.time() - 7200
    for i in range(10):
        path = _write(root, _PHOTO_SUBDIR, f"6{i:07d}-0000-0000-0000-000000000000.bin")
        os.utime(path, (old, old))

    deleted, _ = reap_orphans(db, min_age_seconds=0)
    assert deleted == 10


def test_reaper_refuses_when_volume_sentinel_missing(db, make_member, _media_tmp):
    """Sentinelle absente = volume média non monté (ou MEDIA_ROOT erroné) : refus, rien n'est
    supprimé. Sans cela, le reaper « nettoierait » une arborescence qui n'est pas le vrai stock."""
    root = _media_tmp
    kept = make_member()
    kept_photo, _ = _link(db, kept, root)
    (root / MEDIA_SENTINEL).unlink()

    with pytest.raises(ReapRefused, match=MEDIA_SENTINEL):
        reap_orphans(db, min_age_seconds=0)
    assert kept_photo.exists()
    assert main() == 2


def test_reaper_cli_returns_zero_on_normal_cycle(db, make_member, _media_tmp):
    root = _media_tmp
    _link(db, make_member(), root)
    orphan = _write(root, _PHOTO_SUBDIR, "77777777-7777-7777-7777-777777777777.bin")
    old = time.time() - 7200
    os.utime(orphan, (old, old))

    assert main() == 0
    assert not orphan.exists()

"""Écriture média atomique : une écriture interrompue ne corrompt et ne perd jamais le fichier
existant — et, depuis la publication différée, l'existant n'est même pas touché tant que le
renommage final (post-commit) n'a pas eu lieu."""

from __future__ import annotations

import io
from pathlib import Path

import pytest

from app.services.files import _PendingReplace, _stage_write


def _stage(dest: Path, data: bytes, *, max_bytes: int = 1024) -> Path:
    tmp, size = _stage_write(
        dest,
        head=data[:8],
        stream=io.BytesIO(data[8:]),
        max_bytes=max_bytes,
        too_large_message="trop gros",
    )
    assert size == len(data)
    return tmp


def test_stage_write_never_touches_destination(tmp_path: Path):
    target = tmp_path / "photo.bin"
    target.write_bytes(b"ancienne photo")

    tmp = _stage(target, b"nouvelle photo")

    # Tant que la transaction n'est pas committée, la destination est inchangée.
    assert target.read_bytes() == b"ancienne photo"
    assert tmp.read_bytes() == b"nouvelle photo"

    _PendingReplace(tmp, target).commit()
    assert target.read_bytes() == b"nouvelle photo"
    assert list(tmp_path.iterdir()) == [target]


def test_pending_replace_rollback_leaves_previous_file_intact(tmp_path: Path):
    target = tmp_path / "form.pdf"
    target.write_bytes(b"bon bulletin")

    op = _PendingReplace(_stage(target, b"remplacement jamais committe"), target)
    op.rollback()

    assert target.read_bytes() == b"bon bulletin"
    assert list(tmp_path.iterdir()) == [target]


def test_stage_write_failure_leaves_no_temp_file(tmp_path: Path, monkeypatch):
    target = tmp_path / "photo.bin"
    target.write_bytes(b"bonne photo")

    class _Boom(io.BytesIO):
        def read(self, *_args, **_kwargs):
            raise OSError("disk full")

    with pytest.raises(OSError):
        _stage_write(
            target,
            head=b"debut",
            stream=_Boom(),
            max_bytes=1024,
            too_large_message="trop gros",
        )

    # Le fichier précédent est intact et aucun temporaire ne traîne.
    assert target.read_bytes() == b"bonne photo"
    assert list(tmp_path.iterdir()) == [target]


def test_stage_write_aborts_over_max_bytes(tmp_path: Path):
    from app.core.errors import AppError

    target = tmp_path / "photo.bin"
    target.write_bytes(b"bonne photo")

    with pytest.raises(AppError):
        _stage_write(
            target,
            head=b"0" * 8,
            stream=io.BytesIO(b"0" * 4096),
            max_bytes=64,
            too_large_message="trop gros",
        )

    assert target.read_bytes() == b"bonne photo"
    assert list(tmp_path.iterdir()) == [target]


def test_temp_names_are_unique_per_write(tmp_path: Path):
    """Deux écritures concurrentes sur le même membre (même PID, threadpool) ne doivent jamais
    partager le même fichier temporaire : sinon elles entrelacent leurs octets et le nettoyage
    de l'une supprime le temporaire de l'autre."""
    target = tmp_path / "photo.bin"
    first = _stage(target, b"premiere ecriture")
    second = _stage(target, b"seconde ecriture!")

    assert first != second
    assert first.read_bytes() == b"premiere ecriture"
    assert second.read_bytes() == b"seconde ecriture!"

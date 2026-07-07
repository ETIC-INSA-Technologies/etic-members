"""Atomic media writes: an interrupted write never corrupts/loses the existing file."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.services.files import _atomic_write


def test_atomic_write_replaces_and_leaves_no_temp(tmp_path: Path):
    target = tmp_path / "photo.bin"
    _atomic_write(target, b"first")
    assert target.read_bytes() == b"first"

    _atomic_write(target, b"second")
    assert target.read_bytes() == b"second"

    # No stray temp files left behind.
    assert list(tmp_path.iterdir()) == [target]


def test_atomic_write_failure_keeps_previous_file(tmp_path: Path, monkeypatch):
    target = tmp_path / "form.pdf"
    _atomic_write(target, b"good pdf")

    # Simulate a crash during the rename step.
    import app.services.files as files_mod

    def boom(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(files_mod.os, "replace", boom)

    with pytest.raises(OSError):
        _atomic_write(target, b"corrupt truncated")

    # The previous file is intact and no temp file lingers.
    assert target.read_bytes() == b"good pdf"
    assert list(tmp_path.iterdir()) == [target]

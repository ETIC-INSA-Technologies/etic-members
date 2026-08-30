"""Découverte des bases à sauvegarder (``BACKUP_DATABASES=auto``).

Le service backup et la page « Gestion serveur » doivent voir les MÊMES bases : ici la
liste vient du catalogue de l'instance quand elle répond, du volume sinon, ou d'une
liste explicite si l'opérateur fige le périmètre.
"""

from __future__ import annotations

import hashlib
from types import SimpleNamespace

from app.services import system as system_service


class _PgSession:
    """Une Session SQLAlchemy sur PostgreSQL, réduite à ce que la découverte utilise."""

    def __init__(self, names: list[str] | Exception):
        self._names = names

    def get_bind(self):
        return SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

    def execute(self, stmt):
        if isinstance(self._names, Exception):
            raise self._names
        assert "pg_database" in str(stmt) and "datistemplate" in str(stmt)
        return SimpleNamespace(scalars=lambda: iter(self._names))


def _artifact(db_dir, name):
    payload = b"PGDMP" * 10
    (db_dir / name).write_bytes(payload)
    (db_dir / f"{name}.manifest").write_text(
        f"size_bytes={len(payload)}\nsha256={hashlib.sha256(payload).hexdigest()}\n"
        "verified=pg_restore_list\n"
    )


def test_auto_reads_the_instance_catalogue(monkeypatch, tmp_path):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", "auto")
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(tmp_path))
    assert system_service.supervised_databases(
        _PgSession(["eticdocs", "eticmembers", "newapp"])
    ) == (
        ["eticdocs", "eticmembers", "newapp"],
        "instance",
    )


def test_auto_falls_back_to_the_volume_when_the_instance_is_down(monkeypatch, tmp_path):
    """Base injoignable : on continue de surveiller les bases dont on a des dumps — c'est
    exactement là qu'un retard compte. Les globals ne sont pas une base."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", "auto")
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(tmp_path))
    _artifact(tmp_path, "eticmembers_20260830-030000.dump")
    _artifact(tmp_path, "eticdocs_20260823-030000.dump")
    _artifact(tmp_path, "globals_20260830-030000.sql")
    down = _PgSession(ConnectionError("instance injoignable"))
    assert system_service.supervised_databases(down) == (["eticdocs", "eticmembers"], "volume")


def test_auto_on_sqlite_uses_the_volume(db, monkeypatch, tmp_path):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", "auto")
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(tmp_path))
    assert system_service.supervised_databases(db) == ([], "volume")
    _artifact(tmp_path, "eticmembers_20260830-030000.dump")
    assert system_service.supervised_databases(db) == (["eticmembers"], "volume")


def test_an_explicit_list_freezes_the_scope(monkeypatch, tmp_path):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", " eticmembers, eticdocs ")
    assert settings.backup_databases_auto is False
    assert system_service.supervised_databases(_PgSession(["autre"])) == (
        ["eticmembers", "eticdocs"],
        "env",
    )


def test_overview_exposes_the_source_and_a_new_database_appears_unprompted(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """Sur l'instance, une base créée apparaît sur la page sans redéploiement — « aucune
    sauvegarde » tant que le service ne l'a pas dumpée, donc agrégat inconnu, pas vert."""
    from app.core.config import settings
    from tests.conftest import auth_headers

    monkeypatch.setattr(settings, "BACKUP_DATABASES", "auto")
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(tmp_path))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(tmp_path / "media"))
    _artifact(tmp_path, "eticmembers_20260830-030000.dump")
    _artifact(tmp_path, "globals_20260830-030000.sql")
    monkeypatch.setattr(
        system_service,
        "supervised_databases",
        lambda db: (["eticmembers", "newapp"], "instance"),
    )
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    body = client.get("/api/v1/system/backups", headers=auth_headers(m.google_sub, m.email)).json()[
        "database"
    ]
    assert body["databases_source"] == "instance"
    by_name = {d["name"]: d for d in body["databases"]}
    assert set(by_name) == {"eticmembers", "newapp", "globals"}
    assert by_name["eticmembers"]["overdue"] is False
    assert by_name["newapp"]["overdue"] is None and by_name["newapp"]["count"] == 0
    assert body["overdue"] is None

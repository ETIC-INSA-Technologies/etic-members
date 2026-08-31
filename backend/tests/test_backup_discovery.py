"""Découverte des bases à sauvegarder (``BACKUP_DATABASES=auto``).

Le service backup et la page « Gestion serveur » doivent voir les MÊMES bases : ici la
liste vient du catalogue de l'instance quand elle répond, du bucket sinon (les bases dont
on a déjà des sauvegardes), ou d'une liste explicite si l'opérateur fige le périmètre.
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

from app.services import backup_storage as storage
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


def _catalogue(*names: str) -> storage.Catalogue:
    now = datetime.now(UTC)
    return storage.build_catalogue(
        [storage.S3Object(key=n, name=n, size=10, last_modified=now) for n in names]
    )


def test_auto_reads_the_instance_catalogue(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", "auto")
    assert system_service.supervised_databases(
        _PgSession(["eticdocs", "eticmembers", "newapp"])
    ) == (["eticdocs", "eticmembers", "newapp"], "instance")


def test_auto_falls_back_to_the_bucket_when_the_instance_is_down(monkeypatch):
    """Base injoignable : on continue de surveiller les bases dont on a des sauvegardes —
    c'est exactement là qu'un retard compte. Les globals et les médias ne sont pas des bases."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", "auto")
    cat = _catalogue(
        "eticmembers/eticmembers_20260830-030000.dump.enc",
        "eticmembers/eticmembers_20260830-030000.dump.manifest",
        "eticdocs/eticdocs_20260823-030000.dump.enc",  # incomplet, mais la base existe
        "globals/globals_20260830-030000.sql.enc",
        "media/20260830-030000.tar.gz.enc",
    )
    down = _PgSession(ConnectionError("instance injoignable"))
    assert system_service.supervised_databases(down, cat) == (["eticdocs", "eticmembers"], "bucket")


def test_auto_on_sqlite_uses_the_bucket(db, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", "auto")
    assert system_service.supervised_databases(db, _catalogue()) == ([], "bucket")
    cat = _catalogue("eticmembers/eticmembers_20260830-030000.dump.enc")
    assert system_service.supervised_databases(db, cat) == (["eticmembers"], "bucket")


def test_an_explicit_list_freezes_the_scope(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_DATABASES", " eticmembers, eticdocs ")
    assert settings.backup_databases_auto is False
    assert system_service.supervised_databases(_PgSession(["autre"])) == (
        ["eticmembers", "eticdocs"],
        "env",
    )


def test_the_catalogue_pairs_objects_with_their_manifests():
    cat = _catalogue(
        "eticmembers/eticmembers_20260830-030000.dump.enc",
        "eticmembers/eticmembers_20260830-030000.dump.manifest",
        "eticmembers/eticmembers_20260823-030000.dump.enc",
        "media/20260830-030000.manifest",  # manifeste orphelin : pas un artefact
        "_probe/abc",  # sonde : ignorée
        "db/eticmembers_20260101-030000.dump.enc",  # ancien rangement : étranger
    )
    assert cat.reachable
    assert [(a.name, a.complete) for a in cat.artifacts] == [
        ("eticmembers_20260830-030000.dump", True),
        ("eticmembers_20260823-030000.dump", False),
    ]
    assert cat.newest_complete("eticmembers").timestamp == "20260830-030000"
    assert cat.newest_complete("media") is None
    assert [o.name for o in cat.foreign] == ["db/eticmembers_20260101-030000.dump.enc"]
    assert cat.artifacts[0].taken_at == datetime(2026, 8, 30, 3, 0, tzinfo=UTC)

"""Révisions Alembic : contrôles statiques (la suite crée le schéma sans passer par Alembic)."""

from __future__ import annotations

from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

# Largeur de ``alembic_version.version_num`` créée par Alembic : un identifiant plus long fait
# échouer l'``UPDATE alembic_version`` en fin de migration, et le conteneur boucle au démarrage.
VERSION_NUM_MAX_LENGTH = 32


def _script() -> ScriptDirectory:
    backend = Path(__file__).resolve().parent.parent
    cfg = Config(str(backend / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend / "alembic"))
    return ScriptDirectory.from_config(cfg)


def test_revision_ids_fit_alembic_version_column() -> None:
    too_long = [
        rev.revision
        for rev in _script().walk_revisions()
        if len(rev.revision) > VERSION_NUM_MAX_LENGTH
    ]
    assert too_long == []


def test_single_head() -> None:
    assert len(_script().get_heads()) == 1

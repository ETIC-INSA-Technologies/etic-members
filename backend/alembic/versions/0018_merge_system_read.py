"""merge eticmembers.system.read into eticmembers.system.manage

``system.read`` disappears: ``system.manage`` alone now gates the whole system area
(consultation des logs, métriques, sauvegardes et stockage + actions serveur). Groups
holding ``system.read`` are given ``system.manage`` — 0016 already granted it alongside,
so in practice this only repoints stragglers — then the ``system.read`` row is dropped
and ``system.manage``'s metadata is refreshed to say it covers consultation too.

Revision ID: 0018_merge_system_read
Revises: 0017_rename_org_permissions
Create Date: 2026-07-10 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0018_merge_system_read"
down_revision: str | None = "0017_rename_org_permissions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = "eticmembers.system.read"
_NEW = "eticmembers.system.manage"

_NEW_DESCRIPTION = (
    "Consulter les logs, les métriques serveur, les sauvegardes et le stockage ; "
    "résoudre les incidents et supprimer des fichiers du stockage interne."
)


def _perm_id(bind: sa.Connection, code: str):
    return bind.execute(
        sa.text("SELECT id FROM permissions WHERE code = :code").bindparams(code=code)
    ).scalar_one_or_none()


def upgrade() -> None:
    bind = op.get_bind()
    old_id = _perm_id(bind, _OLD)
    if old_id is not None:
        new_id = _perm_id(bind, _NEW)
        if new_id is None:
            # No system.manage row yet: the rename alone realises the merge.
            bind.execute(
                sa.text("UPDATE permissions SET code = :new WHERE id = :id").bindparams(
                    new=_NEW, id=old_id
                )
            )
        else:
            for table, owner in (
                ("group_permissions", "group_id"),
                ("application_permissions", "application_id"),
            ):
                bind.execute(
                    sa.text(
                        f"UPDATE {table} SET permission_id = :new_id "
                        f"WHERE permission_id = :old_id AND NOT EXISTS ("
                        f"  SELECT 1 FROM {table} d "
                        f"  WHERE d.{owner} = {table}.{owner} AND d.permission_id = :new_id)"
                    ).bindparams(new_id=new_id, old_id=old_id)
                )
                bind.execute(
                    sa.text(f"DELETE FROM {table} WHERE permission_id = :old_id").bindparams(
                        old_id=old_id
                    )
                )
            bind.execute(sa.text("DELETE FROM permissions WHERE id = :id").bindparams(id=old_id))
    bind.execute(
        sa.text(
            "UPDATE permissions SET description = :description, is_system = TRUE WHERE code = :code"
        ).bindparams(description=_NEW_DESCRIPTION, code=_NEW)
    )


def downgrade() -> None:
    # The merge loses which groups held system.read only; not reversible.
    raise NotImplementedError("0018_merge_system_read cannot be downgraded")

"""merge eticmembers.access.read and eticmembers.apps.* into eticmembers.access.manage

``access.read``, ``apps.read`` and ``apps.manage`` disappear: ``access.manage`` alone now
gates the whole access area — consultation et gestion des groupes, des permissions et des
applications satellites déclarées. Groups holding any of the merged codes are given
``access.manage`` (their holders gain the corresponding write rights, which is the point
of the merge), then the old rows are dropped and ``access.manage``'s metadata is
refreshed to say what it now covers.

Revision ID: 0019_merge_access_apps
Revises: 0018_merge_system_read
Create Date: 2026-07-10 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0019_merge_access_apps"
down_revision: str | None = "0018_merge_system_read"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = ["eticmembers.access.read", "eticmembers.apps.read", "eticmembers.apps.manage"]
_NEW = "eticmembers.access.manage"

_NEW_DESCRIPTION = "Consulter et gérer les groupes, les permissions et les applications satellites."


def _perm_id(bind: sa.Connection, code: str):
    return bind.execute(
        sa.text("SELECT id FROM permissions WHERE code = :code").bindparams(code=code)
    ).scalar_one_or_none()


def _merge(bind: sa.Connection, old: str, new: str) -> None:
    """Rename ``old`` to ``new``; when ``new`` already exists, repoint the group and
    application links of ``old`` onto it (skipping duplicates) and drop ``old``."""
    old_id = _perm_id(bind, old)
    if old_id is None:
        return
    new_id = _perm_id(bind, new)
    if new_id is None:
        bind.execute(
            sa.text("UPDATE permissions SET code = :new WHERE id = :id").bindparams(
                new=new, id=old_id
            )
        )
        return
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
            sa.text(f"DELETE FROM {table} WHERE permission_id = :old_id").bindparams(old_id=old_id)
        )
    bind.execute(sa.text("DELETE FROM permissions WHERE id = :id").bindparams(id=old_id))


def upgrade() -> None:
    bind = op.get_bind()
    for old in _OLD:
        _merge(bind, old, _NEW)
    bind.execute(
        sa.text(
            "UPDATE permissions SET description = :description, is_system = TRUE WHERE code = :code"
        ).bindparams(description=_NEW_DESCRIPTION, code=_NEW)
    )


def downgrade() -> None:
    # The merge loses which groups held only the read/apps subset; not reversible.
    raise NotImplementedError("0019_merge_access_apps cannot be downgraded")

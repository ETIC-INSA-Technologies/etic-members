"""rename eticmembers.organization.* to eticmembers.org.*

Pure rename, no merge: ``organization.read``/``organization.manage`` become ``org.read``/
``org.manage`` (and their ``scope`` follows, since the scope mirrors the middle segment of
the code everywhere else). The codes are shorter to read in the ``require_permission(...)``
guards without changing what they gate.

``group_permissions`` and ``application_permissions`` reference permissions by ``id``, so
updating the code in place preserves every existing grant. Renaming rather than
create-and-drop is what keeps those grants: the seed is create-only, so a permission left
behind under its old code would stay attached to its groups while no guard reads it.

Revision ID: 0017_rename_organization_permissions
Revises: 0016_consolidate_permissions
Create Date: 2026-07-10 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0017_rename_organization_permissions"
down_revision: str | None = "0016_consolidate_permissions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (old code, new code, new scope)
_RENAMES: list[tuple[str, str, str]] = [
    ("eticmembers.organization.read", "eticmembers.org.read", "org"),
    ("eticmembers.organization.manage", "eticmembers.org.manage", "org"),
]


def _rename(pairs: list[tuple[str, str, str]]) -> None:
    bind = op.get_bind()
    for old_code, new_code, scope in pairs:
        bind.execute(
            sa.text(
                "UPDATE permissions SET code = :new_code, scope = :scope WHERE code = :old_code"
            ),
            {"old_code": old_code, "new_code": new_code, "scope": scope},
        )


def upgrade() -> None:
    _rename(_RENAMES)


def downgrade() -> None:
    _rename([(new, old, "organization") for old, new, _ in _RENAMES])

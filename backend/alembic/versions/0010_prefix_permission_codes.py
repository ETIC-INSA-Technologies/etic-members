"""prefix ETIC Members permission codes with "eticmembers."

Every permission code now starts with the code of the application that owns it
("{app_code}.…"). The central app's own permissions move from "ressource.action" to
"eticmembers.ressource.action". Wildcard ("*") and already-prefixed satellite
permissions (e.g. "eticdocs.read") are untouched.

Revision ID: 0010_prefix_permission_codes
Revises: 0009_member_technical_ids
Create Date: 2026-07-08 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0010_prefix_permission_codes"
down_revision: str | None = "0009_member_technical_ids"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Codes owned by the central ETIC Members application (seeded + the special
# system-override permission). Anything else — wildcard, satellite-app codes,
# custom codes — is left as-is.
_ETIC_MEMBERS_CODES: list[str] = [
    "profile.read",
    "profile.update",
    "members.read",
    "members.create",
    "members.update",
    "members.delete",
    "members.disable",
    "groups.read",
    "groups.manage",
    "permissions.read",
    "permissions.manage",
    "apps.read",
    "apps.manage",
    "board.read",
    "board.manage",
    "president.read",
    "president.manage",
    "settings.read",
    "settings.manage",
    "logs.read",
    "system.manage",
]

_PREFIX = "eticmembers."


def _rename(old: str, new: str) -> None:
    # Skip when the target code already exists (idempotence / partially-seeded DBs):
    # the unique constraint on permissions.code would otherwise abort the migration.
    op.execute(
        sa.text(
            "UPDATE permissions SET code = :new "
            "WHERE code = :old "
            "AND NOT EXISTS (SELECT 1 FROM permissions p WHERE p.code = :new)"
        ).bindparams(old=old, new=new)
    )


def upgrade() -> None:
    for code in _ETIC_MEMBERS_CODES:
        _rename(code, f"{_PREFIX}{code}")


def downgrade() -> None:
    for code in _ETIC_MEMBERS_CODES:
        _rename(f"{_PREFIX}{code}", code)

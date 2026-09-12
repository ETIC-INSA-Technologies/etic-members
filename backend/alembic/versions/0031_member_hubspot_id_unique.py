"""members.hubspot_id: partial unique index (identity-matching key)

``hubspot_id`` is the HubSpot USER id of the member (the CRM seat, numeric), used by
satellites to match the connected HubSpot user to a member — so it must be unique when set.
Partial index: NULL stays the common case.

The migration refuses to run while duplicates exist (it lists them, values redacted to the
member ids) — deduplicating is an admin decision, not something to guess here. Values that
are not purely numeric are left in place but reported: they cannot be a HubSpot user id and
should be cleaned up from the admin (the API now rejects such values on write).

Revision ID: 0031_member_hubspot_id_unique
Revises: 0030_sso_refresh_tokens
Create Date: 2026-09-12 00:00:00.000000
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0031_member_hubspot_id_unique"
down_revision: str | Sequence[str] | None = "0030_sso_refresh_tokens"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

INDEX_NAME = "uq_members_hubspot_id"


def upgrade() -> None:
    bind = op.get_bind()

    duplicates = bind.execute(
        sa.text(
            "SELECT hubspot_id, COUNT(*) AS n FROM members "
            "WHERE hubspot_id IS NOT NULL GROUP BY hubspot_id HAVING COUNT(*) > 1"
        )
    ).all()
    if duplicates:
        details = ", ".join(f"{row[0]!r} ({row[1]} membres)" for row in duplicates)
        raise RuntimeError(
            "Migration 0031 refusée : plusieurs membres portent le même hubspot_id — "
            f"{details}. Tranchez dans l'admin (un seul membre par identifiant HubSpot), "
            "puis relancez."
        )

    if bind.dialect.name == "postgresql":
        non_numeric = bind.execute(
            sa.text(
                "SELECT COUNT(*) FROM members "
                "WHERE hubspot_id IS NOT NULL AND hubspot_id !~ '^[0-9]{1,20}$'"
            )
        ).scalar_one()
        if non_numeric:
            logger.warning(
                "%d membre(s) portent un hubspot_id qui n'est pas un identifiant "
                "d'utilisateur HubSpot (numérique). À nettoyer depuis l'admin : ces valeurs "
                "ne peuvent correspondre à aucun utilisateur HubSpot.",
                non_numeric,
            )

    op.create_index(
        INDEX_NAME,
        "members",
        ["hubspot_id"],
        unique=True,
        postgresql_where=sa.text("hubspot_id IS NOT NULL"),
        sqlite_where=sa.text("hubspot_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index(INDEX_NAME, table_name="members")

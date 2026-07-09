"""add controlled ``type`` column to mandates (cahier §8.7)

Revision ID: 0006_mandate_type
Revises: 0005_member_last_login_at
Create Date: 2026-07-07 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0006_mandate_type"
down_revision: str | None = "0005_member_last_login_at"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Add with a server_default so existing rows get a valid value, then backfill the
    # recognisable officer roles from the free-text ``role`` column.
    op.add_column(
        "mandates",
        sa.Column("type", sa.String(length=50), nullable=False, server_default="other"),
    )
    op.create_index("ix_mandates_type", "mandates", ["type"])
    op.execute(
        "UPDATE mandates SET type = 'president' "
        "WHERE lower(role) IN ('président', 'president', 'présidente', 'presidente')"
    )
    op.execute(
        "UPDATE mandates SET type = 'treasurer' "
        "WHERE lower(role) IN ('trésorier', 'tresorier', 'trésorière', 'tresoriere')"
    )
    op.execute(
        "UPDATE mandates SET type = 'secretary_general' "
        "WHERE lower(role) IN ('secrétaire général', 'secretaire general', "
        "'secrétaire générale', 'secretaire generale')"
    )
    # Drop the server_default: new rows must specify the type explicitly.
    with op.batch_alter_table("mandates") as batch:
        batch.alter_column("type", server_default=None)


def downgrade() -> None:
    op.drop_index("ix_mandates_type", table_name="mandates")
    op.drop_column("mandates", "type")

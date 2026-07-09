"""add members.account_type (person | functional)

Revision ID: 0002_member_account_type
Revises: 0001_initial
Create Date: 2026-07-06 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0002_member_account_type"
down_revision: str | None = "0001_initial"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Existing rows are all real-person accounts: backfill with server_default,
    # then drop the default so the value is always set explicitly by the app.
    op.add_column(
        "members",
        sa.Column(
            "account_type",
            sa.String(length=20),
            nullable=False,
            server_default="person",
        ),
    )
    op.create_check_constraint(
        "ck_members_account_type",
        "members",
        "account_type IN ('person', 'functional')",
    )
    op.create_index(
        op.f("ix_members_account_type"), "members", ["account_type"], unique=False
    )
    op.alter_column("members", "account_type", server_default=None)


def downgrade() -> None:
    op.drop_index(op.f("ix_members_account_type"), table_name="members")
    op.drop_constraint("ck_members_account_type", "members", type_="check")
    op.drop_column("members", "account_type")

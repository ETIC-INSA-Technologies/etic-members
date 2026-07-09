"""add members.last_login_at (last authentication timestamp)

Revision ID: 0005_member_last_login_at
Revises: 0004_rename_audit_logs_to_logs
Create Date: 2026-07-07 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0005_member_last_login_at"
down_revision: str | None = "0004_rename_audit_logs_to_logs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Nullable: NULL means the account has never authenticated yet.
    op.add_column(
        "members",
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_members_last_login_at", "members", ["last_login_at"])


def downgrade() -> None:
    op.drop_index("ix_members_last_login_at", table_name="members")
    op.drop_column("members", "last_login_at")

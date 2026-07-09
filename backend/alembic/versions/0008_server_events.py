"""add ``server_events`` table for server-side incident monitoring

Records unhandled exceptions, backup failures and background-task errors so
administrators can monitor platform health from the admin UI. Distinct from the
``logs`` audit trail (which records user actions).

Revision ID: 0008_server_events
Revises: 0007_drop_member_pending_status
Create Date: 2026-07-07 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision: str = "0008_server_events"
down_revision: str | None = "0007_drop_member_pending_status"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "server_events",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("level", sa.String(length=20), nullable=False, server_default="error"),
        sa.Column("source", sa.String(length=50), nullable=False),
        sa.Column("message", sa.String(length=500), nullable=False),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.Column(
            "context",
            sa.JSON().with_variant(JSONB, "postgresql"),
            nullable=True,
        ),
        sa.Column("http_method", sa.String(length=10), nullable=True),
        sa.Column("path", sa.String(length=500), nullable=True),
        sa.Column("status_code", sa.Integer(), nullable=True),
        sa.Column("resolved", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "resolved_by_member_id",
            sa.Uuid(),
            sa.ForeignKey("members.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_index("ix_server_events_level", "server_events", ["level"])
    op.create_index("ix_server_events_source", "server_events", ["source"])
    op.create_index("ix_server_events_resolved", "server_events", ["resolved"])
    op.create_index("ix_server_events_created_at", "server_events", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_server_events_created_at", table_name="server_events")
    op.drop_index("ix_server_events_resolved", table_name="server_events")
    op.drop_index("ix_server_events_source", table_name="server_events")
    op.drop_index("ix_server_events_level", table_name="server_events")
    op.drop_table("server_events")

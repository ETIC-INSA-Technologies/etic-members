"""Annual mandate handover: scheduled status changes + shared draft

``scheduled_status_changes`` holds the member statuses decided during the handover,
applied by the API's background task on the changeover day (one pending row per member).
``handover_drafts`` holds the single shared in-progress preparation (JSONB payload).
See app/models/handover.py.

Revision ID: 0021_handover
Revises: 0020_sso
Create Date: 2026-07-13 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision: str = "0021_handover"
down_revision: str | Sequence[str] | None = "0020_sso"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "scheduled_status_changes",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("member_id", sa.Uuid(), nullable=False),
        sa.Column("target_status", sa.String(length=20), nullable=False),
        sa.Column("apply_on", sa.Date(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["member_id"], ["members.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by"], ["members.id"], ondelete="SET NULL"),
        sa.UniqueConstraint("member_id"),
        sa.CheckConstraint(
            "target_status IN ('active', 'alumni', 'disabled')",
            name="ck_scheduled_status_changes_target_status",
        ),
    )
    op.create_index(
        "ix_scheduled_status_changes_apply_on", "scheduled_status_changes", ["apply_on"]
    )

    op.create_table(
        "handover_drafts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("target_year", sa.String(length=9), nullable=False),
        sa.Column("payload", JSONB(), nullable=False),
        sa.Column("updated_by", sa.Uuid(), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["updated_by"], ["members.id"], ondelete="SET NULL"),
    )


def downgrade() -> None:
    op.drop_table("handover_drafts")
    op.drop_index("ix_scheduled_status_changes_apply_on", table_name="scheduled_status_changes")
    op.drop_table("scheduled_status_changes")

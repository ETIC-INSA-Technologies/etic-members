"""Forced backups: request queue for the « Sauvegarder maintenant » button

``backup_runs`` holds one row per forced backup: the API queues it (pending) and the
backup / media-backup container claims it on its next poll, then writes the outcome
back. See app/models/backup_run.py.

Revision ID: 0023_backup_runs
Revises: 0022_member_import
Create Date: 2026-07-13 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0023_backup_runs"
down_revision: str | Sequence[str] | None = "0022_member_import"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "backup_runs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("target", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("requested_by", sa.Uuid(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("message", sa.Text(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["requested_by"], ["members.id"], ondelete="SET NULL"),
    )
    op.create_index("ix_backup_runs_target", "backup_runs", ["target"])


def downgrade() -> None:
    op.drop_index("ix_backup_runs_target", table_name="backup_runs")
    op.drop_table("backup_runs")

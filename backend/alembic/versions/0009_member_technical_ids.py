"""add HubSpot and Slack identifiers to members

Revision ID: 0009_member_technical_ids
Revises: 0008_server_events
Create Date: 2026-07-07 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0009_member_technical_ids"
down_revision: str | None = "0008_server_events"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # External service identifiers, nullable and shared by both account types.
    op.add_column("members", sa.Column("hubspot_id", sa.String(length=64), nullable=True))
    op.add_column("members", sa.Column("slack_id", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("members", "slack_id")
    op.drop_column("members", "hubspot_id")

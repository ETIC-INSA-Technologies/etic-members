"""add ``app_settings`` table for admin-overridable application settings

Stores the live value of settings an administrator can change from the
"Paramètres" page without a redeploy (backup retention counts, backup CRON
cadences, mandate-year boundary). Key/value; a key absent from the table means
"use the .env default" (see app.services.app_settings).

Revision ID: 0011_app_settings
Revises: 0010_prefix_permission_codes
Create Date: 2026-07-08 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0011_app_settings"
down_revision: str | None = "0010_prefix_permission_codes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "app_settings",
        sa.Column("key", sa.String(length=100), primary_key=True),
        sa.Column("value", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_table("app_settings")

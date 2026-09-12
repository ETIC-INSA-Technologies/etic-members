"""SSO refresh tokens: ``sso_refresh_tokens`` table

Adds the stateful refresh-token half of the satellite SSO (app/models/sso_refresh_token.py):
opaque tokens stored hashed, chained by rotation (``family_id`` / ``replaced_by_id``),
snapshotting ``members.token_version`` so a logout also cuts satellite sessions.

Revision ID: 0030_sso_refresh_tokens
Revises: 0029_logs_append_only
Create Date: 2026-09-12 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0030_sso_refresh_tokens"
down_revision: str | Sequence[str] | None = "0029_logs_append_only"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "sso_refresh_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("application_id", sa.Uuid(), nullable=False),
        sa.Column("member_id", sa.Uuid(), nullable=False),
        sa.Column("family_id", sa.Uuid(), nullable=False),
        sa.Column("token_version", sa.Integer(), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replaced_by_id", sa.Uuid(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["application_id"], ["applications.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["member_id"], ["members.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["replaced_by_id"], ["sso_refresh_tokens.id"], ondelete="SET NULL"
        ),
    )
    op.create_index(
        op.f("ix_sso_refresh_tokens_token_hash"), "sso_refresh_tokens", ["token_hash"], unique=True
    )
    op.create_index(
        op.f("ix_sso_refresh_tokens_application_id"),
        "sso_refresh_tokens",
        ["application_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_sso_refresh_tokens_member_id"), "sso_refresh_tokens", ["member_id"], unique=False
    )
    op.create_index(
        op.f("ix_sso_refresh_tokens_family_id"), "sso_refresh_tokens", ["family_id"], unique=False
    )


def downgrade() -> None:
    op.drop_table("sso_refresh_tokens")

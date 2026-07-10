"""SSO for satellite applications: authorization codes table + application SSO fields

Merges the two 0019 heads, then adds ``applications.sso_enabled`` / ``applications.redirect_uris``
and creates ``sso_authorization_codes`` (one-time codes bridging the /authorize redirect —
only the SHA-256 of a code is ever stored; see app/models/sso_code.py).

Revision ID: 0020_sso
Revises: 0019_merge_access_apps, 0019_single_mandate_per_year
Create Date: 2026-07-10 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0020_sso"
down_revision: str | Sequence[str] | None = (
    "0019_merge_access_apps",
    "0019_single_mandate_per_year",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "applications",
        sa.Column("sso_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column("applications", sa.Column("redirect_uris", sa.Text(), nullable=True))

    op.create_table(
        "sso_authorization_codes",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("application_id", sa.Uuid(), nullable=False),
        sa.Column("member_id", sa.Uuid(), nullable=False),
        sa.Column("redirect_uri", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["application_id"], ["applications.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["member_id"], ["members.id"], ondelete="CASCADE"),
    )
    op.create_index(
        op.f("ix_sso_authorization_codes_code_hash"),
        "sso_authorization_codes",
        ["code_hash"],
        unique=True,
    )
    op.create_index(
        op.f("ix_sso_authorization_codes_application_id"),
        "sso_authorization_codes",
        ["application_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_sso_authorization_codes_member_id"),
        "sso_authorization_codes",
        ["member_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_table("sso_authorization_codes")
    op.drop_column("applications", "redirect_uris")
    op.drop_column("applications", "sso_enabled")

"""add person/functional profile fields to members (phone, birth_date, role)

Revision ID: 0003_member_profile_fields
Revises: 0002_member_account_type
Create Date: 2026-07-06 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0003_member_profile_fields"
down_revision: str | None = "0002_member_account_type"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # All nullable: a functional account has role only, a person has phone/birth_date only.
    op.add_column("members", sa.Column("phone", sa.String(length=30), nullable=True))
    op.add_column("members", sa.Column("birth_date", sa.Date(), nullable=True))
    op.add_column("members", sa.Column("role", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("members", "role")
    op.drop_column("members", "birth_date")
    op.drop_column("members", "phone")

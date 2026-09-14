"""applications: previous secret kept for an overlap window after a rotation

Rotating a satellite's secret used to cut it off instantly: every call failed until the
satellite was redeployed with the new value. ``previous_secret_hash`` keeps the replaced
hash and ``previous_secret_expires_at`` bounds how long it is still accepted
(APPLICATION_SECRET_OVERLAP_SECONDS, see auth/satellite.py). Both NULL until a rotation;
cleared by a revocation.

Revision ID: 0033_application_secret_overlap
Revises: 0032_sso_hardening
Create Date: 2026-09-14 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0033_application_secret_overlap"
down_revision: str | Sequence[str] | None = "0032_sso_hardening"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "applications", sa.Column("previous_secret_hash", sa.String(length=64), nullable=True)
    )
    op.add_column(
        "applications",
        sa.Column("previous_secret_expires_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("applications", "previous_secret_expires_at")
    op.drop_column("applications", "previous_secret_hash")

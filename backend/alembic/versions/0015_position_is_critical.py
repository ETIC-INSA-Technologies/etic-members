"""drop ``positions.is_system``: a position's criticality is derived, not tagged

``positions.is_system`` was a persisted tag, written only by the seed and never recomputed.
It therefore drifted from reality in both directions: a position created from the admin UI
with a critical group was left ``false`` (unprotected), and a seeded position stripped of its
last critical group stayed ``true`` (undeletable forever — the production symptom).

Criticality is now derived at read time from the position's mandatory groups
(``Position.is_critical`` — true iff any linked group has ``groups.is_system``), so it can
never disagree with the rights the position actually confers.

No data migration is needed on upgrade: every row's criticality is recomputed from
``position_groups``. The downgrade rebuilds the column with that same derivation, which is
the closest faithful reconstruction of the value the column *should* have held.

Revision ID: 0015_position_is_critical
Revises: 0014_position_pole
Create Date: 2026-07-10 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0015_position_is_critical"
down_revision: str | None = "0014_position_pole"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_column("positions", "is_system")


def downgrade() -> None:
    op.add_column(
        "positions",
        sa.Column("is_system", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.get_bind().execute(
        sa.text(
            "UPDATE positions SET is_system = true WHERE id IN ("
            "  SELECT pg.position_id FROM position_groups pg"
            "  JOIN groups g ON g.id = pg.group_id WHERE g.is_system"
            ")"
        )
    )
    op.alter_column("positions", "is_system", server_default=None)

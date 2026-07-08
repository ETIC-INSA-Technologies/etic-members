"""rename ``mandates.school_year`` to ``mandate_year``

The mandate period label ("2026-2027") is the *mandate year*, delimited by the
mandate changeover date (``mandate_changeover`` setting). "School year" was legacy
wording that suggested a second, distinct concept; there is only one — the mandate
year. This renames the column (and its index) to match the vocabulary used across
the API and UI.

Revision ID: 0013_rename_school_year
Revises: 0012_positions
Create Date: 2026-07-08 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0013_rename_school_year"
down_revision: str | None = "0012_positions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column("mandates", "school_year", new_column_name="mandate_year")
    op.execute("ALTER INDEX IF EXISTS ix_mandates_school_year RENAME TO ix_mandates_mandate_year")


def downgrade() -> None:
    op.execute("ALTER INDEX IF EXISTS ix_mandates_mandate_year RENAME TO ix_mandates_school_year")
    op.alter_column("mandates", "mandate_year", new_column_name="school_year")

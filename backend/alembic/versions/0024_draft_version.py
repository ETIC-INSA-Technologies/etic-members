"""Server drafts: optimistic locking + « un seul brouillon » as a database invariant

Both draft tables (``handover_drafts``, ``member_import_drafts``) gain:

* ``version`` — the optimistic lock. The draft is shared and autosaved every second or so,
  so without it two admins preparing the same operation overwrite each other silently.
  Existing rows start at 1 (the client reads the version before it may write).
* ``singleton`` — a constant-true column under a unique index. « Un seul brouillon » was
  guaranteed by nothing: two concurrent saves on an empty table both saw no row and both
  inserted. Any legacy extra row is dropped first (the most recently updated one wins,
  which is the row the application already read), otherwise the index could not be created.

See app/models/handover.py, app/models/member_import.py, app/services/drafts.py.

Revision ID: 0024_draft_version
Revises: 0023_backup_runs
Create Date: 2026-07-13 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0024_draft_version"
down_revision: str | Sequence[str] | None = "0023_backup_runs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLES = ("handover_drafts", "member_import_drafts")


def upgrade() -> None:
    for table in _TABLES:
        # Only the row the application actually read (« the most recent wins ») may survive:
        # the unique index below would otherwise be impossible to create.
        op.execute(
            sa.text(
                f"DELETE FROM {table} WHERE id NOT IN "  # noqa: S608 — table name is a literal
                f"(SELECT id FROM {table} ORDER BY updated_at DESC LIMIT 1)"
            )
        )
        op.add_column(
            table,
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        )
        op.add_column(
            table,
            sa.Column("singleton", sa.Boolean(), nullable=False, server_default=sa.true()),
        )
        op.create_check_constraint(f"ck_{table}_singleton", table, sa.text("singleton"))
        op.create_unique_constraint(f"uq_{table}_singleton", table, ["singleton"])


def downgrade() -> None:
    for table in _TABLES:
        op.drop_constraint(f"uq_{table}_singleton", table, type_="unique")
        op.drop_constraint(f"ck_{table}_singleton", table, type_="check")
        op.drop_column(table, "singleton")
        op.drop_column(table, "version")

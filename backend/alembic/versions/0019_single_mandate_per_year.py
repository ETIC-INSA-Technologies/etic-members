"""one mandate per member and per mandate year (no cumul des mandats)

The unique key on ``mandates`` drops ``position_id``: a member may no longer hold two
positions on the same mandate year. Taking another function is an *update* of the existing
mandate, not a second row.

Existing rows may violate this. Dropping the extra mandates here would silently revoke the
RBAC groups those positions grant, so the migration **aborts** instead and names the offending
(member, year) pairs: an administrator picks which position each member keeps, then re-runs it.

Revision ID: 0019_single_mandate_per_year
Revises: 0018_merge_system_read
Create Date: 2026-07-10 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0019_single_mandate_per_year"
down_revision: str | None = "0018_merge_system_read"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _assert_no_cumul(conn: sa.Connection) -> None:
    rows = conn.execute(
        sa.text(
            "SELECT m.email, ma.mandate_year, string_agg(p.name, ', ' ORDER BY p.name) "
            "FROM mandates ma "
            "JOIN members m ON m.id = ma.member_id "
            "JOIN positions p ON p.id = ma.position_id "
            "GROUP BY m.email, ma.mandate_year HAVING count(*) > 1 "
            "ORDER BY ma.mandate_year, m.email"
        )
    ).fetchall()
    if not rows:
        return
    details = "\n".join(f"  - {email} ({year}) : {names}" for email, year, names in rows)
    raise RuntimeError(
        "Impossible d'appliquer la contrainte « un seul poste par membre et par année » : "
        f"{len(rows)} membre(s) cumulent des mandats.\n{details}\n"
        "Supprimez les mandats en trop (en ne gardant qu'un poste par membre et par année), "
        "puis relancez la migration."
    )


def upgrade() -> None:
    conn = op.get_bind()
    _assert_no_cumul(conn)

    op.drop_constraint("uq_mandate_member_position_year", "mandates", type_="unique")
    op.create_unique_constraint(
        "uq_mandate_member_year",
        "mandates",
        ["member_id", "mandate_year"],
    )


def downgrade() -> None:
    op.drop_constraint("uq_mandate_member_year", "mandates", type_="unique")
    op.create_unique_constraint(
        "uq_mandate_member_position_year",
        "mandates",
        ["member_id", "position_id", "mandate_year"],
    )

"""drop the ``pending`` member status (cahier §8.2)

The ``pending`` status carried no functional meaning: the only status that gates access is
``disabled`` (see app.auth.deps.get_current_member), and rights come from RBAC groups, not
from the status. Existing ``pending`` rows are migrated to ``active``.

Revision ID: 0007_drop_member_pending_status
Revises: 0006_mandate_type
Create Date: 2026-07-07 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0007_drop_member_pending_status"
down_revision: str | None = "0006_mandate_type"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Migrate existing rows before tightening the constraint.
    op.execute("UPDATE members SET status = 'active' WHERE status = 'pending'")
    op.drop_constraint("ck_members_status", "members", type_="check")
    op.create_check_constraint(
        "ck_members_status", "members", "status IN ('active', 'alumni', 'disabled')"
    )


def downgrade() -> None:
    op.drop_constraint("ck_members_status", "members", type_="check")
    op.create_check_constraint(
        "ck_members_status",
        "members",
        "status IN ('active', 'alumni', 'disabled', 'pending')",
    )

"""rename audit_logs table to logs and permission audit.read to logs.read

Renames the append-only audit table ``audit_logs`` to ``logs`` (with its indexes)
and migrates the RBAC permission ``audit.read`` -> ``logs.read`` (code + scope) for
any already-seeded rows. Data-preserving: the table is renamed, not recreated.

Revision ID: 0004_rename_audit_logs_to_logs
Revises: 0003_member_profile_fields
Create Date: 2026-07-06 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0004_rename_audit_logs_to_logs"
down_revision: str | None = "0003_member_profile_fields"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# audit_logs index -> logs index
_INDEX_RENAMES = [
    ("ix_audit_logs_action", "ix_logs_action"),
    ("ix_audit_logs_actor_member_id", "ix_logs_actor_member_id"),
    ("ix_audit_logs_created_at", "ix_logs_created_at"),
    ("ix_audit_logs_resource_id", "ix_logs_resource_id"),
]


def upgrade() -> None:
    op.rename_table("audit_logs", "logs")
    for old, new in _INDEX_RENAMES:
        op.execute(f'ALTER INDEX "{old}" RENAME TO "{new}"')
    op.execute(
        "UPDATE permissions SET code = 'logs.read', scope = 'logs' WHERE code = 'audit.read'"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE permissions SET code = 'audit.read', scope = 'audit' WHERE code = 'logs.read'"
    )
    for old, new in _INDEX_RENAMES:
        op.execute(f'ALTER INDEX "{new}" RENAME TO "{old}"')
    op.rename_table("logs", "audit_logs")

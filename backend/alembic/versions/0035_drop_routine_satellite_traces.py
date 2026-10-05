"""Journal d'audit : suppression des traces ``sso.token_revoked`` et ``authz.read``.

Ces deux actions ne sont plus écrites : une déconnexion satellite (``POST /sso/revoke``) et une
lecture des droits (``GET /authz/permissions``) sont du trafic de routine qui noyait le
journal. Les révocations significatives gardent leurs propres traces
(``sso.refresh_reuse_detected``, ``sso.all_tokens_revoked``), et le droit de lire est le scope
rattaché à l'application (``application_permission.added``).

Les lignes historiques sont supprimées pour que le journal soit cohérent avec le code. La
migration tourne avec le rôle propriétaire : le REVOKE DELETE de ``0029_logs_append_only`` ne
vise que le runtime (``eticmembers_app``) et ne la bloque pas.

Irréversible : le downgrade ne recrée rien (les lignes sont perdues).

Revision ID: 0035_drop_routine_satellite_traces
Revises: 0034_member_theme
Create Date: 2026-10-05 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0035_drop_routine_satellite_traces"
down_revision: str | Sequence[str] | None = "0034_member_theme"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DROPPED_ACTIONS = ("sso.token_revoked", "authz.read")


def upgrade() -> None:
    op.get_bind().execute(
        sa.text("DELETE FROM logs WHERE action IN :actions").bindparams(
            sa.bindparam("actions", expanding=True)
        ),
        {"actions": list(DROPPED_ACTIONS)},
    )


def downgrade() -> None:
    pass  # lignes supprimées définitivement

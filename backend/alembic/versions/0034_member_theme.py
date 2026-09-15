"""members.theme : apparence de l'interface d'administration choisie par le membre.

``system`` (défaut) suit le réglage du système / navigateur, ``light`` et ``dark`` forcent un
thème. Préférence d'interface, pas donnée de profil : modifiable par le membre lui-même via
``PATCH /me/preferences`` sans permission particulière.

Valeurs contrôlées par un CHECK, comme ``status`` et ``gender`` (pas de type ENUM PostgreSQL).
``server_default`` : les membres déjà en base héritent de ``system``, soit le comportement
d'avant cette migration.

Revision ID: 0034_member_theme
Revises: 0033_application_secret_overlap
Create Date: 2026-09-15 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0034_member_theme"
down_revision: str | Sequence[str] | None = "0033_application_secret_overlap"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "members",
        sa.Column("theme", sa.String(length=10), nullable=False, server_default="system"),
    )
    op.create_check_constraint(
        "ck_members_theme",
        "members",
        "theme IN ('system', 'light', 'dark')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_members_theme", "members", type_="check")
    op.drop_column("members", "theme")

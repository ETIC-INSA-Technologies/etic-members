"""members.gender : civilité du membre (M / Mme).

Colonne nullable : les membres déjà en base n'ont pas l'information, et rien ne peut la
deviner. Le champ est pourtant obligatoire pour une personne — l'obligation est portée par
l'interface (le dialogue de complétion de profil s'ouvre à la connexion tant qu'il manque),
pas par un NOT NULL qui rendrait cette migration impossible à appliquer.

Valeurs contrôlées par un CHECK, comme ``status`` et ``account_type`` (pas de type ENUM
PostgreSQL) ; NULL reste accepté. Un compte fonctionnel garde la colonne à NULL
(``Member.PERSON_ONLY_FIELDS``).

Revision ID: 0026_member_gender
Revises: 0025_token_version
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0026_member_gender"
down_revision = "0025_token_version"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("members", sa.Column("gender", sa.String(length=10), nullable=True))
    op.create_check_constraint(
        "ck_members_gender",
        "members",
        "gender IS NULL OR gender IN ('male', 'female')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_members_gender", "members", type_="check")
    op.drop_column("members", "gender")

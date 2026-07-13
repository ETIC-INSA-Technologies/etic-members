"""members.token_version : révocation des sessions d'un membre.

Ajoute la génération de session reprise dans le jeton (claim ``tv``, auth/session.py).
Incrémenter la colonne invalide instantanément tous les jetons de CE membre — ce qui
n'existait pas : un jeton volé restait valide jusqu'à son ``exp`` (30 jours avec
« rester connecté ») et le seul remède était de rotater ``SESSION_SECRET``, donc de
déconnecter tout le monde.

``server_default='1'`` et ``NOT NULL`` : les lignes existantes prennent la valeur 1, qui
est aussi la version supposée d'un jeton émis avant cette migration (jeton sans claim
``tv``). La mise en production ne déconnecte donc personne.

Revision ID: 0025_token_version
Revises: 0024_draft_version
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0025_token_version"
down_revision = "0024_draft_version"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "members",
        sa.Column("token_version", sa.Integer(), nullable=False, server_default="1"),
    )


def downgrade() -> None:
    op.drop_column("members", "token_version")

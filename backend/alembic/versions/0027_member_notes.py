"""members.notes : note libre sur la fiche membre.

Commune aux deux types de compte (personne et fonctionnel) — contrairement à
`gender`/`hubspot_id`/`role`, la colonne n'appartient à aucun des deux ensembles
`PERSON_ONLY_FIELDS`/`FUNCTIONAL_ONLY_FIELDS` et n'est donc jamais vidée par une
conversion de type.

Colonne `TEXT` sans borne : la limite de longueur est une règle métier portée par les
schémas Pydantic (`settings.NOTES_MAX_LENGTH`, réglable dans le `.env`), pas par la base.
La faire porter par la colonne obligerait à une migration à chaque ajustement du plafond.

Revision ID: 0027_member_notes
Revises: 0026_member_gender
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0027_member_notes"
down_revision = "0026_member_gender"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("members", sa.Column("notes", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("members", "notes")

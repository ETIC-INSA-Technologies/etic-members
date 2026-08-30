"""Backups multi-bases (instance ETIC Data) : un run par base dans ``backup_runs``.

Le service backup sauvegarde désormais TOUTE l'instance mutualisée ETIC Data : un
``pg_dump -Fc`` par base listée dans ``BACKUP_DATABASES`` (``eticmembers``, ``eticdocs``)
plus un dump des globals (rôles/GRANTs) par exécution. Chaque base laisse son propre run —
d'où la colonne ``database_name`` — et la page « Gestion serveur » affiche la taille de
l'artefact produit — d'où ``size_bytes``.

Backfill : les runs "database" antérieurs concernaient tous l'ancienne base locale
``etic`` (postgres 16 du compose, remplacée par ETIC Data) ; ils sont étiquetés ``'etic'``
pour que l'historique d'avant-bascule reste lisible comme tel. Les runs "media" ne portent
pas de base (NULL).

Revision ID: 0028_backup_run_database
Revises: 0027_member_notes
Create Date: 2026-08-30 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0028_backup_run_database"
down_revision: str | Sequence[str] | None = "0027_member_notes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("backup_runs", sa.Column("database_name", sa.String(length=64), nullable=True))
    op.add_column("backup_runs", sa.Column("size_bytes", sa.BigInteger(), nullable=True))
    op.create_index("ix_backup_runs_database_name", "backup_runs", ["database_name"])
    op.execute("UPDATE backup_runs SET database_name = 'etic' WHERE target = 'database'")


def downgrade() -> None:
    op.drop_index("ix_backup_runs_database_name", table_name="backup_runs")
    op.drop_column("backup_runs", "size_bytes")
    op.drop_column("backup_runs", "database_name")

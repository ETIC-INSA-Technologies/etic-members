"""Journal d'audit immuable : REVOKE UPDATE/DELETE/TRUNCATE sur ``logs`` pour le runtime.

C'est la raison d'être de la séparation owner/app introduite avec l'instance ETIC Data :
les migrations tournent avec ``eticmembers_owner`` (propriétaire des tables), le runtime
avec ``eticmembers_app`` (DML seul). Le propriétaire d'une table ignore les REVOKE sur ses
propres objets — mais ``eticmembers_app`` ne possède rien, donc ce REVOKE tient : même
compromise, l'application ne peut plus réécrire ni purger l'historique d'audit. Seuls
INSERT et SELECT lui restent (le journal est append-only par conception, cf.
``app/models/log.py``).

Dialecte PostgreSQL uniquement (no-op sur SQLite, où tournent les tests), et simple
WARNING si le rôle n'existe pas (dev/CI sur un postgres non provisionné par
``scripts/init_db_roles.sql``) : la migration ne doit casser aucun environnement.

Revision ID: 0029_logs_append_only
Revises: 0028_backup_run_database
Create Date: 2026-08-30 00:00:00.000000
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0029_logs_append_only"
down_revision: str | Sequence[str] | None = "0028_backup_run_database"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Le nom exact de la table de journal d'audit de l'application (cahier §8.10).
AUDIT_TABLE = "logs"
APP_ROLE = "eticmembers_app"

logger = logging.getLogger("alembic.runtime.migration")


def _role_exists(role: str) -> bool:
    return (
        op.get_bind()
        .execute(sa.text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": role})
        .scalar()
        is not None
    )


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return  # no-op : l'immutabilité par rôles n'a de sens que sur PostgreSQL
    if not _role_exists(APP_ROLE):
        logger.warning(
            "Rôle %s introuvable : REVOKE sur %s non appliqué (environnement de dev/test "
            "sans provisionnement ETIC Data — voir scripts/init_db_roles.sql).",
            APP_ROLE,
            AUDIT_TABLE,
        )
        return
    op.execute(f"REVOKE UPDATE, DELETE, TRUNCATE ON {AUDIT_TABLE} FROM {APP_ROLE}")
    # Les ALTER DEFAULT PRIVILEGES owner→app (init_db_roles.sql) redonneraient ces droits à
    # une table logs RECRÉÉE par une future migration ; ce REVOKE devrait alors être rejoué.
    # Tant que la table n'est que modifiée (ADD COLUMN…), le REVOKE tient.


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    if not _role_exists(APP_ROLE):
        return
    op.execute(f"GRANT UPDATE, DELETE, TRUNCATE ON {AUDIT_TABLE} TO {APP_ROLE}")

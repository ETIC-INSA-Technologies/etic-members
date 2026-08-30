"""Alembic environment — wired to the models' metadata and the OWNER connection URL.

Les migrations font du DDL : elles doivent tourner avec le rôle `eticmembers_owner`
(propriétaire de la base), jamais avec le rôle runtime `eticmembers_app` qui n'a pas le
droit CREATE. On préfère donc DATABASE_URL_OWNER, et on retombe sur DATABASE_URL avec un
avertissement quand elle est absente (dev local sur SQLite, tests, anciens déploiements).
"""

from __future__ import annotations

import logging
from logging.config import fileConfig

from sqlalchemy import engine_from_config, pool

from alembic import context
from app.core.config import settings
from app.models import Base

config = context.config


def _migration_url() -> str:
    if settings.DATABASE_URL_OWNER:
        return settings.DATABASE_URL_OWNER
    logging.getLogger("alembic.env").warning(
        "DATABASE_URL_OWNER absente : les migrations utilisent DATABASE_URL (rôle runtime). "
        "En production, elles échoueront au premier DDL — renseignez l'URL du rôle owner."
    )
    return settings.DATABASE_URL


# Inject the migration DB URL (owner role) from application settings.
config.set_main_option("sqlalchemy.url", _migration_url())

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=_migration_url(),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    section = config.get_section(config.config_ini_section, {})
    section["sqlalchemy.url"] = _migration_url()
    connectable = engine_from_config(
        section,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()

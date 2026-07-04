"""Declarative base, mixins and portable column types.

Portable types let the same models run on PostgreSQL (production) and SQLite (tests):
- ``UUID_PK`` uses native ``uuid`` on Postgres, CHAR(32) elsewhere.
- ``JSONBType`` is JSONB on Postgres, generic JSON elsewhere.
- ``INETType`` is INET on Postgres, VARCHAR elsewhere.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, DateTime, String, Uuid, func
from sqlalchemy.dialects.postgresql import INET, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    """Common declarative base for all ORM models."""


# Portable column types -------------------------------------------------------
JSONBType = JSON().with_variant(JSONB, "postgresql")
INETType = String(45).with_variant(INET, "postgresql")


def uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(Uuid, primary_key=True, default=uuid.uuid4)


class TimestampMixin:
    """Adds timezone-aware ``created_at`` / ``updated_at`` columns."""

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

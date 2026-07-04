"""``applications`` table (cahier §8.8).

Deviation from cahier §8: a ``secret_hash`` column is added to support backend-to-backend
satellite authentication (cahier §16.1.1 requires an application auth mechanism, but §8.8
does not list a secret field). Agent C extends the verification logic in ``auth/satellite.py``.
"""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk


class Application(Base, TimestampMixin):
    __tablename__ = "applications"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    base_url: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # SHA-256 hex digest of the app's shared secret (foundation mechanism, Agent C extends).
    secret_hash: Mapped[str | None] = mapped_column(String(64))

    permission_links: Mapped[list[ApplicationPermission]] = relationship(  # noqa: F821
        back_populates="application", cascade="all, delete-orphan"
    )

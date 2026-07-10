"""``permissions`` table (cahier §8.4)."""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.constants import CORE_PERMISSION_CODES
from app.models.base import Base, TimestampMixin, uuid_pk


class Permission(Base, TimestampMixin):
    __tablename__ = "permissions"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    scope: Mapped[str | None] = mapped_column(String(100))
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    @property
    def is_core(self) -> bool:
        """True for the permissions hardcoded in the application: they are not deletable
        and their "critique" tag cannot be removed, whoever the actor is."""
        return self.code in CORE_PERMISSION_CODES

    group_links: Mapped[list[GroupPermission]] = relationship(  # noqa: F821
        back_populates="permission", cascade="all, delete-orphan"
    )

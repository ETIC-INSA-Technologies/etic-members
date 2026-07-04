"""``groups`` table (cahier §8.3)."""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk


class Group(Base, TimestampMixin):
    __tablename__ = "groups"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    member_links: Mapped[list[MemberGroup]] = relationship(  # noqa: F821
        back_populates="group", cascade="all, delete-orphan"
    )
    permission_links: Mapped[list[GroupPermission]] = relationship(  # noqa: F821
        back_populates="group", cascade="all, delete-orphan"
    )
    permissions: Mapped[list[Permission]] = relationship(  # noqa: F821
        secondary="group_permissions", viewonly=True
    )

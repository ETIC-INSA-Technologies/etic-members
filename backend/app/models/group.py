"""``groups`` table (cahier §8.3)."""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.constants import CORE_GROUP_CODES
from app.models.base import Base, TimestampMixin, uuid_pk


class Group(Base, TimestampMixin):
    __tablename__ = "groups"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    @property
    def is_core(self) -> bool:
        """True for the group(s) the application cannot function without (the seeded
        superadministrateur group): not deletable, "critique" tag not removable."""
        return self.code in CORE_GROUP_CODES

    member_links: Mapped[list[MemberGroup]] = relationship(  # noqa: F821
        back_populates="group", cascade="all, delete-orphan"
    )
    permission_links: Mapped[list[GroupPermission]] = relationship(  # noqa: F821
        back_populates="group", cascade="all, delete-orphan"
    )
    permissions: Mapped[list[Permission]] = relationship(  # noqa: F821
        secondary="group_permissions", viewonly=True
    )

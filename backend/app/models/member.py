"""``members`` table (cahier §8.2)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk

# Controlled status values (ARCHITECTURE.md §7, cahier §8.2).
MEMBER_STATUSES = ("active", "alumni", "disabled", "pending")


class Member(Base, TimestampMixin):
    __tablename__ = "members"
    __table_args__ = (
        CheckConstraint(
            "status IN ('active', 'alumni', 'disabled', 'pending')",
            name="ck_members_status",
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    google_sub: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False, index=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    first_name: Mapped[str | None] = mapped_column(String(255))
    last_name: Mapped[str | None] = mapped_column(String(255))
    profile_picture_url: Mapped[str | None] = mapped_column(Text)
    membership_form_url: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="pending", nullable=False, index=True)
    disabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    group_links: Mapped[list[MemberGroup]] = relationship(  # noqa: F821
        back_populates="member",
        foreign_keys="MemberGroup.member_id",
        cascade="all, delete-orphan",
    )
    groups: Mapped[list[Group]] = relationship(  # noqa: F821
        secondary="member_groups",
        primaryjoin="Member.id == MemberGroup.member_id",
        secondaryjoin="Group.id == MemberGroup.group_id",
        viewonly=True,
    )
    mandates: Mapped[list[Mandate]] = relationship(  # noqa: F821
        back_populates="member", cascade="all, delete-orphan"
    )

    @property
    def is_disabled(self) -> bool:
        return self.status == "disabled"

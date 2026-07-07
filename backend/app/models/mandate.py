"""``mandates`` table (cahier §8.7)."""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk


class Mandate(Base, TimestampMixin):
    __tablename__ = "mandates"
    __table_args__ = (
        # A given person can hold a given role in a given pole for a school year only once.
        UniqueConstraint(
            "member_id", "role", "pole", "school_year", name="uq_mandate_member_role_pole_year"
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    member_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Controlled category (see app.core.constants.MANDATE_TYPE_LABELS).
    type: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    # Human-readable label; defaults to the type's French label when no custom title is given.
    role: Mapped[str] = mapped_column(String(255), nullable=False)
    pole: Mapped[str] = mapped_column(String(100), nullable=False)
    # Format YYYY-YYYY (e.g. "2026-2027"), validated at the service layer.
    school_year: Mapped[str] = mapped_column(String(9), nullable=False, index=True)

    member: Mapped[Member] = relationship(back_populates="mandates")  # noqa: F821

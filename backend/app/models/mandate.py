"""``mandates`` table (cahier §8.7).

A mandate links a member to a *position* (the official function they hold) for a given
pole and mandate year. The controlled category and human label that used to live directly
on the mandate (``type``/``role``) now belong to the referenced :class:`Position`, so a
mandate carries no duplicated function metadata — only the FK.
"""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk


class Mandate(Base, TimestampMixin):
    __tablename__ = "mandates"
    __table_args__ = (
        # A given person can hold a given position in a given pole for a mandate year once.
        UniqueConstraint(
            "member_id", "position_id", "pole", "mandate_year",
            name="uq_mandate_member_position_pole_year",
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    member_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The official function held (carries category, board flag and mandatory groups).
    position_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("positions.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    pole: Mapped[str] = mapped_column(String(100), nullable=False)
    # Format YYYY-YYYY (e.g. "2026-2027"), validated at the service layer.
    mandate_year: Mapped[str] = mapped_column(String(9), nullable=False, index=True)

    member: Mapped[Member] = relationship(back_populates="mandates")  # noqa: F821
    position: Mapped[Position] = relationship()  # noqa: F821

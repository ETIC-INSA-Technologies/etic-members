"""``mandates`` table (cahier §8.7).

A mandate links a member to a *position* (the official function they hold) for a mandate
year. Everything that describes the function itself — the controlled category and human
label (once ``type``/``role``), and the pole (once ``pole``) — belongs to the referenced
:class:`Position`, so a mandate carries no duplicated function metadata, only the FK.
"""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk


class Mandate(Base, TimestampMixin):
    __tablename__ = "mandates"
    __table_args__ = (
        # A given person can hold a given position for a mandate year once. The pole is no
        # longer part of the key: it is now functionally determined by the position.
        UniqueConstraint(
            "member_id",
            "position_id",
            "mandate_year",
            name="uq_mandate_member_position_year",
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    member_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The official function held (carries category, board flag, pole and mandatory groups).
    position_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("positions.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    # Format YYYY-YYYY (e.g. "2026-2027"), validated at the service layer.
    mandate_year: Mapped[str] = mapped_column(String(9), nullable=False, index=True)

    member: Mapped[Member] = relationship(back_populates="mandates")  # noqa: F821
    position: Mapped[Position] = relationship()  # noqa: F821

    @property
    def pole(self) -> str:
        """Code of the pole this mandate is served in, read through the held position.

        Kept as a read-only attribute (it used to be a column) so the mandate rows exposed by
        the API and the admin table keep a flat ``pole`` field.
        """
        return self.position.pole.code

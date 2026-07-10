"""``positions`` table — official association functions ("postes").

A position is a controlled organisational function (Président, Responsable DSI, Chargé SI…).
It carries the mandate *category* (formerly ``mandates.type``) used to decide whether the
holder sits on the board, the :class:`~app.models.pole.Pole` it belongs to (formerly
``mandates.pole``) and a set of permission groups that are automatically granted to whoever
holds the position on the current mandate (see ``app.services.rbac``).

Every position belongs to exactly one pole: the pole qualifies the *function*, not the
person-year that fills it. A function exercised in several poles ("Membre") is therefore
modelled as one position per pole (``membre_marketing``, ``membre_si``…).
"""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, ForeignKey, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.constants import BOARD_CATEGORIES
from app.models.base import Base, TimestampMixin, uuid_pk


class Position(Base, TimestampMixin):
    __tablename__ = "positions"

    id: Mapped[uuid.UUID] = uuid_pk()
    # Stable snake_case code (also referenced by ``mandates.position_id`` via the FK below).
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    # Controlled category, moved here from ``mandates.type`` (see
    # ``app.core.constants.MANDATE_TYPE_LABELS``). Drives ``is_board``.
    category: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    # The pole this function belongs to, moved here from ``mandates.pole``. RESTRICT: a pole
    # still carrying positions cannot be deleted (guarded in ``app.services.poles``).
    pole_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("poles.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    # Whether the holder sits on the board (Conseil d'administration). Persisted but derived
    # from ``category`` and never set directly by callers (see ``compute_is_board``).
    is_board: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    pole: Mapped[Pole] = relationship()  # noqa: F821
    group_links: Mapped[list[PositionGroup]] = relationship(  # noqa: F821
        back_populates="position", cascade="all, delete-orphan"
    )
    groups: Mapped[list[Group]] = relationship(  # noqa: F821
        secondary="position_groups", viewonly=True
    )

    @property
    def is_critical(self) -> bool:
        """A position is critical exactly while it grants at least one critical
        (``groups.is_system``) group — never as a tag of its own.

        Derived rather than persisted so the flag cannot drift from the rights the position
        actually confers: detaching the last critical group declassifies the position in the
        same transaction. Detaching it is itself privileged (see
        ``rbac.require_authority_over_groups``), so declassifying a position — and thereby
        unlocking its deletion — requires the system-override authority."""
        return any(group.is_system for group in self.groups)


def compute_is_board(category: str) -> bool:
    """A position belongs to the board when its category is an officer or board role."""
    return category in BOARD_CATEGORIES

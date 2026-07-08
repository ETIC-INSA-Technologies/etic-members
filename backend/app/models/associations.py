"""Association tables: ``member_groups``, ``group_permissions``, ``application_permissions``.

Modelled as association objects because they carry extra columns (``created_by`` etc.)
and composite primary keys (cahier §8.5, §8.6, §8.9).
"""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk


class MemberGroup(Base, TimestampMixin):
    __tablename__ = "member_groups"

    member_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="CASCADE"), primary_key=True
    )
    group_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )

    member: Mapped[Member] = relationship(  # noqa: F821
        back_populates="group_links", foreign_keys=[member_id]
    )
    group: Mapped[Group] = relationship(back_populates="member_links")  # noqa: F821


class GroupPermission(Base, TimestampMixin):
    __tablename__ = "group_permissions"

    group_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True
    )
    permission_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("permissions.id", ondelete="CASCADE"), primary_key=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )

    group: Mapped[Group] = relationship(back_populates="permission_links")  # noqa: F821
    permission: Mapped[Permission] = relationship(back_populates="group_links")  # noqa: F821


class PositionGroup(Base, TimestampMixin):
    """Groups a position mandatorily grants to its holder (cahier §17). The link is
    dynamic: the groups are granted only while the member holds the position on the
    *current* mandate (see ``app.services.rbac.effective_group_ids``)."""

    __tablename__ = "position_groups"

    position_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("positions.id", ondelete="CASCADE"), primary_key=True
    )
    group_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )

    position: Mapped[Position] = relationship(back_populates="group_links")  # noqa: F821
    group: Mapped[Group] = relationship()  # noqa: F821


class ApplicationPermission(Base, TimestampMixin):
    __tablename__ = "application_permissions"

    application_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("applications.id", ondelete="CASCADE"), primary_key=True
    )
    permission_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("permissions.id", ondelete="CASCADE"), primary_key=True
    )

    application: Mapped[Application] = relationship(  # noqa: F821
        back_populates="permission_links"
    )
    permission: Mapped[Permission] = relationship()  # noqa: F821


# id column is unused for association objects; keep a helper import for parity.
__all__ = [
    "MemberGroup",
    "GroupPermission",
    "ApplicationPermission",
    "PositionGroup",
    "uuid_pk",
]

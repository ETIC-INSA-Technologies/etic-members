"""Tables of the annual mandate-handover utility.

Two pieces of persistent state back the utility (admin UI: page « Passation ») :

* ``scheduled_status_changes`` — the statuses decided during the handover are NOT applied
  when the admin saves: they take effect on the mandate changeover day (the start of the
  target mandate year). One pending change per member; a background task in the API
  process applies the due rows (see ``services/handover.apply_due_status_changes``).
* ``handover_drafts`` — the in-progress preparation (decisions per member, added rows),
  saved server-side so any admin can resume it from any browser. A single draft exists at
  a time: saving replaces the previous one. ``completed_at`` marks a draft whose changes
  were committed, so reopening the utility can offer « reprendre » ou « repartir de zéro ».
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, JSONBType, TimestampMixin, uuid_pk


class ScheduledStatusChange(Base, TimestampMixin):
    __tablename__ = "scheduled_status_changes"
    __table_args__ = (
        CheckConstraint(
            "target_status IN ('active', 'alumni', 'disabled')",
            name="ck_scheduled_status_changes_target_status",
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    # One pending change per member: re-planning replaces the previous row.
    member_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    target_status: Mapped[str] = mapped_column(String(20), nullable=False)
    # Day the change becomes effective (the target mandate year's changeover date).
    apply_on: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    # Admin who committed the handover; kept for the audit entry written on application.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )

    member: Mapped[Member] = relationship(foreign_keys=[member_id])  # noqa: F821


class HandoverDraft(Base, TimestampMixin):
    __tablename__ = "handover_drafts"
    __table_args__ = (
        # « Un seul brouillon » enforced by the database rather than by convention: the column
        # is always true, so the unique index admits exactly one row and two concurrent saves
        # on an empty table cannot both insert (see services/drafts.save_single).
        CheckConstraint("singleton", name="ck_handover_drafts_singleton"),
        UniqueConstraint("singleton", name="uq_handover_drafts_singleton"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    # Mandate year being prepared (format YYYY-YYYY).
    target_year: Mapped[str] = mapped_column(String(9), nullable=False)
    # Opaque UI state (decisions per mandate, added rows); the strict validation happens
    # at preview/commit time, a draft may be arbitrarily incomplete.
    payload: Mapped[dict[str, Any]] = mapped_column(JSONBType, nullable=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )
    # Set when the draft's changes were committed to the database; a completed draft is
    # kept so the utility can be reopened « au même point » — and is read-only from then on.
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Optimistic lock: a save carries the version it is based on, and bumps it. The draft is
    # shared and autosaved continuously — without it, two admins preparing the same passation
    # overwrite each other silently every second.
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    # Constant true; the unique index above is what makes « un seul brouillon » a database
    # invariant. Never read by the application.
    singleton: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )

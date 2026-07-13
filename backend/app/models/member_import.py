"""Table backing the CSV member-import utility (admin UI: page « Importer des membres »).

``member_import_drafts`` holds the in-progress import (the parsed rows, as edited in the
table, plus the file's column mapping), saved server-side so any admin can resume it from
any browser. Exactly like the handover draft it is a *single shared row*: saving replaces
the previous one, and ``completed_at`` marks a draft whose members were actually created,
so reopening the utility can offer « reprendre » ou « repartir de zéro ».

The rows themselves are never members: nothing reaches the ``members`` table before the
explicit commit (see ``services/member_import.commit``).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, JSONBType, TimestampMixin, uuid_pk


class MemberImportDraft(Base, TimestampMixin):
    __tablename__ = "member_import_drafts"
    __table_args__ = (
        # « Un seul brouillon » enforced by the database rather than by convention: the column
        # is always true, so the unique index admits exactly one row and two concurrent saves
        # on an empty table cannot both insert (see services/drafts.save_single).
        CheckConstraint("singleton", name="ck_member_import_drafts_singleton"),
        UniqueConstraint("singleton", name="uq_member_import_drafts_singleton"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    # Name of the CSV the rows came from, shown when offering to resume the draft.
    file_name: Mapped[str | None] = mapped_column(String(255))
    # Opaque UI state (edited rows, per-row mode, recognised/ignored columns); the strict
    # validation happens at validate/commit time, a draft may be arbitrarily incomplete.
    payload: Mapped[dict[str, Any]] = mapped_column(JSONBType, nullable=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )
    # Set when the draft's rows were committed; a completed draft is kept so the utility
    # can be reopened « au même point » — and is read-only from then on (its payload, a copy
    # of the recruits' personal data, has been purged).
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Optimistic lock: a save carries the version it is based on, and bumps it. The draft is
    # shared and autosaved continuously — without it, two admins preparing the same import
    # overwrite each other silently every second.
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    # Constant true; the unique index above is what makes « un seul brouillon » a database
    # invariant. Never read by the application.
    singleton: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )

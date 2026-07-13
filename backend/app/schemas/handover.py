"""Schemas of the annual mandate-handover utility (``/mandate/handover/*``).

The same plan payload (:class:`HandoverPlanRequest`) feeds the preview and the commit:
what the admin confirmed is exactly what gets executed. The draft payload, by contrast,
is an opaque dict — a draft may be arbitrarily incomplete and is only strictly validated
when previewed or committed.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

MemberStatus = Literal["active", "alumni", "disabled"]
HandoverDecisionKind = Literal["keep", "change", "leave"]


# --- Context -----------------------------------------------------------------------


class HandoverRow(BaseModel):
    """A current-year mandate, the reference (read-only) half of the utility's table."""

    mandate_id: uuid.UUID
    member_id: uuid.UUID
    first_name: str | None = None
    last_name: str | None = None
    email: str
    member_status: MemberStatus
    position_id: uuid.UUID
    position: str
    category: str
    is_board: bool
    pole: str


class ExistingFutureMandate(BaseModel):
    """A target-year mandate already in base (created earlier or by a previous run)."""

    mandate_id: uuid.UUID
    member_id: uuid.UUID
    position_id: uuid.UUID
    position: str
    pole: str


class PendingStatusChangeOut(BaseModel):
    member_id: uuid.UUID
    target_status: MemberStatus
    apply_on: date


class HandoverContextResponse(BaseModel):
    current_year: str
    next_year: str
    # Day the next mandate year begins = day the planned statuses will be applied.
    apply_on: date
    rows: list[HandoverRow]
    existing_next: list[ExistingFutureMandate]
    # Members having ever held a board position: they leave as alumni, others disabled.
    board_member_ids: list[uuid.UUID]
    pending_status_changes: list[PendingStatusChangeOut]


# --- Draft -------------------------------------------------------------------------


class HandoverDraftOut(BaseModel):
    target_year: str
    payload: dict[str, Any]
    completed_at: datetime | None = None
    updated_at: datetime
    updated_by: uuid.UUID | None = None
    # The draft is shared by every admin: resuming one means resuming *somebody's* work, so
    # the utility names them rather than showing a bare timestamp (parity with the import).
    updated_by_label: str | None = None
    # The version the next save must carry (optimistic lock, services/drafts.save_single).
    version: int


class HandoverDraftResponse(BaseModel):
    draft: HandoverDraftOut | None = None


# Structural bound on the members a passation may *add* to the target year — the one list of
# the payload that grows with what the admin types (the decisions are one per existing
# mandate, which the database already bounds). Past it, a body is not a plausible passation
# at all: the whole board and every pole lead of a school year is a few dozen people. Like the
# import's ``HARD_ROW_CAP``, this is what keeps an arbitrarily large payload out of the
# database — the draft is stored as opaque JSON, so without it the only ceiling would be the
# global request-size limit. Unlike the import there is no second, functional bound: nobody
# has to split anything, the number simply cannot be reached by a real passation.
HARD_ADDITION_CAP = 500


class HandoverDraftPut(BaseModel):
    target_year: str = Field(..., min_length=9, max_length=9)
    # The version the client read (0 when it found no draft): the save is refused if the
    # stored draft has moved on since — the autosave of a second admin would otherwise
    # overwrite the first one's work, silently, every second.
    version: int = Field(..., ge=0)
    payload: dict[str, Any]

    @field_validator("payload")
    @classmethod
    def _payload_stays_a_plausible_handover(cls, value: dict[str, Any]) -> dict[str, Any]:
        """The payload is deliberately opaque UI state — but « opaque » is not « unbounded »:
        it is persisted verbatim, so its one growing list still has to be a sane one."""
        additions = value.get("additions")
        if isinstance(additions, list) and len(additions) > HARD_ADDITION_CAP:
            raise ValueError(f"Brouillon trop volumineux : maximum {HARD_ADDITION_CAP} ajouts.")
        return value


# --- Plan (preview + commit) ---------------------------------------------------------


class HandoverDecisionIn(BaseModel):
    """Decision taken for one current-year mandate."""

    mandate_id: uuid.UUID
    decision: HandoverDecisionKind
    # Required when ``decision == "change"``; ignored on keep (current position reused).
    position_id: uuid.UUID | None = None
    planned_status: MemberStatus


class HandoverAdditionIn(BaseModel):
    """A member without a current mandate receiving one on the target year."""

    member_id: uuid.UUID
    position_id: uuid.UUID
    planned_status: MemberStatus


class HandoverPlanRequest(BaseModel):
    target_year: str = Field(..., min_length=9, max_length=9)
    decisions: list[HandoverDecisionIn]
    # Same structural bound as the draft payload's own ``additions`` list: what may be saved
    # and what may be previewed/committed have to say the same thing.
    additions: list[HandoverAdditionIn] = Field(..., max_length=HARD_ADDITION_CAP)


class HandoverPlanItemOut(BaseModel):
    member_id: uuid.UUID
    member_label: str
    email: str
    kind: Literal["keep", "change", "leave", "new"]
    # DB effect on the target year: create/update/skip a mandate, none for a departure.
    action: Literal["create", "update", "skip", "none"]
    position_id: uuid.UUID | None = None
    position: str | None = None
    pole: str | None = None
    current_position: str | None = None
    status_from: MemberStatus
    status_to: MemberStatus
    # True when the status actually changes on the changeover day.
    status_scheduled: bool
    errors: list[str]


class HandoverCounts(BaseModel):
    total: int
    kept: int
    changed: int
    departures: int
    additions: int
    to_disable: int
    to_alumni: int
    invalid: int


class HandoverPreviewResponse(BaseModel):
    target_year: str
    apply_on: date
    items: list[HandoverPlanItemOut]
    counts: HandoverCounts
    errors: list[str]
    can_commit: bool


class HandoverCommitResponse(BaseModel):
    target_year: str
    created: int
    updated: int
    skipped: int
    departures: int
    status_scheduled: int

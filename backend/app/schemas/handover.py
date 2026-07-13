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

from pydantic import BaseModel, Field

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


class HandoverDraftResponse(BaseModel):
    draft: HandoverDraftOut | None = None


class HandoverDraftPut(BaseModel):
    target_year: str = Field(..., min_length=9, max_length=9)
    payload: dict[str, Any]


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
    additions: list[HandoverAdditionIn]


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

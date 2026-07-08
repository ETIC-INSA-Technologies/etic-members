"""Schemas for the mandate endpoints — mandates, current officers/board (cahier §15).

A mandate references a *position* (the official function). The controlled category and the
human label are read from that position, so the item schemas below expose ``position``
(name), ``category`` and ``is_board`` derived from ``mandate.position``.
"""

from __future__ import annotations

import uuid

from pydantic import BaseModel, ConfigDict, Field


class MandateCreate(BaseModel):
    """Request body for ``POST /mandate/mandates`` (cahier §15.3)."""

    member_id: uuid.UUID
    position_id: uuid.UUID
    pole: str = Field(..., min_length=1, max_length=100)
    mandate_year: str = Field(..., min_length=9, max_length=9)


class MandateUpdate(BaseModel):
    """Request body for ``PATCH /mandate/mandates/{id}`` — every field replaces the mandate."""

    position_id: uuid.UUID
    pole: str = Field(..., min_length=1, max_length=100)
    mandate_year: str = Field(..., min_length=9, max_length=9)


class MandateOut(BaseModel):
    id: uuid.UUID
    member_id: uuid.UUID
    position_id: uuid.UUID
    pole: str
    mandate_year: str

    model_config = ConfigDict(from_attributes=True)


class MandateListItem(BaseModel):
    """A mandate row enriched with its holder's identity and its position (mandate rows)."""

    id: uuid.UUID
    member_id: uuid.UUID
    first_name: str | None = None
    last_name: str | None = None
    email: str
    position_id: uuid.UUID
    position: str
    category: str
    is_board: bool
    pole: str
    mandate_year: str


class MandateListResponse(BaseModel):
    items: list[MandateListItem]


class MandateYearsResponse(BaseModel):
    items: list[str]
    # The current mandate year, computed from the changeover date (mandate_changeover
    # setting) — not necessarily present in ``items`` if it has no mandate yet.
    current: str
    # Mandate years offered in the create/edit dropdown: from ``mandate_start_year`` up to
    # the current year (plus the next year revealed a month early). Most recent first.
    selectable: list[str]


class OfficerItem(BaseModel):
    id: uuid.UUID
    member_id: uuid.UUID
    first_name: str | None = None
    last_name: str | None = None
    email: str
    position_id: uuid.UUID
    position: str
    category: str
    is_board: bool
    pole: str
    mandate_year: str


class CurrentOfficersResponse(BaseModel):
    """Current president, treasurer and secretary general (mandate page header)."""

    mandate_year: str | None = None
    president: OfficerItem | None = None
    treasurer: OfficerItem | None = None
    secretary_general: OfficerItem | None = None


class CurrentPresidentMandate(BaseModel):
    position: str
    category: str
    pole: str
    mandate_year: str


class CurrentPresidentResponse(BaseModel):
    id: uuid.UUID
    first_name: str | None = None
    last_name: str | None = None
    email: str
    mandate: CurrentPresidentMandate


class BoardMemberItem(BaseModel):
    id: uuid.UUID
    first_name: str | None = None
    last_name: str | None = None
    email: str
    position_id: uuid.UUID
    position: str
    category: str
    is_board: bool
    pole: str
    mandate_year: str


class CurrentBoardResponse(BaseModel):
    items: list[BoardMemberItem]

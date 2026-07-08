"""Schemas for the mandate endpoints — mandates, current officers/board (cahier §15)."""

from __future__ import annotations

import uuid

from pydantic import BaseModel, ConfigDict, Field


class MandateCreate(BaseModel):
    """Request body for ``POST /mandate/mandates`` (cahier §15.3).

    ``type`` is the required controlled category (see
    ``app.core.constants.MANDATE_TYPE_LABELS``). ``title`` is an optional custom label; when
    omitted the type's French label is stored in ``mandates.role``.
    """

    member_id: uuid.UUID
    type: str = Field(..., min_length=1, max_length=50)
    title: str | None = Field(None, max_length=255)
    pole: str = Field(..., min_length=1, max_length=100)
    school_year: str = Field(..., min_length=9, max_length=9)


class MandateUpdate(BaseModel):
    """Request body for ``PATCH /mandate/mandates/{id}`` — every field replaces the mandate."""

    type: str = Field(..., min_length=1, max_length=50)
    title: str | None = Field(None, max_length=255)
    pole: str = Field(..., min_length=1, max_length=100)
    school_year: str = Field(..., min_length=9, max_length=9)


class MandateOut(BaseModel):
    id: uuid.UUID
    member_id: uuid.UUID
    type: str
    role: str
    pole: str
    school_year: str

    model_config = ConfigDict(from_attributes=True)


class MandateListItem(BaseModel):
    """A mandate row enriched with its holder's identity (mandate page rows)."""

    id: uuid.UUID
    member_id: uuid.UUID
    first_name: str | None = None
    last_name: str | None = None
    email: str
    type: str
    role: str
    pole: str
    school_year: str


class MandateListResponse(BaseModel):
    items: list[MandateListItem]


class SchoolYearsResponse(BaseModel):
    items: list[str]
    # The current mandate year, computed from the changeover date (mandate_changeover
    # setting) — not necessarily present in ``items`` if it has no mandate yet.
    current: str


class OfficerItem(BaseModel):
    id: uuid.UUID
    member_id: uuid.UUID
    first_name: str | None = None
    last_name: str | None = None
    email: str
    type: str
    role: str
    pole: str
    school_year: str


class CurrentOfficersResponse(BaseModel):
    """Current president, treasurer and secretary general (mandate page header)."""

    school_year: str | None = None
    president: OfficerItem | None = None
    treasurer: OfficerItem | None = None
    secretary_general: OfficerItem | None = None


class CurrentPresidentMandate(BaseModel):
    type: str
    role: str
    pole: str
    school_year: str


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
    type: str
    role: str
    pole: str
    school_year: str


class CurrentBoardResponse(BaseModel):
    items: list[BoardMemberItem]

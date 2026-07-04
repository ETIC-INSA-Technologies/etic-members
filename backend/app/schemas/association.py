"""Schemas for the association endpoints — mandates, current president/board (cahier §15)."""

from __future__ import annotations

import uuid

from pydantic import BaseModel, ConfigDict, Field, model_validator


class MandateCreate(BaseModel):
    """Request body for ``POST /association/mandates`` (cahier §15.3).

    The cahier's request body carries both ``type`` (stable category, e.g. ``"president"``)
    and ``title`` (human-readable label, e.g. ``"Président"``). The ``mandates`` table only
    has a single ``role`` column (ARCHITECTURE.md contract deviation), so both are mapped to
    ``role`` at the service layer: ``role = title or type``. At least one of the two is
    required.
    """

    member_id: uuid.UUID
    type: str | None = Field(None, max_length=255)
    title: str | None = Field(None, max_length=255)
    pole: str = Field(..., min_length=1, max_length=100)
    school_year: str = Field(..., min_length=9, max_length=9)

    @model_validator(mode="after")
    def _require_role_text(self) -> MandateCreate:
        if not (self.title or self.type):
            raise ValueError("Au moins un des champs 'type' ou 'title' est requis.")
        return self


class MandateOut(BaseModel):
    id: uuid.UUID
    member_id: uuid.UUID
    role: str
    pole: str
    school_year: str

    model_config = ConfigDict(from_attributes=True)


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
    role: str
    pole: str
    school_year: str


class CurrentBoardResponse(BaseModel):
    items: list[BoardMemberItem]

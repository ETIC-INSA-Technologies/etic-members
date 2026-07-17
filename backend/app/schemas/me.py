"""Schemas for the connected-member endpoints (cahier §11.3, §11.4)."""

from __future__ import annotations

import uuid
from datetime import date

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.member import validate_gender, validate_notes, validate_phone


class MeResponse(BaseModel):
    """Response for ``GET /me`` (cahier §11.3)."""

    member_id: uuid.UUID
    google_sub: str
    email: str
    first_name: str | None = None
    last_name: str | None = None
    # A functional account has no name: its `role` is its display label.
    role: str | None = None
    account_type: str
    status: str
    # Person-only, self-editable (see MeUpdate).
    gender: str | None = None
    phone: str | None = None
    birth_date: date | None = None
    # Free-form note, self-editable (see MeUpdate). Common to both account types.
    notes: str | None = None
    profile_picture_url: str | None = None
    groups: list[str]
    permissions: list[str]
    # True when the member holds the wildcard permission (super administrateur).
    is_superadmin: bool = False


class MeUpdate(BaseModel):
    """Body of ``PATCH /me``. Intentionally limited to the fields a member may change on
    themselves (``services.members.SELF_EDITABLE_FIELDS`` /
    ``FUNCTIONAL_SELF_EDITABLE_FIELDS``); everything else is admin-only. ``extra="forbid"``
    so an attempt to slip in an admin field (email, status, groups…) is a 422, never a
    silent no-op."""

    model_config = ConfigDict(extra="forbid")

    gender: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    phone: str | None = None
    birth_date: date | None = None
    # Functional accounts only — their display label.
    role: str | None = None
    # Common to both account types (unlike the fields above).
    notes: str | None = None

    @field_validator("notes")
    @classmethod
    def _check_notes(cls, value: str | None) -> str | None:
        return validate_notes(value)

    @field_validator("gender")
    @classmethod
    def _check_gender(cls, value: str | None) -> str | None:
        # `is None` and not a falsy test: `null` clears the field (explicitly allowed), but
        # `""` is not a civility — left unvalidated it would reach the column's CHECK and
        # surface as a 500 instead of a 422.
        if value is None:
            return None
        return validate_gender(value)

    @field_validator("phone")
    @classmethod
    def _check_phone(cls, value: str | None) -> str | None:
        return validate_phone(value) if value else value


class GroupBrief(BaseModel):
    id: uuid.UUID
    code: str
    name: str


class MeGroupsResponse(BaseModel):
    member_id: uuid.UUID
    groups: list[GroupBrief]


class MePermissionsResponse(BaseModel):
    member_id: uuid.UUID
    permissions: list[str]


class AuthzCheckRequest(BaseModel):
    permission: str = Field(..., min_length=1, max_length=100)


class AuthzCheckResponse(BaseModel):
    allowed: bool
    permission: str

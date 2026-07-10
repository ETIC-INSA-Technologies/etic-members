"""Schemas for the connected-member endpoints (cahier §11.3, §11.4)."""

from __future__ import annotations

import uuid

from pydantic import BaseModel, Field, field_validator

from app.schemas.member import validate_phone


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
    # Person-only; the only field a member may change on themselves (see MeUpdate).
    phone: str | None = None
    profile_picture_url: str | None = None
    groups: list[str]
    permissions: list[str]
    # True when the member holds the wildcard permission (super administrateur).
    is_superadmin: bool = False


class MeUpdate(BaseModel):
    """Body of ``PATCH /me``. Intentionally limited to the fields a member may change on
    themselves (``services.members.SELF_EDITABLE_FIELDS``); everything else is admin-only."""

    phone: str | None = None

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

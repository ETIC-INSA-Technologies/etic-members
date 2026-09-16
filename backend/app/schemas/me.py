"""Schemas for the connected-member endpoints (cahier §11.3, §11.4)."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.member import validate_gender, validate_notes, validate_phone


class MeProfile(BaseModel):
    """The member's personal data — the part of ``GET /me`` gated by
    ``eticmembers.profile.read`` (or the broader ``eticmembers.members.read``).

    Split out of :class:`MeResponse` so the permission is enforced *server-side*: without the
    right, these fields are absent from the payload entirely, not merely hidden by the UI."""

    first_name: str | None = None
    last_name: str | None = None
    # A functional account has no name: its `role` is its display label.
    role: str | None = None
    # Person-only, self-editable (see MeUpdate).
    gender: str | None = None
    phone: str | None = None
    birth_date: date | None = None
    # Free-form note, self-editable (see MeUpdate). Common to both account types.
    notes: str | None = None
    profile_picture_url: str | None = None


ThemePreference = Literal["system", "light", "dark"]  # models.member.MEMBER_THEMES


class MePreferences(BaseModel):
    """Interface preferences of the connected member, stored on their account so they follow
    them from one browser to another. Not personal data: served with identity and rights,
    whatever the member's permissions."""

    theme: ThemePreference = "system"


class MePreferencesUpdate(BaseModel):
    """Body of ``PATCH /me/preferences``. Partial: an absent field is left alone."""

    model_config = ConfigDict(extra="forbid")

    theme: ThemePreference | None = None


class MeResponse(BaseModel):
    """Response for ``GET /me`` (cahier §11.3).

    The fields at this level are the ones the SPA needs to boot and build its navigation, so
    they stay behind authentication only — gating them would be circular (a member must be
    able to discover their permissions before any permission can be checked). Everything that
    is *personal data* lives in ``profile``, which is ``None`` without ``profile.read``."""

    member_id: uuid.UUID
    google_sub: str
    email: str
    account_type: str
    status: str
    groups: list[str]
    permissions: list[str]
    # True when the member holds the wildcard permission (super administrateur).
    is_superadmin: bool = False
    preferences: MePreferences
    # None when the member lacks eticmembers.profile.read (and members.read).
    profile: MeProfile | None = None


class MeUpdate(BaseModel):
    """Body of ``PATCH /me``. Intentionally limited to the fields a member may change on
    themselves (``services.members.SELF_EDITABLE_FIELDS`` /
    ``FUNCTIONAL_SELF_EDITABLE_FIELDS``); everything else is admin-only. ``extra="forbid"``
    so an attempt to slip in an admin field (email, status, groups…) is a 422, never a
    silent no-op."""

    model_config = ConfigDict(extra="forbid")

    gender: str | None = None
    first_name: str | None = Field(None, max_length=255)
    last_name: str | None = Field(None, max_length=255)
    phone: str | None = None
    birth_date: date | None = None
    # Functional accounts only — their display label.
    role: str | None = Field(None, max_length=255)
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

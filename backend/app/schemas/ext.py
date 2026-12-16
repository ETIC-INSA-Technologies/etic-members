"""Pydantic schemas for the external API (``/api/ext/v1``) consumed by satellite apps.

Deliberately NOT shared with the admin schemas (me.py, member.py): what satellites see is
a minimal, stable surface — no ``google_sub``, no administrative fields, no groups of
other members. Growing this file is an API contract change for every satellite; keep it
lean (data minimization, cahier §16.1.1).
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.me import ThemePreference  # the column's values, not an admin schema
from app.schemas.member import validate_hubspot_id

SsoGrantType = Literal["authorization_code", "refresh_token"]

#: PKCE ``code_verifier`` / ``code_challenge`` alphabet and length (RFC 7636 §4.1, §4.2):
#: 43-128 unreserved characters. Shared with the ``GET /auth/sso/authorize`` query parameters.
PKCE_PATTERN = r"^[A-Za-z0-9._~-]{43,128}$"


class SsoTokenRequest(BaseModel):
    """``POST /sso/token`` — two grants on one endpoint (RFC 6749 §4.1.3 and §6).

    ``grant_type`` is optional for backward compatibility: a satellite that still sends the
    original ``{code, redirect_uri}`` body is an ``authorization_code`` grant. A body that
    carries ``refresh_token`` and no ``code`` is a ``refresh_token`` grant. A body carrying
    BOTH without saying which grant it means is refused rather than guessed. Either way the
    validator normalises ``grant_type`` so the route can dispatch on it.
    """

    grant_type: SsoGrantType | None = None
    #: authorization_code: the one-time code received at the callback.
    code: str | None = Field(None, min_length=1, max_length=256)
    #: authorization_code: must be byte-identical to the redirect_uri the code was issued for.
    redirect_uri: str | None = Field(None, min_length=1, max_length=2048)
    #: authorization_code: the PKCE verifier (RFC 7636 §4.1) when the authorization request
    #: carried a ``code_challenge``; ignored for a code issued without one.
    code_verifier: str | None = Field(None, pattern=PKCE_PATTERN)
    #: refresh_token: the opaque token received at the previous exchange or refresh.
    refresh_token: str | None = Field(None, min_length=1, max_length=512)

    @model_validator(mode="after")
    def _check_grant(self) -> SsoTokenRequest:
        grant = self.grant_type
        if grant is None:
            if self.code and self.refresh_token:
                raise ValueError("grant_type est requis quand code et refresh_token sont fournis.")
            grant = "refresh_token" if self.refresh_token else "authorization_code"
        if grant == "authorization_code":
            if not self.code or not self.redirect_uri:
                raise ValueError("code et redirect_uri sont requis pour authorization_code.")
        elif not self.refresh_token:
            raise ValueError("refresh_token est requis pour refresh_token.")
        self.grant_type = grant
        return self


class SsoRevokeRequest(BaseModel):
    """``POST /sso/revoke`` (RFC 7009): the refresh token to revoke, with its whole family."""

    token: str = Field(min_length=1, max_length=512)


class ExtMemberBrief(BaseModel):
    id: uuid.UUID
    email: str
    #: Ready-to-display label: "Prénom Nom" for a person, the role for a functional account
    #: (which has neither first nor last name), the e-mail when nothing else is set. Never
    #: null, never empty — this is what a satellite should print, rather than concatenating
    #: first_name/last_name (both NULL on a functional account, so the concatenation would
    #: render as an empty string, and ``role`` is deliberately not part of this contract).
    #: Computed by ``Member.display_label``: one display rule for the whole ecosystem.
    display_name: str
    first_name: str | None = None
    last_name: str | None = None


class SsoTokenResponse(BaseModel):
    #: The per-application user token (JWT, aud = the calling app's code).
    access_token: str
    token_type: str = "Bearer"
    #: Seconds until ``access_token`` expires.
    expires_in: int
    #: Opaque refresh token — ALWAYS a new one (rotation): the previous one is consumed.
    #: Present on both grants; a satellite that ignores it keeps working as before.
    refresh_token: str
    #: Seconds before the refresh-token family expires for good (absolute, not extended by
    #: rotation): the satellite session cannot be continued past that point.
    refresh_expires_in: int
    member: ExtMemberBrief


class SsoIntrospectRequest(BaseModel):
    #: The user token as received from the satellite's own frontend/session.
    token: str = Field(min_length=1)


class SsoIntrospectResponse(BaseModel):
    """RFC 7662-style: ``active`` is the only guaranteed field; the rest only when true."""

    active: bool
    member_id: uuid.UUID | None = None
    email: str | None = None
    #: Ready-to-display label (see :class:`ExtMemberBrief`); always present when ``active``
    #: — unlike first/last name, which ``exclude_none`` drops on a functional account.
    display_name: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    status: str | None = None
    #: Effective permissions filtered to what the calling app may see (never ``*``).
    permissions: list[str] | None = None
    is_superadmin: bool | None = None
    #: Token expiry (unix timestamp) — introspection results must not be cached past it.
    exp: int | None = None
    app_code: str | None = None


class ExtGroupBrief(BaseModel):
    code: str
    name: str


class ExtPoleBrief(BaseModel):
    code: str
    name: str


class ExtPositionBrief(BaseModel):
    code: str
    name: str
    category: str
    is_board: bool


class ExtMandateBrief(BaseModel):
    mandate_year: str
    position: ExtPositionBrief
    pole: ExtPoleBrief


class ExtPreferences(BaseModel):
    """Interface preferences of the connected member, stored on their ETIC Members account
    and shared by every application of the suite: a member who picks the dark theme in one
    app finds it in all of them."""

    theme: ThemePreference = "system"


class ExtPreferencesUpdate(BaseModel):
    """``PATCH /me/preferences``. Partial: an absent field is left alone."""

    model_config = ConfigDict(extra="forbid")

    theme: ThemePreference | None = None


class ExtMeResponse(BaseModel):
    member_id: uuid.UUID
    email: str
    #: Ready-to-display label (see :class:`ExtMemberBrief`) — never null.
    display_name: str
    first_name: str | None = None
    last_name: str | None = None
    profile_picture_url: str | None = None
    status: str
    #: Effective groups (direct + inherited from the current mandate's position).
    groups: list[ExtGroupBrief]
    #: The mandate of the current mandate year, if any.
    current_mandate: ExtMandateBrief | None = None
    #: Full mandate history, oldest first.
    mandates: list[ExtMandateBrief]
    #: Effective permissions filtered to what the calling app may see (never ``*``).
    permissions: list[str]
    is_superadmin: bool
    preferences: ExtPreferences


class ExtMeLinkRequest(BaseModel):
    """``PATCH /me`` — the connected member's HubSpot user id, relayed by the application.

    Write-once: the value is *attested* by the HubSpot proxy and relayed by an application
    holding ``eticmembers.directory.link``, not chosen by the user. Same format rule as the
    admin form (numeric HubSpot USER id, never a contact id).
    """

    hubspot_id: str = Field(min_length=1, max_length=64)

    @field_validator("hubspot_id")
    @classmethod
    def _check_hubspot_id(cls, v: str) -> str:
        value = validate_hubspot_id(v)
        if value is None:
            raise ValueError("hubspot_id est requis.")
        return value


class ExtMePermissionsResponse(BaseModel):
    member_id: uuid.UUID
    permissions: list[str]
    is_superadmin: bool


class ExtAuthzPermissionsResponse(BaseModel):
    """Permissions of a member an application already identifies (no user token).

    ``status`` is part of the contract on purpose: a satellite that matched the member
    through the directory with ``status=all`` must be able to refuse a ``disabled`` or an
    ``alumni`` without a second call. A disabled member answers 200 with an empty
    ``permissions`` list, never a 403 — the satellite has to be able to say "compte
    désactivé" rather than render what looks like a bug.
    """

    member_id: uuid.UUID
    #: One of ``MEMBER_STATUSES`` (active / alumni / disabled).
    status: str
    #: Effective permissions filtered to what the calling app may see (never ``*``); empty
    #: for a disabled member.
    permissions: list[str]
    is_superadmin: bool


class ExtDirectoryMember(BaseModel):
    """One directory entry, shaped by the ``fields`` query parameter.

    Every field is optional: the service only *sets* the requested fields and the routes
    serialize with ``response_model_exclude_unset=True``, so a field that was not
    requested is absent from the JSON while a requested-but-NULL column is an explicit
    ``null`` (consumers must be able to tell the two apart). The exhaustive field list
    and the scope each one requires live in ``services/directory.FIELD_PERMISSIONS``.
    """

    id: uuid.UUID | None = None
    first_name: str | None = None
    last_name: str | None = None
    #: Ready-to-display label (see :class:`ExtMemberBrief`); non-null whenever requested.
    display_name: str | None = None
    gender: str | None = None
    status: str | None = None
    account_type: str | None = None
    #: Functional-account label (NULL on a person).
    role: str | None = None
    #: Position held on the mandate year the request targets (default: current year).
    position: ExtPositionBrief | None = None
    pole: ExtPoleBrief | None = None
    mandate_year: str | None = None
    #: Technical external ids — base ``directory.read`` tier.
    slack_id: str | None = None
    hubspot_id: str | None = None
    # eticmembers.directory.contact
    email: str | None = None
    phone: str | None = None
    # eticmembers.directory.photo — the file itself: GET /directory/members/{id}/photo.
    has_photo: bool | None = None


class ExtDirectoryOfficersResponse(BaseModel):
    """Current officers. Every requested seat is emitted (all three by default) and a vacant
    one is ``null``; a seat left out of ``seats`` is absent (``exclude_unset``)."""

    mandate_year: str
    president: ExtDirectoryMember | None = None
    secretary_general: ExtDirectoryMember | None = None
    treasurer: ExtDirectoryMember | None = None


class ExtDirectoryPositionRef(ExtPositionBrief):
    pole: ExtPoleBrief


class ExtDirectoryReferenceResponse(BaseModel):
    """Controlled vocabularies a satellite may filter the directory with."""

    poles: list[ExtPoleBrief]
    positions: list[ExtDirectoryPositionRef]
    position_categories: list[str]
    statuses: list[str]


class ExtCurrentMandateResponse(BaseModel):
    """ETIC's current mandate (``GET /mandates/current``): the one containing today's date,
    whoever is asking — not a member's own mandate (``/me`` ``current_mandate``)."""

    #: ``YYYY-YYYY``, the format of every ``mandate_year`` of the API.
    mandate_year: str
    #: First day of the mandate, inclusive (the changeover day).
    start: date
    #: Last day of the mandate, inclusive (the eve of the next changeover).
    end: date

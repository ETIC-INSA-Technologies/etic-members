"""Pydantic schemas for the external API (``/api/ext/v1``) consumed by satellite apps.

Deliberately NOT shared with the admin schemas (me.py, member.py): what satellites see is
a minimal, stable surface — no ``google_sub``, no administrative fields, no groups of
other members. Growing this file is an API contract change for every satellite; keep it
lean (data minimization, cahier §16.1.1).
"""

from __future__ import annotations

import uuid

from pydantic import BaseModel, Field


class SsoTokenRequest(BaseModel):
    """Code redemption sent by a satellite backend after its /callback received the code."""

    code: str = Field(min_length=1)
    #: Must be byte-identical to the redirect_uri the code was issued for.
    redirect_uri: str = Field(min_length=1, max_length=2048)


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


class ExtDirectoryOfficersResponse(BaseModel):
    """Current officers. The three seats are always emitted; a vacant one is ``null``."""

    mandate_year: str
    president: ExtDirectoryMember | None
    secretary_general: ExtDirectoryMember | None
    treasurer: ExtDirectoryMember | None


class ExtDirectoryPositionRef(ExtPositionBrief):
    pole: ExtPoleBrief


class ExtDirectoryReferenceResponse(BaseModel):
    """Controlled vocabularies a satellite may filter the directory with."""

    poles: list[ExtPoleBrief]
    positions: list[ExtDirectoryPositionRef]
    position_categories: list[str]
    statuses: list[str]

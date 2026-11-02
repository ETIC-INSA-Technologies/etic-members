"""Request/response schemas for member endpoints (cahier §12, §13.5, §13.6)."""

from __future__ import annotations

import re
import uuid
from datetime import date, datetime
from typing import Literal

import phonenumbers
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.config import get_settings
from app.models.member import MEMBER_ACCOUNT_TYPES, MEMBER_GENDERS, MEMBER_STATUSES
from app.schemas.handover import MemberStatus

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

# Region assumed for numbers typed in national format (ex. "06 12 34 56 78" -> "+336…").
# Numbers already in international form ("+…") are parsed regardless of this default.
_DEFAULT_PHONE_REGION = "FR"


def validate_notes(value: str | None) -> str | None:
    """Enforce the free-form note length cap, read from ``settings.NOTES_MAX_LENGTH`` (env,
    default 800) rather than hardcoded — so the limit is tuned in one place, the ``.env``.
    ``None`` clears the field and is always allowed."""
    if value is None:
        return value
    max_length = get_settings().NOTES_MAX_LENGTH
    if len(value) > max_length:
        raise ValueError(f"La note ne peut pas dépasser {max_length} caractères.")
    return value


# A HubSpot USER id (the CRM seat of a person, ``userId`` in HubSpot's signed requests and
# ``id`` in its users API) is a positive integer. Never a contact id, never an e-mail.
_HUBSPOT_USER_ID_RE = re.compile(r"^[0-9]{1,20}$")


def validate_hubspot_id(value: str | None) -> str | None:
    """Digits only (HubSpot user id); blank clears the field. Shared by every write path —
    admin create/update, CSV import and the satellite link (``PATCH /api/ext/v1/me``)."""
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    if not _HUBSPOT_USER_ID_RE.match(value):
        raise ValueError(
            "L'identifiant HubSpot est l'identifiant numérique d'utilisateur HubSpot "
            "(chiffres uniquement) — pas un identifiant de contact ni une adresse e-mail."
        )
    return value


def validate_email(value: str) -> str:
    if not _EMAIL_RE.match(value):
        raise ValueError("Adresse e-mail invalide.")
    return value


def validate_phone(value: str) -> str:
    """Parse, validate and normalise the phone number to E.164 (ex. ``+33612345678``)."""
    try:
        parsed = phonenumbers.parse(value, _DEFAULT_PHONE_REGION)
    except phonenumbers.NumberParseException:
        raise ValueError("Numéro de téléphone invalide.") from None
    if not phonenumbers.is_valid_number(parsed):
        raise ValueError("Numéro de téléphone invalide.")
    return phonenumbers.format_number(parsed, phonenumbers.PhoneNumberFormat.E164)


def validate_status(value: str) -> str:
    if value not in MEMBER_STATUSES:
        raise ValueError(f"Statut invalide. Valeurs autorisées: {', '.join(MEMBER_STATUSES)}.")
    return value


# What a human writes for a civility, mapped to the code the column stores. The CSV import
# runs through this validator too (a cell typed by hand says "Mme", never "female"), and the
# form sends the code straight — both land on the same two values.
#
# Public, because the import must be able to *hand this table to the browser*: the CSV is parsed
# client-side, so a table that only the server knows would leave the admin staring at « Valeur
# invalide » on a cell the server would in fact have accepted — and, worse, at a `<select>` gone
# blank, since « Mme » matches no option (see MemberImportFieldSpec.option_aliases).
GENDER_ALIASES = {
    "male": "male",
    "m": "male",
    "h": "male",
    "monsieur": "male",
    "homme": "male",
    "female": "female",
    "mme": "female",
    "f": "female",
    "madame": "female",
    "femme": "female",
}


def validate_gender(value: str) -> str:
    normalised = GENDER_ALIASES.get(value.strip().lower())
    if normalised is None:
        raise ValueError(f"Civilité invalide. Valeurs autorisées: {', '.join(MEMBER_GENDERS)}.")
    return normalised


def _validate_account_type(value: str) -> str:
    if value not in MEMBER_ACCOUNT_TYPES:
        raise ValueError(
            f"Type de compte invalide. Valeurs autorisées: {', '.join(MEMBER_ACCOUNT_TYPES)}."
        )
    return value


class MemberListItem(BaseModel):
    """One row of ``GET /members`` (cahier §12.1)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    email_verified: bool
    first_name: str | None = None
    last_name: str | None = None
    gender: str | None = None
    phone: str | None = None
    birth_date: date | None = None
    status: str
    account_type: str
    role: str | None = None
    hubspot_id: str | None = None
    slack_id: str | None = None
    created_at: datetime
    last_login_at: datetime | None = None
    # True when the member holds the wildcard permission (super administrateur).
    is_superadmin: bool = False
    # True for a *protected member* (``*`` or the system-override permission): only an admin
    # holding the system-override authority may act on them. Computed for the whole page.
    is_protected: bool = False
    # Positions held on the *current* mandate year, empty when the member holds none.
    # Computed for the whole page, like ``is_superadmin`` — not an ORM attribute.
    current_positions: list[str] = []


class MandateBrief(BaseModel):
    """Mandate summary embedded in the member detail (cahier §12.2)."""

    id: uuid.UUID
    position_id: uuid.UUID
    position: str
    category: str
    is_board: bool
    pole: str
    mandate_year: str


class InheritedGroupBrief(BaseModel):
    """A group granted to the member because they hold a position on the current mandate.

    Such a group cannot be removed manually: it disappears on its own once the member no
    longer holds the position on the current mandate (see ``app.services.rbac``)."""

    code: str
    name: str
    # The position that imposes the group, for the "imposé par le poste …" tooltip.
    position_code: str
    position_name: str


class ScheduledStatusOut(BaseModel):
    """A status the handover deferred to the changeover day (``scheduled_status_changes``)."""

    target_status: MemberStatus
    apply_on: date


class MemberDetail(BaseModel):
    """``GET /members/{id}`` response (cahier §12.2)."""

    id: uuid.UUID
    google_sub: str
    email: str
    email_verified: bool
    gender: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    phone: str | None = None
    birth_date: date | None = None
    role: str | None = None
    status: str
    account_type: str
    hubspot_id: str | None = None
    slack_id: str | None = None
    # Free-form note, common to both account types. Read on the admin detail page and /me.
    notes: str | None = None
    # Authorized-endpoint URLs (NULL when no file stored). The frontend gates the avatar
    # and the "voir le bulletin" link on these — they must be serialized here.
    profile_picture_url: str | None = None
    membership_form_url: str | None = None
    # Groups assigned directly (removable). Inherited-from-position groups are listed
    # separately in ``inherited_groups`` so the UI can grey them out and block removal.
    groups: list[str]
    # Display name of each group in ``groups``, keyed by code: the detail page shows names,
    # and ``GET /groups`` (which would give them) needs a permission a reader may lack.
    group_names: dict[str, str]
    inherited_groups: list[InheritedGroupBrief]
    mandates: list[MandateBrief]
    permissions: list[str]
    created_at: datetime
    last_login_at: datetime | None = None
    # True when the member holds the wildcard permission (super administrateur).
    is_superadmin: bool = False
    # Status the handover scheduled for the changeover day, still pending — possibly past
    # due when the sweep keeps it waiting (last superadministrateur).
    scheduled_status: ScheduledStatusOut | None = None


class MemberCreate(BaseModel):
    """``POST /members`` request body (cahier §12.3). Extra fields rejected."""

    model_config = ConfigDict(extra="forbid")

    # Optional: when omitted, the member is created with a placeholder google_sub and its
    # real Google sub is completed on first login, matching on the verified email (see
    # app.services.members.create_member and app.auth.deps._try_bootstrap_relink).
    google_sub: str | None = Field(None, max_length=255)
    email: str = Field(..., max_length=320)
    gender: str | None = None
    first_name: str | None = Field(None, max_length=255)
    last_name: str | None = Field(None, max_length=255)
    phone: str | None = None
    birth_date: date | None = None
    role: str | None = Field(None, max_length=255)
    status: str | None = None
    account_type: str | None = None
    hubspot_id: str | None = None
    slack_id: str | None = Field(None, max_length=64)
    notes: str | None = None

    @field_validator("email")
    @classmethod
    def _check_email(cls, v: str) -> str:
        return validate_email(v)

    @field_validator("notes")
    @classmethod
    def _check_notes(cls, v: str | None) -> str | None:
        return validate_notes(v)

    @field_validator("hubspot_id")
    @classmethod
    def _check_hubspot_id(cls, v: str | None) -> str | None:
        return validate_hubspot_id(v)

    @field_validator("phone")
    @classmethod
    def _check_phone(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return validate_phone(v)

    @field_validator("gender")
    @classmethod
    def _check_gender(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return validate_gender(v)

    @field_validator("status")
    @classmethod
    def _check_status(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return validate_status(v)

    @field_validator("account_type")
    @classmethod
    def _check_account_type(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return _validate_account_type(v)


class MemberUpdate(BaseModel):
    """``PATCH /members/{id}`` request body (cahier §12.4).

    ``google_sub`` is intentionally absent and ``extra="forbid"`` makes any attempt to send
    it a 422 (cahier: "le changement de google_sub doit être interdit").
    """

    model_config = ConfigDict(extra="forbid")

    email: str | None = Field(None, max_length=320)
    gender: str | None = None
    first_name: str | None = Field(None, max_length=255)
    last_name: str | None = Field(None, max_length=255)
    phone: str | None = None
    birth_date: date | None = None
    role: str | None = Field(None, max_length=255)
    status: str | None = None
    account_type: str | None = None
    hubspot_id: str | None = None
    slack_id: str | None = Field(None, max_length=64)
    notes: str | None = None

    @field_validator("email")
    @classmethod
    def _check_email(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return validate_email(v)

    @field_validator("notes")
    @classmethod
    def _check_notes(cls, v: str | None) -> str | None:
        return validate_notes(v)

    @field_validator("hubspot_id")
    @classmethod
    def _check_hubspot_id(cls, v: str | None) -> str | None:
        return validate_hubspot_id(v)

    @field_validator("phone")
    @classmethod
    def _check_phone(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return validate_phone(v)

    @field_validator("gender")
    @classmethod
    def _check_gender(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return validate_gender(v)

    @field_validator("status")
    @classmethod
    def _check_status(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return validate_status(v)

    @field_validator("account_type")
    @classmethod
    def _check_account_type(cls, v: str | None) -> str | None:
        if v is None:
            return v
        return _validate_account_type(v)


class MemberDisableResponse(BaseModel):
    """Response shape for ``POST /members/{id}/disable`` (cahier §12.6). ``DELETE
    /members/{id}`` (cahier §12.5) is a hard delete and returns 204 instead: there is no
    member left to describe."""

    id: uuid.UUID
    status: str
    disabled_at: datetime | None = None


class MemberBulkDeleteIn(BaseModel):
    """``POST /members/delete``: permanently delete several members in one transaction.

    Capped well above the largest list page (the admin only ever selects rows on screen)."""

    ids: list[uuid.UUID] = Field(..., min_length=1, max_length=500)


class MemberBulkDeleteOut(BaseModel):
    """How many of the requested members were deleted (ids already gone are skipped)."""

    deleted: int


class MemberListFilters(BaseModel):
    """The filters of the member list — the ONE model shared by ``GET /members`` (query
    string) and the bulk actions by filters (request body, :class:`MemberBulkFilters`), so both
    validate them the same way and target the same rows."""

    status: str | None = Field(None, description="Filtrer par statut")
    group: str | None = Field(None, description="Filtrer par code de groupe")
    account_type: str | None = Field(
        None, description="Filtrer par type de compte (person | functional)"
    )
    search: str | None = Field(None, description="Recherche nom, prénom ou e-mail")

    @field_validator("account_type")
    @classmethod
    def _check_account_type(cls, v: str | None) -> str | None:
        return None if v is None else _validate_account_type(v)

    @field_validator("status")
    @classmethod
    def _check_status(cls, v: str | None) -> str | None:
        return None if v is None else validate_status(v)


class MemberListQuery(MemberListFilters):
    """Query string of ``GET /members``: the filters, plus sorting and pagination. The sort
    keys are checked by the route (their list lives in the service)."""

    sort_by: str = Field("created_at", description="Champ de tri")
    sort_dir: str = Field("desc", description="Sens du tri (asc | desc)")
    limit: int = Field(50, ge=1, le=200)
    offset: int = Field(0, ge=0)


class MemberBulkFilters(MemberListFilters):
    """The filters of ``GET /members``, same meaning, to target every listed member at once.

    ``account_type`` is required: a bulk action by filters always stays within one tab of
    the admin (persons or functional accounts), never "every account of the instance"."""

    model_config = ConfigDict(extra="forbid")

    account_type: str


BulkAction = Literal["delete", "disable", "enable"]


class MemberMatchingPreviewIn(BaseModel):
    """``POST /members/matching/preview``: what a bulk action by filters would do."""

    model_config = ConfigDict(extra="forbid")

    filters: MemberBulkFilters
    action: BulkAction


class MemberMatchingPreview(BaseModel):
    """``matched`` = the list's total; ``affected`` = exactly the members the action would
    change, once set aside those it leaves as they are (already disabled, for a disable;
    not disabled, for an enable), the admin's own account (``excluded_self``) and the
    protected members they have no authority over (``excluded_protected``) — the last two
    counted only among the members the action would otherwise have changed."""

    matched: int
    affected: int
    excluded_self: bool
    excluded_protected: int


class MemberDeleteMatchingIn(BaseModel):
    """``POST /members/delete-matching``: permanently delete every member matching the list's
    filters (all pages), in one transaction. ``expected_count`` is the ``affected`` count
    shown to — and typed back by — the admin: any other count server-side is a 409 and
    nothing is deleted."""

    model_config = ConfigDict(extra="forbid")

    filters: MemberBulkFilters
    expected_count: int = Field(..., ge=1)


# A bulk status change only disables or reactivates — never "alumni", which is a change of
# membership, not of access, and is made member by member.
BulkStatus = Literal["active", "disabled"]


class MemberBulkStatusIn(BaseModel):
    """``POST /members/status``: put several members in one status, in one transaction.
    Same cap as :class:`MemberBulkDeleteIn`."""

    model_config = ConfigDict(extra="forbid")

    ids: list[uuid.UUID] = Field(..., min_length=1, max_length=500)
    status: BulkStatus


class MemberStatusMatchingIn(BaseModel):
    """``POST /members/status-matching``: put every member matching the list's filters (all
    pages) in one status. ``expected_count`` is the preview's ``affected``: any other count
    server-side is a 409 and nothing changes."""

    model_config = ConfigDict(extra="forbid")

    filters: MemberBulkFilters
    status: BulkStatus
    expected_count: int = Field(..., ge=1)


class MemberBulkStatusOut(BaseModel):
    """How many members changed status (those already in it are left alone)."""

    changed: int


class GroupAssignRequest(BaseModel):
    group_code: str = Field(..., max_length=100)


class GroupAssignResponse(BaseModel):
    member_id: uuid.UUID
    group_code: str
    assigned: bool


class GroupRemoveResponse(BaseModel):
    member_id: uuid.UUID
    group_code: str
    removed: bool

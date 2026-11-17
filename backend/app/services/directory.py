"""External member directory (``GET /api/ext/v1/directory/*``, pure machine-to-machine).

Satellite applications (legal-document generation, n8n automations…) read precise member
data sets here, authenticated by app credentials alone — no user token. Access is gated
per *field tier*: every exposed field maps to one of the ``eticmembers.directory.*``
scopes in ``FIELD_PERMISSIONS`` (``read`` = identity, positions, technical ids;
``contact`` additionally opens email/phone; ``photo`` the ``has_photo`` flag and the photo
file itself), the ``fields`` query parameter selects what
is returned, and requesting a field beyond the calling app's scopes is an explicit 403
(never a silent omission: an absent key must always mean "not requested", so a consumer
can tell a misconfigured scope from a member without a Slack id).

Read-only: no mutation, no commit. The only write is the deduplicated audit trace.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from fastapi import Request
from sqlalchemy import Select, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.constants import MANDATE_TYPE_LABELS
from app.core.errors import AppError, forbidden
from app.core.query import order_by_nulls_lowest
from app.models import Application, Mandate, Member, Pole, Position
from app.models.member import MEMBER_STATUSES
from app.schemas.ext import (
    ExtDirectoryMember,
    ExtDirectoryOfficersResponse,
    ExtDirectoryPositionRef,
    ExtDirectoryReferenceResponse,
    ExtPoleBrief,
    ExtPositionBrief,
)
from app.services import audit
from app.services.mandates import current_mandate_year, get_current_officers, validate_mandate_year

# Same package, same "effective membership" semantics as the admin listing: directly
# assigned, or inherited from a position held on the current mandate year.
from app.services.members import _direct_members_of_group, _position_members_of_group

DIRECTORY_READ = "eticmembers.directory.read"
DIRECTORY_CONTACT = "eticmembers.directory.contact"
DIRECTORY_PHOTO = "eticmembers.directory.photo"

# Every field the directory can ever emit, mapped to the app scope it requires. This dict
# is the exhaustive contract: a Member column absent from it (google_sub, token_version,
# birth_date, media URLs, admin timestamps…) is not reachable through the external API,
# whatever the scopes. ``position``/``pole``/``mandate_year`` describe the position held on
# the mandate year the request targets.
FIELD_PERMISSIONS: dict[str, str] = {
    "id": DIRECTORY_READ,
    "first_name": DIRECTORY_READ,
    "last_name": DIRECTORY_READ,
    "display_name": DIRECTORY_READ,
    "gender": DIRECTORY_READ,
    "status": DIRECTORY_READ,
    "account_type": DIRECTORY_READ,
    "role": DIRECTORY_READ,
    "position": DIRECTORY_READ,
    "pole": DIRECTORY_READ,
    "mandate_year": DIRECTORY_READ,
    "slack_id": DIRECTORY_READ,
    "hubspot_id": DIRECTORY_READ,
    "email": DIRECTORY_CONTACT,
    "phone": DIRECTORY_CONTACT,
    "has_photo": DIRECTORY_PHOTO,
}

# What an omitted ``fields`` parameter returns: everything the base scope covers. The
# contact and photo tiers stay opt-in even when the app holds the scope — they are only ever
# served explicitly requested.
DEFAULT_FIELDS: tuple[str, ...] = tuple(
    field for field, scope in FIELD_PERMISSIONS.items() if scope == DIRECTORY_READ
)

# Officer seats ``GET /directory/officers`` can return, in emission order — the
# ``MANDATE_OFFICER_TYPES`` categories. Omitting ``seats`` returns all of them.
OFFICER_SEATS: tuple[str, ...] = ("president", "secretary_general", "treasurer")

# Sort keys the directory accepts (deliberately narrower than the admin listing's).
DIRECTORY_SORTABLE_FIELDS: dict[str, tuple] = {
    "name": (Member.first_name, Member.last_name),
    "first_name": (Member.first_name,),
    "last_name": (Member.last_name,),
    "email": (Member.email,),
    "status": (Member.status,),
}

#: Accepted values of the ``status`` filter ("all" lifts the default active-only filter).
DIRECTORY_STATUS_FILTERS: tuple[str, ...] = (*MEMBER_STATUSES, "all")


def resolve_fields(fields_param: str | None, visible_codes: set[str]) -> list[str]:
    """Parse and authorize the ``fields`` CSV against the calling app's scopes.

    422 on an unknown field name; explicit 403 when a known field exceeds the app's
    scopes. Order of the returned list follows the request (or ``DEFAULT_FIELDS``).
    """
    if fields_param is None or not fields_param.strip():
        requested = list(DEFAULT_FIELDS)
    else:
        requested = [part.strip() for part in fields_param.split(",") if part.strip()]
        unknown = sorted({part for part in requested if part not in FIELD_PERMISSIONS})
        if unknown:
            raise AppError(
                "validation_error",
                "Champ(s) inconnu(s) dans « fields ».",
                422,
                {"unknown_fields": unknown, "allowed_fields": sorted(FIELD_PERMISSIONS)},
            )
    denied = sorted({field for field in requested if FIELD_PERMISSIONS[field] not in visible_codes})
    if denied:
        raise forbidden(
            "L'application n'a pas accès à certains champs demandés.",
            fields=denied,
            required_permissions=sorted({FIELD_PERMISSIONS[field] for field in denied}),
        )
    return requested


def resolve_seats(seats_param: str | None) -> list[str]:
    """Parse the ``seats`` CSV of ``/officers`` (422 on an unknown seat, duplicates folded).

    Omitted or blank -> every seat. The result follows ``OFFICER_SEATS`` order, whatever
    the request order.
    """
    if seats_param is None or not seats_param.strip():
        return list(OFFICER_SEATS)
    requested = {part.strip() for part in seats_param.split(",") if part.strip()}
    unknown = sorted(requested - set(OFFICER_SEATS))
    if unknown:
        raise AppError(
            "validation_error",
            "Siège(s) inconnu(s) dans « seats ».",
            422,
            {"unknown_seats": unknown, "allowed_seats": list(OFFICER_SEATS)},
        )
    return [seat for seat in OFFICER_SEATS if seat in requested]


def resolve_mandate_year(db: Session, raw: str | None) -> str:
    """``None``/``"current"`` -> the changeover-based current year; else ``YYYY-YYYY``."""
    if raw is None or raw == "current":
        return current_mandate_year(db)
    return validate_mandate_year(raw)


def _apply(stmt: Select, count_stmt: Select, condition) -> tuple[Select, Select]:
    return stmt.where(condition), count_stmt.where(condition)


def list_directory_members(
    db: Session,
    *,
    status: str = "active",
    account_type: str | None = None,
    pole: str | None = None,
    position_category: str | None = None,
    position_code: str | None = None,
    group: str | None = None,
    mandate_year: str,
    slack_id: str | None = None,
    hubspot_id: str | None = None,
    search: str | None = None,
    search_email: bool = False,
    sort_by: str = "name",
    sort_dir: str = "asc",
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[Member], dict[uuid.UUID, Mandate], int]:
    """Filtered, sorted, paginated directory page.

    ``mandate_year`` (already resolved) is the *context year*: it qualifies the
    ``pole``/``position_category``/``position_code`` filters and selects the mandate
    returned per member. Passed alone it does not restrict the member set.
    ``search_email`` extends the text search to the email column — the router only sets
    it when the app holds the contact scope, otherwise search would be an email oracle.
    Returns ``(page, context-year mandate per member id, total)``.
    """
    stmt = select(Member)
    count_stmt = select(Member.id)

    if status != "all":
        stmt, count_stmt = _apply(stmt, count_stmt, Member.status == status)

    if account_type:
        stmt, count_stmt = _apply(stmt, count_stmt, Member.account_type == account_type)

    if pole or position_category or position_code:
        held = (
            select(Mandate.member_id)
            .join(Position, Position.id == Mandate.position_id)
            .where(Mandate.mandate_year == mandate_year)
        )
        if pole:
            held = held.join(Pole, Pole.id == Position.pole_id).where(Pole.code == pole)
        if position_category:
            held = held.where(Position.category == position_category)
        if position_code:
            held = held.where(Position.code == position_code)
        stmt, count_stmt = _apply(stmt, count_stmt, Member.id.in_(held))

    if group:
        stmt, count_stmt = _apply(
            stmt,
            count_stmt,
            or_(
                Member.id.in_(_direct_members_of_group(group)),
                Member.id.in_(_position_members_of_group(db, group)),
            ),
        )

    if slack_id:
        stmt, count_stmt = _apply(stmt, count_stmt, Member.slack_id == slack_id)
    if hubspot_id:
        stmt, count_stmt = _apply(stmt, count_stmt, Member.hubspot_id == hubspot_id)

    if search:
        like = f"%{search}%"
        conditions = [
            Member.first_name.ilike(like),
            Member.last_name.ilike(like),
            # Functional accounts have no name; their role is their human label.
            Member.role.ilike(like),
        ]
        if search_email:
            conditions.append(Member.email.ilike(like))
        stmt, count_stmt = _apply(stmt, count_stmt, or_(*conditions))

    total = db.execute(select(func.count()).select_from(count_stmt.subquery())).scalar_one()

    columns = DIRECTORY_SORTABLE_FIELDS[sort_by]
    descending = sort_dir == "desc"
    order_by = order_by_nulls_lowest(columns, descending=descending)
    # Stable tiebreaker so equal keys keep a deterministic order across pages.
    order_by.append(Member.id.asc())
    stmt = stmt.order_by(*order_by).limit(limit).offset(offset)
    items = list(db.execute(stmt).scalars().all())

    return items, mandates_by_member(db, [m.id for m in items], mandate_year), total


def mandates_by_member(
    db: Session, member_ids: Sequence[uuid.UUID], mandate_year: str
) -> dict[uuid.UUID, Mandate]:
    """The context-year mandate of each given member, in one batched query (no N+1).

    At most one per member since ``uq_mandate_member_year``; historical rows predating the
    constraint are resolved deterministically (first position code wins).
    """
    if not member_ids:
        return {}
    mandates = (
        db.execute(
            select(Mandate)
            .join(Position, Position.id == Mandate.position_id)
            .where(Mandate.member_id.in_(member_ids), Mandate.mandate_year == mandate_year)
            .options(selectinload(Mandate.position).selectinload(Position.pole))
            .order_by(Position.code.asc())
        )
        .scalars()
        .all()
    )
    by_member: dict[uuid.UUID, Mandate] = {}
    for mandate in mandates:
        by_member.setdefault(mandate.member_id, mandate)
    return by_member


def serialize_member(
    member: Member, mandate: Mandate | None, fields: Sequence[str]
) -> ExtDirectoryMember:
    """Build the response entry with *only* the requested fields set.

    The routes serialize with ``exclude_unset``, so a field absent from ``fields`` is
    absent from the JSON while a requested-but-NULL value is an explicit ``null``.
    """
    position = mandate.position if mandate is not None else None
    values: dict[str, object | None] = {}
    for field in fields:
        if field == "display_name":
            values[field] = member.display_label
        elif field == "position":
            values[field] = (
                ExtPositionBrief(
                    code=position.code,
                    name=position.name,
                    category=position.category,
                    is_board=position.is_board,
                )
                if position is not None
                else None
            )
        elif field == "pole":
            values[field] = (
                ExtPoleBrief(code=position.pole.code, name=position.pole.name)
                if position is not None
                else None
            )
        elif field == "mandate_year":
            values[field] = mandate.mandate_year if mandate is not None else None
        elif field == "has_photo":
            # The photo route serves only a stored file (`files.get_photo_file`): an external
            # URL (auto-enrolment copies the Google picture) is no photo for a satellite.
            values[field] = member.profile_picture_url == f"/api/v1/members/{member.id}/photo"
        else:
            values[field] = getattr(member, field)
    return ExtDirectoryMember(**values)


def get_directory_member(db: Session, member_id: uuid.UUID) -> Member:
    """A single directory entry by id (any status: a precise id is not an enumeration)."""
    member = db.get(Member, member_id)
    if member is None:
        raise AppError("not_found", "Membre introuvable.", 404)
    return member


def get_directory_officers(
    db: Session, fields: Sequence[str], seats: Sequence[str] = OFFICER_SEATS
) -> ExtDirectoryOfficersResponse:
    """The current président / secrétaire général / trésorier, restricted to ``seats``.

    Every requested seat is emitted — explicitly, so ``exclude_unset`` keeps it — and a
    vacant seat is ``null``, never a 404: an automation must see the vacancy. A seat not
    requested is never set, hence absent from the response.
    """
    year, officers = get_current_officers(db)

    def seat(category: str) -> ExtDirectoryMember | None:
        pair = officers.get(category)
        if pair is None:
            return None
        member, mandate = pair
        return serialize_member(member, mandate, fields)

    return ExtDirectoryOfficersResponse(mandate_year=year, **{name: seat(name) for name in seats})


def get_directory_reference(db: Session) -> ExtDirectoryReferenceResponse:
    """The controlled vocabularies a satellite may filter with (code discovery)."""
    poles = db.execute(select(Pole).order_by(Pole.name)).scalars().all()
    positions = (
        db.execute(select(Position).options(selectinload(Position.pole)).order_by(Position.name))
        .scalars()
        .all()
    )
    return ExtDirectoryReferenceResponse(
        poles=[ExtPoleBrief(code=p.code, name=p.name) for p in poles],
        positions=[
            ExtDirectoryPositionRef(
                code=p.code,
                name=p.name,
                category=p.category,
                is_board=p.is_board,
                pole=ExtPoleBrief(code=p.pole.code, name=p.pole.name),
            )
            for p in positions
        ],
        position_categories=list(MANDATE_TYPE_LABELS),
        statuses=list(MEMBER_STATUSES),
    )


def record_directory_read(
    db: Session,
    *,
    app: Application,
    endpoint: str,
    fields: Sequence[str],
    request: Request | None,
) -> None:
    """One trace per app/endpoint/field set per day — never one row per HTTP call.

    The journal keeps "this app reads the directory with these fields", not a request
    rate; the payload stays small and stable (no filters) so the throttle key bites.
    """
    audit.record_throttled(
        db,
        throttle_key=("directory.read", app.id, endpoint, tuple(sorted(fields))),
        actor_member_id=None,
        application_id=app.id,
        action="directory.read",
        resource_type="application",
        resource_id=app.id,
        new_value={"endpoint": endpoint, "fields": sorted(fields)},
        request=request,
    )

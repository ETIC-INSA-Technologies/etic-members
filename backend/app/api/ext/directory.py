"""External member directory endpoints (pure machine-to-machine, app credentials only).

Satellites query precise member data sets: current officers for legal documents, member
lists filtered by pole/position for automations (n8n)… Every route requires the
``eticmembers.directory.read`` app scope; the ``fields`` parameter widens the returned
columns up to what the app's scopes allow (email/phone need ``…directory.contact``,
``has_photo`` ``…directory.photo``) — see ``services/directory.FIELD_PERMISSIONS``. The
photo file route requires ``…directory.photo`` alone. Responses serialize with ``exclude_unset``: an
absent key means "not requested", a ``null`` means "requested but empty".
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.auth.ext_deps import require_app_permission
from app.core.constants import MANDATE_TYPE_LABELS
from app.core.db import get_db
from app.core.errors import AppError
from app.models import Application
from app.models.member import MEMBER_ACCOUNT_TYPES
from app.schemas.common import Paginated
from app.schemas.ext import (
    ExtDirectoryMember,
    ExtDirectoryOfficersResponse,
    ExtDirectoryReferenceResponse,
)
from app.services import directory, files

router = APIRouter(prefix="/directory", tags=["ext-directory"])


def _validation_error(field: str, value: str, allowed: tuple[str, ...]) -> AppError:
    return AppError(
        "validation_error",
        f"Valeur invalide pour « {field} ».",
        422,
        {"field": field, "value": value, "allowed": list(allowed)},
    )


@router.get(
    "/officers", response_model=ExtDirectoryOfficersResponse, response_model_exclude_unset=True
)
def get_officers(
    request: Request,
    seats: str | None = Query(None),
    fields: str | None = Query(None),
    db: Session = Depends(get_db),
    app_scopes: tuple[Application, set[str]] = Depends(
        require_app_permission(directory.DIRECTORY_READ)
    ),
) -> ExtDirectoryOfficersResponse:
    """Current président / secrétaire général / trésorier (vacant seat = ``null``).

    ``seats`` (CSV of ``OFFICER_SEATS``) restricts the returned seats; omitted = all three.
    """
    app, scopes = app_scopes
    selected_seats = directory.resolve_seats(seats)
    selected = directory.resolve_fields(fields, scopes)
    response = directory.get_directory_officers(db, selected, selected_seats)
    directory.record_directory_read(
        db, app=app, endpoint="officers", fields=selected, request=request
    )
    return response


@router.get(
    "/members", response_model=Paginated[ExtDirectoryMember], response_model_exclude_unset=True
)
def list_members(
    request: Request,
    status: str = Query("active"),
    account_type: str | None = Query(None),
    pole: str | None = Query(None),
    position_category: str | None = Query(None),
    position_code: str | None = Query(None),
    group: str | None = Query(None),
    mandate_year: str = Query("current"),
    slack_id: str | None = Query(None),
    hubspot_id: str | None = Query(None),
    search: str | None = Query(None),
    sort_by: str = Query("name"),
    sort_dir: str = Query("asc"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    fields: str | None = Query(None),
    db: Session = Depends(get_db),
    app_scopes: tuple[Application, set[str]] = Depends(
        require_app_permission(directory.DIRECTORY_READ)
    ),
) -> Paginated[ExtDirectoryMember]:
    """Filtered member listing. ``mandate_year`` is the context year of the position
    filters and of the ``position``/``pole``/``mandate_year`` output fields."""
    app, scopes = app_scopes

    if status not in directory.DIRECTORY_STATUS_FILTERS:
        raise _validation_error("status", status, directory.DIRECTORY_STATUS_FILTERS)
    if account_type is not None and account_type not in MEMBER_ACCOUNT_TYPES:
        raise _validation_error("account_type", account_type, MEMBER_ACCOUNT_TYPES)
    if position_category is not None and position_category not in MANDATE_TYPE_LABELS:
        raise _validation_error("position_category", position_category, tuple(MANDATE_TYPE_LABELS))
    if sort_by not in directory.DIRECTORY_SORTABLE_FIELDS:
        raise _validation_error("sort_by", sort_by, tuple(directory.DIRECTORY_SORTABLE_FIELDS))
    if sort_dir not in ("asc", "desc"):
        raise _validation_error("sort_dir", sort_dir, ("asc", "desc"))

    selected = directory.resolve_fields(fields, scopes)
    year = directory.resolve_mandate_year(db, mandate_year)
    members, mandates, total = directory.list_directory_members(
        db,
        status=status,
        account_type=account_type,
        pole=pole,
        position_category=position_category,
        position_code=position_code,
        group=group,
        mandate_year=year,
        slack_id=slack_id,
        hubspot_id=hubspot_id,
        search=search,
        # Without the contact scope, searching the email column would be an email oracle.
        search_email=directory.DIRECTORY_CONTACT in scopes,
        sort_by=sort_by,
        sort_dir=sort_dir,
        limit=limit,
        offset=offset,
    )
    items = [directory.serialize_member(m, mandates.get(m.id), selected) for m in members]
    directory.record_directory_read(
        db, app=app, endpoint="members", fields=selected, request=request
    )
    return Paginated[ExtDirectoryMember](items=items, total=total, limit=limit, offset=offset)


@router.get(
    "/members/{member_id}",
    response_model=ExtDirectoryMember,
    response_model_exclude_unset=True,
)
def get_member(
    request: Request,
    member_id: uuid.UUID,
    mandate_year: str = Query("current"),
    fields: str | None = Query(None),
    db: Session = Depends(get_db),
    app_scopes: tuple[Application, set[str]] = Depends(
        require_app_permission(directory.DIRECTORY_READ)
    ),
) -> ExtDirectoryMember:
    """One member by id — e.g. to enrich a ``member_id`` obtained from SSO introspection."""
    app, scopes = app_scopes
    selected = directory.resolve_fields(fields, scopes)
    year = directory.resolve_mandate_year(db, mandate_year)
    member = directory.get_directory_member(db, member_id)
    mandate = directory.mandates_by_member(db, [member.id], year).get(member.id)
    directory.record_directory_read(
        db, app=app, endpoint="member", fields=selected, request=request
    )
    return directory.serialize_member(member, mandate, selected)


@router.get("/members/{member_id}/photo", response_class=FileResponse)
def get_member_photo(
    request: Request,
    member_id: uuid.UUID,
    db: Session = Depends(get_db),
    app_scopes: tuple[Application, set[str]] = Depends(
        require_app_permission(directory.DIRECTORY_PHOTO)
    ),
) -> FileResponse:
    """One member's profile photo (JPEG, PNG or WebP, as uploaded) — 404 without one.

    Served ``no-store`` like the rest of the API: unlike the admin avatar, a satellite reads
    it once per use (a generated document), there is no list to spare re-downloads for.
    """
    app, _ = app_scopes
    member = directory.get_directory_member(db, member_id)
    path, content_type, _ = files.get_photo_file(member)
    directory.record_directory_read(
        db, app=app, endpoint="member_photo", fields=(), request=request
    )
    return FileResponse(path, media_type=content_type)


@router.get("/reference", response_model=ExtDirectoryReferenceResponse)
def get_reference(
    request: Request,
    db: Session = Depends(get_db),
    app_scopes: tuple[Application, set[str]] = Depends(
        require_app_permission(directory.DIRECTORY_READ)
    ),
) -> ExtDirectoryReferenceResponse:
    """Controlled vocabularies (poles, positions, categories, statuses) for filtering."""
    app, _ = app_scopes
    response = directory.get_directory_reference(db)
    directory.record_directory_read(db, app=app, endpoint="reference", fields=(), request=request)
    return response

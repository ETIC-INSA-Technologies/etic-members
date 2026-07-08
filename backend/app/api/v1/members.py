"""Members management endpoints (cahier §12, §13.5, §13.6)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.constants import WILDCARD_PERMISSION
from app.core.db import get_db
from app.core.errors import AppError
from app.models import Member
from app.models.member import MEMBER_ACCOUNT_TYPES
from app.schemas.member import (
    GroupAssignRequest,
    GroupAssignResponse,
    GroupRemoveResponse,
    InheritedGroupBrief,
    MandateBrief,
    MemberCreate,
    MemberDetail,
    MemberDisableResponse,
    MemberUpdate,
)
from app.services import members as members_service
from app.services import rbac
from app.services.mandates import current_mandate_year
from app.services.members import SORTABLE_FIELDS

router = APIRouter(prefix="/members", tags=["members"])


def _inherited_groups(db: Session, member: Member) -> list[InheritedGroupBrief]:
    """Groups the member inherits from the position(s) held on the *current* mandate.

    De-duplicated by group code (a group imposed by several current positions appears once,
    attributed to the first). Empty for functional accounts and members without a current
    mandate."""
    current = current_mandate_year(db)
    seen: dict[str, InheritedGroupBrief] = {}
    for mandate in member.mandates:
        if mandate.mandate_year != current:
            continue
        position = mandate.position
        for group in position.groups:
            if group.code not in seen:
                seen[group.code] = InheritedGroupBrief(
                    code=group.code,
                    name=group.name,
                    position_code=position.code,
                    position_name=position.name,
                )
    return sorted(seen.values(), key=lambda g: g.code)


def _to_detail(db: Session, member: Member) -> MemberDetail:
    groups = sorted(g.code for g in member.groups)
    inherited_groups = _inherited_groups(db, member)
    mandates = [
        MandateBrief(
            id=m.id,
            position_id=m.position_id,
            position=m.position.name,
            category=m.position.category,
            is_board=m.position.is_board,
            pole=m.pole,
            mandate_year=m.mandate_year,
        )
        for m in sorted(member.mandates, key=lambda m: m.mandate_year)
    ]
    effective = rbac.effective_permissions(db, member.id)
    permissions = sorted(effective)
    return MemberDetail(
        id=member.id,
        google_sub=member.google_sub,
        email=member.email,
        email_verified=member.email_verified,
        first_name=member.first_name,
        last_name=member.last_name,
        phone=member.phone,
        birth_date=member.birth_date,
        role=member.role,
        status=member.status,
        account_type=member.account_type,
        hubspot_id=member.hubspot_id,
        slack_id=member.slack_id,
        profile_picture_url=member.profile_picture_url,
        membership_form_url=member.membership_form_url,
        groups=groups,
        inherited_groups=inherited_groups,
        mandates=mandates,
        permissions=permissions,
        created_at=member.created_at,
        last_login_at=member.last_login_at,
        is_superadmin=WILDCARD_PERMISSION in effective,
    )


@router.get("")
def list_members(
    status: str | None = Query(None, description="Filtrer par statut"),
    group: str | None = Query(None, description="Filtrer par code de groupe"),
    account_type: str | None = Query(
        None, description="Filtrer par type de compte (person | functional)"
    ),
    search: str | None = Query(None, description="Recherche nom, prénom ou e-mail"),
    sort_by: str = Query("created_at", description="Champ de tri"),
    sort_dir: str = Query("desc", description="Sens du tri (asc | desc)"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    current: Member = Depends(require_permission("eticmembers.members.read")),
    db: Session = Depends(get_db),
) -> dict:
    if account_type is not None and account_type not in MEMBER_ACCOUNT_TYPES:
        raise AppError(
            "validation_error",
            f"Type de compte invalide. Valeurs autorisées: {', '.join(MEMBER_ACCOUNT_TYPES)}.",
            422,
            {"field": "account_type"},
        )
    if sort_by not in SORTABLE_FIELDS:
        raise AppError(
            "validation_error",
            f"Tri invalide. Valeurs autorisées: {', '.join(SORTABLE_FIELDS)}.",
            422,
            {"field": "sort_by"},
        )
    if sort_dir not in ("asc", "desc"):
        raise AppError(
            "validation_error",
            "Sens de tri invalide. Valeurs autorisées: asc, desc.",
            422,
            {"field": "sort_dir"},
        )
    items, total = members_service.list_members(
        db,
        status=status,
        group=group,
        account_type=account_type,
        search=search,
        sort_by=sort_by,
        sort_dir=sort_dir,
        limit=limit,
        offset=offset,
    )
    superadmin_ids = rbac.superadmin_member_ids(db, (m.id for m in items))
    return {
        "items": [
            {
                "id": m.id,
                "email": m.email,
                "email_verified": m.email_verified,
                "first_name": m.first_name,
                "last_name": m.last_name,
                "phone": m.phone,
                "birth_date": m.birth_date,
                "role": m.role,
                "status": m.status,
                "account_type": m.account_type,
                "hubspot_id": m.hubspot_id,
                "slack_id": m.slack_id,
                "created_at": m.created_at,
                "last_login_at": m.last_login_at,
                "is_superadmin": m.id in superadmin_ids,
            }
            for m in items
        ],
        "limit": limit,
        "offset": offset,
        "total": total,
    }


@router.get("/{member_id}", response_model=MemberDetail)
def get_member(
    member_id: uuid.UUID,
    current: Member = Depends(require_permission("eticmembers.members.read")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.get_member_detail(db, member_id)
    return _to_detail(db, member)


@router.post("", response_model=MemberDetail, status_code=201)
def create_member(
    body: MemberCreate,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.create")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.create_member(db, data=body, actor=current, request=request)
    return _to_detail(db, member)


@router.patch("/{member_id}", response_model=MemberDetail)
def update_member(
    member_id: uuid.UUID,
    body: MemberUpdate,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.update")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.get_member_or_404(db, member_id)
    member = members_service.update_member(
        db, member=member, data=body, actor=current, request=request
    )
    return _to_detail(db, member)


@router.delete("/{member_id}", response_model=MemberDisableResponse)
def delete_member(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.delete")),
    db: Session = Depends(get_db),
) -> MemberDisableResponse:
    member = members_service.get_member_or_404(db, member_id)
    member = members_service.delete_member(db, member=member, actor=current, request=request)
    return MemberDisableResponse(id=member.id, status=member.status, disabled_at=member.disabled_at)


@router.post("/{member_id}/disable", response_model=MemberDisableResponse)
def disable_member(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.disable")),
    db: Session = Depends(get_db),
) -> MemberDisableResponse:
    member = members_service.get_member_or_404(db, member_id)
    member = members_service.disable_member(db, member=member, actor=current, request=request)
    return MemberDisableResponse(id=member.id, status=member.status, disabled_at=member.disabled_at)


@router.post("/{member_id}/groups", response_model=GroupAssignResponse)
def assign_group(
    member_id: uuid.UUID,
    body: GroupAssignRequest,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.groups.manage")),
    db: Session = Depends(get_db),
) -> GroupAssignResponse:
    member = members_service.get_member_or_404(db, member_id)
    members_service.assign_group(
        db, member=member, group_code=body.group_code, actor=current, request=request
    )
    return GroupAssignResponse(member_id=member.id, group_code=body.group_code, assigned=True)


@router.delete("/{member_id}/groups/{group_code}", response_model=GroupRemoveResponse)
def remove_group(
    member_id: uuid.UUID,
    group_code: str,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.groups.manage")),
    db: Session = Depends(get_db),
) -> GroupRemoveResponse:
    member = members_service.get_member_or_404(db, member_id)
    members_service.remove_group(
        db, member=member, group_code=group_code, actor=current, request=request
    )
    return GroupRemoveResponse(member_id=member.id, group_code=group_code, removed=True)

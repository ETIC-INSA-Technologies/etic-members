"""Members management endpoints (cahier §12, §13.5, §13.6)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.core.errors import AppError
from app.models import Member
from app.models.member import MEMBER_ACCOUNT_TYPES
from app.schemas.member import (
    GroupAssignRequest,
    GroupAssignResponse,
    GroupRemoveResponse,
    MandateBrief,
    MemberCreate,
    MemberDetail,
    MemberDisableResponse,
    MemberUpdate,
)
from app.services import members as members_service
from app.services import rbac

router = APIRouter(prefix="/members", tags=["members"])


def _to_detail(db: Session, member: Member) -> MemberDetail:
    groups = sorted(g.code for g in member.groups)
    mandates = [
        MandateBrief(role=m.role, pole=m.pole, school_year=m.school_year)
        for m in sorted(member.mandates, key=lambda m: m.school_year)
    ]
    permissions = sorted(rbac.effective_permissions(db, member.id))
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
        groups=groups,
        mandates=mandates,
        permissions=permissions,
    )


@router.get("")
def list_members(
    status: str | None = Query(None, description="Filtrer par statut"),
    group: str | None = Query(None, description="Filtrer par code de groupe"),
    account_type: str | None = Query(
        None, description="Filtrer par type de compte (person | functional)"
    ),
    search: str | None = Query(None, description="Recherche nom, prénom ou e-mail"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    current: Member = Depends(require_permission("members.read")),
    db: Session = Depends(get_db),
) -> dict:
    if account_type is not None and account_type not in MEMBER_ACCOUNT_TYPES:
        raise AppError(
            "validation_error",
            f"Type de compte invalide. Valeurs autorisées: {', '.join(MEMBER_ACCOUNT_TYPES)}.",
            422,
            {"field": "account_type"},
        )
    items, total = members_service.list_members(
        db,
        status=status,
        group=group,
        account_type=account_type,
        search=search,
        limit=limit,
        offset=offset,
    )
    return {
        "items": [
            {
                "id": m.id,
                "email": m.email,
                "first_name": m.first_name,
                "last_name": m.last_name,
                "role": m.role,
                "status": m.status,
                "account_type": m.account_type,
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
    current: Member = Depends(require_permission("members.read")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.get_member_detail(db, member_id)
    return _to_detail(db, member)


@router.post("", response_model=MemberDetail, status_code=201)
def create_member(
    body: MemberCreate,
    request: Request,
    current: Member = Depends(require_permission("members.create")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.create_member(db, data=body, actor=current, request=request)
    return _to_detail(db, member)


@router.patch("/{member_id}", response_model=MemberDetail)
def update_member(
    member_id: uuid.UUID,
    body: MemberUpdate,
    request: Request,
    current: Member = Depends(require_permission("members.update")),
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
    current: Member = Depends(require_permission("members.delete")),
    db: Session = Depends(get_db),
) -> MemberDisableResponse:
    member = members_service.get_member_or_404(db, member_id)
    member = members_service.delete_member(db, member=member, actor=current, request=request)
    return MemberDisableResponse(id=member.id, status=member.status, disabled_at=member.disabled_at)


@router.post("/{member_id}/disable", response_model=MemberDisableResponse)
def disable_member(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(require_permission("members.disable")),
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
    current: Member = Depends(require_permission("groups.manage")),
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
    current: Member = Depends(require_permission("groups.manage")),
    db: Session = Depends(get_db),
) -> GroupRemoveResponse:
    member = members_service.get_member_or_404(db, member_id)
    members_service.remove_group(
        db, member=member, group_code=group_code, actor=current, request=request
    )
    return GroupRemoveResponse(member_id=member.id, group_code=group_code, removed=True)

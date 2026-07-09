"""Connected-member endpoints (cahier §11.3)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.auth.deps import get_current_member
from app.core.constants import WILDCARD_PERMISSION
from app.core.db import get_db
from app.models import Member
from app.schemas.me import (
    GroupBrief,
    MeGroupsResponse,
    MePermissionsResponse,
    MeResponse,
)
from app.services import rbac

router = APIRouter(prefix="/me", tags=["me"])


@router.get("", response_model=MeResponse)
def get_me(
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> MeResponse:
    effective = rbac.effective_permissions(db, current.id)
    permissions = sorted(effective)
    groups = sorted(g.code for g in current.groups)
    return MeResponse(
        member_id=current.id,
        google_sub=current.google_sub,
        email=current.email,
        first_name=current.first_name,
        last_name=current.last_name,
        role=current.role,
        account_type=current.account_type,
        status=current.status,
        groups=groups,
        permissions=permissions,
        is_superadmin=WILDCARD_PERMISSION in effective,
    )


@router.get("/groups", response_model=MeGroupsResponse)
def get_my_groups(
    current: Member = Depends(get_current_member),
) -> MeGroupsResponse:
    groups = [
        GroupBrief(id=g.id, code=g.code, name=g.name)
        for g in sorted(current.groups, key=lambda g: g.code)
    ]
    return MeGroupsResponse(member_id=current.id, groups=groups)


@router.get("/permissions", response_model=MePermissionsResponse)
def get_my_permissions(
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> MePermissionsResponse:
    permissions = sorted(rbac.effective_permissions(db, current.id))
    return MePermissionsResponse(member_id=current.id, permissions=permissions)

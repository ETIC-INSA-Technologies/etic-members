"""Connected-member endpoints (cahier §11.3)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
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
    MeUpdate,
)
from app.services import members as members_service
from app.services import rbac

router = APIRouter(prefix="/me", tags=["me"])


def _me_response(db: Session, member: Member) -> MeResponse:
    effective = rbac.effective_permissions(db, member.id)
    return MeResponse(
        member_id=member.id,
        google_sub=member.google_sub,
        email=member.email,
        gender=member.gender,
        first_name=member.first_name,
        last_name=member.last_name,
        role=member.role,
        account_type=member.account_type,
        status=member.status,
        phone=member.phone,
        birth_date=member.birth_date,
        notes=member.notes,
        profile_picture_url=member.profile_picture_url,
        groups=sorted(g.code for g in member.groups),
        permissions=sorted(effective),
        is_superadmin=WILDCARD_PERMISSION in effective,
    )


# NOTE: reading /me is guarded by authentication only — deliberately NOT by
# ``eticmembers.profile.read``. A member must be able to discover their own permissions
# *before* any of them can be checked; gating this route would be circular, and a member
# with no group would be locked out of the app with no way to show a useful message.
@router.get("", response_model=MeResponse)
def get_me(
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> MeResponse:
    return _me_response(db, current)


@router.patch("", response_model=MeResponse)
def update_me(
    payload: MeUpdate,
    request: Request,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> MeResponse:
    """Edit one's own profile. Unlike ``GET /me``, *writing* needs an explicit permission:
    ``eticmembers.profile.update`` on oneself. Only the whitelisted self-editable fields are
    reachable here — admin fields stay behind ``eticmembers.members.manage``."""
    members_service.assert_profile_write_access(db, current, current)
    members_service.update_own_profile(db, member=current, data=payload, request=request)
    return _me_response(db, current)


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

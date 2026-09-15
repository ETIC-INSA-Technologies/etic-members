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
    MePreferences,
    MePreferencesUpdate,
    MeProfile,
    MeResponse,
    MeUpdate,
)
from app.services import members as members_service
from app.services import rbac

router = APIRouter(prefix="/me", tags=["me"])


def _me_response(db: Session, member: Member) -> MeResponse:
    effective = rbac.effective_permissions(db, member.id)
    # The personal block is served only to a member who may read their own profile. Omitting
    # it here — rather than hiding it in the UI — is what makes ``eticmembers.profile.read``
    # a real limit: without the permission the data is absent from the payload, so a direct
    # call to the API yields no more than the interface shows.
    profile = (
        MeProfile(
            gender=member.gender,
            first_name=member.first_name,
            last_name=member.last_name,
            role=member.role,
            phone=member.phone,
            birth_date=member.birth_date,
            notes=member.notes,
            profile_picture_url=member.profile_picture_url,
        )
        if members_service.can_read_profile(db, member, member)
        else None
    )
    return MeResponse(
        member_id=member.id,
        google_sub=member.google_sub,
        email=member.email,
        account_type=member.account_type,
        status=member.status,
        groups=sorted(g.code for g in member.groups),
        permissions=sorted(effective),
        is_superadmin=WILDCARD_PERMISSION in effective,
        preferences=MePreferences(theme=member.theme),
        profile=profile,
    )


# NOTE: the *route* is guarded by authentication only — deliberately NOT by
# ``eticmembers.profile.read``. A member must be able to discover their own permissions
# *before* any of them can be checked; gating the whole route would be circular, and a member
# with no group would be locked out of the app with no way to show a useful message.
# The personal data is a different matter: it lives in ``profile``, which ``_me_response``
# omits without ``profile.read``. So the route answers 200 to anyone authenticated, but only
# ever discloses identity + rights — never the profile itself.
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


@router.patch("/preferences", response_model=MeResponse)
def update_my_preferences(
    payload: MePreferencesUpdate,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> MeResponse:
    """Change one's interface preferences (theme). Authentication only, like ``GET /me``: a
    display choice grants nothing and exposes nothing, so gating it behind
    ``profile.update`` would only deny a dark theme to members without that right. Not
    audited either — the journal records changes to data, not to how a page is painted."""
    if payload.theme is not None:
        current.theme = payload.theme
        db.flush()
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

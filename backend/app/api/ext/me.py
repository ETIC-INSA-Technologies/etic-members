"""External connected-member endpoints: what a satellite may know about its user.

Authenticated by application credentials + the user's per-app Bearer token
(auth/ext_deps.py). The surface is deliberately smaller than the admin ``/me``: no
``google_sub``, no admin fields, and permissions filtered to the calling app's scope.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.ext_deps import get_ext_member
from app.core.db import get_db
from app.models import Application, Group, Member
from app.schemas.ext import (
    ExtGroupBrief,
    ExtMandateBrief,
    ExtMePermissionsResponse,
    ExtMeResponse,
    ExtPoleBrief,
    ExtPositionBrief,
)
from app.services import rbac
from app.services.mandates import current_mandate_year

router = APIRouter(prefix="/me", tags=["ext-me"])


def _mandate_brief(mandate) -> ExtMandateBrief:
    position = mandate.position
    return ExtMandateBrief(
        mandate_year=mandate.mandate_year,
        position=ExtPositionBrief(
            code=position.code,
            name=position.name,
            category=position.category,
            is_board=position.is_board,
        ),
        pole=ExtPoleBrief(code=position.pole.code, name=position.pole.name),
    )


@router.get("", response_model=ExtMeResponse)
def get_ext_me(
    db: Session = Depends(get_db),
    member_app: tuple[Member, Application] = Depends(get_ext_member),
) -> ExtMeResponse:
    member, app = member_app

    # Effective groups = direct + inherited from the current mandate's position, the same
    # set RBAC computes permissions from (not just member.groups, which is direct-only).
    group_ids = rbac.effective_group_ids(db, member.id)
    groups = (
        db.execute(select(Group).where(Group.id.in_(group_ids)).order_by(Group.code))
        .scalars()
        .all()
        if group_ids
        else []
    )

    mandates = [_mandate_brief(m) for m in sorted(member.mandates, key=lambda m: m.mandate_year)]
    current_year = current_mandate_year(db)
    current = next((m for m in mandates if m.mandate_year == current_year), None)

    permissions, is_superadmin = rbac.effective_permissions_for_app(db, member.id, app)
    return ExtMeResponse(
        member_id=member.id,
        email=member.email,
        display_name=member.display_label,
        first_name=member.first_name,
        last_name=member.last_name,
        profile_picture_url=member.profile_picture_url,
        status=member.status,
        groups=[ExtGroupBrief(code=g.code, name=g.name) for g in groups],
        current_mandate=current,
        mandates=mandates,
        permissions=sorted(permissions),
        is_superadmin=is_superadmin,
    )


@router.get("/permissions", response_model=ExtMePermissionsResponse)
def get_ext_me_permissions(
    db: Session = Depends(get_db),
    member_app: tuple[Member, Application] = Depends(get_ext_member),
) -> ExtMePermissionsResponse:
    """Lightweight variant for frequent permission re-checks."""
    member, app = member_app
    permissions, is_superadmin = rbac.effective_permissions_for_app(db, member.id, app)
    return ExtMePermissionsResponse(
        member_id=member.id, permissions=sorted(permissions), is_superadmin=is_superadmin
    )

"""External connected-member endpoints: what a satellite may know about its user.

Authenticated by application credentials + the user's per-app Bearer token
(auth/ext_deps.py). The surface is deliberately smaller than the admin ``/me``: no
``google_sub``, no admin fields, and permissions filtered to the calling app's scope.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.auth.ext_deps import get_ext_member, require_app_permission
from app.core.db import get_db
from app.models import Application, Group, Mandate, Member, Position
from app.schemas.ext import (
    ExtGroupBrief,
    ExtMandateBrief,
    ExtMeLinkRequest,
    ExtMePermissionsResponse,
    ExtMeResponse,
    ExtPoleBrief,
    ExtPositionBrief,
    ExtPreferences,
    ExtPreferencesUpdate,
)
from app.services import members as members_service
from app.services import rbac
from app.services.mandates import current_mandate_year_cached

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


def _me_response(db: Session, member: Member, app: Application) -> ExtMeResponse:
    # Effective groups = direct + inherited from the current mandate's position, the same
    # set RBAC computes permissions from (not just member.groups, which is direct-only).
    # Computed once and handed to the permission reader: this route lists the groups AND
    # the permissions, no reason to resolve the same set twice.
    group_ids = rbac.effective_group_ids(db, member.id)
    groups = (
        db.execute(select(Group).where(Group.id.in_(group_ids)).order_by(Group.code))
        .scalars()
        .all()
        if group_ids
        else []
    )

    # Mandates with their position and pole in one query — walking ``member.mandates``
    # lazily costs one query per mandate, plus one per position and per pole.
    mandate_rows = (
        db.execute(
            select(Mandate)
            .options(joinedload(Mandate.position).joinedload(Position.pole))
            .where(Mandate.member_id == member.id)
            .order_by(Mandate.mandate_year)
        )
        .scalars()
        .all()
    )
    mandates = [_mandate_brief(m) for m in mandate_rows]
    current_year = current_mandate_year_cached(db)
    current = next((m for m in mandates if m.mandate_year == current_year), None)

    permissions, is_superadmin = rbac.effective_permissions_for_app(
        db, member.id, app, group_ids=group_ids
    )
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
        preferences=ExtPreferences(theme=member.theme),
    )


@router.get("", response_model=ExtMeResponse)
def get_ext_me(
    db: Session = Depends(get_db),
    member_app: tuple[Member, Application] = Depends(get_ext_member),
) -> ExtMeResponse:
    member, app = member_app
    return _me_response(db, member, app)


@router.patch("", response_model=ExtMeResponse)
def link_ext_me(
    body: ExtMeLinkRequest,
    request: Request,
    db: Session = Depends(get_db),
    member_app: tuple[Member, Application] = Depends(get_ext_member),
    _scope: tuple[Application, set[str]] = Depends(
        require_app_permission(members_service.HUBSPOT_LINK_PERMISSION)
    ),
) -> ExtMeResponse:
    """Write the connected member's HubSpot user id — on their own record, once.

    Two conditions, not one or the other: the member's Bearer token (audience pinned to the
    calling application) proves WHO is written, the ``eticmembers.directory.link`` scope
    proves the application may relay a HubSpot identity. No route writes this field with
    application credentials alone — that would let a leaked secret reassign CRM identities
    across the whole directory.

    ``200`` written or already equal; ``409 hubspot_id_already_set`` (another value on this
    member: an admin decides); ``409 hubspot_id_taken`` (another member holds it); ``403``
    (no scope, or functional account); ``422`` (not a numeric HubSpot user id).
    """
    member, app = member_app
    members_service.link_hubspot_id(
        db, member=member, app=app, hubspot_id=body.hubspot_id, request=request
    )
    return _me_response(db, member, app)


@router.patch("/preferences", response_model=ExtPreferences)
def update_ext_me_preferences(
    body: ExtPreferencesUpdate,
    db: Session = Depends(get_db),
    member_app: tuple[Member, Application] = Depends(get_ext_member),
) -> ExtPreferences:
    """Change the connected member's interface preferences (theme), from any application.

    The member's Bearer token is enough, no scope: it proves who is written — their own
    account, never another. Policy and write path: ``members_service.update_preferences``.
    """
    member, _app = member_app
    members_service.update_preferences(db, member, theme=body.theme)
    return ExtPreferences(theme=member.theme)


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

"""External authorization endpoint: a member's rights, read with application credentials
alone (pure machine-to-machine, no user token).

Why this exists next to ``/me/permissions``: a satellite is not always serving a browser
it can attach a Bearer token to. A CRM card, a webhook or any request *relayed by a third
party* arrives signed but without cookie or user token, while the satellite does know
*who* the member is (it persisted the ``member_id`` at SSO linking). Re-using the app
token minted at linking is not an option — it expires in an hour (``APP_TOKEN_TTL_SECONDS``)
and there is no refresh, by design.

What keeps this acceptable is the scoping, not the caller's honesty: the ``eticmembers.authz.read``
scope must be attached to the application, and the returned codes are restricted to that
same application's perimeter (``rbac.effective_permissions_for_app``) — never the member's
rights elsewhere, never the wildcard.
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.auth.ext_deps import require_app_permission
from app.core.db import get_db
from app.core.errors import not_found
from app.models import Application, Member
from app.schemas.ext import ExtAuthzPermissionsResponse
from app.services import audit, rbac

router = APIRouter(prefix="/authz", tags=["ext-authz"])

AUTHZ_READ = "eticmembers.authz.read"


@router.get("/permissions", response_model=ExtAuthzPermissionsResponse)
def get_authz_permissions(
    request: Request,
    member_id: uuid.UUID = Query(..., description="Identifiant du membre visé."),
    db: Session = Depends(get_db),
    app_scopes: tuple[Application, set[str]] = Depends(require_app_permission(AUTHZ_READ)),
) -> ExtAuthzPermissionsResponse:
    """Permissions of ``member_id``, restricted to the calling application's perimeter.

    ``member_id`` is a query parameter rather than a path segment so the route can carry a
    rate-limit rule: the limiter indexes its rules by exact path (main.py), and a variable
    segment is not coverable — the gap already accepted for ``/directory/members/{id}``.
    Called on every card render, this route cannot afford that gap.

    A ``disabled`` member is a 200 with no permissions, not a 403 (see the schema).
    """
    app, _ = app_scopes

    member = db.get(Member, member_id)
    if member is None:
        raise not_found("Membre introuvable.")

    if member.status == "disabled":
        permissions: set[str] = set()
        is_superadmin = False
    else:
        permissions, is_superadmin = rbac.effective_permissions_for_app(db, member.id, app)

    record_authz_read(db, app=app, member_id=member.id, request=request)
    return ExtAuthzPermissionsResponse(
        member_id=member.id,
        status=member.status,
        permissions=sorted(permissions),
        is_superadmin=is_superadmin,
    )


def record_authz_read(
    db: Session,
    *,
    app: Application,
    member_id: uuid.UUID,
    request: Request | None,
) -> None:
    """One trace per (application, member) per day (``audit.record_throttled``).

    This route is called on every card render, so one row per HTTP call would drown the
    journal. The payload keeps the ``member_id`` deliberately — the alternative, an
    anonymous "this app read some rights" line, is cheap but answers nothing on the day
    someone asks *whose* rights a satellite looked up. Keeping it bounds the journal by the
    number of members, not by traffic, and the member id is already the thing the
    satellite sent us.
    """
    audit.record_throttled(
        db,
        throttle_key=("authz.read", app.id, member_id),
        actor_member_id=None,
        application_id=app.id,
        action="authz.read",
        resource_type="application",
        resource_id=app.id,
        new_value={"member_id": str(member_id)},
        request=request,
    )

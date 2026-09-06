"""External SSO endpoints: code redemption and token introspection.

Both are backend-to-backend calls authenticated by application credentials; the browser
never talks to these (no CORS entry needed — and none should ever be added: a satellite
calling this API from its frontend would be shipping its application secret to browsers).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.auth.ext_deps import require_application
from app.core.db import get_db
from app.models import Application
from app.schemas.ext import (
    ExtMemberBrief,
    SsoIntrospectRequest,
    SsoIntrospectResponse,
    SsoTokenRequest,
    SsoTokenResponse,
)
from app.services import sso as sso_service

router = APIRouter(prefix="/sso", tags=["ext-sso"])


@router.post("/token", response_model=SsoTokenResponse)
def redeem_code(
    body: SsoTokenRequest,
    request: Request,
    db: Session = Depends(get_db),
    app: Application = Depends(require_application),
) -> SsoTokenResponse:
    """Exchange a one-time authorization code for a per-application user token.

    Every code failure answers the same ``invalid_grant`` 400 (the audit log holds the
    real reason); a disabled member is a 403.
    """
    member, token, ttl = sso_service.exchange_code(
        db, app, code=body.code, redirect_uri=body.redirect_uri, request=request
    )
    return SsoTokenResponse(
        access_token=token,
        expires_in=ttl,
        member=ExtMemberBrief(
            id=member.id,
            email=member.email,
            display_name=member.display_label,
            first_name=member.first_name,
            last_name=member.last_name,
        ),
    )


@router.post("/introspect", response_model=SsoIntrospectResponse, response_model_exclude_none=True)
def introspect_token(
    body: SsoIntrospectRequest,
    request: Request,
    db: Session = Depends(get_db),
    app: Application = Depends(require_application),
) -> SsoIntrospectResponse:
    """Validate a user token and return fresh identity + app-scoped permissions.

    Always 200: ``{"active": false}`` covers every failure cause alike (expired, forged,
    other app's token, member disabled…) so the endpoint is not a validity oracle. This
    call is the revocation point — satellites should introspect on each request, caching
    at most 30-60 s.
    """
    return SsoIntrospectResponse(**sso_service.introspect(db, app, body.token, request=request))

"""External SSO endpoints: code redemption, refresh, revocation and token introspection.

Both are backend-to-backend calls authenticated by application credentials; the browser
never talks to these (no CORS entry needed — and none should ever be added: a satellite
calling this API from its frontend would be shipping its application secret to browsers).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.orm import Session

from app.auth.ext_deps import require_application
from app.core.db import get_db
from app.models import Application
from app.schemas.ext import (
    ExtMemberBrief,
    SsoIntrospectRequest,
    SsoIntrospectResponse,
    SsoRevokeRequest,
    SsoTokenRequest,
    SsoTokenResponse,
)
from app.services import sso as sso_service

router = APIRouter(prefix="/sso", tags=["ext-sso"])


def _token_response(issued: sso_service.IssuedTokens) -> SsoTokenResponse:
    member = issued.member
    return SsoTokenResponse(
        access_token=issued.access_token,
        expires_in=issued.expires_in,
        refresh_token=issued.refresh_token,
        refresh_expires_in=issued.refresh_expires_in,
        member=ExtMemberBrief(
            id=member.id,
            email=member.email,
            display_name=member.display_label,
            first_name=member.first_name,
            last_name=member.last_name,
        ),
    )


@router.post("/token", response_model=SsoTokenResponse)
def token(
    body: SsoTokenRequest,
    request: Request,
    db: Session = Depends(get_db),
    app: Application = Depends(require_application),
) -> SsoTokenResponse:
    """Token endpoint, two grants (RFC 6749 §4.1.3 and §6).

    ``authorization_code`` (the default when ``grant_type`` is absent — the original
    contract): exchange a one-time code for an access token plus a refresh token. Every
    code failure answers the same ``invalid_grant`` 400 (the audit log holds the real
    reason); a disabled member is a 403.

    ``refresh_token``: rotate the presented refresh token and mint a new access token, for
    as long as the family lives (``refresh_expires_in``). Every failure — unknown, expired,
    revoked, foreign, replayed, member disabled or logged out — is the same
    ``invalid_grant`` 400.
    """
    if body.grant_type == "refresh_token":
        issued = sso_service.refresh_tokens(
            db, app, refresh_token=body.refresh_token or "", request=request
        )
    else:
        issued = sso_service.exchange_code(
            db, app, code=body.code or "", redirect_uri=body.redirect_uri or "", request=request
        )
    return _token_response(issued)


@router.post("/revoke", status_code=status.HTTP_200_OK)
def revoke(
    body: SsoRevokeRequest,
    request: Request,
    db: Session = Depends(get_db),
    app: Application = Depends(require_application),
) -> Response:
    """Revoke a refresh token and its whole family (RFC 7009) — what a satellite calls at
    logout. Always ``200`` whatever the token's state (unknown, foreign, already revoked):
    the endpoint is not a validity oracle.
    """
    sso_service.revoke_refresh_token(db, app, token=body.token, request=request)
    return Response(status_code=status.HTTP_200_OK)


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

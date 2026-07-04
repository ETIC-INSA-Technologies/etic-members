"""Authorization check endpoint (cahier §11.4)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.auth.deps import get_current_member
from app.core.db import get_db
from app.models import Member
from app.schemas.me import AuthzCheckRequest, AuthzCheckResponse
from app.services import rbac

router = APIRouter(prefix="/authz", tags=["authz"])


@router.post("/check", response_model=AuthzCheckResponse)
def check_permission(
    body: AuthzCheckRequest,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> AuthzCheckResponse:
    """Return whether the connected member holds ``permission``. Authenticated only."""
    allowed = rbac.has_permission(db, current.id, body.permission)
    return AuthzCheckResponse(allowed=allowed, permission=body.permission)

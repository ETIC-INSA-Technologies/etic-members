"""ETIC's current mandate (``GET /api/ext/v1/mandates/current``, pure machine-to-machine).

The mandate year and its bounds, as ETIC Members computes them from the ``mandate_changeover``
setting — so a satellite (ETIC Browser's "X % du mandat écoulé") never hard-codes the
changeover day. No personal data: the ``eticmembers.directory.read`` scope gates it like the
other organisation-wide reads (``/directory/reference``), no scope of its own.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.auth.ext_deps import require_app_permission
from app.core.db import get_db
from app.models import Application
from app.schemas.ext import ExtCurrentMandateResponse
from app.services import directory, mandates

router = APIRouter(prefix="/mandates", tags=["ext-mandates"])


@router.get("/current", response_model=ExtCurrentMandateResponse)
def get_current_mandate(
    request: Request,
    db: Session = Depends(get_db),
    app_scopes: tuple[Application, set[str]] = Depends(
        require_app_permission(directory.DIRECTORY_READ)
    ),
) -> ExtCurrentMandateResponse:
    """The mandate containing today's date (server civil date, Paris time in production):
    ``mandate_year`` and its first and last days, both inclusive."""
    app, _ = app_scopes
    mandate_year, start, end = mandates.current_mandate_period(db)
    directory.record_directory_read(
        db, app=app, endpoint="mandates_current", fields=(), request=request
    )
    return ExtCurrentMandateResponse(mandate_year=mandate_year, start=start, end=end)

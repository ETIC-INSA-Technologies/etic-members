"""Application-settings router (``/settings``).

The whole page is gated on ``eticmembers.settings.manage`` (both read and write): it
is a management surface, so a viewer without write rights has nothing to do here. The
stored values (backup retention counts, backup CRON cadences, mandate-year boundary)
persist across restarts and fall back to the ``.env`` defaults when unset (see
``services/app_settings``).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Member
from app.schemas.settings import SettingsOut, SettingsUpdate
from app.services import app_settings as settings_service

router = APIRouter(prefix="/settings", tags=["settings"])


def _out(db: Session) -> SettingsOut:
    return SettingsOut(**settings_service.get_all(db), defaults=settings_service.get_defaults())


@router.get("", response_model=SettingsOut)
def get_settings(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.settings.manage")),
) -> SettingsOut:
    return _out(db)


@router.patch("", response_model=SettingsOut)
def update_settings(
    payload: SettingsUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.settings.manage")),
) -> SettingsOut:
    changes = payload.model_dump(exclude_unset=True)
    settings_service.update(
        db, changes=changes, actor_member_id=current.id, request=request
    )
    return _out(db)

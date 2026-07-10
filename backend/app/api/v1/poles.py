"""Poles router (cahier §17.1). Poles are business/organisational entities distinct
from permission groups, without direct impact on permission computation."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Member
from app.schemas.common import OkResponse
from app.schemas.pole import PoleCreate, PoleListResponse, PoleOut, PoleUpdate
from app.services import poles as poles_service

router = APIRouter(prefix="/poles", tags=["poles"])


@router.get("", response_model=PoleListResponse)
def list_poles(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.read")),
) -> PoleListResponse:
    items = poles_service.list_poles(db)
    return PoleListResponse(items=[PoleOut.model_validate(p) for p in items])


@router.post("", response_model=PoleOut, status_code=status.HTTP_201_CREATED)
def create_pole(
    payload: PoleCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.manage")),
) -> PoleOut:
    pole = poles_service.create_pole(
        db,
        code=payload.code,
        name=payload.name,
        description=payload.description,
        actor_member_id=current.id,
        request=request,
    )
    return PoleOut.model_validate(pole)


@router.patch("/{code}", response_model=PoleOut)
def update_pole(
    code: str,
    payload: PoleUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.manage")),
) -> PoleOut:
    pole = poles_service.update_pole(
        db,
        code=code,
        name=payload.name,
        description=payload.description,
        actor_member_id=current.id,
        request=request,
    )
    return PoleOut.model_validate(pole)


@router.delete("/{code}", response_model=OkResponse)
def delete_pole(
    code: str,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.manage")),
) -> OkResponse:
    """Refused with 409 while any position still belongs to the pole (``positions.pole_id``
    is ON DELETE RESTRICT): move or delete those positions first."""
    poles_service.delete_pole(db, code=code, actor_member_id=current.id, request=request)
    return OkResponse()

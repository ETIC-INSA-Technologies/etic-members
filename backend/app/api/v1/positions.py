"""Positions ("postes") router (cahier §17). Official association functions, managed on the
"Pôles et postes" page. A position belongs to a pole and carries a controlled category, a
derived board flag and a set of mandatory permission groups granted to its current holder."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Member, Position
from app.schemas.common import OkResponse
from app.schemas.position import (
    PositionCreate,
    PositionListResponse,
    PositionOut,
    PositionUpdate,
)
from app.services import positions as positions_service

router = APIRouter(prefix="/positions", tags=["positions"])


def _to_out(position: Position) -> PositionOut:
    return PositionOut(
        id=position.id,
        code=position.code,
        name=position.name,
        description=position.description,
        category=position.category,
        pole=position.pole.code,
        is_board=position.is_board,
        is_critical=position.is_critical,
        groups=sorted(g.code for g in position.groups),
        created_at=position.created_at,
        updated_at=position.updated_at,
    )


@router.get("", response_model=PositionListResponse)
def list_positions(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.read")),
) -> PositionListResponse:
    items = positions_service.list_positions(db)
    return PositionListResponse(items=[_to_out(p) for p in items])


@router.post("", response_model=PositionOut, status_code=status.HTTP_201_CREATED)
def create_position(
    payload: PositionCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.manage")),
) -> PositionOut:
    position = positions_service.create_position(
        db,
        code=payload.code,
        name=payload.name,
        description=payload.description,
        category=payload.category,
        pole_code=payload.pole,
        group_codes=payload.groups,
        actor=current,
        request=request,
    )
    return _to_out(position)


@router.patch("/{code}", response_model=PositionOut)
def update_position(
    code: str,
    payload: PositionUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.manage")),
) -> PositionOut:
    position = positions_service.update_position(
        db,
        code=code,
        name=payload.name,
        description=payload.description,
        category=payload.category,
        pole_code=payload.pole,
        group_codes=payload.groups,
        actor=current,
        request=request,
    )
    return _to_out(position)


@router.delete("/{code}", response_model=OkResponse)
def delete_position(
    code: str,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.organization.manage")),
) -> OkResponse:
    positions_service.delete_position(db, code=code, actor=current, request=request)
    return OkResponse()

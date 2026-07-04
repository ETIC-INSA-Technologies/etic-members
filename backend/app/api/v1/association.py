"""Association router — mandates, current president, current board (cahier §15)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Member
from app.schemas.association import (
    BoardMemberItem,
    CurrentBoardResponse,
    CurrentPresidentMandate,
    CurrentPresidentResponse,
    MandateCreate,
    MandateOut,
)
from app.services import mandates as mandates_service

router = APIRouter(prefix="/association", tags=["association"])


@router.get("/current-president", response_model=CurrentPresidentResponse)
def get_current_president(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("president.read")),
) -> CurrentPresidentResponse:
    member, mandate = mandates_service.get_current_president(db)
    return CurrentPresidentResponse(
        id=member.id,
        first_name=member.first_name,
        last_name=member.last_name,
        email=member.email,
        mandate=CurrentPresidentMandate(
            type="president",
            role=mandate.role,
            pole=mandate.pole,
            school_year=mandate.school_year,
        ),
    )


@router.get("/current-board", response_model=CurrentBoardResponse)
def get_current_board(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("board.read")),
) -> CurrentBoardResponse:
    entries = mandates_service.get_current_board(db)
    return CurrentBoardResponse(
        items=[
            BoardMemberItem(
                id=member.id,
                first_name=member.first_name,
                last_name=member.last_name,
                email=member.email,
                role=mandate.role,
                pole=mandate.pole,
                school_year=mandate.school_year,
            )
            for member, mandate in entries
        ]
    )


@router.post("/mandates", response_model=MandateOut, status_code=status.HTTP_201_CREATED)
def create_mandate(
    payload: MandateCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("board.manage")),
) -> MandateOut:
    mandate = mandates_service.create_mandate(
        db,
        actor_member_id=current.id,
        member_id=payload.member_id,
        type_=payload.type,
        title=payload.title,
        pole_code=payload.pole,
        school_year=payload.school_year,
        request=request,
    )
    return MandateOut.model_validate(mandate)

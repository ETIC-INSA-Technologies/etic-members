"""Mandate router — mandates, current officers, current board (cahier §15)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Mandate, Member
from app.schemas.mandate import (
    BoardMemberItem,
    CurrentBoardResponse,
    CurrentOfficersResponse,
    CurrentPresidentMandate,
    CurrentPresidentResponse,
    MandateCreate,
    MandateListItem,
    MandateListResponse,
    MandateOut,
    MandateUpdate,
    MandateYearsResponse,
    OfficerItem,
)
from app.services import mandates as mandates_service

router = APIRouter(prefix="/mandate", tags=["mandate"])


def _officer_item(member: Member, mandate: Mandate) -> OfficerItem:
    return OfficerItem(
        id=member.id,
        member_id=member.id,
        first_name=member.first_name,
        last_name=member.last_name,
        email=member.email,
        position_id=mandate.position_id,
        position=mandate.position.name,
        category=mandate.position.category,
        is_board=mandate.position.is_board,
        pole=mandate.pole,
        mandate_year=mandate.mandate_year,
    )


@router.get("/current-officers", response_model=CurrentOfficersResponse)
def get_current_officers(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.board.read")),
) -> CurrentOfficersResponse:
    year, officers = mandates_service.get_current_officers(db)
    return CurrentOfficersResponse(
        mandate_year=year,
        president=_officer_item(*officers["president"]) if "president" in officers else None,
        treasurer=_officer_item(*officers["treasurer"]) if "treasurer" in officers else None,
        secretary_general=(
            _officer_item(*officers["secretary_general"])
            if "secretary_general" in officers
            else None
        ),
    )


@router.get("/mandate-years", response_model=MandateYearsResponse)
def list_mandate_years(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.board.read")),
) -> MandateYearsResponse:
    return MandateYearsResponse(
        items=mandates_service.list_mandate_years(db),
        current=mandates_service.current_mandate_year(db),
        selectable=mandates_service.selectable_mandate_years(db),
    )


@router.get("/mandates", response_model=MandateListResponse)
def list_mandates(
    mandate_year: str | None = Query(None),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.board.read")),
) -> MandateListResponse:
    entries = mandates_service.list_mandates(db, mandate_year)
    return MandateListResponse(
        items=[
            MandateListItem(
                id=mandate.id,
                member_id=member.id,
                first_name=member.first_name,
                last_name=member.last_name,
                email=member.email,
                position_id=mandate.position_id,
                position=mandate.position.name,
                category=mandate.position.category,
                is_board=mandate.position.is_board,
                pole=mandate.pole,
                mandate_year=mandate.mandate_year,
            )
            for member, mandate in entries
        ]
    )


@router.get("/current-president", response_model=CurrentPresidentResponse)
def get_current_president(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.president.read")),
) -> CurrentPresidentResponse:
    member, mandate = mandates_service.get_current_president(db)
    return CurrentPresidentResponse(
        id=member.id,
        first_name=member.first_name,
        last_name=member.last_name,
        email=member.email,
        mandate=CurrentPresidentMandate(
            position=mandate.position.name,
            category=mandate.position.category,
            pole=mandate.pole,
            mandate_year=mandate.mandate_year,
        ),
    )


@router.get("/current-board", response_model=CurrentBoardResponse)
def get_current_board(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.board.read")),
) -> CurrentBoardResponse:
    entries = mandates_service.get_current_board(db)
    return CurrentBoardResponse(
        items=[
            BoardMemberItem(
                id=member.id,
                first_name=member.first_name,
                last_name=member.last_name,
                email=member.email,
                position_id=mandate.position_id,
                position=mandate.position.name,
                category=mandate.position.category,
                is_board=mandate.position.is_board,
                pole=mandate.pole,
                mandate_year=mandate.mandate_year,
            )
            for member, mandate in entries
        ]
    )


@router.post("/mandates", response_model=MandateOut, status_code=status.HTTP_201_CREATED)
def create_mandate(
    payload: MandateCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.board.manage")),
) -> MandateOut:
    mandate = mandates_service.create_mandate(
        db,
        actor_member_id=current.id,
        member_id=payload.member_id,
        position_id=payload.position_id,
        pole_code=payload.pole,
        mandate_year=payload.mandate_year,
        request=request,
    )
    return MandateOut.model_validate(mandate)


@router.patch("/mandates/{mandate_id}", response_model=MandateOut)
def update_mandate(
    mandate_id: uuid.UUID,
    payload: MandateUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.board.manage")),
) -> MandateOut:
    mandate = mandates_service.update_mandate(
        db,
        actor_member_id=current.id,
        mandate_id=mandate_id,
        position_id=payload.position_id,
        pole_code=payload.pole,
        mandate_year=payload.mandate_year,
        request=request,
    )
    return MandateOut.model_validate(mandate)


@router.delete("/mandates/{mandate_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_mandate(
    mandate_id: uuid.UUID,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.board.manage")),
) -> None:
    mandates_service.delete_mandate(
        db, actor_member_id=current.id, mandate_id=mandate_id, request=request
    )

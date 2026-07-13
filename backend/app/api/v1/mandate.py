"""Mandate router — mandates, current officers, current board (cahier §15),
and the annual handover utility (``/mandate/handover/*``)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import HandoverDraft, Mandate, Member
from app.schemas.handover import (
    ExistingFutureMandate,
    HandoverCommitResponse,
    HandoverContextResponse,
    HandoverCounts,
    HandoverDraftOut,
    HandoverDraftPut,
    HandoverDraftResponse,
    HandoverPlanItemOut,
    HandoverPlanRequest,
    HandoverPreviewResponse,
    HandoverRow,
    PendingStatusChangeOut,
)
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
from app.services import drafts
from app.services import handover as handover_service
from app.services import mandates as mandates_service

router = APIRouter(prefix="/mandate", tags=["mandate"])

# The handover utility creates mandates AND schedules member status changes, so every
# one of its endpoints requires both domain permissions (org + members).
_HANDOVER_GUARDS = [Depends(require_permission("eticmembers.members.manage"))]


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
    current: Member = Depends(require_permission("eticmembers.org.read")),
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
    current: Member = Depends(require_permission("eticmembers.org.read")),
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
    current: Member = Depends(require_permission("eticmembers.org.read")),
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
    current: Member = Depends(require_permission("eticmembers.org.read")),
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
    current: Member = Depends(require_permission("eticmembers.org.read")),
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
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> MandateOut:
    mandate = mandates_service.create_mandate(
        db,
        actor_member_id=current.id,
        member_id=payload.member_id,
        position_id=payload.position_id,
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
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> MandateOut:
    mandate = mandates_service.update_mandate(
        db,
        actor_member_id=current.id,
        mandate_id=mandate_id,
        position_id=payload.position_id,
        mandate_year=payload.mandate_year,
        request=request,
    )
    return MandateOut.model_validate(mandate)


@router.delete("/mandates/{mandate_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_mandate(
    mandate_id: uuid.UUID,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> None:
    mandates_service.delete_mandate(
        db, actor_member_id=current.id, mandate_id=mandate_id, request=request
    )


# --- Annual handover utility ---------------------------------------------------------


@router.get(
    "/handover/context", response_model=HandoverContextResponse, dependencies=_HANDOVER_GUARDS
)
def get_handover_context(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> HandoverContextResponse:
    current_year, next_year = handover_service.target_years(db)
    return HandoverContextResponse(
        current_year=current_year,
        next_year=next_year,
        apply_on=handover_service.status_apply_date(db, next_year),
        rows=[
            HandoverRow(
                mandate_id=mandate.id,
                member_id=member.id,
                first_name=member.first_name,
                last_name=member.last_name,
                email=member.email,
                member_status=member.status,
                position_id=mandate.position_id,
                position=mandate.position.name,
                category=mandate.position.category,
                is_board=mandate.position.is_board,
                pole=mandate.pole,
            )
            for member, mandate in mandates_service.list_mandates(db, current_year)
        ],
        existing_next=[
            ExistingFutureMandate(
                mandate_id=mandate.id,
                member_id=member.id,
                position_id=mandate.position_id,
                position=mandate.position.name,
                pole=mandate.pole,
            )
            for member, mandate in mandates_service.list_mandates(db, next_year)
        ],
        board_member_ids=handover_service.board_member_ids(db),
        pending_status_changes=[
            PendingStatusChangeOut(
                member_id=row.member_id, target_status=row.target_status, apply_on=row.apply_on
            )
            for row in handover_service.pending_status_changes(db)
        ],
    )


def _draft_out(db: Session, draft) -> HandoverDraftOut:
    # The draft is shared: reopening the utility, an admin has to be told whose work they are
    # about to resume — or overwrite. The id alone would say nothing, so the name comes along.
    author = db.get(Member, draft.updated_by) if draft.updated_by is not None else None
    return HandoverDraftOut(
        target_year=draft.target_year,
        payload=draft.payload,
        completed_at=draft.completed_at,
        updated_at=draft.updated_at,
        updated_by=draft.updated_by,
        updated_by_label=author.display_label if author is not None else None,
        # What the next PUT must carry back: the draft is autosaved by every admin who has the
        # utility open, so a save is only accepted on top of the version it was based on.
        version=draft.version,
    )


@router.get("/handover/draft", response_model=HandoverDraftResponse, dependencies=_HANDOVER_GUARDS)
def get_handover_draft(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> HandoverDraftResponse:
    draft = handover_service.get_draft(db)
    return HandoverDraftResponse(draft=_draft_out(db, draft) if draft is not None else None)


@router.put("/handover/draft", response_model=HandoverDraftResponse, dependencies=_HANDOVER_GUARDS)
def put_handover_draft(
    payload: HandoverDraftPut,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> HandoverDraftResponse:
    """Autosave the in-progress passation, on top of the version the client read.

    Refused with ``draft_conflict`` (409) if another admin saved in the meantime, and with
    ``draft_completed`` (409) on an already-committed draft. The rules are the shared ones
    (:mod:`app.services.drafts`), which the save goes straight through: they must not be
    restated, and the version has to reach them.
    """
    draft = drafts.save_single(
        db,
        HandoverDraft,
        actor_member_id=current.id,
        payload=payload.payload,
        expected_version=payload.version,
        fields={"target_year": mandates_service.validate_mandate_year(payload.target_year)},
    )
    return HandoverDraftResponse(draft=_draft_out(db, draft))


@router.delete(
    "/handover/draft", status_code=status.HTTP_204_NO_CONTENT, dependencies=_HANDOVER_GUARDS
)
def delete_handover_draft(
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> None:
    handover_service.delete_draft(db, actor_member_id=current.id, request=request)


def _plan_response(plan) -> HandoverPreviewResponse:
    items = [
        HandoverPlanItemOut(
            member_id=item.member.id,
            member_label=item.member.display_label,
            email=item.member.email,
            kind=item.kind,
            action=item.action,
            position_id=item.position.id if item.position is not None else None,
            position=item.position.name if item.position is not None else None,
            pole=item.position.pole.code if item.position is not None else None,
            current_position=(
                item.current_mandate.position.name if item.current_mandate is not None else None
            ),
            status_from=item.member.status,
            status_to=item.planned_status,
            status_scheduled=item.planned_status != item.member.status,
            errors=item.errors,
        )
        for item in plan.items
    ]
    counts = HandoverCounts(
        total=len(items),
        kept=sum(1 for i in items if i.kind == "keep"),
        changed=sum(1 for i in items if i.kind == "change"),
        departures=sum(1 for i in items if i.kind == "leave"),
        additions=sum(1 for i in items if i.kind == "new"),
        to_disable=sum(1 for i in items if i.status_scheduled and i.status_to == "disabled"),
        to_alumni=sum(1 for i in items if i.status_scheduled and i.status_to == "alumni"),
        invalid=sum(1 for i in items if i.errors),
    )
    return HandoverPreviewResponse(
        target_year=plan.target_year,
        apply_on=plan.apply_on,
        items=items,
        counts=counts,
        errors=plan.errors,
        can_commit=plan.can_commit,
    )


@router.post(
    "/handover/preview", response_model=HandoverPreviewResponse, dependencies=_HANDOVER_GUARDS
)
def preview_handover(
    payload: HandoverPlanRequest,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> HandoverPreviewResponse:
    return _plan_response(handover_service.preview(db, payload))


@router.post(
    "/handover/commit", response_model=HandoverCommitResponse, dependencies=_HANDOVER_GUARDS
)
def commit_handover(
    payload: HandoverPlanRequest,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> HandoverCommitResponse:
    summary = handover_service.commit(
        db, actor_member_id=current.id, payload=payload, request=request
    )
    return HandoverCommitResponse(**summary)  # type: ignore[arg-type]

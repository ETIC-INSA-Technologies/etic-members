"""Members management endpoints (cahier §12, §13.5, §13.6)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.constants import WILDCARD_PERMISSION
from app.core.db import get_db
from app.core.errors import AppError
from app.models import Member
from app.schemas.common import Paginated
from app.schemas.member import (
    GroupAssignRequest,
    GroupAssignResponse,
    GroupRemoveResponse,
    InheritedGroupBrief,
    MandateBrief,
    MemberBulkDeleteIn,
    MemberBulkDeleteOut,
    MemberBulkStatusIn,
    MemberBulkStatusOut,
    MemberCreate,
    MemberDeleteMatchingIn,
    MemberDetail,
    MemberDisableResponse,
    MemberListItem,
    MemberListQuery,
    MemberMatchingPreview,
    MemberMatchingPreviewIn,
    MemberStatusMatchingIn,
    MemberUpdate,
    ScheduledStatusOut,
)
from app.schemas.member_import import (
    ExistingMemberBrief,
    FieldConflict,
    MemberImportCommitRequest,
    MemberImportCommitResponse,
    MemberImportCounts,
    MemberImportDraftOut,
    MemberImportDraftPut,
    MemberImportDraftResponse,
    MemberImportPlanRequest,
    MemberImportPreviewResponse,
    MemberImportRowOut,
    MemberImportSchemaResponse,
)
from app.services import handover as handover_service
from app.services import member_import as member_import_service
from app.services import members as members_service
from app.services import rbac
from app.services.mandates import current_mandate_year, current_positions_by_member

router = APIRouter(prefix="/members", tags=["members"])


def _inherited_groups(db: Session, member: Member) -> list[InheritedGroupBrief]:
    """Groups the member inherits from the position(s) held on the *current* mandate.

    De-duplicated by group code (a group imposed by several current positions appears once,
    attributed to the first). Empty for functional accounts and members without a current
    mandate."""
    current = current_mandate_year(db)
    seen: dict[str, InheritedGroupBrief] = {}
    for mandate in member.mandates:
        if mandate.mandate_year != current:
            continue
        position = mandate.position
        for group in position.groups:
            if group.code not in seen:
                seen[group.code] = InheritedGroupBrief(
                    code=group.code,
                    name=group.name,
                    position_code=position.code,
                    position_name=position.name,
                )
    return sorted(seen.values(), key=lambda g: g.code)


def _to_detail(db: Session, member: Member) -> MemberDetail:
    groups = sorted(g.code for g in member.groups)
    inherited_groups = _inherited_groups(db, member)
    mandates = [
        MandateBrief(
            id=m.id,
            position_id=m.position_id,
            position=m.position.name,
            category=m.position.category,
            is_board=m.position.is_board,
            pole=m.pole,
            mandate_year=m.mandate_year,
        )
        for m in sorted(member.mandates, key=lambda m: m.mandate_year)
    ]
    effective = rbac.effective_permissions(db, member.id)
    permissions = sorted(effective)
    scheduled = handover_service.scheduled_status_of(db, member.id)
    return MemberDetail(
        id=member.id,
        google_sub=member.google_sub,
        email=member.email,
        email_verified=member.email_verified,
        gender=member.gender,
        first_name=member.first_name,
        last_name=member.last_name,
        phone=member.phone,
        birth_date=member.birth_date,
        role=member.role,
        status=member.status,
        account_type=member.account_type,
        hubspot_id=member.hubspot_id,
        slack_id=member.slack_id,
        notes=member.notes,
        profile_picture_url=member.profile_picture_url,
        membership_form_url=member.membership_form_url,
        groups=groups,
        group_names={g.code: g.name for g in member.groups},
        inherited_groups=inherited_groups,
        mandates=mandates,
        permissions=permissions,
        created_at=member.created_at,
        last_login_at=member.last_login_at,
        is_superadmin=WILDCARD_PERMISSION in effective,
        # A row whose status the member already has announces nothing (the sweep will only
        # consume it): not shown.
        scheduled_status=(
            ScheduledStatusOut(target_status=scheduled.target_status, apply_on=scheduled.apply_on)
            if scheduled is not None and scheduled.target_status != member.status
            else None
        ),
    )


@router.get("", response_model=Paginated[MemberListItem])
def list_members(
    query: Annotated[MemberListQuery, Query()],
    current: Member = Depends(require_permission("eticmembers.members.read")),
    db: Session = Depends(get_db),
) -> Paginated[MemberListItem]:
    sort_by, sort_dir = query.sort_by, query.sort_dir
    if sort_by not in members_service.SORT_KEYS:
        raise AppError(
            "validation_error",
            f"Tri invalide. Valeurs autorisées: {', '.join(members_service.SORT_KEYS)}.",
            422,
            {"field": "sort_by"},
        )
    if sort_dir not in ("asc", "desc"):
        raise AppError(
            "validation_error",
            "Sens de tri invalide. Valeurs autorisées: asc, desc.",
            422,
            {"field": "sort_dir"},
        )
    items, total = members_service.list_members(
        db,
        filters=query,
        sort_by=sort_by,
        sort_dir=sort_dir,
        limit=query.limit,
        offset=query.offset,
    )
    member_ids = [m.id for m in items]
    superadmin_ids = rbac.superadmin_member_ids(db, member_ids)
    protected_ids = rbac.protected_member_ids(db, member_ids)
    positions_by_member = current_positions_by_member(db, member_ids)
    # ``is_superadmin``, ``is_protected`` and ``current_positions`` are computed, not ORM
    # attributes, each for the whole page at once: validate the ORM row, then overlay them.
    items_out = [
        MemberListItem.model_validate(m).model_copy(
            update={
                "is_superadmin": m.id in superadmin_ids,
                "is_protected": m.id in protected_ids,
                "current_positions": positions_by_member.get(m.id, []),
            }
        )
        for m in items
    ]
    return Paginated[MemberListItem](
        items=items_out, total=total, limit=query.limit, offset=query.offset
    )


@router.get("/{member_id}", response_model=MemberDetail)
def get_member(
    member_id: uuid.UUID,
    current: Member = Depends(require_permission("eticmembers.members.read")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.get_member_detail(db, member_id)
    return _to_detail(db, member)


@router.post("", response_model=MemberDetail, status_code=201)
def create_member(
    body: MemberCreate,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.create_member(db, data=body, actor=current, request=request)
    return _to_detail(db, member)


@router.patch("/{member_id}", response_model=MemberDetail)
def update_member(
    member_id: uuid.UUID,
    body: MemberUpdate,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberDetail:
    member = members_service.get_member_or_404(db, member_id)
    member = members_service.update_member(
        db, member=member, data=body, actor=current, request=request
    )
    return _to_detail(db, member)


@router.delete("/{member_id}", status_code=204)
def delete_member(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> None:
    member = members_service.get_member_or_404(db, member_id)
    members_service.delete_member(db, member=member, actor=current, request=request)


@router.delete("/{member_id}/scheduled-status", status_code=204)
def cancel_scheduled_status(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> None:
    """Annule le changement de statut que la passation a programmé pour ce membre."""
    member = members_service.get_member_or_404(db, member_id)
    handover_service.cancel_scheduled_status(db, member=member, actor=current, request=request)


@router.post("/delete", response_model=MemberBulkDeleteOut)
def bulk_delete_members(
    payload: MemberBulkDeleteIn,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberBulkDeleteOut:
    """Permanently delete several members at once — all or nothing (see
    :func:`members_service.delete_members`)."""
    deleted = members_service.delete_members(
        db, member_ids=payload.ids, actor=current, request=request
    )
    return MemberBulkDeleteOut(deleted=deleted)


@router.post("/matching/preview", response_model=MemberMatchingPreview)
def preview_matching_members(
    payload: MemberMatchingPreviewIn,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberMatchingPreview:
    """What a bulk action by filters (``POST /members/delete-matching`` or
    ``/members/status-matching``) would change — nothing is written. Gives the admin the
    exact count to confirm (and to send as ``expected_count``)."""
    plan = members_service.plan_matching(
        db, filters=payload.filters, action=payload.action, actor=current
    )
    return MemberMatchingPreview(
        matched=plan.matched,
        affected=plan.affected,
        excluded_self=plan.excluded_self,
        excluded_protected=plan.excluded_protected,
    )


@router.post("/delete-matching", response_model=MemberBulkDeleteOut)
def delete_matching_members(
    payload: MemberDeleteMatchingIn,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberBulkDeleteOut:
    """Permanently delete every member the list's filters match (all pages) — all or
    nothing, own account and untouchable protected members excluded, 409 when
    ``expected_count`` no longer matches (see :func:`members_service.delete_matching`)."""
    deleted = members_service.delete_matching(
        db,
        filters=payload.filters,
        expected_count=payload.expected_count,
        actor=current,
        request=request,
    )
    return MemberBulkDeleteOut(deleted=deleted)


@router.post("/status", response_model=MemberBulkStatusOut)
def bulk_set_members_status(
    payload: MemberBulkStatusIn,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberBulkStatusOut:
    """Disable or reactivate several members at once — one direction per call, all or
    nothing (see :func:`members_service.set_members_status`)."""
    changed = members_service.set_members_status(
        db, member_ids=payload.ids, status=payload.status, actor=current, request=request
    )
    return MemberBulkStatusOut(changed=changed)


@router.post("/status-matching", response_model=MemberBulkStatusOut)
def set_matching_members_status(
    payload: MemberStatusMatchingIn,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberBulkStatusOut:
    """Disable or reactivate every member the list's filters match (all pages) — same
    exclusions and 409 as ``POST /members/delete-matching`` (see
    :func:`members_service.set_matching_status`)."""
    changed = members_service.set_matching_status(
        db,
        filters=payload.filters,
        status=payload.status,
        expected_count=payload.expected_count,
        actor=current,
        request=request,
    )
    return MemberBulkStatusOut(changed=changed)


@router.post("/{member_id}/disable", response_model=MemberDisableResponse)
def disable_member(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberDisableResponse:
    member = members_service.get_member_or_404(db, member_id)
    member = members_service.disable_member(db, member=member, actor=current, request=request)
    return MemberDisableResponse(id=member.id, status=member.status, disabled_at=member.disabled_at)


@router.post("/{member_id}/groups", response_model=GroupAssignResponse)
def assign_group(
    member_id: uuid.UUID,
    body: GroupAssignRequest,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.access.manage")),
    db: Session = Depends(get_db),
) -> GroupAssignResponse:
    member = members_service.get_member_or_404(db, member_id)
    members_service.assign_group(
        db, member=member, group_code=body.group_code, actor=current, request=request
    )
    return GroupAssignResponse(member_id=member.id, group_code=body.group_code, assigned=True)


@router.delete("/{member_id}/groups/{group_code}", response_model=GroupRemoveResponse)
def remove_group(
    member_id: uuid.UUID,
    group_code: str,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.access.manage")),
    db: Session = Depends(get_db),
) -> GroupRemoveResponse:
    member = members_service.get_member_or_404(db, member_id)
    members_service.remove_group(
        db, member=member, group_code=group_code, actor=current, request=request
    )
    return GroupRemoveResponse(member_id=member.id, group_code=group_code, removed=True)


# Creating members in bulk *is* managing members: every endpoint below is gated by the
# same permission as POST /members. None of them writes anything before /import/commit.


@router.get("/import/schema", response_model=MemberImportSchemaResponse)
def get_import_schema(
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberImportSchemaResponse:
    """The importable fields and their rules, plus both sample files' content.

    Served rather than duplicated client-side so the CSV column mapping, the in-table
    validation and the sample files all derive from the one spec the server enforces.
    """
    return MemberImportSchemaResponse(
        fields=member_import_service.FIELD_SPECS,
        position_column=member_import_service.POSITION_COLUMN,
        max_rows=member_import_service.MAX_IMPORT_ROWS,
        sample_headers=member_import_service.GOOGLE_TEMPLATE_HEADERS,
        sample_rows=member_import_service.SAMPLE_ROWS,
        etic_sample_headers=member_import_service.ETIC_SAMPLE_HEADERS,
        # Its « Poste » cells name a real position, read from the database.
        etic_sample_rows=member_import_service.etic_sample_rows(db, actor=current),
    )


def _import_draft_out(db: Session, draft) -> MemberImportDraftOut:
    # The draft is shared: reopening the utility, an admin has to be told whose work they are
    # about to resume — or overwrite. The id alone would say nothing, so the name comes along.
    author = db.get(Member, draft.updated_by) if draft.updated_by is not None else None
    return MemberImportDraftOut(
        file_name=draft.file_name,
        payload=draft.payload,
        completed_at=draft.completed_at,
        updated_at=draft.updated_at,
        updated_by=draft.updated_by,
        updated_by_label=author.display_label if author is not None else None,
        # What the next PUT must carry back: the draft is autosaved by every admin who has the
        # utility open, so a save is only accepted on top of the version it was based on.
        version=draft.version,
    )


@router.get("/import/draft", response_model=MemberImportDraftResponse)
def get_import_draft(
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberImportDraftResponse:
    draft = member_import_service.get_draft(db)
    return MemberImportDraftResponse(
        draft=_import_draft_out(db, draft) if draft is not None else None
    )


@router.put("/import/draft", response_model=MemberImportDraftResponse)
def put_import_draft(
    body: MemberImportDraftPut,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberImportDraftResponse:
    """Autosave the in-progress import, on top of the version the client read.

    Refused with ``draft_conflict`` (409) if another admin saved in the meantime, and with
    ``draft_completed`` (409) on an already-committed draft — whose payload was purged of the
    recruits' personal data and must not be written back.
    """
    draft = member_import_service.save_draft(
        db,
        actor_member_id=current.id,
        file_name=body.file_name,
        payload=body.payload,
        expected_version=body.version,
    )
    return MemberImportDraftResponse(draft=_import_draft_out(db, draft))


@router.delete("/import/draft", status_code=204)
def delete_import_draft(
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> None:
    member_import_service.delete_draft(db, actor_member_id=current.id, request=request)


def _import_plan_response(plan) -> MemberImportPreviewResponse:
    rows = [
        MemberImportRowOut(
            key=row.key,
            mode=row.mode,
            action=row.action,
            values=row.values,
            field_errors=row.field_errors,
            errors=row.errors,
            existing=(
                ExistingMemberBrief(
                    id=row.existing.id,
                    label=row.existing.display_label,
                    email=row.existing.email,
                    status=row.existing.status,
                    account_type=row.existing.account_type,
                )
                if row.existing is not None
                else None
            ),
            conflicts=[
                FieldConflict(field=field, current=current_value, incoming=incoming)
                for field, current_value, incoming in member_import_service.field_conflicts(row)
            ],
            position_id=row.position_id,
            position=row.position.name if row.position is not None else None,
            position_error=row.position_error,
            current_position=(
                row.current_mandate.position.name if row.current_mandate is not None else None
            ),
            mandate_action=row.mandate_action,
        )
        for row in plan.rows
    ]
    counts = MemberImportCounts(
        total=len(rows),
        to_create=sum(1 for r in rows if r.action == "create"),
        to_update=sum(1 for r in rows if r.action == "update"),
        unchanged=sum(1 for r in rows if r.action == "unchanged"),
        skipped=sum(1 for r in rows if r.action == "skip"),
        invalid=sum(1 for r in rows if r.action == "none"),
        duplicates=sum(1 for r in plan.rows if r.is_duplicate),
        mandates_to_create=sum(1 for r in rows if r.mandate_action == "create"),
    )
    return MemberImportPreviewResponse(
        rows=rows,
        counts=counts,
        errors=plan.errors,
        can_commit=plan.can_commit,
        filled_fields=plan.filled_fields,
        mandate_year=plan.mandate_year,
    )


@router.post("/import/validate", response_model=MemberImportPreviewResponse)
def validate_import(
    body: MemberImportPlanRequest,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberImportPreviewResponse:
    """Authoritative validation of the whole table: field formats, DB limits, duplicates
    inside the file and conflicts with existing members. Writes nothing."""
    return _import_plan_response(member_import_service.preview(db, body, actor=current))


@router.post("/import/commit", response_model=MemberImportCommitResponse)
def commit_import(
    body: MemberImportCommitRequest,
    request: Request,
    current: Member = Depends(require_permission("eticmembers.members.manage")),
    db: Session = Depends(get_db),
) -> MemberImportCommitResponse:
    """Execute the import the admin confirmed — each row carrying the action ``/validate``
    showed them. The plan is re-derived from the live database; if it no longer matches what
    was confirmed, the commit answers ``plan_changed`` (409) and writes nothing."""
    summary = member_import_service.commit(db, actor=current, payload=body, request=request)
    return MemberImportCommitResponse(**summary)

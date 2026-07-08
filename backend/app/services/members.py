"""Business logic for member management (cahier §12, §13.5, §13.6, §18.3).

Endpoints stay thin; all queries, validation and audit calls live here. Every mutation
follows: permission check (done by the router via ``require_permission``) -> work in the
request transaction (``flush``, never ``commit``) -> ``audit.record(...)``.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.constants import BOOTSTRAP_SUB_PREFIX
from app.core.errors import AppError
from app.models import Group, Member, MemberGroup
from app.models.member import MEMBER_STATUSES
from app.schemas.member import MemberCreate, MemberUpdate
from app.services import audit, rbac

# Sort keys the listing accepts, mapped to the ORM column(s) to order by. A key mapping to
# several columns sorts by them in sequence. "name" mirrors the displayed "Prénom Nom", so
# it orders by first name then last name.
SORTABLE_FIELDS: dict[str, tuple] = {
    "name": (Member.first_name, Member.last_name),
    "first_name": (Member.first_name,),
    "last_name": (Member.last_name,),
    "email": (Member.email,),
    "status": (Member.status,),
    "account_type": (Member.account_type,),
    "role": (Member.role,),
    "phone": (Member.phone,),
    "birth_date": (Member.birth_date,),
    "email_verified": (Member.email_verified,),
    "created_at": (Member.created_at,),
    "last_login_at": (Member.last_login_at,),
}


def _clear_foreign_type_fields(member: Member) -> dict[str, object]:
    """Null out the profile fields that do not belong to ``member``'s account type
    (person vs functional). Returns the fields that were actually cleared, mapped to their
    previous (JSON-serialisable) value, for auditing."""
    cleared: dict[str, object] = {}
    for field in member.foreign_type_fields():
        current = getattr(member, field)
        if current is not None:
            cleared[field] = current.isoformat() if hasattr(current, "isoformat") else current
            setattr(member, field, None)
    return cleared


def get_member_or_404(db: Session, member_id: uuid.UUID) -> Member:
    member = db.get(Member, member_id)
    if member is None:
        raise AppError("not_found", "Membre introuvable.", 404)
    return member


def list_members(
    db: Session,
    *,
    status: str | None = None,
    group: str | None = None,
    account_type: str | None = None,
    search: str | None = None,
    sort_by: str = "created_at",
    sort_dir: str = "desc",
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[Member], int]:
    """Filtered, sorted, paginated member listing (cahier §12.1)."""
    stmt = select(Member)
    count_stmt = select(Member.id)

    if account_type:
        stmt = stmt.where(Member.account_type == account_type)
        count_stmt = count_stmt.where(Member.account_type == account_type)

    if group:
        stmt = stmt.join(MemberGroup, MemberGroup.member_id == Member.id).join(
            Group, Group.id == MemberGroup.group_id
        )
        count_stmt = count_stmt.join(MemberGroup, MemberGroup.member_id == Member.id).join(
            Group, Group.id == MemberGroup.group_id
        )
        stmt = stmt.where(Group.code == group)
        count_stmt = count_stmt.where(Group.code == group)

    if status:
        stmt = stmt.where(Member.status == status)
        count_stmt = count_stmt.where(Member.status == status)

    if search:
        like = f"%{search}%"
        cond = or_(
            Member.first_name.ilike(like),
            Member.last_name.ilike(like),
            # Functional accounts have no name; their role is their human label.
            Member.role.ilike(like),
            Member.email.ilike(like),
        )
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = len(db.execute(count_stmt).all())

    columns = SORTABLE_FIELDS.get(sort_by, SORTABLE_FIELDS["created_at"])
    descending = sort_dir == "desc"
    order_by = [col.desc() if descending else col.asc() for col in columns]
    # Stable tiebreaker so equal keys keep a deterministic order across pages.
    order_by.append(Member.id.asc())
    stmt = stmt.order_by(*order_by).limit(limit).offset(offset)
    items = list(db.execute(stmt).scalars().all())
    return items, total


def get_member_detail(db: Session, member_id: uuid.UUID) -> Member:
    """Return the ORM member; the router assembles the response schema (needs relationships
    + effective permissions, which live at different layers)."""
    return get_member_or_404(db, member_id)


def create_member(
    db: Session,
    *,
    data: MemberCreate,
    actor: Member,
    request=None,
) -> Member:
    """Create a member (cahier §12.3). 409 on duplicate google_sub/email.

    When ``google_sub`` is omitted, the member is added by email only: it gets a
    ``bootstrap:<email>`` placeholder and its real Google sub is completed on first login
    (app.auth.deps._try_bootstrap_relink). Access is gated by RBAC groups (none granted
    here) and by the ``disabled`` status, not by creation."""
    by_email_only = not (data.google_sub and data.google_sub.strip())
    if by_email_only:
        google_sub = f"{BOOTSTRAP_SUB_PREFIX}{data.email}"
    else:
        google_sub = data.google_sub
    status = data.status or "active"

    existing_sub = db.execute(
        select(Member).where(Member.google_sub == google_sub)
    ).scalar_one_or_none()
    if existing_sub is not None:
        raise AppError(
            "conflict",
            "Ce compte Google est déjà associé à un membre.",
            409,
            {"field": "google_sub"},
        )
    existing_email = db.execute(
        select(Member).where(Member.email == data.email)
    ).scalar_one_or_none()
    if existing_email is not None:
        raise AppError(
            "conflict", "Cette adresse e-mail est déjà utilisée.", 409, {"field": "email"}
        )

    member = Member(
        google_sub=google_sub,
        email=data.email,
        email_verified=False,
        first_name=data.first_name,
        last_name=data.last_name,
        phone=data.phone,
        birth_date=data.birth_date,
        role=data.role,
        hubspot_id=data.hubspot_id,
        slack_id=data.slack_id,
        status=status,
        account_type=data.account_type or "person",
    )
    # Drop any field that does not belong to the chosen account type (person vs functional).
    _clear_foreign_type_fields(member)
    db.add(member)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            "conflict", "Conflit d'unicité (google_sub ou email déjà utilisé).", 409
        ) from exc

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.created",
        resource_type="member",
        resource_id=member.id,
        new_value={
            "google_sub": member.google_sub,
            "email": member.email,
            "status": member.status,
            "account_type": member.account_type,
        },
        request=request,
    )
    return member


def update_member(
    db: Session,
    *,
    member: Member,
    data: MemberUpdate,
    actor: Member,
    request=None,
) -> Member:
    """Apply a partial update (cahier §12.4). Journalises changed fields only."""
    old_value: dict = {}
    new_value: dict = {}

    if data.email is not None and data.email != member.email:
        existing = db.execute(
            select(Member).where(Member.email == data.email, Member.id != member.id)
        ).scalar_one_or_none()
        if existing is not None:
            raise AppError(
                "conflict", "Cette adresse e-mail est déjà utilisée.", 409, {"field": "email"}
            )
        old_value["email"] = member.email
        new_value["email"] = data.email
        member.email = data.email

    if data.first_name is not None and data.first_name != member.first_name:
        old_value["first_name"] = member.first_name
        new_value["first_name"] = data.first_name
        member.first_name = data.first_name

    if data.last_name is not None and data.last_name != member.last_name:
        old_value["last_name"] = member.last_name
        new_value["last_name"] = data.last_name
        member.last_name = data.last_name

    if data.phone is not None and data.phone != member.phone:
        old_value["phone"] = member.phone
        new_value["phone"] = data.phone
        member.phone = data.phone

    if data.birth_date is not None and data.birth_date != member.birth_date:
        old_value["birth_date"] = member.birth_date.isoformat() if member.birth_date else None
        new_value["birth_date"] = data.birth_date.isoformat()
        member.birth_date = data.birth_date

    if data.role is not None and data.role != member.role:
        old_value["role"] = member.role
        new_value["role"] = data.role
        member.role = data.role

    if data.hubspot_id is not None and data.hubspot_id != member.hubspot_id:
        old_value["hubspot_id"] = member.hubspot_id
        new_value["hubspot_id"] = data.hubspot_id
        member.hubspot_id = data.hubspot_id

    if data.slack_id is not None and data.slack_id != member.slack_id:
        old_value["slack_id"] = member.slack_id
        new_value["slack_id"] = data.slack_id
        member.slack_id = data.slack_id

    if data.status is not None and data.status != member.status:
        if data.status not in MEMBER_STATUSES:
            raise AppError("validation_error", "Statut invalide.", 422, {"field": "status"})
        old_value["status"] = member.status
        new_value["status"] = data.status
        # Status -> disabled must cut off access (cahier §12.4); reactivating clears it.
        if data.status == "disabled":
            member.disabled_at = datetime.now(UTC)
        elif member.status == "disabled":
            member.disabled_at = None
        member.status = data.status

    if data.account_type is not None and data.account_type != member.account_type:
        # A functional account is a role/position mailbox: it must have neither a mandate
        # nor a membership form. Refuse the switch while such person-only data exists.
        if data.account_type == "functional":
            if member.mandates:
                raise AppError(
                    "conflict",
                    "Impossible de convertir en compte fonctionnel : le membre a des mandats. "
                    "Supprimez-les d'abord.",
                    409,
                    {"field": "account_type", "reason": "has_mandates"},
                )
            if member.membership_form_url:
                raise AppError(
                    "conflict",
                    "Impossible de convertir en compte fonctionnel : un bulletin d'adhésion est "
                    "présent. Retirez-le d'abord.",
                    409,
                    {"field": "account_type", "reason": "has_membership_form"},
                )
        old_value["account_type"] = member.account_type
        new_value["account_type"] = data.account_type
        member.account_type = data.account_type

    # Enforce the person/functional invariant: nulls out the fields that no longer belong to
    # the account type (e.g. converting to functional drops name/phone/birth date). This is
    # what makes a type conversion possible without providing the other type's fields.
    _cleared = _clear_foreign_type_fields(member)
    for field, previous in _cleared.items():
        old_value.setdefault(field, previous)
        new_value.setdefault(field, None)

    if not new_value:
        return member

    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.updated",
        resource_type="member",
        resource_id=member.id,
        old_value=old_value,
        new_value=new_value,
        request=request,
    )
    return member


def disable_member(db: Session, *, member: Member, actor: Member, request=None) -> Member:
    """``POST /members/{id}/disable`` (cahier §12.6)."""
    old_status = member.status
    if member.status != "disabled":
        member.status = "disabled"
        member.disabled_at = datetime.now(UTC)
        db.flush()

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.disabled",
        resource_type="member",
        resource_id=member.id,
        old_value={"status": old_status},
        new_value={"status": "disabled"},
        request=request,
    )
    return member


def delete_member(db: Session, *, member: Member, actor: Member, request=None) -> Member:
    """Logical delete (cahier §12.5): status -> disabled, history preserved."""
    old_status = member.status
    if member.status != "disabled":
        member.status = "disabled"
        member.disabled_at = datetime.now(UTC)
        db.flush()

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.deleted",
        resource_type="member",
        resource_id=member.id,
        old_value={"status": old_status},
        new_value={"status": "disabled"},
        request=request,
    )
    return member


def _get_group_or_404(db: Session, group_code: str) -> Group:
    group = db.execute(select(Group).where(Group.code == group_code)).scalar_one_or_none()
    if group is None:
        raise AppError("not_found", "Groupe introuvable.", 404, {"group_code": group_code})
    return group


def assign_group(
    db: Session,
    *,
    member: Member,
    group_code: str,
    actor: Member,
    request=None,
) -> Group:
    """``POST /members/{id}/groups`` (cahier §13.5).

    Anti-privilege-escalation (ARCHITECTURE.md §10, cahier §18.3): a member acting on
    themselves cannot be added to a system/critical group, nor to any group that would
    raise their own effective permissions.
    """
    group = _get_group_or_404(db, group_code)

    existing_link = db.execute(
        select(MemberGroup).where(
            MemberGroup.member_id == member.id, MemberGroup.group_id == group.id
        )
    ).scalar_one_or_none()
    if existing_link is not None:
        raise AppError(
            "conflict",
            "Le membre appartient déjà à ce groupe.",
            409,
            {"group_code": group_code},
        )

    if actor.id == member.id:
        before = rbac.effective_permissions(db, member.id)
        group_perm_codes = {p.code for p in group.permissions}
        after = before | group_perm_codes
        if group.is_system or after != before:
            raise AppError(
                "forbidden",
                "Vous ne pouvez pas vous attribuer un groupe qui augmenterait vos propres droits.",
                403,
                {"reason": "self_escalation", "group_code": group_code},
            )

    groups_before = sorted(g.code for g in member.groups)
    db.add(MemberGroup(member_id=member.id, group_id=group.id, created_by=actor.id))
    db.flush()
    db.refresh(member)
    groups_after = sorted(g.code for g in member.groups)

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member_group.added",
        resource_type="member",
        resource_id=member.id,
        old_value={"groups": groups_before},
        new_value={"groups": groups_after},
        request=request,
    )
    return group


def remove_group(
    db: Session,
    *,
    member: Member,
    group_code: str,
    actor: Member,
    request=None,
) -> None:
    """``DELETE /members/{id}/groups/{group_code}`` (cahier §13.6)."""
    group = _get_group_or_404(db, group_code)

    link = db.execute(
        select(MemberGroup).where(
            MemberGroup.member_id == member.id, MemberGroup.group_id == group.id
        )
    ).scalar_one_or_none()
    if link is None:
        raise AppError(
            "not_found",
            "Le membre n'appartient pas à ce groupe.",
            404,
            {"group_code": group_code},
        )

    groups_before = sorted(g.code for g in member.groups)
    db.delete(link)
    db.flush()
    db.refresh(member)
    groups_after = sorted(g.code for g in member.groups)

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member_group.removed",
        resource_type="member",
        resource_id=member.id,
        old_value={"groups": groups_before},
        new_value={"groups": groups_after},
        request=request,
    )

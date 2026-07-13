"""Annual mandate handover ("passation") business logic.

The utility prepares the next mandate year in bulk: for every member holding a mandate on
the current year the admin decides « conserver le même poste », « changer de poste » ou
« quitter la structure », may add brand-new mandates, and plans the status each member
will carry after the changeover. Three rules structure the design:

* **Nothing is written until the explicit commit.** The in-progress preparation lives in
  the single shared :class:`~app.models.handover.HandoverDraft` row (replaced on save), so
  any admin can resume it from any browser. Preview and commit run the exact same plan
  computation (:func:`_build_plan`); commit refuses to run while the plan carries a
  blocking error, and it reuses ``services.mandates.create_mandate`` / ``update_mandate``
  so every anti-escalation guard, officer-unicity rule and per-mandate audit entry applies
  identically to a passation and to a hand-made mandate.
* **Statuses are deferred.** The planned statuses are stored as
  :class:`~app.models.handover.ScheduledStatusChange` rows (one pending per member) and
  applied by :func:`apply_due_status_changes` — invoked hourly by the background task the
  API starts in its lifespan — on the changeover day, never at commit time.
* **Historic data is never touched**: the commit only creates or retargets mandates of the
  *target* year; current-year and historical mandates are left alone.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.constants import MANDATE_TYPE_LABELS
from app.core.errors import conflict
from app.models import HandoverDraft, Mandate, Member, Position, ScheduledStatusChange
from app.models.member import MEMBER_STATUSES
from app.services import audit
from app.services import mandates as mandates_service

HANDOVER_DECISIONS = ("keep", "change", "leave")


def target_years(db: Session) -> tuple[str, str]:
    """``(current_year, next_year)`` — the pair the utility works on."""
    current = mandates_service.current_mandate_year(db)
    start = int(current.split("-")[0])
    return current, f"{start + 1}-{start + 2}"


def status_apply_date(db: Session, target_year: str) -> date:
    """Day the planned statuses take effect: the day ``target_year`` begins."""
    return mandates_service.changeover_date(db, int(target_year.split("-")[0]))


def board_member_ids(db: Session) -> list[uuid.UUID]:
    """Members having EVER held a board position (any year) — they leave as ``alumni``,
    the others as ``disabled`` (the UI prefills the planned status from this)."""
    rows = (
        db.execute(
            select(Mandate.member_id)
            .join(Position, Position.id == Mandate.position_id)
            .where(Position.is_board.is_(True))
            .distinct()
        )
        .scalars()
        .all()
    )
    return list(rows)


def pending_status_changes(db: Session) -> list[ScheduledStatusChange]:
    return list(db.execute(select(ScheduledStatusChange)).scalars().all())


# --- Draft (single shared row) ------------------------------------------------------


def get_draft(db: Session) -> HandoverDraft | None:
    """The single stored draft, or ``None``. Most recent wins if legacy extras exist."""
    return db.execute(
        select(HandoverDraft).order_by(HandoverDraft.updated_at.desc()).limit(1)
    ).scalar_one_or_none()


def save_draft(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    target_year: str,
    payload: dict[str, Any],
) -> HandoverDraft:
    """Store the in-progress preparation, replacing any previous draft (single-draft rule).

    The payload is opaque UI state — a draft may be arbitrarily incomplete, so the strict
    validation only happens at preview/commit time. Saving is deliberately not audited:
    the UI autosaves continuously and the commit/cancel actions are the audited events.
    """
    target_year = mandates_service.validate_mandate_year(target_year)
    rows = list(db.execute(select(HandoverDraft)).scalars().all())
    draft = rows[0] if rows else None
    for extra in rows[1:]:
        db.delete(extra)
    if draft is None:
        draft = HandoverDraft(target_year=target_year, payload=payload)
        db.add(draft)
    else:
        draft.target_year = target_year
        draft.payload = payload
        # A new save reopens a completed draft: the admin resumed the process.
        draft.completed_at = None
    draft.updated_by = actor_member_id
    db.flush()
    return draft


def delete_draft(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> None:
    """Drop the stored draft (« annuler le processus » / « repartir de zéro »)."""
    rows = list(db.execute(select(HandoverDraft)).scalars().all())
    for row in rows:
        db.delete(row)
    if rows:
        db.flush()
        audit.record(
            db,
            actor_member_id=actor_member_id,
            action="mandate.handover_cancelled",
            resource_type="handover",
            new_value={"target_year": rows[0].target_year},
            request=request,
        )


# --- Plan computation (shared by preview and commit) --------------------------------


@dataclass
class _PlanItem:
    member: Member
    kind: str  # keep | change | leave | new
    planned_status: str
    current_mandate: Mandate | None = None
    position: Position | None = None  # target position (None on a departure)
    existing_future: Mandate | None = None  # target-year mandate already in place
    errors: list[str] = field(default_factory=list)

    @property
    def action(self) -> str:
        """DB effect: create/update/skip a target-year mandate, or none (departure)."""
        if self.kind == "leave" or self.position is None:
            return "none"
        if self.existing_future is None:
            return "create"
        if self.existing_future.position_id == self.position.id:
            return "skip"
        return "update"


@dataclass
class _Plan:
    target_year: str
    apply_on: date
    items: list[_PlanItem]
    errors: list[str]  # global blocking errors

    @property
    def can_commit(self) -> bool:
        return not self.errors and not any(item.errors for item in self.items)


def _validated_status(value: str | None, errors: list[str]) -> str:
    if value not in MEMBER_STATUSES:
        errors.append("Statut prévu invalide ou manquant.")
        return "active"
    return value


def _build_plan(db: Session, payload: Any) -> _Plan:
    """Resolve a plan request against the live database.

    ``payload`` is a ``HandoverPlanRequest``; every referenced row is re-read so a
    preparation made days ago is re-validated against today's data. All problems are
    collected (never raised) so the preview can show every conflict at once.
    """
    errors: list[str] = []
    current_year, next_year = target_years(db)
    target_year = payload.target_year

    # The database may have rolled into the prepared year between preparation and commit:
    # accept the plan as long as its target is still the current or the next year.
    if target_year not in (current_year, next_year):
        errors.append(
            f"L'année cible {target_year} ne correspond plus à l'année de mandat "
            f"suivante ({next_year}) : le processus doit être repris."
        )
        return _Plan(target_year, date.today(), [], errors)

    base_start = int(target_year.split("-")[0]) - 1
    base_year = f"{base_start}-{base_start + 1}"
    apply_on = status_apply_date(db, target_year)

    current_mandates = {
        mandate.id: mandate for _member, mandate in mandates_service.list_mandates(db, base_year)
    }
    future_by_member = {
        mandate.member_id: mandate
        for _member, mandate in mandates_service.list_mandates(db, target_year)
    }

    items: list[_PlanItem] = []
    seen_members: set[uuid.UUID] = set()
    seen_mandates: set[uuid.UUID] = set()

    for decision in payload.decisions:
        item_errors: list[str] = []
        mandate = current_mandates.get(decision.mandate_id)
        if mandate is None:
            errors.append(
                "Un mandat préparé n'existe plus (supprimé ou année modifiée entre-temps) : "
                "actualisez la préparation."
            )
            continue
        if decision.mandate_id in seen_mandates:
            errors.append(f"Décision en double pour « {mandate.member.display_label} ».")
            continue
        seen_mandates.add(decision.mandate_id)
        seen_members.add(mandate.member_id)

        position: Position | None = None
        if decision.decision == "keep":
            position = mandate.position
        elif decision.decision == "change":
            position = db.get(Position, decision.position_id) if decision.position_id else None
            if position is None:
                item_errors.append("Le futur poste doit être sélectionné.")
        elif decision.decision != "leave":
            item_errors.append("Décision manquante ou inconnue.")

        existing_future = future_by_member.get(mandate.member_id)
        if decision.decision == "leave" and existing_future is not None:
            item_errors.append(
                f"Un mandat {target_year} existe déjà (« {existing_future.position.name} ») "
                "alors que la personne est marquée comme quittant la structure : supprimez ce "
                "mandat ou changez la décision."
            )

        items.append(
            _PlanItem(
                member=mandate.member,
                kind=decision.decision if decision.decision in HANDOVER_DECISIONS else "keep",
                planned_status=_validated_status(decision.planned_status, item_errors),
                current_mandate=mandate,
                position=position,
                existing_future=existing_future,
                errors=item_errors,
            )
        )

    # Every current mandate must have been decided before anything is written.
    missing = [m for mid, m in current_mandates.items() if mid not in seen_mandates]
    for mandate in missing:
        errors.append(f"Ligne non traitée : {mandate.member.display_label}.")

    for addition in payload.additions:
        item_errors: list[str] = []
        member = db.get(Member, addition.member_id) if addition.member_id else None
        if member is None:
            errors.append("Nouvelle ligne sans membre valide.")
            continue
        if member.id in seen_members:
            errors.append(
                f"« {member.display_label} » apparaît plusieurs fois : un membre ne peut "
                "recevoir qu'un seul futur mandat."
            )
            continue
        seen_members.add(member.id)
        if member.is_functional:
            item_errors.append("Un compte fonctionnel ne peut pas avoir de mandat.")

        position = db.get(Position, addition.position_id) if addition.position_id else None
        if position is None:
            item_errors.append("Le futur poste doit être sélectionné.")

        items.append(
            _PlanItem(
                member=member,
                kind="new",
                planned_status=_validated_status(addition.planned_status, item_errors),
                position=position,
                existing_future=future_by_member.get(member.id),
                errors=item_errors,
            )
        )

    _check_officer_unicity(items, future_by_member, target_year)
    return _Plan(target_year, apply_on, items, errors)


def _check_officer_unicity(
    items: list[_PlanItem],
    future_by_member: dict[uuid.UUID, Mandate],
    target_year: str,
) -> None:
    """One holder per officer category on the target year, plan and existing rows combined.

    ``create_mandate`` would refuse the second holder anyway, but mid-commit; checking the
    whole plan up front surfaces every conflict in the preview instead.
    """
    holders: dict[str, list[str]] = {}
    planned_members = {item.member.id for item in items}
    for item in items:
        if item.position is not None and mandates_service.is_officer_category(
            item.position.category
        ):
            holders.setdefault(item.position.category, []).append(item.member.display_label)
    # Existing target-year mandates of members outside the plan keep their seat.
    for member_id, mandate in future_by_member.items():
        if member_id not in planned_members and mandates_service.is_officer_category(
            mandate.position.category
        ):
            holders.setdefault(mandate.position.category, []).append(
                f"{mandate.member.display_label} (mandat {target_year} existant)"
            )
    for category, names in holders.items():
        if len(names) > 1:
            label = MANDATE_TYPE_LABELS.get(category, category)
            joined = ", ".join(sorted(names))
            for item in items:
                if item.position is not None and item.position.category == category:
                    item.errors.append(
                        f"Plusieurs personnes sur le poste de {label.lower()} : {joined}."
                    )


# --- Preview / commit ----------------------------------------------------------------


def preview(db: Session, payload: Any) -> _Plan:
    return _build_plan(db, payload)


def commit(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    payload: Any,
    request: Request | None = None,
) -> dict[str, int | str]:
    """Execute a validated plan in the request transaction (all-or-nothing).

    Mandates go through ``services.mandates.create_mandate``/``update_mandate`` so the
    RBAC guards and per-mandate audit apply; any :class:`AppError` raised there aborts
    the whole request and ``get_db`` rolls everything back.
    """
    plan = _build_plan(db, payload)
    if not plan.can_commit:
        details = plan.errors + [err for item in plan.items for err in item.errors]
        raise conflict(
            "La passation contient des erreurs bloquantes : corrigez-les avant d'enregistrer.",
            reason="handover_invalid",
            errors=details,
        )

    created = updated = skipped = 0
    for item in plan.items:
        if item.action == "create":
            mandates_service.create_mandate(
                db,
                actor_member_id=actor_member_id,
                member_id=item.member.id,
                position_id=item.position.id,  # type: ignore[union-attr]
                mandate_year=plan.target_year,
                request=request,
            )
            created += 1
        elif item.action == "update":
            mandates_service.update_mandate(
                db,
                actor_member_id=actor_member_id,
                mandate_id=item.existing_future.id,  # type: ignore[union-attr]
                position_id=item.position.id,  # type: ignore[union-attr]
                mandate_year=plan.target_year,
                request=request,
            )
            updated += 1
        elif item.action == "skip":
            skipped += 1

    scheduled = _sync_status_changes(db, plan=plan, actor_member_id=actor_member_id)

    # The committed draft is kept (flagged) so the utility can later offer to resume it.
    draft = get_draft(db)
    if draft is not None:
        draft.completed_at = datetime.now(UTC)

    summary: dict[str, int | str] = {
        "target_year": plan.target_year,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "departures": sum(1 for i in plan.items if i.kind == "leave"),
        "status_scheduled": scheduled,
    }
    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="mandate.handover_committed",
        resource_type="handover",
        new_value=dict(summary, apply_on=plan.apply_on.isoformat()),
        request=request,
    )
    return summary


def _sync_status_changes(db: Session, *, plan: _Plan, actor_member_id: uuid.UUID) -> int:
    """Upsert one :class:`ScheduledStatusChange` per member whose planned status differs
    from the current one; drop a pending change made obsolete (planned == current).

    Returns the number of members with a scheduled change after the sync.
    """
    pending = {row.member_id: row for row in pending_status_changes(db)}
    scheduled = 0
    for item in plan.items:
        member = item.member
        row = pending.get(member.id)
        if item.planned_status == member.status:
            if row is not None:
                db.delete(row)
            continue
        if row is None:
            db.add(
                ScheduledStatusChange(
                    member_id=member.id,
                    target_status=item.planned_status,
                    apply_on=plan.apply_on,
                    created_by=actor_member_id,
                )
            )
        else:
            row.target_status = item.planned_status
            row.apply_on = plan.apply_on
            row.created_by = actor_member_id
        scheduled += 1
    db.flush()
    return scheduled


# --- Deferred status application ------------------------------------------------------


def apply_due_status_changes(db: Session, today: date | None = None) -> int:
    """Apply every scheduled status change whose ``apply_on`` is due; returns the count.

    Called hourly by the background task the API starts in its lifespan (and once at
    startup), so a change lands within the hour of its day. Idempotent: applied rows are
    deleted, a member already carrying the target status only consumes the row. The
    caller commits.
    """
    today = today or date.today()
    rows = (
        db.execute(
            select(ScheduledStatusChange)
            .where(ScheduledStatusChange.apply_on <= today)
            .options(selectinload(ScheduledStatusChange.member))
        )
        .scalars()
        .all()
    )
    applied = 0
    for row in rows:
        member = row.member
        if member is not None and member.status != row.target_status:
            old_status = member.status
            # Same rule as the member admin update: disabling cuts access (stateless
            # sessions re-read the status on every request), reactivating clears it.
            if row.target_status == "disabled":
                member.disabled_at = datetime.now(UTC)
            elif member.status == "disabled":
                member.disabled_at = None
            member.status = row.target_status
            audit.record(
                db,
                actor_member_id=row.created_by,
                action="member.status_applied",
                resource_type="member",
                resource_id=member.id,
                old_value={"status": old_status},
                new_value={"status": row.target_status, "apply_on": row.apply_on.isoformat()},
            )
            applied += 1
        db.delete(row)
    if rows:
        db.flush()
    return applied

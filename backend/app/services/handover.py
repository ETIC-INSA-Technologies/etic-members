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
from app.services import audit, drafts, rbac
from app.services import mandates as mandates_service
from app.services import members as members_service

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
    """The single stored draft, or ``None`` (see :mod:`app.services.drafts`)."""
    return drafts.get_single(db, HandoverDraft)


def delete_draft(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> None:
    """Drop the stored draft (« annuler le processus » / « repartir de zéro »)."""
    rows = drafts.delete_all(db, HandoverDraft)
    if rows:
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


def _load_positions(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, Position]:
    """The referenced positions in one query, groups and pole included.

    Eager-loading is not a micro-optimisation here: ``create_mandate`` / ``update_mandate``
    read ``position.groups`` (the RBAC guard) and ``position.pole`` (the audit entry) for
    *every* mandate they write, so a lazily-loaded position costs two extra round trips per
    member of the board.
    """
    if not ids:
        return {}
    rows = (
        db.execute(
            select(Position)
            .where(Position.id.in_(set(ids)))
            .options(selectinload(Position.groups), selectinload(Position.pole))
        )
        .scalars()
        .all()
    )
    return {position.id: position for position in rows}


def _load_members(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, Member]:
    """The members of the « ajouter un futur mandat » lines, in one query."""
    if not ids:
        return {}
    rows = db.execute(select(Member).where(Member.id.in_(set(ids)))).scalars().all()
    return {member.id: member for member in rows}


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

    # Every position and member the payload points at, in one query each instead of one per
    # line: a passation carries the whole board, so a per-row ``db.get`` was a textbook N+1.
    # The positions come with their groups and pole — the RBAC guard of each mandate write
    # reads ``position.groups`` and the audit entry reads ``position.pole``, which would
    # otherwise lazy-load once per row *again* at commit time.
    positions_by_id = _load_positions(
        db,
        [d.position_id for d in payload.decisions if d.position_id]
        + [a.position_id for a in payload.additions if a.position_id],
    )
    members_by_id = _load_members(db, [a.member_id for a in payload.additions if a.member_id])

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
            position = positions_by_id.get(decision.position_id)  # type: ignore[arg-type]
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
        member = members_by_id.get(addition.member_id)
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

        position = positions_by_id.get(addition.position_id)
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

    # Warm the positions the writes are about to read (the kept ones come from the current
    # mandates, whose ``groups`` the plan never had to look at): one query for the whole
    # board instead of ``position.groups`` + ``position.pole`` lazy-loading per member.
    _load_positions(db, [item.position.id for item in plan.items if item.position is not None])

    created = updated = skipped = 0
    # Retarget the target-year mandates already in base before creating the new ones: an
    # update frees the officer seat its holder is leaving, which a creation may need. The
    # per-mandate officer check is switched off here because the plan-wide
    # ``_check_officer_unicity`` above already validated the *final* state of the year —
    # keeping it on would reject a legitimate swap on the transient mid-commit state (two
    # presidents for the time of one statement), and no DB constraint enforces it either.
    for item in sorted(plan.items, key=lambda i: i.action != "update"):
        if item.action == "update":
            mandates_service.update_mandate(
                db,
                actor_member_id=actor_member_id,
                mandate_id=item.existing_future.id,  # type: ignore[union-attr]
                position_id=item.position.id,  # type: ignore[union-attr]
                mandate_year=plan.target_year,
                request=request,
                enforce_officer_unicity=False,
            )
            updated += 1
        elif item.action == "create":
            mandates_service.create_mandate(
                db,
                actor_member_id=actor_member_id,
                member_id=item.member.id,
                position_id=item.position.id,  # type: ignore[union-attr]
                mandate_year=plan.target_year,
                request=request,
                enforce_officer_unicity=False,
            )
            created += 1
        elif item.action == "skip":
            skipped += 1

    scheduled = _sync_status_changes(db, plan=plan, actor_member_id=actor_member_id)

    # The committed draft is kept (flagged) so the utility can later offer to resume it.
    drafts.mark_completed(db, HandoverDraft, datetime.now(UTC))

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

    A second commit is authoritative: a member dropped from the plan since the previous one
    (an addition removed, typically) must not keep the status change that commit scheduled,
    so the rows this handover owns — same ``apply_on`` — are pruned when their member is no
    longer planned. Rows of another changeover day belong to another handover and are left
    alone. The mandate created by the previous commit is *not* removed (the commit never
    deletes a mandate): it stays visible in « Futurs mandats » and on the Mandats page.

    Returns the number of members with a scheduled change after the sync.
    """
    # The status changes are *deferred*: the sweeper (``apply_due_status_changes``) applies them
    # months later with no actor at all, so nothing there can check who is allowed to disable
    # whom. The authorization is therefore anchored where an actor exists — here, at commit —
    # exactly as if the handover disabled the member on the spot: a protected member's status
    # takes the system-override authority, and no plan may disable the last superadministrateur.
    for item in plan.items:
        if item.planned_status == item.member.status:
            continue
        rbac.require_authority_over_member(
            db, actor_member_id, item.member, action="handover.status_scheduled"
        )
        if item.planned_status == "disabled":
            rbac.require_not_last_superadmin(db, item.member, action="handover.status_scheduled")

    pending = {row.member_id: row for row in pending_status_changes(db)}
    planned_members = {item.member.id for item in plan.items}
    for member_id, row in pending.items():
        if member_id not in planned_members and row.apply_on == plan.apply_on:
            db.delete(row)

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


def resync_pending_apply_dates(db: Session) -> int:
    """Re-anchor every pending status change on the (possibly new) changeover date.

    ``apply_on`` is frozen when the handover is committed, but the ``mandate_changeover``
    setting can be moved afterwards — and moving it moves the day the target mandate year
    begins, i.e. the day these statuses are meant to take effect. Left alone, the rows would
    fire on the old day: members disabled while still in office (date pushed back), or still
    active after the changeover (date brought forward).

    A row's mandate year is read back from ``apply_on.year``: mandate ``YYYY-(YYYY+1)``
    always begins on the changeover day *of year YYYY*, so only the month/day part moves.
    Called by ``services.app_settings.update``; returns the number of rows moved.
    """
    moved = 0
    for row in pending_status_changes(db):
        new_apply_on = mandates_service.changeover_date(db, row.apply_on.year)
        if new_apply_on != row.apply_on:
            row.apply_on = new_apply_on
            moved += 1
    if moved:
        db.flush()
    return moved


# --- Deferred status application ------------------------------------------------------


def apply_due_status_changes(db: Session, today: date | None = None) -> int:
    """Apply every scheduled status change whose ``apply_on`` is due; returns the count.

    Called hourly by the background task the API starts in its lifespan (and once at
    startup), so a change lands within the hour of its day. Idempotent: applied rows are
    deleted, a member already carrying the target status only consumes the row. The
    caller commits.

    NE REMPLACEZ PAS LA SUPPRESSION PAR UN DRAPEAU ``applied_at``. C'est elle — et elle seule —
    qui rend ce balayage sûr si l'API tourne un jour en plusieurs processus (``--workers``, une
    réplique). Le ``DELETE`` concurrent sur la même ligne se sérialise sur le verrou de ligne
    PostgreSQL : le second processus ne supprime rien, SQLAlchemy lève ``StaleDataError``, et
    TOUTE sa transaction est annulée — y compris son entrée d'audit. Ni double application, ni
    double journal. Un drapeau ``applied_at`` ferait disparaître cette protection en silence : le
    code paraîtrait équivalent, et deux processus appliqueraient le changement deux fois.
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
            # Same helper as the admin edit: it owns the ``disabled_at`` bookkeeping, so a
            # status deferred to the changeover day cuts access exactly like a manual one.
            old_status = members_service.set_status(member, row.target_status)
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

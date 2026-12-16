"""Mandate business logic (cahier §8.7, §15, §19.1, §22.6).

Key design notes:

* A mandate links a member to a :class:`~app.models.position.Position` (the official
  function) for a mandate year. Everything describing the function — the controlled category
  and human label (once ``type``/``role``) and the pole (once ``pole``) — belongs to the
  position, reached via ``mandate.position``. The president, treasurer and secretary general
  are identified from the position's ``category`` — no text matching.
* Two exclusivity rules bound who may hold what:
  - **no cumul des mandats**: a member holds at most one position per mandate year
    (``uq_mandate_member_year``, enforced in :func:`_member_year_conflict`). Moving someone
    to another position is an *update* of their mandate, not a second one.
  - at most one holder per mandate year for each *officer* category (president, treasurer,
    secretary general — ``MANDATE_OFFICER_TYPES``).
* The "current" mandate year is computed from today's date and the **mandate changeover
  date** (``mandate_changeover`` application setting, MM-DD, default 1st April): the mandate
  year ``YYYY-(YYYY+1)`` starts on the changeover day of year ``YYYY``. Example with the
  default: mandate 2026-2027 starts on 2026-04-01, preceded by mandate 2025-2026.
* A mandate is an RBAC edge: holding a position grants its groups. Every mutation therefore
  goes through :func:`guard_position_holding`, which applies the same anti-escalation
  invariants as the direct member↔group assignment (cahier §18.3).
"""

from __future__ import annotations

import calendar
import re
import uuid
from collections.abc import Iterable
from datetime import date, timedelta
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.constants import MANDATE_OFFICER_TYPES, MANDATE_TYPE_LABELS
from app.core.errors import AppError, conflict, not_found
from app.models import Mandate, Member, Position
from app.services import app_settings, audit
from app.services.rbac import require_authority_over_groups, require_no_self_escalation

_MANDATE_YEAR_RE = re.compile(r"^(\d{4})-(\d{4})$")


def is_officer_category(category: str) -> bool:
    """True if ``category`` is a single-holder-per-year officer role."""
    return category in MANDATE_OFFICER_TYPES


def validate_mandate_year(value: str) -> str:
    """Enforce the ``YYYY-YYYY`` format with the second year following the first
    (cahier §8.7, §15.3: "les incohérences d'année de mandat doivent être refusées")."""
    match = _MANDATE_YEAR_RE.match(value or "")
    if not match:
        raise AppError(
            "validation_error",
            "Le format de l'année de mandat doit être YYYY-YYYY.",
            422,
            {"field": "mandate_year", "mandate_year": value},
        )
    start, end = int(match.group(1)), int(match.group(2))
    if end != start + 1:
        raise AppError(
            "validation_error",
            "Année de mandat incohérente : la seconde année doit suivre la première.",
            422,
            {"field": "mandate_year", "mandate_year": value},
        )
    return value


def _resolve_position(db: Session, position_id: uuid.UUID) -> Position:
    position = db.get(Position, position_id)
    if position is None:
        raise AppError(
            "validation_error",
            "Poste inconnu.",
            422,
            {"field": "position_id", "position_id": str(position_id)},
        )
    return position


def guard_position_holding(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    member_id: uuid.UUID,
    position: Position,
    granting: bool,
) -> None:
    """Gate every creation, transfer or removal of a mandate on ``position``.

    Granting a position hands its groups to the holder; revoking one takes them away. Both
    directions are rights changes, so a critical position may only be handed out or taken
    back by someone with the system-override authority — otherwise ``org.manage`` alone
    would let an actor unseat the president, or seat themselves.

    Anti-self-escalation only applies when ``granting``: taking a position *away* from
    oneself lowers one's own rights, and is nobody's escalation path.

    The check ignores ``mandate_year``: a mandate created for a future year becomes effective
    on its own when the year rolls over, so a year-scoped check would only defer the escalation.
    """
    require_authority_over_groups(db, actor_member_id, position.groups)
    if granting:
        require_no_self_escalation(db, actor_member_id, member_id, position.groups, via="position")


def _mandate_start(changeover: str, start_year: int) -> date:
    """First day of mandate ``start_year-(start_year+1)`` for a changeover (validated ``MM-DD``).

    Pure: the one place the "where does a mandate begin" rule lives — the year and period
    readers below derive from it. A ``02-29`` changeover begins on 1st March in a common year.
    (``changeover_date``, used to schedule the handover, clamps to the 28th instead.)"""
    month, day = (int(part) for part in changeover.split("-"))
    if (month, day) == (2, 29) and not calendar.isleap(start_year):
        return date(start_year, 3, 1)
    return date(start_year, month, day)


def _mandate_start_year(changeover: str, today: date | None) -> int:
    today = today or date.today()
    if today >= _mandate_start(changeover, today.year):
        return today.year
    return today.year - 1


def mandate_year_at(changeover: str, today: date | None = None) -> str:
    """The mandate year containing ``today`` for a given changeover day (validated ``MM-DD``),
    shared by the live and the cached readers below."""
    start_year = _mandate_start_year(changeover, today)
    return f"{start_year}-{start_year + 1}"


def mandate_period_at(changeover: str, today: date | None = None) -> tuple[str, date, date]:
    """``(mandate_year, start, end)`` of the mandate containing ``today`` — both days inclusive:
    it ends the day before the next one begins.

    Only one changeover is configured, with no history: the bounds of every mandate, past
    ones included, follow the current setting."""
    start_year = _mandate_start_year(changeover, today)
    return (
        f"{start_year}-{start_year + 1}",
        _mandate_start(changeover, start_year),
        _mandate_start(changeover, start_year + 1) - timedelta(days=1),
    )


def current_mandate_period(db: Session, today: date | None = None) -> tuple[str, date, date]:
    """:func:`mandate_period_at` for the configured ``mandate_changeover`` (live read, like
    :func:`current_mandate_year`)."""
    return mandate_period_at(app_settings.get_value(db, "mandate_changeover"), today)


def current_mandate_year(db: Session, today: date | None = None) -> str:
    """The mandate year we are currently in, delimited by the changeover date.

    The ``mandate_changeover`` setting (MM-DD) is the day a NEW mandate year starts:
    mandate ``YYYY-(YYYY+1)`` runs from the changeover day of year ``YYYY`` to the eve
    of the changeover day of year ``YYYY+1``. With the default 1st April, mandate
    2026-2027 starts on 2026-04-01 (preceded by mandate 2025-2026).
    """
    return mandate_year_at(app_settings.get_value(db, "mandate_changeover"), today)


def current_mandate_year_cached(db: Session, today: date | None = None) -> str:
    """Same as :func:`current_mandate_year`, reading the changeover through the settings
    process cache (``app_settings.get_value_cached``): no ``app_settings`` round trip.

    For the RBAC hot path (``services/rbac.py``), where the current year is needed by every
    permission check; a business mutation that must see an admin change *immediately* from
    another process keeps using :func:`current_mandate_year`."""
    return mandate_year_at(app_settings.get_value_cached(db, "mandate_changeover"), today)


def changeover_date(db: Session, start_year: int) -> date:
    """The day mandate year ``start_year-(start_year+1)`` begins (changeover setting).

    A ``02-29`` setting is clamped to the last day of February on non-leap years.
    """
    changeover = app_settings.get_value(db, "mandate_changeover")  # validated "MM-DD"
    month, day = (int(part) for part in changeover.split("-"))
    return _clamp_date(start_year, month, day)


def current_positions_by_member(
    db: Session, member_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, list[str]]:
    """Names of the positions each given member holds on the *current* mandate year.

    One query for the whole page instead of a per-row lookup. Members without a current
    mandate are absent from the mapping. The list holds at most one name (one position per
    member and per year); it stays a list so historical rows predating the constraint, and
    the ``current_positions`` API field, keep rendering.
    """
    ids = list(member_ids)
    if not ids:
        return {}

    rows = db.execute(
        select(Mandate.member_id, Position.name)
        .join(Position, Position.id == Mandate.position_id)
        .where(
            Mandate.member_id.in_(ids),
            Mandate.mandate_year == current_mandate_year(db),
        )
    ).all()

    by_member: dict[uuid.UUID, list[str]] = {}
    for member_id, position_name in rows:
        by_member.setdefault(member_id, []).append(position_name)
    for names in by_member.values():
        names.sort()
    return by_member


def list_mandate_years(db: Session) -> list[str]:
    """Every distinct mandate year with at least one mandate, most recent first."""
    rows = db.execute(select(Mandate.mandate_year).distinct()).scalars().all()
    return sorted(rows, reverse=True)


def _clamp_date(year: int, month: int, day: int) -> date:
    """Build a date, clamping ``day`` to the last valid day of the month.

    The changeover setting may be ``02-29``; a non-leap target year would raise, so we
    clamp instead of failing.
    """
    return date(year, month, min(day, calendar.monthrange(year, month)[1]))


def _one_month_before(d: date) -> date:
    """The date one calendar month before ``d`` (day clamped to the shorter month)."""
    month = d.month - 1 or 12
    year = d.year - 1 if d.month == 1 else d.year
    return _clamp_date(year, month, d.day)


def selectable_mandate_years(db: Session, today: date | None = None) -> list[str]:
    """Mandate years offered in the "année de mandat" dropdown, most recent first.

    Computed on demand (never a background job): the list runs from the configured
    ``mandate_start_year`` (e.g. 2010 → first option ``2010-2011``) up to the current
    mandate year. One month before the next changeover date, the next mandate year is
    revealed as well, so a new bureau can be recorded slightly ahead of the switch.
    """
    today = today or date.today()
    start_year = int(app_settings.get_value(db, "mandate_start_year"))

    current_start = int(current_mandate_year(db, today).split("-")[0])
    last_start = current_start

    # Reveal the upcoming mandate a month early (cahier: "apparition anticipée").
    changeover = app_settings.get_value(db, "mandate_changeover")  # "MM-DD"
    month, day = (int(part) for part in changeover.split("-"))
    next_changeover = _clamp_date(current_start + 1, month, day)
    if today >= _one_month_before(next_changeover):
        last_start = current_start + 1

    # A start year set in the future (misconfiguration) still yields the current option.
    first_start = min(start_year, last_start)
    return [f"{y}-{y + 1}" for y in range(last_start, first_start - 1, -1)]


def list_mandates(db: Session, mandate_year: str | None = None) -> list[tuple[Member, Mandate]]:
    """Return ``[(member, mandate), ...]`` for ``mandate_year`` (or the current one if omitted).

    Returns an empty list when there is no mandate for the resolved mandate year.
    Member, position and pole are eager-loaded in one pass (the caller reads
    ``mandate.position`` and ``mandate.pole``), avoiding N+1 lazy loads.
    """
    year = mandate_year or current_mandate_year(db)
    mandates = (
        db.execute(
            select(Mandate)
            .where(Mandate.mandate_year == year)
            .options(
                selectinload(Mandate.member),
                selectinload(Mandate.position).selectinload(Position.pole),
            )
        )
        .scalars()
        .all()
    )
    result = [(mandate.member, mandate) for mandate in mandates if mandate.member is not None]
    # Order by position name, then holder — the position holds the human label now.
    result.sort(key=lambda pair: (pair[1].position.name.lower(), pair[0].email))
    return result


def get_current_officers(db: Session) -> tuple[str, dict[str, tuple[Member, Mandate]]]:
    """Return ``(mandate_year, {category: (member, mandate)})`` for the current officers.

    ``mandate_year`` is the current mandate year (changeover-based); ``category`` is one of
    the ``MANDATE_OFFICER_TYPES`` — only present keys are returned.
    """
    year = current_mandate_year(db)
    officers: dict[str, tuple[Member, Mandate]] = {}
    mandates = (
        db.execute(
            select(Mandate)
            .join(Position, Position.id == Mandate.position_id)
            .where(
                Mandate.mandate_year == year,
                Position.category.in_(MANDATE_OFFICER_TYPES),
            )
            .options(
                selectinload(Mandate.member),
                selectinload(Mandate.position).selectinload(Position.pole),
            )
        )
        .scalars()
        .all()
    )
    for mandate in mandates:
        category = mandate.position.category
        member = mandate.member
        if member is not None and category not in officers:
            officers[category] = (member, mandate)
    return year, officers


def get_current_president(db: Session) -> tuple[Member, Mandate]:
    """Return ``(member, mandate)`` for the current president.

    Raises ``not_found`` if the current mandate year (changeover-based) has no
    president (cahier §15.1).
    """
    year, officers = get_current_officers(db)
    if "president" not in officers:
        raise not_found("Aucun président actuel défini.", mandate_year=year)
    return officers["president"]


def get_current_board(db: Session) -> list[tuple[Member, Mandate]]:
    """Return every mandate of the current mandate year (empty list when none)."""
    return list_mandates(db, None)


def _officer_conflict(
    db: Session,
    *,
    category: str,
    mandate_year: str,
    exclude_id: uuid.UUID | None = None,
) -> bool:
    """True if another mandate already holds this officer ``category`` for ``mandate_year``."""
    if not is_officer_category(category):
        return False
    stmt = (
        select(Mandate.id)
        .join(Position, Position.id == Mandate.position_id)
        .where(Mandate.mandate_year == mandate_year, Position.category == category)
    )
    if exclude_id is not None:
        stmt = stmt.where(Mandate.id != exclude_id)
    return db.execute(stmt.limit(1)).first() is not None


def _member_year_conflict(
    db: Session,
    *,
    member_id: uuid.UUID,
    mandate_year: str,
    exclude_id: uuid.UUID | None = None,
) -> Mandate | None:
    """The mandate this member already holds on ``mandate_year``, if any (cahier §8.7).

    One position per person and per year: a member taking a new function leaves the previous
    one, which is an update of the existing mandate rather than a second row. Returned so the
    caller can name the conflicting position in the error.
    """
    stmt = select(Mandate).where(
        Mandate.member_id == member_id,
        Mandate.mandate_year == mandate_year,
    )
    if exclude_id is not None:
        stmt = stmt.where(Mandate.id != exclude_id)
    return db.execute(stmt.options(selectinload(Mandate.position)).limit(1)).scalar_one_or_none()


def member_year_conflict_error(existing: Mandate, mandate_year: str) -> AppError:
    return conflict(
        f"Ce membre occupe déjà le poste « {existing.position.name} » pour l'année de mandat "
        f"{mandate_year} : un membre ne peut occuper qu'un seul poste par année.",
        mandate_year=mandate_year,
        position_id=str(existing.position_id),
        position=existing.position.name,
        reason="member_already_has_mandate",
    )


def _officer_label(category: str) -> str:
    return MANDATE_TYPE_LABELS.get(category, category)


def create_mandate(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    member_id: uuid.UUID,
    position_id: uuid.UUID,
    mandate_year: str,
    request: Request | None = None,
    enforce_officer_unicity: bool = True,
) -> Mandate:
    """Create a mandate (cahier §15.3, §19.1, §22.6). The pole comes with the position.

    ``enforce_officer_unicity`` may only be turned off by a caller that validates the final
    state of the whole mandate year itself — the handover, which writes several mandates in
    one transaction and would otherwise trip on a seat that a later write frees (see
    ``services.handover.commit``). Nothing else may bypass the rule.
    """
    mandate_year = validate_mandate_year(mandate_year)
    position = _resolve_position(db, position_id)

    member = db.get(Member, member_id)
    if member is None:
        raise not_found("Membre introuvable.", member_id=str(member_id))

    # A functional account represents a position, not a person: it can hold no mandate.
    if member.is_functional:
        raise conflict(
            "Un compte fonctionnel ne peut pas avoir de mandat.",
            member_id=str(member_id),
            reason="functional_account",
        )

    guard_position_holding(
        db, actor_member_id=actor_member_id, member_id=member_id, position=position, granting=True
    )

    # One position per member and per mandate year — this also rejects the exact duplicate
    # (same member, position and year) that §15.3 calls out.
    existing = _member_year_conflict(db, member_id=member_id, mandate_year=mandate_year)
    if existing is not None:
        raise member_year_conflict_error(existing, mandate_year)

    # Enforce a single holder per mandate year for officer roles (cahier §8.7, §22.6).
    if enforce_officer_unicity and _officer_conflict(
        db, category=position.category, mandate_year=mandate_year
    ):
        raise conflict(
            f"Un {_officer_label(position.category).lower()} est déjà défini pour cette "
            "année de mandat.",
            mandate_year=mandate_year,
            category=position.category,
        )

    mandate = Mandate(
        member_id=member_id,
        position_id=position_id,
        mandate_year=mandate_year,
    )
    db.add(mandate)
    try:
        db.flush()
    except IntegrityError as exc:
        raise conflict("Conflit lors de la création du mandat.") from exc

    new_value: dict[str, Any] = {
        "member_id": str(member_id),
        "position_id": str(position_id),
        "position": position.name,
        "category": position.category,
        "pole": position.pole.code,
        "mandate_year": mandate_year,
    }
    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="mandate.created",
        resource_type="mandate",
        resource_id=mandate.id,
        new_value=new_value,
        request=request,
    )
    return mandate


def update_mandate(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    mandate_id: uuid.UUID,
    position_id: uuid.UUID,
    mandate_year: str,
    request: Request | None = None,
    enforce_officer_unicity: bool = True,
) -> Mandate:
    """Update every field of an existing mandate (cahier §15.3).

    ``enforce_officer_unicity``: same contract as :func:`create_mandate`.
    """
    mandate_year = validate_mandate_year(mandate_year)
    position = _resolve_position(db, position_id)

    mandate = db.get(Mandate, mandate_id)
    if mandate is None:
        raise not_found("Mandat introuvable.", mandate_id=str(mandate_id))

    # Both sides of the move: the position being vacated, then the one being taken.
    for touched, granting in ((mandate.position, False), (position, True)):
        guard_position_holding(
            db,
            actor_member_id=actor_member_id,
            member_id=mandate.member_id,
            position=touched,
            granting=granting,
        )

    old_value: dict[str, Any] = {
        "member_id": str(mandate.member_id),
        "position_id": str(mandate.position_id),
        "position": mandate.position.name,
        "category": mandate.position.category,
        "pole": mandate.pole,
        "mandate_year": mandate.mandate_year,
    }

    # Retargeting this mandate must not land the member on a year they already serve.
    existing = _member_year_conflict(
        db, member_id=mandate.member_id, mandate_year=mandate_year, exclude_id=mandate_id
    )
    if existing is not None:
        raise member_year_conflict_error(existing, mandate_year)

    if enforce_officer_unicity and _officer_conflict(
        db, category=position.category, mandate_year=mandate_year, exclude_id=mandate_id
    ):
        raise conflict(
            f"Un {_officer_label(position.category).lower()} est déjà défini pour cette "
            "année de mandat.",
            mandate_year=mandate_year,
            category=position.category,
        )

    mandate.position_id = position_id
    mandate.mandate_year = mandate_year
    try:
        db.flush()
    except IntegrityError as exc:
        raise conflict("Conflit lors de la modification du mandat.") from exc

    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="mandate.updated",
        resource_type="mandate",
        resource_id=mandate.id,
        old_value=old_value,
        new_value={
            "member_id": str(mandate.member_id),
            "position_id": str(position_id),
            "position": position.name,
            "category": position.category,
            "pole": position.pole.code,
            "mandate_year": mandate_year,
        },
        request=request,
    )
    return mandate


def delete_mandate(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    mandate_id: uuid.UUID,
    request: Request | None = None,
) -> None:
    """Delete a mandate (cahier §15.3)."""
    mandate = db.get(Mandate, mandate_id)
    if mandate is None:
        raise not_found("Mandat introuvable.", mandate_id=str(mandate_id))

    guard_position_holding(
        db,
        actor_member_id=actor_member_id,
        member_id=mandate.member_id,
        position=mandate.position,
        granting=False,
    )

    old_value: dict[str, Any] = {
        "member_id": str(mandate.member_id),
        "position_id": str(mandate.position_id),
        "position": mandate.position.name,
        "category": mandate.position.category,
        "pole": mandate.pole,
        "mandate_year": mandate.mandate_year,
    }
    db.delete(mandate)
    db.flush()

    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="mandate.deleted",
        resource_type="mandate",
        resource_id=mandate_id,
        old_value=old_value,
        request=request,
    )

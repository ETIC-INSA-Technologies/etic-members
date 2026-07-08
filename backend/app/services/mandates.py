"""Mandate business logic (cahier §8.7, §15, §19.1, §22.6).

Key design notes (see ARCHITECTURE.md contract deviations for Agent D):

* ``mandates`` carries a controlled ``type`` column (see
  ``app.core.constants.MANDATE_TYPE_LABELS``) plus a free-text ``role`` label. The president,
  treasurer and secretary general are identified purely from ``type`` — no text matching.
* At most one holder per school year is allowed for each *officer* type (president, treasurer,
  secretary general — ``MANDATE_OFFICER_TYPES``).
* The "current" mandate year is computed from today's date and the **mandate changeover
  date** (``mandate_changeover`` application setting, MM-DD, default 1st April): the mandate
  year ``YYYY-(YYYY+1)`` starts on the changeover day of year ``YYYY``. Example with the
  default: mandate 2026-2027 starts on 2026-04-01, preceded by mandate 2025-2026.
"""

from __future__ import annotations

import re
import uuid
from datetime import date
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.constants import MANDATE_OFFICER_TYPES, MANDATE_TYPE_LABELS
from app.core.errors import AppError
from app.models import Mandate, Member, Pole
from app.services import app_settings, audit

_SCHOOL_YEAR_RE = re.compile(r"^(\d{4})-(\d{4})$")


def validate_type(value: str) -> str:
    """Enforce the controlled mandate-type list (cahier §8.7)."""
    if value not in MANDATE_TYPE_LABELS:
        raise AppError(
            "validation_error",
            "Type de mandat inconnu.",
            422,
            {"field": "type", "type": value, "allowed": list(MANDATE_TYPE_LABELS)},
        )
    return value


def is_officer_type(type_: str) -> bool:
    """True if ``type_`` is a single-holder-per-year officer role."""
    return type_ in MANDATE_OFFICER_TYPES


def validate_school_year(value: str) -> str:
    """Enforce the ``YYYY-YYYY`` format with the second year following the first
    (cahier §8.7, §15.3: "les incohérences d'année scolaire doivent être refusées")."""
    match = _SCHOOL_YEAR_RE.match(value or "")
    if not match:
        raise AppError(
            "validation_error",
            "Le format de l'année scolaire doit être YYYY-YYYY.",
            422,
            {"field": "school_year", "school_year": value},
        )
    start, end = int(match.group(1)), int(match.group(2))
    if end != start + 1:
        raise AppError(
            "validation_error",
            "Année scolaire incohérente : la seconde année doit suivre la première.",
            422,
            {"field": "school_year", "school_year": value},
        )
    return value


def _resolve_pole(db: Session, pole_code: str) -> Pole:
    pole = db.execute(select(Pole).where(Pole.code == pole_code)).scalar_one_or_none()
    if pole is None:
        raise AppError(
            "validation_error",
            "Pôle inconnu.",
            422,
            {"field": "pole", "pole": pole_code},
        )
    return pole


def current_school_year(db: Session, today: date | None = None) -> str:
    """The mandate year we are currently in, delimited by the changeover date.

    The ``mandate_changeover`` setting (MM-DD) is the day a NEW mandate year starts:
    mandate ``YYYY-(YYYY+1)`` runs from the changeover day of year ``YYYY`` to the eve
    of the changeover day of year ``YYYY+1``. With the default 1st April, mandate
    2026-2027 starts on 2026-04-01 (preceded by mandate 2025-2026).
    """
    changeover = app_settings.get_value(db, "mandate_changeover")  # validated "MM-DD"
    month, day = (int(part) for part in changeover.split("-"))
    today = today or date.today()
    start_year = today.year if (today.month, today.day) >= (month, day) else today.year - 1
    return f"{start_year}-{start_year + 1}"


def list_school_years(db: Session) -> list[str]:
    """Every distinct school year with at least one mandate, most recent first."""
    rows = db.execute(select(Mandate.school_year).distinct()).scalars().all()
    return sorted(rows, reverse=True)


def list_mandates(db: Session, school_year: str | None = None) -> list[tuple[Member, Mandate]]:
    """Return ``[(member, mandate), ...]`` for ``school_year`` (or the current one if omitted).

    Returns an empty list when there is no mandate for the resolved school year.
    """
    year = school_year or current_school_year(db)
    mandates = (
        db.execute(
            select(Mandate).where(Mandate.school_year == year).order_by(Mandate.type, Mandate.role)
        )
        .scalars()
        .all()
    )
    result: list[tuple[Member, Mandate]] = []
    for mandate in mandates:
        member = db.get(Member, mandate.member_id)
        if member is not None:
            result.append((member, mandate))
    return result


def get_current_officers(db: Session) -> tuple[str, dict[str, tuple[Member, Mandate]]]:
    """Return ``(school_year, {type: (member, mandate)})`` for the current officers.

    ``school_year`` is the current mandate year (changeover-based); ``type`` is one of
    the ``MANDATE_OFFICER_TYPES`` — only present keys are returned.
    """
    year = current_school_year(db)
    officers: dict[str, tuple[Member, Mandate]] = {}
    mandates = (
        db.execute(
            select(Mandate).where(
                Mandate.school_year == year, Mandate.type.in_(MANDATE_OFFICER_TYPES)
            )
        )
        .scalars()
        .all()
    )
    for mandate in mandates:
        member = db.get(Member, mandate.member_id)
        if member is not None and mandate.type not in officers:
            officers[mandate.type] = (member, mandate)
    return year, officers


def get_current_president(db: Session) -> tuple[Member, Mandate]:
    """Return ``(member, mandate)`` for the current president.

    Raises ``not_found`` if the current mandate year (changeover-based) has no
    president (cahier §15.1).
    """
    year, officers = get_current_officers(db)
    if "president" not in officers:
        raise AppError(
            "not_found",
            "Aucun président actuel défini.",
            404,
            {"school_year": year},
        )
    return officers["president"]


def get_current_board(db: Session) -> list[tuple[Member, Mandate]]:
    """Return every mandate of the current school year (empty list when none)."""
    return list_mandates(db, None)


def _officer_conflict(
    db: Session,
    *,
    type_: str,
    school_year: str,
    exclude_id: uuid.UUID | None = None,
) -> bool:
    """True if another mandate already holds this officer ``type`` for ``school_year``."""
    if not is_officer_type(type_):
        return False
    stmt = select(Mandate).where(
        Mandate.school_year == school_year, Mandate.type == type_
    )
    for existing in db.execute(stmt).scalars().all():
        if exclude_id is None or existing.id != exclude_id:
            return True
    return False


def _officer_label(type_: str) -> str:
    return MANDATE_TYPE_LABELS.get(type_, type_)


def create_mandate(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    member_id: uuid.UUID,
    type_: str,
    title: str | None,
    pole_code: str,
    school_year: str,
    request: Request | None = None,
) -> Mandate:
    """Create a mandate (cahier §15.3, §19.1, §22.6)."""
    type_ = validate_type(type_)
    school_year = validate_school_year(school_year)
    _resolve_pole(db, pole_code)

    member = db.get(Member, member_id)
    if member is None:
        raise AppError("not_found", "Membre introuvable.", 404, {"member_id": str(member_id)})

    # A functional account represents a position, not a person: it can hold no mandate.
    if member.is_functional:
        raise AppError(
            "conflict",
            "Un compte fonctionnel ne peut pas avoir de mandat.",
            409,
            {"member_id": str(member_id), "reason": "functional_account"},
        )

    role = (title or "").strip() or _officer_label(type_)

    # Reject an exact duplicate (member_id / role / pole / school_year) — cahier §15.3.
    duplicate = db.execute(
        select(Mandate).where(
            Mandate.member_id == member_id,
            Mandate.role == role,
            Mandate.pole == pole_code,
            Mandate.school_year == school_year,
        )
    ).scalar_one_or_none()
    if duplicate is not None:
        raise AppError(
            "conflict",
            "Ce mandat existe déjà (même membre, rôle, pôle et année scolaire).",
            409,
        )

    # Enforce a single holder per school year for officer roles (cahier §8.7, §22.6).
    if _officer_conflict(db, type_=type_, school_year=school_year):
        raise AppError(
            "conflict",
            f"Un {_officer_label(type_).lower()} est déjà défini pour cette année scolaire.",
            409,
            {"school_year": school_year, "type": type_},
        )

    mandate = Mandate(
        member_id=member_id, type=type_, role=role, pole=pole_code, school_year=school_year
    )
    db.add(mandate)
    try:
        db.flush()
    except IntegrityError as exc:
        raise AppError("conflict", "Conflit lors de la création du mandat.", 409) from exc

    new_value: dict[str, Any] = {
        "member_id": str(member_id),
        "type": type_,
        "role": role,
        "pole": pole_code,
        "school_year": school_year,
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
    type_: str,
    title: str | None,
    pole_code: str,
    school_year: str,
    request: Request | None = None,
) -> Mandate:
    """Update every field of an existing mandate (cahier §15.3)."""
    type_ = validate_type(type_)
    school_year = validate_school_year(school_year)
    _resolve_pole(db, pole_code)

    mandate = db.get(Mandate, mandate_id)
    if mandate is None:
        raise AppError("not_found", "Mandat introuvable.", 404, {"mandate_id": str(mandate_id)})

    old_value: dict[str, Any] = {
        "member_id": str(mandate.member_id),
        "type": mandate.type,
        "role": mandate.role,
        "pole": mandate.pole,
        "school_year": mandate.school_year,
    }

    role = (title or "").strip() or _officer_label(type_)

    duplicate = db.execute(
        select(Mandate).where(
            Mandate.member_id == mandate.member_id,
            Mandate.role == role,
            Mandate.pole == pole_code,
            Mandate.school_year == school_year,
            Mandate.id != mandate_id,
        )
    ).scalar_one_or_none()
    if duplicate is not None:
        raise AppError(
            "conflict",
            "Ce mandat existe déjà (même membre, rôle, pôle et année scolaire).",
            409,
        )

    if _officer_conflict(db, type_=type_, school_year=school_year, exclude_id=mandate_id):
        raise AppError(
            "conflict",
            f"Un {_officer_label(type_).lower()} est déjà défini pour cette année scolaire.",
            409,
            {"school_year": school_year, "type": type_},
        )

    mandate.type = type_
    mandate.role = role
    mandate.pole = pole_code
    mandate.school_year = school_year
    try:
        db.flush()
    except IntegrityError as exc:
        raise AppError("conflict", "Conflit lors de la modification du mandat.", 409) from exc

    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="mandate.updated",
        resource_type="mandate",
        resource_id=mandate.id,
        old_value=old_value,
        new_value={
            "member_id": str(mandate.member_id),
            "type": type_,
            "role": role,
            "pole": pole_code,
            "school_year": school_year,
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
        raise AppError("not_found", "Mandat introuvable.", 404, {"mandate_id": str(mandate_id)})

    old_value: dict[str, Any] = {
        "member_id": str(mandate.member_id),
        "type": mandate.type,
        "role": mandate.role,
        "pole": mandate.pole,
        "school_year": mandate.school_year,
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

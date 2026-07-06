"""Mandate business logic (cahier §8.7, §15, §19.1, §22.6).

Key design notes (see ARCHITECTURE.md contract deviations for Agent D):

* ``mandates`` only has a ``role`` column (no separate ``type``/``title``). The request body's
  ``type``/``title`` (cahier §15.3) are mapped here to ``role = title or type``.
* There is no boolean/flag marking "this mandate is the presidency". A mandate is considered
  the association's *president* mandate for its school year when its ``role`` text, once
  lower-cased and stripped of accents, equals ``"president"`` or ``"presidente"`` (i.e. the
  caller passed ``title`` or ``type`` as some case/accent variant of "Président"/"Présidente").
  This lets ``GET /association/current-president`` reconstruct the president purely from
  stored data without needing a schema change.
* The "current" school year is the most recent ``school_year`` present in the ``mandates``
  table (string comparison works because the format is always ``YYYY-YYYY``). If no mandate
  exists at all, there is no current school year.
"""

from __future__ import annotations

import re
import unicodedata
import uuid
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import Mandate, Member, Pole
from app.services import audit

_SCHOOL_YEAR_RE = re.compile(r"^(\d{4})-(\d{4})$")
_PRESIDENT_LABELS = {"president", "presidente"}


def _strip_accents(text: str) -> str:
    return "".join(
        ch for ch in unicodedata.normalize("NFKD", text) if not unicodedata.combining(ch)
    )


def _normalize_role(text: str) -> str:
    return _strip_accents(text).strip().lower()


def is_president_role(role: str) -> bool:
    """True if ``role`` (accent/case-insensitive) marks the association's president."""
    return _normalize_role(role) in _PRESIDENT_LABELS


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


def _current_school_year(db: Session) -> str | None:
    stmt = select(Mandate.school_year).order_by(Mandate.school_year.desc()).limit(1)
    return db.execute(stmt).scalars().first()


def get_current_president(db: Session) -> tuple[Member, Mandate]:
    """Return ``(member, mandate)`` for the current president.

    Raises ``not_found`` if no mandate exists at all, or if the current school year has no
    mandate recognisable as the president (cahier §15.1: "si aucun président actuel n'est
    défini, retourner une erreur claire").
    """
    current_year = _current_school_year(db)
    if current_year is None:
        raise AppError("not_found", "Aucun mandat enregistré.", 404)

    mandates = (
        db.execute(select(Mandate).where(Mandate.school_year == current_year)).scalars().all()
    )
    presidents = [m for m in mandates if is_president_role(m.role)]

    if not presidents:
        raise AppError(
            "not_found",
            "Aucun président actuel défini.",
            404,
            {"school_year": current_year},
        )
    if len(presidents) > 1:
        # Should be prevented at creation time; guard against inconsistent data.
        raise AppError(
            "conflict",
            "Plusieurs présidents actuels détectés pour la même année scolaire.",
            409,
            {"school_year": current_year},
        )

    mandate = presidents[0]
    member = db.get(Member, mandate.member_id)
    if member is None:
        raise AppError("not_found", "Membre du mandat introuvable.", 404)
    return member, mandate


def get_current_board(db: Session) -> list[tuple[Member, Mandate]]:
    """Return ``[(member, mandate), ...]`` for every mandate of the current school year.

    Returns an empty list (not an error) when no mandate exists yet.
    """
    current_year = _current_school_year(db)
    if current_year is None:
        return []

    mandates = (
        db.execute(
            select(Mandate).where(Mandate.school_year == current_year).order_by(Mandate.role)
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


def create_mandate(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    member_id: uuid.UUID,
    type_: str | None,
    title: str | None,
    pole_code: str,
    school_year: str,
    request: Request | None = None,
) -> Mandate:
    """Create a mandate (cahier §15.3, §19.1, §22.6).

    Validates the school-year format/consistency, resolves the pole against the controlled
    list, rejects an exact duplicate (member_id/role/pole/school_year), enforces a single
    "current president" per school year, and records ``mandate.created``.
    """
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

    role = (title or type_ or "").strip()
    if not role:
        raise AppError("validation_error", "Le mandat doit avoir un rôle ('type' ou 'title').", 422)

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

    # Enforce a single current president per school year (cahier §8.7, §22.6).
    if is_president_role(role):
        siblings = (
            db.execute(select(Mandate).where(Mandate.school_year == school_year)).scalars().all()
        )
        if any(is_president_role(m.role) for m in siblings):
            raise AppError(
                "conflict",
                "Un président est déjà défini pour cette année scolaire.",
                409,
                {"school_year": school_year},
            )

    mandate = Mandate(member_id=member_id, role=role, pole=pole_code, school_year=school_year)
    db.add(mandate)
    try:
        db.flush()
    except IntegrityError as exc:
        raise AppError("conflict", "Conflit lors de la création du mandat.", 409) from exc

    new_value: dict[str, Any] = {
        "member_id": str(member_id),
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

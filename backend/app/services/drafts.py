"""The « brouillon serveur » shared by the bulk utilities (passation, import de membres).

Both utilities prepare a long, error-prone operation across several sittings, and both hold
that preparation server-side rather than in the browser: a single shared row, so any admin
can resume the work from any machine. The rules are the same on both sides, which is why
they live here rather than being restated per utility:

* **One draft at a time.** Saving replaces the stored one; should extra rows exist (a legacy
  state), the most recent wins and the others are dropped on the next save.
* **The payload is opaque UI state.** A draft may be arbitrarily incomplete — nothing is
  validated here, the strict validation belongs to the utility's preview/commit.
* **Saving is not an event.** The UI autosaves continuously, so the audited actions are the
  commit and the cancellation, never the save.
* **A completed draft is kept**, flagged by ``completed_at``, so the utility can reopen
  « au même point »; saving again clears the flag (the admin resumed the process).

A draft model is any :class:`~app.models.base.Base` carrying ``payload``, ``updated_by``,
``completed_at`` and ``updated_at`` — plus whatever describes its own subject (the target
mandate year, the imported file name), which the caller passes as ``fields``.
"""

from __future__ import annotations

import uuid
from typing import Any, Protocol

from sqlalchemy import select
from sqlalchemy.orm import Session


class Draft(Protocol):
    """What a draft model must carry; its own subject columns are passed as ``fields``."""

    payload: Any
    updated_by: Any
    completed_at: Any


def get_single[DraftT: Draft](db: Session, model: type[DraftT]) -> DraftT | None:
    """The single stored draft, or ``None``. Most recent wins if legacy extras exist."""
    return db.execute(
        select(model).order_by(model.updated_at.desc()).limit(1)  # type: ignore[attr-defined]
    ).scalar_one_or_none()


def save_single[DraftT: Draft](
    db: Session,
    model: type[DraftT],
    *,
    actor_member_id: uuid.UUID,
    payload: dict[str, Any],
    fields: dict[str, Any] | None = None,
) -> DraftT:
    """Store the in-progress preparation, replacing any previous draft (single-draft rule).

    ``fields`` are the model's own columns (``target_year``, ``file_name``…), set on the
    row whether it is created or reused.
    """
    rows = list(db.execute(select(model)).scalars().all())
    draft = rows[0] if rows else None
    for extra in rows[1:]:
        db.delete(extra)
    if draft is None:
        draft = model(**(fields or {}))  # type: ignore[call-arg]
        db.add(draft)
    else:
        for key, value in (fields or {}).items():
            setattr(draft, key, value)
        # A new save reopens a completed draft: the admin resumed the process.
        draft.completed_at = None
    draft.payload = payload
    draft.updated_by = actor_member_id
    db.flush()
    return draft


def delete_all[DraftT: Draft](db: Session, model: type[DraftT]) -> list[DraftT]:
    """Drop the stored draft(s) — « annuler le processus » / « repartir de zéro ».

    Returns the deleted rows (empty when there was none) so the caller can audit the
    cancellation with its own action name and the draft's own subject.
    """
    rows = list(db.execute(select(model)).scalars().all())
    for row in rows:
        db.delete(row)
    if rows:
        db.flush()
    return rows


def mark_completed[DraftT: Draft](
    db: Session, model: type[DraftT], completed_at: Any, *, purge_payload: bool = False
) -> DraftT | None:
    """Flag the stored draft as committed (kept, so the utility can reopen at that point).

    ``purge_payload`` empties the stored UI state while keeping the row and its own subject
    columns. A draft whose payload is a *copy of personal data* — the member import holds
    each recruit's name, e-mail, phone and birth date, straight from the CSV — has no reason
    to keep it once the members exist in their own table: the copy would otherwise sit in
    ``payload`` indefinitely, since nothing but an explicit « repartir de zéro » ever clears
    a draft. What survives (``completed_at``, the file name) is what the utility needs to
    say « cet import a déjà été mené à son terme » on reopening.

    Returns the draft, since a commit typically audits something it carries.
    """
    draft = get_single(db, model)
    if draft is not None:
        draft.completed_at = completed_at
        if purge_payload:
            draft.payload = {}
    return draft

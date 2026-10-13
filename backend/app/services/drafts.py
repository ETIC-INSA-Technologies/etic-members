"""The « brouillon serveur » shared by the bulk utilities (passation, import de membres).

Both utilities prepare a long, error-prone operation across several sittings, and both hold
that preparation server-side rather than in the browser: a single shared row, so any admin
can resume the work from any machine. The rules are the same on both sides, which is why
they live here rather than being restated per utility:

* **One draft at a time.** Guaranteed by the database, not by convention: the row carries a
  constant ``singleton`` column under a unique index, so two concurrent saves on an empty
  table cannot both insert (one of them gets a ``draft_conflict``). Everything reads the
  single row through :func:`get_single`.
* **The payload is opaque UI state.** A draft may be arbitrarily incomplete — nothing is
  validated here, the strict validation belongs to the utility's preview/commit.
* **Saving is not an event.** The UI autosaves continuously, so the audited actions are the
  commit and the cancellation, never the save.
* **A save carries the version it is based on** (optimistic locking). The UI autosaves every
  second or so; without a version, two admins preparing the same import would overwrite each
  other silently, forever, neither ever being told. A save whose ``version`` is not the one
  stored is refused (``draft_conflict``) and the client is handed the current version and the
  name of whoever wrote it, so it can offer to reload their work.
* **A completed draft is read-only.** ``completed_at`` marks a draft whose operation was
  carried through, and the commit *purges* the payload when it holds personal data (see
  :func:`mark_completed`). A save must therefore never write over it: the autosave of an
  admin whose tab stayed open would otherwise resurrect the purged data — and reopen a draft
  the database considers done. Such a save is refused (``draft_completed``); the utility
  offers to start a new process, which goes through :func:`delete_single`.

A draft model is any :class:`~app.models.base.Base` carrying ``payload``, ``updated_by``,
``completed_at``, ``version``, ``singleton`` and ``updated_at`` — plus whatever describes its
own subject (the target mandate year, the imported file name), which the caller passes as
``fields``.
"""

from __future__ import annotations

import uuid
from typing import Any, Protocol

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import Member


class Draft(Protocol):
    """What a draft model must carry; its own subject columns are passed as ``fields``."""

    payload: Any
    updated_by: Any
    completed_at: Any
    version: Any


def _author_label(db: Session, draft: Any) -> str | None:
    """Who last wrote the draft. A conflict names them: « brouillon modifié » says nothing,
    « Camille Durand vient de le modifier » tells the admin whose work they were about to
    overwrite, and whom to go and talk to."""
    if draft is None or draft.updated_by is None:
        return None
    author = db.get(Member, draft.updated_by)
    return author.display_label if author is not None else None


def _conflict(db: Session, draft: Any) -> AppError:
    current_version = draft.version if draft is not None else 0
    return AppError(
        "draft_conflict",
        "Ce brouillon a été modifié entre-temps par un autre administrateur : "
        "rechargez la page pour repartir de sa version.",
        409,
        {
            "current_version": current_version,
            "updated_by_label": _author_label(db, draft),
        },
    )


def get_single[DraftT: Draft](db: Session, model: type[DraftT]) -> DraftT | None:
    """The single stored draft, or ``None``.

    The ``order_by`` is not decoration: it is the definition of « the » draft, and every
    writer goes through this function so that reading and writing can never designate two
    different rows (they cannot even exist — see the unique index on ``singleton``).
    """
    return db.execute(
        select(model).order_by(model.updated_at.desc()).limit(1)  # type: ignore[attr-defined]
    ).scalar_one_or_none()


def save_single[DraftT: Draft](
    db: Session,
    model: type[DraftT],
    *,
    actor_member_id: uuid.UUID,
    payload: dict[str, Any],
    expected_version: int,
    fields: dict[str, Any] | None = None,
) -> DraftT:
    """Store the in-progress preparation, on top of the version the client actually read.

    ``expected_version`` is the ``version`` the client got from ``GET /…/draft`` — ``0`` when
    it found none. Anything else than the stored version means somebody else wrote in the
    meantime: the save is refused rather than silently winning. Returns the draft, carrying
    its **new** version.

    ``fields`` are the model's own columns (``target_year``, ``file_name``…), set on the
    row whether it is created or reused.

    Raises ``draft_completed`` (409) on a committed draft — see the module docstring: that
    branch is what keeps purged personal data purged — and ``draft_conflict`` (409) on a
    stale version, including the version race two concurrent creations lose in the database.
    """
    draft = get_single(db, model)

    if draft is not None and draft.completed_at is not None:
        raise AppError(
            "draft_completed",
            "Ce brouillon a déjà été mené à son terme : il ne peut plus être modifié. "
            "Repartez de zéro pour en préparer un nouveau.",
            409,
            {"completed_at": draft.completed_at.isoformat()},
        )

    current_version = draft.version if draft is not None else 0
    if current_version != expected_version:
        raise _conflict(db, draft)

    if draft is None:
        draft = model(**(fields or {}))  # type: ignore[call-arg]
        draft.payload = payload
        draft.updated_by = actor_member_id
        draft.version = 1
        db.add(draft)
        try:
            # Two admins opening the utility at the same time both read « no draft » and both
            # insert: the unique index on ``singleton`` is what stops the second one. Inside a
            # savepoint, so the session survives the violation and can report the winner.
            with db.begin_nested():
                db.flush()
        except IntegrityError:
            raise _conflict(db, get_single(db, model)) from None
        return draft

    for key, value in (fields or {}).items():
        setattr(draft, key, value)
    draft.payload = payload
    draft.updated_by = actor_member_id
    draft.version = current_version + 1
    db.flush()
    return draft


def delete_single[DraftT: Draft](db: Session, model: type[DraftT]) -> DraftT | None:
    """Drop the stored draft — « annuler le processus » / « repartir de zéro ».

    The one way out of a completed draft: it is also how the utility starts over after a
    commit, since :func:`save_single` refuses to write on one.

    Returns **the cancellation**, for the caller to audit with its own action name and the
    draft's own subject: the row when a preparation in progress was thrown away, ``None``
    when there was nothing to drop — or only the receipt of a process already carried
    through. Deleting a receipt cancels nothing: the operation happened, its own commit
    audited it, and all that was dropped is a line saying so (its payload is purged, see
    :func:`mark_completed`). Auditing that as a cancellation would deny the commit.

    The rule lives here rather than in each utility for the reason the module exists: it is
    the same on both sides, and the next utility inherits it instead of restating it.
    """
    # « Un seul brouillon » is a database invariant (unique index on ``singleton``), so this
    # deletes at most one row — the very one :func:`get_single` serves.
    draft = get_single(db, model)
    if draft is None:
        return None
    completed = draft.completed_at is not None
    db.delete(draft)
    db.flush()
    return None if completed else draft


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

    The purge is only final because :func:`save_single` refuses to write on a completed
    draft: an autosave from a tab left open elsewhere would otherwise put the data straight
    back, and clear ``completed_at`` while doing so.

    Returns the draft, since a commit typically audits something it carries.
    """
    draft = get_single(db, model)
    if draft is not None:
        draft.completed_at = completed_at
        if purge_payload:
            draft.payload = {}
    return draft

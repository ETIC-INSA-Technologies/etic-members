"""Forced backups (« Sauvegarder maintenant ») — the request queue and its lifecycle.

The API cannot take a backup itself: pg_dump and the media rsync run in the ``backup`` /
``media-backup`` containers, and the API mounts the backup volumes read-only. So the
button *queues* a run here (``request_run``) and the backup service — which already polls
the database every few seconds while waiting for its CRON tick — claims it on its next
poll (``claim_pending``, via ``app.maintenance.schedule wait``), runs its normal cycle and
reports the outcome (``finish``).

Consequences of that design, all handled here:

- the run is asynchronous: the button gets a ``pending`` row back and the page polls the
  backups overview until it reaches ``success``/``failed`` (a few seconds later);
- a service that is down (or a container killed mid-dump) would otherwise leave a row
  ``pending``/``running`` forever, disabling the button for good — ``sweep_stale`` fails
  such rows past ``_STALE_AFTER`` on every read and every new request;
- two admins clicking at once must not queue two dumps: a target with an active run
  refuses a new one (409).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import conflict
from app.models import BackupRun, Member
from app.services import audit

# The two things the "Sauvegardes" page can force, mapped to the setting key holding the
# cadence of the service that performs them (also the CLI's `wait` argument).
TARGETS: dict[str, str] = {
    "database": "db_backup_cron",
    "media": "media_backup_cron",
}

# A run that has not reached a terminal state within this delay is considered lost: the
# backup service never claimed it (container down), or died while running it.
_STALE_AFTER = timedelta(minutes=15)

_ACTIVE = ("pending", "running")


def sweep_stale(db: Session) -> None:
    """Fail any run stuck in a non-terminal state for longer than ``_STALE_AFTER``.

    Lazy (called from the reads and from ``request_run``) rather than scheduled: the only
    thing a stale row blocks is the button, so noticing it when someone looks is enough.
    """
    cutoff = datetime.now(UTC) - _STALE_AFTER
    stale = (
        db.execute(
            select(BackupRun)
            .where(BackupRun.status.in_(_ACTIVE))
            .where(BackupRun.created_at < cutoff)
        )
        .scalars()
        .all()
    )
    for run in stale:
        run.status = "failed"
        run.finished_at = datetime.now(UTC)
        run.message = (
            "Aucune réponse du service de sauvegarde dans le délai imparti "
            "(service arrêté ou interrompu)."
        )
    if stale:
        db.flush()


def latest_run(db: Session, target: str) -> BackupRun | None:
    """Most recent forced run for ``target`` (whatever its status), or None."""
    return db.execute(
        select(BackupRun)
        .where(BackupRun.target == target)
        .order_by(BackupRun.created_at.desc())
        .limit(1)
    ).scalar_one_or_none()


def request_run(
    db: Session,
    *,
    target: str,
    actor: Member,
    request: Request | None = None,
) -> BackupRun:
    """Queue a forced backup. Raises 409 if one is already pending/running for ``target``."""
    if target not in TARGETS:
        raise conflict("Cible de sauvegarde inconnue.", target=target)

    sweep_stale(db)

    active = (
        db.execute(
            select(BackupRun).where(BackupRun.target == target).where(BackupRun.status.in_(_ACTIVE))
        )
        .scalars()
        .first()
    )
    if active is not None:
        raise conflict(
            "Une sauvegarde est déjà en cours pour cette cible.",
            target=target,
            status=active.status,
        )

    run = BackupRun(target=target, status="pending", requested_by=actor.id)
    db.add(run)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="backup.run_requested",
        resource_type="backup",
        resource_id=run.id,
        new_value={"target": target},
        request=request,
    )
    return run


# --- Called by the backup services (app.maintenance.schedule), not by the API ---------


def claim_pending(db: Session, target: str) -> BackupRun | None:
    """Take ownership of the oldest pending run for ``target`` and mark it running.

    ``SKIP LOCKED`` so the two backup services (and a hypothetical second replica) can
    poll concurrently without ever claiming the same row twice.
    """
    stmt = (
        select(BackupRun)
        .where(BackupRun.target == target)
        .where(BackupRun.status == "pending")
        .order_by(BackupRun.created_at)
        .limit(1)
    )
    if db.get_bind().dialect.name == "postgresql":
        stmt = stmt.with_for_update(skip_locked=True)
    run = db.execute(stmt).scalar_one_or_none()
    if run is None:
        return None
    run.status = "running"
    run.started_at = datetime.now(UTC)
    db.commit()
    return run


def finish(db: Session, *, run_id: uuid.UUID, status: str, message: str | None = None) -> None:
    """Record the outcome reported by the backup service."""
    if status not in ("success", "failed"):
        raise ValueError(f"statut inconnu : {status}")
    run = db.get(BackupRun, run_id)
    if run is None:
        return
    run.status = status
    run.finished_at = datetime.now(UTC)
    run.message = message
    db.commit()


def run_summary(run: BackupRun | None) -> dict[str, Any] | None:
    """Shape a run for the API (``None`` when the target was never forced)."""
    if run is None:
        return None
    return {
        "id": run.id,
        "target": run.target,
        "status": run.status,
        "requested_at": run.created_at,
        "started_at": run.started_at,
        "finished_at": run.finished_at,
        "message": run.message,
    }

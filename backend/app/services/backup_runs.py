"""Historique des sauvegardes (forcées ET planifiées) — file d'attente et cycle de vie.

The API cannot take a backup itself: pg_dump and the media archive run in the ``backup``
container (``app.maintenance.backup``), the only one holding the PostgreSQL client and the
encryption key of the S3 bucket where every backup lives. So the button *queues* a run
here (``request_run``) and the backup service — which already polls the database every
few seconds while waiting for its CRON tick — claims it on its next poll
(``claim_pending``, via ``app.maintenance.schedule.wait_for_any``), runs its normal cycle
and reports the outcome (``finish``).

Consequences of that design, all handled here:

- the run is asynchronous: the button gets a ``pending`` row back and the page polls the
  backups overview until it reaches ``success``/``failed`` (a few seconds later);
- a service that is down (or a container killed mid-dump) would otherwise leave a row
  ``pending``/``running`` forever, disabling the button for good — ``sweep_stale`` fails
  such rows past ``_STALE_AFTER`` on every read and every new request;
- two admins clicking at once must not queue two dumps: a target with an active run
  refuses a new one (409).

Les sauvegardes **planifiées** (tick CRON) laissent désormais la MÊME trace que les
forcées : ``record_scheduled`` écrit une ligne terminale (``requested_by`` NULL = pas
d'humain derrière) et tout échec, forcé ou planifié, produit un ``ServerEvent`` critique.
Avant, un tick CRON qui échouait n'écrivait rien du tout : ni ligne, ni incident — la
sauvegarde planifiée pouvait tomber en panne des semaines sans que l'UI ne l'apprenne.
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
from app.services import audit, server_events

# The two things the "Sauvegardes" page can force, mapped to the setting key holding the
# cadence of the service that performs them (also the CLI's `wait` argument).
TARGETS: dict[str, str] = {
    "database": "db_backup_cron",
    "media": "media_backup_cron",
}

_TARGET_LABELS: dict[str, str] = {
    "database": "base de données",
    "media": "médias",
}

# A run that has not reached a terminal state within this delay is considered lost: the
# backup service never claimed it (container down), or died while running it.
#
# Une heure, pas quinze minutes : un cycle média forcé (purge + archive + chiffrement +
# envoi vers le bucket d'un stock chargé) dépasse facilement le quart d'heure, et le
# marquer « échoué » pendant qu'il tourne encore est un faux négatif qui décrédibilise
# toute la page. Le seul coût d'un délai plus long est un bouton désactivé plus longtemps
# quand le service est mort.
_STALE_AFTER = timedelta(minutes=60)

_ACTIVE = ("pending", "running")


def _record_failure_event(target: str, message: str) -> None:
    """Un échec de sauvegarde est un incident critique — visible dans « Gestion serveur »
    sans que quiconque ait à ouvrir l'onglet « Sauvegardes »."""
    _record_failure_event_labeled(target, _TARGET_LABELS.get(target, target), message)


def _record_failure_event_labeled(target: str, label: str, message: str) -> None:
    server_events.record(
        level="critical",
        source="backup",
        message=f"Échec de la sauvegarde ({label})",
        detail=message,
        context={"target": target},
    )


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
    message = (
        "Aucune réponse du service de sauvegarde dans le délai imparti "
        "(service arrêté ou interrompu)."
    )
    for run in stale:
        run.status = "failed"
        run.finished_at = datetime.now(UTC)
        run.message = message
    if stale:
        db.flush()
        for run in stale:
            _record_failure_event(run.target, message)


def latest_run(db: Session, target: str, *, finished: bool = False) -> BackupRun | None:
    """Most recent AGGREGATE run for ``target`` (whatever its status — or, with
    ``finished``, only a ``success``/``failed`` one), or None.

    Depuis la bascule ETIC Data, un cycle « database » laisse une ligne PAR base
    (``database_name`` renseigné) PLUS une ligne agrégée (``database_name`` NULL) portant
    le bilan du cycle complet. C'est cette dernière que le bouton « Sauvegarder
    maintenant » doit refléter : sans le filtre, la dernière ligne par base écrite (par
    ex. « globals : ok ») masquerait l'échec d'une autre base du même cycle.
    """
    query = (
        select(BackupRun).where(BackupRun.target == target).where(BackupRun.database_name.is_(None))
    )
    if finished:
        query = query.where(BackupRun.status.in_(("success", "failed")))
    return db.execute(query.order_by(BackupRun.created_at.desc()).limit(1)).scalar_one_or_none()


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


def claim_pending(db: Session, target: str) -> BackupRun | None:
    """Take ownership of the oldest pending run for ``target`` and mark it running.

    ``SKIP LOCKED`` so a hypothetical second replica of the backup service can poll
    concurrently without ever claiming the same row twice.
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
    """Record the outcome reported by the backup service (forced run)."""
    if status not in ("success", "failed"):
        raise ValueError(f"statut inconnu : {status}")
    run = db.get(BackupRun, run_id)
    if run is None:
        return
    run.status = status
    run.finished_at = datetime.now(UTC)
    run.message = message
    db.commit()
    if status == "failed":
        _record_failure_event(run.target, message or "Cause inconnue.")


def record_scheduled(
    db: Session,
    *,
    target: str,
    status: str,
    message: str | None = None,
    database_name: str | None = None,
    size_bytes: int | None = None,
    duration_seconds: float | None = None,
) -> BackupRun:
    """Enregistre l'issue d'une sauvegarde **planifiée** (tick CRON, sans demandeur humain).

    Sans cela, un tick CRON ne laissait AUCUNE trace : la page « Sauvegardes » n'affichait
    que les sauvegardes forcées, et une sauvegarde planifiée qui échouait ne produisait ni
    ligne, ni incident, ni alerte — seulement une ligne sur stderr que personne ne lit.
    La ligne est écrite déjà terminale (le run n'a jamais été « en attente ») et
    ``requested_by`` reste NULL, ce qui distingue une planifiée d'une forcée.

    Depuis la bascule sur l'instance ETIC Data, une exécution du service backup produit un
    dump PAR base (``BACKUP_DATABASES``) plus un dump des globals : chacun laisse sa propre
    ligne (``database_name`` = "eticmembers" / "eticdocs" / "globals"), avec la taille de
    l'artefact et sa durée — l'échec d'une base ne masque jamais le succès d'une autre.
    """
    if target not in TARGETS:
        raise ValueError(f"cible inconnue : {target}")
    if status not in ("success", "failed"):
        raise ValueError(f"statut inconnu : {status}")

    now = datetime.now(UTC)
    started_at = now
    if duration_seconds is not None and duration_seconds >= 0:
        started_at = now - timedelta(seconds=duration_seconds)
    run = BackupRun(
        target=target,
        status=status,
        requested_by=None,
        database_name=database_name,
        size_bytes=size_bytes,
        started_at=started_at,
        finished_at=now,
        message=message,
    )
    db.add(run)
    db.commit()
    if status == "failed":
        label = f"{_TARGET_LABELS.get(target, target)}" + (
            f" — base {database_name}" if database_name else ""
        )
        _record_failure_event_labeled(target, label, message or "Cause inconnue.")
    return run


def run_summary(run: BackupRun | None) -> dict[str, Any] | None:
    """Shape a run for the API (``None`` when the target was never forced)."""
    if run is None:
        return None
    return {
        "id": run.id,
        "target": run.target,
        "status": run.status,
        # None = run agrégé (toutes les bases) ou run média ; sinon la base concernée.
        "database_name": run.database_name,
        "size_bytes": run.size_bytes,
        "requested_at": run.created_at,
        "started_at": run.started_at,
        "finished_at": run.finished_at,
        "message": run.message,
    }

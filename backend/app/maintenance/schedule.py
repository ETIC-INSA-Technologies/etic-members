"""CLI the backup services use to read their live settings and wait for their turn.

The backup cadences (CRON) and retention counts are admin-editable: they live in the
``app_settings`` table, edited from the "Paramètres" page. So ``scripts/backup.sh`` and
``scripts/media_backup.sh`` must not bake a cadence into their environment — they ask
this module before every cycle instead, and a change made in the UI takes effect on the
next poll without a redeploy.

    python -m app.maintenance.schedule get    db_backup_max_count       # prints the value
    python -m app.maintenance.schedule wait   db_backup_cron [database] # blocks until due
    python -m app.maintenance.schedule finish <run_id> success|failed   # reports the outcome

``wait`` is a poor man's cron: it re-reads the expression every ``_POLL_SECONDS`` and
returns as soon as the current minute matches. Polling (rather than sleeping for a
computed duration) is what lets an admin shorten a weekly cadence and see it apply
today. The database is not a hard dependency of either command: when it is unreachable
we fall back to the ``.env`` default rather than take the backup service down with it.

Given a second argument (a backup *target*: ``database`` / ``media``), ``wait`` also
returns as soon as an admin forces a backup from the "Sauvegardes" page — the button
queues a row in ``backup_runs`` and the same poll claims it (services/backup_runs.py).
In that case the claimed run's id is printed on stdout, and the script is expected to
report the outcome back with ``finish``; a plain CRON tick prints nothing.
"""

from __future__ import annotations

import sys
import time
import uuid
from datetime import UTC, datetime

from app.core import cron
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.services import app_settings, backup_runs

logger = get_logger("maintenance.schedule")

# Must stay comfortably below 60s: a minute that is never sampled is a run that never
# happens. It also bounds how long a forced backup sits in the queue before the service
# notices it, hence the short value — the poll is two indexed reads, so this is cheap.
_POLL_SECONDS = 10.0


def effective(key: str) -> object:
    """Effective value of a setting, falling back to the ``.env`` default on DB error."""
    try:
        with SessionLocal() as db:
            return app_settings.get_value(db, key)
    except KeyError:
        raise
    except Exception as exc:  # noqa: BLE001 - a broken DB must not stop the backups
        default = app_settings.get_defaults()[key]
        logger.warning("settings: %s unreadable (%s) — using default %r", key, exc, default)
        return default


def _claim_forced_run(target: str) -> uuid.UUID | None:
    """Claim a backup an admin forced from the UI, if any is waiting."""
    try:
        with SessionLocal() as db:
            run = backup_runs.claim_pending(db, target)
            return run.id if run is not None else None
    except Exception as exc:  # noqa: BLE001 - a broken DB must not stop the scheduled backups
        logger.warning("backup_runs: cannot poll forced runs for %s (%s)", target, exc)
        return None


def wait_until_due(key: str, target: str | None = None) -> uuid.UUID | None:
    """Block until the CRON stored under ``key`` matches the current minute, or (when
    ``target`` is given) until an admin forces a backup of that target.

    Returns the id of the forced run that was claimed, or None for a plain CRON tick.

    The minute we start in is never a CRON trigger: a cycle that finishes in under a
    minute would otherwise fire again immediately on re-entering the wait. A forced run
    has no such guard — it is claimed exactly once, so it cannot repeat.
    """
    started_in = datetime.now(UTC).replace(second=0, microsecond=0)
    while True:
        if target is not None:
            run_id = _claim_forced_run(target)
            if run_id is not None:
                return run_id

        now = datetime.now(UTC).replace(second=0, microsecond=0)
        expr = str(effective(key))
        try:
            due = now != started_in and cron.matches(expr, now)
        except cron.CronError as exc:
            logger.warning("settings: %s is not a valid CRON (%s) — retrying", key, exc)
            due = False
        if due:
            return None
        time.sleep(_POLL_SECONDS)


def report(run_id: str, status: str, message: str | None = None) -> None:
    """Write back the outcome of a forced run (never fatal: the backup itself is done)."""
    try:
        with SessionLocal() as db:
            backup_runs.finish(db, run_id=uuid.UUID(run_id), status=status, message=message)
    except Exception as exc:  # noqa: BLE001
        logger.warning("backup_runs: cannot report run %s as %s (%s)", run_id, status, exc)


def main(argv: list[str]) -> int:
    if not argv or argv[0] not in ("get", "wait", "finish"):
        print(__doc__, file=sys.stderr)
        return 2
    command, args = argv[0], argv[1:]
    try:
        if command == "get":
            if len(args) != 1:
                print(__doc__, file=sys.stderr)
                return 2
            print(effective(args[0]))
        elif command == "wait":
            if not 1 <= len(args) <= 2:
                print(__doc__, file=sys.stderr)
                return 2
            target = args[1] if len(args) == 2 else None
            if target is not None and target not in backup_runs.TARGETS:
                print(f"cible inconnue : {target}", file=sys.stderr)
                return 2
            run_id = wait_until_due(args[0], target)
            if run_id is not None:
                print(run_id)  # the script passes it back to `finish`
        else:  # finish
            if len(args) not in (2, 3):
                print(__doc__, file=sys.stderr)
                return 2
            report(args[0], args[1], args[2] if len(args) == 3 else None)
    except KeyError:
        print(f"paramètre inconnu : {args[0]}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

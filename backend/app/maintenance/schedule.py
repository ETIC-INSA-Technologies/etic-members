"""CLI the backup services use to read their live settings and wait for their turn.

The backup cadences (CRON) and retention counts are admin-editable: they live in the
``app_settings`` table, edited from the "Paramètres" page. So ``scripts/backup.sh`` and
``scripts/media_backup.sh`` must not bake a cadence into their environment — they ask
this module before every cycle instead, and a change made in the UI takes effect on the
next poll without a redeploy.

    python -m app.maintenance.schedule get  db_backup_max_count   # prints the value
    python -m app.maintenance.schedule wait db_backup_cron        # blocks until due

``wait`` is a poor man's cron: it re-reads the expression every ``_POLL_SECONDS`` and
returns as soon as the current minute matches. Polling (rather than sleeping for a
computed duration) is what lets an admin shorten a weekly cadence and see it apply
today. The database is not a hard dependency of either command: when it is unreachable
we fall back to the ``.env`` default rather than take the backup service down with it.
"""

from __future__ import annotations

import sys
import time
from datetime import UTC, datetime

from app.core import cron
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.services import app_settings

logger = get_logger("maintenance.schedule")

# Must stay comfortably below 60s: a minute that is never sampled is a run that never
# happens. The DB round-trip is a single indexed read, so this is cheap.
_POLL_SECONDS = 20.0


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


def wait_until_due(key: str) -> None:
    """Block until the current minute matches the CRON expression stored under ``key``.

    The minute we start in is never a trigger: a cycle that finishes in under a minute
    would otherwise fire again immediately on re-entering the wait.
    """
    started_in = datetime.now(UTC).replace(second=0, microsecond=0)
    while True:
        now = datetime.now(UTC).replace(second=0, microsecond=0)
        expr = str(effective(key))
        try:
            due = now != started_in and cron.matches(expr, now)
        except cron.CronError as exc:
            logger.warning("settings: %s is not a valid CRON (%s) — retrying", key, exc)
            due = False
        if due:
            return
        time.sleep(_POLL_SECONDS)


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] not in ("get", "wait"):
        print(__doc__, file=sys.stderr)
        return 2
    command, key = argv
    try:
        if command == "get":
            print(effective(key))
        else:
            wait_until_due(key)
    except KeyError:
        print(f"paramètre inconnu : {key}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

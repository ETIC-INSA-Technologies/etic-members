"""CLI the backup services use to read their live settings and wait for their turn.

The backup cadences (CRON) and retention counts are admin-editable: they live in the
``app_settings`` table, edited from the "Paramètres" page. So ``scripts/backup.sh`` and
``scripts/media_backup.sh`` must not bake a cadence into their environment — they ask
this module before every cycle instead, and a change made in the UI takes effect on the
next poll without a redeploy.

    python -m app.maintenance.schedule get    db_backup_max_count            # prints the value
    python -m app.maintenance.schedule wait   db_backup_cron [database]      # blocks until due
    python -m app.maintenance.schedule finish <run_id> success|failed [msg]  # forced run outcome
    python -m app.maintenance.schedule record database success|failed [msg] \
        [--database eticmembers] [--size 12345] [--duration 3.2]             # per-base outcome

``record`` accepte depuis la bascule sur ETIC Data trois options facultatives, utilisées
par scripts/backup.sh pour tracer UN run PAR base dumpée (plus un pour les globals) :
``--database`` (eticmembers/eticdocs/globals), ``--size`` (octets de l'artefact) et
``--duration`` (secondes). Sans elles, la ligne reste un run global de la cible.

``wait`` is a poor man's cron: it re-reads the expression every ``_POLL_SECONDS`` and
returns as soon as the current minute matches. Polling (rather than sleeping for a
computed duration) is what lets an admin shorten a weekly cadence and see it apply
today. The database is not a hard dependency of either command: when it is unreachable
we fall back to the ``.env`` default rather than take the backup service down with it.

Given a second argument (a backup *target*: ``database`` / ``media``), ``wait`` also
returns as soon as an admin forces a backup from the "Sauvegardes" page — the button
queues a row in ``backup_runs`` and the same poll claims it (services/backup_runs.py).
In that case the claimed run's id is printed on stdout, and the script is expected to
report the outcome back with ``finish``; a plain CRON tick prints nothing — le script
appelle alors ``record``, qui écrit la MÊME trace (ligne ``backup_runs`` + ``ServerEvent``
critique en cas d'échec) pour une sauvegarde planifiée que pour une sauvegarde forcée.

**Tout ce qui est journalisé part sur stderr** (``core/logging``) : les scripts shell
capturent stdout (``MAX_COUNT="$(… get …)"``, ``RUN_ID="$(… wait …)"``). Ne jamais rien
écrire sur stdout ici en dehors de la valeur attendue.

La boucle d'attente sert aussi de **chien de garde** : toutes les
``_HEALTH_POLL_SECONDS``, elle contrôle la santé des DEUX cibles de sauvegarde et crée un
``ServerEvent`` critique en cas de retard, de dump tronqué ou de cadence impossible. Chaque
service surveille donc aussi celle de l'autre : un conteneur ``backup`` mort est signalé par
``media-backup``, sans qu'aucun administrateur n'ait à ouvrir la page.

Le chien de garde comme les ``ServerEvent`` supposent la base joignable — or c'est
précisément SA disparition (conteneur postgres arrêté, DNS, réseau) qui a déjà laissé ce
service boucler cinq jours en silence. D'où deux garde-fous qui n'en dépendent pas :
chaque échange réussi avec la base rafraîchit ``_HEARTBEAT_FILE``, dont le healthcheck
Docker des services backup/media-backup (docker-compose.yml) teste la fraîcheur — base
injoignable = conteneur UNHEALTHY, visible dans ``docker ps`` et l'UI Dokploy ; et au
rétablissement, une coupure plus longue que ``_OUTAGE_INCIDENT_SECONDS`` est enregistrée
en ``ServerEvent`` critique (pendant la coupure même, rien ne peut être persisté).
"""

from __future__ import annotations

import sys
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

from app.core import cron
from app.core.db import SessionLocal
from app.core.logging import configure_logging, get_logger
from app.services import app_settings, backup_runs, server_events

logger = get_logger("maintenance.schedule")

# Must stay comfortably below 60s: a minute that is never sampled is a run that never
# happens. It also bounds how long a forced backup sits in the queue before the service
# notices it, hence the short value — the poll is two indexed reads, so this is cheap.
_POLL_SECONDS = 10.0

# Le chien de garde est bien plus lourd qu'un poll (il vérifie l'intégrité des dumps) :
# une fois toutes les 10 minutes suffit largement pour une cadence hebdomadaire.
_HEALTH_POLL_SECONDS = 600.0

# Rafraîchi à chaque échange réussi avec la base ; le healthcheck des services backup et
# media-backup (docker-compose.yml) teste sa fraîcheur. Le chemin y est répété tel quel.
_HEARTBEAT_FILE = Path("/tmp/db-heartbeat")

# En deçà, une coupure est un simple redémarrage de postgres (redéploiement) : on la
# journalise sans en faire un incident. Au-delà, le rétablissement laisse un ``ServerEvent``
# critique — pendant la coupure elle-même, il n'y avait nulle part où l'écrire.
_OUTAGE_INCIDENT_SECONDS = 300.0

_db_down_since: datetime | None = None


def _db_reached() -> None:
    """Après chaque échange réussi avec la base : heartbeat, et bilan d'une coupure close."""
    global _db_down_since
    try:
        _HEARTBEAT_FILE.touch()
    except OSError:  # un heartbeat inécrivable ne doit pas arrêter les sauvegardes
        pass
    if _db_down_since is None:
        return
    since, _db_down_since = _db_down_since, None
    now = datetime.now(UTC)
    duration = _fmt_duration((now - since).total_seconds())
    logger.warning("base de nouveau joignable après %s d'indisponibilité", duration)
    if (now - since).total_seconds() >= _OUTAGE_INCIDENT_SECONDS:
        server_events.record(
            level="critical",
            source="backup",
            message="Base de données restée injoignable (service de sauvegarde)",
            detail=(
                f"Le service de sauvegarde n'a pas pu joindre la base entre "
                f"{since:%Y-%m-%d %H:%M} et {now:%Y-%m-%d %H:%M} (UTC), soit {duration}. "
                "Aucune sauvegarde planifiée ou forcée n'a pu s'exécuter pendant cette "
                "période — le contrôle « sauvegarde en retard » dira si un dump a été "
                "manqué. Cet incident n'est enregistré qu'au rétablissement : pendant la "
                "coupure, le conteneur était marqué UNHEALTHY (heartbeat périmé)."
            ),
        )


def _db_unreachable() -> None:
    global _db_down_since
    if _db_down_since is None:
        _db_down_since = datetime.now(UTC)


def _fmt_duration(seconds: float) -> str:
    days, rem = divmod(int(seconds) // 60, 1440)
    hours, minutes = divmod(rem, 60)
    parts = [f"{days} j"] if days else []
    if hours:
        parts.append(f"{hours} h")
    parts.append(f"{minutes} min")
    return " ".join(parts)


def effective(key: str) -> object:
    """Effective value of a setting, falling back to the ``.env`` default on DB error."""
    try:
        with SessionLocal() as db:
            value = app_settings.get_value(db, key)
        _db_reached()
        return value
    except KeyError:
        raise
    except Exception as exc:  # noqa: BLE001 - a broken DB must not stop the backups
        _db_unreachable()
        default = app_settings.get_defaults()[key]
        logger.warning("settings: %s unreadable (%s) — using default %r", key, exc, default)
        return default


def _claim_forced_run(target: str) -> uuid.UUID | None:
    """Claim a backup an admin forced from the UI, if any is waiting."""
    try:
        with SessionLocal() as db:
            run_id = None if (run := backup_runs.claim_pending(db, target)) is None else run.id
        _db_reached()
        return run_id
    except Exception as exc:  # noqa: BLE001 - a broken DB must not stop the scheduled backups
        _db_unreachable()
        logger.warning("backup_runs: cannot poll forced runs for %s (%s)", target, exc)
        return None


def _watchdog() -> None:
    """Contrôle de santé des sauvegardes, journalisé en incident (jamais fatal)."""
    try:
        from app.services import system as system_service

        with SessionLocal() as db:
            for message in system_service.check_backup_health(db, force=True):
                logger.error("watchdog: %s", message)
    except Exception as exc:  # noqa: BLE001 - le chien de garde ne doit jamais tuer la boucle
        logger.warning("watchdog: contrôle de santé impossible (%s)", exc)


def wait_until_due(key: str, target: str | None = None) -> uuid.UUID | None:
    """Block until the CRON stored under ``key`` matches the current minute, or (when
    ``target`` is given) until an admin forces a backup of that target.

    Returns the id of the forced run that was claimed, or None for a plain CRON tick.

    The minute we start in is never a CRON trigger: a cycle that finishes in under a
    minute would otherwise fire again immediately on re-entering the wait. A forced run
    has no such guard — it is claimed exactly once, so it cannot repeat.

    Une expression CRON impossible (« 0 0 30 2 * ») ferait tourner cette boucle à l'infini
    sans jamais rien déclencher. L'API la refuse désormais en 422 (``core.cron.validate``
    calcule une occurrence réelle), mais une valeur écrite à la main en base ou héritée
    d'un ``.env`` ne passe pas par là : on la détecte ici, on crie (incident critique), et
    on continue de sonder — la corriger dans « Paramètres » relance les sauvegardes sans
    redéploiement.
    """
    started_in = datetime.now(UTC).replace(second=0, microsecond=0)
    _watchdog()
    last_health = time.monotonic()
    while True:
        if target is not None:
            run_id = _claim_forced_run(target)
            if run_id is not None:
                return run_id

        now = datetime.now(UTC).replace(second=0, microsecond=0)
        expr = str(effective(key))
        try:
            due = now != started_in and cron.matches(expr, now)
            if not cron.is_reachable(expr):
                logger.error(
                    "settings: %s = %r ne se déclenche JAMAIS — aucune sauvegarde ne partira",
                    key,
                    expr,
                )
        except cron.CronError as exc:
            logger.warning("settings: %s is not a valid CRON (%s) — retrying", key, exc)
            due = False
        if due:
            return None

        if time.monotonic() - last_health >= _HEALTH_POLL_SECONDS:
            _watchdog()
            last_health = time.monotonic()
        time.sleep(_POLL_SECONDS)


def report(run_id: str, status: str, message: str | None = None) -> None:
    """Write back the outcome of a forced run (never fatal: the backup itself is done)."""
    try:
        with SessionLocal() as db:
            backup_runs.finish(db, run_id=uuid.UUID(run_id), status=status, message=message)
    except Exception as exc:  # noqa: BLE001
        logger.warning("backup_runs: cannot report run %s as %s (%s)", run_id, status, exc)


def record(
    target: str,
    status: str,
    message: str | None = None,
    *,
    database_name: str | None = None,
    size_bytes: int | None = None,
    duration_seconds: float | None = None,
) -> None:
    """Write the outcome of a **scheduled** (CRON) run: same trace as a forced one.

    Never fatal — the backup itself already happened (or already failed); losing its trace
    must not, in addition, take the backup service down.
    """
    try:
        with SessionLocal() as db:
            backup_runs.record_scheduled(
                db,
                target=target,
                status=status,
                message=message,
                database_name=database_name,
                size_bytes=size_bytes,
                duration_seconds=duration_seconds,
            )
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "backup_runs: cannot record scheduled %s run as %s (%s)", target, status, exc
        )


def main(argv: list[str]) -> int:
    # Sans elle, ce CLI journalisait via le handler de dernier recours de ``logging`` :
    # message nu, sans horodatage ni niveau, et surtout SANS le filtre de redaction
    # qu'exige le cahier (§18.6) — une erreur psycopg peut citer des morceaux de DSN.
    configure_logging()
    if not argv or argv[0] not in ("get", "wait", "finish", "record"):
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
        elif command == "record":
            # Options nommées d'abord (l'ordre des positionnels doit rester stable pour
            # scripts/backup.sh) : --database <nom>, --size <octets>, --duration <secondes>.
            database_name: str | None = None
            size_bytes: int | None = None
            duration_seconds: float | None = None
            positional: list[str] = []
            it = iter(args)
            for arg in it:
                if arg == "--database":
                    database_name = next(it, None)
                elif arg == "--size":
                    raw = next(it, "")
                    size_bytes = int(raw) if raw and raw.isdigit() else None
                elif arg == "--duration":
                    try:
                        duration_seconds = float(next(it, ""))
                    except ValueError:
                        duration_seconds = None
                else:
                    positional.append(arg)
            if len(positional) not in (2, 3):
                print(__doc__, file=sys.stderr)
                return 2
            if positional[0] not in backup_runs.TARGETS:
                print(f"cible inconnue : {positional[0]}", file=sys.stderr)
                return 2
            record(
                positional[0],
                positional[1],
                positional[2] if len(positional) == 3 else None,
                database_name=database_name,
                size_bytes=size_bytes,
                duration_seconds=duration_seconds,
            )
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

"""La boucle d'attente du service backup : cadences CRON vivantes, sauvegardes forcées,
chien de garde et heartbeat.

Les cadences (CRON) et les rétentions sont éditables par l'admin : elles vivent dans la table
``app_settings`` (page « Paramètres »). Le service backup (``app.maintenance.backup``) ne
fige donc rien dans son environnement : il redemande la valeur à chaque scrutin, et un
changement fait dans l'interface s'applique sans redéploiement.

``wait_for_any`` est un cron du pauvre : toutes les ``_POLL_SECONDS`` il relit chaque
expression et rend la main dès qu'une cible est due. Scruter (plutôt que dormir une durée
calculée) est ce qui permet à un admin de raccourcir une cadence hebdomadaire et de la voir
s'appliquer le jour même. Deux cibles (``database`` / ``media``) sont surveillées par la
MÊME boucle, dans le même conteneur :

- une occurrence n'est jamais perdue parce qu'un cycle tournait à ce moment-là : chaque clé
  retient la dernière occurrence honorée, et toute occurrence survenue depuis est due
  (« rattrapage ») — deux cadences réglées sur la même minute rendent donc deux cibles ;
- la minute où la boucle démarre n'est jamais un déclencheur (un cycle terminé en moins
  d'une minute repartirait sinon aussitôt), et une cadence CHANGÉE depuis « Paramètres »
  repart de l'instant du changement (pas de rattrapage d'une occurrence passée de la
  nouvelle cadence).

La boucle rend aussi la main dès qu'un admin force une sauvegarde depuis la page
« Sauvegardes » : le bouton met une ligne ``backup_runs`` en file, le même scrutin la
réclame (``services/backup_runs.claim_pending``) et rend son id, que le service clôt avec
``report`` ; un tick CRON, lui, se conclut par ``record`` — MÊME trace (ligne
``backup_runs`` + ``ServerEvent`` critique en cas d'échec) qu'une sauvegarde forcée.

La boucle sert enfin de **chien de garde** : toutes les ``_HEALTH_POLL_SECONDS`` elle
contrôle la santé des sauvegardes dans le bucket (``services/system.check_backup_health``)
et crée un ``ServerEvent`` critique en cas de retard, d'artefact incomplet, de cadence
impossible ou de bucket injoignable — sans qu'aucun administrateur n'ait à ouvrir la page.

Le chien de garde comme les ``ServerEvent`` supposent la base joignable — or c'est
précisément SA disparition (instance arrêtée, DNS, réseau) qui a déjà laissé ce service
boucler cinq jours en silence. D'où deux garde-fous qui n'en dépendent pas : chaque échange
réussi avec la base rafraîchit ``_HEARTBEAT_FILE``, dont le healthcheck Docker du service
(docker-compose.yml) teste la fraîcheur — base injoignable = conteneur UNHEALTHY, visible
dans ``docker ps`` et l'UI Dokploy ; et au rétablissement, une coupure plus longue que
``_OUTAGE_INCIDENT_SECONDS`` est enregistrée en ``ServerEvent`` critique (pendant la
coupure même, rien ne peut être persisté).
"""

from __future__ import annotations

import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app.core import cron
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.services import app_settings, backup_runs, server_events

logger = get_logger("maintenance.schedule")

# Borne le temps qu'une sauvegarde forcée passe en file avant que le service ne la
# remarque, d'où la valeur courte — c'est ce délai que voit l'admin qui vient de cliquer,
# pas la cadence CRON (une occurrence manquée est rattrapée, cf. ``_due_now``). Le scrutin
# est deux lectures indexées par cible : sonder souvent ne coûte rien.
_POLL_SECONDS = 10.0

# Le chien de garde liste le bucket : une fois toutes les 10 minutes suffit largement pour
# une cadence hebdomadaire.
_HEALTH_POLL_SECONDS = 600.0

# Rafraîchi à chaque échange réussi avec la base ; le healthcheck du service backup
# (docker-compose.yml) teste sa fraîcheur. Le chemin y est répété tel quel.
_HEARTBEAT_FILE = Path("/tmp/db-heartbeat")

# En deçà, une coupure est un simple redémarrage de postgres (redéploiement) : on la
# journalise sans en faire un incident. Au-delà, le rétablissement laisse un ``ServerEvent``
# critique — pendant la coupure elle-même, il n'y avait nulle part où l'écrire.
_OUTAGE_INCIDENT_SECONDS = 300.0

_db_down_since: datetime | None = None

# Par clé de cadence : dernière occurrence honorée (minute UTC) et expression vue au dernier
# scrutin. État de PROCESSUS : c'est ce qui permet le rattrapage d'une occurrence survenue
# pendant un cycle, d'un appel de ``wait_for_any`` au suivant.
_last_fired: dict[str, datetime] = {}
_last_expr: dict[str, str] = {}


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


def probe_db() -> bool:
    """La base répond-elle ? Un ``SELECT 1``, compté comme tout autre échange : en cas de
    succès il rafraîchit ``_HEARTBEAT_FILE`` (``_db_reached``). Sert au signal de vie
    sortant (``app.maintenance.heartbeat``) : même critère que le healthcheck Docker."""
    from sqlalchemy import text

    try:
        with SessionLocal() as db:
            db.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 - la cause est déjà suivie par _db_down_since
        _db_unreachable()
        return False
    _db_reached()
    return True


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


def _due_now(key: str, now: datetime) -> bool:
    """Une occurrence de la cadence ``key`` est-elle survenue depuis la dernière honorée ?

    Une expression CRON impossible (« 0 0 30 2 * ») ferait attendre à l'infini sans jamais
    rien déclencher. L'API la refuse désormais en 422 (``core.cron.validate`` calcule une
    occurrence réelle), mais une valeur écrite à la main en base ou héritée d'un ``.env`` ne
    passe pas par là : on la détecte ici, on crie (le chien de garde ouvre l'incident), et on
    continue de sonder — la corriger dans « Paramètres » relance les sauvegardes sans
    redéploiement.
    """
    expr = str(effective(key))
    if _last_expr.get(key) != expr:
        # Première lecture, ou cadence changée depuis « Paramètres » : on repart d'ici.
        _last_expr[key] = expr
        _last_fired[key] = now
    try:
        if not cron.is_reachable(expr):
            logger.error(
                "settings: %s = %r ne se déclenche JAMAIS — aucune sauvegarde ne partira",
                key,
                expr,
            )
            return False
        # Dernière occurrence ≤ maintenant (previous_occurrence est strictement « avant »).
        latest = cron.previous_occurrence(expr, now + timedelta(minutes=1))
    except cron.CronError as exc:
        logger.warning("settings: %s is not a valid CRON (%s) — retrying", key, exc)
        return False
    if latest > _last_fired[key]:
        _last_fired[key] = latest
        return True
    return False


def wait_for_any(
    specs: list[tuple[str | None, str]],
) -> list[tuple[str | None, uuid.UUID | None]]:
    """Bloque jusqu'à ce qu'au moins une cible soit due, et rend TOUTES celles qui le sont.

    ``specs`` : couples ``(cible, clé de cadence)`` — ``("database", "db_backup_cron")``…
    (cible ``None`` : cadence seule, sans file de sauvegardes forcées). Chaque entrée rendue
    porte l'id du run forcé réclamé, ou ``None`` pour un tick CRON.
    """
    _watchdog()
    last_health = time.monotonic()
    while True:
        due: list[tuple[str | None, uuid.UUID | None]] = []
        for target, key in specs:
            now = datetime.now(UTC).replace(second=0, microsecond=0)
            run_id = _claim_forced_run(target) if target is not None else None
            if run_id is not None:
                due.append((target, run_id))
                # Une sauvegarde forcée vaut l'occurrence planifiée de la même minute : pas
                # de second cycle juste derrière.
                if key in _last_expr:
                    _last_fired[key] = now
                continue
            if _due_now(key, now):
                due.append((target, None))
        if due:
            return due
        if time.monotonic() - last_health >= _HEALTH_POLL_SECONDS:
            _watchdog()
            last_health = time.monotonic()
        time.sleep(_POLL_SECONDS)


def wait_until_due(key: str, target: str | None = None) -> uuid.UUID | None:
    """Une seule cadence : bloque jusqu'à son occurrence (ou une sauvegarde forcée de
    ``target``). Rend l'id du run forcé réclamé, ou None pour un tick CRON."""
    return wait_for_any([(target, key)])[0][1]


def report(run_id: uuid.UUID | str, status: str, message: str | None = None) -> None:
    """Write back the outcome of a forced run (never fatal: the backup itself is done)."""
    try:
        with SessionLocal() as db:
            backup_runs.finish(db, run_id=uuid.UUID(str(run_id)), status=status, message=message)
        _db_reached()
    except Exception as exc:  # noqa: BLE001
        _db_unreachable()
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
    """Write the outcome of a **scheduled** (CRON) run — or of ONE base within a cycle
    (``database_name``) : same trace as a forced one.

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
        _db_reached()
    except Exception as exc:  # noqa: BLE001
        _db_unreachable()
        logger.warning(
            "backup_runs: cannot record scheduled %s run as %s (%s)", target, status, exc
        )

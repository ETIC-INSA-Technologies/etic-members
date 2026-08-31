"""Tests for the wait loop of the backup service (app.maintenance.schedule).

``wait_for_any`` is what actually makes an admin-set cadence fire, and ``effective`` is
what keeps a broken database from taking the backup service down with it.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from app.core.config import settings
from app.maintenance import schedule


class _FakeClock:
    """Stands in for ``datetime`` inside the module: advances only when we sleep."""

    def __init__(self, start: datetime) -> None:
        self.now_value = start

    def now(self, tz):  # noqa: ARG002 - mirrors datetime.now(UTC)
        return self.now_value

    def advance(self, seconds: float) -> None:
        self.now_value += timedelta(seconds=seconds)


@pytest.fixture
def clock(monkeypatch):
    fake = _FakeClock(datetime(2026, 7, 9, 12, 0, 30, tzinfo=UTC))
    monkeypatch.setattr(schedule, "datetime", fake)
    monkeypatch.setattr(schedule.time, "sleep", lambda s: fake.advance(s))
    return fake


@pytest.fixture(autouse=True)
def _isolated_db_state(tmp_path, monkeypatch):
    """Heartbeat sous tmp_path (pas le /tmp réel) et suivi de coupure remis à zéro."""
    monkeypatch.setattr(schedule, "_HEARTBEAT_FILE", tmp_path / "db-heartbeat")
    monkeypatch.setattr(schedule, "_db_down_since", None)
    monkeypatch.setattr(schedule, "_last_fired", {})
    monkeypatch.setattr(schedule, "_last_expr", {})


def test_wait_skips_the_minute_it_started_in(clock, monkeypatch):
    """A cycle finishing inside its own trigger minute must not immediately re-fire.

    Starting at 12:00:30 under an every-minute cadence, ``wait`` must ignore 12:00 (the
    run that just happened) and return at 12:01.
    """
    monkeypatch.setattr(schedule, "effective", lambda key: "* * * * *")

    schedule.wait_until_due("db_backup_cron")

    assert clock.now_value.replace(second=0, microsecond=0) == datetime(
        2026, 7, 9, 12, 1, tzinfo=UTC
    )


def test_wait_returns_on_the_scheduled_minute(clock, monkeypatch):
    monkeypatch.setattr(schedule, "effective", lambda key: "5 12 * * *")

    schedule.wait_until_due("db_backup_cron")

    assert clock.now_value.replace(second=0, microsecond=0) == datetime(
        2026, 7, 9, 12, 5, tzinfo=UTC
    )


def test_wait_picks_up_a_cadence_changed_while_it_waits(clock, monkeypatch):
    """The whole point of polling: an admin shortening the cadence applies today."""
    stored = {"value": "0 3 1 1 *"}  # yearly — would not fire for months
    monkeypatch.setattr(schedule, "effective", lambda key: stored["value"])

    original_sleep = schedule.time.sleep

    def sleep_then_maybe_edit(seconds):
        original_sleep(seconds)
        if clock.now_value.minute == 2:
            stored["value"] = "3 12 * * *"  # admin switches to a daily 12:03 run

    monkeypatch.setattr(schedule.time, "sleep", sleep_then_maybe_edit)

    schedule.wait_until_due("db_backup_cron")

    assert clock.now_value.replace(second=0, microsecond=0) == datetime(
        2026, 7, 9, 12, 3, tzinfo=UTC
    )


def test_wait_tolerates_an_unparsable_stored_cadence(clock, monkeypatch):
    """A hand-edited row must not crash the service — it keeps polling until fixed."""
    stored = {"value": "clearly not a cron"}
    monkeypatch.setattr(schedule, "effective", lambda key: stored["value"])

    original_sleep = schedule.time.sleep

    def sleep_then_fix(seconds):
        original_sleep(seconds)
        if clock.now_value.minute == 2:
            stored["value"] = "* * * * *"

    monkeypatch.setattr(schedule.time, "sleep", sleep_then_fix)

    schedule.wait_until_due("db_backup_cron")

    assert clock.now_value >= datetime(2026, 7, 9, 12, 2, tzinfo=UTC)


def test_effective_falls_back_to_the_env_default_when_the_db_is_unreachable(monkeypatch):
    def boom():
        raise RuntimeError("connection refused")

    monkeypatch.setattr(schedule, "SessionLocal", boom)

    assert schedule.effective("db_backup_cron") == settings.BACKUP_DB_CRON
    assert schedule.effective("db_backup_max_count") == settings.BACKUP_MAX_COUNT


def test_effective_rejects_an_unknown_key():
    with pytest.raises(KeyError):
        schedule.effective("nope")


def test_wait_returns_at_once_when_an_admin_forces_a_backup(clock, monkeypatch):
    """« Sauvegarder maintenant » must not wait for the CRON: the queued run is claimed on
    the very next poll, and its id is returned so the script can report the outcome."""
    from app.core.db import SessionLocal
    from app.models import BackupRun

    monkeypatch.setattr(schedule, "effective", lambda key: "0 3 1 1 *")  # yearly — never here

    session = SessionLocal()
    run = BackupRun(target="database", status="pending")
    session.add(run)
    session.commit()
    run_id = run.id
    session.close()

    assert schedule.wait_until_due("db_backup_cron", "database") == run_id
    # Claimed, so a second wait on the same target does not re-run it.
    session = SessionLocal()
    assert session.get(BackupRun, run_id).status == "running"
    session.close()


def test_a_successful_db_read_touches_the_heartbeat(tmp_path):
    """C'est ce fichier que le healthcheck Docker des services de sauvegarde surveille :
    sans battement, base injoignable = conteneur unhealthy (docker-compose.yml)."""
    schedule.effective("db_backup_cron")

    assert (tmp_path / "db-heartbeat").exists()


def test_an_unreachable_db_leaves_the_heartbeat_stale(tmp_path, monkeypatch):
    def boom():
        raise RuntimeError("failed to resolve host 'postgres'")

    monkeypatch.setattr(schedule, "SessionLocal", boom)

    schedule.effective("db_backup_cron")  # retombe sur le défaut, sans battre

    assert not (tmp_path / "db-heartbeat").exists()
    assert schedule._db_down_since is not None


def _flaky_sessionlocal(monkeypatch):
    """SessionLocal cassable à la demande, pour simuler une coupure puis la fin de celle-ci."""
    real = schedule.SessionLocal
    state = {"broken": True}

    def maybe(*args, **kwargs):
        if state["broken"]:
            raise RuntimeError("failed to resolve host 'postgres'")
        return real(*args, **kwargs)

    monkeypatch.setattr(schedule, "SessionLocal", maybe)
    return state


def _open_backup_outage_events():
    from sqlalchemy import select

    from app.core.db import SessionLocal
    from app.models import ServerEvent

    with SessionLocal() as db:
        return (
            db.execute(
                select(ServerEvent)
                .where(ServerEvent.source == "backup")
                .where(ServerEvent.level == "critical")
                .where(ServerEvent.message.contains("injoignable"))
            )
            .scalars()
            .all()
        )


def test_a_long_outage_becomes_a_critical_event_on_recovery(monkeypatch):
    """La panne du 09/07/2026 : pendant la coupure rien ne peut être persisté, c'est donc
    le RETOUR de la base qui doit laisser l'incident — durée comprise — dans l'UI."""
    state = _flaky_sessionlocal(monkeypatch)

    schedule.effective("db_backup_cron")  # premier échec : ouvre la coupure
    monkeypatch.setattr(
        schedule, "_db_down_since", datetime.now(UTC) - timedelta(days=4, minutes=30)
    )
    state["broken"] = False
    schedule.effective("db_backup_cron")  # rétablissement

    events = _open_backup_outage_events()
    assert len(events) == 1
    assert "4 j" in events[0].detail
    assert schedule._db_down_since is None  # la coupure est soldée, pas re-signalée


def test_a_postgres_restart_is_not_worth_an_incident(monkeypatch):
    """Un redémarrage de postgres (redéploiement) coupe la base quelques secondes : cela
    doit se journaliser, pas encombrer la vue des erreurs serveur d'un faux incident."""
    state = _flaky_sessionlocal(monkeypatch)

    schedule.effective("db_backup_cron")
    state["broken"] = False
    schedule.effective("db_backup_cron")

    assert _open_backup_outage_events() == []
    assert schedule._db_down_since is None


def test_wait_ignores_forced_runs_of_the_other_target(clock, monkeypatch):
    """The db and media services poll the same table: neither may steal the other's run."""
    from app.core.db import SessionLocal
    from app.models import BackupRun

    monkeypatch.setattr(schedule, "effective", lambda key: "* * * * *")

    session = SessionLocal()
    session.add(BackupRun(target="media", status="pending"))
    session.commit()
    session.close()

    # Returns on the CRON tick (None), not on the media run.
    assert schedule.wait_until_due("db_backup_cron", "database") is None


def test_wait_for_any_returns_every_target_due_in_the_same_minute(clock, monkeypatch):
    """Les deux cadences (bases, médias) sont servies par la MÊME boucle : réglées sur la
    même minute, elles doivent rendre les DEUX cibles — pas la première seulement."""
    monkeypatch.setattr(schedule, "effective", lambda key: "5 12 * * *")

    due = schedule.wait_for_any([("database", "db_backup_cron"), ("media", "media_backup_cron")])

    assert due == [("database", None), ("media", None)]
    assert clock.now_value.replace(second=0, microsecond=0) == datetime(
        2026, 7, 9, 12, 5, tzinfo=UTC
    )


def test_an_occurrence_missed_during_a_long_cycle_is_caught_up(clock, monkeypatch):
    """Un cycle média de 3 min pendant lequel le tick « bases » survient : l'occurrence
    n'est pas perdue, elle est rendue au retour dans la boucle."""
    monkeypatch.setattr(schedule, "effective", lambda key: "2 12 * * *")

    assert schedule.wait_for_any([("database", "db_backup_cron")]) == [("database", None)]
    clock.advance(4 * 60)  # 12:06 — le cycle a duré 4 minutes, rien de nouveau : on attend
    stored = {"value": "2 12 * * *"}
    monkeypatch.setattr(schedule, "effective", lambda key: stored["value"])
    # Une occurrence survenue PENDANT un cycle (simulée : dernière honorée = 12:01) est due.
    schedule._last_fired["db_backup_cron"] = datetime(2026, 7, 9, 12, 1, tzinfo=UTC)
    assert schedule.wait_for_any([("database", "db_backup_cron")]) == [("database", None)]
    assert clock.now_value.replace(second=0, microsecond=0) == datetime(
        2026, 7, 9, 12, 6, tzinfo=UTC
    )


def test_a_cadence_changed_in_settings_starts_afresh(clock, monkeypatch):
    """Passer d'une cadence hebdomadaire à « tous les jours à 04:00 » un mercredi à midi ne
    doit PAS déclencher un cycle immédiat au titre du 04:00 déjà passé."""
    stored = {"value": "0 3 * * 0"}
    monkeypatch.setattr(schedule, "effective", lambda key: stored["value"])
    original_sleep = schedule.time.sleep

    def sleep_then_edit(seconds):
        original_sleep(seconds)
        if clock.now_value.minute == 1:
            stored["value"] = "0 4 * * *"
        if clock.now_value.minute == 3:
            stored["value"] = "4 12 * * *"

    monkeypatch.setattr(schedule.time, "sleep", sleep_then_edit)
    assert schedule.wait_until_due("db_backup_cron") is None
    assert clock.now_value.replace(second=0, microsecond=0) == datetime(
        2026, 7, 9, 12, 4, tzinfo=UTC
    )

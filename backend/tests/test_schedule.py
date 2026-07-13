"""Tests for the CLI the backup services call (app.maintenance.schedule).

``wait`` is what actually makes an admin-set cadence fire, and ``effective`` is what
keeps a broken database from taking the backup services down with it.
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

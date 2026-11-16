"""Signal de vie sortant du service backup (app.maintenance.heartbeat).

Le client HTTP (``httpx.get``) est toujours remplacé : aucun test ne sort sur le réseau.
"""

from __future__ import annotations

import logging
import threading
import time

import httpx
import pytest

from app.core.config import settings
from app.maintenance import backup, heartbeat, schedule

OK_URL = "https://supervision.example/api/push/jeton-secret-ok?status=up"
FAIL_URL = "https://supervision.example/api/push/jeton-secret-ko?status=down"


class _Http:
    """Remplace ``httpx.get`` : enregistre les appels, ou lève / répond / traîne à la demande."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.kwargs: list[dict] = []
        self.error: Exception | None = None
        self.status = 200
        self.delay = 0.0

    def __call__(self, url, **kwargs):
        self.calls.append(url)
        self.kwargs.append(kwargs)
        if self.delay:
            time.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return httpx.Response(self.status, request=httpx.Request("GET", url))


class _Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def http(monkeypatch):
    fake = _Http()
    monkeypatch.setattr(heartbeat.httpx, "get", fake)
    return fake


@pytest.fixture(autouse=True)
def _restore_http_log_levels():
    """Un Heartbeat actif relève les niveaux de httpx/httpcore : à rétablir après chaque test."""
    levels = {n: logging.getLogger(n).level for n in ("httpx", "httpcore")}
    yield
    for name, level in levels.items():
        logging.getLogger(name).setLevel(level)


@pytest.fixture
def started():
    """Les Heartbeat démarrés par un test sont arrêtés à sa fin, même en échec."""
    beats: list[heartbeat.Heartbeat] = []
    yield beats
    for hb in beats:
        hb.stop(timeout=2)


def _hb(*, url=OK_URL, fail_url=FAIL_URL, db_ok=lambda: True, clock=None, interval=300, **kw):
    return heartbeat.Heartbeat(
        url=url, fail_url=fail_url, interval=interval, db_ok=db_ok, clock=clock or _Clock(), **kw
    )


def _wait_for(predicate, timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        assert time.monotonic() < deadline, "condition jamais atteinte"
        time.sleep(0.005)


def _warning_count(caplog) -> int:
    return sum(1 for r in caplog.records if r.levelno == logging.WARNING)


# ── Désactivé ────────────────────────────────────────────────────────────────────────────


def test_without_the_variables_nothing_is_sent_whatever_happens(monkeypatch, http):
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_URL", "")
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_FAIL_URL", "")
    levels = {n: logging.getLogger(n).level for n in ("httpx", "httpcore")}
    threads = threading.active_count()

    hb = heartbeat.Heartbeat.from_settings()
    hb._db_ok = lambda: False
    hb.start()
    hb.backup_finished("database", False)
    hb.backup_finished("media", True)
    hb.evaluate()

    assert not hb.enabled
    assert settings.backup_heartbeat_problem() is None
    assert http.calls == []
    assert threading.active_count() == threads  # aucun fil lancé
    # Pas même les niveaux de journalisation de httpx : rien ne change.
    assert {n: logging.getLogger(n).level for n in levels} == levels


# ── Sain / échec ─────────────────────────────────────────────────────────────────────────


def test_db_ok_and_last_backup_ok_calls_the_ok_url_as_is(http):
    hb = _hb()

    hb.backup_finished("database", True)
    hb.evaluate()

    assert http.calls == [OK_URL]  # telle quelle, paramètres compris
    assert http.kwargs[0]["timeout"] == 5.0


def test_a_failed_backup_calls_the_fail_url_until_the_next_success(http):
    hb = _hb()

    hb.backup_finished("database", False)
    hb.evaluate()
    hb.evaluate()  # l'échec persiste d'un intervalle à l'autre
    hb.backup_finished("media", True)  # une AUTRE cible réussie n'efface rien
    hb.evaluate()
    hb.backup_finished("database", True)
    hb.evaluate()

    assert http.calls == [FAIL_URL, FAIL_URL, FAIL_URL, OK_URL]


def test_a_failed_backup_without_fail_url_sends_nothing_then_resumes(http):
    hb = _hb(fail_url="")

    hb.backup_finished("media", False)
    hb.evaluate()
    assert http.calls == []

    hb.backup_finished("media", True)
    hb.evaluate()
    assert http.calls == [OK_URL]


def test_an_unreachable_database_is_a_failure(http):
    db = {"ok": False}
    hb = _hb(db_ok=lambda: db["ok"])

    hb.evaluate()
    db["ok"] = True
    hb.evaluate()

    assert http.calls == [FAIL_URL, OK_URL]


def test_a_probe_that_raises_counts_as_unreachable(http):
    def boom():
        raise RuntimeError("sonde cassée")

    _hb(db_ok=boom).evaluate()

    assert http.calls == [FAIL_URL]


def test_probe_db_uses_the_db_heartbeat_check(tmp_path, monkeypatch):
    """Même critère que le healthcheck Docker : un échange réussi rafraîchit le fichier."""
    monkeypatch.setattr(schedule, "_db_down_since", None)
    assert schedule.probe_db() is True
    assert (tmp_path / "db-heartbeat").exists()

    (tmp_path / "db-heartbeat").unlink()

    def boom():
        raise RuntimeError("failed to resolve host 'postgres'")

    monkeypatch.setattr(schedule, "SessionLocal", boom)
    assert schedule.probe_db() is False
    assert not (tmp_path / "db-heartbeat").exists()
    assert schedule._db_down_since is not None


def test_a_restart_keeps_a_failure_on_record(http, monkeypatch):
    """Un redéploiement après un échec ne doit pas repasser au vert avant un succès."""
    schedule.record("media", "success", "ok")
    schedule.record("database", "failed", "pg_dump a échoué")
    assert heartbeat.failed_on_record() == {"database"}

    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_URL", OK_URL)
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_FAIL_URL", FAIL_URL)
    hb = heartbeat.Heartbeat.from_settings()
    hb._db_ok = lambda: True
    hb.evaluate()
    assert http.calls == [FAIL_URL]

    hb.backup_finished("database", True)  # le premier succès suivant lève l'échec
    hb.evaluate()
    assert http.calls == [FAIL_URL, OK_URL]


def test_unreadable_history_starts_without_known_failure(monkeypatch):
    def boom():
        raise RuntimeError("base injoignable")

    monkeypatch.setattr("app.core.db.SessionLocal", boom)

    assert heartbeat.failed_on_record() == set()


# ── Fil des envois ───────────────────────────────────────────────────────────────────────


def test_the_thread_sends_at_once_then_every_interval(http, started):
    hb = _hb(interval=0.02)
    started.append(hb)

    hb.start()

    _wait_for(lambda: len(http.calls) >= 3)
    assert set(http.calls) == {OK_URL}


def test_a_finished_backup_wakes_the_thread_at_once(http, started):
    hb = _hb(interval=3600)
    started.append(hb)
    hb.start()
    _wait_for(lambda: len(http.calls) == 1)

    hb.backup_finished("database", False)

    _wait_for(lambda: len(http.calls) == 2)  # sans attendre l'heure
    assert http.calls == [OK_URL, FAIL_URL]


def test_a_slow_send_never_holds_the_backups(http, started):
    """Un envoi qui traîne (DNS, serveur lent) se passe dans son fil : le cycle suivant n'attend
    pas, et le signal continue de battre pendant un cycle long."""
    http.delay = 0.3
    hb = _hb(interval=3600)
    started.append(hb)
    hb.start()
    _wait_for(lambda: len(http.calls) == 1)  # envoi en cours

    t0 = time.monotonic()
    hb.backup_finished("database", True)
    assert time.monotonic() - t0 < 0.1


# ── Robustesse de l'envoi ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "error",
    [httpx.ReadTimeout("timed out"), httpx.ConnectError("refused"), RuntimeError("inattendu")],
)
def test_a_send_error_never_reaches_the_backups(http, monkeypatch, error):
    """Timeout ou exception : rien ne remonte, aucune nouvelle tentative, le cycle suivant
    tourne et rend son propre résultat."""
    http.error = error
    hb = _hb()
    cycles: list[str] = []
    monkeypatch.setattr(
        backup, "run_database_cycle", lambda run_id=None: cycles.append("db") or True
    )
    monkeypatch.setattr(backup, "run_media_cycle", lambda run_id=None: cycles.append("m") or False)

    assert backup._run_cycle("database", None, hb) is True
    hb.evaluate()
    assert backup._run_cycle("media", None, hb) is False
    hb.evaluate()

    assert cycles == ["db", "m"]
    assert http.calls == [OK_URL, FAIL_URL]  # une tentative par évaluation, jamais de second


def test_the_thread_survives_failing_sends(http, started):
    http.error = httpx.ReadTimeout("timed out")
    hb = _hb(interval=0.02)
    started.append(hb)

    hb.start()

    _wait_for(lambda: len(http.calls) >= 3)
    assert hb._thread is not None and hb._thread.is_alive()


def test_repeated_send_errors_warn_at_most_once_per_hour(http, caplog):
    http.error = httpx.ConnectError("refused")
    clock = _Clock()
    hb = _hb(clock=clock, interval=60)
    caplog.set_level(logging.INFO, logger="maintenance.heartbeat")

    for _ in range(60):  # une erreur par minute, de 0 à 59 min
        hb.evaluate()
        clock.t += 60
    assert _warning_count(caplog) == 1

    hb.evaluate()  # une heure après le premier avertissement
    assert _warning_count(caplog) == 2

    http.error = None  # rétabli : on le dit, et la prochaine erreur se signale aussitôt
    clock.t += 60
    hb.evaluate()
    http.error = httpx.ConnectError("refused")
    clock.t += 60
    hb.evaluate()
    assert _warning_count(caplog) == 3


def test_a_non_2xx_answer_is_a_send_error(http, caplog):
    http.status = 404
    caplog.set_level(logging.WARNING, logger="maintenance.heartbeat")

    _hb().evaluate()

    assert "HTTP 404" in caplog.text


# ── Les URL ne sont jamais journalisées ──────────────────────────────────────────────────


def test_urls_never_appear_in_any_log(http, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_URL", OK_URL)
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_FAIL_URL", FAIL_URL)
    hb = heartbeat.Heartbeat.from_settings()
    clock = _Clock()
    hb._clock = clock
    hb._db_ok = lambda: True

    backup._announce_heartbeat(hb)
    hb.evaluate()
    hb.backup_finished("database", False)
    hb.evaluate()
    # Erreurs dont le texte cite l'URL (raise_for_status le ferait) : jamais recopiées.
    http.error = httpx.ConnectError(f"cannot connect to {OK_URL}")
    clock.t += 7200
    hb.backup_finished("database", True)
    hb.evaluate()
    http.error = None
    http.status = 500
    clock.t += 7200
    hb.evaluate()
    http.status = 200
    hb.evaluate()

    assert _warning_count(caplog) == 2  # il y a bien eu des journaux…
    for secret in ("jeton-secret", "supervision.example"):
        assert secret not in caplog.text  # …mais aucune URL, ni même son hôte


def test_an_active_heartbeat_silences_httpx_request_logs():
    """httpx journalise « HTTP Request: GET <url> » en INFO : le jeton y passerait."""
    logging.getLogger("httpx").setLevel(logging.NOTSET)
    logging.getLogger("httpcore").setLevel(logging.DEBUG)

    _hb()

    assert logging.getLogger("httpx").getEffectiveLevel() >= logging.WARNING
    assert logging.getLogger("httpcore").getEffectiveLevel() >= logging.WARNING


# ── Validation au démarrage ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize("name", ["BACKUP_HEARTBEAT_URL", "BACKUP_HEARTBEAT_FAIL_URL"])
@pytest.mark.parametrize(
    "value",
    [
        "ftp://supervision.example/jeton-secret",
        "supervision.example/jeton-secret",
        "https://",
        "https://:443/jeton-secret",
        "https://jeton-secret@/",
        "https://supervision.example:abc/jeton-secret",
    ],
)
def test_a_non_http_url_refuses_to_start_without_quoting_it(
    monkeypatch, capsys, caplog, name, value
):
    monkeypatch.setattr(settings, name, value)
    served: list[bool] = []
    monkeypatch.setattr(backup, "serve", lambda: served.append(True) or 0)
    monkeypatch.setattr(backup, "configure_logging", lambda: None)
    caplog.set_level(logging.DEBUG)

    code = backup.main(["run"])

    assert code == backup.EXIT_MISCONFIGURED
    assert served == []
    out = capsys.readouterr().out
    assert name in out and "http" in out
    assert "jeton-secret" not in out + caplog.text


def test_interval_below_sixty_seconds_is_refused(monkeypatch):
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_INTERVAL_SECONDS", 59)
    assert "BACKUP_HEARTBEAT_INTERVAL_SECONDS" in (settings.backup_heartbeat_problem() or "")
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_INTERVAL_SECONDS", 60)
    assert settings.backup_heartbeat_problem() is None


def test_valid_urls_start_the_service(monkeypatch):
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_URL", "http://kuma.local:3001/api/push/x")
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_FAIL_URL", "HTTPS://hc.example/x/fail")
    monkeypatch.setattr(backup, "serve", lambda: 0)
    monkeypatch.setattr(backup, "configure_logging", lambda: None)

    assert backup.main(["run"]) == backup.EXIT_OK


def test_check_ignores_the_heartbeat_settings(monkeypatch, capsys):
    """``backup check`` ne dépend pas du signal de vie, même mal réglé."""
    monkeypatch.setattr(settings, "BACKUP_HEARTBEAT_URL", "ftp://nope")
    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "")
    monkeypatch.setattr(backup, "configure_logging", lambda: None)

    assert backup.main(["check"]) == backup.EXIT_UNCONFIGURED

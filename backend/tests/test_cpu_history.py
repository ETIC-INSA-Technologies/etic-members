"""Historique de la charge processeur (services/cpu_history + /system/metrics/cpu-history)."""

from __future__ import annotations

import pytest

from app.services import cpu_history
from tests.conftest import auth_headers

# Un instant rond (multiple de 720 s, la tranche sur 24 h) : les tranches tombent juste.
NOW = 1_800_000_000.0 - (1_800_000_000 % 720)


@pytest.fixture(autouse=True)
def _vide():
    cpu_history.reset()
    yield
    cpu_history.reset()


@pytest.fixture
def charge(monkeypatch):
    """Fixe la charge relevée : ``charge(2.0)`` sur 4 cœurs = 50 %."""
    monkeypatch.setattr(cpu_history.os, "cpu_count", lambda: 4)

    def fixer(load: float) -> None:
        monkeypatch.setattr(cpu_history.os, "getloadavg", lambda: (load, 0.0, 0.0))

    return fixer


def test_releve_rapporte_au_nombre_de_coeurs(charge):
    charge(2.0)
    cpu_history.sample_once(now=NOW - 10)
    out = cpu_history.history(1, now=NOW)
    assert [(p["avg"], p["max"]) for p in out["points"]] == [(0.5, 0.5)]
    # Sur une heure, une tranche par relevé.
    assert out["bucket_seconds"] == cpu_history.SAMPLE_SECONDS


def test_tranches_moyenne_et_pic(charge):
    # Sur 24 h, tranches de 12 min : trois relevés dans la même tranche.
    for i, load in enumerate((1.0, 4.0, 1.0)):
        charge(load)
        cpu_history.sample_once(now=NOW - 700 + i * 30)
    out = cpu_history.history(24, now=NOW)
    assert out["bucket_seconds"] == 720
    assert len(out["points"]) == 1
    point = out["points"][0]
    assert point["avg"] == pytest.approx(0.5)
    # Le pic garde visible la saturation brève que la moyenne lisse.
    assert point["max"] == pytest.approx(1.0)
    # Daté au milieu de sa tranche [NOW - 720, NOW[.
    assert point["at"].timestamp() == NOW - 360


def test_points_bornes_a_la_fenetre(charge):
    charge(1.0)
    # Relevé tout au début d'une tranche entamée avant la fenêtre : son milieu tomberait
    # avant le début demandé.
    cpu_history.sample_once(now=NOW - 3600 + 1)
    cpu_history.sample_once(now=NOW - 1)
    points = cpu_history.history(1, now=NOW)["points"]
    assert all(NOW - 3600 <= p["at"].timestamp() <= NOW for p in points)


def test_ne_renvoie_que_la_fenetre_demandee(charge):
    charge(1.0)
    cpu_history.sample_once(now=NOW - 2 * 3600)
    cpu_history.sample_once(now=NOW - 60)
    assert len(cpu_history.history(1, now=NOW)["points"]) == 1
    assert len(cpu_history.history(3, now=NOW)["points"]) == 2


def test_au_plus_max_points(charge):
    charge(1.0)
    for i in range(cpu_history.RETENTION_HOURS * 3600 // cpu_history.SAMPLE_SECONDS):
        cpu_history.sample_once(now=NOW - i * cpu_history.SAMPLE_SECONDS)
    assert len(cpu_history.history(24, now=NOW)["points"]) <= cpu_history.MAX_POINTS + 1


def test_sans_charge_moyenne_rien_n_est_releve(monkeypatch):
    def indisponible():
        raise OSError

    monkeypatch.setattr(cpu_history.os, "getloadavg", indisponible)
    cpu_history.sample_once(now=NOW)
    assert cpu_history.read_loadavg() is None
    assert cpu_history.history(1, now=NOW)["points"] == []


def test_route_exige_le_droit_systeme(client, make_member):
    m = make_member()
    resp = client.get(
        "/api/v1/system/metrics/cpu-history", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 403


def test_route_renvoie_l_historique(client, make_member, grant_permission, charge):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)
    charge(3.0)
    cpu_history.sample_once()

    resp = client.get("/api/v1/system/metrics/cpu-history?hours=1", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["bucket_seconds"] == cpu_history.SAMPLE_SECONDS
    assert body["points"][-1]["avg"] == pytest.approx(0.75)

    assert client.get("/api/v1/system/metrics/cpu-history?hours=25", headers=h).status_code == 422
    assert client.get("/api/v1/system/metrics/cpu-history?hours=0", headers=h).status_code == 422

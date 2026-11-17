"""Sonde de santé : un seul chemin, ``GET /api/health`` (README « Supervision »)."""

from __future__ import annotations


def test_health_is_served_under_api(client):
    """Corps compact : la supervision et la CI cherchent leurs mots-clés tels quels."""
    resp = client.get("/api/health")

    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/json"
    assert resp.text == '{"status":"ok","database":"ok"}'


def test_there_is_no_other_health_path(client):
    assert client.get("/health").status_code == 404
    assert client.get("/api/v1/health").status_code == 404

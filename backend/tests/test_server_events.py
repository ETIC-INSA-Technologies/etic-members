"""Server-events (server error monitoring) tests."""

from __future__ import annotations

from app.services import server_events
from tests.conftest import auth_headers


def test_record_persists_and_redacts():
    eid = server_events.record(
        source="backup",
        level="critical",
        message="Sauvegarde échouée token=abc123secret",
        detail="traceback...",
        context={"job": "daily", "password": "hunter2"},
    )
    assert eid is not None

    from app.core.db import SessionLocal
    from app.models import ServerEvent

    session = SessionLocal()
    evt = session.get(ServerEvent, eid)
    assert evt.source == "backup"
    assert evt.level == "critical"
    # Sensitive substrings/keys are redacted.
    assert "abc123secret" not in evt.message
    assert evt.context["password"] == "[REDACTED]"
    assert evt.resolved is False
    session.close()


def test_record_invalid_level_falls_back_to_error():
    eid = server_events.record(source="task", level="bogus", message="oops")
    from app.core.db import SessionLocal
    from app.models import ServerEvent

    session = SessionLocal()
    assert session.get(ServerEvent, eid).level == "error"
    session.close()


def test_list_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/system-events", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_list_and_filter(client, make_member, grant_permission):
    grant_permission("membre", "logs.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    server_events.record(source="backup", level="critical", message="backup failed")
    server_events.record(source="exception", level="error", message="boom")

    resp = client.get("/api/v1/system-events", headers=h, params={"source": "backup"})
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) >= 1
    assert all(i["source"] == "backup" for i in items)


def test_resolve_flow(client, make_member, grant_permission):
    grant_permission("membre", "logs.read")
    m = make_member(groups=["membre"], first_name="Alice", last_name="Martin")
    h = auth_headers(m.google_sub, m.email)

    eid = server_events.record(source="exception", message="to resolve")

    resp = client.patch(f"/api/v1/system-events/{eid}/resolve", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["resolved"] is True
    assert body["resolved_by_label"] == "Alice Martin"

    # Only unresolved shown when filtering resolved=false.
    open_only = client.get("/api/v1/system-events", headers=h, params={"resolved": "false"})
    assert all(i["id"] != str(eid) for i in open_only.json()["items"])

    # Re-open.
    resp = client.patch(
        f"/api/v1/system-events/{eid}/resolve", headers=h, params={"resolved": "false"}
    )
    assert resp.json()["resolved"] is False


def test_resolve_requires_permission(client, make_member):
    """Without logs.read, the resolve mutation is forbidden."""
    m = make_member()
    h = auth_headers(m.google_sub, m.email)
    eid = server_events.record(source="exception", message="x")
    resp = client.patch(f"/api/v1/system-events/{eid}/resolve", headers=h)
    assert resp.status_code == 403


def test_unhandled_exception_is_recorded(app):
    """A 500 raised in a request is captured as a critical incident."""
    from starlette.testclient import TestClient

    from app.core.db import SessionLocal
    from app.models import ServerEvent

    before = SessionLocal()
    count_before = before.query(ServerEvent).filter_by(source="exception").count()
    before.close()

    # Register a route that raises, hitting the global unhandled handler.
    @app.get("/api/v1/_boom_test")
    def _boom():
        raise RuntimeError("kaboom")

    # raise_server_exceptions=False so the client returns the 500 envelope
    # instead of re-raising, letting the handler run to completion.
    boom_client = TestClient(app, raise_server_exceptions=False)
    resp = boom_client.get("/api/v1/_boom_test")
    assert resp.status_code == 500

    after = SessionLocal()
    count_after = after.query(ServerEvent).filter_by(source="exception").count()
    after.close()
    assert count_after == count_before + 1

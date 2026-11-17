"""Audit-log read endpoint tests (cahier §18.2, §22.7)."""

from __future__ import annotations

from tests.conftest import auth_headers


def test_audit_logs_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/audit-logs", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


def test_mutation_is_journaled_and_visible(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    create_resp = client.post(
        "/api/v1/poles", json={"code": "test_pole", "name": "Test Pole"}, headers=h
    )
    assert create_resp.status_code == 201

    resp = client.get("/api/v1/audit-logs", headers=h, params={"action": "pole.created"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] >= 1
    assert any(item["action"] == "pole.created" for item in body["items"])
    assert all(item["resource_type"] == "pole" for item in body["items"])


def test_audit_logs_filter_by_resource_type(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    client.post("/api/v1/poles", json={"code": "filter_pole", "name": "Filter Pole"}, headers=h)

    resp = client.get("/api/v1/audit-logs", headers=h, params={"resource_type": "pole"})
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) >= 1
    assert all(item["resource_type"] == "pole" for item in items)


def test_audit_logs_filter_by_actor(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    client.post("/api/v1/poles", json={"code": "actor_pole", "name": "Actor Pole"}, headers=h)

    resp = client.get("/api/v1/audit-logs", headers=h, params={"actor_member_id": str(m.id)})
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) >= 1
    assert all(item["actor_member_id"] == str(m.id) for item in items)


def test_audit_logs_pagination(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    for i in range(3):
        client.post(
            "/api/v1/poles", json={"code": f"page_pole_{i}", "name": f"Page Pole {i}"}, headers=h
        )

    resp = client.get("/api/v1/audit-logs", headers=h, params={"limit": 2, "offset": 0})
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["items"]) == 2
    assert body["limit"] == 2
    assert body["offset"] == 0


def test_audit_logs_no_secrets_leaked(client, make_member, grant_permission):
    """Log values are redacted at write time (services/audit.py); sanity check the
    read endpoint doesn't reintroduce any raw secret-shaped keys."""
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    client.post("/api/v1/poles", json={"code": "secret_pole", "name": "Secret Pole"}, headers=h)

    resp = client.get("/api/v1/audit-logs", headers=h)
    assert resp.status_code == 200
    for item in resp.json()["items"]:
        for blob in (item.get("old_value"), item.get("new_value")):
            if blob:
                assert "token" not in blob
                assert "secret" not in blob
                assert "password" not in blob


def test_audit_logs_resolve_human_labels(client, make_member, grant_permission):
    """The actor and resource are exposed as readable labels (name/role) alongside the
    raw ids, so the UI can keep ids in the detail view only."""
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"], first_name="Alice", last_name="Martin")
    h = auth_headers(m.google_sub, m.email)

    client.post("/api/v1/poles", json={"code": "label_pole", "name": "Label Pole"}, headers=h)

    resp = client.get("/api/v1/audit-logs", headers=h, params={"action": "pole.created"})
    assert resp.status_code == 200
    item = resp.json()["items"][0]
    assert item["actor_label"] == "Alice Martin"
    assert item["resource_label"] == "Label Pole"
    # Raw ids remain available for the detail view.
    assert item["actor_member_id"] == str(m.id)
    assert item["resource_id"]


def test_audit_logs_functional_actor_shows_role(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"], account_type="functional", first_name=None, last_name=None)
    # Give the functional account a role label.
    from app.core.db import SessionLocal
    from app.models import Member

    session = SessionLocal()
    session.query(Member).filter_by(id=m.id).update({"role": "Trésorier"})
    session.commit()
    session.close()

    h = auth_headers(m.google_sub, m.email)
    client.post("/api/v1/poles", json={"code": "func_pole", "name": "Func Pole"}, headers=h)

    resp = client.get("/api/v1/audit-logs", headers=h, params={"action": "pole.created"})
    assert resp.status_code == 200
    assert resp.json()["items"][0]["actor_label"] == "Trésorier"


def test_redact_structure_covers_every_sensitive_key():
    """One shared key list (core/logging.SENSITIVE_KEYS) drives every redaction sink, so
    a key added there is masked in audit logs and server incidents alike."""
    from app.core.logging import REDACTED, SENSITIVE_KEYS, redact_structure

    masked = redact_structure({key: "leak-me" for key in SENSITIVE_KEYS})
    assert all(value == REDACTED for value in masked.values())
    # Non-sensitive keys pass through; sensitive substrings inside strings are scrubbed.
    assert redact_structure({"name": "Alice"}) == {"name": "Alice"}
    assert redact_structure({"note": "token=leak123"}) == {"note": f"token={REDACTED}"}


def test_audit_record_redacts_cookie_and_secret_hash(db):
    """Regression: the audit writer used to keep its own key list, which had drifted and
    left `cookie` unmasked in old_value/new_value."""
    from app.models import Log
    from app.services import audit

    entry = audit.record(
        db,
        actor_member_id=None,
        action="test.redaction",
        resource_type="member",
        new_value={"cookie": "sess=abc", "secret_hash": "h", "first_name": "Alice"},
    )
    db.commit()

    stored = db.get(Log, entry.id)
    assert stored.new_value["cookie"] == "[REDACTED]"
    assert stored.new_value["secret_hash"] == "[REDACTED]"
    assert stored.new_value["first_name"] == "Alice"


def test_access_log_drops_successful_satellite_calls_only():
    """Satellite traffic (introspection, authz, directory) and health probes would flood
    `docker logs`: their successes are dropped, their errors and every other route kept."""
    import logging

    from app.core.logging import QuietSatelliteAccessFilter

    quiet = QuietSatelliteAccessFilter()

    def line(path: str, status: int) -> logging.LogRecord:
        return logging.LogRecord(
            "uvicorn.access",
            logging.INFO,
            __file__,
            0,
            '%s - "%s %s HTTP/%s" %d',
            ("1.2.3.4:5", "POST", path, "1.1", status),
            None,
        )

    assert not quiet.filter(line("/api/ext/v1/sso/introspect", 200))
    assert not quiet.filter(line("/api/ext/v1/authz/permissions?member_id=x", 200))
    assert not quiet.filter(line("/api/health", 200))
    assert quiet.filter(line("/api/health", 503))
    assert quiet.filter(line("/api/ext/v1/sso/token", 400))
    assert quiet.filter(line("/api/ext/v1/directory/members", 429))
    assert quiet.filter(line("/api/v1/members", 200))
    assert quiet.filter(line("/api/v1/auth/sso/authorize", 302))

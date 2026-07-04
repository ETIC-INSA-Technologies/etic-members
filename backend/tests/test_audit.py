"""Audit-log read endpoint tests (cahier §18.2, §22.7)."""

from __future__ import annotations

from tests.conftest import auth_headers


def test_audit_logs_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/audit-logs", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


def test_mutation_is_journaled_and_visible(client, make_member, grant_permission):
    grant_permission("membre", "settings.manage")
    grant_permission("membre", "audit.read")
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
    grant_permission("membre", "settings.manage")
    grant_permission("membre", "audit.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    client.post("/api/v1/poles", json={"code": "filter_pole", "name": "Filter Pole"}, headers=h)

    resp = client.get("/api/v1/audit-logs", headers=h, params={"resource_type": "pole"})
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) >= 1
    assert all(item["resource_type"] == "pole" for item in items)


def test_audit_logs_filter_by_actor(client, make_member, grant_permission):
    grant_permission("membre", "settings.manage")
    grant_permission("membre", "audit.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    client.post("/api/v1/poles", json={"code": "actor_pole", "name": "Actor Pole"}, headers=h)

    resp = client.get("/api/v1/audit-logs", headers=h, params={"actor_member_id": str(m.id)})
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) >= 1
    assert all(item["actor_member_id"] == str(m.id) for item in items)


def test_audit_logs_pagination(client, make_member, grant_permission):
    grant_permission("membre", "settings.manage")
    grant_permission("membre", "audit.read")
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
    """AuditLog values are redacted at write time (services/audit.py); sanity check the
    read endpoint doesn't reintroduce any raw secret-shaped keys."""
    grant_permission("membre", "settings.manage")
    grant_permission("membre", "audit.read")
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


def test_audit_logs_has_no_mutation_routes(client, make_member, grant_permission):
    grant_permission("membre", "audit.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)
    resp = client.post("/api/v1/audit-logs", json={}, headers=h)
    assert resp.status_code == 405

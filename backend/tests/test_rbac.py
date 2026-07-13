"""RBAC + authorization tests (cahier §22.3, §22.5)."""

from __future__ import annotations

from app.core.db import SessionLocal
from app.services import rbac
from tests.conftest import auth_headers


def test_effective_permissions_union(make_member, grant_permission):
    # membre -> profile.read ; conseil_administration -> members.read, board.read
    grant_permission("membre", "eticmembers.profile.read")
    grant_permission("conseil_administration", "eticmembers.members.read")
    grant_permission("conseil_administration", "eticmembers.org.read")
    m = make_member(groups=["membre", "conseil_administration"])

    session = SessionLocal()
    try:
        perms = rbac.effective_permissions(session, m.id)
    finally:
        session.close()

    assert perms == {
        "eticmembers.profile.read",
        "eticmembers.members.read",
        "eticmembers.org.read",
    }


def test_effective_permissions_empty_for_no_groups(make_member):
    m = make_member()
    session = SessionLocal()
    try:
        assert rbac.effective_permissions(session, m.id) == set()
    finally:
        session.close()


def test_has_permission(make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])
    session = SessionLocal()
    try:
        assert rbac.has_permission(session, m.id, "eticmembers.profile.read") is True
        assert rbac.has_permission(session, m.id, "eticmembers.members.manage") is False
    finally:
        session.close()


def test_superadmin_wildcard_grants_every_permission(make_member, grant_permission):
    # The superadministrateur group carries the wildcard "*" permission.
    grant_permission("superadministrateur", "*")
    m = make_member(groups=["superadministrateur"])
    session = SessionLocal()
    try:
        assert rbac.is_superadmin(session, m.id) is True
        # Any permission check succeeds, even for codes never granted explicitly.
        assert rbac.has_permission(session, m.id, "eticmembers.members.manage") is True
        assert rbac.has_permission(session, m.id, "anything.at.all") is True
        assert rbac.superadmin_member_ids(session, [m.id]) == {m.id}
    finally:
        session.close()


def test_non_superadmin_not_flagged(make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])
    session = SessionLocal()
    try:
        assert rbac.is_superadmin(session, m.id) is False
        assert rbac.superadmin_member_ids(session, [m.id]) == set()
    finally:
        session.close()


def test_authz_check_endpoint(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.members.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    allowed = client.post(
        "/api/v1/authz/check", json={"permission": "eticmembers.members.read"}, headers=h
    )
    assert allowed.json() == {"allowed": True, "permission": "eticmembers.members.read"}

    denied = client.post(
        "/api/v1/authz/check", json={"permission": "eticmembers.members.manage"}, headers=h
    )
    assert denied.json() == {"allowed": False, "permission": "eticmembers.members.manage"}


def _guarded_app():
    """Minimal app exposing the same guarded resource under a read and a write method."""
    from fastapi import Depends, FastAPI
    from fastapi.testclient import TestClient

    from app.auth.deps import require_permission
    from app.core.errors import register_exception_handlers
    from app.models import Member

    app = FastAPI()
    register_exception_handlers(app)
    guard = require_permission("eticmembers.members.manage")

    @app.get("/protected")
    def read(current: Member = Depends(guard)):
        return {"ok": True}

    @app.post("/protected")
    def write(current: Member = Depends(guard)):
        return {"ok": True}

    return TestClient(app)


def _denials():
    from app.models import Log

    session = SessionLocal()
    try:
        return session.query(Log).filter_by(action="authz.denied").all()
    finally:
        session.close()


def test_require_permission_denies_and_audits_attempted_actions(make_member, grant_permission):
    tc = _guarded_app()
    m = make_member(groups=["membre"])  # no members.manage
    resp = tc.post("/protected", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.members.manage"

    denials = _denials()
    assert len(denials) == 1
    assert denials[0].new_value == {"required_permission": "eticmembers.members.manage"}


def test_repeated_denials_are_not_journalised_twice(make_member, grant_permission):
    """A denied client retries; the journal keeps the event, not one row per HTTP call."""
    tc = _guarded_app()
    m = make_member(groups=["membre"])
    for _ in range(3):
        assert tc.post("/protected", headers=auth_headers(m.google_sub, m.email)).status_code == 403

    assert len(_denials()) == 1


def test_denied_reads_are_not_journalised(make_member, grant_permission):
    """Pages the UI probes on every load must not flood the journal — only the 403 is sent."""
    tc = _guarded_app()
    m = make_member(groups=["membre"])
    for _ in range(3):
        assert tc.get("/protected", headers=auth_headers(m.google_sub, m.email)).status_code == 403

    assert _denials() == []


def test_require_permission_allows_holder(make_member, grant_permission):
    from fastapi import Depends, FastAPI
    from fastapi.testclient import TestClient

    from app.auth.deps import require_permission
    from app.core.errors import register_exception_handlers
    from app.models import Member

    grant_permission("membre", "eticmembers.members.manage")
    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/protected")
    def protected(current: Member = Depends(require_permission("eticmembers.members.manage"))):
        return {"ok": True}

    tc = TestClient(app)
    m = make_member(groups=["membre"])
    resp = tc.get("/protected", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200

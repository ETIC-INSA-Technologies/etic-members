"""RBAC + authorization tests (cahier §22.3, §22.5)."""

from __future__ import annotations

from app.core.db import SessionLocal
from app.services import rbac
from tests.conftest import auth_headers


def test_effective_permissions_union(make_member, grant_permission):
    # membre -> profile.read ; conseil_administration -> members.read, board.read
    grant_permission("membre", "eticmembers.profile.read")
    grant_permission("conseil_administration", "eticmembers.members.read")
    grant_permission("conseil_administration", "eticmembers.organization.read")
    m = make_member(groups=["membre", "conseil_administration"])

    session = SessionLocal()
    try:
        perms = rbac.effective_permissions(session, m.id)
    finally:
        session.close()

    assert perms == {
        "eticmembers.profile.read",
        "eticmembers.members.read",
        "eticmembers.organization.read",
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


def test_require_permission_denies_and_audits(make_member, grant_permission):
    from fastapi import Depends, FastAPI
    from fastapi.testclient import TestClient

    from app.auth.deps import require_permission
    from app.core.errors import register_exception_handlers
    from app.models import Log, Member

    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/protected")
    def protected(current: Member = Depends(require_permission("eticmembers.members.manage"))):
        return {"ok": True}

    tc = TestClient(app)
    m = make_member(groups=["membre"])  # no members.delete
    resp = tc.get("/protected", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.members.manage"

    session = SessionLocal()
    try:
        denials = session.query(Log).filter_by(action="authz.denied").all()
        assert len(denials) == 1
        assert denials[0].new_value == {"required_permission": "eticmembers.members.manage"}
    finally:
        session.close()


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


def test_permission_added_applies_to_group_members(make_member, grant_permission):
    m = make_member(groups=["membre"])
    session = SessionLocal()
    try:
        assert rbac.effective_permissions(session, m.id) == set()
    finally:
        session.close()

    grant_permission("membre", "eticmembers.members.read")
    session = SessionLocal()
    try:
        assert "eticmembers.members.read" in rbac.effective_permissions(session, m.id)
    finally:
        session.close()

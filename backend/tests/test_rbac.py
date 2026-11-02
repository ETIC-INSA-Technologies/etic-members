"""RBAC + authorization tests (cahier §22.3, §22.5)."""

from __future__ import annotations

import uuid
from types import SimpleNamespace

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


def test_no_escalation_by_seating_a_third_party_on_a_powerful_position(
    client, make_member, grant_permission, make_position
):
    """T2, position vector — a mandate hands its position's groups to its holder, so it is the
    same escalation as a direct group grant: create a member at one's own Gmail, seat it on a
    position carrying rights one lacks, log back in with it. ``org.manage`` is not a way to
    mint permissions one does not hold."""
    grant_permission("admin", "eticmembers.org.manage")
    grant_permission("admin", "eticmembers.members.manage")
    grant_permission("puissant", "eticmembers.system.manage")  # not is_system: no critical gate
    actor = make_member(groups=["admin"], email="admin@etic-insa.com")
    h = auth_headers(actor.google_sub, actor.email)

    decoy = client.post(
        "/api/v1/members",
        json={"email": "attacker.perso@gmail.com", "first_name": "A"},
        headers=h,
    ).json()
    pos = make_position(code="resp_si", groups=["puissant"])

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": decoy["id"],
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert resp.status_code == 403
    details = resp.json()["error"]["details"]
    assert details["reason"] == "grant_escalation"
    assert details["via"] == "position"
    assert details["missing_permissions"] == ["eticmembers.system.manage"]


# --------------------------------------------------------------------------- #
# Authority over a protected member, on the deferred (handover) path            #
# --------------------------------------------------------------------------- #


def _handover_admin(make_member, grant_permission):
    grant_permission("admin", "eticmembers.org.manage")
    grant_permission("admin", "eticmembers.members.manage")
    return make_member(groups=["admin"], email="passation@etic-insa.com")


def _superadmin(make_member, grant_permission, email):
    grant_permission("superadministrateur", "*")
    return make_member(groups=["superadministrateur"], email=email)


def _seat(member_id, position_id, mandate_year: str) -> None:
    from app.models import Mandate

    session = SessionLocal()
    try:
        session.add(
            Mandate(member_id=member_id, position_id=position_id, mandate_year=mandate_year)
        )
        session.commit()
    finally:
        session.close()


def _leave_plan(client, admin, victim, status: str = "disabled") -> dict:
    """A handover plan that schedules ``status`` for ``victim`` on the changeover day."""
    ctx = client.get(
        "/api/v1/mandate/handover/context", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    row = next(r for r in ctx["rows"] if r["member_id"] == str(victim.id))
    return {
        "target_year": ctx["next_year"],
        "decisions": [
            {
                "mandate_id": row["mandate_id"],
                "decision": "leave",
                "position_id": None,
                "planned_status": status,
            }
        ],
        "additions": [],
    }


def test_handover_cannot_schedule_the_disabling_of_a_superadmin(
    client, make_member, grant_permission, make_position
):
    """The deferred status changes are the handover's back door to ``set_status``: the sweeper
    that applies them months later has no actor, so nothing downstream can check who disabled
    whom. The authority is therefore verified at COMMIT time — and ``members.manage`` +
    ``org.manage`` must no more be able to disable a superadmin here than on /members."""
    admin = _handover_admin(make_member, grant_permission)
    _superadmin(make_member, grant_permission, "sa2@etic-insa.com")  # a spare: not the last one
    victim = _superadmin(make_member, grant_permission, "sa@etic-insa.com")
    pos = make_position(code="tresorier_ca", category="treasurer", pole="tresorerie")

    ctx = client.get(
        "/api/v1/mandate/handover/context", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    _seat(victim.id, pos.id, ctx["current_year"])

    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json=_leave_plan(client, admin, victim),
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "protected_member"

    session = SessionLocal()
    try:
        from app.models import ScheduledStatusChange

        assert session.query(ScheduledStatusChange).count() == 0
    finally:
        session.close()


def test_handover_cannot_schedule_the_disabling_of_the_last_superadmin(
    client, make_member, grant_permission, make_position
):
    """Even with the system-override authority: the liveness invariant (at least one active
    superadministrateur) holds for the deferred path too."""
    grant_permission("admin", "eticmembers.critical.manage")
    admin = _handover_admin(make_member, grant_permission)
    victim = _superadmin(make_member, grant_permission, "sa@etic-insa.com")
    pos = make_position(code="president_ca", category="president", pole="bureau")

    ctx = client.get(
        "/api/v1/mandate/handover/context", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    _seat(victim.id, pos.id, ctx["current_year"])

    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json=_leave_plan(client, admin, victim),
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "last_superadmin"


def test_handover_may_still_schedule_an_ordinary_departure(
    client, make_member, grant_permission, make_position
):
    """The guard is about protected members only: an ordinary leaver is still scheduled."""
    admin = _handover_admin(make_member, grant_permission)
    leaver = make_member(email="leaver@etic-insa.com")
    pos = make_position(code="charge_com", pole="com")

    ctx = client.get(
        "/api/v1/mandate/handover/context", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    _seat(leaver.id, pos.id, ctx["current_year"])

    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json=_leave_plan(client, admin, leaver, status="alumni"),
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["status_scheduled"] == 1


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


def test_invariant_4_check_is_serialized_on_postgresql(monkeypatch):
    """Two concurrent removals of the last two superadmins would each see the other as active:
    on PostgreSQL, a removal touching an active superadmin takes a transaction-scoped advisory
    lock, then re-reads the actives; any other removal (or a read-only preview) does not."""
    superadmin, other = uuid.uuid4(), uuid.uuid4()
    reads: list[int] = []
    monkeypatch.setattr(
        rbac, "active_superadmin_ids", lambda db, also=(): reads.append(1) or {superadmin}
    )
    executed: list[str] = []

    class _Session:
        def get_bind(self):
            return SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

        def execute(self, statement):
            executed.append(str(statement))

    assert rbac.superadmins_none_would_remain(_Session(), [superadmin]) == {superadmin}
    assert len(executed) == 1 and "pg_advisory_xact_lock" in executed[0]
    assert len(reads) == 2  # re-read under the lock

    executed.clear()
    assert rbac.superadmins_none_would_remain(_Session(), [other]) == set()
    assert rbac.superadmins_none_would_remain(_Session(), [superadmin], lock=False)
    assert executed == []

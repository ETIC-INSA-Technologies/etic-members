"""External authorization tests (``GET /api/ext/v1/authz/permissions``).

The route exists to answer one question — "what may this member do in my application?" —
for a satellite that identifies the member but holds *no user token*: a CRM card request
relayed by a third party carries neither cookie nor Bearer. The properties worth proving
are therefore (a) that no Bearer is involved anywhere in the flow, (b) that the answer is
bounded by the calling application's perimeter, which is the control that makes reading
someone else's rights acceptable at all, and (c) that a disabled member is a 200 with no
permissions rather than an error a satellite would render as a bug.
"""

from __future__ import annotations

import uuid

from sqlalchemy import event

from app.core.db import SessionLocal, engine
from app.models import Log
from tests.conftest import app_headers, attach_app_permission, auth_headers

AUTHZ_READ = "eticmembers.authz.read"

URL = "/api/ext/v1/authz/permissions"


def authz_app(make_app, *scopes: str):
    """A satellite app (no SSO needed) holding the given scopes."""
    app, secret = make_app(code="eticdocs", sso_enabled=False)
    for scope in scopes:
        attach_app_permission(app, scope)
    return app, secret


# --- Authentication & scopes -----------------------------------------------------


def test_requires_app_headers(client, make_member):
    member = make_member()
    assert client.get(URL, params={"member_id": str(member.id)}).status_code == 401


def test_rejects_wrong_secret(client, make_app, make_member):
    app, _ = authz_app(make_app, AUTHZ_READ)
    member = make_member()
    resp = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, "wrong-secret")
    )
    assert resp.status_code == 401


def test_requires_authz_scope(client, make_app, make_member):
    app, secret = make_app(code="eticdocs", sso_enabled=False)  # no scope attached
    member = make_member()
    resp = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == AUTHZ_READ


def test_directory_scope_does_not_grant_authz(client, make_app, make_member):
    """The two app scopes are distinct: reading the annuaire never reads rights."""
    app, secret = authz_app(make_app, "eticmembers.directory.read")
    member = make_member()
    resp = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 403


def test_member_bearer_token_is_not_app_auth(client, make_app, make_member):
    """A member session token never replaces the application headers (sealed APIs)."""
    authz_app(make_app, AUTHZ_READ)
    member = make_member()
    resp = client.get(
        URL,
        params={"member_id": str(member.id)},
        headers=auth_headers(member.google_sub, member.email),
    )
    assert resp.status_code == 401


def test_succeeds_with_no_bearer_anywhere(client, make_app, make_member, grant_permission):
    """The whole point of the route: application credentials alone, no Authorization header.

    Asserted explicitly rather than left to a fixture that happens not to set one — this is
    the property ETIC Docs depends on for a request relayed by HubSpot's servers.
    """
    app, secret = authz_app(make_app, AUTHZ_READ)
    grant_permission("redacteurs", "eticdocs.manage")
    member = make_member(groups=["redacteurs"])

    headers = app_headers(app, secret)
    assert "Authorization" not in headers
    assert not any(h.lower() == "authorization" for h in headers)

    resp = client.get(URL, params={"member_id": str(member.id)}, headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["member_id"] == str(member.id)
    assert body["status"] == "active"
    assert body["permissions"] == ["eticdocs.manage"]
    assert body["is_superadmin"] is False


# --- Application scoping ---------------------------------------------------------


def test_permissions_are_bounded_by_the_calling_application(
    client, make_app, make_member, grant_permission
):
    """Own-prefix codes come back; a code of another prefix, not attached to the caller,
    does not. This scoping is what makes reading a third party's rights acceptable."""
    app, secret = authz_app(make_app, AUTHZ_READ)
    grant_permission("redacteurs", "eticdocs.read")
    grant_permission("redacteurs", "eticdocs.manage")
    grant_permission("redacteurs", "eticmembers.members.manage")  # other prefix, not attached
    grant_permission("redacteurs", "cave.manage")  # another satellite's prefix
    member = make_member(groups=["redacteurs"])

    body = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, secret)
    ).json()
    assert body["permissions"] == ["eticdocs.manage", "eticdocs.read"]


def test_attached_foreign_prefix_is_returned(client, make_app, make_member, grant_permission):
    """A code from another prefix surfaces only once explicitly attached to the app."""
    app, secret = authz_app(make_app, AUTHZ_READ, "eticmembers.members.read")
    grant_permission("redacteurs", "eticmembers.members.read")
    member = make_member(groups=["redacteurs"])

    body = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, secret)
    ).json()
    assert body["permissions"] == ["eticmembers.members.read"]


def test_superadmin_wildcard_is_expanded_never_exposed(
    client, make_app, make_member, grant_permission
):
    app, secret = authz_app(make_app, AUTHZ_READ)
    grant_permission("superadministrateur", "*")
    grant_permission("redacteurs", "eticdocs.manage")  # exists => visible to the app
    sa = make_member(groups=["superadministrateur"])

    body = client.get(
        URL, params={"member_id": str(sa.id)}, headers=app_headers(app, secret)
    ).json()
    assert body["is_superadmin"] is True
    assert "*" not in body["permissions"]
    assert "eticdocs.manage" in body["permissions"]
    # The wildcard expands to the app's perimeter only, never the whole permission table.
    assert all(
        code.startswith("eticdocs.") or code == AUTHZ_READ for code in body["permissions"]
    )


def test_member_without_groups_has_no_permissions(client, make_app, make_member):
    app, secret = authz_app(make_app, AUTHZ_READ)
    member = make_member()

    body = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, secret)
    ).json()
    assert body["permissions"] == []
    assert body["is_superadmin"] is False


# --- Member resolution -----------------------------------------------------------


def test_unknown_member_is_404(client, make_app):
    app, secret = authz_app(make_app, AUTHZ_READ)
    resp = client.get(
        URL, params={"member_id": str(uuid.uuid4())}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 404


def test_non_uuid_member_id_is_422(client, make_app):
    app, secret = authz_app(make_app, AUTHZ_READ)
    resp = client.get(URL, params={"member_id": "not-a-uuid"}, headers=app_headers(app, secret))
    assert resp.status_code == 422


def test_missing_member_id_is_422(client, make_app):
    app, secret = authz_app(make_app, AUTHZ_READ)
    assert client.get(URL, headers=app_headers(app, secret)).status_code == 422


def test_disabled_member_is_200_with_no_permissions(
    client, make_app, make_member, grant_permission
):
    """A satellite must be able to print « compte désactivé » — a 403 would look like a bug."""
    app, secret = authz_app(make_app, AUTHZ_READ)
    grant_permission("redacteurs", "eticdocs.manage")
    member = make_member(groups=["redacteurs"], status="disabled")

    resp = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "disabled"
    assert body["permissions"] == []
    assert body["is_superadmin"] is False


def test_alumni_status_is_reported_with_their_permissions(
    client, make_app, make_member, grant_permission
):
    """``alumni`` is not disabled: the status is reported, the rights are computed as usual,
    and the satellite decides — that is why ``status`` is in the response at all."""
    app, secret = authz_app(make_app, AUTHZ_READ)
    grant_permission("redacteurs", "eticdocs.read")
    member = make_member(groups=["redacteurs"], status="alumni")

    body = client.get(
        URL, params={"member_id": str(member.id)}, headers=app_headers(app, secret)
    ).json()
    assert body["status"] == "alumni"
    assert body["permissions"] == ["eticdocs.read"]


# --- Audit -----------------------------------------------------------------------


def test_reads_leave_one_deduplicated_trace_per_member(client, make_app, make_member):
    app, secret = authz_app(make_app, AUTHZ_READ)
    first = make_member()
    second = make_member()
    headers = app_headers(app, secret)

    client.get(URL, params={"member_id": str(first.id)}, headers=headers)
    client.get(URL, params={"member_id": str(first.id)}, headers=headers)
    client.get(URL, params={"member_id": str(second.id)}, headers=headers)

    session = SessionLocal()
    try:
        logs = session.query(Log).filter_by(action="authz.read").all()
        assert len(logs) == 2  # one per (app, member), not one per HTTP call
        assert {log.new_value["member_id"] for log in logs} == {str(first.id), str(second.id)}
        assert all(log.application_id == app.id for log in logs)
        assert all(log.actor_member_id is None for log in logs)
    finally:
        session.close()


def test_trace_holds_beyond_ten_members_without_reading_the_journal(
    client, make_app, make_member
):
    """Regression: the former SQL dedup only compared the 10 latest rows sharing
    (application, action), so with more than 10 members browsing, every read wrote a row.
    The throttle is keyed by member and never SELECTs ``logs``."""
    app, secret = authz_app(make_app, AUTHZ_READ)
    members = [make_member() for _ in range(12)]
    headers = app_headers(app, secret)

    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    try:
        for _ in range(3):
            for member in members:
                resp = client.get(URL, params={"member_id": str(member.id)}, headers=headers)
                assert resp.status_code == 200
    finally:
        event.remove(engine, "before_cursor_execute", _record)

    session = SessionLocal()
    try:
        assert session.query(Log).filter_by(action="authz.read").count() == 12
    finally:
        session.close()
    log_reads = [
        s for s in statements if s.lstrip().upper().startswith("SELECT") and "logs" in s.lower()
    ]
    assert log_reads == []

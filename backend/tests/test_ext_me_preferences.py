"""Interface preferences (theme) on the external API, shared across the suite.

``GET /api/ext/v1/me`` serves them, ``PATCH /api/ext/v1/me/preferences`` writes them on the
connected member's own account: the same value the admin reads and writes through
``/api/v1/me/preferences``, so a theme chosen in one application follows the member everywhere.
"""

from __future__ import annotations

import pytest

from app.core.db import SessionLocal
from app.models import Log, Member
from tests.conftest import app_headers, auth_headers
from tests.test_ext_me_link import login
from tests.test_sso import obtain_code, redeem

pytestmark = pytest.mark.usefixtures("sso_secrets")


def ext_headers(app, secret, token) -> dict[str, str]:
    return {**app_headers(app, secret), "Authorization": f"Bearer {token}"}


def set_preferences(client, app, secret, token, body):
    return client.patch(
        "/api/ext/v1/me/preferences", json=body, headers=ext_headers(app, secret, token)
    )


def ext_theme(client, app, secret, token) -> str:
    resp = client.get("/api/ext/v1/me", headers=ext_headers(app, secret, token))
    return resp.json()["preferences"]["theme"]


def stored_theme(member_id) -> str:
    session = SessionLocal()
    try:
        return session.get(Member, member_id).theme
    finally:
        session.close()


def login_again(client, member, app, secret) -> str:
    """A second SSO login of the same member, on another application."""
    code = obtain_code(client, member, app_code=app.code)
    return redeem(client, app, secret, code).json()["access_token"]


def test_me_serves_the_account_theme(client, make_member, make_app):
    app, secret = make_app()
    _member, token = login(client, make_member, app, secret)
    assert ext_theme(client, app, secret, token) == "system"


def test_patch_writes_the_member_own_theme_without_any_scope(client, make_member, make_app):
    # No permission attached to the application: a display choice needs none.
    app, secret = make_app()
    member, token = login(client, make_member, app, secret)
    session = SessionLocal()
    try:
        logs_before = session.query(Log).count()
    finally:
        session.close()

    resp = set_preferences(client, app, secret, token, {"theme": "dark"})

    assert resp.status_code == 200, resp.text
    assert resp.json() == {"theme": "dark"}
    assert stored_theme(member.id) == "dark"
    # A display choice is not data: nothing in the audit journal.
    session = SessionLocal()
    try:
        assert session.query(Log).count() == logs_before
    finally:
        session.close()

    # An empty body changes nothing.
    resp = set_preferences(client, app, secret, token, {})
    assert resp.status_code == 200
    assert resp.json() == {"theme": "dark"}


def test_theme_is_shared_with_the_admin_and_other_apps(client, make_member, make_app):
    cave, cave_secret = make_app("cave")
    docs, docs_secret = make_app("docs")
    member, cave_token = login(client, make_member, cave, cave_secret)
    docs_token = login_again(client, member, docs, docs_secret)

    set_preferences(client, cave, cave_secret, cave_token, {"theme": "light"})

    assert ext_theme(client, docs, docs_secret, docs_token) == "light"
    admin_me = client.get("/api/v1/me", headers=auth_headers(member.google_sub, member.email))
    assert admin_me.json()["preferences"] == {"theme": "light"}


@pytest.mark.parametrize(
    "body",
    [{"theme": "sepia"}, {"theme": None, "accent": "red"}, {"language": "fr"}],
    ids=["unknown-theme", "unknown-field", "only-unknown-field"],
)
def test_rejects_unknown_values_and_fields(client, make_member, make_app, body):
    app, secret = make_app()
    member, token = login(client, make_member, app, secret)

    assert set_preferences(client, app, secret, token, body).status_code == 422
    assert stored_theme(member.id) == "system"


def test_requires_the_member_token_of_the_calling_app(client, make_member, make_app):
    app, secret = make_app("cave")
    other, other_secret = make_app("autreapp")
    member, token = login(client, make_member, app, secret)

    # Application credentials alone never write a member's account.
    resp = client.patch(
        "/api/ext/v1/me/preferences", json={"theme": "dark"}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 401
    # Another application presenting this member's token: not its audience.
    assert set_preferences(client, other, other_secret, token, {"theme": "dark"}).status_code == 401
    assert stored_theme(member.id) == "system"


def test_disabled_member_cannot_write(client, make_member, make_app):
    app, secret = make_app()
    member, token = login(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()

    resp = set_preferences(client, app, secret, token, {"theme": "dark"})

    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "member_disabled"
    assert stored_theme(member.id) == "system"

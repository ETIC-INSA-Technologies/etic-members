"""SSO tests: authorize → code → token → introspection, and the API/token boundaries.

Covers the full satellite login flow, every documented failure mode, the app-scoped
permission filtering (no cross-app leak, wildcard expansion) and the sealing between the
admin API (session tokens) and the external API (app tokens).
"""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from jose import jwt

from app.auth import app_tokens
from app.auth.google import TokenVerificationError
from app.auth.tokens import verify_token
from app.core.config import settings
from app.core.db import SessionLocal
from app.core.errors import AppError
from app.models import (
    Application,
    Log,
    Member,
    SsoAuthorizationCode,
)
from app.services import sso as sso_service
from tests.conftest import REDIRECT, app_headers, attach_app_permission, auth_headers

INTERNAL_SECRET = "unit-test-internal-secret"
SESSION_SECRET = "unit-test-session-secret"


@pytest.fixture(autouse=True)
def _secrets(monkeypatch):
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", INTERNAL_SECRET)
    monkeypatch.setattr(settings, "SESSION_SECRET", SESSION_SECRET)


def authorize(client, member, *, app_code="cave", redirect_uri=REDIRECT, state="xyz"):
    return client.post(
        "/api/v1/auth/sso/authorize",
        json={"app_code": app_code, "redirect_uri": redirect_uri, "state": state},
        headers=auth_headers(member.google_sub, member.email),
    )


def obtain_code(client, member, **kwargs) -> str:
    resp = authorize(client, member, **kwargs)
    assert resp.status_code == 200, resp.text
    query = parse_qs(urlsplit(resp.json()["redirect_url"]).query)
    return query["code"][0]


def redeem(client, app, secret, code, redirect_uri=REDIRECT):
    return client.post(
        "/api/ext/v1/sso/token",
        json={"code": code, "redirect_uri": redirect_uri},
        headers=app_headers(app, secret),
    )


def introspect(client, app, secret, token):
    return client.post(
        "/api/ext/v1/sso/introspect", json={"token": token}, headers=app_headers(app, secret)
    )


# --- Happy path ----------------------------------------------------------------


def test_full_flow_authorize_token_introspect_me(client, make_member, make_app, grant_permission):
    app, secret = make_app()
    grant_permission("caveurs", "cave.stock.read")
    member = make_member(groups=["caveurs"])

    # 1. authorize: code + state in the redirect URL, towards the whitelisted URI.
    resp = authorize(client, member)
    assert resp.status_code == 200
    body = resp.json()
    assert body["app_name"] == "Cave"
    parts = urlsplit(body["redirect_url"])
    assert body["redirect_url"].startswith(REDIRECT + "?")
    query = parse_qs(parts.query)
    assert query["state"] == ["xyz"]
    code = query["code"][0]

    # 2. code → app token.
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 200
    token_body = resp.json()
    assert token_body["token_type"] == "Bearer"
    assert token_body["expires_in"] == settings.APP_TOKEN_TTL_SECONDS
    assert token_body["member"]["email"] == member.email
    token = token_body["access_token"]

    claims = jwt.get_unverified_claims(token)
    assert claims["iss"] == "etic-members-sso"
    assert claims["aud"] == "cave"
    assert claims["sub"] == str(member.id)
    assert claims["exp"] - claims["iat"] == settings.APP_TOKEN_TTL_SECONDS

    # 3. introspection: fresh identity + app-scoped permissions.
    resp = introspect(client, app, secret, token)
    assert resp.status_code == 200
    data = resp.json()
    assert data["active"] is True
    assert data["member_id"] == str(member.id)
    assert data["permissions"] == ["cave.stock.read"]
    assert data["is_superadmin"] is False
    assert data["app_code"] == "cave"

    # 4. /me on the external API.
    resp = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    me = resp.json()
    assert me["member_id"] == str(member.id)
    assert me["permissions"] == ["cave.stock.read"]
    assert [g["code"] for g in me["groups"]] == ["caveurs"]
    assert me["current_mandate"] is None
    assert "google_sub" not in me

    # 5. lightweight permissions endpoint.
    resp = client.get(
        "/api/ext/v1/me/permissions",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["permissions"] == ["cave.stock.read"]


def test_ext_me_includes_current_mandate_and_inherited_groups(
    client, make_member, make_app, make_position, db
):
    from app.models import Mandate
    from app.services.mandates import current_mandate_year

    app, secret = make_app()
    member = make_member()
    position = make_position(code="respo_cave", pole="cave_pole", groups=["bureau_cave"])
    session = SessionLocal()
    try:
        session.add(
            Mandate(
                member_id=member.id,
                position_id=position.id,
                mandate_year=current_mandate_year(session),
            )
        )
        session.commit()
    finally:
        session.close()

    code = obtain_code(client, member)
    token = redeem(client, app, secret, code).json()["access_token"]
    me = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    ).json()
    assert me["current_mandate"]["position"]["code"] == "respo_cave"
    assert me["current_mandate"]["pole"]["code"] == "cave_pole"
    assert [g["code"] for g in me["groups"]] == ["bureau_cave"]  # inherited, not direct


# --- display_name (libellé d'affichage) ------------------------------------------
# Le contrat SSO ne transporte ni ``role`` ni ``account_type`` : sans ``display_name``, un
# satellite ne pourrait pas nommer un compte fonctionnel (first_name/last_name NULL) et
# afficherait une chaîne vide. Ces tests fixent la règle sur les trois surfaces + le jeton.


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        pytest.param({}, "Test Member", id="person"),
        pytest.param(
            {"first_name": None, "last_name": None},
            "sans-nom@etic-insa.com",
            id="person-without-name-falls-back-to-email",
        ),
        pytest.param(
            {"account_type": "functional", "first_name": None, "last_name": None, "role": "DSI"},
            "DSI",
            id="functional-uses-its-role",
        ),
        pytest.param(
            {"account_type": "functional", "first_name": None, "last_name": None},
            "sans-nom@etic-insa.com",
            id="functional-without-role-falls-back-to-email",
        ),
    ],
)
def test_display_name_on_every_sso_surface(client, make_member, make_app, kwargs, expected):
    app, secret = make_app()
    member = make_member(email="sans-nom@etic-insa.com", **kwargs)

    token_body = redeem(client, app, secret, obtain_code(client, member)).json()
    assert token_body["member"]["display_name"] == expected

    token = token_body["access_token"]
    # Claim OIDC ``name`` : un satellite qui décode le jeton a le même libellé.
    assert jwt.get_unverified_claims(token)["name"] == expected

    data = introspect(client, app, secret, token).json()
    assert data["display_name"] == expected

    me = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    ).json()
    assert me["display_name"] == expected


def test_display_name_survives_exclude_none_on_introspection(client, make_member, make_app):
    """``/introspect`` est sérialisé en ``exclude_none`` : sur un compte fonctionnel,
    ``first_name``/``last_name`` disparaissent du JSON. ``display_name``, lui, n'est jamais
    nul — c'est ce qui en fait un champ sur lequel un satellite peut compter."""
    app, secret = make_app()
    member = make_member(
        account_type="functional", first_name=None, last_name=None, role="Responsable DSI"
    )

    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]
    data = introspect(client, app, secret, token).json()

    assert "first_name" not in data
    assert "last_name" not in data
    assert data["display_name"] == "Responsable DSI"


def test_display_name_follows_the_member_after_a_rename(client, make_member, make_app):
    """Le libellé du jeton est figé à l'émission (claim ``name``) ; l'introspection, elle,
    relit le membre — c'est la source de vérité pour l'affichage."""
    app, secret = make_app()
    member = make_member(first_name="Ada", last_name="Lovelace")

    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]
    assert introspect(client, app, secret, token).json()["display_name"] == "Ada Lovelace"

    session = SessionLocal()
    try:
        session.get(Member, member.id).last_name = "Byron"
        session.commit()
    finally:
        session.close()

    assert introspect(client, app, secret, token).json()["display_name"] == "Ada Byron"


# --- authorize errors ------------------------------------------------------------


def test_authorize_requires_authentication(client, make_app):
    make_app()
    resp = client.post(
        "/api/v1/auth/sso/authorize",
        json={"app_code": "cave", "redirect_uri": REDIRECT},
    )
    assert resp.status_code == 401


def test_authorize_unknown_app(client, make_member):
    resp = authorize(client, make_member(), app_code="nope")
    assert resp.status_code == 404


def test_authorize_revoked_app(client, make_member, make_app):
    make_app(is_active=False)
    resp = authorize(client, make_member())
    assert resp.status_code == 403


def test_authorize_sso_disabled(client, make_member, make_app):
    make_app(sso_enabled=False)
    resp = authorize(client, make_member())
    assert resp.status_code == 403


@pytest.mark.parametrize(
    "redirect_uri",
    [
        "https://evil.example.com/auth/callback",
        REDIRECT + "/",  # trailing slash: exact match only
        REDIRECT + "?next=x",  # added query
        "https://cave.etic-insa.com/other",
    ],
)
def test_authorize_rejects_non_whitelisted_redirect_uri(
    client, make_member, make_app, redirect_uri
):
    make_app()
    resp = authorize(client, make_member(), redirect_uri=redirect_uri)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_redirect_uri"


# --- token exchange errors --------------------------------------------------------


def test_code_is_single_use(client, make_member, make_app):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    assert redeem(client, app, secret, code).status_code == 200
    second = redeem(client, app, secret, code)
    assert second.status_code == 400
    assert second.json()["error"]["code"] == "invalid_grant"


def test_expired_code_refused(client, make_member, make_app):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    session = SessionLocal()
    try:
        row = session.query(SsoAuthorizationCode).one()
        row.expires_at = datetime.now(UTC) - timedelta(seconds=5)
        session.commit()
    finally:
        session.close()
    assert redeem(client, app, secret, code).status_code == 400


def test_code_of_another_application_refused(client, make_member, make_app):
    make_app("cave")
    other, other_secret = make_app("autreapp")
    code = obtain_code(client, make_member())  # issued for cave
    resp = redeem(client, other, other_secret, code)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"


def test_redirect_uri_mismatch_refused(client, make_member, make_app):
    second = "https://cave.etic-insa.com/alt/callback"
    app, secret = make_app(redirect_uris=[REDIRECT, second])
    code = obtain_code(client, make_member(), redirect_uri=REDIRECT)
    assert redeem(client, app, secret, code, redirect_uri=second).status_code == 400


def test_exchange_requires_valid_app_credentials(client, make_member, make_app):
    app, _secret = make_app()
    code = obtain_code(client, make_member())
    resp = redeem(client, app, "wrong-secret", code)
    assert resp.status_code == 401
    # Missing headers entirely.
    resp = client.post("/api/ext/v1/sso/token", json={"code": code, "redirect_uri": REDIRECT})
    assert resp.status_code == 401


def test_exchange_burst_is_rate_limited(client, make_app):
    """L'échange SSO est joignable par n'importe qui : présenter un secret d'application ne
    coûte rien à l'attaquant mais déclenche hachage + requêtes SQL chez nous. Le limiteur
    (main.RateLimitMiddleware) plafonne la rafale bien avant que ça devienne un levier de
    déni de service — et il compte les échecs, sinon un bruteforce passerait sous le radar.
    """
    app, _secret = make_app()
    statuses = [redeem(client, app, "wrong-secret", "no-such-code").status_code for _ in range(35)]
    assert 429 in statuses
    assert statuses[:30] == [401] * 30  # les 30 premières sont bien traitées, puis coupées

    resp = redeem(client, app, "wrong-secret", "no-such-code")
    assert resp.json()["error"]["code"] == "rate_limited"


def test_app_revoked_between_code_and_exchange(client, make_member, make_app):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    session = SessionLocal()
    try:
        session.get(Application, app.id).is_active = False
        session.commit()
    finally:
        session.close()
    assert redeem(client, app, secret, code).status_code == 403


def test_member_disabled_between_code_and_exchange(client, make_member, make_app):
    from app.models import Member

    app, secret = make_app()
    member = make_member()
    code = obtain_code(client, member)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    assert redeem(client, app, secret, code).status_code == 403


def test_exchange_claim_is_single_winner_at_service_level(client, make_member, make_app):
    """The atomic UPDATE claim: once a code row is claimed, a second exchange loses."""
    app, secret = make_app()
    code = obtain_code(client, make_member())
    session = SessionLocal()
    try:
        app_row = session.get(Application, app.id)
        sso_service.exchange_code(session, app_row, code=code, redirect_uri=REDIRECT)
        with pytest.raises(AppError) as exc:
            sso_service.exchange_code(session, app_row, code=code, redirect_uri=REDIRECT)
        assert exc.value.code == "invalid_grant"
    finally:
        session.close()


# --- introspection -----------------------------------------------------------------


def _get_token(client, make_member, app, secret, **member_kwargs):
    member = make_member(**member_kwargs)
    code = obtain_code(client, member, app_code=app.code)
    return member, redeem(client, app, secret, code).json()["access_token"]


def test_introspect_rejects_forged_and_foreign_tokens(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()

    # Signed with the SESSION secret (a stolen admin-session signing attempt).
    forged = jwt.encode(
        {
            "iss": "etic-members-sso",
            "aud": app.code,
            "sub": str(member.id),
            "iat": int(time.time()),
            "exp": int(time.time()) + 600,
        },
        SESSION_SECRET,
        algorithm="HS256",
    )
    assert introspect(client, app, secret, forged).json() == {"active": False}

    # Expired app token.
    expired = jwt.encode(
        {
            "iss": "etic-members-sso",
            "aud": app.code,
            "sub": str(member.id),
            "iat": int(time.time()) - 7200,
            "exp": int(time.time()) - 3600,
        },
        INTERNAL_SECRET,
        algorithm="HS256",
    )
    assert introspect(client, app, secret, expired).json() == {"active": False}

    # Garbage.
    assert introspect(client, app, secret, "not-a-jwt").json() == {"active": False}


def test_introspect_other_apps_token_inactive(client, make_member, make_app):
    app_a, secret_a = make_app("cave")
    app_b, secret_b = make_app("autreapp")
    _member, token_a = _get_token(client, make_member, app_a, secret_a)
    # App B cannot use (or validate) a token minted for app A.
    assert introspect(client, app_b, secret_b, token_a).json() == {"active": False}


def test_introspect_disabled_member_inactive(client, make_member, make_app):
    from app.models import Member

    app, secret = make_app()
    member, token = _get_token(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    # Revocation: the still-unexpired token dies at the next introspection.
    assert introspect(client, app, secret, token).json() == {"active": False}


def _logout(client, member) -> None:
    resp = client.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204


def _set_token_version(member_id, value: int) -> None:
    session = SessionLocal()
    try:
        session.get(Member, member_id).token_version = value
        session.commit()
    finally:
        session.close()


def _forge_app_token(app, member, **extra_claims) -> str:
    now = int(time.time())
    claims = {
        "iss": "etic-members-sso",
        "aud": app.code,
        "sub": str(member.id),
        "iat": now,
        "exp": now + 600,
        **extra_claims,
    }
    return jwt.encode(claims, INTERNAL_SECRET, algorithm="HS256")


def test_introspect_inactive_after_admin_logout(client, make_member, make_app):
    """« Se déconnecter » dans l'admin coupe le jeton satellite dès l'introspection, sans
    attendre ``exp`` ni un rafraîchissement : le jeton porte ``tv``, le logout l'a dépassé."""
    app, secret = make_app()
    member, token = _get_token(client, make_member, app, secret)
    assert introspect(client, app, secret, token).json()["active"] is True

    _logout(client, member)
    assert introspect(client, app, secret, token).json() == {"active": False}

    session = SessionLocal()
    try:
        reasons = [
            log.new_value["reason"]
            for log in session.query(Log).filter_by(action="sso.introspection_failed").all()
        ]
    finally:
        session.close()
    assert reasons == ["token_version_mismatch"]


def test_introspect_unaffected_by_another_members_logout(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    other = make_member()
    _logout(client, other)
    assert introspect(client, app, secret, token).json()["active"] is True


def test_introspect_token_without_tv_counts_as_default_generation(client, make_member, make_app):
    """Jetons émis avant la claim ``tv`` : valides tant que le membre ne s'est jamais
    déconnecté, refusés sinon — même règle que pour les sessions admin."""
    app, secret = make_app()
    member = make_member()
    legacy = _forge_app_token(app, member)

    _set_token_version(member.id, 1)
    assert introspect(client, app, secret, legacy).json()["active"] is True

    _set_token_version(member.id, 2)
    assert introspect(client, app, secret, legacy).json() == {"active": False}


def test_introspect_refuses_non_integer_tv(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    token = _forge_app_token(app, member, tv="1")
    assert introspect(client, app, secret, token).json() == {"active": False}


# --- app-scoped permission filtering (no cross-app leak) ---------------------------


def test_permissions_filtered_to_calling_app(client, make_member, make_app, grant_permission):
    app, secret = make_app("cave")
    make_app("autreapp")
    grant_permission("polyvalents", "cave.stock.read")
    grant_permission("polyvalents", "autreapp.machin.read")
    grant_permission("polyvalents", "eticmembers.members.read")
    member = make_member(groups=["polyvalents"])
    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]

    data = introspect(client, app, secret, token).json()
    # Own prefix only: no other app's codes, no core codes without an explicit grant.
    assert data["permissions"] == ["cave.stock.read"]

    # Attaching a core permission to the app (declared scope) makes it visible…
    attach_app_permission(app, "eticmembers.members.read")
    data = introspect(client, app, secret, token).json()
    assert data["permissions"] == ["cave.stock.read", "eticmembers.members.read"]
    # …but another app's code never appears.
    assert "autreapp.machin.read" not in data["permissions"]


def test_superadmin_wildcard_expanded_never_exposed(
    client, make_member, make_app, grant_permission
):
    app, secret = make_app("cave")
    grant_permission("root", "*")
    grant_permission("someone_else", "cave.stock.read")  # ensures the code exists
    grant_permission("someone_else", "autreapp.machin.read")
    member = make_member(groups=["root"])
    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]

    data = introspect(client, app, secret, token).json()
    assert data["is_superadmin"] is True
    assert data["permissions"] == ["cave.stock.read"]  # expanded to app-visible codes
    assert "*" not in data["permissions"]
    assert "autreapp.machin.read" not in data["permissions"]


# --- sealing between admin API and external API -------------------------------------


def test_app_token_refused_on_admin_api(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


def test_app_token_never_reaches_the_session_verifier():
    """Unit-level: verify_token routes an app-issuer token away from the session path."""
    fake = jwt.encode(
        {"iss": "etic-members-sso", "aud": "cave", "sub": "x", "iat": 1, "exp": 2**31},
        INTERNAL_SECRET,
        algorithm="HS256",
    )
    with pytest.raises(TokenVerificationError):
        verify_token(fake, settings)


def test_session_style_token_refused_on_ext_api(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    # An admin-session-shaped token (right signature for sessions, wrong API).
    session_token = jwt.encode(
        {
            "iss": "etic-members",
            "aud": "etic-admin",
            "sub": member.google_sub,
            "email": member.email,
            "email_verified": True,
            "iat": int(time.time()),
            "exp": int(time.time()) + 600,
        },
        SESSION_SECRET,
        algorithm="HS256",
    )
    resp = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {session_token}"},
    )
    assert resp.status_code == 401


def test_ext_api_refuses_token_in_query_string(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    resp = client.get(
        f"/api/ext/v1/me?access_token={token}",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 401


def test_ext_me_requires_app_credentials_even_with_valid_token(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    resp = client.get("/api/ext/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


# --- token minting unit checks -------------------------------------------------------


def test_mint_requires_internal_secret(monkeypatch, make_member, make_app, client):
    app, secret = make_app()
    member = make_member()
    code = obtain_code(client, member)
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "")
    with pytest.raises(app_tokens.InternalSecretUnavailable):
        session = SessionLocal()
        try:
            app_row = session.get(Application, app.id)
            sso_service.exchange_code(session, app_row, code=code, redirect_uri=REDIRECT)
        finally:
            session.close()

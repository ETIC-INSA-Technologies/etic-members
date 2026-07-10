"""Authentication tests (cahier §22.1, §22.4)."""

from __future__ import annotations

import base64
import json
import time

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwk, jwt

from app.api.v1 import auth as auth_api
from app.auth import google
from app.auth import session as session_module
from app.auth.google import GoogleIdentity, TokenVerificationError, verify_google_id_token
from app.auth.session import (
    SessionSecretUnavailable,
    is_session_token,
    mint_session_token,
    verify_session_token,
)
from app.auth.tokens import verify_token
from app.core.config import settings
from tests.conftest import auth_headers, mock_token

# --------------------------------------------------------------------------- #
# Mock-auth path (via HTTP), the mode used for local dev & the rest of tests.  #
# --------------------------------------------------------------------------- #


def test_missing_token_is_401(client):
    resp = client.get("/api/v1/me")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "unauthenticated"


def test_unknown_account_is_404(client):
    resp = client.get("/api/v1/me", headers=auth_headers("nobody", "nobody@etic-insa.com"))
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_disabled_member_is_403(client, make_member):
    m = make_member(status="disabled")
    resp = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


def test_email_not_verified_is_refused(client, make_member):
    m = make_member()
    headers = auth_headers(m.google_sub, m.email, email_verified=False)
    resp = client.get("/api/v1/me", headers=headers)
    assert resp.status_code == 401


def test_expired_mock_token_is_refused(client, make_member):
    m = make_member()
    headers = auth_headers(m.google_sub, m.email, exp=int(time.time()) - 10)
    resp = client.get("/api/v1/me", headers=headers)
    assert resp.status_code == 401


def test_token_in_url_is_refused(client, make_member):
    m = make_member()
    resp = client.get(
        "/api/v1/me",
        params={"access_token": mock_token(m.google_sub, m.email)},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 401


def test_me_shape(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])
    resp = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    body = resp.json()
    assert body["member_id"] == str(m.id)
    assert body["google_sub"] == m.google_sub
    assert body["email"] == m.email
    assert body["status"] == "active"
    assert body["groups"] == ["membre"]
    assert body["permissions"] == ["eticmembers.profile.read"]
    assert body["is_superadmin"] is False
    # exact key set per cahier §11.3, plus role/account_type: the sidebar shows the
    # connected user's display label, which is the role for a functional account.
    assert set(body) == {
        "member_id",
        "google_sub",
        "email",
        "first_name",
        "last_name",
        "role",
        "account_type",
        "status",
        "phone",
        "birth_date",
        "profile_picture_url",
        "groups",
        "permissions",
        "is_superadmin",
    }


def test_me_groups_and_permissions_endpoints(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    g = client.get("/api/v1/me/groups", headers=h).json()
    assert g["member_id"] == str(m.id)
    assert g["groups"][0]["code"] == "membre"

    p = client.get("/api/v1/me/permissions", headers=h).json()
    assert p["permissions"] == ["eticmembers.profile.read"]


# --------------------------------------------------------------------------- #
# Real Google verification path (unit tests with a locally-signed token).      #
# --------------------------------------------------------------------------- #


@pytest.fixture(scope="module")
def rsa_keypair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    public_pem = (
        key.public_key()
        .public_bytes(
            serialization.Encoding.PEM,
            serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        .decode()
    )
    return private_pem, public_pem


@pytest.fixture(autouse=True)
def _inject_jwks(rsa_keypair):
    """Load the test public key into the Google JWKS cache so no network call happens."""
    _, public_pem = rsa_keypair
    jwk_dict = jwk.construct(public_pem, "RS256").to_dict()
    jwk_dict["kid"] = "testkid"
    google._jwks_cache["keys"] = [jwk_dict]
    google._jwks_cache["fetched_at"] = time.time()
    yield
    google._jwks_cache["keys"] = None
    google._jwks_cache["fetched_at"] = 0.0


def _sign(private_pem: str, claims: dict) -> str:
    return jwt.encode(claims, private_pem, algorithm="RS256", headers={"kid": "testkid"})


def _base_claims() -> dict:
    now = int(time.time())
    return {
        "iss": "https://accounts.google.com",
        "aud": settings.GOOGLE_CLIENT_ID,
        "sub": "google-sub-123",
        "email": "jean@etic-insa.com",
        "email_verified": True,
        "iat": now,
        "exp": now + 3600,
    }


def test_google_valid_token(rsa_keypair):
    private_pem, _ = rsa_keypair
    identity = verify_google_id_token(_sign(private_pem, _base_claims()), settings)
    assert identity.sub == "google-sub-123"
    assert identity.email == "jean@etic-insa.com"


def test_google_token_with_at_hash_accepted(rsa_keypair):
    """Real Google authorization-code ID tokens carry an ``at_hash`` claim. We only
    consume the ID token (never the access token), so verification must not reject it
    with "No access_token provided to compare against at_hash claim." (regression)."""
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"at_hash": "some-access-token-hash"}
    identity = verify_google_id_token(_sign(private_pem, claims), settings)
    assert identity.sub == "google-sub-123"


def test_google_wrong_audience_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"aud": "some-other-client"}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


def test_google_expired_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    now = int(time.time())
    claims = _base_claims() | {"iat": now - 7200, "exp": now - 3600}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


def test_google_email_not_verified_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"email_verified": False}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


def test_google_access_token_shape_refused():
    """An opaque access token (not a JWT) must be refused as an unexpected token type."""
    with pytest.raises(TokenVerificationError):
        verify_google_id_token("ya29.a0AfH-not-a-jwt-opaque-token", settings)


def test_google_wrong_issuer_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"iss": "https://evil.example"}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


# --------------------------------------------------------------------------- #
# ETIC session tokens: the credential the frontend carries after login.        #
# --------------------------------------------------------------------------- #

SESSION_SECRET = "unit-test-session-secret"


@pytest.fixture()
def session_secret(monkeypatch):
    monkeypatch.setattr(settings, "SESSION_SECRET", SESSION_SECRET)
    return SESSION_SECRET


def _identity() -> GoogleIdentity:
    return GoogleIdentity(
        sub="google-sub-123",
        email="jean@etic-insa.com",
        email_verified=True,
        first_name="Jean",
        last_name="Dupont",
        picture="https://lh3.googleusercontent.com/photo",
    )


def test_session_token_round_trip(session_secret):
    token, expires_in = mint_session_token(_identity(), settings)
    assert expires_in == settings.SESSION_TOKEN_TTL_SECONDS

    identity = verify_session_token(token, settings)
    assert identity.sub == "google-sub-123"
    assert identity.email == "jean@etic-insa.com"
    assert identity.email_verified is True
    assert identity.first_name == "Jean"
    assert identity.last_name == "Dupont"


def test_remember_me_extends_the_session(session_secret):
    _, short = mint_session_token(_identity(), settings, remember_me=False)
    _, long = mint_session_token(_identity(), settings, remember_me=True)
    assert short == 3600
    assert long == 30 * 24 * 3600


def test_expired_session_token_refused(session_secret, monkeypatch):
    monkeypatch.setattr(settings, "SESSION_TOKEN_TTL_SECONDS", -10)
    token, _ = mint_session_token(_identity(), settings)
    with pytest.raises(TokenVerificationError):
        verify_session_token(token, settings)


def test_session_token_signed_with_another_secret_refused(session_secret):
    forged = jwt.encode(
        {
            "iss": session_module.ISSUER,
            "aud": session_module.AUDIENCE,
            "sub": "attacker",
            "email_verified": True,
            "iat": int(time.time()),
            "exp": int(time.time()) + 3600,
        },
        "not-the-real-secret",
        algorithm="HS256",
    )
    with pytest.raises(TokenVerificationError):
        verify_session_token(forged, settings)


def test_session_token_with_alg_none_refused(session_secret):
    """`alg: none` must never bypass the signature check.

    Hand-assembled: python-jose refuses to *sign* with `none`, but an attacker crafts the
    token by hand, so that is how we present it.
    """

    def _segment(payload: dict) -> str:
        raw = json.dumps(payload).encode("utf-8")
        return base64.urlsafe_b64encode(raw).decode("utf-8").rstrip("=")

    now = int(time.time())
    header = _segment({"alg": "none", "typ": "JWT"})
    claims = _segment(
        {
            "iss": session_module.ISSUER,
            "aud": session_module.AUDIENCE,
            "sub": "attacker",
            "email_verified": True,
            "iat": now,
            "exp": now + 3600,
        }
    )
    unsigned = f"{header}.{claims}."

    assert is_session_token(unsigned) is True  # it does reach our verifier…
    with pytest.raises(TokenVerificationError):  # …and our verifier rejects it.
        verify_session_token(unsigned, settings)


def test_session_token_with_unverified_email_refused(session_secret):
    identity = GoogleIdentity(sub="s", email="a@b.c", email_verified=False)
    token, _ = mint_session_token(identity, settings)
    with pytest.raises(TokenVerificationError):
        verify_session_token(token, settings)


def test_missing_session_secret_is_refused_not_crashed(monkeypatch, session_secret):
    token, _ = mint_session_token(_identity(), settings)
    monkeypatch.setattr(settings, "SESSION_SECRET", "")
    with pytest.raises(TokenVerificationError):
        verify_session_token(token, settings)


def test_placeholder_session_secret_refused_in_production(monkeypatch):
    monkeypatch.setattr(settings, "SESSION_SECRET", "change-me")
    monkeypatch.setattr(settings, "APP_ENV", "production")
    with pytest.raises(SessionSecretUnavailable):
        mint_session_token(_identity(), settings)


# --- Dispatch (auth/tokens.py) --------------------------------------------- #


def test_is_session_token_only_matches_our_issuer(session_secret, rsa_keypair):
    private_pem, _ = rsa_keypair
    token, _ = mint_session_token(_identity(), settings)
    assert is_session_token(token) is True
    assert is_session_token(_sign(private_pem, _base_claims())) is False
    assert is_session_token(mock_token("sub-1")) is False
    assert is_session_token("ya29.opaque-access-token") is False


def test_session_token_wins_dispatch_over_mock_mode(session_secret):
    """A token claiming our issuer is verified as a session token, never as a mock one."""
    token, _ = mint_session_token(_identity(), settings)
    assert verify_token(token, settings).sub == "google-sub-123"

    # Same claims, no valid signature: mock mode must not rescue it.
    forged = jwt.encode(
        {
            "iss": session_module.ISSUER,
            "aud": session_module.AUDIENCE,
            "sub": "attacker",
            "email_verified": True,
            "iat": int(time.time()),
            "exp": int(time.time()) + 3600,
        },
        "wrong-secret",
        algorithm="HS256",
    )
    with pytest.raises(TokenVerificationError):
        verify_token(forged, settings)


def test_session_token_authenticates_a_real_request(client, make_member, session_secret):
    member = make_member(sub="google-sub-123", email="jean@etic-insa.com")
    token, _ = mint_session_token(_identity(), settings)
    resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    assert resp.json()["email"] == member.email


def test_disabled_member_refused_despite_valid_session(client, make_member, session_secret):
    """A 30-day session must not outlive the member being disabled."""
    make_member(sub="google-sub-123", email="jean@etic-insa.com", status="disabled")
    token, _ = mint_session_token(_identity(), settings, remember_me=True)
    resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 403


# --------------------------------------------------------------------------- #
# The full login loop: POST /auth/google/token -> session token -> GET /me.    #
# --------------------------------------------------------------------------- #


class _FakeGoogleResponse:
    status_code = 200

    @staticmethod
    def json() -> dict:
        return {"id_token": "google-id-token-we-never-hand-back"}


@pytest.fixture()
def google_login(monkeypatch, session_secret):
    """Put the login endpoint in `google` mode with Google's two network calls stubbed."""
    monkeypatch.setattr(settings, "AUTH_MODE", "google")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "test-client-secret")
    monkeypatch.setattr(auth_api.httpx, "post", lambda *a, **kw: _FakeGoogleResponse())
    monkeypatch.setattr(auth_api, "verify_google_id_token", lambda token, settings: _identity())


def _login(client, *, remember_me: bool):
    return client.post(
        "/api/v1/auth/google/token",
        json={
            "code": "auth-code",
            "code_verifier": "pkce-verifier",
            "redirect_uri": "https://admin.etic-insa.com/auth/callback",
            "remember_me": remember_me,
        },
    )


def test_login_returns_a_session_token_not_googles(client, google_login):
    resp = _login(client, remember_me=False)
    assert resp.status_code == 200
    body = resp.json()

    assert body["token_type"] == "Bearer"
    assert body["expires_in"] == 3600
    assert "id_token" not in body
    assert body["access_token"] != "google-id-token-we-never-hand-back"
    assert is_session_token(body["access_token"])


def test_login_with_remember_me_lasts_thirty_days(client, google_login, make_member):
    make_member(sub="google-sub-123", email="jean@etic-insa.com")

    resp = _login(client, remember_me=True)
    assert resp.status_code == 200
    assert resp.json()["expires_in"] == 30 * 24 * 3600

    # The token the login handed us really authenticates a subsequent request.
    token = resp.json()["access_token"]
    me = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == "jean@etic-insa.com"


def test_login_defaults_to_the_short_session(client, google_login):
    """remember_me is opt-in: omitting it must not silently grant 30 days."""
    resp = client.post(
        "/api/v1/auth/google/token",
        json={
            "code": "auth-code",
            "code_verifier": "pkce-verifier",
            "redirect_uri": "https://admin.etic-insa.com/auth/callback",
        },
    )
    assert resp.status_code == 200
    assert resp.json()["expires_in"] == 3600


def test_login_refuses_an_id_token_google_should_not_have_issued(client, google_login, monkeypatch):
    def _reject(token, settings):
        raise TokenVerificationError("Domaine Google non autorisé.")

    monkeypatch.setattr(auth_api, "verify_google_id_token", _reject)
    resp = _login(client, remember_me=False)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "oauth_exchange_failed"


def test_login_without_a_session_secret_is_a_server_error(client, google_login, monkeypatch):
    """Misconfiguration must surface as a 500, never as a session signed with ''."""
    monkeypatch.setattr(settings, "SESSION_SECRET", "")
    resp = _login(client, remember_me=False)
    assert resp.status_code == 500
    assert resp.json()["error"]["code"] == "server_misconfigured"


# --- PATCH /me (self-profile edit) --------------------------------------------


def test_patch_me_updates_own_phone(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.update")
    m = make_member(groups=["membre"])

    resp = client.patch(
        "/api/v1/me",
        json={"phone": "06 12 34 56 78"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    # Normalised to E.164 by the shared phone validator.
    assert resp.json()["phone"] == "+33612345678"


def test_patch_me_requires_profile_update(client, make_member):
    m = make_member()
    resp = client.patch(
        "/api/v1/me", json={"phone": "0612345678"}, headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.profile.update"


def test_patch_me_person_fills_profile_fields(client, make_member, grant_permission):
    """A person completes their own name, phone and birth date (profile-completion dialog)."""
    grant_permission("membre", "eticmembers.profile.update")
    m = make_member(groups=["membre"])

    resp = client.patch(
        "/api/v1/me",
        json={
            "first_name": "Ada",
            "last_name": "Lovelace",
            "phone": "06 12 34 56 78",
            "birth_date": "2003-05-14",
        },
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["first_name"] == "Ada"
    assert body["last_name"] == "Lovelace"
    assert body["phone"] == "+33612345678"
    assert body["birth_date"] == "2003-05-14"


def test_patch_me_rejects_non_whitelisted_fields(client, make_member, grant_permission):
    """Only the self-editable fields are reachable: an attempt to raise one's own privileges
    or change identity through PATCH /me is rejected outright (extra="forbid"), never
    silently applied."""
    grant_permission("membre", "eticmembers.profile.update")
    m = make_member(groups=["membre"], status="active")

    resp = client.patch(
        "/api/v1/me",
        json={
            "phone": "0612345678",
            "email": "attacker@evil.com",
            "status": "disabled",
            "account_type": "functional",
            "is_superadmin": True,
        },
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422

    # Nothing was applied — not even the legitimate phone in the same payload.
    body = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email)).json()
    assert body["email"] == m.email
    assert body["status"] == "active"
    assert body["account_type"] == "person"
    assert body["phone"] is None
    assert body["is_superadmin"] is False


def test_patch_me_functional_fills_role(client, make_member, grant_permission):
    """A functional account's only self-editable field is its role (its display label)."""
    grant_permission("membre", "eticmembers.profile.update")
    m = make_member(groups=["membre"], account_type="functional")

    resp = client.patch(
        "/api/v1/me",
        json={"role": "Responsable DSI"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    assert resp.json()["role"] == "Responsable DSI"


def test_patch_me_ignores_foreign_type_fields(client, make_member, grant_permission):
    """Fields of the other account type are ignored: a person cannot set `role`, a
    functional account cannot set person fields."""
    grant_permission("membre", "eticmembers.profile.update")
    person = make_member(groups=["membre"])
    functional = make_member(groups=["membre"], account_type="functional")

    resp = client.patch(
        "/api/v1/me",
        json={"role": "Président"},
        headers=auth_headers(person.google_sub, person.email),
    )
    assert resp.status_code == 200
    assert resp.json()["role"] is None

    resp = client.patch(
        "/api/v1/me",
        json={"first_name": "Sneaky", "phone": "0612345678"},
        headers=auth_headers(functional.google_sub, functional.email),
    )
    assert resp.status_code == 200
    assert resp.json()["phone"] is None
    assert resp.json()["first_name"] != "Sneaky"


def test_patch_me_rejects_invalid_phone(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.update")
    m = make_member(groups=["membre"])

    resp = client.patch(
        "/api/v1/me", json={"phone": "not-a-phone"}, headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 422

"""Authentication tests (cahier §22.1, §22.4)."""

from __future__ import annotations

import time

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwk, jwt

from app.auth import google
from app.auth.google import TokenVerificationError, verify_google_id_token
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

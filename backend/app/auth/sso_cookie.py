"""The narrow SSO session cookie — how the browser proves a session to ``GET /auth/sso/authorize``.

The admin session travels only as ``Authorization: Bearer`` (auth/deps.py), read from web
storage by the SPA. A browser *navigation* carries no Bearer, so a server-side authorization
endpoint could not know who is logged in — unless it receives a cookie. This is that cookie,
and nothing more:

- **Same token** as the one returned in the login body: no second format, the usual
  verification chain applies (``verify_token`` + ``check_token_version``).
- **Path-restricted** to ``/api/v1/auth/sso``: the browser never attaches it to any other
  route, so the admin API keeps its Bearer-only, CSRF-free posture. The server side of that
  guarantee is that no other route reads it (tests/test_sso_authorize.py asserts it).
- ``HttpOnly`` (script never sees it), ``Secure``, ``SameSite=Lax`` (a top-level GET from
  a satellite is exactly what Lax allows; ``admin.`` and ``auth.`` are same-site anyway),
  **host** cookie (no ``Domain`` attribute).

Set by ``POST /auth/google/token`` and ``POST /auth/sso/session``; cleared by ``POST
/auth/logout``. Its ``Max-Age`` is the token's remaining lifetime.
"""

from __future__ import annotations

from fastapi import Response

from app.core.config import settings

COOKIE_NAME = "etic_sso_session"
COOKIE_PATH = "/api/v1/auth/sso"


def _secure() -> bool:
    """``Secure`` is unconditional in production. Outside it, a developer testing the SSO
    flow under Safari on http://localhost is the one case where it must be droppable
    (SSO_COOKIE_SECURE_IN_DEV=false); Chrome and Firefox accept a Secure cookie there."""
    return settings.is_production or settings.SSO_COOKIE_SECURE_IN_DEV


def set_sso_cookie(response: Response, token: str, max_age: int) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=max(1, max_age),
        path=COOKIE_PATH,
        httponly=True,
        secure=_secure(),
        samesite="lax",
    )


def clear_sso_cookie(response: Response) -> None:
    response.delete_cookie(
        key=COOKIE_NAME, path=COOKIE_PATH, httponly=True, secure=_secure(), samesite="lax"
    )

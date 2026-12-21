"""The narrow SSO session cookies — how the browser proves its sessions to ``/auth/sso/*``.

The admin session travels only as ``Authorization: Bearer`` (auth/deps.py), read from web
storage by the SPA. A browser *navigation* carries no Bearer, so a server-side authorization
endpoint could not know who is logged in — unless it receives a cookie. This is that cookie,
and nothing more:

- **One cookie per connected account** (``etic_sso_session_<key>``, the key being derived
  from the Google ``sub``): a member may be connected to their own account and to a
  functional one at once, and logging in to the second must not evict the first. The bare
  ``etic_sso_session`` is the single cookie of earlier versions: still read, never set.
- **Same token** as the one returned in the login body: no second format, the usual
  verification chain applies (``verify_token`` + ``check_token_version``).
- **Path-restricted** to ``/api/v1/auth/sso``: the browser never attaches it to any other
  route, so the admin API keeps its Bearer-only, CSRF-free posture. The server side of that
  guarantee is that only ``GET /auth/sso/authorize``, ``GET /auth/sso/accounts`` and
  ``POST /auth/sso/logout`` read it — the latter, the only one that writes, never on the
  strength of the cookies alone: it requires a Bearer too (tests/test_sso_authorize.py).
- ``HttpOnly`` (script never sees it), ``Secure``, ``SameSite=Lax`` (a top-level GET from
  a satellite is exactly what Lax allows; ``admin.`` and ``auth.`` are same-site anyway),
  **host** cookie (no ``Domain`` attribute).

Set by ``POST /auth/google/token`` and ``POST /auth/sso/session``; cleared, for the account
logging out only, by ``POST /auth/logout``, and all at once by ``POST /auth/sso/logout``. Its
``Max-Age`` is the token's remaining lifetime.
"""

from __future__ import annotations

import hashlib

from fastapi import Request, Response

from app.core.config import settings

COOKIE_NAME = "etic_sso_session"
COOKIE_PATH = "/api/v1/auth/sso"


def account_cookie_name(sub: str) -> str:
    """The cookie of the account behind ``sub``. Hashed: a ``sub`` may hold characters a
    cookie name cannot, and has no reason to be readable in the browser's cookie list."""
    return f"{COOKIE_NAME}_{hashlib.sha256(sub.encode()).hexdigest()[:16]}"


def _secure() -> bool:
    """``Secure`` is unconditional in production. Outside it, a developer testing the SSO
    flow under Safari on http://localhost is the one case where it must be droppable
    (SSO_COOKIE_SECURE_IN_DEV=false); Chrome and Firefox accept a Secure cookie there."""
    return settings.is_production or settings.SSO_COOKIE_SECURE_IN_DEV


def _sso_cookies(request: Request) -> dict[str, str]:
    return {
        name: value
        for name, value in request.cookies.items()
        if name == COOKIE_NAME or name.startswith(f"{COOKIE_NAME}_")
    }


def read_sso_cookies(request: Request) -> list[str]:
    """Every session token the browser holds, unverified, one per connected account."""
    return [value for value in _sso_cookies(request).values() if value]


def set_sso_cookie(response: Response, token: str, max_age: int, *, sub: str) -> None:
    response.set_cookie(
        key=account_cookie_name(sub),
        value=token,
        max_age=max(1, max_age),
        path=COOKIE_PATH,
        httponly=True,
        secure=_secure(),
        samesite="lax",
    )


def clear_sso_cookie(response: Response, *, sub: str) -> None:
    """Forget the account behind ``sub``; the other connected accounts keep their cookie.

    The earlier single cookie goes too: whose it is cannot be told here (the browser does not
    send it to ``/auth/logout``), and it must not outlive a logout. Should it belong to
    another account, the SPA sets that account's own cookie again when it needs it.
    """
    _delete(response, [account_cookie_name(sub), COOKIE_NAME])


def clear_all_sso_cookies(request: Request, response: Response) -> None:
    """Forget every account, dead sessions included. Only on a route under ``COOKIE_PATH``:
    elsewhere the browser sends none of them."""
    _delete(response, list(_sso_cookies(request)))


def _delete(response: Response, names: list[str]) -> None:
    for name in names:
        response.delete_cookie(
            key=name, path=COOKIE_PATH, httponly=True, secure=_secure(), samesite="lax"
        )

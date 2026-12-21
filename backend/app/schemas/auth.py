"""Schemas for the login endpoints (browser OAuth code exchange, cahier §9.3)."""

from __future__ import annotations

import uuid

from pydantic import BaseModel, Field


class GoogleTokenRequest(BaseModel):
    """Payload sent by the admin frontend after Google redirects back with a code.

    The confidential ``client_secret`` is NOT here — it is held only by the server
    and added during the exchange with Google (see api/v1/auth.py).
    """

    code: str = Field(min_length=1, max_length=2048)
    code_verifier: str = Field(min_length=1, max_length=128)
    redirect_uri: str = Field(min_length=1, max_length=2048)
    # "Rester connecté" — stretches the session from SESSION_TOKEN_TTL_SECONDS to
    # SESSION_REMEMBER_ME_TTL_SECONDS. The client only picks between the two durations;
    # the server owns their values.
    remember_me: bool = False


class SessionTokenResponse(BaseModel):
    """The ETIC session token the frontend then sends as ``Authorization: Bearer``.

    Not Google's ID token: that one is verified server-side at login and discarded
    (see auth/session.py for why).
    """

    access_token: str
    token_type: str = "Bearer"
    #: Seconds until ``access_token`` expires.
    expires_in: int


class SsoAccount(BaseModel):
    """An account this browser is connected to, as the SSO account chooser shows it."""

    member_id: uuid.UUID
    email: str
    display_name: str

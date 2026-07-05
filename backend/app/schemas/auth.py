"""Schemas for the login endpoints (browser OAuth code exchange, cahier §9.3)."""

from __future__ import annotations

from pydantic import BaseModel, Field


class GoogleTokenRequest(BaseModel):
    """Payload sent by the admin frontend after Google redirects back with a code.

    The confidential ``client_secret`` is NOT here — it is held only by the server
    and added during the exchange with Google (see api/v1/auth.py).
    """

    code: str = Field(min_length=1)
    code_verifier: str = Field(min_length=1)
    redirect_uri: str = Field(min_length=1)


class GoogleTokenResponse(BaseModel):
    """The Google ID token the frontend then sends as ``Authorization: Bearer``."""

    id_token: str

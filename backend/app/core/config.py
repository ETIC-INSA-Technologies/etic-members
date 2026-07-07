"""Application settings loaded from the environment / .env file (pydantic-settings)."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Central configuration. Every value comes from the environment or a local .env file.

    See ``.env.example`` (repository root) and cahier des charges §21.1 for the full list.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )

    # --- Core / runtime -------------------------------------------------------
    APP_ENV: str = "development"
    LOG_LEVEL: str = "info"

    # --- Database -------------------------------------------------------------
    # Default targets the docker-compose postgres service. Overridden in tests.
    DATABASE_URL: str = "postgresql+psycopg://etic:etic@localhost:5432/etic"

    # --- Google OpenID Connect ------------------------------------------------
    GOOGLE_CLIENT_ID: str = ""
    # Confidential secret used ONLY server-side for the authorization-code exchange
    # (see api/v1/auth.py). Google requires it even with PKCE; it is never sent to
    # the browser. The redirect URI itself lives in the frontend + Google Console.
    GOOGLE_CLIENT_SECRET: str = ""
    # Optional restriction to a single Google Workspace hosted domain (hd claim).
    GOOGLE_ALLOWED_HOSTED_DOMAIN: str | None = None

    # --- Auth behaviour -------------------------------------------------------
    # "google" = real OIDC verification (prod). "mock" = accept dev/test tokens.
    AUTH_MODE: Literal["google", "mock"] = "google"
    # Auto-enroll unknown-but-valid Google accounts as members (no RBAC groups granted).
    AUTO_ENROLL: bool = False

    # --- CORS -----------------------------------------------------------------
    # Comma-separated list of allowed origins.
    ALLOWED_ORIGINS: str = ""

    # --- Secrets --------------------------------------------------------------
    # Reserved for planned auth features (browser sessions / signed inter-service
    # JWTs, see auth/satellite.py). Not wired to anything yet.
    SESSION_SECRET: str = ""
    INTERNAL_JWT_SECRET: str = ""

    # --- Bootstrap / ops ------------------------------------------------------
    ADMIN_BOOTSTRAP_EMAIL: str | None = None
    BACKUP_RETENTION_DAYS: int = 30

    # --- Member files (Agent B: cahier §18.8, §22.8) ---------------------------
    # Private local storage root for membership-form PDFs and profile photos. Never
    # served as static files — always streamed through an authorized endpoint that
    # checks permissions first (see api/v1/files.py).
    MEDIA_ROOT: str = "./var/media"
    MAX_PHOTO_SIZE_BYTES: int = 5 * 1024 * 1024  # 5 MB
    MAX_MEMBERSHIP_FORM_SIZE_BYTES: int = 10 * 1024 * 1024  # 10 MB

    @property
    def allowed_origins_list(self) -> list[str]:
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.APP_ENV.lower() in {"production", "prod"}

    @property
    def mock_auth_enabled(self) -> bool:
        """Mock auth is only ever allowed outside production."""
        return self.AUTH_MODE == "mock" and not self.is_production


@lru_cache
def get_settings() -> Settings:
    return Settings()


# Module-level singleton for convenient imports. Tests set env vars before import.
settings = get_settings()

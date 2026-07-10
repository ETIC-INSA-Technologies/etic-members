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

    # --- Session tokens -------------------------------------------------------
    # Lifetime of the ETIC session token minted at login (auth/session.py). The Google
    # ID token it replaces always expires after one hour, which is why "rester connecté"
    # needs a token of our own rather than a longer-lived Google one.
    SESSION_TOKEN_TTL_SECONDS: int = 3600  # 1 hour
    SESSION_REMEMBER_ME_TTL_SECONDS: int = 30 * 24 * 3600  # 30 days

    # --- SSO (satellite applications) ------------------------------------------
    # Lifetime of the one-time authorization codes minted by /auth/sso/authorize. They
    # only need to survive one browser redirect, so keep this short.
    SSO_CODE_TTL_SECONDS: int = 60
    # Lifetime of the per-application user tokens minted at the code exchange
    # (auth/app_tokens.py). Satellites re-check status/permissions at introspection, so
    # this does not bound revocation — only how long a satellite session can go without
    # a new SSO round-trip.
    APP_TOKEN_TTL_SECONDS: int = 3600  # 1 hour

    # --- Secrets --------------------------------------------------------------
    # Signs the ETIC session tokens (HS256, auth/session.py). Anyone holding it can forge
    # any member's session; rotating it invalidates every session in flight.
    SESSION_SECRET: str = ""
    # Signs the per-application user tokens handed to satellites (auth/app_tokens.py).
    # Kept distinct from SESSION_SECRET so neither token kind can ever verify as the
    # other; rotating it invalidates every satellite session in flight.
    INTERNAL_JWT_SECRET: str = ""

    # --- Bootstrap / ops ------------------------------------------------------
    ADMIN_BOOTSTRAP_EMAIL: str | None = None
    # Number of db dumps to keep (see scripts/backup.sh). Older ones are pruned.
    BACKUP_MAX_COUNT: int = 8

    # --- Application settings DEFAULTS (admin-overridable) ---------------------
    # These are only the DEFAULTS. The live values are stored in the ``app_settings``
    # table so an admin can change them from the "Paramètres" page without a redeploy
    # (see services/app_settings.py + api/v1/settings.py). A key absent from the table
    # falls back to the value here; that is why every setting has a matching env var.
    #
    # Backup cadences as standard 5-field CRON expressions, interpreted in UTC. Read
    # before every cycle by the backup services (maintenance/schedule.py) and by the
    # "Gestion serveur" page, which flags a backup as overdue when the newest one
    # predates the run this schedule expected — usually a silently failing service.
    BACKUP_DB_CRON: str = "0 3 * * 0"  # Sunday 03:00
    BACKUP_MEDIA_CRON: str = "0 3 * * *"  # every day 03:00
    # Mandate changeover day (MM-DD): the date a new mandate year STARTS. With the
    # default 1st April, mandate 2026-2027 starts on 2026-04-01 (preceded by mandate
    # 2025-2026). Drives the computation of the current mandate year (services/mandates).
    MANDATE_CHANGEOVER: str = "04-01"
    # First mandate year offered in the "année de mandat" dropdown, as its starting
    # year: 2010 yields a first option of "2010-2011". The list runs from here up to
    # the current mandate year (see services/mandates.selectable_mandate_years).
    MANDATE_START_YEAR: int = 2010

    # --- Server management page (backups visibility) ---------------------------
    # Where the backup volumes are mounted (read-only) inside the api container so
    # the "Gestion serveur" page can inventory them. See docker-compose.yml: the
    # `backup` service writes db dumps to db_backups, `media-backup` writes the
    # mirror + snapshots to media_backups. Empty/missing directory = feature shows
    # "volume non monté" instead of failing.
    DB_BACKUPS_DIR: str = "./var/backups/db"
    MEDIA_BACKUPS_DIR: str = "./var/backups/media"
    # Number of media snapshots to keep (see scripts/media_backup.sh). Default for the
    # admin-overridable `media_backup_max_count` setting, like BACKUP_MAX_COUNT above.
    MEDIA_BACKUP_SNAPSHOTS: int = 14
    # Grace period for the media reaper: a file younger than this is NEVER deleted,
    # even if it currently looks unreferenced. An upload writes the file to disk
    # *before* its DB reference is committed, and the reaper runs in a separate
    # transaction that can't see the uncommitted reference — so without this delay a
    # just-uploaded photo/PDF could be reaped between write and commit. Any value
    # comfortably above the request/transaction lifetime is safe; genuine orphans are
    # simply reaped on a later cycle. Default: 1 hour.
    MEDIA_REAP_MIN_AGE_SECONDS: int = 3600

    # --- Member files (Agent B: cahier §18.8, §22.8) ---------------------------
    # Private local storage root for membership-form PDFs and profile photos. Never
    # served as static files — always streamed through an authorized endpoint that
    # checks permissions first (see api/v1/files.py).
    MEDIA_ROOT: str = "./var/media"
    # Per-file caps: generous enough to never bother a legitimate user, small enough to
    # stop abuse. A membership form is a 1-2 page scanned PDF without photos, so it
    # needs no more headroom than a profile photo.
    MAX_PHOTO_SIZE_BYTES: int = 5 * 1024 * 1024  # 5 MB
    MAX_MEMBERSHIP_FORM_SIZE_BYTES: int = 5 * 1024 * 1024  # 5 MB

    # --- Global request body cap ------------------------------------------------
    # Default ceiling on ANY request body (enforced by BodySizeLimitMiddleware before
    # the body is buffered). Safety net so no endpoint — present or future — accepts
    # unbounded uploads by default; must stay above the largest per-file cap plus
    # multipart overhead.
    MAX_REQUEST_BODY_BYTES: int = 8 * 1024 * 1024  # 8 MB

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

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
    # Number of db dumps to keep (see scripts/backup.sh). Older ones are pruned.
    BACKUP_MAX_COUNT: int = 8

    # --- Application settings DEFAULTS (admin-overridable) ---------------------
    # These are only the DEFAULTS. The live values are stored in the ``app_settings``
    # table so an admin can change them from the "Paramètres" page without a redeploy
    # (see services/app_settings.py + api/v1/settings.py). A key absent from the table
    # falls back to the value here; that is why every setting has a matching env var.
    #
    # Backup cadences as standard 5-field CRON expressions. Defaults: weekly db dump
    # (Sunday 03:00) and daily media cycle (03:00). Consumed by the backup services
    # once they read the effective value from app_settings.
    BACKUP_DB_CRON: str = "0 3 * * 0"
    BACKUP_MEDIA_CRON: str = "0 3 * * *"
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
    # Cadences of the backup services (must mirror the values used by scripts/
    # backup.sh and scripts/media_backup.sh) so the UI can flag an overdue backup —
    # an overdue backup usually means the backup service is silently failing.
    BACKUP_INTERVAL_SECONDS: int = 604800  # weekly pg_dump
    MEDIA_BACKUP_INTERVAL_SECONDS: int = 86400  # daily media cycle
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

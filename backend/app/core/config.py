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

    # --- Server management page (backups visibility) ---------------------------
    # Backups are produced off-site by Dokploy (Database Backup of `postgres` +
    # Volume Backup of `media_data`) and stored on S3-compatible storage. The
    # "Gestion serveur" page reports their state by LISTING that bucket read-only.
    # Provide a read-only S3 key scoped to the backup bucket/prefixes. Any of these
    # left empty (or S3 unreachable) degrades the page to "S3 non configuré" instead
    # of failing. See app/services/system.py.
    BACKUP_S3_ENDPOINT_URL: str = ""  # e.g. https://<account>.r2.cloudflarestorage.com
    BACKUP_S3_REGION: str = "auto"
    BACKUP_S3_BUCKET: str = ""
    BACKUP_S3_ACCESS_KEY_ID: str = ""
    BACKUP_S3_SECRET_ACCESS_KEY: str = ""
    BACKUP_S3_DB_PREFIX: str = "etic/db/"
    BACKUP_S3_MEDIA_PREFIX: str = "etic/media/"
    # Expected cadences of the Dokploy backup jobs (mirror the cron you configure) so
    # the UI can flag an overdue backup — an overdue backup usually means the Dokploy
    # job is silently failing.
    BACKUP_INTERVAL_SECONDS: int = 604800  # weekly db backup
    MEDIA_BACKUP_INTERVAL_SECONDS: int = 86400  # daily media volume backup
    # How often the media-reaper service prunes orphaned media (scripts/media_reaper.sh).
    MEDIA_REAP_INTERVAL_SECONDS: int = 86400  # daily
    # Grace period for the media reaper: a file younger than this is NEVER deleted,
    # even if it currently looks unreferenced. An upload writes the file to disk
    # *before* its DB reference is committed, and the reaper runs in a separate
    # transaction that can't see the uncommitted reference — so without this delay a
    # just-uploaded photo/PDF could be reaped between write and commit. Any value
    # comfortably above the request/transaction lifetime is safe; genuine orphans are
    # simply reaped on a later cycle. Default: 1 hour.
    MEDIA_REAP_MIN_AGE_SECONDS: int = 3600

    @property
    def backup_s3_configured(self) -> bool:
        """True when enough S3 settings are present to attempt a bucket listing."""
        return bool(
            self.BACKUP_S3_BUCKET
            and self.BACKUP_S3_ACCESS_KEY_ID
            and self.BACKUP_S3_SECRET_ACCESS_KEY
        )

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

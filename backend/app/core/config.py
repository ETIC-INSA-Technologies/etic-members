"""Application settings loaded from the environment / .env file (pydantic-settings).

Deux invariants de sûreté vivent ici, et ils sont volontairement « pénibles ».

1. **``APP_ENV`` est une énumération fermée dont le défaut est ``production``.**
   Historiquement le défaut était ``development`` : quatre gardes (refus des secrets
   placeholder, refus de ``AUTH_MODE=mock``, fermeture de ``/docs``, refus des
   ``redirect_uri`` en ``http://``) dépendaient toutes de cette seule variable. Une
   variable oubliée ou mal orthographiée chez l'hébergeur, et les quatre tombaient
   *silencieusement* : le système passait de « correct » à « forgeable » sans un mot
   dans les journaux. Désormais l'absence de la variable retombe sur le mode le plus
   strict (échec sûr) et une valeur inconnue fait échouer la validation au démarrage
   (échec bruyant). Il n'existe plus de chemin où une faute de frappe *relâche* une garde.

2. **:func:`check_startup_configuration` refuse le démarrage sur un secret manquant ou
   placeholder, QUEL QUE SOIT ``APP_ENV``.** C'est le corollaire du point 1 : ne plus
   faire reposer la sûreté sur une seule variable. Même si quelqu'un déploie avec
   ``APP_ENV=development``, l'application ne démarrera pas avec ``SESSION_SECRET=change-me``
   — un secret qui est, lui, publié dans le dépôt (``.env.example``) et permettrait donc à
   n'importe qui de forger la session du superadmin.

Ne « simplifiez » ni l'un ni l'autre : le défaut permissif et la garde absente sont
exactement ce qui a été corrigé ici.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Environnements reconnus. Fermé : toute autre valeur est une erreur de configuration,
# jamais un silencieux « pas la production ».
AppEnv = Literal["development", "test", "production"]

# Alias tolérés (frappe courante) -> valeur canonique. La comparaison est faite en
# minuscules et sans espaces autour.
_APP_ENV_ALIASES = {
    "dev": "development",
    "development": "development",
    "test": "test",
    "testing": "test",
    "prod": "production",
    "production": "production",
}

# Valeurs de secret publiées dans ``.env.example`` : les accepter reviendrait à accepter
# un secret public. Refusées quel que soit l'environnement (voir le module docstring).
PLACEHOLDER_SECRETS = frozenset({"change-me", "changeme", "change_me"})

# En dessous, un secret HS256 est trop court pour être sérieux (``openssl rand -hex 32``
# en produit 64). Simple avertissement : bloquer un déploiement existant sur ce seul
# critère ferait plus de dégâts que le risque qu'il couvre.
_MIN_RECOMMENDED_SECRET_LENGTH = 32


class StartupConfigurationError(RuntimeError):
    """Configuration inutilisable : l'application doit refuser de démarrer."""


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
    # Défaut = production : une variable absente doit FERMER les gardes, pas les ouvrir.
    # Le développement local est le cas où l'on peut demander une variable explicite ;
    # la production est le cas où l'oubli doit être sans conséquence.
    APP_ENV: AppEnv = "production"
    LOG_LEVEL: str = "info"

    # --- Database -------------------------------------------------------------
    # Default targets the docker-compose postgres service. Overridden in tests.
    DATABASE_URL: str = "postgresql+psycopg://etic:etic@localhost:5432/etic"

    # --- Google OpenID Connect ------------------------------------------------
    # Timeout de l'appel sortant vers le point de terminaison de jeton de Google
    # (api/v1/auth.py). Cet appel est BLOQUANT et part d'un endpoint non authentifié :
    # chaque seconde d'attente est une seconde de worker du threadpool anyio confisquée
    # par un attaquant. Court exprès ; Google répond en ~200 ms.
    GOOGLE_TOKEN_TIMEOUT_SECONDS: float = 5.0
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
    # COUPLAGE : n'a de sens qu'avec GOOGLE_ALLOWED_HOSTED_DOMAIN renseigné, faute de quoi
    # « valide » veut dire « n'importe quel compte Google du monde ». La combinaison est
    # refusée au démarrage (check_startup_configuration).
    AUTO_ENROLL: bool = False

    # --- CORS -----------------------------------------------------------------
    # Comma-separated list of allowed origins.
    ALLOWED_ORIGINS: str = ""

    # --- Rate limiting (main.RateLimitMiddleware) ------------------------------
    # Interrupteur d'urgence uniquement : le laisser à False en production revient à
    # rouvrir le déni de service décrit dans main.RateLimitMiddleware.
    RATE_LIMIT_ENABLED: bool = True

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
    # Dimanche 03:00 — aligné sur .env.example, qui est la valeur réellement déployée.
    # Un défaut qui contredit la valeur déployée est un piège : il ne se manifeste que le
    # jour où quelqu'un déploie sans .env complet, et alors la cadence change en silence.
    BACKUP_MEDIA_CRON: str = "0 3 * * 0"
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
    MEDIA_BACKUP_SNAPSHOTS: int = 4  # aligné sur .env.example (valeur déployée)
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
    # Mode strict de la sentinelle média (``.media-root``, cf. services/files.py).
    #
    # POURQUOI CE RÉGLAGE EXISTE. La sentinelle prouve que ``MEDIA_ROOT`` est bien le volume
    # média et pas un répertoire quelconque — c'est ce qui empêche le reaper de travailler sur
    # une arborescence qui n'est pas la bonne, et l'API d'écrire des photos dans le système de
    # fichiers éphémère du conteneur. Mais elle a un angle mort : **un point de montage vide est
    # indiscernable d'un volume neuf**. Sans marqueur ni contenu, on ne peut pas deviner si le
    # volume a échoué à se monter ou s'il s'agit d'une première installation — alors on pose la
    # sentinelle, ce qui est le bon choix pour la première installation et le mauvais pour un
    # volume absent.
    #
    # Le passer à ``true`` lève l'ambiguïté : le démarrage est REFUSÉ si la sentinelle manque.
    # C'est le réglage à activer UNE FOIS le stock média initialisé (donc après le premier
    # démarrage) — à partir de là, une sentinelle absente ne peut plus signifier « volume neuf »,
    # seulement « volume pas monté », et il vaut mieux ne pas démarrer que perdre des fichiers.
    MEDIA_ROOT_REQUIRE_SENTINEL: bool = False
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

    @field_validator("APP_ENV", mode="before")
    @classmethod
    def _normalise_app_env(cls, value: object) -> object:
        """Canonicalise ``APP_ENV`` et refuse tout ce qui n'est pas reconnu.

        « production », « PRODUCTION » et « prod » désignent la même chose ; « produciton »
        ne désigne rien. Avant ce validateur, une faute de frappe était interprétée comme
        « pas la production » et desserrait quatre gardes d'un coup. Elle fait maintenant
        échouer la construction des settings, donc le démarrage.
        """
        if not isinstance(value, str):
            return value
        key = value.strip().lower()
        if key not in _APP_ENV_ALIASES:
            raise ValueError(
                f"APP_ENV={value!r} inconnu. Valeurs acceptées : "
                "development | test | production (alias : dev, prod)."
            )
        return _APP_ENV_ALIASES[key]

    @property
    def allowed_origins_list(self) -> list[str]:
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.APP_ENV == "production"

    @property
    def is_test(self) -> bool:
        return self.APP_ENV == "test"

    @property
    def mock_auth_enabled(self) -> bool:
        """Mock auth is only ever allowed outside production."""
        return self.AUTH_MODE == "mock" and not self.is_production


def _secret_problem(name: str, value: str) -> str | None:
    """Message d'erreur si le secret ``name`` est inutilisable, sinon ``None``."""
    if not value.strip():
        return f"{name} est vide."
    if value.strip().lower() in PLACEHOLDER_SECRETS:
        return (
            f"{name} vaut encore le placeholder de .env.example — cette valeur est publique, "
            "n'importe qui pourrait forger une session. Générez-en une : openssl rand -hex 32."
        )
    return None


def check_startup_configuration(settings: Settings) -> list[str]:
    """Valide la configuration au démarrage. Lève sur une erreur fatale.

    Appelée depuis le ``lifespan`` de l'application (main.py) : une exception ici fait
    échouer le démarrage d'uvicorn, ce qui est le but. Sans cette garde, une API avec un
    secret vide démarrait, répondait ``/health`` — et personne ne pouvait se connecter ;
    on le découvrait au premier login (500 ``server_misconfigured``). Un service qui ne
    peut pas remplir sa fonction doit refuser de démarrer, pas prétendre être en bonne santé.

    Les contrôles sur les SECRETS ne regardent pas ``APP_ENV`` : c'est délibéré. Faire
    dépendre la sûreté d'une seule variable d'environnement est précisément la faille que
    cette fonction ferme (voir le docstring du module). Les contrôles qui n'ont de sens
    qu'en production (mode mock, identifiants Google, CORS) restent, eux, conditionnels.

    Retourne la liste des avertissements non bloquants ; l'appelant les journalise.
    """
    errors: list[str] = []
    warnings: list[str] = []

    for name in ("SESSION_SECRET", "INTERNAL_JWT_SECRET"):
        value = getattr(settings, name)
        problem = _secret_problem(name, value)
        if problem:
            errors.append(problem)
        elif len(value.strip()) < _MIN_RECOMMENDED_SECRET_LENGTH:
            warnings.append(
                f"{name} fait moins de {_MIN_RECOMMENDED_SECRET_LENGTH} caractères : "
                "générez-le avec `openssl rand -hex 32`."
            )

    # Deux familles de jetons, deux clés : c'est ce qui garantit qu'un jeton applicatif ne
    # peut jamais se vérifier comme un jeton de session (auth/app_tokens.py). Une clé
    # partagée annulerait cette séparation sans qu'aucun test ne s'en aperçoive.
    if (
        settings.SESSION_SECRET.strip()
        and settings.SESSION_SECRET.strip() == settings.INTERNAL_JWT_SECRET.strip()
    ):
        errors.append(
            "SESSION_SECRET et INTERNAL_JWT_SECRET sont identiques : les deux familles de "
            "jetons doivent être signées par des clés distinctes."
        )

    # AUTO_ENROLL sans domaine hébergé : « valide » cesse de vouloir dire « de l'association »
    # et se met à vouloir dire « n'importe quel compte Google du monde ». Le nouveau membre
    # n'obtient aucune permission RBAC (aucun groupe ne lui est attribué), mais il est ACTIF —
    # et « être un membre actif » est la seule et unique condition pour obtenir un code SSO
    # (api/v1/auth.py::sso_authorize n'exige aucune permission). Un inconnu peut donc se
    # connecter à tous les satellites, dont chacun est libre de traiter « membre actif » comme
    # « membre de l'association ». Refus, et non simple avertissement : la combinaison n'a
    # aucun usage légitime, et son mode de défaillance est SILENCIEUX — rien ne casse, des
    # inconnus deviennent simplement membres. Ce contrôle ne regarde pas APP_ENV : le piège
    # se désamorce en renseignant GOOGLE_ALLOWED_HOSTED_DOMAIN, pas en changeant d'étiquette
    # d'environnement.
    if settings.AUTO_ENROLL and not (settings.GOOGLE_ALLOWED_HOSTED_DOMAIN or "").strip():
        errors.append(
            "AUTO_ENROLL=true sans GOOGLE_ALLOWED_HOSTED_DOMAIN : n'importe quel compte Google "
            "du monde deviendrait un membre ACTIF — donc autorisé à obtenir un code SSO pour "
            "toutes les applications satellites. Renseignez le domaine Workspace de "
            "l'association (ex. etic-insa.com), ou laissez AUTO_ENROLL=false."
        )

    if settings.is_production:
        if settings.AUTH_MODE != "google":
            errors.append("AUTH_MODE doit valoir 'google' en production (mode mock interdit).")
        if not settings.GOOGLE_CLIENT_ID or not settings.GOOGLE_CLIENT_SECRET:
            errors.append(
                "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET manquants : aucune connexion "
                "ne pourrait aboutir."
            )
        if not settings.allowed_origins_list:
            warnings.append(
                "ALLOWED_ORIGINS est vide : le frontend d'administration sera bloqué par CORS."
            )
        if not settings.RATE_LIMIT_ENABLED:
            warnings.append(
                "RATE_LIMIT_ENABLED=false en production : les endpoints de connexion ne sont "
                "plus protégés contre la saturation du threadpool."
            )

    if errors:
        raise StartupConfigurationError(
            "Configuration invalide, démarrage refusé :\n  - " + "\n  - ".join(errors)
        )
    return warnings


@lru_cache
def get_settings() -> Settings:
    return Settings()


# Module-level singleton for convenient imports. Tests set env vars before import.
settings = get_settings()

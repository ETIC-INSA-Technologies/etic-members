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
from urllib.parse import urlsplit

from pydantic import Field, field_validator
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

# En dessous, un secret HS256 est trop court pour être sérieux (``openssl rand -hex 32`` en
# produit 64). Simple avertissement : bloquer un déploiement existant là-dessus ferait plus de
# dégâts que le risque couvert.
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

    # Défaut = production : une variable absente doit FERMER les gardes, pas les ouvrir.
    APP_ENV: AppEnv = "production"
    LOG_LEVEL: str = "info"

    # RUNTIME connection — rôle `eticmembers_app` (DML seul : SELECT/INSERT/UPDATE/DELETE,
    # pas de CREATE). En production la base vit sur l'instance mutualisée ETIC Data
    # (hôte `etic-data-cb7s2d`, base `eticmembers`) ; le défaut ci-dessous cible le
    # postgres de dev du compose (profil "dev"), qui simule cette instance. Overridden in tests.
    DATABASE_URL: str = (
        "postgresql+psycopg://eticmembers_app:eticmembers_app@localhost:5432/eticmembers"
    )
    # MIGRATIONS connection — rôle `eticmembers_owner` (propriétaire de la base : DDL).
    # Lue par alembic/env.py, qui retombe sur DATABASE_URL avec un avertissement si absente.
    # La séparation owner/app est ce qui permet de retirer UPDATE/DELETE au runtime sur le
    # journal d'audit (migration 0029) : le rôle app ne possède aucune table, ses REVOKE
    # tiennent. Ne jamais donner cette URL à l'application elle-même.
    DATABASE_URL_OWNER: str | None = None

    # Appel sortant BLOQUANT depuis un endpoint non authentifié (api/v1/auth.py) : chaque seconde
    # d'attente est un worker du threadpool anyio confisqué par un attaquant. Court exprès ;
    # Google répond en ~200 ms.
    GOOGLE_TOKEN_TIMEOUT_SECONDS: float = 5.0
    GOOGLE_CLIENT_ID: str = ""
    # Server-side only, for the authorization-code exchange (api/v1/auth.py). Google requires it
    # even with PKCE; it is never sent to the browser.
    GOOGLE_CLIENT_SECRET: str = ""
    # Optional restriction to a single Google Workspace hosted domain (hd claim).
    GOOGLE_ALLOWED_HOSTED_DOMAIN: str | None = None

    # "google" = real OIDC verification (prod). "mock" = accept dev/test tokens.
    AUTH_MODE: Literal["google", "mock"] = "google"
    # Auto-enroll unknown-but-valid Google accounts as members (no RBAC groups granted).
    # COUPLAGE : n'a de sens qu'avec GOOGLE_ALLOWED_HOSTED_DOMAIN renseigné, sans quoi « valide »
    # veut dire « n'importe quel compte Google du monde ». Combinaison refusée au démarrage
    # (check_startup_configuration).
    AUTO_ENROLL: bool = False

    # Comma-separated list of allowed origins. Exact origins ONLY, never ``*``: the SPA sends
    # its login/logout calls with credentials (the SSO cookie, auth/sso_cookie.py), and a
    # wildcard with credentials is refused by browsers — and would be refused at startup here.
    ALLOWED_ORIGINS: str = ""
    # Public URL of the admin SPA (no trailing slash). ``GET /api/v1/auth/sso/authorize``
    # sends an anonymous browser there (``/login?resume=…``) and an incomplete profile to its
    # ``/profile`` page. Defaults to the first allowed origin, which is the SPA in production.
    ADMIN_FRONTEND_URL: str = ""
    # Public base URL of THIS API as browsers reach it (scheme + host, no path, no trailing
    # slash — e.g. https://auth.etic-insa.com). Used to build the absolute ``resume`` URL the
    # SPA navigates back to after login. Behind a reverse proxy uvicorn sees the internal
    # host (and ``http``), so in production it is REQUIRED (check_startup_configuration):
    # a resume URL built from what uvicorn sees would point the browser at the container.
    # Its registrable domain must also match ADMIN_FRONTEND_URL's, or the SSO cookie
    # (auth/sso_cookie.py) becomes a third-party cookie — warned at startup, not refused.
    API_PUBLIC_URL: str = ""

    # Proxys de confiance pour ``X-Forwarded-For`` / ``X-Forwarded-Proto`` : IP ou CIDR séparés
    # par des virgules. N'est PAS lue par l'application elle-même mais par uvicorn
    # (``--forwarded-allow-ips``, backend/docker-entrypoint.sh, même variable et même défaut) :
    # seules les connexions venant de ces adresses voient leur IP cliente réécrite depuis XFF.
    # Déclarée ici pour que check_startup_configuration puisse la contrôler. En production
    # derrière Traefik, renseigner le sous-réseau du proxy sur dokploy-network : avec le défaut
    # 127.0.0.1, toutes les requêtes semblent venir du proxy — le quota par IP du limiteur
    # (main.RateLimitMiddleware) devient un quota global et l'audit ne voit que le proxy.
    # ``*`` est refusé en production : tout client pourrait alors forger son IP.
    FORWARDED_ALLOW_IPS: str = "127.0.0.1"

    # Interrupteur d'urgence uniquement : à False en production, rouvre le déni de service décrit
    # dans main.RateLimitMiddleware.
    RATE_LIMIT_ENABLED: bool = True

    # Lifetime of the ETIC session token minted at login (auth/session.py). The Google ID token it
    # replaces always expires after one hour, which is why "rester connecté" needs a token of ours.
    # Le texte sous la case « Rester connecté » (admin-frontend LoginPage.tsx) annonce ces deux
    # durées en dur : le mettre à jour si on les change.
    SESSION_TOKEN_TTL_SECONDS: int = 2 * 3600  # 2 hours
    SESSION_REMEMBER_ME_TTL_SECONDS: int = 30 * 24 * 3600  # 30 days

    # Lifetime of the one-time authorization codes minted by /auth/sso/authorize. They
    # only need to survive one browser redirect, so keep this short.
    SSO_CODE_TTL_SECONDS: int = 60
    # Lifetime of the per-application user tokens minted at the code exchange
    # (auth/app_tokens.py). Satellites re-check status/permissions at introspection, so
    # this does not bound revocation — only how long a satellite session can go without
    # a new SSO round-trip.
    APP_TOKEN_TTL_SECONDS: int = 3600  # 1 hour
    # ABSOLUTE lifetime of a satellite session, carried by the refresh-token family minted at
    # the code exchange (models/sso_refresh_token.py). Aligned on SESSION_REMEMBER_ME_TTL_SECONDS:
    # a satellite never holds a session longer than the admin itself. Rotation does not
    # extend it. Global setting; a per-application value only if a satellite proves the need.
    SSO_REFRESH_TOKEN_TTL_SECONDS: int = 30 * 24 * 3600  # 30 days
    # Rotation grace window: re-presenting an already-consumed refresh token within this many
    # seconds returns the SAME response as the first time (idempotent), instead of counting as
    # a replay. Two parallel requests of one browser tab carry the same old token; without the
    # grace, the second one would trip the theft detection and log the legitimate user out.
    # Beyond it, reuse revokes the whole family. 10 s is plenty for the parallel requests of a
    # single tab (they are fired together, not seconds apart); every extra second is time
    # during which a stolen-then-replayed token is NOT detected.
    SSO_REFRESH_REUSE_GRACE_SECONDS: int = 10

    # Secret rotation with overlap (services/applications.rotate_secret): the previous
    # application secret keeps authenticating for this long after a rotation, so a satellite
    # can be redeployed with the new secret without a window where every call fails. One
    # previous secret at a time; revocation clears it immediately.
    APPLICATION_SECRET_OVERLAP_SECONDS: int = 24 * 3600  # 24 hours

    # Signs the ETIC session tokens (HS256, auth/session.py). Anyone holding it can forge
    # any member's session; rotating it invalidates every session in flight.
    SESSION_SECRET: str = ""
    # Signs the per-application user tokens handed to satellites (auth/app_tokens.py).
    # Kept distinct from SESSION_SECRET so neither token kind can ever verify as the
    # other. Rotating it only invalidates the access tokens in flight (<= APP_TOKEN_TTL,
    # 1 hour): the refresh-token families are random values hashed in the database, not
    # signed, so a satellite simply refreshes and carries on. To cut EVERY satellite
    # session at once: python scripts/revoke_sso_sessions.py --yes.
    INTERNAL_JWT_SECRET: str = ""

    # ``Secure`` attribute of the SSO cookie (auth/sso_cookie.py) outside production —
    # always set in production. Safari refuses a Secure cookie on http://localhost (Chrome
    # and Firefox allow it): set it to false ONLY to test the SSO flow locally under Safari.
    SSO_COOKIE_SECURE_IN_DEV: bool = True

    ADMIN_BOOTSTRAP_EMAIL: str | None = None
    # Nombre de dumps conservés PAR BASE dans le bucket (défaut du réglage
    # `db_backup_max_count`, éditable dans « Paramètres »). Les plus anciens sont élagués.
    BACKUP_MAX_COUNT: int = 8
    # Bases de l'instance ETIC Data que le service backup dumpe et que la page « Gestion
    # serveur » supervise. Le service backup d'ETIC Members est le plan de sauvegarde de
    # TOUTE l'instance mutualisée — y compris `eticdocs`, qu'il ne fait que lire (rôle
    # etic_backup, lecture seule). `auto` (défaut) : DÉCOUVERTE dans le catalogue
    # (`pg_database`, hors templates et `postgres`) par le service backup ET par l'API —
    # une base ajoutée à l'instance est dumpée et supervisée sans redéploiement (il suffit
    # que `etic_backup` ait CONNECT dessus ; sinon la panne est bruyante, pas silencieuse).
    # Une liste explicite (`eticmembers,eticdocs`) fige le périmètre si besoin.
    BACKUP_DATABASES: str = "auto"
    # Connexion du service backup à l'instance ETIC Data : le rôle `etic_backup` (lecture
    # seule, `pg_read_all_data`), JAMAIS le superuser ni les rôles owner/app. Les défauts
    # visent le postgres jetable du profil dev (scripts/init_db_roles.sql) ; en prod,
    # Dokploy fournit BACKUP_PGHOST=etic-data-cb7s2d et BACKUP_PGPASSWORD.
    BACKUP_PGHOST: str = "postgres"
    BACKUP_PGPORT: int = 5432
    BACKUP_PGUSER: str = "etic_backup"
    BACKUP_PGPASSWORD: str = "etic_backup"
    # Base de RATTACHEMENT des requêtes de catalogue (découverte, pg_dumpall --globals-only) :
    # etic_backup n'a pas CONNECT sur `postgres` (cloisonnement voulu) — on passe par une base
    # applicative, pg_database étant global.
    BACKUP_PGDATABASE: str = "eticmembers"
    # Répertoire de travail du service backup (dumps et archives en transit, le temps de
    # les vérifier, chiffrer et envoyer ; nettoyé après chaque artefact). Vide = le tmp du
    # conteneur. Ce n'est PAS un lieu de stockage : rien n'y survit à un cycle.
    BACKUP_WORK_DIR: str = ""

    # ── STOCKAGE des sauvegardes : Object Storage S3 (OVH, bucket « ETIC Data ») ─────────
    # Depuis la bascule « S3 seul », le bucket est le SEUL endroit où une sauvegarde existe :
    # plus aucun volume de sauvegarde sur l'hôte. Le service backup y pousse chaque artefact
    # vérifié (dumps par base, globals, archives média), CHIFFRÉ côté client (AES-256-GCM,
    # core/backup_crypto.py) — le cahier §21.4 exige le chiffrement de toute sauvegarde
    # stockée hors de l'infrastructure principale, et l'hébergeur ne doit jamais voir une
    # base nominative en clair. L'API se contente d'inventorier le bucket pour la page
    # « Gestion serveur » (services/backup_storage.py). Bucket vide = AUCUNE sauvegarde :
    # toléré en développement local, dénoncé en production (démarrage + incident).
    BACKUP_S3_ENDPOINT_URL: str = ""
    BACKUP_S3_BUCKET: str = ""
    BACKUP_S3_REGION: str = ""
    BACKUP_S3_ACCESS_KEY_ID: str = ""
    BACKUP_S3_SECRET_ACCESS_KEY: str = ""
    # Préfixe optionnel des clés dans le bucket (« etic-members/ » si le bucket est partagé).
    BACKUP_S3_PREFIX: str = ""
    # Clé de chiffrement des artefacts : 32 octets en hexadécimal (`openssl rand -hex 32`).
    # OBLIGATOIRE dès que le bucket est renseigné : rien ne part jamais en clair. À conserver
    # HORS de l'hôte (gestionnaire de secrets) — sans elle, les sauvegardes sont illisibles,
    # ce qui est précisément leur intérêt le jour où l'hôte est compromis.
    BACKUP_S3_ENCRYPTION_KEY: str = ""

    # Signal de vie sortant du service backup (app/maintenance/heartbeat.py), pour un outil
    # de supervision externe « par signal » — sans lui donner accès au socket Docker. Vide :
    # désactivé. Les URL portent souvent un jeton : jamais journalisées. Validées au
    # démarrage du service (``backup_heartbeat_problem``), pas ici : une erreur pydantic
    # recopierait la valeur fautive, donc le jeton, dans les logs.
    BACKUP_HEARTBEAT_URL: str = ""
    BACKUP_HEARTBEAT_FAIL_URL: str = ""
    BACKUP_HEARTBEAT_INTERVAL_SECONDS: int = 300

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

    # Nombre d'archives média conservées dans le bucket. Défaut du réglage
    # `media_backup_max_count` (éditable dans « Paramètres »), comme BACKUP_MAX_COUNT.
    MEDIA_BACKUP_SNAPSHOTS: int = 4  # aligné sur .env.example (valeur déployée)
    # Grace period for the media reaper: a file younger than this is NEVER deleted,
    # even if it currently looks unreferenced. An upload writes the file to disk
    # *before* its DB reference is committed, and the reaper runs in a separate
    # transaction that can't see the uncommitted reference — so without this delay a
    # just-uploaded photo/PDF could be reaped between write and commit. Any value
    # comfortably above the request/transaction lifetime is safe; genuine orphans are
    # simply reaped on a later cycle. Default: 1 hour.
    MEDIA_REAP_MIN_AGE_SECONDS: int = 3600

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

    # Default ceiling on ANY request body (enforced by BodySizeLimitMiddleware before
    # the body is buffered). Safety net so no endpoint — present or future — accepts
    # unbounded uploads by default; must stay above the largest per-file cap plus
    # multipart overhead.
    MAX_REQUEST_BODY_BYTES: int = 8 * 1024 * 1024  # 8 MB

    # Maximum length of a member's free-form note (models/member.py: notes). Enforced by the
    # Pydantic schemas at validation time (a longer value is a 422), not by the column — which
    # is TEXT — so raising this needs no migration. ge=1: a zero/negative cap would make the
    # field unusable.
    NOTES_MAX_LENGTH: int = Field(default=800, ge=1)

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
    def admin_frontend_url(self) -> str:
        """Où renvoyer un navigateur vers le SPA d'administration (sans slash final)."""
        explicit = self.ADMIN_FRONTEND_URL.strip().rstrip("/")
        if explicit:
            return explicit
        origins = self.allowed_origins_list
        return origins[0].rstrip("/") if origins else "http://localhost:5173"

    @property
    def backup_databases_auto(self) -> bool:
        """Découverte des bases dans le catalogue (``BACKUP_DATABASES=auto``)."""
        return self.BACKUP_DATABASES.strip().lower() in ("", "auto")

    @property
    def backup_databases_list(self) -> list[str]:
        """Liste EXPLICITE de bases ; vide en mode ``auto`` (voir
        ``services/system.supervised_databases`` pour la liste effective)."""
        if self.backup_databases_auto:
            return []
        return [d.strip() for d in self.BACKUP_DATABASES.split(",") if d.strip()]

    @property
    def backup_storage_configured(self) -> bool:
        """Stockage des sauvegardes configuré (bucket S3 renseigné) — clé de chiffrement
        comprise ou non : voir :func:`backup_storage_problem` pour la validité."""
        return bool(self.BACKUP_S3_BUCKET.strip())

    def backup_storage_problem(self) -> str | None:
        """Pourquoi le stockage des sauvegardes ne peut PAS fonctionner tel que configuré,
        ou None.

        Utilisé par la garde de démarrage de l'API (avertissement), par l'inventaire de la
        page « Gestion serveur » (statut « mal configuré ») et par le service backup, qui
        REFUSE d'envoyer quoi que ce soit tant qu'un problème subsiste — jamais un artefact
        en clair « en attendant ».
        """
        if not self.backup_storage_configured:
            return None
        missing = [
            name
            for name in (
                "BACKUP_S3_ENDPOINT_URL",
                "BACKUP_S3_ACCESS_KEY_ID",
                "BACKUP_S3_SECRET_ACCESS_KEY",
            )
            if not getattr(self, name).strip()
        ]
        if missing:
            return f"{', '.join(missing)} manquant(s) alors que BACKUP_S3_BUCKET est renseigné."
        key = self.BACKUP_S3_ENCRYPTION_KEY.strip()
        if not key:
            return (
                "BACKUP_S3_ENCRYPTION_KEY est vide : les artefacts ne partiront pas en clair "
                "vers l'hébergeur (cahier §21.4). Générez-la : openssl rand -hex 32."
            )
        if key.lower() in PLACEHOLDER_SECRETS:
            return "BACKUP_S3_ENCRYPTION_KEY vaut encore le placeholder de .env.example."
        if len(key) != 64 or any(c not in "0123456789abcdefABCDEF" for c in key):
            return (
                "BACKUP_S3_ENCRYPTION_KEY doit faire exactement 64 caractères hexadécimaux "
                "(32 octets) : openssl rand -hex 32."
            )
        return None

    def backup_heartbeat_problem(self) -> str | None:
        """Pourquoi le signal de vie du service backup est mal configuré, ou None.

        Le service refuse de démarrer tant qu'un problème subsiste. Le message nomme la
        variable, jamais sa valeur : une URL de signal porte souvent un jeton secret.
        """
        for name in ("BACKUP_HEARTBEAT_URL", "BACKUP_HEARTBEAT_FAIL_URL"):
            value = getattr(self, name).strip()
            if value and not _is_http_url(value):
                return (
                    f"{name} doit être une URL http:// ou https:// complète (avec un hôte), "
                    "ou rester vide pour désactiver ce signal."
                )
        if self.BACKUP_HEARTBEAT_INTERVAL_SECONDS < 60:
            return (
                f"BACKUP_HEARTBEAT_INTERVAL_SECONDS={self.BACKUP_HEARTBEAT_INTERVAL_SECONDS} : "
                "le minimum est 60 secondes (défaut : 300)."
            )
        return None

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


def _is_http_url(value: str) -> bool:
    """URL ``http(s)://`` avec un hôte."""
    try:
        parts = urlsplit(value)
        parts.port  # noqa: B018 - lève sur un port illisible (« :abc »)
    except ValueError:
        return False
    return parts.scheme.lower() in ("http", "https") and bool(parts.hostname)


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


def _registrable_domain(url: str) -> str | None:
    """Domaine enregistrable approximé (eTLD+1) : les deux derniers labels de l'hôte.

    Approximation suffisante pour comparer ``admin.etic-insa.com`` et ``auth.etic-insa.com``
    (« etic-insa.com » des deux côtés) sans embarquer la liste publique des suffixes. Un
    hôte sans point (localhost) ou une adresse IP est rendu tel quel. ``None`` si l'URL n'a
    pas d'hôte : rien à comparer.
    """
    host = urlsplit(url.strip()).hostname
    if not host:
        return None
    labels = host.lower().split(".")
    if len(labels) < 2 or labels[-1].isdigit():
        return host.lower()
    return ".".join(labels[-2:])


def check_startup_configuration(settings: Settings) -> list[str]:
    """Valide la configuration au démarrage. Lève sur une erreur fatale.

    Appelée depuis le ``lifespan`` de l'application (main.py) : une exception ici fait
    échouer le démarrage d'uvicorn, ce qui est le but. Sans cette garde, une API avec un
    secret vide démarrait, répondait ``/api/health`` — et personne ne pouvait se connecter ;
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

    # Stockage des sauvegardes : une configuration incohérente (bucket sans clé, clé
    # illisible…) n'est pas fatale pour l'API — elle n'envoie rien elle-même — mais elle doit
    # être dite dès le démarrage, pas découverte des semaines plus tard sur la page
    # « Sauvegardes ». Le service backup, lui, refuse de sauvegarder tant que ça dure.
    storage_problem = settings.backup_storage_problem()
    if storage_problem:
        warnings.append(f"Stockage des sauvegardes inopérant : {storage_problem}")

    if "*" in settings.allowed_origins_list:
        errors.append(
            "ALLOWED_ORIGINS contient « * » : les appels de connexion du SPA portent des "
            "identifiants (cookie SSO), ce qu'un joker CORS interdit. Listez les origines exactes."
        )

    if settings.is_production:
        if not settings.backup_storage_configured:
            warnings.append(
                "BACKUP_S3_BUCKET est vide : AUCUNE sauvegarde ne sera prise — le bucket S3 "
                "est le seul lieu où une sauvegarde existe (cahier §21.4)."
            )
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
        # Derrière Traefik, uvicorn voit http://api:8000 : sans URL publique, l'URL de
        # reprise remise au SPA par GET /auth/sso/authorize pointerait vers le conteneur.
        # Le SPA reconstruit l'origine, mais l'API ne doit pas distribuer une URL fausse.
        # Nouvelle garde bloquante du durcissement SSO : voir README « Mise à niveau vers le
        # SSO durci » — la variable doit exister AVANT le déploiement.
        if not settings.API_PUBLIC_URL.strip():
            errors.append(
                "API_PUBLIC_URL est vide : derrière le reverse proxy, l'URL de reprise du SSO "
                "serait construite sur l'hôte interne. Ajoutez à l'environnement (Dokploy → "
                "Environment) l'URL publique de l'API, sans chemin ni slash final : "
                "API_PUBLIC_URL=https://auth.etic-insa.com"
            )
        # Proxys de confiance d'uvicorn (lus par l'entrypoint, pas par l'application) : c'est
        # d'eux que dépend l'IP cliente vue par le limiteur de débit et le journal d'audit.
        forwarded = [ip.strip() for ip in settings.FORWARDED_ALLOW_IPS.split(",") if ip.strip()]
        if "*" in forwarded:
            errors.append(
                "FORWARDED_ALLOW_IPS contient « * » : uvicorn croirait X-Forwarded-For de "
                "n'importe quel client, qui pourrait forger son IP (limiteur par IP contourné, "
                "journal d'audit falsifié). Renseignez le sous-réseau du reverse proxy "
                "(docker network inspect dokploy-network → Subnet)."
            )
        elif not forwarded or all(ip in ("127.0.0.1", "localhost") for ip in forwarded):
            warnings.append(
                "FORWARDED_ALLOW_IPS vaut "
                f"« {settings.FORWARDED_ALLOW_IPS.strip() or '(vide)'} » : derrière Traefik, "
                "toutes les requêtes sembleront venir du proxy — le quota par IP devient un "
                "quota global et l'audit n'enregistre que l'IP du proxy. Renseignez le "
                "sous-réseau du proxy (docker network inspect dokploy-network → Subnet)."
            )

    # Le cookie SSO est posé par l'API et lu à la navigation depuis le SPA : si les deux ne
    # partagent pas le même domaine enregistrable, c'est un cookie tiers — bloqué par défaut
    # par Safari et, de plus en plus, par les autres navigateurs. Le flux ne casse pas
    # bruyamment : l'utilisateur se retrouve simplement renvoyé sur /login en boucle.
    # (Comparé seulement si le SPA est configuré : le repli sur localhost:5173 ne dit rien
    # du déploiement, et l'absence d'ALLOWED_ORIGINS a déjà son avertissement.)
    api_domain = _registrable_domain(settings.API_PUBLIC_URL)
    admin_domain = _registrable_domain(settings.admin_frontend_url)
    spa_configured = bool(settings.ADMIN_FRONTEND_URL.strip() or settings.allowed_origins_list)
    if spa_configured and api_domain and admin_domain and api_domain != admin_domain:
        warnings.append(
            f"API_PUBLIC_URL ({api_domain}) et le SPA d'administration ({admin_domain}) ne "
            "partagent pas le même domaine enregistrable : le cookie SSO serait un cookie "
            "tiers, que les navigateurs bloquent. Servez l'API et le SPA sous le même domaine."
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

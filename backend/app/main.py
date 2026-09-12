"""FastAPI application factory: middleware, exception handlers, router registration."""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.ext import api_ext
from app.api.v1 import api_v1
from app.api.v1.health import router as health_router
from app.core.config import check_startup_configuration, settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging, get_logger
from app.schemas.common import ErrorEnvelope
from app.services import app_settings

logger = get_logger("app.main")

# Security headers applied to every response (reverse proxy handles TLS/HSTS in prod).
#
# La CSP d'une API : rien ne doit jamais être chargé ni exécuté depuis une de ses réponses.
# ``default-src 'none'`` couvre tout d'un coup ; les trois autres directives ferment ce qu'il
# ne couvre pas (pas de repli sur ``default-src``). Utile malgré le ``nosniff`` : neutralise un
# JSON réfléchi qu'un navigateur interpréterait, et double ``X-Frame-Options``. La CSP du SPA
# vit dans admin-frontend/nginx.conf.
_API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "X-XSS-Protection": "0",
    "Content-Security-Policy": _API_CSP,
}

# Seules pages HTML servies par l'API : Swagger/ReDoc chargent leurs scripts et styles
# depuis un CDN, donc ``default-src 'none'`` les afficherait vides. Elles sont désactivées
# en production (docs_url=None), cette exception ne concerne donc que le développement.
_CSP_EXEMPT_PATHS = frozenset({"/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"})


# Toute erreur de cette API sort dans la même enveloppe (``core/errors``). On la déclare une
# fois, sur les routeurs, plutôt que route par route : les codes listés sont exactement ceux
# que ``_STATUS_CODE_MAP`` sait produire.
_ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    code: {"model": ErrorEnvelope, "description": description}
    for code, description in (
        (400, "Requête malformée."),
        (401, "Authentification requise ou session révoquée."),
        (403, "Permission insuffisante, ou compte désactivé."),
        (404, "Ressource introuvable."),
        (409, "Conflit (doublon, brouillon modifié entre-temps, plan périmé…)."),
        (413, "Corps de requête trop volumineux."),
        (422, "Validation échouée."),
        (429, "Trop de requêtes."),
        (500, "Erreur interne."),
    )
}


class BodySizeLimitMiddleware:
    """Reject any request body over the ``max_request_body_bytes`` setting (413).

    Default safety net so no endpoint accepts unbounded uploads: per-file rules
    (photo/BA, see ``services/files.py``) still apply their own smaller caps, but they
    only run *after* the body has been read — this middleware is what stops an abusive
    multi-GB body from being buffered at all. Honest clients are cut off by the
    ``Content-Length`` check before any transfer; chunked/lying clients are cut off
    mid-stream as soon as the counted bytes exceed the cap.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    @staticmethod
    def _max_bytes() -> int:
        """The live cap: admin-overridable (app_settings), .env default as fallback."""
        try:
            return app_settings.get_all_cached()["max_request_body_bytes"]
        except Exception:  # noqa: BLE001 — a settings read must never 500 a request
            return settings.MAX_REQUEST_BODY_BYTES

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        max_bytes = self._max_bytes()

        declared = next((v for k, v in scope.get("headers", []) if k == b"content-length"), None)
        if declared is not None:
            try:
                if int(declared) > max_bytes:
                    response = JSONResponse(
                        status_code=413,
                        content={
                            "error": {
                                "code": "payload_too_large",
                                "message": "Fichier ou requête trop volumineux.",
                                "details": {"max_bytes": max_bytes},
                            }
                        },
                    )
                    await response(scope, receive, send)
                    return
            except ValueError:
                pass  # malformed header — let the server/framework reject it

        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > max_bytes:
                    # Must be an HTTPException: FastAPI re-raises those from body
                    # parsing (anything else is swallowed into a generic 400). The
                    # registered handler maps 413 to the payload_too_large envelope.
                    raise StarletteHTTPException(413, "Fichier ou requête trop volumineux.")
            return message

        await self.app(scope, limited_receive, send)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        response = await call_next(request)
        for key, value in _SECURITY_HEADERS.items():
            if key == "Content-Security-Policy" and request.url.path in _CSP_EXEMPT_PATHS:
                continue
            response.headers.setdefault(key, value)
        return response


@dataclass(frozen=True)
class RateLimitRule:
    """Plafonds d'un chemin sur une fenêtre glissante.

    ``per_ip`` protège les utilisateurs les uns des autres ; ``per_endpoint`` est le
    garde-fou global qui protège le SERVEUR — il tient même quand la clé par IP est
    contournée (X-Forwarded-For falsifié, botnet). C'est lui qui borne réellement le nombre
    de workers du threadpool qu'un attaquant peut immobiliser.
    """

    per_ip: int
    per_endpoint: int
    window_seconds: float = 60.0


# Chemins limités : uniquement ce qui est joignable sans compte (ou avec un secret devinable)
# et coûteux.
#
# /api/v1/auth/google/token : non authentifié, synchrone, appel HTTP sortant bloquant vers
#   Google (api/v1/auth.py). 60 req/min x 5 s de timeout = au pire ~5 des 40 workers du
#   threadpool occupés. Épuise aussi le quota OAuth Google de l'association si on le laisse
#   marteler.
# /api/ext/v1/sso/token : échange SSO et rafraîchissement. Authentifié par un secret
#   d'application, mais chaque tentative déclenche un hachage et des requêtes SQL. Plafond
#   par IP plus large — un satellite légitime appelle depuis une seule IP, pour tous ses
#   utilisateurs. /sso/revoke : mêmes valeurs, même surface (un jeton deviné par requête).
# /api/ext/v1/directory/* : annuaire externe. Même motif que /sso/token : chaque requête,
#   même mal authentifiée, coûte un hachage + du SQL, et ces chemins sont une surface de
#   brute-force du secret d'application. Plafonds par IP larges (un satellite légitime
#   pagine depuis une seule IP). /directory/members/{id} n'est pas couvrable par ce lookup
#   par chemin exact — même lacune acceptée que /api/ext/v1/me.
# /api/ext/v1/authz/permissions : droits d'un membre, authentifié par le seul secret
#   d'application — donc même surface de brute-force que ci-dessus, et appelé à chaque rendu
#   d'une carte CRM côté satellite. Le member_id est un paramètre de requête précisément pour
#   que ce chemin exact soit couvrable ici. Plafonds larges : tout le trafic d'un satellite
#   sort d'une seule IP de VPS.
_RATE_LIMIT_RULES: dict[str, RateLimitRule] = {
    "/api/v1/auth/google/token": RateLimitRule(per_ip=10, per_endpoint=60),
    "/api/ext/v1/sso/token": RateLimitRule(per_ip=30, per_endpoint=200),
    "/api/ext/v1/sso/revoke": RateLimitRule(per_ip=30, per_endpoint=200),
    "/api/ext/v1/directory/members": RateLimitRule(per_ip=60, per_endpoint=300),
    "/api/ext/v1/directory/officers": RateLimitRule(per_ip=30, per_endpoint=120),
    "/api/ext/v1/directory/reference": RateLimitRule(per_ip=30, per_endpoint=120),
    "/api/ext/v1/authz/permissions": RateLimitRule(per_ip=120, per_endpoint=600),
}

# Au-delà, on considère qu'on est attaqué par une source qui fait tourner sa clé (IP
# falsifiée) : on repart de zéro plutôt que de laisser la table grossir sans fin. Le plafond
# global, lui, n'est pas remis à zéro — il continue de protéger le serveur.
_MAX_TRACKED_KEYS = 10_000


class RateLimitMiddleware:
    """Limiteur de débit en mémoire, fenêtre glissante, sur quelques chemins sensibles.

    HYPOTHÈSE EXPLICITE : un seul processus API. Le compteur vit en mémoire ; en multi-worker
    (uvicorn --workers N, réplicas Dokploy), chaque processus a le sien et les plafonds
    effectifs sont multipliés par N. Le jour où l'API passe en multi-process, déplacer le
    compteur dans un magasin partagé (Redis, ou Postgres) est le seul changement à faire — la
    logique de décision est isolée dans :meth:`_check`.

    Compromis délibéré face au coût d'une dépendance Redis pour une association : un limiteur
    imparfait mono-process ferme la porte au déni de service exploitable sans compte ; l'absence
    totale de limiteur (l'état antérieur) la laisse grande ouverte.

    Pas de verrou : la boucle d'événements est mono-thread et ``_check`` ne fait aucun
    ``await``, donc elle s'exécute atomiquement vis-à-vis des autres requêtes.
    """

    def __init__(self, app: ASGIApp, rules: dict[str, RateLimitRule] | None = None) -> None:
        self.app = app
        self.rules = _RATE_LIMIT_RULES if rules is None else rules
        # clé -> horodatages des requêtes retenues dans la fenêtre.
        self._hits: defaultdict[tuple[str, str], deque[float]] = defaultdict(deque)

    @staticmethod
    def _client_ip(scope: Scope) -> str:
        """IP de l'appelant. Derrière le reverse proxy (Traefik/Dokploy), c'est XFF.

        ``X-Forwarded-For`` est falsifiable par un client direct : c'est exactement pourquoi
        chaque règle porte AUSSI un plafond global (``per_endpoint``), qui ne dépend d'aucune
        clé et qu'aucune rotation d'en-tête ne contourne.
        """
        forwarded = next(
            (v for k, v in scope.get("headers", []) if k == b"x-forwarded-for"),
            None,
        )
        if forwarded:
            return forwarded.decode("latin-1").split(",")[0].strip()[:64]
        client = scope.get("client")
        return client[0] if client else "unknown"

    def _consume(self, key: tuple[str, str], limit: int, window: float, now: float) -> float | None:
        """Enregistre un appel. Retourne le délai d'attente si le plafond est atteint."""
        hits = self._hits[key]
        cutoff = now - window
        while hits and hits[0] <= cutoff:
            hits.popleft()
        if len(hits) >= limit:
            return max(0.0, hits[0] + window - now)
        hits.append(now)
        return None

    def _check(self, path: str, ip: str) -> float | None:
        """``None`` si la requête passe, sinon le nombre de secondes à attendre."""
        rule = self.rules.get(path)
        if rule is None:
            return None
        now = time.monotonic()

        if len(self._hits) > _MAX_TRACKED_KEYS:
            logger.warning("Rate limiter: too many tracked keys, resetting the per-IP table")
            self._hits = defaultdict(deque, {k: v for k, v in self._hits.items() if k[0] == ""})

        # Le plafond global d'abord : il doit être décompté même si l'IP est déjà bloquée…
        globally = self._consume(("", path), rule.per_endpoint, rule.window_seconds, now)
        per_ip = self._consume((ip, path), rule.per_ip, rule.window_seconds, now)
        # …mais on rend le délai le plus long des deux.
        if globally is None and per_ip is None:
            return None
        return max(globally or 0.0, per_ip or 0.0)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not settings.RATE_LIMIT_ENABLED:
            await self.app(scope, receive, send)
            return

        retry_after = self._check(scope.get("path", ""), self._client_ip(scope))
        if retry_after is None:
            await self.app(scope, receive, send)
            return

        seconds = max(1, int(retry_after) + 1)
        logger.warning("Rate limited %s (retry after %ds)", scope.get("path"), seconds)
        response = JSONResponse(
            status_code=429,
            content={
                "error": {
                    "code": "rate_limited",
                    "message": "Trop de tentatives. Réessayez dans quelques instants.",
                    "details": {"retry_after_seconds": seconds},
                }
            },
            headers={"Retry-After": str(seconds)},
        )
        await response(scope, receive, send)


# Scheduled member-status changes (mandate handover) are applied on their due day by
# this in-process sweep: once at startup, then hourly, so a change lands within the
# hour of the changeover day without any external scheduler.
_STATUS_SWEEP_SECONDS = 3600.0


def _apply_due_status_changes_once() -> None:
    from app.core.db import SessionLocal
    from app.services import handover
    from app.services import system as system_service

    with SessionLocal() as db:
        applied = handover.apply_due_status_changes(db)
        # Surveillance des sauvegardes depuis l'API plutôt que depuis les conteneurs de
        # sauvegarde : ceux-ci se surveillent mutuellement, mais si les deux sont morts,
        # plus personne ne signale le retard. Idempotent (pas de doublon tant qu'un incident
        # identique est ouvert).
        system_service.check_backup_health(db)
        db.commit()
    if applied:
        logger.info("Applied %d scheduled member status change(s)", applied)


def _record_sweep_failure(detail: str) -> None:
    from app.services import server_events

    server_events.record(
        source="handover",
        message="Échec de l'application des changements de statut programmés",
        detail=detail,
    )


async def _status_change_sweeper() -> None:
    """Boucle du balayage horaire.

    ``asyncio.to_thread`` n'est pas cosmétique : ``_apply_due_status_changes_once`` (et
    ``server_events.record`` en cas d'erreur) font du SQLAlchemy synchrone, qui bloquerait la
    boucle d'événements — donc toutes les requêtes en cours — le temps de l'I/O base de données.
    """
    while True:
        try:
            await asyncio.to_thread(_apply_due_status_changes_once)
        except Exception as exc:  # noqa: BLE001 — the sweep must survive to retry
            logger.exception("Scheduled status sweep failed")
            try:
                # Reporting the failure must not become the failure: this write hits the
                # very database whose unavailability is the likeliest cause of the sweep
                # error, and an exception escaping here would kill the loop for good —
                # the deferred statuses would then never be applied until a restart.
                await asyncio.to_thread(_record_sweep_failure, str(exc))
            except Exception:  # noqa: BLE001
                logger.exception("Could not record the scheduled status sweep failure")
        await asyncio.sleep(_STATUS_SWEEP_SECONDS)


@asynccontextmanager
async def _lifespan(app: FastAPI):
    # Garde de démarrage, avant toute connexion à la base : une exception ici fait échouer le
    # démarrage d'uvicorn. Sans elle, une API configurée avec un secret vide démarrait,
    # répondait « healthy », et personne ne pouvait se connecter — découvert au premier login
    # (500). Pire : avec le secret placeholder du dépôt, elle acceptait des sessions
    # forgeables. Voir core/config.check_startup_configuration pour le détail.
    for warning in check_startup_configuration(settings):
        logger.warning("Configuration: %s", warning)

    # Stock média posé/vérifié avant de servir la moindre requête : un volume non monté doit
    # se voir au déploiement, pas au premier téléversement de photo. Voir
    # services/files.bootstrap_media_root.
    from app.services.files import bootstrap_media_root

    bootstrap_media_root()

    logger.info(
        "ETIC Members API starting (env=%s, auth_mode=%s)",
        settings.APP_ENV,
        settings.AUTH_MODE,
    )
    # Materialise the default application settings so the app_settings table is
    # self-describing and external readers (the backup service) always find a row.
    # Idempotent and never overwrites an admin override.
    try:
        from app.core.db import SessionLocal
        from app.services import app_settings

        with SessionLocal() as db:
            app_settings.ensure_defaults(db)
    except Exception:  # startup must not crash if the DB is briefly unavailable
        logger.exception("Failed to ensure default application settings")
    sweeper = asyncio.create_task(_status_change_sweeper())
    yield
    sweeper.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await sweeper
    logger.info("ETIC Members API shutting down")


def create_app() -> FastAPI:
    configure_logging()

    # NOTE (prod): protect /docs, /redoc and /openapi.json behind auth + an admin
    # permission and/or an IP allowlist (cahier §17.2). Disabled entirely in production
    # unless explicitly re-enabled behind such protection.
    docs_enabled = not settings.is_production
    app = FastAPI(
        title="ETIC Members API",
        version="0.1.0",
        description=(
            "Central members & RBAC API for the ETIC association. "
            "Authentication via Google OpenID Connect; authorization via RBAC "
            "(members -> groups -> permissions)."
        ),
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
        lifespan=_lifespan,
    )

    # Innermost of the custom middleware so its 413 responses still get CORS +
    # security headers from the layers added below.
    app.add_middleware(BodySizeLimitMiddleware)
    # Sous CORS (ajouté ci-dessous, donc plus externe) : une 429 renvoyée ici doit porter
    # les en-têtes CORS, sinon le navigateur affiche une erreur CORS opaque au lieu du
    # message « trop de tentatives ». Au-dessus de tout le reste : le but est de rejeter la
    # rafale AVANT le routage, la validation du corps et surtout l'appel bloquant vers Google.
    app.add_middleware(RateLimitMiddleware)
    # CORS — cahier §16.1.1: never the sole security mechanism.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(SecurityHeadersMiddleware)

    register_exception_handlers(app)

    app.include_router(health_router)  # /health at root
    # ``responses`` déclare l'enveloppe d'erreur DANS l'OpenAPI. Ce n'est pas de la
    # documentation décorative : le frontend dérive ses types de ce schéma, et il branche sa
    # logique sur ``error.code`` (« draft_conflict » -> proposer de recharger, « plan_changed »
    # -> revalider…). Tant que l'enveloppe n'y figurait pas, le modèle ``ErrorEnvelope`` existait
    # côté serveur sans être relié à quoi que ce soit, et le front la réécrivait à la main : un
    # code renommé ici n'aurait donc rien cassé à la compilation — exactement le mode de panne
    # que la génération des types a supprimé partout ailleurs.
    app.include_router(api_v1, responses=_ERROR_RESPONSES)  # /api/v1/* (admin — jetons de session)
    app.include_router(api_ext, responses=_ERROR_RESPONSES)  # /api/ext/v1/* (satellites)

    return app


app = create_app()

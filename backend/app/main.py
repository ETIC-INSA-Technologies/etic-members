"""FastAPI application factory: middleware, exception handlers, router registration."""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass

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
from app.services import app_settings

logger = get_logger("app.main")

# Security headers applied to every response (reverse proxy handles TLS/HSTS in prod).
#
# La CSP d'une API : elle ne rend aucun document, donc rien ne doit jamais être chargé ni
# exécuté depuis une de ses réponses. ``default-src 'none'`` couvre tout d'un coup ; les
# trois autres directives ferment ce que ``default-src`` ne couvre pas (``frame-ancestors``,
# ``base-uri``, ``form-action`` n'ont pas de repli sur ``default-src``). Utile malgré le
# ``nosniff`` : neutralise un JSON réfléchi qu'un navigateur serait amené à interpréter, et
# double ``X-Frame-Options``. La CSP du SPA, elle, vit dans admin-frontend/nginx.conf.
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


# Chemins limités. On ne limite QUE ce qui est à la fois joignable sans compte (ou avec un
# secret devinable) et coûteux — un endpoint authentifié et rapide n'a rien à gagner ici et
# tout à perdre en faux positifs.
#
# /api/v1/auth/google/token : non authentifié, synchrone, fait un appel HTTP sortant
#   bloquant vers Google (voir api/v1/auth.py). 60 req/min x 5 s de timeout = au pire ~5
#   des 40 workers du threadpool occupés simultanément. Épuise aussi le quota OAuth Google
#   de l'association si on le laisse marteler.
# /api/ext/v1/sso/token : échange SSO. Authentifié par un secret d'application, mais
#   n'importe qui peut PRÉSENTER un secret : chaque tentative déclenche un hachage et des
#   requêtes SQL. Plafond par IP plus large — un satellite légitime appelle depuis une seule
#   IP, pour tous ses utilisateurs.
_RATE_LIMIT_RULES: dict[str, RateLimitRule] = {
    "/api/v1/auth/google/token": RateLimitRule(per_ip=10, per_endpoint=60),
    "/api/ext/v1/sso/token": RateLimitRule(per_ip=30, per_endpoint=200),
}

# Au-delà, on considère qu'on est attaqué par une source qui fait tourner sa clé (IP
# falsifiée) : on repart de zéro plutôt que de laisser la table grossir sans fin. Le plafond
# global, lui, n'est pas remis à zéro — il continue de protéger le serveur.
_MAX_TRACKED_KEYS = 10_000


class RateLimitMiddleware:
    """Limiteur de débit en mémoire, fenêtre glissante, sur quelques chemins sensibles.

    HYPOTHÈSE EXPLICITE : **un seul processus API**. Le compteur vit dans la mémoire de ce
    processus. En multi-worker (uvicorn --workers N, réplicas Dokploy), chaque processus a
    son propre compteur et les plafonds effectifs sont multipliés par N — la protection
    existe encore, mais elle est N fois plus lâche que ce qui est écrit ci-dessus. Le jour
    où l'API passe en multi-process, il faut déplacer le compteur dans un magasin partagé
    (Redis, ou une table Postgres) : c'est le seul changement à faire, la logique de décision
    est isolée dans :meth:`_check`.

    Ce compromis est délibéré : l'alternative (dépendance à Redis) coûte une brique
    d'infrastructure pour une association, alors que le déni de service qu'on ferme est,
    lui, exploitable *sans compte*. Un limiteur imparfait mono-process ferme la porte ;
    l'absence totale de limiteur — l'état antérieur, où le code d'erreur 429 existait dans
    core/errors.py sans que rien ne le lève jamais — la laisse grande ouverte.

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
        # Surveillance des sauvegardes depuis l'API, et non depuis les conteneurs de
        # sauvegarde : ceux-ci se surveillent mutuellement, mais si les DEUX sont morts,
        # plus personne ne signale le retard. L'API, elle, est vivante par définition —
        # si elle ne l'est pas, l'absence de sauvegarde n'est plus le problème du jour.
        # Idempotent : ne crée pas de doublon tant qu'un incident identique est ouvert.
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
    ``server_events.record`` dans le chemin d'erreur) font du SQLAlchemy SYNCHRONE. Appelés
    directement, ils bloquent la boucle d'événements — donc TOUTES les requêtes en cours —
    le temps de leur I/O base de données. Une fois par heure et sur une requête vide, l'effet
    était minime ; le jour où la base répond en 5 s, l'API entière se fige 5 s.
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
    # Garde de démarrage — la première chose qui s'exécute, avant toute connexion à la base.
    # Une exception ici fait échouer le démarrage d'uvicorn : c'est le but. Sans elle, une
    # API configurée avec un secret vide démarrait, répondait « healthy » sur /health, et
    # personne ne pouvait se connecter — on le découvrait au premier login (500). Pire : avec
    # le secret placeholder du dépôt, elle démarrait et acceptait des sessions FORGEABLES.
    # Voir core/config.check_startup_configuration pour le détail des contrôles et le
    # raisonnement (notamment : les contrôles de secret ne dépendent PAS de APP_ENV).
    for warning in check_startup_configuration(settings):
        logger.warning("Configuration: %s", warning)

    # Stock média : posé/vérifié AVANT de servir la moindre requête. En mode strict, une
    # sentinelle absente fait échouer le démarrage — un volume non monté doit se voir au
    # déploiement, pas au premier téléversement de photo (trop tard, et par quelqu'un qui n'y
    # peut rien). Voir services/files.bootstrap_media_root.
    from app.services.files import bootstrap_media_root

    bootstrap_media_root()

    logger.info(
        "ETIC Members API starting (env=%s, auth_mode=%s)",
        settings.APP_ENV,
        settings.AUTH_MODE,
    )
    # Materialise the default application settings so the app_settings table is
    # self-describing and external readers (backup scripts) always find a row.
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
    app.include_router(api_v1)  # /api/v1/* (admin API — session tokens)
    app.include_router(api_ext)  # /api/ext/v1/* (satellite API — app credentials + app tokens)

    return app


app = create_app()

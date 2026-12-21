"""FastAPI application factory: middleware, exception handlers, router registration."""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections import defaultdict, deque
from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.ext import api_ext
from app.api.v1 import api_v1
from app.api.v1.health import router as health_router
from app.core.config import check_startup_configuration, settings
from app.core.errors import (
    AppError,
    ExceptionNetMiddleware,
    error_response,
    rate_limited,
    register_exception_handlers,
)
from app.core.logging import (
    REQUEST_ID_HEADER,
    RequestIdMiddleware,
    configure_logging,
    get_logger,
)
from app.schemas.common import ErrorEnvelope
from app.services import app_settings

logger = get_logger("app.main")

# Security headers applied to every response (reverse proxy handles TLS in prod).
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
    # RFC 6749 §5.1 : les réponses qui portent des jetons (échange SSO, rafraîchissement,
    # connexion) ne doivent jamais être mises en cache. Posé sur TOUT plutôt que sur ces
    # seules routes : aucune réponse de cette API n'est cachable (données nominatives servies
    # sous jeton, permissions recalculées à chaque appel), et une route de jetons ajoutée
    # demain ne pourra pas l'oublier. ``setdefault`` : une route qui sait mieux garde sa propre
    # valeur — seuls les téléchargements de photo et de bulletin (api/v1/files.py) dérogent,
    # en ``private, no-cache`` revalidé par ETag.
    "Cache-Control": "no-store",
}

# HSTS : le Traefik de Dokploy redirige HTTP -> HTTPS mais n'envoie PAS cet en-tête (constaté en
# production le 2026-09-16) — sans lui, la première requête d'un navigateur peut partir en clair,
# jeton compris. Posé seulement en production, et pas selon ``request.url.scheme`` : derrière le
# proxy, uvicorn voit ``http`` tant que FORWARDED_ALLOW_IPS ne couvre pas Traefik. Un navigateur
# ignore l'en-tête reçu en HTTP, donc aucun risque à le poser sans condition de schéma. Ni
# ``includeSubDomains`` ni ``preload`` : ils engagent d'autres hôtes que celui-ci.
_HSTS = "max-age=31536000"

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
                    exc = AppError(
                        "payload_too_large",
                        "Fichier ou requête trop volumineux.",
                        413,
                        {"max_bytes": max_bytes},
                    )
                    await error_response(exc)(scope, receive, send)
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


class SecurityHeadersMiddleware:
    """Adds ``_SECURITY_HEADERS`` (and HSTS in production) to every response.

    Pure ASGI, not ``BaseHTTPMiddleware``: the latter runs the app in a separate task and
    re-raises its exceptions, so the 500 of the exception net (core/errors.py) would never
    get through it with its headers, and the request id's ``ContextVar`` would not propagate.
    ``setdefault``: a route that knows better keeps its own value (file downloads'
    ``Cache-Control``)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        with_csp = scope.get("path", "") not in _CSP_EXEMPT_PATHS

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for key, value in _SECURITY_HEADERS.items():
                    if key == "Content-Security-Policy" and not with_csp:
                        continue
                    headers.setdefault(key, value)
                if settings.is_production:
                    headers.setdefault("Strict-Transport-Security", _HSTS)
            await send(message)

        await self.app(scope, receive, send_with_headers)


@dataclass(frozen=True)
class RateLimitRule:
    """Plafonds d'un chemin sur une fenêtre glissante.

    ``per_ip`` protège les utilisateurs les uns des autres ; ``per_endpoint`` est le plafond
    global, tous appelants confondus. Une requête n'est décomptée que si elle passe tous les
    plafonds lus au même moment : refusée par son IP, elle ne touche pas le global — sinon une
    seule IP saturerait le chemin pour tous ses autres appelants.

    Deux régimes, selon ``per_app`` :

    - absent (chemins sans secret d'application) : le middleware applique les deux plafonds
      avant toute exécution. Le global protège le SERVEUR — il tient même quand la clé par IP
      est contournée (botnet, ou proxy de confiance mal renseigné : voir ``_client_ip``) et
      borne le nombre de workers du threadpool qu'un attaquant peut immobiliser. Il faut
      ``per_endpoint / per_ip`` IP distinctes, chacune à son plafond, pour le saturer.
    - renseigné (chemins ``/api/ext/v1/*``) : le middleware n'applique que ``per_ip`` ; le
      global et le plafond par application ne sont décomptés qu'une fois le secret
      d'application vérifié (``require_application`` →
      :meth:`RateLimitMiddleware.check_application`). Un botnet sans secret ne peut donc plus
      faire répondre 429 aux satellites, quel que soit son nombre d'IP ; un secret qui a fuité
      reste borné par ``per_app``. Les requêtes aux identifiants faux, que le global ne borne
      plus, coûtent un SHA-256 et un SELECT sur index unique : ``per_ip`` × le nombre d'IP en
      borne le volume, et les secrets (256 bits) rendent la force brute sans objet.
    """

    per_ip: int
    per_endpoint: int
    per_app: int | None = None
    window_seconds: float = 60.0


# Chemins limités : uniquement ce qui est joignable sans compte (ou avec un secret devinable)
# et coûteux.
#
# Chemins /api/ext/v1/* : ``per_app`` renseigné, égal à ``per_ip`` (un satellite appelle depuis
#   une seule IP), donc global et plafond par application décomptés après vérification du
#   secret (voir RateLimitRule). Les motifs ci-dessous (hachage + SQL par tentative) sont
#   désormais bornés par ``per_ip`` seul.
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
#   par chemin exact — même lacune acceptée que /api/ext/v1/me. /mandates/current : même
#   scope d'application, même surface, mêmes plafonds que /directory/reference.
# /api/ext/v1/authz/permissions : droits d'un membre, authentifié par le seul secret
#   d'application — donc même surface de brute-force que ci-dessus, et appelé à chaque rendu
#   d'une carte CRM côté satellite. Le member_id est un paramètre de requête précisément pour
#   que ce chemin exact soit couvrable ici. Plafonds larges : tout le trafic d'un satellite
#   sort d'une seule IP de VPS.
# /api/ext/v1/sso/introspect : même surface de brute-force du secret (un hachage + du SQL par
#   tentative), mais c'est l'appel le plus fréquent d'un satellite — une introspection par
#   requête utilisateur, cache de 30-60 s au mieux. Les plafonds sont donc bien plus hauts :
#   ils bornent une rafale, pas l'usage normal. Sans règle, c'était le seul chemin à secret
#   d'application laissé sans limite, donc LE chemin d'un brute-force.
# /api/v1/auth/sso/authorize (GET), /session, /accounts et /logout du même préfixe :
#   joignables sans jeton (le premier est une navigation, /accounts lit le cookie SSO, les deux
#   autres échouent en 401 sans Bearer) et chacun vérifie une signature puis interroge la
#   base. Un navigateur légitime n'y passe qu'une poignée de fois par session ; 30/min par IP
#   est déjà large.
_RATE_LIMIT_RULES: dict[str, RateLimitRule] = {
    "/api/v1/auth/google/token": RateLimitRule(per_ip=10, per_endpoint=60),
    "/api/v1/auth/sso/authorize": RateLimitRule(per_ip=30, per_endpoint=300),
    "/api/v1/auth/sso/session": RateLimitRule(per_ip=30, per_endpoint=300),
    "/api/v1/auth/sso/accounts": RateLimitRule(per_ip=30, per_endpoint=300),
    "/api/v1/auth/sso/logout": RateLimitRule(per_ip=30, per_endpoint=300),
    "/api/ext/v1/sso/token": RateLimitRule(per_ip=30, per_endpoint=200, per_app=30),
    "/api/ext/v1/sso/revoke": RateLimitRule(per_ip=30, per_endpoint=200, per_app=30),
    "/api/ext/v1/sso/introspect": RateLimitRule(per_ip=600, per_endpoint=3000, per_app=600),
    "/api/ext/v1/directory/members": RateLimitRule(per_ip=60, per_endpoint=300, per_app=60),
    "/api/ext/v1/directory/officers": RateLimitRule(per_ip=30, per_endpoint=120, per_app=30),
    "/api/ext/v1/directory/reference": RateLimitRule(per_ip=30, per_endpoint=120, per_app=30),
    "/api/ext/v1/mandates/current": RateLimitRule(per_ip=30, per_endpoint=120, per_app=30),
    "/api/ext/v1/authz/permissions": RateLimitRule(per_ip=120, per_endpoint=600, per_app=120),
}

# Au-delà, on considère qu'on est attaqué par une source qui fait tourner sa clé (IP
# falsifiée) : on repart de zéro plutôt que de laisser la table grossir sans fin. Les compteurs
# globaux et par application, eux, ne sont pas remis à zéro — sinon faire tourner ses IP
# rendrait son quota à qui détient un secret volé.
_MAX_TRACKED_KEYS = 10_000

# Préfixe des compteurs par application : jamais la forme d'une IP (ni ``""``, le global).
_APP_KEY_PREFIX = "app:"


def _is_ip_key(key: tuple[str, str]) -> bool:
    return key[0] != "" and not key[0].startswith(_APP_KEY_PREFIX)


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

    Pas de verrou : la boucle d'événements est mono-thread, et ``_check`` comme
    :meth:`check_application` ne font aucun ``await`` et ne sont appelés que depuis elle (le
    second par une dépendance ``async``), donc ils s'exécutent atomiquement vis-à-vis des
    autres requêtes.

    Le middleware se publie dans ``request.state.rate_limiter`` : c'est par là que
    ``require_application`` (auth/ext_deps.py) atteint ses compteurs sans importer ce module.
    """

    def __init__(self, app: ASGIApp, rules: dict[str, RateLimitRule] | None = None) -> None:
        self.app = app
        self.rules = _RATE_LIMIT_RULES if rules is None else rules
        # clé -> horodatages des requêtes retenues dans la fenêtre.
        self._hits: defaultdict[tuple[str, str], deque[float]] = defaultdict(deque)

    @staticmethod
    def _client_ip(scope: Scope) -> str:
        """IP de l'appelant, telle que le serveur ASGI la voit.

        On ne lit PAS ``X-Forwarded-For`` ici : c'est le ``ProxyHeadersMiddleware`` d'uvicorn
        (``--proxy-headers --forwarded-allow-ips``, docker-entrypoint.sh) qui réécrit
        ``scope["client"]`` depuis cet en-tête — et seulement quand la connexion vient d'un
        proxy déclaré de confiance (``FORWARDED_ALLOW_IPS``). Un client direct qui forge XFF
        n'obtient donc plus une clé de son choix ; et cette IP est la même que celle
        qu'``audit.py`` journalise (``request.client.host``), au lieu de deux lectures
        divergentes. Sur les chemins sans secret d'application, le plafond global
        (``per_endpoint``) reste le filet : il ne dépend d'aucune clé.
        """
        client = scope.get("client")
        return client[0] if client else "unknown"

    def _wait(self, key: tuple[str, str], limit: int, window: float, now: float) -> float | None:
        """Délai d'attente si le plafond est atteint, sinon ``None``. N'enregistre rien — pas
        même une clé vide : sinon des requêtes refusées, depuis des IP qui tournent, rempliraient
        la table jusqu'à sa remise à zéro (``_MAX_TRACKED_KEYS``)."""
        hits = self._hits.get(key)
        if not hits:
            return None
        cutoff = now - window
        while hits and hits[0] <= cutoff:
            hits.popleft()
        if len(hits) >= limit:
            return max(0.0, hits[0] + window - now)
        return None

    def _admit(
        self, caps: list[tuple[tuple[str, str], int]], window: float, now: float
    ) -> float | None:
        """Les plafonds sont lus sans rien enregistrer, et l'appel n'est décompté (dans tous à
        la fois) que s'il les passe tous : refusé par l'un, il n'use le quota d'aucun autre de
        ``caps``. Ainsi, refusé par son IP, il ne touche pas le global — une seule IP ne peut
        pas faire répondre 429 à tous les appelants du chemin. Dans tous les cas, on rend le
        délai le plus long."""
        waits = [self._wait(key, limit, window, now) for key, limit in caps]
        refused = [wait for wait in waits if wait is not None]
        if refused:
            return max(refused)
        for key, _limit in caps:
            self._hits[key].append(now)
        return None

    def _check(self, path: str, ip: str) -> float | None:
        """Plafonds du middleware. ``None`` si la requête passe, sinon le nombre de secondes à
        attendre."""
        rule = self.rules.get(path)
        if rule is None:
            return None
        now = time.monotonic()

        if len(self._hits) > _MAX_TRACKED_KEYS:
            logger.warning("Rate limiter: too many tracked keys, resetting the per-IP table")
            self._hits = defaultdict(
                deque, {k: v for k, v in self._hits.items() if not _is_ip_key(k)}
            )

        caps = [((ip, path), rule.per_ip)]
        if rule.per_app is None:  # sinon le global se décompte après le secret
            caps.append((("", path), rule.per_endpoint))
        return self._admit(caps, rule.window_seconds, now)

    def check_application(self, path: str, application_id: str) -> float | None:
        """Plafonds d'après authentification (``per_app`` et global) d'un appel dont le secret
        d'application vient d'être vérifié. ``None`` s'il passe, sinon le délai.

        L'IP a déjà été décomptée par le middleware, et c'est voulu : l'appel a bien coûté un
        hachage et du SQL."""
        rule = self.rules.get(path)
        if rule is None or rule.per_app is None:
            return None
        caps = [
            ((_APP_KEY_PREFIX + application_id, path), rule.per_app),
            (("", path), rule.per_endpoint),
        ]
        return self._admit(caps, rule.window_seconds, time.monotonic())

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not settings.RATE_LIMIT_ENABLED:
            await self.app(scope, receive, send)
            return

        retry_after = self._check(scope.get("path", ""), self._client_ip(scope))
        if retry_after is None:
            scope.setdefault("state", {})["rate_limiter"] = self
            await self.app(scope, receive, send)
            return

        exc = rate_limited(retry_after)
        logger.warning(
            "Rate limited %s (retry after %ds)",
            scope.get("path"),
            exc.details["retry_after_seconds"],
        )
        await error_response(exc)(scope, receive, send)


# Scheduled member-status changes (mandate handover) are applied on their due day by
# this in-process sweep: once at startup, then hourly, so a change lands within the
# hour of the changeover day without any external scheduler. The same loop carries the
# other periodic housekeeping (backup health, SSO purge): one timer, one place to look.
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


def _purge_sso_once() -> None:
    """Purge des codes SSO expirés et des jetons de rafraîchissement morts.

    Ici et pas à chaque requête d'échange : un ``DELETE`` sur la table des jetons à chaque
    appel de ``/sso/token`` était du travail (et un verrou) payé par l'utilisateur qui se
    connecte, pour un ménage qui n'a rien d'urgent. Une fois par heure suffit largement — les
    lignes périmées ne sont jamais acceptées, purgées ou non (services/sso.py).
    """
    from app.core.db import SessionLocal
    from app.services import sso as sso_service

    with SessionLocal() as db:
        purged = sso_service.purge_stale(db)
        db.commit()
    if purged:
        logger.info("Purged %d stale SSO row(s)", purged)


def _record_sweep_failure(source: str, message: str, detail: str) -> None:
    from app.services import server_events

    server_events.record(source=source, message=message, detail=detail)


async def _run_sweep_step(step: Callable[[], None], *, source: str, failure_message: str) -> None:
    """Exécute une étape du balayage sans jamais laisser une exception tuer la boucle.

    ``asyncio.to_thread`` n'est pas cosmétique : chaque étape (et ``server_events.record``
    en cas d'erreur) fait du SQLAlchemy synchrone, qui bloquerait la boucle d'événements —
    donc toutes les requêtes en cours — le temps de l'I/O base de données.
    """
    try:
        await asyncio.to_thread(step)
    except Exception as exc:  # noqa: BLE001 — the sweep must survive to retry
        logger.exception("%s", failure_message)
        try:
            # Reporting the failure must not become the failure: this write hits the
            # very database whose unavailability is the likeliest cause of the sweep
            # error, and an exception escaping here would kill the loop for good —
            # the deferred statuses would then never be applied until a restart.
            await asyncio.to_thread(_record_sweep_failure, source, failure_message, str(exc))
        except Exception:  # noqa: BLE001
            logger.exception("Could not record the sweep failure (%s)", source)


async def _status_change_sweeper() -> None:
    """Boucle du balayage horaire : statuts différés, santé des sauvegardes, purge SSO.

    Chaque étape est isolée : l'échec de l'une n'empêche pas les autres, ni le tour suivant.
    """
    while True:
        await _run_sweep_step(
            _apply_due_status_changes_once,
            source="handover",
            failure_message="Échec de l'application des changements de statut programmés",
        )
        await _run_sweep_step(
            _purge_sso_once,
            source="sso",
            failure_message="Échec de la purge des codes et jetons SSO périmés",
        )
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
    from app.services import cpu_history

    sweeper = asyncio.create_task(_status_change_sweeper())
    # Relevé de la charge processeur toutes les 30 s, pour la courbe de la page Serveur.
    cpu_sampler = asyncio.create_task(cpu_history.sampler())
    yield
    for task in (sweeper, cpu_sampler):
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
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

    # Middlewares — ``add_middleware`` stacks on top: the LAST one added is the OUTERMOST.
    # From the outside in:
    #   request id > security headers > CORS > rate limit > body size > exception net > app.
    # Every middleware here is pure ASGI (no ``BaseHTTPMiddleware``): a response produced deep
    # in the stack — 500, 413, 429 — goes back up through all the layers above it and gets
    # their headers, and the request id's ``ContextVar`` reaches every log line.

    # Innermost: an unhandled exception becomes the standard 500 here, inside the stack, so
    # it carries CORS, security headers and request id (see its docstring in core/errors.py).
    app.add_middleware(ExceptionNetMiddleware)
    # Under CORS and the security headers for the same reason: its 413 must carry them.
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
        # Without it the admin's JS cannot read the id to quote it in a bug report.
        expose_headers=[REQUEST_ID_HEADER],
    )
    app.add_middleware(SecurityHeadersMiddleware)
    # Outermost: every response carries the id, CORS preflight and 429 included, and every
    # line logged during the request — uvicorn's access line too — quotes it.
    app.add_middleware(RequestIdMiddleware)

    register_exception_handlers(app)

    app.include_router(health_router)  # /api/health : sous /api, hors de la version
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

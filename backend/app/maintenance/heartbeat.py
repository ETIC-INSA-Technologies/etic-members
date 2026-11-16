"""Signal de vie sortant du service backup, pour une supervision externe.

Le healthcheck Docker (``/tmp/db-heartbeat``, cf. ``schedule``) ne se lit que par le socket
Docker — qu'on ne veut pas confier à un outil de supervision. Ici, c'est le service qui
appelle lui-même une URL configurable : tout outil de supervision « par signal » convient,
et l'absence de signal suffit à déclencher son alerte.

- ``BACKUP_HEARTBEAT_URL`` (vide : tout ce module est inerte) est appelée en GET quand le
  service est **sain** : base joignable (``schedule.probe_db``, même critère que le
  healthcheck Docker) ET dernier cycle de chaque cible (bases, médias) non échoué ;
- ``BACKUP_HEARTBEAT_FAIL_URL`` (facultative) est appelée sinon. Vide : on n'envoie rien, et
  c'est l'outil qui constate le silence ;
- l'évaluation a lieu toutes les ``BACKUP_HEARTBEAT_INTERVAL_SECONDS`` et juste après chaque
  cycle de sauvegarde (planifié, forcé ou de démarrage). Une cible en échec le reste
  jusqu'à son prochain cycle réussi ; au démarrage, l'état repart du dernier bilan
  enregistré (``backup_runs``), pour qu'un redéploiement n'efface pas un échec.

Les envois partent d'un fil d'exécution à part : la boucle des sauvegardes n'attend jamais
le réseau (un DNS bloqué échappe au timeout de httpx), et le signal continue pendant un
cycle long — sinon un dump d'une demi-heure passerait pour une panne. Timeout de 5 s, aucune
nouvelle tentative, toute exception attrapée, un avertissement au plus par heure tant que
l'erreur se répète. Les URL portent souvent un jeton : elles ne sont JAMAIS journalisées —
ni ici (on ne parle que du « signal de vie »), ni par httpx, dont le journal INFO recopie
chaque URL appelée et qu'on fait donc taire dès qu'un signal est actif.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Iterable

import httpx

from app.core.config import settings
from app.core.logging import get_logger
from app.maintenance import schedule

logger = get_logger("maintenance.heartbeat")

_TIMEOUT_SECONDS = 5.0
_WARN_EVERY_SECONDS = 3600.0
TARGETS = ("database", "media")


def failed_on_record() -> set[str]:
    """Les cibles dont le dernier cycle TERMINÉ enregistré a échoué (vide si la base ne
    répond pas : la sonde le dira de toute façon)."""
    from app.core.db import SessionLocal
    from app.services import backup_runs

    try:
        with SessionLocal() as db:
            return {
                target
                for target in TARGETS
                if (run := backup_runs.latest_run(db, target, finished=True)) is not None
                and run.status == "failed"
            }
    except Exception as exc:  # noqa: BLE001 - jamais fatal au démarrage du service
        logger.warning("signal de vie : historique des sauvegardes illisible (%s)", exc)
        return set()


class Heartbeat:
    """Signal de vie d'un processus ``backup run``. Aucune méthode publique ne lève : un
    signal raté n'est jamais l'affaire des sauvegardes."""

    def __init__(
        self,
        *,
        url: str,
        fail_url: str,
        interval: float,
        db_ok: Callable[[], bool],
        failed: Iterable[str] = (),
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.url = url.strip()
        self.fail_url = fail_url.strip()
        self.interval = interval
        self._db_ok = db_ok
        self._clock = clock
        self._lock = threading.Lock()
        self._failed: set[str] = set(failed)
        self._last_warning: float | None = None  # non None : l'envoi est en erreur
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        if self.enabled:
            # httpx journalise « HTTP Request: GET <url complète> » en INFO, httpcore l'hôte
            # en DEBUG : les deux recopieraient le jeton. Seulement si l'on envoie : sans
            # signal de vie, rien ne change.
            for name in ("httpx", "httpcore"):
                logging.getLogger(name).setLevel(logging.WARNING)

    @classmethod
    def from_settings(cls) -> Heartbeat:
        enabled = bool(settings.BACKUP_HEARTBEAT_URL.strip())
        return cls(
            url=settings.BACKUP_HEARTBEAT_URL,
            fail_url=settings.BACKUP_HEARTBEAT_FAIL_URL,
            interval=settings.BACKUP_HEARTBEAT_INTERVAL_SECONDS,
            db_ok=schedule.probe_db,
            failed=failed_on_record() if enabled else (),
        )

    @property
    def enabled(self) -> bool:
        return bool(self.url)

    # ── Côté service ─────────────────────────────────────────────────────────────────────

    def start(self) -> None:
        """Lance le fil des envois (sans effet si désactivé) : une évaluation tout de suite,
        puis toutes les ``interval`` secondes ou dès qu'un cycle se termine."""
        if not self.enabled or self._thread is not None:
            return
        self._thread = threading.Thread(target=self._run, name="backup-heartbeat", daemon=True)
        self._thread.start()

    def stop(self, timeout: float | None = None) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout)

    def backup_finished(self, target: str, ok: bool) -> None:
        """Juste après un cycle : retient son issue pour ``target`` et réveille le fil des
        envois. Ne bloque pas."""
        with self._lock:
            if ok:
                self._failed.discard(target)
            else:
                self._failed.add(target)
        self._wake.set()

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                self.evaluate()
            except Exception:  # noqa: BLE001 - filet : le fil ne doit jamais mourir
                logger.exception("signal de vie : évaluation impossible")
            self._wake.wait(self.interval)
            self._wake.clear()

    # ── Évaluation et envoi ──────────────────────────────────────────────────────────────

    def evaluate(self) -> None:
        """Sain ou en échec, et l'URL correspondante (s'il y en a une)."""
        if not self.enabled:
            return
        with self._lock:
            failed = bool(self._failed)
        try:
            healthy = not failed and self._db_ok()
        except Exception:  # noqa: BLE001 - une sonde qui casse vaut une base injoignable
            healthy = False
        target_url = self.url if healthy else self.fail_url
        if target_url:
            self._send(target_url, healthy)

    def _send(self, url: str, healthy: bool) -> None:
        kind = "sain" if healthy else "échec"
        try:
            response = httpx.get(url, timeout=_TIMEOUT_SECONDS, follow_redirects=True)
        except Exception as exc:  # noqa: BLE001 - jamais fatal ; str(exc) peut citer l'URL
            self._warn(f"signal de vie ({kind}) non envoyé : {type(exc).__name__}")
            return
        if not response.is_success:
            self._warn(f"signal de vie ({kind}) refusé : HTTP {response.status_code}")
        elif self._last_warning is not None:
            logger.info("signal de vie de nouveau envoyé (%s)", kind)
            self._last_warning = None

    def _warn(self, message: str) -> None:
        now = self._clock()
        if self._last_warning is not None and now - self._last_warning < _WARN_EVERY_SECONDS:
            return
        self._last_warning = now
        logger.warning("%s (avertissement répété au plus une fois par heure)", message)

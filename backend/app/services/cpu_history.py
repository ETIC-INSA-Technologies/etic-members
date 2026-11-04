"""Historique de la charge processeur, pour la courbe de la page « Gestion serveur ».

L'instantané de ``system.collect_metrics`` ne dit que la charge du moment. Pour tracer une
courbe, l'API relève elle-même la charge toutes les ``SAMPLE_SECONDS`` (tâche lancée par le
lifespan, ``app.main``) et garde ``RETENTION_HOURS`` heures **en mémoire**.

Choix assumés :
- en mémoire, pas en base : l'historique repart de zéro à chaque redémarrage ou déploiement
  de l'API (la page le dit tant que la courbe n'a pas deux points). C'est le prix d'un relevé sans
  écriture toutes les 30 s ni purge ;
- un seul processus uvicorn en production (``docker-entrypoint.sh``) : tous les relevés sont
  au même endroit. Avec plusieurs workers, chacun aurait le sien ;
- valeur relevée : charge moyenne sur 1 min rapportée au nombre de cœurs (1.0 = tous les
  cœurs occupés), la même que la jauge de la page. Ce sont les chiffres de la machine,
  pas du seul conteneur.

Pas de dépendance (psutil) : ``os.getloadavg`` suffit ; absent (Windows), rien n'est relevé
et la courbe reste vide.
"""

from __future__ import annotations

import asyncio
import os
import threading
import time
from collections import deque
from datetime import UTC, datetime
from typing import Any

from app.core.logging import get_logger

logger = get_logger("app.cpu_history")

SAMPLE_SECONDS = 30
RETENTION_HOURS = 24
# Points renvoyés au plus : de quoi dessiner une courbe lisible sans envoyer 2 880 relevés.
# Au-delà, les relevés sont regroupés par tranches (moyenne et pic de chaque tranche).
MAX_POINTS = 120

_samples: deque[tuple[float, float]] = deque(maxlen=RETENTION_HOURS * 3600 // SAMPLE_SECONDS)
# La boucle d'événements ajoute, la route (synchrone, donc dans un thread) lit : le verrou
# évite de parcourir la file pendant un ajout.
_lock = threading.Lock()


def read_loadavg() -> tuple[float, float, float] | None:
    """Charge moyenne sur 1, 5 et 15 min ; ``None`` sur une plateforme qui ne la donne pas.

    Seule lecture de la charge de l'API : l'instantané (``system.collect_metrics``) et
    l'historique lisent la même valeur.
    """
    try:
        return os.getloadavg()
    except OSError:
        return None


def sample_once(now: float | None = None) -> None:
    """Ajoute un relevé ; ne fait rien si le système ne donne pas la charge."""
    load = read_loadavg()
    cpus = os.cpu_count()
    if load is None or not cpus:
        return
    at = time.time() if now is None else now
    with _lock:
        _samples.append((at, load[0] / cpus))


def history(hours: int, now: float | None = None) -> dict[str, Any]:
    """Les ``hours`` dernières heures, regroupées en ``MAX_POINTS`` tranches environ (une de
    plus quand la fenêtre commence au milieu d'une tranche).

    Chaque point porte la moyenne et le pic des relevés de sa tranche : la moyenne lisse la
    courbe, le pic garde visible une saturation brève qu'elle effacerait.
    """
    end = time.time() if now is None else now
    start = end - hours * 3600
    bucket = max(SAMPLE_SECONDS, hours * 3600 // MAX_POINTS)
    with _lock:  # copie seulement (en C, brève) : le filtrage se fait hors verrou
        samples = list(_samples)

    # Tranches calées sur l'horloge (multiples de ``bucket`` depuis l'époque Unix), pas sur
    # ``start`` : d'un rafraîchissement à l'autre, un relevé reste dans la même tranche et la
    # courbe ne tremble pas.
    buckets: dict[int, list[float]] = {}
    for t, value in samples:
        if t >= start:
            buckets.setdefault(int(t // bucket), []).append(value)
    # Chaque point est daté au milieu de sa tranche, borné à la fenêtre : ni avant le début
    # demandé (première tranche entamée), ni dans le futur (tranche en cours).
    points = [
        {
            "at": datetime.fromtimestamp(min(max(index * bucket + bucket / 2, start), end), UTC),
            "avg": sum(values) / len(values),
            "max": max(values),
        }
        for index, values in sorted(buckets.items())
    ]
    return {"sample_seconds": SAMPLE_SECONDS, "bucket_seconds": bucket, "points": points}


def reset() -> None:
    """Vide l'historique (tests)."""
    with _lock:
        _samples.clear()


async def sampler() -> None:
    """Boucle du relevé : un relevé tout de suite, puis toutes les ``SAMPLE_SECONDS``.

    ``os.getloadavg`` lit ``/proc/loadavg`` : instantané, il n'a pas besoin d'un thread.
    """
    while True:
        try:
            sample_once()
        except Exception:  # noqa: BLE001 — le relevé ne doit jamais tuer la boucle
            logger.exception("Échec du relevé de la charge processeur")
        await asyncio.sleep(SAMPLE_SECONDS)

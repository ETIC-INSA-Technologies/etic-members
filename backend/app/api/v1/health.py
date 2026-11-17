"""Sonde de santé (cahier §21.5) : ``GET /api/health``, seul chemin de santé.

Sous ``/api``, le préfixe routé vers l'API, hors de ``/api/v1`` : la sonde ne dépend pas de la
version. Supervision, HEALTHCHECK du Dockerfile et CI : README « Supervision ».
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.logging import get_logger

logger = get_logger("app.health")

router = APIRouter(tags=["health"])


@router.get("/api/health")
def health(db: Session = Depends(get_db)) -> dict[str, str]:
    """Disponibilité de l'API et de la base ; 200 même base en erreur (``"database":"error"``)."""
    database = "ok"
    try:
        db.execute(text("SELECT 1"))
    except Exception:  # pragma: no cover - exercised only on real DB outage
        logger.error("Health check: database unreachable")
        database = "error"
    return {"status": "ok", "database": database}

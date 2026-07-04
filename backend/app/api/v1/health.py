"""Health endpoint (cahier §21.5). Mounted at the root, not under /api/v1."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.logging import get_logger

logger = get_logger("app.health")

router = APIRouter(tags=["health"])


@router.get("/health")
def health(db: Session = Depends(get_db)) -> dict[str, str]:
    """Return API + database availability. Never raises; reports 'error' on DB failure."""
    database = "ok"
    try:
        db.execute(text("SELECT 1"))
    except Exception:  # pragma: no cover - exercised only on real DB outage
        logger.error("Health check: database unreachable")
        database = "error"
    return {"status": "ok", "database": database}

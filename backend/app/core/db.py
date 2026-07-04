"""Database engine, session factory and the ``get_db`` FastAPI dependency."""

from __future__ import annotations

from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings


def _make_engine(url: str):
    """Create an engine, adapting connect args for SQLite (used in tests)."""
    if url.startswith("sqlite"):
        # Shared in-memory / single-connection semantics for tests.
        return create_engine(
            url,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
            future=True,
        )
    return create_engine(url, pool_pre_ping=True, future=True)


engine = _make_engine(settings.DATABASE_URL)

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


def get_db() -> Generator[Session, None, None]:
    """Yield a transactional session. Commits on success, rolls back on error.

    Feature endpoints do their work then return; the commit happens here. Services
    should ``flush`` (not commit) so the request stays a single transaction.
    """
    db = SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

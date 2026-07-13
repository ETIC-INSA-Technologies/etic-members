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
    # Le pool est dimensionné sur le threadpool de Starlette (40 fils par défaut), où
    # s'exécutent tous les endpoints synchrones — chacun tenant une connexion pendant toute
    # sa durée. Aux valeurs par défaut de SQLAlchemy (5 + 10), un fil sur trois pouvait donc
    # attendre une connexion. À l'échelle de l'association, cette attente n'arrivait jamais ;
    # ce qui la rendait dangereuse est ailleurs : `pool_timeout` vaut 30 s par défaut, et le
    # middleware de taille de corps lit les réglages depuis la BOUCLE d'événements. Une
    # saturation du pool y aurait donc gelé l'API entière — toutes requêtes confondues —
    # pendant 30 s, au lieu d'échouer proprement. D'où un pool qui couvre le threadpool, et
    # une attente courte : mieux vaut une erreur franche qu'un serveur qui semble pendu.
    return create_engine(
        url,
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=30,
        pool_timeout=5,
        future=True,
    )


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

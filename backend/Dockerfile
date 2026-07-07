# syntax=docker/dockerfile:1
FROM python:3.12-slim AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# System deps kept minimal; psycopg[binary] ships its own libpq.
# rsync is used by the media-backup service (mirror + hardlinked snapshots).
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl rsync \
    && rm -rf /var/lib/apt/lists/*

# Copy project metadata and source before installing: `pip install .` builds
# the package itself (packages = ["app", "seeds"]), so those dirs must exist.
COPY pyproject.toml ./
COPY app ./app
COPY seeds ./seeds
COPY alembic ./alembic
COPY alembic.ini ./alembic.ini
COPY docker-entrypoint.sh ./docker-entrypoint.sh

RUN pip install --upgrade pip && pip install .

# Run as a non-root user.
RUN chmod +x docker-entrypoint.sh \
    && useradd --create-home --uid 10001 appuser \
    && chown -R appuser:appuser /app
USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://localhost:8000/health || exit 1

# Entrypoint applies migrations + seed before starting uvicorn so the schema is
# always up to date, regardless of how the image is launched (Dokploy/Dockerfile
# deploys don't run the docker-compose `command:`).
CMD ["./docker-entrypoint.sh"]

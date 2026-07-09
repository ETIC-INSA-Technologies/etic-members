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

# Run as a non-root user. /backups is where the `backup` and `media-backup` services
# mount their volume: creating it here makes Docker initialise a fresh named volume with
# appuser's ownership, so those services can write to it without running as root.
RUN chmod +x docker-entrypoint.sh \
    && useradd --create-home --uid 10001 appuser \
    && mkdir -p /backups \
    && chown -R appuser:appuser /app /backups

# The `backup` service runs pg_dump against the postgres:16 server. pg_dump refuses a
# server newer than itself, and Debian's own package tracks the distro rather than our
# server, so pin client 16 from the PostgreSQL APT repository. Its own stage: the api
# image has no use for a pg client.
FROM base AS pgclient
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates gnupg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
        | gpg --dearmor -o /usr/share/keyrings/pgdg.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] http://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" \
        > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-16 \
    && rm -rf /var/lib/apt/lists/*
USER appuser

# Default stage (api, media-backup). MUST stay last: an untargeted `docker build`
# resolves to the final stage, and that is how Dokploy deploys the api.
FROM base AS runtime
USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://localhost:8000/health || exit 1

# Entrypoint applies migrations + seed before starting uvicorn so the schema is
# always up to date, regardless of how the image is launched (Dokploy/Dockerfile
# deploys don't run the docker-compose `command:`).
CMD ["./docker-entrypoint.sh"]

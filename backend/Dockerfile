# syntax=docker/dockerfile:1

# Python aligné sur backend/.python-version, celui de la CI (garde .github/scripts/versions-images.sh).
# Correctifs Debian publiés depuis la dernière reconstruction de `python:3.12-slim` : sans eux,
# l'image garde des failles déjà corrigées tant que l'amont n'a pas republié. Étage à part, dont
# héritent `pgclient` (backup) et `runtime` (api), pour qu'un build local le rejoue seul
# (`--no-cache-filter systeme`).
FROM python:3.12-slim AS systeme
RUN apt-get update \
    && apt-get upgrade --yes --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

FROM systeme AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# System deps kept minimal; psycopg[binary] ships its own libpq. curl: healthcheck of the
# api stage + download of the PostgreSQL APT key below.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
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

# /app/var/media is where the `api` (and `backup`, for the reaper and the restore) services
# mount the media volume: creating it here makes Docker initialise a FRESH named volume
# with appuser's ownership (Docker only ever seeds a mount point's ownership from the
# image at first use, and only if the path already exists in the image). An EXISTING
# volume created before this — or provisioned root:root by the platform — stays root
# forever regardless: docker-entrypoint.sh adopts it at api start (briefly as root, then
# drops to appuser), which is why the runtime stage below does not pin USER appuser.
RUN chmod +x docker-entrypoint.sh \
    && useradd --create-home --uid 10001 appuser \
    && mkdir -p /app/var/media \
    && chown -R appuser:appuser /app

# The `backup` service runs pg_dump/pg_dumpall/pg_restore against the shared ETIC Data
# instance (postgres:18). pg_dump refuses a server newer than itself, and Debian's own
# package tracks the distro rather than our server, so pin client 18 from the PostgreSQL
# APT repository. Its own stage: the api image has no use for a pg client. No volume of its
# own to adopt (backups live in the S3 bucket, not on the host), hence USER appuser here.
FROM base AS pgclient
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates gnupg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
        | gpg --dearmor -o /usr/share/keyrings/pgdg.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] http://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" \
        > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && rm -rf /var/lib/apt/lists/*
USER appuser

# Default stage (api). MUST stay last: an untargeted `docker build` resolves to the final
# stage, and that is how Dokploy deploys the api.
#
# Starts as root (no USER here): docker-entrypoint.sh adopts /app/var/media if it isn't
# already owned by appuser, then drops privileges via setpriv before running anything
# else — see the comment above and docker-entrypoint.sh.
FROM base AS runtime

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://localhost:8000/health || exit 1

# Entrypoint applies migrations + seed before starting uvicorn so the schema is
# always up to date, regardless of how the image is launched (Dokploy/Dockerfile
# deploys don't run the docker-compose `command:`).
CMD ["./docker-entrypoint.sh"]

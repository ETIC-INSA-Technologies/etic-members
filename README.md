# ETIC Members

Central members & RBAC API for the **ETIC INSA Technologies** junior enterprise.
It authenticates users via **Google OpenID Connect**, links each Google account to a
business member record, and computes **effective permissions** (members → groups →
permissions) exposed to satellite applications through a REST API.

> Requirements: `etic_members.md` (cahier des charges). Implementation conventions:
> `ARCHITECTURE.md`. This README is the dev + deploy quickstart.

## Stack

FastAPI · SQLAlchemy 2 · Alembic · Pydantic v2 · PostgreSQL 16 · Docker Compose · Traefik.

## Repository layout

```
backend/            FastAPI app, models, auth, services, migrations, seeds, tests
  app/              application package (core, models, schemas, auth, services, api)
  alembic/          migrations
  seeds/            seed_rbac.py
  tests/            pytest suite
admin-frontend/     React admin UI (separate component)
docker-compose.yml  api + postgres + traefik + admin-frontend + backup
.env.example        all environment variables
```

## Local development

### 1. Install

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
```

### 2. Configure

```bash
cp ../.env.example ../.env      # then edit secrets
# For a purely local run without Google, use mock auth:
export APP_ENV=development
export AUTH_MODE=mock
export DATABASE_URL=postgresql+psycopg://etic:etic@localhost:5432/etic
```

With `AUTH_MODE=mock` the API accepts a bearer token that is a base64url/JSON payload
carrying at least `sub` (and usually `email`), e.g.:

```bash
TOKEN=$(python -c "import base64,json;print(base64.urlsafe_b64encode(json.dumps({'sub':'abc','email':'me@etic-insa.com','email_verified':True}).encode()).decode().rstrip('='))")
curl -H "Authorization: Bearer $TOKEN" http://localhost:8000/api/v1/me
```

Mock auth is **automatically refused when `APP_ENV=production`**.

### 3. Migrate & seed (run from `backend/`)

```bash
alembic upgrade head          # create all tables
python -m seeds.seed_rbac     # seed groups, permissions, group_permissions, poles
```

`seed_rbac` is idempotent. If `ADMIN_BOOTSTRAP_EMAIL` is set, that member is granted the
admin/president groups (a placeholder member is created if none exists and is relinked to
the real Google `sub` on first login).

### 4. Run

```bash
uvicorn app.main:app --reload
```

- API: `http://localhost:8000/api/v1`
- Health: `http://localhost:8000/health` → `{"status":"ok","database":"ok"}`
- Swagger: `http://localhost:8000/docs` (disabled when `APP_ENV=production` — see note below)

### 5. Tests

```bash
cd backend
pytest
```

Tests use an in-memory SQLite DB and `AUTH_MODE=mock`, so **no PostgreSQL or network is
required**. The real Google verification path is unit-tested with a locally-signed RS256
token (JWKS injected, no network call).

## Deploy (Docker Compose)

```bash
cp .env.example .env           # fill in real secrets, hosts, ACME email
docker compose up -d --build
```

Compose brings up:

- **postgres** (16) — data on a named volume, **not published to the host**.
- **api** — runs `alembic upgrade head`, `python -m seeds.seed_rbac`, then uvicorn (non-root).
- **reverse-proxy** (Traefik) — TLS via Let's Encrypt, HTTP→HTTPS redirect, security via labels.
- **admin-frontend** — React admin UI (built from `./admin-frontend`).
- **backup** — daily `pg_dump` with `BACKUP_RETENTION_DAYS` retention to the `db_backups` volume.

### Production notes

- **Swagger** (`/docs`, `/redoc`, `/openapi.json`) is disabled when `APP_ENV=production`.
  Re-enable only behind authentication + an admin permission and/or an IP allowlist
  (cahier §17.2). See the TODO in `app/main.py`.
- Secrets come only from the environment; never commit `.env`. Rotate on leak/departure.
- TLS, HSTS and HTTP→HTTPS redirect are handled by Traefik; the app also sets
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`.
- Restore-test backups periodically.

## Key API surface (foundation)

| Endpoint | Auth |
|---|---|
| `GET /health` | none |
| `GET /api/v1/me`, `/me/groups`, `/me/permissions` | authenticated active member |
| `POST /api/v1/authz/check` | authenticated |

Feature routers (`/members`, `/groups`, `/permissions`, `/applications`, `/association`,
`/poles`, `/audit-logs`) are provided as stubs and implemented by the feature teams.

## Cross-cutting contract for feature code

```python
from app.auth.deps import get_current_member, require_permission, get_calling_application
from app.core.db import get_db
from app.services import rbac, audit

# current active member (401/403/404 handled for you)
current = Depends(get_current_member)
# guard a route (403 + authz.denied audit if missing)
dependencies=[Depends(require_permission("members.delete"))]
# effective permissions
rbac.effective_permissions(db, member_id) -> set[str]
# audit a sensitive mutation
audit.record(db, actor_member_id=..., action="member.created",
             resource_type="member", resource_id=..., new_value={...}, request=request)
```

All errors follow the standard envelope: `{"error": {"code","message","details?"}}`.

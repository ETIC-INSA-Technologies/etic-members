# ETIC Members

Central members & RBAC API for the **ETIC INSA Technologies** junior enterprise.
It authenticates users via **Google OpenID Connect**, links each Google account to a
business member record, and computes **effective permissions** (members → groups →
permissions) exposed to satellite applications through a REST API.

> Requirements: `CAHIER_DES_CHARGES.md` (cahier des charges). Implementation conventions:
> `ARCHITECTURE.md`. This README is the dev + deploy quickstart.

## Stack

FastAPI · SQLAlchemy 2 · Alembic · Pydantic v2 · PostgreSQL 16 · Docker Compose · Dokploy (Traefik).

## Repository layout

```
backend/            FastAPI app, models, auth, services, migrations, seeds, tests
  app/              application package (core, models, schemas, auth, services, api)
  alembic/          migrations
  seeds/            seed_rbac.py
  tests/            pytest suite
admin-frontend/     React admin UI (separate component)
docker-compose.yml  api + postgres + admin-frontend + backup + media-backup (proxied by Dokploy's Traefik)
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
python -m seeds.seed_rbac     # minimal seed: core permissions + superadministrateur group
```

`seed_rbac` is idempotent and create-only (it never overwrites admin edits). If `ADMIN_BOOTSTRAP_EMAIL` is set, that member is granted the
`superadministrateur` group (a placeholder member is created if none exists and is relinked
to the real Google `sub` on first login).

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
pytest                              # serial — use while iterating on a single file
pytest -n auto --maxprocesses 8     # full suite in parallel (~3x faster)
```

Tests use an in-memory SQLite DB and `AUTH_MODE=mock`, so **no PostgreSQL or network is
required**. The real Google verification path is unit-tested with a locally-signed RS256
token (JWKS injected, no network call).

Each `pytest-xdist` worker is a separate process with its own in-memory schema, so the
suite parallelises without extra fixtures. Parallelism is *not* enabled by default: it
costs ~3s of worker startup, which is pure loss on a narrow selection like
`pytest tests/test_seed.py`. Cap at 8 workers — beyond that, per-worker import overhead
outweighs the gain (measured: 8 workers 4.3s, 16 workers 5.5s).

## Deploy (Dokploy)

Dokploy runs its own **Traefik** reverse proxy (TLS + HTTPS redirect + Let's Encrypt)
on the shared external `dokploy-network`, so this stack does **not** ship its own proxy
and does **not** publish ports 80/443. Routing is configured from the Dokploy **UI**
(Domains tab) — Dokploy generates the Traefik config, so there are **no `traefik.*`
labels** in the compose file. Public services only need to join `dokploy-network` and
expose their app port.

1. **Create a Compose service** in Dokploy pointing at this repo (`docker-compose.yml`).
2. **Environment**: paste `.env.example` into the app's Environment settings and fill in
   real secrets. Dokploy materialises them into a `.env` file at the compose root, used
   both for `${VAR}` interpolation and as the `env_file` for `api`/`backup`.
3. **Domains** (add two, via the UI Domains tab):
   - service `api` → host `auth.etic-insa.com`, path `/`, container port `8000`, HTTPS + `letsencrypt`.
   - service `admin-frontend` → host `admin.etic-insa.com`, path `/`, container port `80`, HTTPS + `letsencrypt`.

   Point both domains' DNS at the Dokploy host. Keep `ALLOWED_ORIGINS` and
   `VITE_API_BASE_URL` consistent with these hosts. The Google
   OAuth redirect URI (`https://admin.etic-insa.com/auth/callback`) is configured in
   the Google Cloud console, not via env — see the `GOOGLE_CLIENT_ID` note in `.env.example`.
4. **Deploy** — Dokploy builds and starts the stack, then wires the domains into Traefik.

The stack brings up:

- **postgres** (16) — data on a named volume, on the private `backend` network, **not
  published to the host** and **not** on `dokploy-network`.
- **api** — runs `alembic upgrade head`, `python -m seeds.seed_rbac`, then uvicorn (non-root);
  on both `backend` (to reach postgres) and `dokploy-network` (to be routed by Traefik).
- **admin-frontend** — React admin UI (nginx); its browser-facing config
  (`VITE_API_BASE_URL`, …) is injected at container start via `env-config.js`.
- **backup** — `pg_dump` on the `db_backup_cron` schedule, keeping the `db_backup_max_count` most
  recent dumps on the `db_backups` volume.
- **api media** — member photos + membership-form PDFs (`MEDIA_ROOT=/app/var/media`) live on the
  persistent `media_data` volume so they survive redeploys.
- **media-backup** — on the `media_backup_cron` schedule: (1) reaps media no longer
  referenced by the DB so nothing unused accumulates, (2) refreshes a full redundant `mirror`, and
  (3) takes a hardlinked dated snapshot (keeps `media_backup_max_count`) — cheap point-in-time
  history — into the `media_backups` volume.

Both backup services read their cadence and retention from the `app_settings` table before every
cycle, so the "Paramètres" admin page changes them with no redeploy; `BACKUP_DB_CRON`,
`BACKUP_MEDIA_CRON`, `BACKUP_MAX_COUNT` and `MEDIA_BACKUP_SNAPSHOTS` are only the defaults used on
a fresh database. CRON expressions are interpreted in **UTC**.

The same poll doubles as the "backup now" channel: the **Sauvegarder maintenant** button (page
Gestion serveur → Sauvegardes) cannot dump anything itself — the api container mounts the backup
volumes read-only — so it queues a row in `backup_runs`, which the service claims on its next poll,
runs, and reports back (`success`/`failed`, shown under the button). One run at a time per target;
a run no service ever claims expires so the button cannot stay stuck.

> Local run: `docker compose up -d --build` still works if you `docker network create dokploy-network`
> first (or run Dokploy locally). Without Dokploy's Traefik nothing is published on 80/443.

### Production notes

- **Swagger** (`/docs`, `/redoc`, `/openapi.json`) is disabled when `APP_ENV=production`.
  Re-enable only behind authentication + an admin permission and/or an IP allowlist
  (cahier §17.2). See the TODO in `app/main.py`.
- Secrets come only from the environment; never commit `.env`. Rotate on leak/departure.
- TLS, HSTS and HTTP→HTTPS redirect are handled by Dokploy's Traefik; the app also sets
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`.
- Restore-test backups periodically.

## Key API surface (foundation)

| Endpoint | Auth |
|---|---|
| `GET /health` | none |
| `GET /api/v1/me`, `/me/groups`, `/me/permissions` | authenticated active member |
| `POST /api/v1/authz/check` | authenticated |

Feature routers (`/members`, `/groups`, `/permissions`, `/applications`, `/mandate`,
`/poles`, `/audit-logs`) are provided as stubs and implemented by the feature teams.

## Cross-cutting contract for feature code

```python
from app.auth.deps import get_current_member, require_permission, get_calling_application
from app.core.db import get_db
from app.services import rbac, audit

# current active member (401/403/404 handled for you)
current = Depends(get_current_member)
# guard a route (403 + authz.denied audit if missing)
dependencies=[Depends(require_permission("eticmembers.members.manage"))]
# effective permissions
rbac.effective_permissions(db, member_id) -> set[str]
# audit a sensitive mutation
audit.record(db, actor_member_id=..., action="member.created",
             resource_type="member", resource_id=..., new_value={...}, request=request)
```

All errors follow the standard envelope: `{"error": {"code","message","details?"}}`.

# ETIC Members

Central members & RBAC API for the **ETIC INSA Technologies** junior enterprise.
It authenticates users via **Google OpenID Connect**, links each Google account to a
business member record, and computes **effective permissions** (members → groups →
permissions) exposed to satellite applications through a REST API.

> Requirements: `CAHIER_DES_CHARGES.md` (cahier des charges). Implementation conventions:
> `ARCHITECTURE.md`. This README is the dev + deploy quickstart.

## Stack

FastAPI · SQLAlchemy 2 · Alembic · Pydantic v2 · PostgreSQL 18 (instance mutualisée **ETIC Data**, externe au compose) · Docker Compose · Dokploy (Traefik).

## Repository layout

```
backend/            FastAPI app, models, auth, services, migrations, seeds, tests
  app/              application package (core, models, schemas, auth, services, api)
  alembic/          migrations
  seeds/            seed_rbac.py
  tests/            pytest suite
admin-frontend/     React admin UI (separate component)
docker-compose.yml  api + admin-frontend + backup (proxied by Dokploy's Traefik)
                    + postgres DEV UNIQUEMENT (profil "dev" : simulateur de l'instance ETIC Data)
scripts/            init_db_roles.sql + init-dev-etic-data.sh (rôles/bases ETIC Data), test-all.sh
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
# Postgres local du profil dev (simulateur ETIC Data : bases eticmembers + eticdocs,
# rôles owner/app/backup créés par scripts/init_db_roles.sql) :
#   docker network create dokploy-network   # une fois
#   docker compose --profile dev up postgres
export DATABASE_URL=postgresql+psycopg://eticmembers_app:eticmembers_app@localhost:5432/eticmembers
export DATABASE_URL_OWNER=postgresql+psycopg://eticmembers_owner:eticmembers_owner@localhost:5432/eticmembers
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
alembic upgrade head          # create all tables (via DATABASE_URL_OWNER — rôle DDL)
python -m seeds.seed_rbac     # minimal seed: core permissions + superadministrateur group
```

Les migrations tournent avec le rôle **owner** (`DATABASE_URL_OWNER`) ; l'application, elle,
n'utilise que le rôle **app** (`DATABASE_URL`, DML seul). Sans `DATABASE_URL_OWNER`, Alembic
retombe sur `DATABASE_URL` avec un avertissement (suffisant sur SQLite/dev non cloisonné).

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

The schema is also exportable without running a server:

```bash
cd backend
python scripts/export_openapi.py     # --no-html to skip the HTML page
```

It writes `docs/openapi.json`, `docs/openapi.yaml` and `docs/openapi.html` — the latter is a
standalone Swagger UI page (schema *and* Swagger UI assets inlined, ~2 MB) that opens offline
by double-click and can be shared as a single file. "Try it out" is disabled there, since a
static page has no server to call; use `/docs` on a running instance for that.

These three files are **generated artefacts and are not committed** (they are gitignored):
regenerate them on demand, when you actually need to hand the doc to someone. The source of
truth is the FastAPI app itself; the API contract reviewed in pull requests is
`admin-frontend/src/types/openapi.gen.ts`, which *is* committed and re-checked in CI.

### 5. Tests

```bash
cd backend
pytest -q tests/test_members.py     # a single file, while iterating (~2s)
pytest -q                           # full suite (~8s)
```

Tests use an in-memory SQLite DB and `AUTH_MODE=mock`, so **no PostgreSQL or network is
required**. The real Google verification path is unit-tested with a locally-signed RS256
token (JWKS injected, no network call).

Run the suite **serially** — that is the default. `pytest-xdist` is installed but `-n auto`
no longer pays off: at ~8s serial, worker startup costs more than it saves. Lint with
`ruff check app tests`.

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

### Mise à niveau vers le SSO durci

Un déploiement existant **ne redémarre pas** tant que l'environnement n'a pas été complété :
à faire dans Dokploy → Environment **avant** de déployer la nouvelle version.

| Variable | Valeur (production) | Si absente |
|---|---|---|
| `API_PUBLIC_URL` | `https://auth.etic-insa.com` (schéma + hôte, sans chemin ni `/` final) | **démarrage refusé** |
| `ADMIN_FRONTEND_URL` | `https://admin.etic-insa.com` | repli sur la première origine de `ALLOWED_ORIGINS` |
| `FORWARDED_ALLOW_IPS` | sous-réseau de Traefik sur `dokploy-network` (`docker network inspect dokploy-network` → `Subnet`) | avertissement : le quota par IP devient un quota global, l'audit ne voit que le proxy ; `*` est **refusé** |

`API_PUBLIC_URL` et `ADMIN_FRONTEND_URL` doivent partager le même domaine enregistrable
(`etic-insa.com`), sinon le cookie SSO devient un cookie tiers (avertissement au démarrage).

Ordre au démarrage du conteneur `api` (`backend/docker-entrypoint.sh`) :

1. **garde de configuration** (`check_startup_configuration`) — un refus arrête le conteneur
   ici (`[entrypoint] FATAL: Configuration invalide…` dans les journaux), **avant** toute
   connexion à la base : aucune migration n'est jouée sur une configuration refusée ;
2. attente de la base, puis `alembic upgrade head`, qui applique les migrations de cette
   version :
   - `0032_sso_hardening` — `token_version` et `code_challenge` (PKCE) sur les codes SSO,
     index de purge sur les jetons de rafraîchissement ;
   - `0033_application_secret_overlap` — `previous_secret_hash` /
     `previous_secret_expires_at` sur `applications` (chevauchement de 24 h après une
     rotation de secret, coupable à tout moment depuis la fiche de l'application,
     `POST /api/v1/applications/{id}/revoke-previous-secret`) ;
3. seed RBAC, puis uvicorn (la même garde est rejouée dans le lifespan, qui journalise aussi
   les avertissements).

**La base ne fait plus partie de ce compose.** Depuis le 2026-08-30, ETIC Members tourne sur
l'instance PostgreSQL 18 mutualisée **ETIC Data** (`etic-data-cb7s2d:5432`, projet Dokploy
`etic-data`, base `eticmembers`), joignable uniquement depuis `dokploy-network` — aucun port
publié. Trois rôles, provisionnés par l'opérateur (trace : `scripts/init_db_roles.sql`) :

| Rôle | Usage | Qui le détient |
|---|---|---|
| `eticmembers_owner` | Migrations Alembic (DDL, propriétaire des tables) | `DATABASE_URL_OWNER` (entrypoint api) |
| `eticmembers_app` | Runtime (DML seul, pas de CREATE ; ne peut plus modifier `logs`) | `DATABASE_URL` (api, backup — purge des médias) |
| `etic_backup` | Sauvegardes — lecture seule (`pg_read_all_data`) sur TOUTES les bases | variables `BACKUP_*` (service backup) |

The stack brings up:

- **api** — waits for the DB, runs `alembic upgrade head` (owner role), `python -m
  seeds.seed_rbac`, then uvicorn (non-root); on `dokploy-network` (Traefik + ETIC Data).
- **admin-frontend** — React admin UI (nginx); its browser-facing config
  (`VITE_API_BASE_URL`, …) is injected at container start via `env-config.js`.
- **backup** — LE service de sauvegarde, seul détenteur du client PostgreSQL et de la clé
  de chiffrement. Il sauvegarde **toute l'instance ETIC Data** (choix produit : la page
  « Gestion serveur » d'ETIC Members est le monitoring central de l'association) ET les
  médias, directement dans le **bucket S3** — il n'existe plus aucun volume de sauvegarde
  sur l'hôte. À chaque cycle `db_backup_cron` : un `pg_dump -Fc` **par base de l'instance**,
  découvertes dans le catalogue (`BACKUP_DATABASES=auto` ; liste explicite possible), + un
  `pg_dumpall --globals-only --no-role-passwords` (rôles/GRANTs, sans mots de passe : ils
  vivent dans le gestionnaire de secrets). **Chaque artefact est vérifié** (`pg_restore
  --list`), **chiffré** (AES-256-GCM, `BACKUP_S3_ENCRYPTION_KEY`) puis envoyé ; le manifeste
  n'est déposé **qu'après** relecture de l'objet — *pas de manifeste = pas de sauvegarde*.
  Un run `backup_runs` par base : l'échec d'une base ne masque jamais le succès des autres,
  et n'élague rien. À chaque cycle `media_backup_cron` : purge des médias orphelins (reaper —
  un REFUS, code 2, est un échec de cycle : rien n'est archivé), puis archive `tar.gz`
  **complète** de MEDIA_ROOT, même chaîne vérifiée/chiffrée. Rétentions `db_backup_max_count`
  (par base) et `media_backup_max_count`, appliquées dans le bucket. Uniquement le rôle
  `etic_backup` (lecture seule). C'est aussi le conteneur d'où l'on **restaure**
  (`python -m app.maintenance.restore`). Voir `backend/app/maintenance/backup.py`.
- **postgres** (profil `dev` uniquement) — postgres:18 jetable qui **simule** ETIC Data en
  local (bases + rôles créés par `scripts/init_db_roles.sql`). N'existe pas en production.
- **api media** — member photos + membership-form PDFs (`MEDIA_ROOT=/app/var/media`) live on
  the persistent `media_data` volume so they survive redeploys. Leur *sauvegarde*, elle, vit
  dans le bucket (archives média du service backup).

### Le stockage des sauvegardes : le bucket S3 « ETIC Data » (OVH)

**Le bucket est le seul endroit où une sauvegarde existe.** Les anciens volumes
`db_backups` / `media_backups` (dumps locaux, miroir, snapshots hardlinkés) ont été
supprimés : perdre l'hôte ne perd plus que l'hôte, et il n'y a qu'UNE chaîne à surveiller.

- **chiffrement côté client, toujours** (AES-256-GCM, clé `BACKUP_S3_ENCRYPTION_KEY` —
  32 octets hex, `openssl rand -hex 32`, à conserver **hors de l'hôte**, gestionnaire de
  secrets) : le bucket ne contient jamais un octet en clair, comme l'exige le cahier §21.4 ;
  le service **refuse d'envoyer** sans clé valide, jamais « en clair en attendant » ;
- **vérifié avant, vérifié après** : `pg_restore --list` avant chiffrement, relecture de
  l'objet après envoi, manifeste (sha256 du clair ET du chiffré) déposé en dernier. Un objet
  sans manifeste est un envoi interrompu : jamais compté, retiré au cycle réussi suivant ;
- **rétention par cible, élagage prudent** : on n'élague une cible (une base, les globals,
  les médias) qu'après un envoi réussi de CETTE cible — jamais retirer une vieille copie
  quand la nouvelle n'est pas arrivée ;
- **visible** : la page Gestion serveur → Sauvegardes est l'inventaire du bucket (fraîcheur
  par base, artefacts complets/incomplets, objets étrangers) ; configuration inopérante,
  bucket injoignable, sauvegarde en retard ou envoi interrompu sont des incidents critiques.

Configuration (Dokploy → Environment, cf. `.env.example`) : `BACKUP_S3_ENDPOINT_URL`
(`https://s3.sbg.io.cloud.ovh.net/`), `BACKUP_S3_BUCKET` (`etic-data-backups`),
`BACKUP_S3_REGION` (`sbg`), `BACKUP_S3_ACCESS_KEY_ID` / `BACKUP_S3_SECRET_ACCESS_KEY`
(utilisateur Object Storage OVH dédié), `BACKUP_S3_ENCRYPTION_KEY`. Bucket vide = AUCUNE
sauvegarde (toléré en dev local ; incident critique en production). Sonde de bout en bout :

```bash
docker compose exec backup python -m app.maintenance.backup check  # identifiants, droits, clé
docker compose exec backup python -m app.maintenance.backup list   # ce que contient le bucket
```

Limite connue : les identifiants S3 vivent sur l'hôte et peuvent supprimer — un attaquant
maître de l'hôte peut purger le bucket. Versioning / verrouillage d'objets côté OVH est la
parade, côté opérateur. Le chiffrement, lui, ne dépend que de la clé.

The backup service reads its cadences and retentions from the `app_settings` table before
every cycle, so the "Paramètres" admin page changes them with no redeploy; `BACKUP_DB_CRON`,
`BACKUP_MEDIA_CRON`, `BACKUP_MAX_COUNT` and `MEDIA_BACKUP_SNAPSHOTS` are only the defaults
used on a fresh database. CRON expressions are interpreted in **UTC**, and one that never
fires (`0 0 30 2 *`) is rejected with a 422 rather than silently disabling backups forever.
Les deux cadences (bases, médias) sont servies par la **même boucle** : réglées sur la même
minute, elles donnent deux cycles ; une occurrence survenue pendant un cycle est rattrapée.

The same poll doubles as the "backup now" channel: the **Sauvegarder maintenant** button
(page Gestion serveur → Sauvegardes) cannot dump anything itself — the api container has
neither a PostgreSQL client nor the encryption key — so it queues a row in `backup_runs`,
which the service claims on its next poll, runs, and reports back (`success`/`failed`,
shown under the button). One run at a time per target; a run no service ever claims expires
so the button cannot stay stuck.

**Scheduled runs leave the same trace as forced ones**: a CRON tick writes its own
`backup_runs` row and, on failure, a **critical `ServerEvent`**. The wait loop also acts as
a watchdog every 10 min — it reads the bucket and checks both targets (freshness **and**
artifact completeness) — and the api runs the same check when the page is read, so a dead
`backup` container is still reported.

> Local run: `docker network create dokploy-network` une fois, puis
> `docker compose --profile dev up -d --build` (le profil `dev` ajoute le postgres qui simule
> ETIC Data ; sans lui, l'api attendra une base qui n'existe pas). Without Dokploy's Traefik
> nothing is published on 80/443.

### Restauration après sinistre

**Tout vient du bucket.** `app.maintenance.restore` choisit un dump **complet** (jamais un
envoi interrompu), l'**apparie** avec l'archive média la plus proche dans le temps, ramène
les artefacts (téléchargés, **déchiffrés et authentifiés**, sha256 contrôlé contre le
manifeste, `pg_restore --list` rejoué), et ne restaure qu'ensuite. Les quatre commandes :

```bash
docker compose stop api                                                  # 1. plus personne n'écrit
docker compose exec backup python -m app.maintenance.restore --list      # 2. que puis-je restaurer ?
docker compose exec backup python -m app.maintenance.restore --dry-run   # 3. ce qui serait fait
docker compose exec -e RESTORE_PGUSER=<superuser> -e RESTORE_PGPASSWORD=<secret> \
  backup python -m app.maintenance.restore                               # 4. le faire
docker compose start api                                                 # 5. et on repart
```

**Restaurer une base est une opération d'OPÉRATEUR** : elle exige le superuser de l'instance
ETIC Data, que ni l'application ni le service backup ne détiennent (`etic_backup` est en
lecture seule, c'est voulu). `--list` et `--dry-run` n'ont pas besoin d'identifiants.

L'étape 4 demande de **taper le nom de la base** pour confirmer (l'opération est
destructive). La restauration de la base est **une seule transaction**
(`--single-transaction`) : à la moindre erreur, tout est annulé. Les médias deviennent
l'image exacte de l'archive, et les **références média pendantes** restantes (conséquence de
l'écart dump ↔ archive, toujours affiché) sont listées — `--clear-dangling` les efface.
Options : `--dump <fichier>` / `--archive <horodatage>` (forcer un couple), `--db-only`,
`--media-only`, `--yes` (sans confirmation), `--pull <nom> --dest <dir>` (ramener un artefact
déchiffré sans restaurer — c'est ainsi qu'on récupère `globals_<ts>.sql`, à rejouer avec
`psql -f` puis re-saisie des mots de passe : ils ne figurent pas dans le dump, c'est voulu).

Restauration **manuelle** d'une base (équivalent de ce que fait le module) :

```bash
pg_restore -h etic-data-cb7s2d -U <superuser> -d <base> --clean --if-exists \
  --no-owner --no-privileges --role=<base>_owner --single-transaction <artefact>.dump
```

⚠️ Après une restauration **manuelle** de `eticmembers`, re-appliquez l'immutabilité du
journal d'audit — `--no-privileges` la fait sauter et Alembic ne la rejouera pas :
`REVOKE UPDATE, DELETE, TRUNCATE ON logs FROM eticmembers_app;`. `app.maintenance.restore`
le fait automatiquement.

Le test `backend/tests/test_backups.py::test_restore_really_replays_on_a_throwaway_database`
rejoue l'aller-retour complet (dump par le service → sinistre → restauration depuis le
bucket) dès qu'un PostgreSQL est joignable (`PGHOST`).

### Production notes

- **Swagger** (`/docs`, `/redoc`, `/openapi.json`) is disabled when `APP_ENV=production`.
  Re-enable only behind authentication + an admin permission and/or an IP allowlist
  (cahier §17.2). See the TODO in `app/main.py`.
- Secrets come only from the environment; never commit `.env`. Rotate on leak/departure.
  Rotating `INTERNAL_JWT_SECRET` only kills the satellite access tokens in flight (≤ 1 h);
  to cut **every** satellite SSO session: `python scripts/revoke_sso_sessions.py --yes`
  (from `backend/`, inside the api container). A satellite's application secret is rotated
  from the admin with a 24 h overlap (`APPLICATION_SECRET_OVERLAP_SECONDS`).
- TLS and HTTP→HTTPS redirect are handled by Dokploy's Traefik, which does **not** send HSTS:
  `Strict-Transport-Security: max-age=31536000` is set by the API (production only) and by the
  admin nginx. The app also sets
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, a CSP and
  `Cache-Control: no-store` on every response — except photo and membership-form downloads,
  served `private, no-cache` (browser copy revalidated by ETag, `304` when unchanged).
- **`API_PUBLIC_URL` is mandatory in production** (startup refused otherwise, before the
  migrations — see « Mise à niveau vers le SSO durci ») and must share
  its registrable domain with the admin SPA (`admin.` / `auth.` under `etic-insa.com`):
  the SSO cookie is a host cookie, a cross-site SPA would make it a third-party cookie and
  break the SSO (warned at startup).
- **`FORWARDED_ALLOW_IPS`**: uvicorn only trusts `X-Forwarded-For` / `X-Forwarded-Proto`
  from the proxies listed there (`--proxy-headers --forwarded-allow-ips`,
  `backend/docker-entrypoint.sh`). Set it to Traefik's subnet on `dokploy-network`;
  with the `127.0.0.1` default every request looks like it comes from the proxy, so the
  per-IP rate limits collapse into the global ones and the audit log only sees the proxy
  (warned at startup in production; `*` is refused).
- Built-in rate limiting (per IP + global per endpoint, `429` + `Retry-After`) covers
  the login exchange, `GET /auth/sso/authorize`, `POST /auth/sso/session` and every
  application-secret endpoint of `/api/ext/v1` — see `_RATE_LIMIT_RULES` in `app/main.py`.
- **Rejouez une restauration pour de vrai, périodiquement**
  (`python -m app.maintenance.restore --dry-run` au minimum). C'est la seule preuve qu'une
  sauvegarde en est une.
- **Aucune sauvegarde ne vit sur l'hôte** : tout est dans le bucket S3 (chiffré). Gardez
  `BACKUP_S3_ENCRYPTION_KEY` **hors de l'hôte** (gestionnaire de secrets — la perdre, c'est
  perdre toutes les sauvegardes) et vérifiez la tuile « Stockage (bucket S3) » de la page
  Sauvegardes (voir ARCHITECTURE.md §3.1).

## Key API surface

Two disjoint families, mounted side by side and never sharing auth:

**`/api/v1/*` — admin UI** (session tokens issued after Google login):

| Endpoint | Auth |
|---|---|
| `GET /health` | none |
| `POST /api/v1/auth/google/token`, `POST /auth/logout`, `POST /auth/sso/session` | login exchange (public) / Bearer session; the SSO cookie is set here |
| `GET /api/v1/auth/sso/authorize` | browser navigation, SSO cookie — issues a one-time code for a satellite (`302`) |
| `GET`/`PATCH /api/v1/me`, `GET /me/groups`, `/me/permissions` | authenticated active member |
| `POST /api/v1/authz/check` | authenticated |
| `/members`, `/groups`, `/permissions`, `/applications`, `/mandate`, `/poles`, `/positions`, `/audit-logs`, `/settings`, `/system` | per-route `require_permission(...)` |

**`/api/ext/v1/*` — satellite applications** (backend-to-backend only, disjoint from `/api/v1`):

| Endpoint | Purpose |
|---|---|
| `POST /sso/token` (`authorization_code` / `refresh_token`), `/sso/revoke`, `/sso/introspect` | per-app user tokens: code exchange (optional PKCE), refresh with rotation, revocation (always 200), introspection (always 200 — no validity oracle) |
| `GET /me`, `/me/permissions`, `PATCH /me` | the calling app's view of the signed-in user, permissions filtered per app; `PATCH` links the member's HubSpot id (scope `eticmembers.directory.link`) |
| `GET /authz/permissions?member_id=` | a member's app-scoped permissions with application credentials only (scope `eticmembers.authz.read`) |
| `GET /directory/members`, `/directory/members/{id}`, `/directory/officers`, `/directory/reference` | member directory + current board + reference lists, gated by the `directory.read` / `directory.contact` scopes |

Contracts handed to satellites: `docs/etic-members-external/AUTHENTICATION.md` (v2.0.0),
`DIRECTORY_API.md`, `ARCHITECTURE_REFERENCE.md`.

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

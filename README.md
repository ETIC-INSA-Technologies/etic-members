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
docker-compose.yml  api + admin-frontend + backup + media-backup (proxied by Dokploy's Traefik)
                    + postgres DEV UNIQUEMENT (profil "dev" : simulateur de l'instance ETIC Data)
scripts/            backup.sh, restore.sh, media_backup.sh, init_db_roles.sql (rôles/bases ETIC Data)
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

**La base ne fait plus partie de ce compose.** Depuis le 2026-08-30, ETIC Members tourne sur
l'instance PostgreSQL 18 mutualisée **ETIC Data** (`etic-data-cb7s2d:5432`, projet Dokploy
`etic-data`, base `eticmembers`), joignable uniquement depuis `dokploy-network` — aucun port
publié. Trois rôles, provisionnés par l'opérateur (trace : `scripts/init_db_roles.sql`) :

| Rôle | Usage | Qui le détient |
|---|---|---|
| `eticmembers_owner` | Migrations Alembic (DDL, propriétaire des tables) | `DATABASE_URL_OWNER` (entrypoint api) |
| `eticmembers_app` | Runtime (DML seul, pas de CREATE ; ne peut plus modifier `logs`) | `DATABASE_URL` (api, media-backup) |
| `etic_backup` | Sauvegardes — lecture seule (`pg_read_all_data`) sur TOUTES les bases | variables `BACKUP_*` (service backup) |

The stack brings up:

- **api** — waits for the DB, runs `alembic upgrade head` (owner role), `python -m
  seeds.seed_rbac`, then uvicorn (non-root); on `dokploy-network` (Traefik + ETIC Data).
- **admin-frontend** — React admin UI (nginx); its browser-facing config
  (`VITE_API_BASE_URL`, …) is injected at container start via `env-config.js`.
- **backup** — sauvegarde **toute l'instance ETIC Data** (choix produit : la page « Gestion
  serveur » d'ETIC Members est le monitoring central de l'association). À chaque cycle
  (`db_backup_cron`) : un `pg_dump -Fc` **par base de l'instance**, découvertes dans le
  catalogue (`BACKUP_DATABASES=auto` ; liste explicite possible) → `<base>_<horodatage>.dump`,
  + un `pg_dumpall --globals-only
  --no-role-passwords` (`globals_<horodatage>.sql` — rôles/GRANTs, sans mots de passe :
  ils vivent dans le gestionnaire de secrets). **Chaque artefact est vérifié**
  (`pg_restore --list`) avant de recevoir son `.manifest` (sha256) ; un artefact qui échoue
  est supprimé et le run de SA base est un **échec** — sans masquer le succès des autres
  (un run `backup_runs` par base). Rétention `db_backup_max_count` **par base**. Uniquement
  le rôle `etic_backup` (lecture seule). En fin de cycle, chaque artefact vérifié part
  **chiffré** (AES-256-GCM, `BACKUP_S3_ENCRYPTION_KEY`) vers le bucket S3 **hors site**
  (OVH, `BACKUP_S3_*`) — voir « Copie hors site » ci-dessous. This is also the container
  you **restore** from (`scripts/restore.sh`).
- **postgres** (profil `dev` uniquement) — postgres:18 jetable qui **simule** ETIC Data en
  local (bases + rôles créés par `scripts/init_db_roles.sql`). N'existe pas en production.
- **api media** — member photos + membership-form PDFs (`MEDIA_ROOT=/app/var/media`) live on the
  persistent `media_data` volume so they survive redeploys.
- **media-backup** — on the `media_backup_cron` schedule: (1) reaps media no longer
  referenced by the DB so nothing unused accumulates, (2) refreshes a full redundant `mirror`, and
  (3) takes a hardlinked dated snapshot (keeps `media_backup_max_count`) — cheap point-in-time
  history — into the `media_backups` volume, with a `.manifest` next to it.
  If the reaper **refuses to act** (exit code 2: it detected an anomaly and deleted nothing), the
  cycle fails and the `rsync --delete` is **skipped entirely** — that is the lock that stops a
  destruction from propagating into the backup mirror. Chaque snapshot manifesté part ensuite
  **chiffré** (archive `tar.gz`) vers le bucket S3 hors site, même rétention.

### Copie hors site (bucket S3 « ETIC Data », OVH)

Les volumes `db_backups`/`media_backups` sont sur le **même hôte** que l'instance ETIC Data :
la copie hors site est ce qui survit à la perte de l'hôte. Après chaque cycle, `backup` et
`media-backup` lancent `python -m app.maintenance.offsite sync database|media` :

- **chiffrement côté client** (AES-256-GCM, clé `BACKUP_S3_ENCRYPTION_KEY` — 32 octets hex,
  `openssl rand -hex 32`, à conserver **hors de l'hôte**) : le bucket ne contient jamais un
  octet en clair, comme l'exige le cahier §21.4 ; le CLI **refuse d'envoyer** sans clé ;
- **vérifié** : seuls les artefacts porteurs d'un manifeste concordant partent ; l'objet est
  relu après envoi, et le manifeste n'est déposé **qu'ensuite** (pas de manifeste = pas de
  copie) ;
- **idempotent et rattrapant** : tout artefact local manquant dans le bucket est (r)envoyé à
  chaque cycle et au démarrage du service ; l'élagage (même rétention que le volume) n'a
  lieu qu'après un passage **sans échec** ;
- **visible** : la page Gestion serveur → Sauvegardes affiche la tuile « Copie hors site » et
  une section par cible (bases, globals, média : copié / en attente / en retard) ; un échec
  d'envoi fait échouer le bilan du cycle (incident critique), et le chien de garde signale
  une configuration inopérante, un bucket injoignable ou une copie en retard.

Configuration (Dokploy → Environment, cf. `.env.example`) : `BACKUP_S3_ENDPOINT_URL`
(`https://s3.sbg.io.cloud.ovh.net/`), `BACKUP_S3_BUCKET` (`etic-data-backups`),
`BACKUP_S3_REGION` (`sbg`), `BACKUP_S3_ACCESS_KEY_ID` / `BACKUP_S3_SECRET_ACCESS_KEY`
(utilisateur Object Storage OVH dédié), `BACKUP_S3_ENCRYPTION_KEY`. Bucket vide = copie
désactivée (dev local ; l'API l'annonce en production). Sonde de bout en bout après
configuration :

```bash
docker compose exec backup python -m app.maintenance.offsite check   # identifiants, droits, clé
docker compose exec backup python -m app.maintenance.offsite list    # ce que contient le bucket
```

Limite connue : les identifiants S3 vivent sur l'hôte et peuvent supprimer — un attaquant
maître de l'hôte peut purger le bucket. Versioning / verrouillage d'objets côté OVH est la
parade, côté opérateur.

Both backup services read their cadence and retention from the `app_settings` table before every
cycle, so the "Paramètres" admin page changes them with no redeploy; `BACKUP_DB_CRON`,
`BACKUP_MEDIA_CRON`, `BACKUP_MAX_COUNT` and `MEDIA_BACKUP_SNAPSHOTS` are only the defaults used on
a fresh database. CRON expressions are interpreted in **UTC**, and one that never fires (`0 0 30 2 *`)
is rejected with a 422 rather than silently disabling backups forever.

The same poll doubles as the "backup now" channel: the **Sauvegarder maintenant** button (page
Gestion serveur → Sauvegardes) cannot dump anything itself — the api container mounts the backup
volumes read-only — so it queues a row in `backup_runs`, which the service claims on its next poll,
runs, and reports back (`success`/`failed`, shown under the button). One run at a time per target;
a run no service ever claims expires so the button cannot stay stuck.

**Scheduled runs leave the same trace as forced ones**: a CRON tick writes its own `backup_runs`
row and, on failure, a **critical `ServerEvent`**. The wait loop of each backup service also acts as
a watchdog every 10 min — it checks *both* targets (freshness **and** dump integrity), so a dead
`backup` container is reported by `media-backup` and vice-versa, without anyone opening a page.

> Local run: `docker network create dokploy-network` une fois, puis
> `docker compose --profile dev up -d --build` (le profil `dev` ajoute le postgres qui simule
> ETIC Data ; sans lui, l'api attendra une base qui n'existe pas). Without Dokploy's Traefik
> nothing is published on 80/443.

### Restauration après sinistre

**On ne restaure JAMAIS depuis le miroir** (`media_backups/mirror`). Le miroir suit les médias
*vivants* : il a déjà perdu les fichiers purgés depuis le dump et porte la version *actuelle* des
photos remplacées depuis. Le restaurer avec un dump plus ancien ressuscite des membres dont la photo
n'existe plus → références cassées, systématiquement. Le miroir est une **redondance**, pas un point
de restauration. `restore.sh` restaure depuis le **snapshot le plus proche du dump**, et le dit.

Les quatre commandes, dans cet ordre :

```bash
docker compose stop api                                          # 1. plus personne n'écrit
docker compose exec backup /usr/local/bin/restore.sh --list      # 2. que puis-je restaurer ?
docker compose exec backup /usr/local/bin/restore.sh --dry-run   # 3. ce qui serait fait
docker compose exec backup /usr/local/bin/restore.sh             # 4. le faire
docker compose start api                                         # 5. et on repart
```

**Restaurer une base est une opération d'OPÉRATEUR** : elle exige le superuser de l'instance
ETIC Data, que ni l'application ni le service backup ne détiennent (`etic_backup` est en
lecture seule, c'est voulu). L'opérateur fournit ses identifiants à l'exécution :

```bash
docker compose exec -e RESTORE_PGUSER=<superuser> -e RESTORE_PGPASSWORD=<secret> \
  backup /usr/local/bin/restore.sh
```

soit, à la main, la commande équivalente pour une base (`--role` = le rôle owner de la base) :

```bash
pg_restore -h etic-data-cb7s2d -U <superuser> -d <base> --clean --if-exists \
  --no-owner --no-privileges --role=<base>_owner --single-transaction <artefact>.dump
```

Les **globals** (rôles/GRANTs) se rejouent à part — `psql -f globals_<horodatage>.sql` —
suivis d'une **re-saisie des mots de passe** (ils ne figurent pas dans le dump, c'est voulu).

⚠️ Après une restauration **manuelle** de `eticmembers` (sans passer par `restore.sh`),
re-appliquez l'immutabilité du journal d'audit — `--no-privileges` la fait sauter et
Alembic ne la rejouera pas (la table `alembic_version` restaurée est déjà à head) :
`REVOKE UPDATE, DELETE, TRUNCATE ON logs FROM eticmembers_app;`. `restore.sh` le fait
automatiquement.

L'étape 4 demande de **taper le nom de la base** pour confirmer (l'opération est destructive). Le
script :

1. **vérifie** le dump avant tout (manifeste sha256 + `pg_restore --list`) et **écarte** les
   dumps tronqués ou jamais vérifiés — il ne
   vous proposera jamais, un jour de sinistre, un fichier qui ne contient rien ;
2. **apparie** le dump au snapshot média le plus proche dans le temps et **affiche l'écart** ;
3. restaure la base en **une seule transaction** (`--single-transaction`, `ON_ERROR_STOP`) : à la
   moindre erreur, tout est annulé et la base reste vide plutôt qu'à moitié restaurée ;
4. restaure les médias depuis le snapshot ;
5. **liste les références média pendantes** qui subsistent (conséquence de l'écart dump ↔ snapshot).
   `--clear-dangling` les efface pour que la base redevienne cohérente.

Options utiles : `--dump <fichier>` / `--snapshot <horodatage>` (forcer un couple), `--db-only`,
`--media-only`, `--yes` (sans confirmation, pour un script).

**L'hôte est perdu (volumes compris)** : on redéploie la stack (avec les `BACKUP_S3_*` et la
clé de chiffrement — sans elle, rien n'est lisible), puis on **ramène** les artefacts depuis
le bucket avant de restaurer comme ci-dessus. `pull` télécharge, **déchiffre et
authentifie**, contrôle le sha256 contre le manifeste, et ne laisse rien sur le disque sans
cela :

```bash
docker compose exec backup python -m app.maintenance.offsite list
docker compose exec backup python -m app.maintenance.offsite \
    pull eticmembers_<ts>.dump --dest /backups             # idem globals_<ts>.sql, eticdocs_<ts>.dump
docker compose exec media-backup python -m app.maintenance.offsite \
    pull media/<ts> --dest /backups/snapshots               # le snapshot média apparié
docker compose exec backup /usr/local/bin/restore.sh --list  # puis la procédure habituelle
```

Le test `backend/tests/test_system.py::test_restore_really_replays_on_a_throwaway_database` rejoue
l'aller-retour complet sur une base jetable dès qu'un PostgreSQL est joignable (`PGHOST`).

### Production notes

- **Swagger** (`/docs`, `/redoc`, `/openapi.json`) is disabled when `APP_ENV=production`.
  Re-enable only behind authentication + an admin permission and/or an IP allowlist
  (cahier §17.2). See the TODO in `app/main.py`.
- Secrets come only from the environment; never commit `.env`. Rotate on leak/departure.
- TLS, HSTS and HTTP→HTTPS redirect are handled by Dokploy's Traefik; the app also sets
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`.
- **Rejouez une restauration pour de vrai, périodiquement** (`restore.sh --dry-run` au minimum).
  C'est la seule preuve qu'une sauvegarde en est une.
- **Les volumes de sauvegarde résident sur le même hôte que les données** ; c'est la copie
  hors site (bucket S3 OVH, chiffrée) qui survit à la perte de l'hôte. Gardez
  `BACKUP_S3_ENCRYPTION_KEY` **hors de l'hôte** et vérifiez la tuile « Copie hors site »
  de la page Sauvegardes (voir ARCHITECTURE.md §3.1).

## Key API surface

Two disjoint families, mounted side by side and never sharing auth:

**`/api/v1/*` — admin UI** (session tokens issued after Google login):

| Endpoint | Auth |
|---|---|
| `GET /health` | none |
| `GET`/`PATCH /api/v1/me`, `GET /me/groups`, `/me/permissions` | authenticated active member |
| `POST /api/v1/authz/check` | authenticated |
| `/members`, `/groups`, `/permissions`, `/applications`, `/mandate`, `/poles`, `/positions`, `/audit-logs`, `/settings`, `/system` | per-route `require_permission(...)` |

**`/api/ext/v1/*` — satellite applications** (backend-to-backend only, disjoint from `/api/v1`):

| Endpoint | Purpose |
|---|---|
| `POST /sso/token`, `/sso/introspect` | per-app user tokens (introspect always 200 — no validity oracle) |
| `GET /me`, `/me/permissions` | the calling app's view of the signed-in user, permissions filtered per app |
| `GET /directory`, `/directory/reference` | member directory + current board, gated by the `directory.read` / `directory.contact` scopes |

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

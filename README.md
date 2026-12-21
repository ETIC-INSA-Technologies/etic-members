# ETIC Members

API centrale des membres et des droits (RBAC) d'**ETIC INSA Technologies**, avec son interface
d'administration. Elle authentifie les membres par **Google OpenID Connect**, rattache chaque
compte Google à une fiche membre, calcule leurs **permissions effectives** (membre → groupes →
permissions, y compris les groupes hérités du poste tenu sur le mandat en cours) et les expose aux
applications satellites (SSO, annuaire, lecture des droits).

| Document | Contenu |
|---|---|
| ce README | démarrer en local, tester, déployer, sauvegarder/restaurer |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | conventions de code, carte permission → endpoint (§9), anti-élévation de privilège (§10), SSO (§13), sauvegardes en détail (§3.1) |
| [`DATABASE.md`](DATABASE.md) | modèle de données |
| [`CAHIER_DES_CHARGES.md`](CAHIER_DES_CHARGES.md) | exigences fonctionnelles |
| [`docs/etic-members-external/`](docs/etic-members-external/) | contrats remis aux satellites : `AUTHENTICATION.md` (v2.3.0), `DIRECTORY_API.md` (v1.2.0), `ARCHITECTURE_REFERENCE.md` (v1.2.1) |
| [`docs/etic-data/README.md`](docs/etic-data/README.md) | l'instance PostgreSQL mutualisée ETIC Data |

## Stack

- **Backend** : Python 3.12 · FastAPI · SQLAlchemy 2 · Alembic · Pydantic v2.
- **Admin** : React 19 · TypeScript · Vite · TanStack Query (Node 26, `admin-frontend/.nvmrc`, en CI comme dans l'image).
- **Base** : PostgreSQL 18, instance mutualisée **ETIC Data**, externe au compose.
- **Déploiement** : Docker Compose sur Dokploy (Traefik).

## Arborescence

```
backend/                 API FastAPI
  app/                   core, models, schemas, auth, services, api, maintenance (sauvegarde/restauration)
  alembic/               migrations
  seeds/                 seed_rbac.py (socle RBAC), seed_dev_admin.py (superadmin de dev, refusé en prod),
                         seed_dev_data.py (données factices de dev, refusé en prod)
  scripts/               export_openapi.py, revoke_sso_sessions.py
  tests/                 suite pytest
admin-frontend/          interface d'administration (React) — voir son propre README
docs/                    contrats externes, ETIC Data
scripts/
  dev-ui.sh              lance l'API + l'admin en local, connexion mock prête
  verifier.sh            rejoue les jobs de la CI, sans refaire ce qui n'a pas changé
  init_db_roles.sql      bases + rôles d'ETIC Data (trace du provisionnement de prod)
  init-dev-etic-data.sh  applique init_db_roles.sql au postgres de dev
docker-compose.yml       api + admin-frontend + backup ; postgres en profil "dev" uniquement
.env.example             toutes les variables d'environnement, commentées
```

## Lancer en local

Trois façons, de la plus simple à la plus proche de la production :

| | Pour | Connexion | Durée |
|---|---|---|---|
| **A. `scripts/dev-ui.sh`** | développer, tester l'interface et l'API | bouton « Connexion développeur (mock) » | ~3 s |
| **B. À la main** | déboguer l'API seule, contrôler chaque variable | jeton mock en `Authorization` | — |
| **C. Stack Docker complète** | tester les images réelles : entrypoints, nginx, CSP, en-têtes proxy | jeton mock sur l'API ; l'admin (build de prod) n'a que Google | build de quelques minutes |

### Prérequis communs

```bash
# Python : uv (version de backend/Dockerfile, FROM ghcr.io/astral-sh/uv:…), venv backend/.venv
cd backend && uv sync --locked --extra dev && source .venv/bin/activate   # versions de uv.lock
# Node de admin-frontend/.nvmrc (nvm install 26), puis :
cd ../admin-frontend && npm ci
# Postgres de dev : postgres:18 qui simule ETIC Data (bases eticmembers + eticdocs,
# rôles owner/app/backup), jamais publié sur l'hôte
docker network create dokploy-network   # une seule fois (réseau "external" du compose)
docker compose --profile dev up -d postgres
```

Le postgres de dev ne s'initialise qu'à la création de son volume (`postgres_dev_data`) :
`docker volume rm etic_members_postgres_dev_data` pour repartir de zéro.

### A. `scripts/dev-ui.sh` (recommandé)

```bash
scripts/dev-ui.sh        # démarre (ou réutilise) l'API sur :8000 et l'admin Vite sur :5173
scripts/dev-ui.sh stop   # arrête ce que le script a lancé
```

Le script :
- trouve le postgres de dev (par l'IP de son conteneur), ou utilise `DATABASE_URL` si elle est
  fournie ;
- lance l'API en `APP_ENV=development AUTH_MODE=mock`, avec des secrets de dev ;
- applique les migrations ;
- crée le superadmin de dev `dev-admin@etic-insa.com`, au profil complet ;
- démarre Vite.

Ensuite : `http://localhost:5173/login`, bouton **« Connexion développeur (mock) »**. Ce bouton
n'existe qu'en build de dev, et le jeton qu'il forge est refusé par une API de production.

Variables : `API_PORT`, `UI_PORT`, `DATABASE_URL` (+ `DATABASE_URL_OWNER`). Journaux :
`backend/var/dev-ui/`. Swagger : `http://localhost:8000/docs`.

Pour tester avec un compte **non** superadmin : se connecter en dev-admin, créer le membre et lui
donner ses groupes, puis appeler l'API avec un jeton mock à son `sub` (voir B).

### B. À la main

Depuis `backend/`. Les réglages sont lus dans l'environnement ou dans `backend/.env`
(`.env` est cherché dans le **répertoire courant**, pas à la racine du dépôt).

```bash
export APP_ENV=development AUTH_MODE=mock
# IP du postgres de dev (il n'est pas publié sur localhost) :
PGIP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' \
  "$(docker compose ps -q postgres)" | awk '{print $1}')
export DATABASE_URL=postgresql+psycopg://eticmembers_app:eticmembers_app@$PGIP:5432/eticmembers
export DATABASE_URL_OWNER=postgresql+psycopg://eticmembers_owner:eticmembers_owner@$PGIP:5432/eticmembers
# Secrets OBLIGATOIRES, même en dev : vides ou « change-me », le démarrage est refusé.
# Deux valeurs distinctes.
export SESSION_SECRET=$(openssl rand -hex 32) INTERNAL_JWT_SECRET=$(openssl rand -hex 32)
export ALLOWED_ORIGINS=http://localhost:5173

alembic upgrade head            # migrations, avec le rôle owner
python -m seeds.seed_dev_admin  # socle RBAC + superadmin de dev (sub « dev-admin »)
python -m seeds.seed_dev_data   # facultatif : idem, plus membres, groupes, pôles, mandats, applications factices
uvicorn app.main:app --reload
```

Puis l'admin, depuis `admin-frontend/` : `npm run dev` (elle vise `http://localhost:8000/api/v1`
par défaut).

- API : `http://localhost:8000/api/v1` · santé : `/api/health` → `{"status":"ok","database":"ok"}` ·
  Swagger : `/docs` (fermé quand `APP_ENV=production`).
- **Rôles de base** : les migrations tournent avec le rôle **owner** (`DATABASE_URL_OWNER`, DDL),
  l'application avec le rôle **app** (`DATABASE_URL`, DML seul). Sans `DATABASE_URL_OWNER`,
  Alembic retombe sur `DATABASE_URL` avec un avertissement.
- **Seeds** : `seed_rbac` (joué aussi par l'entrypoint en prod) crée les permissions cœur et le
  groupe superadministrateur. Il est idempotent et n'écrase jamais une modification faite dans
  l'interface. Si `ADMIN_BOOTSTRAP_EMAIL` est défini, ce membre reçoit le groupe
  superadministrateur ; il est créé en attente et rattaché à son `sub` Google à sa première
  connexion. `seed_dev_admin` appelle `seed_rbac`, puis crée le superadmin de dev.
  `seed_dev_data` (refusé en prod, lancé par `scripts/dev-ui.sh`) l'appelle à son tour, puis crée
  ce qui manque des données factices (e-mails `@example.org`).

**Jeton mock.** En `AUTH_MODE=mock`, l'API accepte comme Bearer un JSON encodé en base64url,
portant au moins `sub`. Le `sub` doit être celui d'un membre existant (sinon 404) :

```bash
TOKEN=$(python -c "import base64,json;print(base64.urlsafe_b64encode(json.dumps({'sub':'dev-admin','email':'dev-admin@etic-insa.com','email_verified':True}).encode()).decode().rstrip('='))")
curl -H "Authorization: Bearer $TOKEN" http://localhost:8000/api/v1/me/permissions
```

Le mode mock est **refusé dès que `APP_ENV=production`**, valeur par défaut d'`APP_ENV` quand
la variable est absente.

### C. Stack Docker complète

```bash
docker network create dokploy-network   # une seule fois
docker compose --profile dev up -d --build
```

Les **entrypoints** sont ceux de la production, exécutés tels quels. C'est ce que A et B ne
couvrent pas.
- **api** ([`backend/docker-entrypoint.sh`](backend/docker-entrypoint.sh)) :
  1. adopte le volume média, puis abandonne les droits root ;
  2. **garde de configuration** : refus de démarrer avant toute migration ;
  3. attend la base ;
  4. `alembic upgrade head` ;
  5. `seed_rbac` ;
  6. uvicorn avec `--proxy-headers --forwarded-allow-ips`.
- **admin-frontend** ([`admin-frontend/docker-entrypoint.sh`](admin-frontend/docker-entrypoint.sh)) :
  génère `env-config.js` (même image pour tous les environnements) et la CSP de nginx, dont le
  `connect-src` est réduit à l'origine de l'API.

Ce qu'il faut préparer, car `.env.example` décrit la **production** :
- un `.env` **à la racine** (lu par le compose) avec au minimum :
  - `APP_ENV=development` et `AUTH_MODE=mock` ;
  - `SESSION_SECRET` et `INTERNAL_JWT_SECRET` réels et distincts ;
  - `DATABASE_URL` et `DATABASE_URL_OWNER` sur l'hôte **`postgres`**, avec les identifiants de
    dev : `eticmembers_app:eticmembers_app`, `eticmembers_owner:eticmembers_owner` ;
  - `VITE_API_BASE_URL` et `ALLOWED_ORIGINS` cohérents avec l'URL par laquelle on joindra l'API
    et l'admin ;
- **aucun port n'est publié** (Traefik les route en prod) : joindre les conteneurs par leur IP
  (`docker inspect`), ou ajouter des `ports:` dans un `docker-compose.override.yml` local, à ne
  pas committer ;
- l'admin servie par nginx est un build de prod : **pas de bouton mock**. Utiliser l'API avec un
  jeton mock, après `docker compose exec api python -m seeds.seed_dev_admin` ;
- sans `BACKUP_S3_*`, le service backup ne sauvegarde rien (toléré hors production).

## Tests et vérifications

```bash
# backend/ — base SQLite en mémoire + AUTH_MODE=mock : ni PostgreSQL ni réseau
python -m pytest -q tests/test_members.py   # un fichier, en itération (~2 s)
python -m pytest -q                         # suite complète (~25 s ; -n auto n'apporte rien)
ruff check app tests seeds
ruff format --check app tests seeds         # bloquant en CI ; « ruff format … » pour corriger

# admin-frontend/
npm test && npm run lint && npx tsc -b
npm run gen:api            # si l'API a changé : committer src/types/openapi.gen.ts
npm audit --omit=dev --audit-level=high     # si une dépendance a changé (bloquant en CI)

# fin de tâche : les contrôles de la CI, sans rejouer ce qui n'a pas changé
scripts/verifier.sh        # ou : scripts/verifier.sh backend | contrat | frontend | images
# avant de pousser : tous les jobs de .github/workflows/ci.yml (pip-audit, npm audit et
# contrat d'API compris), sans cache
scripts/verifier.sh --force
```

La vérification Google réelle est testée avec un jeton RS256 signé localement (JWKS injecté,
sans réseau). `test_backups.py::test_restore_really_replays_on_a_throwaway_database` rejoue un
aller-retour sauvegarde → restauration complet dès qu'un PostgreSQL est joignable (`PGHOST`).

**Schéma OpenAPI hors serveur** : `python scripts/export_openapi.py` (depuis `backend/`,
`--no-html` pour sauter la page). La commande écrit `docs/openapi.{json,yaml,html}`. La page HTML
est un Swagger UI autonome (~2 Mo) qui s'ouvre hors ligne ; « Try it out » y est désactivé. Ces
fichiers sont générés et ignorés par git. Le contrat relu en revue est
`admin-frontend/src/types/openapi.gen.ts`, versionné et contrôlé en CI.

## Déployer (Dokploy)

Dokploy fournit **Traefik** (TLS, redirection HTTPS, Let's Encrypt) sur le réseau externe
`dokploy-network`. Le compose n'a donc ni proxy, ni ports 80/443 publiés, ni labels `traefik.*` :
le routage se règle dans l'interface Dokploy.

1. **Service Compose** pointant sur ce dépôt (`docker-compose.yml`).
2. **Environment** : coller `.env.example`, remplir les vrais secrets. Dokploy en fait le `.env`
   de la racine, utilisé pour l'interpolation `${VAR}` et comme `env_file` d'`api` et `backup`.
3. **Domains** : deux règles de proxy, **ni plus ni moins** (dans Dokploy comme derrière tout
   autre proxy) :

   | Chemin | Service, port du conteneur |
   |---|---|
   | `/api` (préfixe, **sans** `stripPath`) | `api`, 8000 |
   | `/` (tout le reste) | `admin-frontend`, 80 |

   Tout ce que l'API sert publiquement est sous `/api`, sonde de santé comprise : aucune autre
   règle n'est à ajouter. Le préfixe n'est pas retiré : l'API attend `/api/v1/…` en entier.
   Les deux règles peuvent vivre sur un même domaine, ou sur deux. ETIC utilise deux domaines,
   chacun en `Path: /`, HTTPS + `letsencrypt` : `auth.etic-insa.com` → `api`:8000 (il reçoit
   donc `/api`) et `admin.etic-insa.com` → `admin-frontend`:80.

   Les DNS pointent sur l'hôte Dokploy. `ALLOWED_ORIGINS` et `VITE_API_BASE_URL` doivent suivre
   ces hôtes. L'URI de redirection Google (`https://admin.etic-insa.com/auth/callback`) se
   déclare dans la console Google Cloud (voir `GOOGLE_CLIENT_ID` dans `.env.example`).
4. **Deploy** : Dokploy construit, démarre et branche les domaines.
5. **Vérifier** (après chaque déploiement et tout changement de domaine ou de routage) :

   ```bash
   # Attendu : 200 application/json {"status":"ok","database":"ok"} — surtout pas de HTML.
   curl -sS -w '\n%{http_code} %{content_type}\n' https://auth.etic-insa.com/api/health
   ```

   Du HTML (la page de l'admin) : la règle `/api` manque ou ne vise pas le service `api`.
   `"database":"error"` : l'API répond mais pas ETIC Data (journaux de `api`).

   Le nginx de l'admin ne sert jamais l'interface sous ces chemins ; il répond `404
   application/json`, enveloppe d'erreur habituelle, avec l'un de ces deux codes :

   | Code | Chemins | Diagnostic |
   |---|---|---|
   | `api_not_routed` | `/api`, `/api/…` (pas `/apiculture`) | la requête a atteint l'admin au lieu de l'API : la règle `/api` du proxy manque ou ne vise pas le service `api` |
   | `not_found` | `/health`, `/health/` | ancien chemin de santé, supprimé : le routage est sain, c'est l'URL qui est fausse ; utiliser `/api/health` |

### Supervision

URL à donner à l'outil de supervision (Uptime Kuma, type « HTTP(s) – Mot-clé ») :

| URL | Mot-clé attendu |
|---|---|
| `https://<hôte de l'API>/api/health` (ici `https://auth.etic-insa.com/api/health`) | `"database":"ok"` |

La réponse est `200` même base injoignable (`"database":"error"`) : c'est le mot-clé, pas le code
HTTP, qui signale la panne de base. Le `HEALTHCHECK` de l'image `api` lit la même URL dans le
conteneur, sur le seul code HTTP (une base tombée ne doit pas faire redémarrer l'API en boucle).
L'ancien `/health` n'existe plus : l'API y répond `404`, le nginx de l'admin `404` JSON
`not_found` (voir « Déployer », étape « Vérifier »). Le service `backup` a son propre signal de
vie, sortant (`BACKUP_HEARTBEAT_*`, voir « Sauvegardes »).

### Ce que la production reçoit

Dokploy construit les trois images (`api`, `backup`, `admin-frontend`) sur le VPS, sans cache et
sur des images de base tirées du jour (`pull`/`no_cache` de `docker-compose.yml`, raison en
commentaire), correctifs système compris (`apt-get upgrade` au backend, `apk upgrade` au front).

Les runtimes des images suivent ceux de la CI : `FROM python:` sur `backend/.python-version`,
`FROM node:` et `@types/node` sur `admin-frontend/.nvmrc`, que lisent uv et `setup-node` en CI ;
la garde `.github/scripts/versions-images.sh` refuse un écart.

Les paquets applicatifs sont ceux que la CI a testés et audités. L'admin installe son lockfile
(`npm ci`) en CI comme dans l'image. Le backend installe `backend/uv.lock`, commité avec ses
hashes : `uv sync --locked` en CI, `uv export --locked` puis `pip install --require-hashes` dans
l'image ; un lock en retard sur `pyproject.toml` fait échouer la CI comme le build. Changer une dépendance : modifier `pyproject.toml`,
`uv lock`, commiter les deux ; monter un paquet : `uv lock --upgrade-package <paquet>` ; puis
`uv sync --locked --extra dev` sur le checkout de main.

**Ce que l'audit couvre.** Les paquets applicatifs : job `audits` de la CI (pip-audit de
`uv.lock`, `npm audit --omit=dev`). Le système des images (Debian, Alpine) : scan Trivy du job
`images`, sur les images de base du jour (le runner n'a aucun cache). nginx lui-même, que Trivy
ne juge pas (l'image officielle l'installe depuis les paquets de nginx.org) :
`.github/scripts/cycles-images.sh` fait échouer le job si sa branche (1.31) est en fin de vie
selon endoflife.date, et l'étiquette `1.31-alpine`, retirée à chaque build, apporte la dernière
version publiée de la branche ; de même pour node, python et postgres. Angle mort :
`postgresql-client-18` de l'image backup vient du dépôt PGDG, que ni Trivy ni ce script ne
jugent ; chaque build sans cache installe la dernière 18.x publiée. Les deux jobs tournent à
chaque push et un matin sur deux (`schedule`).

Ce qu'un vert garantit : aucune faille **haute ou critique corrigible** connue au moment du run,
dans les paquets des lockfiles ni dans ceux des images construites ce jour-là. Les failles sans
correctif, ou de gravité moindre, ne bloquent pas (`--ignore-unfixed`, `--audit-level=high`).

**Limite qui reste : un déploiement suit un push.** Dokploy déploie chaque push sur `main`
(Autodeploy), et seulement lui. Un correctif publié en amont (image de base, paquet système)
n'arrive en production qu'au push suivant, et le passage planifié, qui construit des images
neuves, ne le signale pas : un job `images` vert dit que l'image construite ce jour-là est saine,
pas celle qui tourne. Sans push pendant plusieurs jours, relancer *Deploy* dans Dokploy.
L'image de base et les paquets système sont d'ailleurs ceux du jour du build sur le VPS, pas
exactement ceux du run de CI ; l'identité octet pour octet demanderait de construire en CI, de
pousser sur un registre et de faire tirer l'image par Dokploy par digest.
Contrôle sur le VPS, dans le répertoire de la stack, liste vide attendue :
`docker compose exec --user root admin-frontend sh -c 'apk update -q && apk list --upgradable'`,
et `docker compose exec admin-frontend nginx -v`.

### Variables bloquantes ou sensibles en production

Au démarrage, **la garde de configuration passe avant toute migration** : un refus
(`[entrypoint] FATAL: …` dans les journaux) laisse la base intacte. Elle est rejouée dans le
lifespan d'uvicorn, qui journalise aussi les avertissements.

| Variable | Valeur (production) | Si absente ou mauvaise |
|---|---|---|
| `SESSION_SECRET`, `INTERNAL_JWT_SECRET` | `openssl rand -hex 32`, deux valeurs distinctes | **refus**, quel que soit `APP_ENV` |
| `APP_ENV` | `production` (c'est aussi le défaut) | valeur inconnue : **refus** |
| `AUTH_MODE` | `google` | `mock` : **refus** |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | client OAuth Web | **refus** |
| `API_PUBLIC_URL` | `https://auth.etic-insa.com` (sans chemin ni `/` final) | **refus** |
| `AUTO_ENROLL` | `false`, ou `true` avec `GOOGLE_ALLOWED_HOSTED_DOMAIN` | `true` sans domaine : **refus** |
| `ALLOWED_ORIGINS` | `https://admin.etic-insa.com` | `*` : **refus** ; vide : avertissement |
| `ADMIN_FRONTEND_URL` | `https://admin.etic-insa.com` | repli sur la première origine d'`ALLOWED_ORIGINS` |
| `FORWARDED_ALLOW_IPS` | sous-réseau de Traefik sur `dokploy-network` (`docker network inspect dokploy-network` → `Subnet`) | `*` : **refus** ; `127.0.0.1` (défaut) : avertissement — quotas par IP confondus avec le quota global, audit aveugle |
| `BACKUP_S3_*` | voir « Sauvegardes » | avertissement : **aucune sauvegarde** |
| `BACKUP_HEARTBEAT_*` | facultatif, voir « Sauvegardes » | vide : pas de signal de vie ; URL non `http(s)` ou intervalle < 60 s : **refus** du service backup |

`API_PUBLIC_URL` et `ADMIN_FRONTEND_URL` doivent partager leur domaine enregistrable
(`etic-insa.com`). Sinon le cookie SSO devient un cookie tiers et le SSO casse (avertissement au
démarrage).

### La base : instance ETIC Data

Depuis le 2026-08-30, la base n'est plus dans ce compose. Elle vit sur l'instance PostgreSQL 18
mutualisée **ETIC Data** (`etic-data-cb7s2d:5432`, projet Dokploy `etic-data`, base
`eticmembers`), joignable seulement depuis `dokploy-network`, sans aucun port publié. Trois rôles,
provisionnés par l'opérateur (trace : `scripts/init_db_roles.sql`) :

| Rôle | Usage | Utilisé par |
|---|---|---|
| `eticmembers_owner` | migrations (DDL, propriétaire des tables) | `DATABASE_URL_OWNER` (entrypoint api) |
| `eticmembers_app` | runtime : DML seul, sans CREATE ; ne peut pas modifier `logs` | `DATABASE_URL` (api ; backup pour la purge des médias) |
| `etic_backup` | sauvegardes, lecture seule sur **toutes** les bases | `BACKUP_PG*` (service backup) |

### Services du compose

- **api** : voir l'entrypoint en C. Elle est sur `dokploy-network` (Traefik et ETIC Data). Les
  photos et bulletins d'adhésion (`MEDIA_ROOT=/app/var/media`) vivent sur le volume persistant
  `media_data`.
- **admin-frontend** : l'interface, servie par nginx ; sa configuration navigateur est injectée
  au démarrage du conteneur.
- **backup** : sauvegarde de toute l'instance ETIC Data et des médias vers le bucket S3. C'est
  aussi le conteneur d'où l'on restaure (voir ci-dessous).
- **postgres** (profil `dev` uniquement) : simulateur local d'ETIC Data. N'existe pas en
  production.

### Mise à niveau depuis une version antérieure au SSO durci (contrat 2.0.0, 2026-09)

Une instance déployée avant ce durcissement **ne redémarre pas** sans `API_PUBLIC_URL` :
l'ajouter dans Dokploy → Environment **avant** de déployer. Les migrations correspondantes
(`0032_sso_hardening` : PKCE, `token_version` ; `0033_application_secret_overlap` : chevauchement
de secret) s'appliquent seules au démarrage, comme toutes les suivantes.

## Sauvegardes et restauration

Le détail (règles, contrat avec le reaper, surveillance) est dans
[`ARCHITECTURE.md` §3.1](ARCHITECTURE.md). L'essentiel pour l'exploitation :

- **Le bucket S3 « ETIC Data » (OVH) est le seul endroit où une sauvegarde existe.** Aucun volume
  de sauvegarde sur l'hôte.
- **Chaque cycle bases** produit :
  - un `pg_dump -Fc` par base de l'instance (`BACKUP_DATABASES=auto`) ;
  - un `pg_dumpall --globals-only`, sans mots de passe.
- **Chaque cycle médias** purge les orphelins puis archive MEDIA_ROOT en entier.
- **Chaque artefact** est vérifié (`pg_restore --list`), chiffré côté client (AES-256-GCM), envoyé
  puis relu. Le manifeste est déposé en dernier : *pas de manifeste = pas de sauvegarde*.
- **Cadences et rétentions** : réglées dans la page « Paramètres » (table `app_settings`, relue
  avant chaque cycle), en expressions CRON **UTC**. `BACKUP_DB_CRON`, `BACKUP_MEDIA_CRON`,
  `BACKUP_MAX_COUNT` et `MEDIA_BACKUP_SNAPSHOTS` ne servent que de valeurs initiales sur une base
  neuve.
- **« Sauvegarder maintenant »** (Gestion serveur → Sauvegardes) met une demande en file. Le
  service backup la prend en charge à sa prochaine interrogation, car l'api n'a ni client
  PostgreSQL ni clé de chiffrement.
- **Surveillance** : la page Sauvegardes est l'inventaire du bucket. Un échec, un retard, un envoi
  interrompu ou un bucket injoignable lève un incident critique. Un chien de garde passe toutes
  les 10 min.
- **Signal de vie (supervision externe, optionnel)** : avec `BACKUP_HEARTBEAT_URL`, le service
  appelle lui-même une URL, ce qui convient à tout outil de supervision par signal sans lui
  ouvrir le socket Docker (exemples dans `.env.example`). Le signal est évalué toutes les
  `BACKUP_HEARTBEAT_INTERVAL_SECONDS` (300 s par défaut, minimum 60) et juste après chaque
  sauvegarde, planifiée ou lancée depuis la page Sauvegardes :
  - **sain** : base joignable (même contrôle que le healthcheck Docker `/tmp/db-heartbeat`) et
    dernier cycle bases comme médias réussi → appel de `BACKUP_HEARTBEAT_URL` ;
  - **échec** sinon → appel de `BACKUP_HEARTBEAT_FAIL_URL` si elle est définie, rien sinon. Le
    service reste en échec jusqu'à la prochaine sauvegarde réussie de la cible fautive, même
    après un redémarrage (l'état repart du dernier bilan enregistré).

  Régler l'outil de supervision pour alerter après environ **3 intervalles sans signal**
  (15 min avec le défaut). Le signal continue pendant une sauvegarde longue. Une URL qui n'est
  pas en `http(s)://` fait refuser le démarrage du service. Un envoi raté (délai de 5 s, sans
  nouvelle tentative, dans un fil à part) ne gêne jamais les sauvegardes ; il est signalé
  dans les journaux au plus une fois par heure. Les URL, qui
  portent souvent un jeton, n'y apparaissent jamais. Les commandes ponctuelles
  (`backup database`, `backup media`) n'envoient pas de signal.

**Configuration** (Dokploy → Environment) :
- `BACKUP_S3_ENDPOINT_URL` (`https://s3.sbg.io.cloud.ovh.net/`) ;
- `BACKUP_S3_BUCKET` (`etic-data-backups`) ;
- `BACKUP_S3_REGION` (`sbg`) ;
- `BACKUP_S3_ACCESS_KEY_ID` et `BACKUP_S3_SECRET_ACCESS_KEY` (utilisateur Object Storage dédié) ;
- `BACKUP_S3_ENCRYPTION_KEY` (`openssl rand -hex 32`), à garder **hors de l'hôte** dans le
  gestionnaire de secrets : la perdre, c'est perdre toutes les sauvegardes.

```bash
docker compose exec backup python -m app.maintenance.backup check   # identifiants, droits, clé
docker compose exec backup python -m app.maintenance.backup list    # contenu du bucket
```

Limite connue : les identifiants S3 vivent sur l'hôte et peuvent supprimer. Un attaquant maître
de l'hôte peut donc purger le bucket ; la parade (versioning ou verrouillage d'objets chez OVH)
est côté opérateur.

### Restaurer

`app.maintenance.restore` prend le dernier dump **complet** et l'apparie à l'archive média la
plus proche. Il télécharge, déchiffre et authentifie les artefacts (sha256 contre le manifeste,
`pg_restore --list` rejoué) avant de restaurer quoi que ce soit.

```bash
docker compose stop api                                                  # 1. plus personne n'écrit
docker compose exec backup python -m app.maintenance.restore --list      # 2. que puis-je restaurer ?
docker compose exec backup python -m app.maintenance.restore --dry-run   # 3. ce qui serait fait
docker compose exec -e RESTORE_PGUSER=<superuser> -e RESTORE_PGPASSWORD=<secret> \
  backup python -m app.maintenance.restore                               # 4. le faire
docker compose start api                                                 # 5. et on repart
```

- **Opération d'opérateur** : l'étape 4 exige le superuser de l'instance, que ni l'application ni
  le service backup ne détiennent. `--list` et `--dry-run` n'ont besoin d'aucun identifiant.
- **Confirmation** : l'étape 4 fait taper le nom de la base. La restauration tient en **une seule
  transaction** : à la moindre erreur, rien n'est changé.
- **Médias** : ils deviennent l'image exacte de l'archive. Les références média pendantes sont
  listées ; `--clear-dangling` les efface.
- **Options** :
  - `--dump <fichier>` et `--archive <horodatage>` : forcer un couple dump/archive ;
  - `--db-only`, `--media-only` ;
  - `--yes` : sans confirmation ;
  - `--pull <nom> --dest <dir> [--force]` : ramener un artefact déchiffré sans restaurer. C'est
    ainsi qu'on récupère `globals_<ts>.sql`, à rejouer avec `psql -f`, puis ressaisir les mots de
    passe.

Restauration **manuelle** d'une base, équivalente à celle du module :

```bash
pg_restore -h etic-data-cb7s2d -U <superuser> -d <base> --clean --if-exists \
  --no-owner --no-privileges --role=<base>_owner --single-transaction <artefact>.dump
```

⚠️ Après une restauration manuelle de `eticmembers`, réappliquer l'immutabilité du journal
d'audit, que `--no-privileges` fait sauter et qu'Alembic ne rejouera pas :
`REVOKE UPDATE, DELETE, TRUNCATE ON logs FROM eticmembers_app;`. Le module le fait tout seul.

**Rejouer une restauration périodiquement** (`--dry-run` au minimum) : c'est la seule preuve
qu'une sauvegarde en est une.

## Notes de production

- **Swagger** (`/docs`, `/redoc`, `/openapi.json`) est fermé quand `APP_ENV=production`. Ne le
  rouvrir que derrière une authentification et une permission d'admin, ou une liste d'IP
  (cahier §17.2, note dans `create_app`, `app/main.py`).
- **Secrets** : uniquement dans l'environnement, jamais de `.env` committé. Les changer en cas de
  fuite ou de départ.
  - Changer `INTERNAL_JWT_SECRET` ne tue que les jetons d'accès satellites en cours (≤ 1 h).
  - Pour couper **toutes** les sessions SSO satellites : `python scripts/revoke_sso_sessions.py
    --yes`, depuis `backend/`, dans le conteneur api.
  - **Secret d'application** : sa rotation depuis l'admin laisse l'ancien secret valide 24 h
    (`APPLICATION_SECRET_OVERLAP_SECONDS`). Une deuxième rotation dans ce délai, ou
    `revoke-previous-secret`, le coupe immédiatement. Le satellite doit être redéployé avec le
    nouveau secret avant la fin du chevauchement.
- **En-têtes** : Traefik n'envoie pas HSTS, donc l'API (en production) et le nginx de l'admin
  posent `Strict-Transport-Security: max-age=31536000`. L'API pose aussi
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, une CSP et
  `Cache-Control: no-store`. Exception : photos et bulletins, servis `private, no-cache` avec
  ETag/`304`.
- **Limitation de débit** : en mémoire, mono-process, par IP et globale par endpoint, avec `429`
  et `Retry-After`. Elle couvre :
  - `/api/v1/auth/google/token`, `/auth/sso/authorize`, `/auth/sso/session`, `/auth/sso/accounts`,
    `/auth/sso/logout` ;
  - `/api/ext/v1/sso/{token,revoke,introspect}` ;
  - `/api/ext/v1/directory/{members,officers,reference}` ;
  - `/api/ext/v1/authz/permissions`.

  La liste fait foi dans `_RATE_LIMIT_RULES` (`app/main.py`). Les règles portent sur des
  chemins exacts : `/directory/members/{id}` et `/api/ext/v1/me*` ne sont pas limités.

## Surface de l'API

Deux familles disjointes, qui ne partagent jamais leur authentification. La permission exigée par
chaque route est dans [`ARCHITECTURE.md` §9](ARCHITECTURE.md).

**`/api/v1/*` — interface d'administration** (jeton de session émis après la connexion Google) :

| Endpoint | Accès |
|---|---|
| `GET /api/health` (hors de `/api/v1`) | public : sonde de santé, voir « Supervision » |
| `POST /api/v1/auth/google/token` | public : échange du code Google, émet la session |
| `POST /auth/logout`, `POST /auth/sso/session` | session ; le cookie SSO est posé ici |
| `GET /auth/sso/authorize` | navigation, cookies SSO : émet un code à usage unique pour un satellite (`302`) |
| `GET /auth/sso/accounts` | cookies SSO : les comptes connectés dans ce navigateur, sans jeton |
| `POST /auth/sso/logout` | session et cookies SSO : déconnecte tous les comptes de ce navigateur |
| `GET`/`PATCH /me`, `PATCH /me/preferences`, `GET /me/groups`, `/me/permissions` | membre actif authentifié (le bloc `profile` exige `profile.read`, `PATCH /me` exige `profile.update`) |
| `POST /authz/check` | authentifié |
| `/members` (photo, bulletin et import CSV compris), `/groups`, `/permissions`, `/applications`, `/mandate` (passation comprise), `/poles`, `/positions`, `/audit-logs`, `/settings`, `/system` | `require_permission(...)` par route |

**`/api/ext/v1/*` — applications satellites** (de serveur à serveur uniquement) :

| Endpoint | Rôle |
|---|---|
| `POST /sso/token` (`authorization_code` / `refresh_token`), `/sso/revoke`, `/sso/introspect` | jetons utilisateur par application : échange du code (PKCE optionnel), rafraîchissement avec rotation, révocation et introspection (toujours 200) |
| `GET /me`, `/me/permissions`, `PATCH /me` | la vue de l'application sur le membre connecté, permissions filtrées par application ; `PATCH` rattache l'id HubSpot (scope `eticmembers.directory.link`) |
| `GET /authz/permissions?member_id=` | permissions d'un membre dans le périmètre de l'application, avec ses seuls identifiants (scope `eticmembers.authz.read`) |
| `GET /directory/members`, `/directory/members/{id}`, `/directory/members/{id}/photo`, `/directory/officers`, `/directory/reference` | annuaire, photo, bureau en cours, listes de référence (scopes `directory.read` / `directory.contact` / `directory.photo`) |
| `GET /mandates/current` | mandat en cours d'ETIC : année, premier et dernier jour (scope `directory.read`) |

## Contrat transverse pour le code des fonctionnalités

```python
from app.auth.deps import get_current_member, require_permission, get_calling_application
from app.core.db import get_db
from app.services import rbac, audit

# membre actif courant (401/403/404 gérés)
current = Depends(get_current_member)
# garder une route (403 + trace authz.denied si la permission manque)
dependencies=[Depends(require_permission("eticmembers.members.manage"))]
# permissions effectives
rbac.effective_permissions(db, member_id) -> set[str]
# tracer une mutation sensible
audit.record(db, actor_member_id=..., action="member.created",
             resource_type="member", resource_id=..., new_value={...}, request=request)
```

Toute nouvelle permission référencée par le code doit être ajoutée à `CORE_PERMISSION_CODES`
(`app/core/constants.py`) **et** au seed. Toutes les erreurs suivent la même enveloppe :
`{"error": {"code", "message", "details?"}}`.

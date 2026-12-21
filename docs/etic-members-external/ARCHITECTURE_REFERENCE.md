# Architecture et choix techniques d'ETIC Members — référence pour une application sœur

> **v1.2.1** — 2026-11-17 · toute `1.2.x` décrit les mêmes conventions
>
> `1.2.1` : le `404` JSON du nginx du frontend distingue deux cas (§10). `api_not_routed`, sur
> `/api` et `/api/…` seulement : défaut de routage du proxy. `not_found`, sur `/health` et
> `/health/` : ancien chemin de santé, qui renvoie à `/api/health`. `1.2.0` prenait `/health`
> dans le premier, dont le diagnostic envoyait chercher une règle de proxy qui ne manquait pas.
>
> `1.2.0` : la sonde de santé passe de `/health` (racine, supprimé) à **`GET /api/health`**,
> seul chemin, sous le préfixe routé vers l'API et hors de la version. Tout ce que l'API sert
> publiquement est sous `/api` : le proxy n'a que deux règles, `/api` (préfixe, sans
> `stripPath`) vers l'API et `/` vers le frontend, et le nginx du frontend répond `404` JSON à
> `/api/…` et `/health` au lieu du repli SPA (§10).
>
> `1.1.2` : limiteur de débit — une requête refusée par un plafond n'est décomptée dans aucun
> autre (une seule IP saturait le global pour tous) ; sur les chemins à secret d'application,
> global et plafond par application sont décomptés après vérification du secret.
>
> `1.1.1` : documentation alignée sur le code, **conventions inchangées**. Précisions : CORS
> global restreint aux origines du SPA d'administration ; limiteur de débit par chemin exact
> (`/api/ext/v1/me*` et `/directory/members/{id}` non plafonnés) ; `record_deduped` vs
> `record_throttled` et déduplication des échecs SSO ; `Cache-Control: no-store` par défaut
> (dérogation des téléchargements de médias) et HSTS en production ; `audit.reset_throttle()`
> dans les tests. Mises à jour intermédiaires déjà intégrées : sessions inter-onglets
> (2026-09-16), PyJWT et CI en deux jobs (2026-10-12).
>
> Depuis `1.1.0` : le SSO est décrit tel qu'il est servi par l'API (`GET
> /api/v1/auth/sso/authorize`, PKCE optionnel), et §7 reflète les en-têtes et le limiteur de
> débit actuels (`Cache-Control: no-store`, `429` + `Retry-After`, IP cliente lue derrière un
> proxy de confiance). Les chemins des deux guides d'intégration sont corrigés.

Ce document décrit **comment ETIC Members est construit**, à destination des agents qui
développent une autre application de la suite ETIC (ex. **ETIC Docs**). Objectif : que la
nouvelle application ait la même tête, les mêmes conventions et les mêmes garanties, sans
avoir à relire le dépôt d'ETIC Members.

Il ne couvre **pas** l'intégration à l'authentification centrale, traitée en détail ailleurs :

- `docs/etic-members-external/AUTHENTICATION.md` — identifiants d'application, SSO utilisateurs, introspection ;
- `docs/etic-members-external/DIRECTORY_API.md` — lecture des données membres (annuaire M2M).

**Règle d'or** : s'inspirer de l'architecture, **ne pas dupliquer le domaine**. Membres,
groupes, permissions, pôles, postes et mandats n'existent qu'ici ; une application satellite
les *consomme* par HTTP, elle ne les réimplémente ni ne les recopie en base.

---

## 1. Stack

| Couche | Choix |
|---|---|
| Backend | Python 3.12, **FastAPI**, **SQLAlchemy 2.x** (`Mapped`/`mapped_column`), **Alembic**, **Pydantic v2** + `pydantic-settings` |
| Base | PostgreSQL 18 (`psycopg` v3) — instance mutualisée **ETIC Data**, externe au compose ; SQLite en mémoire pour les tests |
| Jetons | `PyJWT[crypto]` ≥ 2.10.1 (borne basse = garde de sécurité ; remplace python-jose depuis 2026-10, cf. CVE-2026-85394 sans correctif) |
| Frontend | **React 19 + TypeScript + Vite**, `react-router-dom` v7 (data router), **TanStack Query v5** |
| Outillage front | `vitest`, `oxlint`, `tsc -b`, `openapi-typescript` |
| Outillage back | `pytest` (+ `pytest-xdist`), `ruff` (lint + format, ligne à 100) |
| Déploiement | Docker + Docker Compose sur **Dokploy**, TLS terminé par le Traefik de Dokploy |

Aucune bibliothèque de composants UI, aucun framework CSS : une **feuille de style globale
unique** (`src/index.css`) et des composants maison (`Button`, `Modal`, `FormModal`,
`Badge`, `Pagination`…). Reprendre ce parti pris donne la cohérence visuelle entre les
applications de la suite.

Pas de Redis, pas de broker, pas de Celery : les tâches de fond sont des boucles `asyncio`
dans le cycle de vie de l'application (`lifespan`). Choix assumé pour une association —
voir §7.

---

## 2. Organisation du dépôt

```
etic-docs/
  ARCHITECTURE.md          # contrat d'implémentation (ce que ce document est ici)
  DATABASE.md              # schéma + ERD, tenu à jour avec alembic/versions/
  CAHIER_DES_CHARGES.md    # source de vérité fonctionnelle
  README.md                # dev + déploiement + procédure de restauration
  docker-compose.yml       # api, frontend, backup… (+ postgres de dev ; base de prod externe : ETIC Data)
  .env.example             # TOUTES les variables documentées
  backend/
    app/
      main.py              # app factory : middlewares, handlers, routeurs
      core/                # config.py, db.py, errors.py, logging.py, constants.py
      models/              # SQLAlchemy (base.py : Base, TimestampMixin, uuid_pk, types portables)
      schemas/             # Pydantic, un fichier par feature (+ common.py)
      auth/                # vérification des jetons, dépendances FastAPI
      services/            # TOUTE la logique métier
      api/v1/              # un routeur par feature, agrégés dans __init__.py
    alembic/versions/      # 0001_initial.py, 0002_…  (numérotation lisible)
    tests/                 # pytest, conftest.py fournit app + db + fabriques
    seeds/                 # seed idempotent, minimal
  frontend/                # React/Vite
```

**Séparation par couches, non négociable** :

- `api/v1/*` : routeurs **minces** — déclarer le chemin, la permission, le schéma d'entrée/sortie,
  appeler un service, sérialiser. Aucune règle métier, aucune requête SQL.
- `services/*` : la logique, les invariants, les transactions, l'audit. Testable sans HTTP.
- `schemas/*` : validation et **contrat public** (c'est de là que le front dérive ses types, §6).

Chaque feature a son routeur avec son propre `prefix`/`tags` ; `api/v1/__init__.py` les agrège
dans un unique `api_v1 = APIRouter(prefix="/api/v1")` monté par `main.py`. Les endpoints métier
vivent tous sous `/api/v1`. La sonde de santé, `GET /api/health`, est déclarée hors de ce
préfixe, mais sous `/api` : elle n'a pas à connaître la version de l'API, et rien de public
n'est servi hors de `/api` (§10).

Exemple de routeur (forme canonique à reproduire) :

```python
router = APIRouter(prefix="/poles", tags=["poles"])

@router.post("", response_model=PoleOut, status_code=status.HTTP_201_CREATED)
def create_pole(
    payload: PoleCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.org.manage")),
) -> PoleOut:
    pole = poles_service.create_pole(db, code=payload.code, name=payload.name,
                                     actor_member_id=current.id, request=request)
    return PoleOut.model_validate(pole)
```

---

## 3. Conventions de base de données

- **PK UUID** (`uuid4`), `TIMESTAMP WITH TIME ZONE` partout, `created_at`/`updated_at` via
  `TimestampMixin`, JSONB pour les payloads libres, `INET` pour les adresses IP.
- **Types portables** (`models/base.py`) : `JSONBType`, `INETType`, `uuid_pk()` déclinent
  Postgres/SQLite avec `with_variant`. C'est ce qui permet de faire tourner toute la suite de
  tests sur **SQLite en mémoire** sans conteneur — reprendre ce fichier tel quel.
- Codes métier en `snake_case`, **immuables après création**.
- Tout est en **UTC**, ISO-8601 en sortie.
- Migrations Alembic numérotées et lisibles (`0007_drop_member_pending_status.py`) ; une
  migration par changement, `DATABASE.md` mis à jour dans le même commit.
- Les listes contrôlées sont des `CHECK` + validation Pydantic, pas des `ENUM` Postgres
  (une valeur ajoutée ne doit pas exiger un `ALTER TYPE`).
- Les valeurs de configuration modifiables par un administrateur vivent dans une table
  `app_settings` (PK = clé texte) qui **surcharge** les défauts du `.env` ; une clé absente
  signifie « prendre le défaut ».

---

## 4. Enveloppe d'erreur et gestion des erreurs

Une seule forme de réponse d'erreur, sur toute l'API :

```json
{ "error": { "code": "forbidden", "message": "Permission insuffisante.",
             "details": { "required_permission": "eticdocs.documents.manage" } } }
```

- Le code métier lève `AppError(code, message, http_status, details)` — helpers
  `unauthenticated()`, `forbidden()`, `not_found()`, `conflict()` dans `core/errors.py`.
- `register_exception_handlers(app)` installe quatre handlers : `AppError`,
  `RequestValidationError` (erreurs Pydantic **assainies** : on garde `loc`/`type`/`msg`, on
  jette les valeurs saisies), `HTTPException`, et un filet `Exception` qui journalise la trace
  côté serveur et renvoie un `internal_error` nu.
- Codes HTTP : 400 requête malformée · 401 non authentifié · 403 permission insuffisante ·
  404 introuvable · 409 conflit d'unicité/cohérence · 413 corps trop volumineux ·
  422 validation · 429 rate limit · 500 interne.
- **Jamais** de trace, de secret, de jeton ni d'interne SQL dans une réponse.
- L'enveloppe est déclarée **dans l'OpenAPI** (paramètre `responses=` à l'inclusion des
  routeurs) : le front y branche sa logique sur `error.code`, donc un code renommé doit casser
  la compilation du front, pas le runtime.
- Les messages utilisateurs sont en **français** ; les `code` sont des chaînes machine stables
  en anglais (`draft_conflict`, `invalid_grant`…).

Pagination : une enveloppe unique `Paginated[T] = { items, total, limit, offset }`
(`schemas/common.py`), offset/limit, tri par liste blanche de colonnes.

---

## 5. Authentification et droits, vus d'une application satellite

ETIC Members est la brique centrale : **une application satellite n'implémente ni login, ni
mots de passe, ni RBAC**. Rappel du modèle (détail complet dans les deux docs cités en tête) :

- L'application s'authentifie sur chaque appel serveur-à-serveur par deux en-têtes
  (`X-Application-Code` / `X-Application-Secret`) ; ce secret ne doit **jamais** atteindre un
  navigateur. Aucune origine satellite n'est autorisée en CORS ; seules les origines du SPA
  d'administration le sont, sur toute l'API. N'ajoutez jamais l'origine d'un satellite.
- L'utilisateur s'authentifie par le **SSO** : redirection du navigateur vers
  `GET https://auth…/api/v1/auth/sso/authorize` (un endpoint de l'API, pas une page de
  l'admin ; `state` obligatoire, PKCE S256 optionnel) → code à usage unique (TTL 60 s) →
  `POST /api/ext/v1/sso/token` → jeton d'accès (JWT 1 h, sans e-mail ni nom dans ses claims)
  + jeton de rafraîchissement (30 j, rotation à chaque usage), révoqué par `POST
  /api/ext/v1/sso/revoke` à la déconnexion.
- La **révocation passe par l'introspection** (`POST /api/ext/v1/sso/introspect`), pas par
  l'expiration : introspecter à chaque requête, cache court (30–60 s) toléré.
- L'identité renvoyée porte un **libellé prêt à afficher**, `display_name` (personne :
  « Prénom Nom » ; compte fonctionnel : son rôle ; sinon l'e-mail). L'afficher tel quel :
  recomposer un nom depuis `first_name`/`last_name` donne une chaîne vide sur un compte
  fonctionnel.

Ce qu'il faut **reproduire** côté satellite :

1. **Les permissions sont préfixées par le code de l'application** : `eticdocs.documents.read`,
   `eticdocs.documents.manage`… Elles sont créées et attribuées **depuis l'admin ETIC Members**
   (page Permissions / Groupes), jamais stockées dans la base du satellite. Le préfixe est
   validé à la création contre les applications déclarées.
2. **Une dépendance de garde unique**, l'équivalent local de
   `Depends(require_permission("eticdocs.documents.manage"))`, qui lit les permissions issues
   de l'introspection et renvoie un 403 dans l'enveloppe standard avec
   `details.required_permission`. Aucune route protégée « à la main » dans un handler.
3. **Le serveur fait autorité, toujours.** Les gardes côté interface (masquer un bouton,
   afficher « vous n'avez pas la permission ») sont purement cosmétiques.
4. **Pas de bypass codé en dur** du type `current.id == resource.owner_id` : l'accès à ses
   propres ressources est une permission explicite (ici `eticmembers.profile.*`), donc
   révocable et auditable.
5. **Jamais de recopie de la base membres.** Pas de `DATABASE_URL` vers Postgres d'ETIC
   Members : uniquement l'API externe. Un cache local court est acceptable, une table miroir
   ne l'est pas.

Anti-élévation de privilèges : côté ETIC Members, toute mutation d'une arête RBAC passe par
trois invariants centralisés (différence symétrique sur les groupes critiques, interdiction de
l'auto-élévation, appartenance **effective** et non directe). Un satellite qui gère ses propres
objets protégés doit s'en inspirer : garder la *transition* (avant → après), pas seulement
l'état final.

---

## 6. Frontend

- **Data router** `createBrowserRouter` (et non `<BrowserRouter>`) : requis par `useBlocker`,
  qui retient une navigation quittant un formulaire modifié.
- Arborescence de routes : `Root` (providers) → routes publiques (`/login`, `/auth/callback`)
  → `ProtectedRoute` → `Layout` → `PageBoundary` (ErrorBoundary remontée à chaque
  changement de route : une page qui plante garde la navigation) → les pages.
- **TanStack Query** pour tout le serveur-state (`retry: 1`, `refetchOnWindowFocus: false`),
  un hook par ressource (`useMembers`, `usePoles`…) au-dessus d'un module `api/*.ts`.
- Un **client HTTP unique** (`api/client.ts`), configuré sur `creerClientHttp` de
  `@etic-insa/auth` : ajoute le `Bearer`, parse l'enveloppe d'erreur et lève une
  `ErreurApi { status, code, message, details }`, émet un événement global sur 401.
  Les médias authentifiés passent par `api.lireBlob` + object URL (un `<img src>` ne peut pas
  porter d'en-tête `Authorization`).
- **Types dérivés de l'OpenAPI** : `npm run gen:api` interroge `create_app().openapi()` *sans
  démarrer de serveur* et produit `src/types/openapi.gen.ts`, **commité** ; `src/types/api.ts`
  n'est qu'une façade qui ré-exporte ces schémas sous des noms métier. La CI régénère et exige
  `git diff --exit-code`, puis `tsc -b`. C'est ce qui transforme un champ Pydantic renommé en
  erreur de compilation au lieu d'un `undefined` au runtime. **À reprendre en priorité.**
- **AuthContext** expose `me`, `hasPermission(code)` (le wildcard `*` du superadministrateur
  est géré ici), `isSuperadmin`, `loginWithToken`, `logout`. `RequirePermission anyOf={[…]}`
  garde une page, `PermissionGate` un fragment.
- **Session partagée entre onglets** (`tokenStorage`) : `sessionStorage` par défaut,
  `localStorage` si « Rester connecté », plus un handshake inter-onglets qui évite un flash de
  l'écran de login. À l'expiration, la page **reste montée** et un dialogue propose de se
  reconnecter **dans le même onglet** (`/login?next=<page>`, retour sur la page après le login
  Google ; `next` n'accepte qu'un chemin interne) ou, pour garder une saisie non enregistrée,
  dans un nouvel onglet dont la session reprend d'elle-même dans celui-ci. Plusieurs comptes
  peuvent être connectés : un actif, commun aux onglets, les autres en attente dans le menu du
  compte.
- Configuration à l'exécution : `window.__ENV__` écrit par l'entrypoint nginx au démarrage du
  conteneur, avec repli sur les `VITE_*` de build. La **même image** sert dev/staging/prod.

---

## 7. Transverse : ce que le socle fournit à chaque feature

- `db: Session = Depends(get_db)` — session par requête, commit en fin de requête.
- `current: Member = Depends(get_current_member)` / `Depends(require_permission(code))`.
- **Audit** (`services/audit.py`) : `audit.record(db, actor_member_id=…, action="document.created",
  resource_type="document", resource_id=…, old_value=…, new_value=…, request=request)`.
  Append-only, valeurs **rédigées** (secrets/jetons masqués), IP et user-agent capturés,
  `flush` sans commit pour rejoindre la transaction de l'appelant. Toute mutation sensible
  suit la séquence : **(1) contrôle de permission → (2) travail en transaction → (3) `audit.record`**.
  Deux variantes pour les traces qu'un client répète de lui-même :
  `audit.record_deduped` (fenêtre de 30 min par défaut) relit `logs` et n'écrit pas si le même
  acteur a déjà produit la même trace (même action, même ressource, même valeur) dans la
  fenêtre — refus d'autorisation (`authz.denied`), consultations de bulletins et de fichiers
  stockés, introspections en échec, et échecs d'échange et de rafraîchissement SSO sur 2 min,
  **y compris quand l'échec révoque la chaîne de rafraîchissement** ; `audit.record_throttled`
  (fenêtre de 24 h par défaut) ne lit rien : clé exacte, horodatage en mémoire **par
  processus** (perdu au redémarrage : au pire une trace de plus, jamais une de moins), pour les
  chemins satellites chauds — `directory.read`, `sso.token_refreshed`,
  `application.previous_secret_used` (fenêtre de 1 h). Tout le reste (mutations ordinaires,
  rejeu détecté, révocation) passe par `audit.record`, une trace par événement.
- **Incidents techniques** : table `server_events` distincte du journal d'actions, écrite sur
  **sa propre transaction** pour survivre au rollback de la requête. Alimentée par le handler
  d'exception non gérée et par les tâches de fond.
- **Middlewares** (`main.py`, du plus interne au plus externe) : limite de taille du corps
  (413, plafond relu dans `app_settings`), rate limiting en mémoire à fenêtre glissante sur une
  liste de chemins non authentifiés ou protégés par le seul secret d'application (**plafonds
  par IP *et* global par endpoint**, plus **par application** sur les chemins à secret ;
  réponse `429` dans l'enveloppe standard, `code: rate_limited`,
  `details.retry_after_seconds` et en-tête `Retry-After`). Une requête n'est décomptée que si
  elle passe tous les plafonds lus au même moment : refusée par son IP, elle ne remplit pas le
  global (sinon une seule IP coupe le chemin pour tous). Sur les chemins à secret, le
  middleware n'applique que le plafond par IP ; global et plafond par application sont
  décomptés par la dépendance d'authentification, **une fois le secret vérifié** — un botnet
  sans secret ne peut plus faire refuser les satellites, et le secret (256 bits, SHA-256 +
  SELECT indexé) rend une requête aux identifiants faux bon marché. La règle est
  cherchée par **chemin exact** : un chemin paramétré (`/api/ext/v1/directory/members/{id}`) ou
  absent de la liste (`/api/ext/v1/me`, `/api/ext/v1/me/permissions`) n'est pas plafonné.
  Puis CORS **global**, restreint aux origines du SPA d'administration (`ALLOWED_ORIGINS`), et
  en-têtes de sécurité (`nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
  CSP `default-src 'none'` pour une API, **`Cache-Control: no-store` par défaut sur toute
  réponse** — RFC 6749 §5.1, posé globalement (`setdefault`) pour qu'aucune route à jetons ne
  puisse l'oublier ; seuls les téléchargements de photo et de bulletin de l'admin dérogent, en
  `private, no-cache` revalidé par `ETag` — et, en production, `Strict-Transport-Security:
  max-age=31536000`).
- **IP cliente derrière le proxy** : le limiteur ne parse pas `X-Forwarded-For` lui-même ; c'est
  uvicorn (`--proxy-headers --forwarded-allow-ips $FORWARDED_ALLOW_IPS`) qui réécrit l'IP
  cliente, et seulement quand la connexion vient d'un proxy déclaré de confiance. Un client
  direct qui forge l'en-tête n'obtient pas de clé à lui ; le plafond global reste le filet. Sans
  `FORWARDED_ALLOW_IPS` (sous-réseau de Traefik), toutes les requêtes semblent venir du proxy.
- **Garde de démarrage** (`check_startup_configuration`) : un secret vide ou resté au
  placeholder du dépôt fait **échouer le démarrage**. Une API qui répond « healthy » avec des
  sessions forgeables est le pire mode de panne. Même logique pour l'URL publique de l'API
  (`API_PUBLIC_URL`, obligatoire en production : derrière le proxy, uvicorn ne voit que l'hôte
  interne) et pour l'invariant **SPA et API same-site** (même domaine enregistrable, sinon le
  cookie SSO devient un cookie tiers — averti au démarrage).
- `/docs`, `/redoc`, `/openapi.json` sont **désactivés en production**.
- Tâches de fond : `asyncio.create_task` dans le `lifespan`, avec `asyncio.to_thread` autour du
  SQLAlchemy synchrone (sinon la boucle d'événements — donc toutes les requêtes — bloque), et
  une boucle qui **survit à ses propres erreurs** (une exception qui remonte tuerait la tâche
  jusqu'au prochain redémarrage).

---

## 8. Fichiers et médias (directement pertinent pour ETIC Docs)

ETIC Members stocke photos et bulletins d'adhésion sur le disque (`MEDIA_ROOT`), pas en base.
Les règles à reprendre :

- **Stockage privé par défaut** : jamais sous un montage statique public ; l'accès passe
  uniquement par des endpoints authentifiés qui streament le contenu.
- **Le contenu fait foi** : sniffing des magic bytes, le `Content-Type` déclaré par le client
  n'est utilisé que pour un rejet précoce. Les formats dangereux (SVG, HTML) sont refusés même
  déguisés.
- **Publication différée** : l'upload est écrit dans un fichier temporaire voisin, `fsync`, et
  le `os.replace` final est différé au hook `after_commit` de la session. Tant que la
  transaction n'est pas committée, le stock est strictement inchangé — sans cela, un échec SQL
  après écriture détruit l'ancien fichier *sans orphelin, sans entrée d'audit, sans anomalie
  détectable*.
- **Streaming par blocs** (64 Kio) avec plafond vérifié **incrémentalement** : ni le fichier ni
  sa taille ne sont matérialisés en RAM.
- **Sentinelle de volume** (`.media-root`) : rien n'est écrit dans une arborescence média
  dépourvue de son marqueur — un volume non monté doit se voir au déploiement, pas au premier
  upload. Le reaper d'orphelins **refuse d'agir** (code de sortie dédié) plutôt que de
  supprimer sur la foi d'une arborescence suspecte.
- **Écritures toujours journalisées** ; lectures journalisées seulement pour les documents
  nominatifs sensibles, et dédupliquées. Ne pas prétendre que le journal est une trace
  exhaustive des accès.

---

## 9. Tests et CI

Backend :
- `pytest`, `asyncio_mode = "auto"`, `TestClient` FastAPI, **SQLite en mémoire** +
  `AUTH_MODE=mock` — aucun Postgres nécessaire, suite complète en quelques secondes.
- `conftest.py` configure l'environnement **avant** d'importer l'application (le singleton de
  settings est capturé à l'import), construit l'app **une fois par session** (compiler les
  schémas Pydantic de chaque route coûte un tiers du temps de suite), vide les tables entre
  chaque test, et purge les états globaux (cache de settings, compteurs du rate limiter,
  horodatages des traces plafonnées via `audit.reset_throttle()`).
- Des **fabriques** en fixtures (`make_member`, `make_pole`, `make_position`, `make_app`,
  `grant_permission`, `auth_headers`) : un test lisible ne construit pas ses lignes à la main.
- Les tests visent la **couche service et l'API**, pas les détails d'implémentation.

Frontend : `vitest` (happy-dom) sur les utilitaires et hooks, `oxlint`, `tsc -b`.

CI (GitHub Actions), deux jobs — un par écosystème, pour n'installer les dépendances qu'une
fois — dont chaque contrôle **bloque** (et s'exécute même si un précédent a échoué) :
1. **backend** : `ruff check` + `ruff format --check` + `pytest` + **`pip-audit`** sur
   `backend/uv.lock` exporté (le lock que l'image installe, hashes compris) ;
2. **frontend** : `oxlint` + **contrat d'API** (régénération de `openapi.gen.ts` +
   `git diff --exit-code`) + `tsc -b` + `vitest` + `vite build` + `npm audit --omit=dev
   --audit-level=high`.

Un scan qu'on peut ignorer n'est pas un scan : toute exception est documentée en commentaire
avec sa justification d'atteignabilité (aucune à ce jour). `scripts/verifier.sh` rejoue les
deux jobs en local.

Dependabot est branché sur les deux écosystèmes.

---

## 10. Déploiement et exploitation

- `docker-compose.yml` : `api`, `frontend` (nginx), plus les services de sauvegarde
  (`postgres` n'existe qu'en profil `dev`). La base de production vit sur l'instance
  PostgreSQL mutualisée **ETIC Data** (`etic-data-cb7s2d`), sans port publié, avec des
  rôles séparés : migrations (owner), runtime (app, DML seul), sauvegardes (lecture seule).
  TLS et routage assurés par le **Traefik de Dokploy** sur un réseau externe : la
  stack n'embarque pas son propre reverse proxy.
- **Routage : deux règles, ni plus ni moins**, valables pour tout proxy. `/api` (préfixe,
  **sans** `stripPath` : l'API attend `/api/v1/…` en entier) vers le service API ; `/` (tout le
  reste) vers le frontend. Tout ce que l'API sert publiquement est sous `/api`, sonde de santé
  comprise. Un hôte dédié à l'API (`Path: /`, comme `auth.etic-insa.com`) satisfait aussi la
  première règle. Le nginx du frontend répond **`404` JSON** (enveloppe d'erreur habituelle)
  à `/api`, `/api/…` et `/health`, jamais son repli SPA : une requête d'API mal routée échoue
  visiblement au lieu de recevoir l'interface en `200` HTML. `api_not_routed` sur `/api` et
  `/api/…` seulement (pas `/apiculture`) : la règle `/api` du proxy manque. `not_found` sur
  `/health(/)`, ancien chemin : le routage est sain, la santé est sur `/api/health`.
- **Supervision** : `GET https://<hôte de l'API>/api/health`, mot-clé `"database":"ok"`. Corps
  compact `{"status":"ok","database":"ok"}` ; `200` même base injoignable
  (`"database":"error"`), d'où le mot-clé plutôt que le seul code HTTP. Le `HEALTHCHECK` du
  `Dockerfile` et la CI lisent le même chemin. Contrôle de fin de déploiement : ce `curl` doit
  renvoyer du JSON, pas du HTML.
- Migrations Alembic et **seed idempotent** joués au démarrage du conteneur. Le seed est
  délibérément **minimal** : uniquement ce sans quoi l'application ne fonctionne pas
  (permissions cœur, groupe superadministrateur, admin de bootstrap). Les upserts sont
  *create-only* — un redéploiement n'écrase jamais ce qu'un administrateur a modifié.
- Les objets « cœur » (permissions codées en dur dans les gardes de routes) portent
  `is_system` et sont **indestructibles par l'API**, superadministrateur compris : supprimer
  l'un d'eux mettrait en 403 tous les endpoints qu'il protège.
- Sauvegardes : le service backup dumpe **toute l'instance ETIC Data** (une base par
  application + les rôles), chaque artefact vérifié (`pg_restore --list`) **avant**
  conservation et avant tout élagage — la fraîcheur n'est pas la validité, un dump tronqué
  qui respecte la rétention détruit un vrai dump. Un run par base : l'échec d'une base ne
  masque jamais le succès d'une autre, et l'interface expose la fraîcheur par base plus un
  agrégat au vert seulement si tout est à jour. Tout échec, planifié comme forcé, écrit une
  trace et un événement serveur critique. La procédure de restauration est **rejouée par un
  test**.

---

## 11. Reprendre / ne pas reprendre

**À reprendre tel quel** — c'est ce qui fait la cohérence de la suite :

- la séparation routeur mince / service / schéma ;
- `core/errors.py` (enveloppe + handlers) et `schemas/common.py` (`Paginated`, `OkResponse`) ;
- `models/base.py` (types portables, `TimestampMixin`, `uuid_pk`) et la stratégie de test
  SQLite en mémoire ;
- la génération des types front depuis l'OpenAPI + le job CI de contrat ;
- le client HTTP unique (`creerClientHttp`, `ErreurApi` de `@etic-insa/auth`), `AuthContext` / `hasPermission` / `RequirePermission` ;
- la trilogie permission → transaction → audit, et `server_events` séparé du journal d'actions ;
- les middlewares de sécurité, la garde de démarrage sur les secrets, la désactivation de
  `/docs` en production ;
- la discipline documentaire : `ARCHITECTURE.md` comme contrat, `DATABASE.md` synchronisé avec
  les migrations, `.env.example` exhaustif, et des commentaires qui expliquent **pourquoi**
  (surtout devant un contournement ou un compromis assumé).

**À ne pas reprendre** :

- le modèle de données membres/groupes/permissions/mandats — il reste ici, on l'interroge ;
- toute forme de login local, de mot de passe ou de vérification de jeton Google ;
- le stockage d'un secret d'application côté navigateur ;
- l'ajout de CORS sur une surface serveur-à-serveur.


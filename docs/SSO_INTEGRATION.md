# Intégrer une application satellite à ETIC Members (SSO + API)

ETIC Members est la brique centrale d'authentification, d'identité et de droits du SI
d'ETIC. Une application interne (« satellite ») n'implémente **ni login, ni mots de passe,
ni RBAC** : elle délègue tout à ETIC Members et récupère, pour chaque utilisateur
connecté, son identité, ses mandats et ses permissions.

Ce guide s'adresse au développeur d'un satellite. Vue d'ensemble côté ETIC Members :
`ARCHITECTURE.md` §13.

## 1. Vue d'ensemble du flux

```
Navigateur                        ETIC Members                        Satellite (backend)
   │ 1. visite le satellite, pas de session
   │◄─ redirect ────────────────────────────────────────────────────────┤
   │ 2. GET https://admin.etic-insa.com/authorize?app=cave&redirect_uri=…&state=…
   ├──────────────────────────────►│ (login Google si pas de session ETIC Members)
   │ 3. 302 → https://cave…/auth/callback?code=<usage unique, 60 s>&state=…
   ├────────────────────────────────────────────────────────────────────►│
   │                               │◄─ 4. POST /api/ext/v1/sso/token ────┤
   │                               │   (code + identifiants d'app)       │
   │                               ├─── jeton d'app + profil ───────────►│
   │ 5. le satellite ouvre SA session (cookie/JWT à lui) ou stocke le jeton
   │                               │◄─ 6. POST /api/ext/v1/sso/introspect┤ (à chaque requête,
   │                               ├─── identité + permissions ─────────►│  cache 30-60 s max)
```

Points clés :

- Le navigateur ne parle jamais à l'API externe ; les étapes 4 et 6 sont
  **serveur-à-serveur** (le secret d'application ne doit jamais atteindre un navigateur).
- Le satellite ne parle jamais à Google : la session Google est gérée par ETIC Members.
- La **révocation** passe par l'introspection : un membre désactivé (ou une app révoquée)
  est coupé au prochain introspect, même si son jeton n'a pas expiré. C'est pourquoi il
  faut introspecter à chaque requête (cache court toléré) plutôt que vérifier `exp`.

## 2. Enregistrer l'application

Dans l'admin ETIC Members (page **Applications**, permission `eticmembers.access.manage`) :

1. **Déclarer l'application** : `code` (stable, snake_case — il préfixe toutes les
   permissions de l'app, ex. `cave`), nom, description.
2. Noter le **secret** affiché à la création : il n'est montré qu'une seule fois (seul son
   hash est stocké). En cas de perte : « rotate secret ».
3. Cocher **SSO activé** et renseigner les **URLs de retour** (une par ligne). La
   comparaison est **exacte** — `https://cave.etic-insa.com/auth/callback` n'autorise ni
   `…/auth/callback/` ni `…/auth/callback?x=1`. https obligatoire (hors `localhost` pour
   le dev), ni query ni fragment.
4. **Déclarer les permissions** de l'app (page Permissions) : codes préfixés par le code
   de l'app (ex. `cave.stock.read`, `cave.stock.manage`), puis les rattacher à des groupes.
5. Optionnel — **scopes hors préfixe** : rattacher une permission d'un autre préfixe à
   l'application (onglet permissions de l'app) pour qu'elle la *voie* à l'introspection.
   Ex. rattacher `eticmembers.members.read` si le satellite doit savoir si son utilisateur
   détient ce droit. Sans rattachement explicite, une app ne voit **que** ses propres
   codes ; les codes des autres apps ne sont jamais exposés.

Configuration côté satellite (variables d'environnement, jamais en dur ni côté client) :

```
ETIC_MEMBERS_API=https://auth.etic-insa.com
ETIC_MEMBERS_AUTHORIZE_URL=https://admin.etic-insa.com/authorize
ETIC_APP_CODE=cave
ETIC_APP_SECRET=<secret affiché à la création>
```

## 3. Le flux, pas à pas

### 3.1 Rediriger vers ETIC Members

Quand l'utilisateur n'a pas de session satellite, générer un `state` aléatoire (anti-CSRF,
à stocker en session/cookie le temps de l'aller-retour) et rediriger :

```
https://admin.etic-insa.com/authorize
    ?app=cave
    &redirect_uri=https://cave.etic-insa.com/auth/callback
    &state=<aléatoire>
```

ETIC Members authentifie l'utilisateur (Google) si nécessaire, puis redirige vers
`redirect_uri` avec `code` et `state`.

> Si des informations obligatoires du profil du membre ne sont pas renseignées (nom,
> prénom, téléphone, date de naissance — ou rôle pour un compte fonctionnel), ETIC Members
> affiche d'abord une fenêtre de complétion de profil : la redirection vers le satellite
> n'a lieu qu'après « Sauvegarder » ou « Ignorer ». Rien à faire côté satellite — le flux
> reste identique, seulement différé.

### 3.2 Échanger le code (backend satellite)

Vérifier d'abord que le `state` reçu correspond à celui émis. Puis, **dans les 60
secondes** :

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/token \
  -H "X-Application-Code: cave" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"code": "<code reçu>", "redirect_uri": "https://cave.etic-insa.com/auth/callback"}'
```

Réponse `200` :

```json
{
  "access_token": "<JWT, aud=cave, ~1 h>",
  "token_type": "Bearer",
  "expires_in": 3600,
  "member": { "id": "…", "email": "…", "first_name": "…", "last_name": "…" }
}
```

Le code est à **usage unique** : rejouer le même code (même après un échec) répond
`400 invalid_grant`. Erreurs possibles : `401` (identifiants d'app), `403` (app révoquée ou
membre désactivé), `400 invalid_grant` (code inconnu/expiré/déjà utilisé, `redirect_uri`
différente, code d'une autre app — volontairement indistincts).

Ouvrir ensuite la session **du satellite** (cookie de session, etc.) en y associant le
`access_token`.

### 3.3 Valider le jeton à chaque requête (introspection)

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/introspect \
  -H "X-Application-Code: cave" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"token": "<access_token>"}'
```

Réponse — toujours `200` :

```json
{
  "active": true,
  "member_id": "…",
  "email": "…",
  "first_name": "…",
  "last_name": "…",
  "status": "active",
  "permissions": ["cave.stock.read", "cave.stock.manage"],
  "is_superadmin": false,
  "exp": 1760000000,
  "app_code": "cave"
}
```

ou `{"active": false}` — sans autre détail, quelle que soit la cause (jeton expiré/forgé,
jeton d'une autre app, membre désactivé…). Dans ce cas : détruire la session satellite et
repasser par `/authorize` (silencieux si la session ETIC Members/Google est encore ouverte).

**Cache** : 30 à 60 secondes maximum, jamais au-delà de `exp`. Ce cache borne le délai de
révocation.

**Autorisations** : décidées à partir de `permissions` (codes plats, ex.
`data["permissions"] contient "cave.stock.manage"`). `is_superadmin` signale un
superadministrateur ETIC Members — ses permissions sont déjà développées dans la liste, le
wildcard `*` n'apparaît jamais. Prévoir le cas `permissions: []` : tout membre actif peut
se connecter, l'identité ne confère aucun droit.

### 3.4 Profil enrichi (mandats, pôles, groupes)

```
GET /api/ext/v1/me              en-têtes : X-Application-Code, X-Application-Secret,
GET /api/ext/v1/me/permissions              Authorization: Bearer <access_token>
```

`/me` renvoie le profil réduit, les groupes effectifs, `current_mandate` (année, poste,
catégorie, pôle) ou `null`, l'historique `mandates`, et les permissions filtrées — la même
liste que l'introspection.

### 3.5 Exemple de middleware (FastAPI)

```python
import time

import httpx
from fastapi import HTTPException, Request

INTROSPECT_URL = f"{ETIC_MEMBERS_API}/api/ext/v1/sso/introspect"
_HEADERS = {"X-Application-Code": ETIC_APP_CODE, "X-Application-Secret": ETIC_APP_SECRET}
_cache: dict[str, tuple[float, dict]] = {}  # token -> (fetched_at, data)
CACHE_TTL = 30.0


async def current_user(request: Request) -> dict:
    token = request.session.get("etic_token")  # posé au callback (3.2)
    if not token:
        raise HTTPException(401)
    cached = _cache.get(token)
    if cached and time.monotonic() - cached[0] < CACHE_TTL:
        data = cached[1]
    else:
        async with httpx.AsyncClient() as http:
            resp = await http.post(INTROSPECT_URL, json={"token": token}, headers=_HEADERS)
        data = resp.json()
        _cache[token] = (time.monotonic(), data)
    if not data.get("active"):
        request.session.clear()
        raise HTTPException(401)  # le frontend renvoie vers /authorize
    return data  # data["member_id"], data["email"], data["permissions"], …


def require(permission: str):
    async def dep(user: dict = Depends(current_user)) -> dict:
        if permission not in user["permissions"]:
            raise HTTPException(403)
        return user

    return dep
```

## 4. Consignes de sécurité

- **Secret d'application** : uniquement côté serveur, jamais dans un bundle frontend, un
  dépôt git ou un log. Rotation via l'admin en cas de doute.
- **Jetons** : ne jamais les journaliser ; ne jamais les passer en query string (l'API les
  refuse). Transport TLS uniquement.
- **`state`** : obligatoire, aléatoire, vérifié au callback — c'est l'anti-CSRF du flux.
- **`redirect_uri`** : la valeur envoyée à `/authorize` et celle envoyée à `/sso/token`
  doivent être identiques octet pour octet.
- Ne pas appeler `/api/ext/v1` depuis un navigateur : pas de CORS prévu, et c'est le
  symptôme d'un secret exposé.
- Côté infra, un rate limit (nginx/Traefik `limit_req`) sur
  `/api/v1/auth/sso/authorize` et `/api/ext/v1/sso/token` est recommandé.

## 5. Récapitulatif des erreurs

| Situation | Réponse | Réaction du satellite |
|---|---|---|
| Identifiants d'app absents/faux | `401` | vérifier la config, alerter |
| App révoquée (`is_active=false`) | `403` | contacter l'admin ETIC Members |
| Code expiré / rejoué / d'une autre app / `redirect_uri` différente | `400 invalid_grant` | relancer `/authorize` |
| Membre désactivé à l'échange | `403` | afficher « compte désactivé » |
| Jeton invalide/expiré/révoqué à l'introspection | `200 {"active": false}` | purger la session, relancer `/authorize` |

Chaque émission de code, chaque jeton délivré et chaque échec (échange comme
introspection) est journalisé dans l'audit d'ETIC Members avec l'application concernée.

## 6. Annuaire (`/api/ext/v1/directory/*`)

L'annuaire permet à une application (n8n, génération de documents légaux, scripts…) de
récupérer des ensembles précis de données membres **sans utilisateur connecté** : seuls
les identifiants d'application sont requis (`X-Application-Code` / `X-Application-Secret`).
Le SSO n'a pas besoin d'être activé sur l'app.

### 6.1 Scopes et champs

L'accès est découpé en deux **scopes**, à rattacher à l'application depuis l'admin
(onglet permissions de l'app ; ce rattachement exige `eticmembers.access.manage` **et**
`eticmembers.critical.manage`) :

| Scope | Champs ouverts |
|---|---|
| `eticmembers.directory.read` | `id`, `first_name`, `last_name`, `display_name`, `gender`, `status`, `account_type`, `role`, `position`, `pole`, `mandate_year`, `slack_id`, `hubspot_id` |
| `eticmembers.directory.contact` | `email`, `phone` |

Le paramètre `fields=` (CSV) choisit les champs retournés. Sans `fields`, seuls les champs
de `directory.read` sont servis — même si l'app détient le scope contact : l'e-mail et le
téléphone ne sont renvoyés que demandés explicitement. Un champ inconnu → `422` ; un champ
hors scope → `403` explicite (jamais d'omission silencieuse). Dans la réponse, une clé
absente signifie « non demandé » ; un champ demandé mais vide est un `null` explicite.

### 6.2 Endpoints

| Method & path | Rôle |
|---|---|
| `GET /directory/officers` | président / secrétaire général / trésorier de l'année courante (siège vacant = `null`) |
| `GET /directory/members` | liste paginée filtrable (`Paginated`: `items`, `total`, `limit`, `offset`) |
| `GET /directory/members/{id}` | un membre précis (ex. `member_id` issu de l'introspection) |
| `GET /directory/reference` | référentiels filtrables : pôles, postes, catégories, statuts |

Filtres de `/directory/members` : `status` (défaut `active` ; `alumni`, `disabled`, `all`),
`account_type`, `pole`, `position_category`, `position_code`, `group` (appartenance
effective), `mandate_year` (défaut `current` — année contexte des filtres de poste et des
champs `position`/`pole`/`mandate_year`), `slack_id`/`hubspot_id` (lookup inverse),
`search` (la recherche ne couvre l'email qu'avec le scope contact), `sort_by`/`sort_dir`,
`limit` (≤ 200)/`offset`.

### 6.3 Exemples

Les dirigeants actuels pour un document légal (scope `directory.read`) :

```bash
curl -H "X-Application-Code: legaldocs" -H "X-Application-Secret: $SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/officers?fields=first_name,last_name,gender,position"
```

Les responsables commerciaux actuels pour n8n (scope `directory.read`) :

```bash
curl -H "X-Application-Code: n8n" -H "X-Application-Secret: $SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/members?position_code=responsable_commercial&fields=first_name,last_name,slack_id,hubspot_id"
```

Retrouver un membre depuis son identifiant Slack (lookup inverse ; le champ `email`
demandé ici requiert en plus le scope `directory.contact`) :

```bash
curl -H "X-Application-Code: n8n" -H "X-Application-Secret: $SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/members?slack_id=U0XXXX&fields=first_name,last_name,email"
```

Les codes de postes/pôles filtrables se découvrent via `GET /directory/reference`.

### 6.4 Erreurs et bonnes pratiques

| Situation | Réponse |
|---|---|
| Identifiants d'app absents/faux | `401` |
| App révoquée, scope manquant, champ ou filtre hors scope | `403` (le détail liste la permission requise) |
| Champ inconnu, filtre invalide (`status`, `mandate_year`, tri…) | `422` |
| Trop de requêtes | `429` + `Retry-After` |

Les endpoints sont en lecture seule et **rate-limités** : paginez avec `limit`/`offset`
plutôt que de multiplier les appels, et mettez en cache côté satellite ce qui change
rarement (officiers, référentiels). Les lectures sont journalisées dans l'audit d'ETIC
Members (une trace par application, endpoint et jeu de champs).

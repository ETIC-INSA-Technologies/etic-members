# Authentifier une application satellite et ses utilisateurs

> **Version du document** 1.0 · **Révision** 2026-09-05 · **Se réfère à** l'API externe ETIC Members **v1** (`/api/ext/v1`), déploiement de référence `auth.etic-insa.com`.
> Historique et règle de versionnage : §7 en fin de document.

ETIC Members est la brique centrale d'authentification, d'identité et de droits du SI
d'ETIC. Une application interne (« satellite ») n'implémente **ni login, ni mots de passe,
ni RBAC** : elle délègue tout à ETIC Members et récupère, pour chaque utilisateur connecté,
son identité, ses mandats et ses permissions.

Ce document couvre **l'authentification** : comment une application prouve son identité
(identifiants d'application) et comment elle authentifie un utilisateur humain (SSO). Pour
**lire des données membres sans utilisateur connecté** (annuaire machine-à-machine), voir
`docs/EXTERNAL_DIRECTORY_API.md`. Vue d'ensemble côté ETIC Members : `ARCHITECTURE.md` §13.

---

## 0. À lire en premier (résumé pour intégrateur / agent)

- **Ce n'est PAS un accès base de données.** Un satellite n'ouvre **jamais** de connexion
  SQL vers PostgreSQL et ne reçoit **jamais** de chaîne de connexion. Toute interaction
  passe par une **API REST HTTP**, `https://auth.etic-insa.com/api/ext/v1`. La base n'est
  pas exposée au réseau, et c'est un invariant de sécurité (voir §1). Si vous cherchez une
  `DATABASE_URL`, vous êtes sur la mauvaise piste.
- **Deux niveaux d'authentification**, cumulatifs :
  1. **L'application** s'authentifie sur *chaque* appel via deux en-têtes
     (`X-Application-Code` / `X-Application-Secret`). C'est la couche commune à toute l'API
     externe (SSO comme annuaire).
  2. **L'utilisateur** s'authentifie via le **SSO** (flux code → jeton → introspection).
     Nécessaire uniquement si votre application a des utilisateurs qui se connectent.
- **Appels serveur-à-serveur uniquement.** Le secret d'application ne doit jamais atteindre
  un navigateur. Il n'y a **aucun CORS** sur `/api/ext/v1`, volontairement, et il ne faut
  **jamais** en ajouter.
- **La révocation passe par l'introspection**, pas par l'expiration du jeton : introspectez
  à chaque requête (cache court de 30–60 s toléré).
- **Pour afficher un utilisateur, utilisez `display_name`**, jamais `first_name + last_name` :
  un compte fonctionnel (boîte de poste, ex. `dsi@etic-insa.com`) n'a ni prénom ni nom et
  s'afficherait vide. Voir §3.5.

Les hôtes (`auth.etic-insa.com`, `admin.etic-insa.com`) sont ceux du déploiement de
production ; adaptez-les à votre environnement.

---

## 1. Le modèle : une API, pas la base de données

Un satellite **appelle une API**, il ne se **connecte pas à la base**. C'est délibéré :

- **La base n'est pas joignable.** L'instance PostgreSQL (ETIC Data) ne publie aucun port
  sur l'hôte : elle n'est résoluble que depuis le réseau Docker interne de la plateforme
  (voir `README.md`, section « Deploy »), et chaque application n'a le droit de connexion
  qu'à SA base. Aucune application externe ne peut l'atteindre, par construction.
- **Donner un accès SQL ruinerait le modèle de droits.** L'API externe filtre les
  permissions visibles par application, borne les champs lisibles par des *scopes*, ne
  renvoie jamais le wildcard `*` ni les champs sensibles (`google_sub`, jetons, date de
  naissance…), et **journalise** chaque accès. Un accès SQL direct court-circuiterait tout
  cela.
- **Le contrat est stable ; le schéma ne l'est pas.** Les tables évoluent (migrations
  Alembic) ; l'API externe, elle, est un contrat versionné (`/api/ext/v1`). Coder contre
  l'API vous isole des changements de schéma.

> **Règle** : la seule « connexion à ETIC Members » qu'un satellite établit est une requête
> HTTPS vers `…/api/ext/v1`, portant les deux en-têtes d'application. Rien d'autre.

---

## 2. Authentifier l'application

### 2.1 Enregistrer l'application

Dans l'admin ETIC Members (page **Applications**, permission `eticmembers.access.manage`) :

1. **Déclarer l'application** : `code` (stable, snake_case — il préfixe toutes les
   permissions de l'app, ex. `mon-app`), nom, description.
2. Noter le **secret** affiché à la création : il n'est montré **qu'une seule fois** (seul
   son hash SHA-256 est stocké). La fenêtre propose aussi le bloc `.env` complet, prêt à
   coller côté satellite. En cas de perte : bouton **« Régénérer le secret »** sur la ligne
   de l'application — l'ancien secret cesse alors immédiatement de fonctionner.
3. Pour le SSO (§3) : cocher **SSO activé** et renseigner les **URLs de retour** (une par
   ligne). La comparaison est **exacte** — `https://mon-app.etic-insa.com/auth/callback`
   n'autorise ni `…/auth/callback/` ni `…/auth/callback?x=1`. HTTPS obligatoire (hors
   `localhost` pour le dev), ni query ni fragment.

### 2.2 Les identifiants d'application

Toute requête à `/api/ext/v1` porte deux en-têtes (définis dans
`backend/app/auth/satellite.py`) :

| En-tête | Valeur |
|---|---|
| `X-Application-Code` | le `code` stable de l'application |
| `X-Application-Secret` | le secret partagé (en clair, sur TLS uniquement) |

À stocker côté serveur du satellite (variables d'environnement, jamais en dur ni côté
client) :

```
ETIC_MEMBERS_API=https://auth.etic-insa.com
ETIC_MEMBERS_AUTHORIZE_URL=https://admin.etic-insa.com/authorize
ETIC_APP_CODE=mon-app
ETIC_APP_SECRET=<secret affiché à la création>
```

Réponses d'authentification d'application, valables sur **tous** les endpoints externes :

| Situation | Réponse |
|---|---|
| En-têtes absents ou `code` inconnu | `401` |
| Secret invalide | `401` |
| Application révoquée (`is_active = false`) | `403` |

---

## 3. Authentifier un utilisateur (SSO)

> Nécessaire **uniquement** si des utilisateurs humains se connectent à votre application.
> Une application qui ne fait que lire des données (automatisation, génération de documents)
> n'a pas besoin de cette section : voir `docs/EXTERNAL_DIRECTORY_API.md`.

### 3.1 Vue d'ensemble du flux

```
Navigateur                        ETIC Members                        Satellite (backend)
   │ 1. visite le satellite, pas de session
   │◄─ redirect ────────────────────────────────────────────────────────┤
   │ 2. GET https://admin.etic-insa.com/authorize?app=mon-app&redirect_uri=…&state=…
   ├──────────────────────────────►│ (login Google si pas de session ETIC Members)
   │ 3. 302 → https://mon-app…/auth/callback?code=<usage unique, ~60 s>&state=…
   ├────────────────────────────────────────────────────────────────────►│
   │                               │◄─ 4. POST /api/ext/v1/sso/token ────┤
   │                               │   (code + identifiants d'app)       │
   │                               ├─── jeton d'app + profil ───────────►│
   │ 5. le satellite ouvre SA session (cookie/JWT à lui) ou stocke le jeton
   │                               │◄─ 6. POST /api/ext/v1/sso/introspect┤ (à chaque requête,
   │                               ├─── identité + permissions ─────────►│  cache 30-60 s max)
```

Points clés :

- Le navigateur ne parle **jamais** à l'API externe ; les étapes 4 et 6 sont
  **serveur-à-serveur** (le secret d'application ne doit jamais atteindre un navigateur).
- Le satellite ne parle jamais à Google : la session Google est gérée par ETIC Members.
- La **révocation** passe par l'introspection : un membre désactivé (ou une app révoquée)
  est coupé au prochain introspect, même si son jeton n'a pas expiré. C'est pourquoi il faut
  introspecter à chaque requête (cache court toléré) plutôt que de vérifier `exp` soi-même.

### 3.2 Rediriger vers ETIC Members

Quand l'utilisateur n'a pas de session satellite, générer un `state` aléatoire (anti-CSRF,
à stocker en session/cookie le temps de l'aller-retour) et rediriger le navigateur :

```
https://admin.etic-insa.com/authorize
    ?app=mon-app
    &redirect_uri=https://mon-app.etic-insa.com/auth/callback
    &state=<aléatoire>
```

ETIC Members authentifie l'utilisateur (Google) si nécessaire, puis redirige vers
`redirect_uri` avec `code` et `state`.

> Si des informations obligatoires du profil du membre manquent (nom, prénom, téléphone,
> date de naissance — ou rôle pour un compte fonctionnel), ETIC Members affiche d'abord une
> fenêtre de complétion de profil : la redirection n'a lieu qu'après « Sauvegarder » ou
> « Ignorer ». Rien à faire côté satellite — le flux reste identique, seulement différé.

### 3.3 Échanger le code (backend satellite)

Vérifier d'abord que le `state` reçu correspond à celui émis. Puis, **avant expiration du
code** (usage unique, courte durée de vie, ≈ 60 s) :

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/token \
  -H "X-Application-Code: mon-app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"code": "<code reçu>", "redirect_uri": "https://mon-app.etic-insa.com/auth/callback"}'
```

Réponse `200` :

```json
{
  "access_token": "<JWT, aud=mon-app, ~1 h>",
  "token_type": "Bearer",
  "expires_in": 3600,
  "member": {
    "id": "…",
    "email": "ada@etic-insa.com",
    "display_name": "Ada Lovelace",
    "first_name": "Ada",
    "last_name": "Lovelace"
  }
}
```

Le code est à **usage unique** : le rejouer (même après un échec) répond `400
invalid_grant`. Ouvrir ensuite la session **du satellite** (cookie de session, etc.) en y
associant le `access_token`.

### 3.4 Valider le jeton à chaque requête (introspection)

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/introspect \
  -H "X-Application-Code: mon-app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"token": "<access_token>"}'
```

Réponse — **toujours `200`** :

```json
{
  "active": true,
  "member_id": "…",
  "email": "ada@etic-insa.com",
  "display_name": "Ada Lovelace",
  "first_name": "Ada",
  "last_name": "Lovelace",
  "status": "active",
  "permissions": ["mon-app.stock.read", "mon-app.stock.manage"],
  "is_superadmin": false,
  "exp": 1760000000,
  "app_code": "mon-app"
}
```

ou `{"active": false}` — sans autre détail, quelle que soit la cause (jeton expiré/forgé,
jeton d'une autre app, membre désactivé…). L'endpoint n'est volontairement **pas un oracle**
de validité. Dans ce cas : détruire la session satellite et repasser par `/authorize`
(silencieux si la session ETIC Members/Google est encore ouverte).

**Cache** : 30 à 60 secondes maximum, jamais au-delà de `exp`. Ce cache borne le délai de
révocation.

**Autorisations** : décidées à partir de `permissions` (codes plats — ex. la liste contient
`mon-app.stock.manage`). `is_superadmin` signale un superadministrateur ETIC Members : ses
permissions sont déjà développées dans la liste, le wildcard `*` n'apparaît jamais. Prévoir
le cas `permissions: []` : tout membre actif peut se connecter, l'identité ne confère aucun
droit en soi.

> **Quelles permissions une application voit-elle ?** Uniquement **ses propres** codes
> (préfixés par son `code`). Pour qu'elle *voie* un droit d'un autre préfixe (ex.
> `eticmembers.members.read`), il faut le rattacher explicitement à l'application (onglet
> permissions de l'app). Sans rattachement, les codes des autres applications ne sont jamais
> exposés.

### 3.5 Afficher le nom d'un membre (`display_name`)

Toute réponse qui identifie un membre (`/sso/token`, `/sso/introspect`, `/me`, et l'annuaire
via `fields=display_name`) porte un champ **`display_name`** : le libellé prêt à afficher,
calculé par ETIC Members selon une règle unique.

| Cas | `display_name` |
|---|---|
| Personne dont le nom est renseigné | « Prénom Nom » — ex. `Ada Lovelace` |
| **Compte fonctionnel** (boîte de poste, ex. `dsi@etic-insa.com`) | son **rôle** — ex. `Responsable DSI` |
| Ni nom ni rôle renseigné | l'**e-mail** |

`display_name` n'est **jamais** `null` ni vide : c'est le champ à afficher, sans logique de
repli à réimplémenter côté satellite.

> **Pourquoi ne pas concaténer `first_name` + `last_name` ?** Parce qu'un compte fonctionnel
> n'a ni prénom ni nom — les deux sont `null` (l'introspection les omet même du JSON, elle
> est sérialisée sans les champs nuls) et la concaténation donnerait une chaîne vide. Son
> libellé est son `role`, que le contrat SSO ne transporte pas : `display_name` est la seule
> façon de le nommer. `first_name` / `last_name` restent là pour les usages qui ont besoin
> des parties séparées (tri, initiales, civilité) — prévoyez alors le cas `null`.

Le jeton d'application porte le même libellé dans son claim OIDC **`name`** (à côté de
`given_name` / `family_name`) : un satellite qui décode le jeton pour ouvrir sa session a le
bon libellé sans appel supplémentaire. Ces claims sont toutefois **figés à l'émission** du
jeton ; l'introspection relit le membre en base — c'est elle qui reflète un changement de nom
ou de rôle.

### 3.6 Profil enrichi (mandats, pôles, groupes)

```
GET /api/ext/v1/me              en-têtes : X-Application-Code, X-Application-Secret,
GET /api/ext/v1/me/permissions              Authorization: Bearer <access_token>
```

`GET /me` renvoie le profil réduit, les groupes effectifs, `current_mandate` (année, poste,
catégorie, pôle) ou `null`, l'historique `mandates` (plus ancien d'abord), et les
permissions filtrées — la même liste que l'introspection. `GET /me/permissions` est la
variante légère (juste `member_id`, `permissions`, `is_superadmin`) pour re-vérifier
fréquemment un droit.

### 3.7 Exemple de middleware (FastAPI)

```python
import time

import httpx
from fastapi import Depends, HTTPException, Request

INTROSPECT_URL = f"{ETIC_MEMBERS_API}/api/ext/v1/sso/introspect"
_HEADERS = {"X-Application-Code": ETIC_APP_CODE, "X-Application-Secret": ETIC_APP_SECRET}
_cache: dict[str, tuple[float, dict]] = {}  # token -> (fetched_at, data)
CACHE_TTL = 30.0


async def current_user(request: Request) -> dict:
    token = request.session.get("etic_token")  # posé au callback (3.3)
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

---

## 4. Contrats (formes des messages)

**`POST /api/ext/v1/sso/token`**

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `code` | string | le code reçu au callback |
| | `redirect_uri` | string | **identique octet pour octet** à celui de `/authorize` |
| Réponse `200` | `access_token` | string (JWT) | `aud` = code de l'app |
| | `token_type` | string | `"Bearer"` |
| | `expires_in` | int | secondes avant expiration (~3600) |
| | `member` | objet | `{ id, email, display_name, first_name?, last_name? }` — `display_name` toujours présent, cf. §3.5 |

**`POST /api/ext/v1/sso/introspect`**

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `token` | string | le `access_token` |
| Réponse `200` | `active` | bool | **seul champ garanti** |
| | (si `active`) | | `member_id`, `email`, `display_name`, `first_name?`, `last_name?`, `status`, `permissions[]`, `is_superadmin`, `exp`, `app_code` |

**`GET /api/ext/v1/me`** → `member_id`, `email`, `display_name`, `first_name?`, `last_name?`,
`profile_picture_url?`, `status`, `groups[] {code,name}`, `current_mandate?`, `mandates[]`,
`permissions[]`, `is_superadmin`. Un `mandate` = `{ mandate_year, position {code, name,
category, is_board}, pole {code, name} }`.

---

## 5. Consignes de sécurité

- **Secret d'application** : uniquement côté serveur, jamais dans un bundle frontend, un
  dépôt git ou un log. Rotation via l'admin en cas de doute.
- **Jetons** : ne jamais les journaliser ; ne jamais les passer en query string (l'API les
  refuse). Transport TLS uniquement.
- **`state`** : obligatoire, aléatoire, vérifié au callback — c'est l'anti-CSRF du flux.
- **`redirect_uri`** : la valeur envoyée à `/authorize` et celle envoyée à `/sso/token`
  doivent être identiques octet pour octet.
- **Ne jamais appeler `/api/ext/v1` depuis un navigateur** : aucun CORS n'est prévu, et une
  telle tentative est le symptôme d'un secret exposé. N'ajoutez jamais d'entrée CORS pour
  cette API.
- Côté infra, un rate limit (nginx/Traefik `limit_req`) sur `/api/v1/auth/sso/authorize` et
  `/api/ext/v1/sso/token` est recommandé.

---

## 6. Récapitulatif des erreurs

| Situation | Réponse | Réaction du satellite |
|---|---|---|
| Identifiants d'app absents/faux | `401` | vérifier la config, alerter |
| App révoquée (`is_active=false`) | `403` | contacter l'admin ETIC Members |
| Code expiré / rejoué / d'une autre app / `redirect_uri` différente | `400 invalid_grant` | relancer `/authorize` |
| Membre désactivé à l'échange | `403` | afficher « compte désactivé » |
| Jeton invalide/expiré/révoqué à l'introspection | `200 {"active": false}` | purger la session, relancer `/authorize` |

Toutes les erreurs suivent l'enveloppe standard `{"error": {"code", "message", "details?"}}`
(sauf l'introspection, toujours `200`). Chaque émission de code, chaque jeton délivré et
chaque échec sont journalisés dans l'audit d'ETIC Members avec l'application concernée.

---

## 7. Historique des versions

| Version | Date | Changements |
|---|---|---|
| **1.0** | 2026-09-05 | Première version numérotée. Identifiants d'application, flux SSO (code à usage unique → jeton d'app), introspection, `/me`, contrats et erreurs. Ajout de `display_name` dans `/sso/token`, `/sso/introspect` et `/me` (§3.5) — champ additif, aucune rupture. |

**Règle de versionnage** — *majeure* (1.x → 2.0) : un changement qui casse une intégration existante (champ retiré ou renommé, comportement ou prérequis modifié). *Mineure* (1.0 → 1.1) : un ajout rétrocompatible ou une précision (nouveau champ, nouvel endpoint, exemple). Une correction de forme ne change que la **date de révision**. Le numéro et la date sont mis à jour dans le commit qui modifie le document.

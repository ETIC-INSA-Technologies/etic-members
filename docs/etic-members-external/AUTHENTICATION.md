# Authentifier une application satellite et ses utilisateurs

> **v1.4.0** — 2026-09-12 · toute `1.4.x` décrit le même contrat
>
> Depuis `1.4.0` : **`PATCH /api/ext/v1/me`** (§3.10) — inscrire l'identifiant HubSpot du
> membre connecté, au nom du membre, une fois. Scope `eticmembers.directory.link`. Additif.
> Depuis `1.3.0` : **l'URL d'autorisation est servie par l'API** —
> `https://auth.etic-insa.com/api/v1/auth/sso/authorize` (§3.2). L'ancienne URL
> `https://admin.etic-insa.com/authorize` fonctionne encore **une version** (elle redirige vers
> la nouvelle) puis disparaîtra : mettez `ETIC_MEMBERS_AUTHORIZE_URL` à jour.
> Depuis `1.2.0` : **jetons de rafraîchissement** (§3.8) — `POST /sso/token` rend aussi un
> `refresh_token` et accepte `grant_type=refresh_token` ; nouveau `POST /sso/revoke` (§3.9).
> Ajout purement additif : un satellite qui envoie toujours `{code, redirect_uri}` et ignore
> `refresh_token` fonctionne à l'identique.
> Depuis `1.1.0` : `GET /api/ext/v1/authz/permissions` (§4) — lire les droits d'un
> membre avec les seuls identifiants d'application, sans jeton utilisateur.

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
- **Les permissions d'un membre ne nécessitent pas forcément un jeton utilisateur.** Si vous
  connaissez déjà le `member_id` (mémorisé au liage SSO) mais que la requête en cours ne
  transporte ni cookie ni Bearer — requête relayée par un tiers : carte CRM, webhook, tâche
  de fond — utilisez **`GET /api/ext/v1/authz/permissions?member_id=…`** (§4), qui ne demande
  que les deux en-têtes d'application. N'essayez pas de conserver le jeton obtenu au liage
  pour l'introspecter plus tard : il expire en une heure, et le jeton de rafraîchissement
  (§3.8) sert à *continuer la session d'un utilisateur*, pas à lire ses droits en son absence.
- **La session d'un utilisateur se prolonge sans navigation.** Le jeton d'accès vit une
  heure ; le `refresh_token` reçu avec lui permet d'en obtenir un nouveau, serveur-à-serveur,
  pendant 30 jours (§3.8). Rafraîchissez **de façon proactive, sous verrou, une seule fois**
  — le jeton de rafraîchissement tourne à chaque usage. À la déconnexion, révoquez-le (§3.9).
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
ETIC_MEMBERS_AUTHORIZE_URL=https://auth.etic-insa.com/api/v1/auth/sso/authorize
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
   │◄─ redirect ─────────────────────────────────────────────────────────┤
   │ 2. GET https://auth.etic-insa.com/api/v1/auth/sso/authorize?app=mon-app&redirect_uri=…&state=…
   ├──────────────────────────────►│ (cookie de session ETIC Members ; sinon détour par le
   │                               │  login de l'admin, puis retour ici — transparent pour vous)
   │ 3. 302 → https://mon-app…/auth/callback?code=<usage unique, ~60 s>&state=…
   ├────────────────────────────────────────────────────────────────────►│
   │                               │◄─ 4. POST /api/ext/v1/sso/token ────┤
   │                               │   (code + identifiants d'app)       │
   │                               ├─── jeton d'app + profil ───────────►│
   │ 5. le satellite ouvre SA session (cookie/JWT à lui) et y garde les DEUX jetons
   │                               │◄─ 6. POST /api/ext/v1/sso/introspect┤ (à chaque requête,
   │                               ├─── identité + permissions ─────────►│  cache 30-60 s max)
   │                               │◄─ 7. POST /api/ext/v1/sso/token ────┤ (avant exp, ~1 h :
   │                               │   (grant_type=refresh_token)        │  nouveau jeton d'accès
   │                               ├─── nouveaux jetons ────────────────►│  + nouveau refresh)
   │                               │◄─ 8. POST /api/ext/v1/sso/revoke ───┤ (à la déconnexion)
```

Points clés :

- Le navigateur ne parle **jamais** à l'API externe ; les étapes 4 et 6 sont
  **serveur-à-serveur** (le secret d'application ne doit jamais atteindre un navigateur).
- Le satellite ne parle jamais à Google : la session Google est gérée par ETIC Members.
- La **révocation** passe par l'introspection : un membre désactivé (ou une app révoquée)
  est coupé au prochain introspect, même si son jeton n'a pas expiré. C'est pourquoi il faut
  introspecter à chaque requête (cache court toléré) plutôt que de vérifier `exp` soi-même.
- La **durée** de la session est portée par le jeton de rafraîchissement (§3.8) : le jeton
  d'accès reste court (~1 h) précisément pour borner un vol ; c'est le rafraîchissement,
  serveur-à-serveur, qui évite de renvoyer l'utilisateur vers `/authorize` toutes les heures.

### 3.2 Rediriger vers ETIC Members

Quand l'utilisateur n'a pas de session satellite, générer un `state` aléatoire (anti-CSRF,
à stocker en session/cookie le temps de l'aller-retour) et rediriger le navigateur :

```
https://auth.etic-insa.com/api/v1/auth/sso/authorize
    ?app=mon-app
    &redirect_uri=https://mon-app.etic-insa.com/auth/callback
    &state=<aléatoire>
```

C'est un endpoint de l'**API** (une navigation, réponses `302`) : il lit la session ETIC
Members dans un cookie que le login de l'admin a posé, sans dépendre de l'interface
d'administration. Si l'utilisateur n'a pas de session, ETIC Members l'envoie se connecter
(Google) puis le ramène ici de lui-même ; dans tous les cas il finit redirigé vers
`redirect_uri` avec `code` et `state`. Un `redirect_uri` non enregistré est refusé sur place
(`400`), jamais redirigé.

> **Transition.** L'ancienne URL `https://admin.etic-insa.com/authorize` (mêmes paramètres)
> redirige vers la nouvelle et sera retirée à la version suivante.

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
  "refresh_token": "<opaque, usage unique, ~30 j>",
  "refresh_expires_in": 2592000,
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
associant le `access_token` **et** le `refresh_token` — les deux, côté serveur uniquement.
`grant_type` (`"authorization_code"`) est optionnel : le corps historique `{code,
redirect_uri}` reste accepté tel quel.

`refresh_token` sert à prolonger la session sans repasser par le navigateur (§3.8) ;
`refresh_expires_in` est le nombre de secondes avant l'**expiration absolue** de la session
(30 jours par défaut, jamais prolongée par les rafraîchissements).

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
jeton d'une autre app, membre désactivé, membre déconnecté d'ETIC Members…). L'endpoint n'est volontairement **pas un oracle**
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

### 3.8 Rafraîchir la session (jeton de rafraîchissement)

Le jeton d'accès expire au bout d'une heure. Sans rafraîchissement, l'introspection répond
alors `{"active": false}` et le satellite renvoie l'utilisateur en navigation pleine page
vers `/authorize` — silencieux si la session ETIC Members est vivante, mais tout travail
non enregistré côté satellite est perdu. Le `refresh_token` reçu à l'échange évite cela :

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/token \
  -H "X-Application-Code: mon-app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"grant_type": "refresh_token", "refresh_token": "<refresh_token>"}'
```

Réponse `200` : **la même forme que l'échange** (§3.3) — un nouveau `access_token`, un
**nouveau** `refresh_token`, `refresh_expires_in` décompté depuis la connexion initiale, et
`member`. Remplacez **les deux** jetons dans votre session.

**Le jeton de rafraîchissement tourne à chaque usage.** Le jeton présenté est consommé ;
seul le nouveau est valable ensuite. Représenter un jeton consommé est traité comme un
**vol** : toute la chaîne (l'ancien, le nouveau, et les suivants) est révoquée et
l'utilisateur doit se reconnecter. Deux exceptions, voulues :

- **Fenêtre de grâce de 30 s.** Deux requêtes parallèles d'un même onglet arrivent souvent
  avec le *même* ancien jeton (elles lisent le même cookie). Pendant 30 s après sa
  consommation, représenter ce jeton rend **exactement la même réponse** que la première
  fois (même jeton d'accès, même nouveau `refresh_token`) : aucune des deux ne déconnecte
  l'utilisateur. Au-delà de 30 s, c'est un rejeu, et la chaîne est révoquée.
- **La grâce n'est pas une stratégie.** Elle rattrape une course, elle ne remplace pas un
  verrou. Consigne : **rafraîchir de façon proactive avant `exp`** (par exemple à `exp - 5
  min`, ou dès qu'une introspection rend `active: false` alors que le rafraîchissement est
  encore valable), **sous verrou** (un seul rafraîchissement en vol par session : mutex en
  mémoire, verrou de ligne, ou file), et **une seule fois** par jeton. Ne rafraîchissez
  jamais « à chaque requête ».

**Ce qui coupe une session.** Le rafraîchissement échoue (`400 invalid_grant`, sans autre
détail — la raison est dans l'audit d'ETIC Members) quand le jeton est inconnu, expiré,
révoqué, émis pour une autre application, rejoué hors grâce ; quand le membre est désactivé ;
et quand il s'est **déconnecté d'ETIC Members** (« Se déconnecter » dans l'admin invalide
toutes ses sessions, satellites comprises). Réaction : détruire la session satellite et
repasser par `/authorize`. L'introspection (§3.4) reste le point de révocation à chaque
requête, et le rafraîchissement ne la remplace pas : la déconnexion d'ETIC Members y rend le
jeton d'accès en cours `{"active": false}` immédiatement, au délai de cache près, sans
attendre `exp` ni le prochain rafraîchissement. Le satellite n'a rien à changer pour en
bénéficier.

**Durée.** Une session satellite dure au plus 30 jours après la connexion initiale
(`refresh_expires_in`), quel que soit le nombre de rafraîchissements — aligné sur « rester
connecté » de l'admin. Ensuite : `/authorize`.

### 3.9 Se déconnecter (révocation)

À la déconnexion de l'utilisateur côté satellite, révoquez la chaîne de rafraîchissement
(RFC 7009) :

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/revoke \
  -H "X-Application-Code: mon-app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"token": "<refresh_token>"}'
```

Réponse : **toujours `200`**, que le jeton soit valide, inconnu, expiré ou déjà révoqué —
l'endpoint n'est pas un oracle. Un jeton d'une autre application est ignoré. `/sso/revoke`
ne coupe que la chaîne de rafraîchissement : le jeton d'accès en cours reste actif à
l'introspection jusqu'à son `exp` (au plus une heure), sauf désactivation du membre ou
déconnexion d'ETIC Members (§3.8). Détruisez la session satellite dans le même geste.

### 3.10 Après l'échange : inscrire l'identifiant HubSpot du membre

Si votre application connaît l'**identifiant d'utilisateur HubSpot** de la personne qui vient
de se connecter (le `userId` des requêtes signées d'une carte CRM), inscrivez-le dans
l'annuaire au moment du liage : le rapprochement par `hubspot_id`
(`DIRECTORY_API.md`, `?hubspot_id=`) devient alors réel pour tous les satellites, et vous
pouvez abandonner le rapprochement par e-mail — donc le scope
`eticmembers.directory.contact`.

```bash
curl -X PATCH https://auth.etic-insa.com/api/ext/v1/me \
  -H "X-Application-Code: mon-app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Authorization: Bearer <access_token du membre>" \
  -H "Content-Type: application/json" \
  -d '{"hubspot_id": "83871199"}'
```

**Modèle d'autorité, en deux phrases.** `hubspot_id` est une clé de rapprochement
d'identité : celui qui la contrôle décide à quel membre un utilisateur HubSpot est attribué,
donc de ses droits dans tout satellite qui parle à HubSpot. L'écriture se fait donc **au nom
du membre, sur sa propre fiche, avec son jeton utilisateur** — l'autorité vient de sa session
SSO, jamais du seul secret d'application (aucune route n'écrit ce champ avec les seuls
identifiants d'application) — et le scope **`eticmembers.directory.link`** atteste que votre
application est autorisée à relayer une identité HubSpot. Les deux conditions, pas l'une ou
l'autre. C'est le seul moment où vous disposez de ce jeton : juste après l'échange du code.

| Réponse | Sens | Ce que le satellite fait |
|---|---|---|
| `200` (fiche à jour, forme de `GET /me`) | écrit — ou déjà égal (idempotent, aucun effet) | rien |
| `409` `details.reason = hubspot_id_already_set` | ce membre porte déjà une **autre** valeur ; **jamais écrasée** | continuer sans lier ; un administrateur ETIC Members tranche |
| `409` `details.reason = hubspot_id_taken` | un **autre** membre porte déjà cette valeur ; anomalie | continuer sans lier ; signaler |
| `403` | application sans le scope, ou compte fonctionnel (champ réservé aux personnes), ou membre désactivé | — |
| `422` | format invalide : l'identifiant d'utilisateur HubSpot est **numérique** ; jamais un identifiant de contact ni un e-mail | corriger l'appel |
| `401` | jeton utilisateur absent, expiré, ou émis pour une autre application | relancer `/authorize` |

Chaque écriture est journalisée dans l'audit d'ETIC Members avec **les deux acteurs** (le
membre et votre application) ; les refus `409` aussi — un conflit d'identifiants est une
anomalie qu'un administrateur doit voir. Le membre ne peut toujours pas saisir cette valeur
lui-même dans l'admin : elle est *attestée* par HubSpot et *relayée* par vous, pas choisie.

---

## 4. Lire les droits d'un membre sans jeton utilisateur

Certaines requêtes légitimes n'ont **aucun jeton utilisateur à présenter** : une carte CRM
rendue côté HubSpot, un webhook, une tâche de fond. La requête est signée par le tiers qui
la relaie, mais elle ne transporte ni cookie ni `Authorization`. Le satellite connaît
pourtant le membre — il a persisté le `member_id` au moment du liage SSO ; ce qui lui manque,
ce sont ses **droits**.

```bash
curl -G https://auth.etic-insa.com/api/ext/v1/authz/permissions \
  -H "X-Application-Code: mon-app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  --data-urlencode "member_id=8f1c…"
```

Réponse `200` :

```json
{
  "member_id": "8f1c…",
  "status": "active",
  "permissions": ["mon-app.stock.read", "mon-app.stock.manage"],
  "is_superadmin": false
}
```

**Aucun `Authorization` n'est envoyé** : les deux en-têtes d'application suffisent. C'est
toute la raison d'être de cette route.

**Scope requis** : `eticmembers.authz.read`, rattaché à votre application par un
administrateur ETIC Members (comme les scopes de l'annuaire). Sans ce scope : `403`.

**Le périmètre est le même que partout ailleurs.** Les codes renvoyés sont exactement ceux
que votre application a le droit de voir : ses propres codes préfixés, plus ceux d'un autre
préfixe explicitement rattachés à l'application. Un superadministrateur remonte avec
`is_superadmin: true` et ses permissions **développées** dans cette liste — le wildcard `*`
n'apparaît jamais. Cette route ne vous dit donc rien des droits du membre ailleurs dans le SI.

**`status` fait partie du contrat**, pour éviter un second appel : si vous avez retrouvé le
membre via l'annuaire avec `status=all`, vous pouvez refuser un `disabled` ou un `alumni`
ici même.

| `status` | Réponse | Ce que le satellite doit faire |
|---|---|---|
| `active` | `200`, permissions calculées | cas nominal |
| `alumni` | `200`, permissions calculées | à vous de décider si vous acceptez un ancien membre |
| `disabled` | `200`, `permissions: []`, `is_superadmin: false` | afficher « compte désactivé » |

Un membre désactivé est délibérément un `200` vide et non un `403` : votre interface doit
pouvoir l'expliquer à l'utilisateur plutôt que de ressembler à une panne.

**Erreurs** : `401` (en-têtes d'application absents ou faux), `403` (application sans le
scope, ou révoquée), `404` (`member_id` inconnu), `422` (`member_id` absent ou pas un UUID).

**Cache et débit.** La route est prévue pour être appelée souvent (un rendu de carte = un
appel) et porte une limite de débit propre ; un cache court côté satellite (30–60 s, comme
pour l'introspection) reste la bonne pratique. Chaque lecture est journalisée dans l'audit
d'ETIC Members, dédoublonnée par (application, membre).

**Ce que cette route ne fait pas** : elle **n'authentifie personne**. Elle répond « voici les
droits de ce membre », pas « ce membre est bien celui qui vous parle ». L'identité de
l'appelant reste à la charge du satellite (signature HubSpot, session applicative…) ; pour
authentifier un utilisateur, c'est le SSO (§3).

**Face au rafraîchissement (§3.8).** Les deux ne se recouvrent pas : le rafraîchissement
*continue la session d'un utilisateur qui s'est authentifié* — il exige le jeton de
rafraîchissement de cette session, tourne à chaque usage et meurt au logout ; cette route
*lit les droits d'un membre sans utilisateur présent* — aucun jeton de session, seulement le
`member_id` que vous avez mémorisé. N'utilisez pas un jeton de rafraîchissement pour rendre
une carte CRM (il n'est pas fait pour être conservé hors session), ni cette route pour
authentifier une requête utilisateur (elle ne prouve rien sur l'appelant).

---

## 5. Contrats (formes des messages)

**`POST /api/ext/v1/sso/token`** — deux grants, une réponse

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `grant_type` | `"authorization_code"` \| `"refresh_token"` | optionnel ; absent = `authorization_code` (corps historique), ou `refresh_token` si seul `refresh_token` est fourni |
| | `code` | string | `authorization_code` : le code reçu au callback |
| | `redirect_uri` | string | `authorization_code` : **identique octet pour octet** à celui de `/authorize` |
| | `refresh_token` | string | `refresh_token` : le jeton reçu à l'échange ou au dernier rafraîchissement |
| Réponse `200` | `access_token` | string (JWT) | `aud` = code de l'app |
| | `token_type` | string | `"Bearer"` |
| | `expires_in` | int | secondes avant expiration (~3600) |
| | `refresh_token` | string | opaque, **toujours nouveau** (rotation) — remplace le précédent |
| | `refresh_expires_in` | int | secondes avant l'expiration **absolue** de la session (≤ 2592000) |
| | `member` | objet | `{ id, email, display_name, first_name?, last_name? }` — `display_name` toujours présent, cf. §3.5 |

**`POST /api/ext/v1/sso/revoke`**

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `token` | string | le `refresh_token` ; toute sa chaîne est révoquée |
| Réponse `200` | — | — | toujours `200`, corps vide, quel que soit l'état du jeton |

**`POST /api/ext/v1/sso/introspect`**

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `token` | string | le `access_token` |
| Réponse `200` | `active` | bool | **seul champ garanti** |
| | (si `active`) | | `member_id`, `email`, `display_name`, `first_name?`, `last_name?`, `status`, `permissions[]`, `is_superadmin`, `exp`, `app_code` |

**`GET /api/ext/v1/authz/permissions`** (identifiants d'application seuls, cf. §4)

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `member_id` | uuid (query) | obligatoire ; non-UUID ou absent → `422` |
| Réponse `200` | `member_id` | uuid | echo de la requête |
| | `status` | string | `active` / `alumni` / `disabled` |
| | `permissions` | string[] | bornées au périmètre de l'application ; vides si `disabled` |
| | `is_superadmin` | bool | wildcard déjà développé dans `permissions`, jamais `*` |

**`GET /api/ext/v1/me`** → `member_id`, `email`, `display_name`, `first_name?`, `last_name?`,
`profile_picture_url?`, `status`, `groups[] {code,name}`, `current_mandate?`, `mandates[]`,
`permissions[]`, `is_superadmin`. Un `mandate` = `{ mandate_year, position {code, name,
category, is_board}, pole {code, name} }`.

**`PATCH /api/ext/v1/me`** (identifiants d'application + Bearer + scope
`eticmembers.directory.link`, cf. §3.10)

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `hubspot_id` | string | identifiant d'utilisateur HubSpot, chiffres uniquement |
| Réponse `200` | — | — | la même forme que `GET /me` |
| `409` | `details.reason` | `hubspot_id_already_set` \| `hubspot_id_taken` | jamais d'écrasement |

---

## 6. Consignes de sécurité

- **Secret d'application** : uniquement côté serveur, jamais dans un bundle frontend, un
  dépôt git ou un log. Rotation via l'admin en cas de doute.
- **Jetons** : ne jamais les journaliser ; ne jamais les passer en query string (l'API les
  refuse). Transport TLS uniquement. Le `refresh_token` vaut une session de 30 jours :
  côté serveur uniquement, jamais dans un cookie lisible par du script, révoqué à la
  déconnexion (§3.9).
- **`state`** : obligatoire, aléatoire, vérifié au callback — c'est l'anti-CSRF du flux.
- **`redirect_uri`** : la valeur envoyée à `/authorize` et celle envoyée à `/sso/token`
  doivent être identiques octet pour octet.
- **Ne jamais appeler `/api/ext/v1` depuis un navigateur** : aucun CORS n'est prévu, et une
  telle tentative est le symptôme d'un secret exposé. N'ajoutez jamais d'entrée CORS pour
  cette API.
- Côté infra, un rate limit (nginx/Traefik `limit_req`) sur `/api/v1/auth/sso/authorize`,
  `/api/ext/v1/sso/token` et `/api/ext/v1/sso/revoke` est recommandé.

---

## 7. Récapitulatif des erreurs

| Situation | Réponse | Réaction du satellite |
|---|---|---|
| Identifiants d'app absents/faux | `401` | vérifier la config, alerter |
| App révoquée (`is_active=false`) | `403` | contacter l'admin ETIC Members |
| Code expiré / rejoué / d'une autre app / `redirect_uri` différente | `400 invalid_grant` | relancer `/authorize` |
| Membre désactivé à l'échange | `403` | afficher « compte désactivé » |
| Jeton invalide/expiré/révoqué à l'introspection | `200 {"active": false}` | rafraîchir (§3.8) si un `refresh_token` valide est en session, sinon purger la session et relancer `/authorize` |
| Rafraîchissement refusé (jeton inconnu / expiré / révoqué / d'une autre app / rejoué hors grâce, membre désactivé ou déconnecté) | `400 invalid_grant` | purger la session, relancer `/authorize` |
| Corps de `/sso/token` incohérent avec le grant (`code` sans `redirect_uri`, `refresh_token` absent…) | `422` | corriger l'appel |
| `/sso/revoke`, quel que soit le jeton | `200` | rien : détruire la session satellite |
| `PATCH /me` : le membre porte déjà une autre valeur / la valeur est prise par un autre membre | `409` (`hubspot_id_already_set` / `hubspot_id_taken`) | continuer sans lier ; un admin tranche |
| `PATCH /me` sans le scope `eticmembers.directory.link`, ou compte fonctionnel | `403` | contacter l'admin ETIC Members / ne pas lier un compte fonctionnel |
| Application sans le scope `eticmembers.authz.read` | `403` | contacter l'admin ETIC Members |
| `member_id` inconnu sur `/authz/permissions` | `404` | la liaison locale est périmée : reliez le compte |
| Membre désactivé sur `/authz/permissions` | `200`, `permissions: []` | afficher « compte désactivé » |

Toutes les erreurs suivent l'enveloppe standard `{"error": {"code", "message", "details?"}}`
(sauf l'introspection et la révocation, toujours `200`). Chaque émission de code, chaque
jeton délivré, chaque rafraîchissement, chaque révocation et chaque échec sont journalisés
dans l'audit d'ETIC Members avec l'application concernée.


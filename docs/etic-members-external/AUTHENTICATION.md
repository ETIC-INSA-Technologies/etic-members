# Authentifier une application satellite et ses utilisateurs

> **v2.3.0** — 2026-12-16 · toute `2.3.x` décrit le même contrat
>
> `2.3.0` : **ajout compatible**, plusieurs comptes connectés à la fois dans un navigateur (son
> compte personnel et celui d'un poste, par exemple). `GET /authorize` accepte
> `prompt=select_account` (§3.2), à mettre derrière un bouton « Changer de compte ». Quand
> plusieurs comptes sont connectés, ETIC Members demande lequel utiliser avant de rediriger,
> même sans ce paramètre : le satellite n'a rien à changer, et garde le compte choisi jusqu'à
> la fin de sa propre session.
>
> `2.2.0` : **ajout compatible**, enveloppe d'erreur et corrélation. `error.details` est
> désormais **toujours présent** (`{}` quand il est vide) au lieu d'être omis. Toute réponse
> porte un en-tête `X-Request-ID` (celui de la requête s'il est fourni, assaini, sinon généré) :
> le citer en signalant un incident permet de retrouver la requête dans les journaux d'ETIC
> Members. Une erreur `500` sort aussi dans l'enveloppe standard dans tous les cas. Un
> satellite qui lit `details` avec un repli `{}` n'a rien à changer.
>
> `2.1.0` : **ajout compatible**, préférences d'interface partagées par toute la suite (§3.6).
> `GET /api/ext/v1/me` renvoie un champ de plus, `preferences: { theme }` (`system` | `light`
> | `dark`), et `PATCH /api/ext/v1/me/preferences` l'écrit au nom du membre connecté, avec son
> jeton et sans scope. Un thème choisi dans une application vaut pour toutes, et pour l'admin
> d'ETIC Members. Un satellite qui ignore les champs inconnus n'a rien à changer.
>
> `2.0.2` : limiteur de débit des chemins `/api/ext/v1/*` durci, **contrat inchangé** (même
> `429`, même `Retry-After`, §2.3). Le plafond global n'y compte plus que les requêtes aux
> identifiants d'application valides, et un plafond **par application** s'y ajoute : des
> appelants sans secret ne peuvent plus faire refuser vos requêtes. Des identifiants faux
> reçoivent toujours `401`, jamais `429` au titre de ces deux plafonds. Seul effet visible : un
> satellite qui appellerait depuis **plusieurs IP** partage désormais un seul plafond par
> application (égal au plafond par IP) au lieu d'un par IP.
>
> `2.0.1` : documentation alignée sur le code, **contrat inchangé**. Précisions : exemples de
> `code` d'application en snake_case (`mon_app`, le tiret est refusé) ; chemins non soumis au
> limiteur de débit (`/directory/members/{id}`, `/me*`) ; messages des `401` (en-têtes absents
> vs identifiants invalides, en-tête `Authorization`) ; codes des `403` de `GET /authorize`
> (`application_revoked` / `forbidden`) ; `422` de forme (`token` vide à l'introspection,
> `code_verifier` mal formé, `code_challenge_method` trop long) ; révocation d'application et
> secret courant ; règles des URLs de retour ; traces d'audit allégées (plafonnées par 24 h,
> dédupliquées) les 2026-09-16 et 2026-10-06.
>
> **Ruptures (d'où le changement de version majeure)** :
> - **L'ancienne URL d'autorisation `https://admin.etic-insa.com/authorize` n'existe plus**, et
>   `POST /api/v1/auth/sso/authorize` a été retiré (il répond `405`). La seule URL est
>   `https://auth.etic-insa.com/api/v1/auth/sso/authorize` (§3.2) : mettez
>   `ETIC_MEMBERS_AUTHORIZE_URL` à jour, sans quoi la connexion est cassée.
> - **`state` est obligatoire et fait 16 à 512 caractères** (`422` sinon, §3.2). Un `state`
>   absent ou trivial n'est plus accepté.
> - **Le jeton d'accès ne porte plus `email`, `given_name` ni `family_name`** (§3.5) : ses
>   claims sont `iss, aud, iat, exp, sub, tv, name, jti`. Les identités viennent de la réponse
>   de `/sso/token` et de l'introspection.
> - **Fenêtre de grâce du rafraîchissement ramenée de 30 s à 10 s** (§3.8).
> - **`GET /authorize` : cookies bloqués → `302` vers `…/login?error=sso_cookie_unavailable`**
>   au lieu d'un `400` JSON (§3.2) — transparent pour le satellite, mais le comportement change.
>
> **Ajouts (compatibles)** :
> - **PKCE S256 optionnel** (§3.2, §3.3) : `code_challenge` + `code_challenge_method=S256` sur
>   `/authorize`, `code_verifier` dans le corps de `/sso/token`. Recommandé.
> - **Rotation du secret d'application avec recouvrement** (§2.1) : l'ancien secret reste
>   accepté 24 h après une rotation ; l'administrateur peut le couper immédiatement.
> - **Limites de débit intégrées à l'API** (`429` + `Retry-After`, §2.3), y compris sur
>   `/sso/introspect` ; `Cache-Control: no-store` sur toute réponse.
> - **Nouvelles causes de refus** à l'échange et au rafraîchissement : SSO désactivé sur
>   l'application (`invalid_grant`) ; déconnexion d'ETIC Members entre l'émission du code et
>   son échange (`invalid_grant`). `500 server_misconfigured` si la clé de signature manque
>   côté ETIC Members (§7).
> - **Les routes `/sso/*` refusent un jeton ou un code passé en query string** (`400
>   invalid_request`) : `token`, `access_token`, `id_token`, `refresh_token`, `code`,
>   `code_verifier`.
> - **Codes d'erreur distincts pour les deux `403` de `/api/ext/v1`** : `application_revoked`
>   (application révoquée) et `member_disabled` (membre désactivé), au lieu d'un `forbidden`
>   commun. Le statut et le message ne changent pas. Sur `GET /authorize` (navigation), seule
>   l'application révoquée répond `application_revoked` ; un membre désactivé ou un SSO non
>   activé y restent des `403 forbidden` (§3.2).
> - **`GET`/`PATCH /api/ext/v1/me` appliquent les mêmes contrôles que l'introspection** : un
>   jeton d'accès est refusé (`401`) après une déconnexion d'ETIC Members ou la désactivation du
>   SSO de l'application, alors qu'il était accepté jusqu'à son `exp` (§3.6).
>
> Historique : `1.4.0` `PATCH /api/ext/v1/me` (§3.10) · `1.3.0` URL d'autorisation servie par
> l'API · `1.2.0` jetons de rafraîchissement (§3.8) et `POST /sso/revoke` (§3.9) · `1.1.0`
> `GET /api/ext/v1/authz/permissions` (§4).

ETIC Members est la brique centrale d'authentification, d'identité et de droits du SI
d'ETIC. Une application interne (« satellite ») n'implémente **ni login, ni mots de passe,
ni RBAC** : elle délègue tout à ETIC Members et récupère, pour chaque utilisateur connecté,
son identité, ses mandats et ses permissions.

Ce document couvre **l'authentification** : comment une application prouve son identité
(identifiants d'application) et comment elle authentifie un utilisateur humain (SSO). Pour
**lire des données membres sans utilisateur connecté** (annuaire machine-à-machine), voir
`docs/etic-members-external/DIRECTORY_API.md`. Vue d'ensemble côté ETIC Members :
`ARCHITECTURE.md` §13.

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
  un navigateur. **Aucune origine satellite n'est autorisée en CORS** : seules les origines du
  SPA d'administration le sont, sur toute l'API. N'ajoutez **jamais** l'origine d'un
  satellite.
- **La révocation passe par l'introspection**, pas par l'expiration du jeton : introspectez
  à chaque requête (cache court de 30–60 s toléré). Le jeton d'accès est un JWT, mais **ne
  vous fiez pas à ses claims pour identifier l'utilisateur** : il ne porte ni e-mail ni nom
  (§3.5), seulement un libellé d'affichage figé à l'émission.
- **Prévoyez `429`.** L'API plafonne elle-même le débit de ses endpoints sensibles (§2.3) ;
  un `429` porte `Retry-After`, à respecter.
- **PKCE est disponible et recommandé** (§3.2) : un code d'autorisation intercepté ne vaut
  alors rien sans le `code_verifier` que seul votre backend détient.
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

1. **Déclarer l'application** : `code` (stable, snake_case : minuscules, chiffres et `_`,
   commençant par une lettre — ex. `mon_app` ; il préfixe toutes les permissions de l'app),
   nom, description.
2. Noter le **secret** affiché à la création : il n'est montré **qu'une seule fois** (seul
   son hash SHA-256 est stocké). La fenêtre propose aussi le bloc `.env` complet, prêt à
   coller côté satellite. En cas de perte ou de doute : bouton **« Régénérer le secret »**
   sur la ligne de l'application. **L'ancien secret reste accepté pendant 24 h** après la
   rotation (`APPLICATION_SECRET_OVERLAP_SECONDS`, l'échéance exacte est affichée dans la
   fenêtre et dans le champ `previous_secret_expires_at` de l'application) : le temps de
   redéployer le satellite sans coupure. Un seul ancien secret est conservé — une seconde
   rotation dans la fenêtre invalide le précédent immédiatement. Une révocation de
   l'application efface l'ancien secret (une réactivation ne le fait pas revivre) ; le secret
   courant, lui, est conservé : tant que l'application est révoquée il répond `403
   application_revoked`, et il fonctionne de nouveau si elle est réactivée. **En cas de
   fuite**, le bouton **« Invalider l'ancien
   secret »** (dans la fenêtre du nouveau secret, ou sur la ligne de l'application tant que
   l'échéance court) le coupe sur-le-champ : le satellite non mis à jour reçoit alors des
   `401`. L'usage de l'ancien secret est
   journalisé (`application.previous_secret_used`, au plus une trace par heure, par
   application et par processus API) : l'administrateur voit si le satellite a réellement
   basculé.
3. Pour le SSO (§3), depuis la **fiche de l'application** (carte « Connexion SSO ») : cocher
   **SSO activé** et renseigner les **URLs de retour** (une par ligne) ; la carte donne alors
   l'`ETIC_MEMBERS_AUTHORIZE_URL` à copier. La comparaison est **exacte** — `https://mon-app.etic-insa.com/auth/callback`
   n'autorise ni `…/auth/callback/` ni `…/auth/callback?x=1`. En production, HTTPS
   obligatoire, sauf pour `localhost` / `127.0.0.1` (dev d'un satellite contre l'instance
   déployée) ; hors production, `http` est accepté partout. Ni query ni fragment ; 20 URLs
   au plus.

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
ETIC_APP_CODE=mon_app
ETIC_APP_SECRET=<secret affiché à la création>
```

Réponses d'authentification d'application, valables sur **tous** les endpoints externes :

| Situation | Réponse |
|---|---|
| En-tête `X-Application-Code` ou `X-Application-Secret` absent (ou vide) | `401 unauthenticated` « Identification application requise. » |
| `code` inconnu **ou** secret invalide | `401 unauthenticated` — message uniforme « Identifiants d'application invalides. » : l'API ne dit pas si c'est le code ou le secret qui est faux |
| Application révoquée (`is_active = false`), **avec** un secret valide | `403 application_revoked` « Application révoquée. » — jamais dit à un appelant qui ne détient pas le secret |
| Jeton ou code passé en query string sur `/sso/*` (`token`, `access_token`, `id_token`, `refresh_token`, `code`, `code_verifier`) | `400 invalid_request` — tout voyage dans le corps JSON, jamais dans une URL |
| Trop de requêtes | `429` + `Retry-After` (§2.3) |

### 2.3 Limites de débit et en-têtes de réponse

L'API applique elle-même une limite de débit (fenêtre glissante d'une minute) sur les
endpoints joignables sans compte ou protégés par le seul secret d'application. Plafonds par
chemin : **par IP**, **global** (tous appelants confondus) et, sur `/api/ext/v1/*`, **par
application** :

| Chemin | Par IP / min | Par application / min | Global / min |
|---|---|---|---|
| `GET /api/v1/auth/sso/authorize` | 30 | — | 300 |
| `POST /api/ext/v1/sso/token` | 30 | 30 | 200 |
| `POST /api/ext/v1/sso/revoke` | 30 | 30 | 200 |
| `POST /api/ext/v1/sso/introspect` | 600 | 600 | 3000 |
| `GET /api/ext/v1/authz/permissions` | 120 | 120 | 600 |
| `GET /api/ext/v1/directory/members` | 60 | 60 | 300 |
| `GET /api/ext/v1/directory/officers`, `/reference` | 30 | 30 | 120 |

Sur `/api/ext/v1/*`, le plafond par application et le global ne comptent que les requêtes dont
les identifiants d'application sont valides : un appelant sans secret ne peut pas les remplir
et reçoit son `401`, pas un `429`. Le plafond par IP, lui, compte toute requête qu'il laisse
passer — y compris celles refusées ensuite par le plafond par application ou le global, qui
ont déjà coûté une vérification du secret. Une requête refusée par son IP n'est décomptée
nulle part ailleurs.

Le limiteur compare le **chemin exact** : un chemin absent de ce tableau n'est pas plafonné.
C'est le cas de `GET /api/ext/v1/directory/members/{id}` (le chemin varie avec l'id) et de
`GET`/`PATCH /api/ext/v1/me`, `PATCH /api/ext/v1/me/preferences` et
`GET /api/ext/v1/me/permissions`. Ne déduisez pas de cette
absence un usage libre : les mêmes consignes de cache et d'appel (pas de boucle serrée)
s'y appliquent.

Au-delà : `429` dans l'enveloppe standard, `error.code = "rate_limited"`,
`details.retry_after_seconds`, et l'en-tête HTTP `Retry-After` (secondes). Un satellite
appelle depuis une seule IP pour tous ses utilisateurs : les plafonds sont dimensionnés pour
borner une rafale, pas l'usage normal — l'introspection à chaque requête avec un cache de
30–60 s tient largement. Retentez après `Retry-After`, jamais en boucle serrée.

Toute réponse de l'API porte `Cache-Control: no-store` : ne mettez en cache ni jetons ni
réponses d'introspection au-delà de ce que ce document autorise (§3.4).

---

## 3. Authentifier un utilisateur (SSO)

> Nécessaire **uniquement** si des utilisateurs humains se connectent à votre application.
> Une application qui ne fait que lire des données (automatisation, génération de documents)
> n'a pas besoin de cette section : voir `docs/etic-members-external/DIRECTORY_API.md`.

### 3.1 Vue d'ensemble du flux

```
Navigateur                        ETIC Members                        Satellite (backend)
   │ 1. visite le satellite, pas de session
   │◄─ redirect ─────────────────────────────────────────────────────────┤
   │ 2. GET https://auth.etic-insa.com/api/v1/auth/sso/authorize?app=mon_app&redirect_uri=…&state=…
   │    (+ code_challenge & code_challenge_method=S256 si PKCE)
   ├──────────────────────────────►│ (cookie de session ETIC Members ; sinon détour par le
   │                               │  login de l'admin, puis retour ici — transparent pour vous)
   │ 3. 302 → https://mon-app…/auth/callback?code=<usage unique, ~60 s>&state=…
   ├────────────────────────────────────────────────────────────────────►│
   │                               │◄─ 4. POST /api/ext/v1/sso/token ────┤
   │                               │   (code + identifiants d'app        │
   │                               │    + code_verifier si PKCE)         │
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
    ?app=mon_app
    &redirect_uri=https://mon-app.etic-insa.com/auth/callback
    &state=<aléatoire, 16 à 512 caractères>
    &code_challenge=<BASE64URL(SHA-256(code_verifier)), 43 à 128 caractères>   (optionnel — PKCE)
    &code_challenge_method=S256                                                 (avec code_challenge)
```

| Paramètre | Règle |
|---|---|
| `app` | le `code` de l'application |
| `redirect_uri` | **exactement** une des URLs de retour enregistrées (§2.1) |
| `state` | **obligatoire**, aléatoire, **16 à 512 caractères** — absent ou plus court : `422`, sans redirection. C'est l'anti-CSRF du callback : un `state` trivial ne protège rien |
| `code_challenge` | optionnel — PKCE (RFC 7636) : `BASE64URL(SHA-256(code_verifier))` sans `=`, 43 à 128 caractères de `[A-Za-z0-9._~-]` (`422` sinon). Le `code_verifier` (43 à 128 caractères du même alphabet, aléatoire) reste côté backend et sera envoyé à l'échange (§3.3) |
| `code_challenge_method` | `S256`, **obligatoire dès que `code_challenge` est présent** et interdit sans lui. `plain` (ou toute autre méthode ≠ `S256`) — ou une méthode absente avec un challenge — répond `400 invalid_request` : il lierait le code à une valeur visible dans la redirection. Une valeur de plus de 5 caractères est refusée en `422` |
| `prompt` | optionnel — `select_account` (seule valeur, `422` sinon) : faire choisir le compte, même si un seul est connecté. C'est ainsi qu'un utilisateur passe d'un compte à l'autre, ou en connecte un de plus, depuis votre application |

C'est un endpoint de l'**API** (une navigation, réponses `302`) : il lit la session ETIC
Members dans un cookie que le login de l'admin a posé, sans dépendre de l'interface
d'administration. Si l'utilisateur n'a pas de session, ETIC Members l'envoie se connecter
(Google) puis le ramène ici de lui-même ; dans tous les cas il finit redirigé vers
`redirect_uri` avec `code` et `state` (le `state` est renvoyé tel quel). **Il n'y a pas
d'autre URL d'autorisation** : l'ancienne page `https://admin.etic-insa.com/authorize` a été
supprimée.

**Plusieurs comptes.** Un navigateur peut être connecté à plusieurs comptes ETIC Members. Dans
ce cas, l'utilisateur choisit celui qui ouvre votre application avant d'y être ramené. Le choix
ne vaut que pour elle : une autre application peut rester ouverte sous un autre compte. Pour en
changer, envoyez-le sur `/authorize` avec `prompt=select_account`, en gardant votre session
jusqu'au callback — s'il renonce en route, il retrouve l'application telle quelle. Au
callback, le `member.id` peut donc différer de celui de la session en place : remplacez-la
entièrement, et révoquez l'ancienne chaîne de rafraîchissement (§3.9).

**PKCE, pourquoi l'adopter.** Sans PKCE, un code intercepté entre la redirection et le
callback (journal de proxy, historique, extension) suffit à quiconque détient aussi les
identifiants d'application. Avec PKCE, le code n'est échangeable qu'avec le `code_verifier`
que seul votre backend a généré. Générez un `code_verifier` par tentative (à côté du `state`,
en session), dérivez le `code_challenge`, et présentez le `code_verifier` à l'échange. Un
code émis avec un challenge **exige** le verifier ; un code émis sans challenge ignore un
verifier envoyé par erreur.

Réponses de `/authorize` **sans** redirection vers `redirect_uri` (elles s'affichent dans le
navigateur de l'utilisateur, en JSON — l'API ne redirige jamais vers une URI non validée) :

| Situation | Réponse |
|---|---|
| `app` inconnue | `404` |
| application révoquée | `403 application_revoked` |
| SSO non activé sur l'application | `403 forbidden` |
| `redirect_uri` non enregistrée | `400 invalid_redirect_uri` |
| `state` absent ou hors de 16–512 caractères ; `code_challenge` mal formé ; `code_challenge_method` de plus de 5 caractères | `422` |
| `code_challenge_method` ≠ `S256`, ou l'un des deux paramètres PKCE sans l'autre | `400 invalid_request` |
| membre **désactivé** avec une session ETIC Members | `403 forbidden` « Compte désactivé. » (pas de `member_disabled` ici : ce code est propre à `/api/ext/v1`) |
| navigateur qui bloque les cookies (session impossible à lire, même après login) | `302` vers `https://admin.etic-insa.com/login?error=sso_cookie_unavailable`, où l'admin affiche l'explication — pas de boucle, pas de JSON |
| trop de requêtes | `429` (§2.3) |

Une session ETIC Members expirée ou fermée n'est pas une erreur : l'utilisateur est simplement
envoyé se reconnecter, puis ramené ici.

> Si des informations obligatoires du profil du membre manquent (civilité, nom, prénom,
> téléphone, date de naissance — ou rôle pour un compte fonctionnel) et que le membre peut lire
> et enregistrer son profil (`eticmembers.profile.read`, et `eticmembers.profile.update` ou
> `eticmembers.members.manage`), ETIC Members affiche
> d'abord une fenêtre de complétion de profil, pour le compte qui ouvre votre application et lui
> seul s'il y en a plusieurs : la redirection n'a lieu qu'après
> « Sauvegarder » ou « Ignorer ». Rien à faire côté satellite — le flux reste identique,
> seulement différé.

### 3.3 Échanger le code (backend satellite)

Vérifier d'abord que le `state` reçu correspond à celui émis. Puis, **avant expiration du
code** (usage unique, courte durée de vie, ≈ 60 s) :

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/token \
  -H "X-Application-Code: mon_app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"code": "<code reçu>", "redirect_uri": "https://mon-app.etic-insa.com/auth/callback",
       "code_verifier": "<si PKCE : le verifier généré en §3.2>"}'
```

Réponse `200` :

```json
{
  "access_token": "<JWT, aud=mon_app, ~1 h>",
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
redirect_uri}` reste accepté tel quel. Un corps qui porte à la fois `code` et `refresh_token`
sans `grant_type` est refusé (`422`) plutôt que deviné ; `code` fait au plus 256 caractères.

Le même `400 invalid_grant` couvre, sans distinction dans la réponse (la raison est dans
l'audit d'ETIC Members) : code inconnu ou déjà utilisé, expiré, émis pour une autre
application, `redirect_uri` différente, **SSO désactivé sur l'application entre-temps**,
**`code_verifier` absent ou faux** pour un code émis avec un challenge, et **déconnexion
d'ETIC Members entre l'émission du code et son échange** (le code fige la génération de
session du membre ; « Se déconnecter » dans l'admin l'invalide). Réaction unique : relancer
`/authorize`. Un membre désactivé est le seul cas distinct : `403`.

`refresh_token` sert à prolonger la session sans repasser par le navigateur (§3.8) ;
`refresh_expires_in` est le nombre de secondes avant l'**expiration absolue** de la session
(30 jours par défaut, jamais prolongée par les rafraîchissements).

### 3.4 Valider le jeton à chaque requête (introspection)

```bash
curl -X POST https://auth.etic-insa.com/api/ext/v1/sso/introspect \
  -H "X-Application-Code: mon_app" \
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
  "permissions": ["mon_app.stock.read", "mon_app.stock.manage"],
  "is_superadmin": false,
  "exp": 1760000000,
  "app_code": "mon_app"
}
```

ou `{"active": false}` — sans autre détail, quelle que soit la cause (jeton expiré/forgé,
jeton d'une autre app, membre désactivé, membre déconnecté d'ETIC Members, **SSO désactivé sur
votre application**…). L'endpoint n'est volontairement **pas un oracle** de validité. Dans ce
cas : rafraîchir (§3.8) si un `refresh_token` valide est en session, sinon détruire la session
satellite et repasser par `/authorize` (silencieux si la session ETIC Members/Google est encore
ouverte).

Les seules réponses non-`200` : `401`/`403` d'identifiants d'application (§2.2), `400
invalid_request` si le jeton est passé en **query string** (§2.2 — le jeton voyage dans le
corps, jamais dans une URL), `422` si le corps ne porte pas de `token` ou un `token` vide,
`429` (§2.3), et `500
server_misconfigured` si la clé de signature SSO manque côté ETIC Members (une panne
opérateur, pas une session révoquée — ne purgez pas la session, réessayez plus tard).

**Cache** : 30 à 60 secondes maximum, jamais au-delà de `exp`. Ce cache borne le délai de
révocation. Coalescez les introspections concurrentes d'un même jeton (une seule requête en
vol, les autres attendent son résultat) : c'est ce qui vous garde loin du plafond de 600
introspections/min (§2.3) sur une page qui déclenche plusieurs appels API.

**Autorisations** : décidées à partir de `permissions` (codes plats — ex. la liste contient
`mon_app.stock.manage`). `is_superadmin` signale un superadministrateur ETIC Members : ses
permissions sont déjà développées dans la liste, le wildcard `*` n'apparaît jamais. Prévoir
le cas `permissions: []` : tout membre actif peut se connecter, l'identité ne confère aucun
droit en soi.

> **Quelles permissions une application voit-elle ?** Uniquement **ses propres** codes
> (préfixés par son `code`). Pour qu'elle *voie* un droit d'un autre préfixe (ex.
> `eticmembers.members.read`), il faut le rattacher explicitement à l'application (carte
> **« Droits rattachés »** de sa fiche). Sans rattachement, les codes des autres applications ne sont jamais
> exposés.

### 3.5 Afficher le nom d'un membre (`display_name`)

Toute réponse qui identifie un membre (`/sso/token`, `/sso/introspect`, `/me`, et l'annuaire,
qui le sert par défaut sans `fields` ou sur `fields=display_name`) porte un champ
**`display_name`** : le libellé prêt à afficher,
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

Le jeton d'accès porte le même libellé dans son claim OIDC **`name`** — et c'est **le seul
claim d'identité** qu'il transporte : ses claims sont `iss` (`etic-members-sso`), `aud` (votre
`code`), `iat`, `exp`, `sub` (le `member_id`), `tv` (génération de session, usage interne),
`name` et `jti`. **Ni `email`, ni `given_name`, ni `family_name`** : un JWT n'est que du
base64 et celui-ci transite par votre store de session et vos journaux. L'e-mail et les noms
viennent de la réponse de `/sso/token` (§3.3) et de l'introspection (§3.4). `name` est
**figé à l'émission** ; l'introspection relit le membre en base — c'est elle qui reflète un
changement de nom ou de rôle. Ne vérifiez pas la signature vous-même : la clé n'est pas
publiée, l'introspection est la seule validation.

### 3.6 Profil enrichi (mandats, pôles, groupes)

```
GET /api/ext/v1/me              en-têtes : X-Application-Code, X-Application-Secret,
GET /api/ext/v1/me/permissions              Authorization: Bearer <access_token>
```

`GET /me` renvoie le profil réduit, les groupes effectifs, `current_mandate` (année, poste,
catégorie, pôle du membre, `null` s'il n'a pas de mandat cette année — pour le mandat en cours
d'ETIC et ses dates : `GET /mandates/current`, `DIRECTORY_API.md` §3.6), l'historique
`mandates` (plus ancien d'abord), les permissions filtrées — la même liste que l'introspection
— et les `preferences` d'interface du membre. `GET /me/permissions` est la variante légère (juste `member_id`,
`permissions`, `is_superadmin`) pour re-vérifier fréquemment un droit.

**Préférences d'interface partagées.** `preferences.theme` (`system`, `light` ou `dark`) est
enregistré sur le compte ETIC Members : toutes les applications de la suite et l'admin d'ETIC
Members lisent la même valeur. Appliquez-le à l'ouverture de session ; quand l'utilisateur
change de thème dans votre interface, relayez-le :

```bash
curl -X PATCH https://auth.etic-insa.com/api/ext/v1/me/preferences \
  -H "X-Application-Code: mon_app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Authorization: Bearer <access_token du membre>" \
  -H "Content-Type: application/json" \
  -d '{"theme": "dark"}'
```

Le jeton du membre suffit, sans scope : il désigne le compte écrit (le sien, jamais un autre),
et un choix d'affichage n'ouvre ni ne révèle rien. Réponse `200` `{ "theme": "dark" }` ; un
corps vide ne change rien ; une valeur ou un champ inconnus répondent `422`. Les `401` et
`403` sont ceux de `GET /me`. L'écriture n'est pas journalisée dans l'audit, comme dans
l'admin.

Le jeton est validé exactement comme à l'introspection : signature, audience, expiration,
SSO activé sur l'application, membre présent, et génération de session (`tv`). Une
déconnexion d'ETIC Members ou la désactivation du SSO de l'application rendent donc le jeton
inutilisable ici aussi, sans attendre `exp`. Réponses : `401 unauthenticated` « Jeton
applicatif invalide. » pour un jeton refusé (le détail n'est pas donné, comme à
l'introspection) ; `401 unauthenticated` aussi, avec un message propre, quand l'en-tête manque
(« En-tête Authorization manquant. »), est mal formé (« En-tête Authorization invalide. ») ou
quand un jeton est passé en query string (`token`, `access_token`, `id_token` : « Token
transmis dans l'URL refusé. » — un `401` ici, pas le `400` des routes `/sso/*`) ; `403 member_disabled` si le membre est désactivé ; `500
server_misconfigured` si la clé de signature manque côté ETIC Members.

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
  -H "X-Application-Code: mon_app" \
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

- **Fenêtre de grâce de 10 s.** Deux requêtes parallèles d'un même onglet arrivent souvent
  avec le *même* ancien jeton (elles lisent le même cookie). Pendant 10 s après sa
  consommation, représenter ce jeton rend **exactement la même réponse** que la première
  fois (même jeton d'accès, même nouveau `refresh_token`) : aucune des deux ne déconnecte
  l'utilisateur. Au-delà de 10 s, c'est un rejeu, et la chaîne est révoquée. (Était 30 s en
  `1.x` : des requêtes parallèles partent ensemble, pas à des secondes d'écart, et chaque
  seconde de grâce est une seconde pendant laquelle un jeton volé puis rejoué n'est pas
  détecté.)
- **La grâce n'est pas une stratégie.** Elle rattrape une course, elle ne remplace pas un
  verrou. Consigne : **rafraîchir de façon proactive avant `exp`** (par exemple à `exp - 5
  min`, ou dès qu'une introspection rend `active: false` alors que le rafraîchissement est
  encore valable), **sous verrou** (un seul rafraîchissement en vol par session : mutex en
  mémoire, verrou de ligne, ou file), et **une seule fois** par jeton. Ne rafraîchissez
  jamais « à chaque requête ».

**Ce qui coupe une session.** Le rafraîchissement échoue (`400 invalid_grant`, sans autre
détail — la raison est dans l'audit d'ETIC Members) quand le jeton est inconnu, expiré,
révoqué, émis pour une autre application, rejoué hors grâce ; quand le **SSO a été désactivé
sur votre application** ; quand le membre est désactivé ; et quand il s'est **déconnecté
d'ETIC Members** (« Se déconnecter » dans l'admin invalide toutes ses sessions, satellites
comprises). Dans les trois derniers cas la chaîne entière est révoquée dans le même geste.
Réaction : détruire la session satellite et repasser par `/authorize`. L'introspection (§3.4) reste le point de révocation à chaque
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
  -H "X-Application-Code: mon_app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"token": "<refresh_token>"}'
```

Réponse : **toujours `200`**, que le jeton soit valide, inconnu, expiré ou déjà révoqué —
l'endpoint n'est pas un oracle. Un jeton d'une autre application est ignoré. `/sso/revoke`
ne coupe que la chaîne de rafraîchissement : le jeton d'accès en cours reste actif à
l'introspection jusqu'à son `exp` (au plus une heure), sauf désactivation du membre,
déconnexion d'ETIC Members (§3.8) ou désactivation du SSO sur l'application. Détruisez la
session satellite dans le même geste.

### 3.10 Après l'échange : inscrire l'identifiant HubSpot du membre

Si votre application connaît l'**identifiant d'utilisateur HubSpot** de la personne qui vient
de se connecter (le `userId` des requêtes signées d'une carte CRM), inscrivez-le dans
l'annuaire au moment du liage : le rapprochement par `hubspot_id`
(`DIRECTORY_API.md`, `?hubspot_id=`) devient alors réel pour tous les satellites, et vous
pouvez abandonner le rapprochement par e-mail — donc le scope
`eticmembers.directory.contact`.

```bash
curl -X PATCH https://auth.etic-insa.com/api/ext/v1/me \
  -H "X-Application-Code: mon_app" \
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
| `403` | application sans le scope, ou compte fonctionnel (champ réservé aux personnes), ou membre désactivé (`member_disabled`) | — |
| `422` | format invalide : l'identifiant d'utilisateur HubSpot est **numérique** ; jamais un identifiant de contact ni un e-mail | corriger l'appel |
| `401` | jeton utilisateur absent, expiré, émis pour une autre application, ou révoqué (membre déconnecté d'ETIC Members, SSO désactivé sur l'application) | ne pas lier ; relancer `/authorize` si l'utilisateur est encore là |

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
  -H "X-Application-Code: mon_app" \
  -H "X-Application-Secret: $ETIC_APP_SECRET" \
  --data-urlencode "member_id=8f1c…"
```

Réponse `200` :

```json
{
  "member_id": "8f1c…",
  "status": "active",
  "permissions": ["mon_app.stock.read", "mon_app.stock.manage"],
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
pour l'introspection) reste la bonne pratique. Les lectures ne sont pas journalisées dans
l'audit d'ETIC Members.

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
| Requête | `grant_type` | `"authorization_code"` \| `"refresh_token"` | optionnel ; absent = `authorization_code` (corps historique), ou `refresh_token` si seul `refresh_token` est fourni ; `code` **et** `refresh_token` sans `grant_type` → `422` |
| | `code` | string (≤ 256) | `authorization_code` : le code reçu au callback |
| | `redirect_uri` | string | `authorization_code` : **identique octet pour octet** à celui de `/authorize` |
| | `code_verifier` | string, 43–128 car. de `[A-Za-z0-9._~-]` | `authorization_code` : **requis** si `/authorize` a reçu un `code_challenge` (`invalid_grant` sinon) ; ignoré pour un code émis sans challenge ; hors de ce format → `422`, même pour un code émis sans challenge |
| | `refresh_token` | string (≤ 512) | `refresh_token` : le jeton reçu à l'échange ou au dernier rafraîchissement |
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
| Requête | `token` | string (non vide) | le `access_token` — dans le corps JSON uniquement (`?token=` en query → `400 invalid_request` ; absent ou vide → `422`) |
| Réponse `200` | `active` | bool | **seul champ garanti** |
| | (si `active`) | | `member_id`, `email`, `display_name`, `first_name?`, `last_name?`, `status`, `permissions[]`, `is_superadmin`, `exp`, `app_code` |

**`GET /api/v1/auth/sso/authorize`** (navigation navigateur, cf. §3.2)

| | Champ | Type | Note |
|---|---|---|---|
| Query | `app` | string | le `code` de l'application |
| | `redirect_uri` | string | URL de retour enregistrée, comparaison exacte |
| | `state` | string, 16–512 car. | **obligatoire**, renvoyé tel quel au callback |
| | `code_challenge` | string, 43–128 car. de `[A-Za-z0-9._~-]` | optionnel (PKCE S256) |
| | `code_challenge_method` | `"S256"` | obligatoire avec `code_challenge`, interdit sans |
| | `prompt` | `"select_account"` | optionnel : faire choisir le compte |
| Réponse | `302` | | vers `redirect_uri?code=…&state=…` (ou vers le login / le profil de l'admin d'abord) |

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
`permissions[]`, `is_superadmin`, `preferences { theme }`. Un `mandate` = `{ mandate_year,
position {code, name, category, is_board}, pole {code, name} }`.

**`PATCH /api/ext/v1/me/preferences`** (identifiants d'application + Bearer, sans scope, §3.6)

| | Champ | Type | Note |
|---|---|---|---|
| Requête | `theme` | string, facultatif | `system` \| `light` \| `dark` ; tout autre champ → `422` |
| Réponse `200` | `theme` | string | la valeur enregistrée |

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
  refuse, `400 invalid_request` sur toutes les routes `/sso/*`). Transport TLS uniquement. Le
  `refresh_token` vaut une session de 30 jours : côté serveur uniquement, jamais dans un
  cookie lisible par du script, révoqué à la déconnexion (§3.9). Le `access_token` non plus
  n'a rien à faire dans un cookie signé mais non chiffré : une session **opaque côté serveur**
  (identifiant de session → jetons en base ou en mémoire) est la forme attendue.
- **`state`** : obligatoire, aléatoire, 16 à 512 caractères, vérifié au callback en
  comparaison à temps constant et consommé (usage unique, avec une durée de vie courte) —
  c'est l'anti-CSRF du flux.
- **PKCE** (§3.2) : recommandé. Un `code_verifier` par tentative, jamais réutilisé.
- **`redirect_uri`** : la valeur envoyée à `/authorize` et celle envoyée à `/sso/token`
  doivent être identiques octet pour octet.
- **Ne jamais appeler `/api/ext/v1` depuis un navigateur** : aucune origine satellite n'est
  autorisée en CORS ; seules les origines du SPA d'administration le sont, sur toute l'API. Une
  telle tentative est le symptôme d'un secret exposé. N'ajoutez jamais l'origine d'un
  satellite.
- **Rotation du secret** : l'admin ETIC Members permet une rotation sans coupure (24 h de
  recouvrement, §2.1). En cas de fuite avérée : rotation puis **« Invalider l'ancien
  secret »**, qui coupe l'ancien sur-le-champ.
- Les limites de débit sont appliquées par l'API elle-même (§2.3) ; un `limit_req`
  nginx/Traefik en amont reste possible mais n'est plus nécessaire.

---

## 7. Récapitulatif des erreurs

| Situation | Réponse | Réaction du satellite |
|---|---|---|
| En-têtes d'identifiants d'app absents | `401 unauthenticated` « Identification application requise. » | vérifier la config |
| `code` inconnu ou secret faux (indistinguables) | `401 unauthenticated` « Identifiants d'application invalides. » | vérifier la config, alerter |
| App révoquée (`is_active=false`), secret valide | `403 application_revoked` « Application révoquée. » | contacter l'admin ETIC Members |
| Trop de requêtes | `429 rate_limited` + `Retry-After` | attendre `Retry-After`, ne pas boucler |
| `GET /authorize` : `app` inconnue | `404` (page JSON, pas de redirection) | corriger `ETIC_APP_CODE` |
| `GET /authorize` : app révoquée | `403 application_revoked` (page JSON) | contacter l'admin ETIC Members |
| `GET /authorize` : SSO non activé sur l'app | `403 forbidden` (page JSON) | contacter l'admin ETIC Members |
| `GET /authorize` : `redirect_uri` non enregistrée | `400 invalid_redirect_uri` (page JSON) | enregistrer l'URL exacte (§2.1) |
| `GET /authorize` : `state` absent / hors 16–512, `code_challenge` mal formé, `code_challenge_method` de plus de 5 caractères | `422` (page JSON) | corriger l'appel |
| `GET /authorize` : PKCE `plain` (ou toute méthode ≠ `S256`), ou `code_challenge` sans `code_challenge_method` (et inversement) | `400 invalid_request` (page JSON) | n'envoyer que S256, les deux paramètres ensemble |
| `GET /authorize` : membre désactivé avec une session | `403 forbidden` « Compte désactivé. » (page JSON) | — (l'utilisateur voit le refus) |
| `GET /authorize` : cookies bloqués par le navigateur | `302` vers `…/login?error=sso_cookie_unavailable` | — (l'admin affiche l'explication) |
| Code expiré / rejoué / d'une autre app / `redirect_uri` différente / SSO désactivé / `code_verifier` absent ou faux / membre déconnecté d'ETIC Members depuis l'émission | `400 invalid_grant` | relancer `/authorize` |
| Membre désactivé à l'échange, ou sur `/me` | `403 member_disabled` | afficher « compte désactivé » |
| `/me` : jeton expiré, forgé, d'une autre app, ou révoqué (déconnexion d'ETIC Members, SSO désactivé) | `401` « Jeton applicatif invalide. » | rafraîchir (§3.8) ou relancer `/authorize` |
| `/me` : en-tête `Authorization` absent ou mal formé, ou jeton passé en query string | `401` (message propre à chaque cas, §3.6 — pas de `400` ici) | envoyer `Authorization: Bearer <access_token>` |
| Jeton invalide/expiré/révoqué à l'introspection, ou SSO désactivé sur l'app | `200 {"active": false}` | rafraîchir (§3.8) si un `refresh_token` valide est en session, sinon purger la session et relancer `/authorize` |
| Jeton ou code passé en query string sur `/sso/*` | `400 invalid_request` | tout envoyer dans le corps JSON |
| Rafraîchissement refusé (jeton inconnu / expiré / révoqué / d'une autre app / rejoué hors grâce, SSO désactivé, membre désactivé ou déconnecté) | `400 invalid_grant` | purger la session, relancer `/authorize` |
| Corps de `/sso/token` incohérent avec le grant (`code` sans `redirect_uri`, `refresh_token` absent, `code` + `refresh_token` sans `grant_type`…) | `422` | corriger l'appel |
| Clé de signature SSO absente côté ETIC Members (`/sso/token`, `/sso/introspect`, `GET`/`PATCH /me`, `PATCH /me/preferences`, `/me/permissions`) | `500 server_misconfigured` | ne pas purger la session ; réessayer plus tard, alerter l'admin ETIC Members |
| `/sso/revoke`, quel que soit le jeton | `200` | rien : détruire la session satellite |
| `PATCH /me` : le membre porte déjà une autre valeur / la valeur est prise par un autre membre | `409` (`hubspot_id_already_set` / `hubspot_id_taken`) | continuer sans lier ; un admin tranche |
| `PATCH /me` sans le scope `eticmembers.directory.link`, ou compte fonctionnel | `403` | contacter l'admin ETIC Members / ne pas lier un compte fonctionnel |
| Application sans le scope `eticmembers.authz.read` | `403` | contacter l'admin ETIC Members |
| `member_id` inconnu sur `/authz/permissions` | `404` | la liaison locale est périmée : reliez le compte |
| Membre désactivé sur `/authz/permissions` | `200`, `permissions: []` | afficher « compte désactivé » |

Toutes les erreurs suivent l'enveloppe standard `{"error": {"code", "message", "details"}}`,
`details` toujours présent (`{}` s'il est vide)
(sauf l'introspection et la révocation, toujours `200`). Chaque connexion (jeton délivré
à l'échange du code) et chaque rejeu détecté sont journalisés dans l'audit
d'ETIC Members avec l'application concernée. Les rafraîchissements réussis laissent une trace
par (application, membre) par fenêtre glissante de 24 h et par processus API. Les échecs sont
dédupliqués sur 2 min : ceux de l'échange par (application, raison), ceux du rafraîchissement
par (application, membre, chaîne de rafraîchissement, raison) — y compris quand l'échec
révoque la chaîne. Les échecs d'introspection (`sso.introspection_failed`) le sont par
(application, raison) sur 30 min. Un satellite qui rejoue un jeton mort en boucle laisse donc
une trace datée, pas une ligne par tentative.


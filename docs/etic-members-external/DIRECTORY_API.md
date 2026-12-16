# Lire les données membres via l'annuaire (API externe)

> **v1.2.0** — 2026-12-16 · toute `1.2.x` décrit le même contrat
>
> `1.2.0` : ajout **non cassant** de `GET /mandates/current` (§3.6) : le mandat en cours d'ETIC
> (année et dates de début et de fin), calculé par ETIC Members à partir de sa date de bascule.
> Même scope `eticmembers.directory.read`, aucune donnée personnelle. Le reste est inchangé.
>
> `1.1.1` : limiteur de débit durci, **contrat inchangé** (même `429`) : un plafond par
> application s'ajoute, et le global ne compte plus que les requêtes aux identifiants valides
> (`AUTHENTICATION.md` §2.3). Des appelants sans secret ne peuvent plus faire refuser les vôtres.
>
> `1.1.0` : ajout **non cassant** du paramètre `seats` sur `GET /directory/officers` (§3.1),
> pour ne récupérer que certains sièges. Sans lui, la réponse est inchangée (les trois sièges).
>
> `1.0.2` : documentation alignée sur le code, **contrat inchangé**. Précisions : exemples de
> `code` d'application en snake_case (`mon_app`) ; `display_name` fait partie des champs par
> défaut ; aucun filtre ne déclenche de `403` (`search` ignore l'e-mail sans le scope contact) et
> forme des `403` (scope manquant / champ hors scope) ; format de `mandate_year` ; héritage du
> filtre `group` toujours évalué sur l'année courante ; erreurs de `GET /directory/members/{id}`
> (chemin non soumis au limiteur de débit) ; messages des `401` ; trace d'audit plafonnée par
> 24 h glissantes (depuis le 2026-09-16).
>
> `1.0.1` : correction des renvois vers `AUTHENTICATION.md` (même dossier) et précision de la
> forme du `429` — le contrat de l'annuaire est inchangé.

L'annuaire permet à une application (automatisation, génération de documents, script…) de
récupérer des ensembles précis de **données membres** en machine-à-machine, **sans
utilisateur connecté** : seuls les identifiants d'application suffisent. C'est le pendant
« lecture de données » de `docs/etic-members-external/AUTHENTICATION.md` (qui, lui, couvre
la connexion des utilisateurs via SSO). Le SSO n'a **pas** besoin d'être activé pour utiliser l'annuaire.

---

## 0. À lire en premier (résumé pour intégrateur / agent)

- **Ce n'est PAS un accès base de données.** Aucune connexion SQL, aucune `DATABASE_URL` :
  uniquement des requêtes HTTPS `GET` vers `https://auth.etic-insa.com/api/ext/v1/directory`,
  portant les deux en-têtes d'application. Pourquoi c'est un invariant : voir
  `AUTHENTICATION.md` §1 (même dossier).
- **Authentification = les deux en-têtes d'application** (`X-Application-Code` /
  `X-Application-Secret`), sur chaque appel. Aucun jeton utilisateur ici. Enregistrement de
  l'app et obtention des identifiants : `AUTHENTICATION.md` §2.
- **Trois scopes** gouvernent ce qui est lisible ; par défaut on ne voit que le socle, et
  **jamais** l'e-mail, le téléphone ni `has_photo` sans les demander explicitement (§2).
- **Lecture seule, rate-limitée (sauf `GET /directory/members/{id}` et sa photo, §3.3,
  §3.5), journalisée.**
  Paginez, mettez en cache ce qui change rarement, et demandez uniquement les champs
  nécessaires.
- **Arbre de décision rapide :**
  - besoin des dirigeants actuels (président / secrétaire général / trésorier) →
    `GET /directory/officers` (`seats=` pour n'en demander que certains)
  - besoin d'une liste filtrée de membres → `GET /directory/members`
  - un membre précis par son id → `GET /directory/members/{id}`
  - sa photo de profil → `GET /directory/members/{id}/photo` (scope photo)
  - les valeurs de filtres disponibles (pôles, postes, catégories, statuts) →
    `GET /directory/reference`
  - le mandat en cours d'ETIC et ses dates (indépendamment de tout membre) →
    `GET /mandates/current`

---

## 1. Prérequis

1. **Enregistrer l'application** et obtenir ses identifiants — voir `AUTHENTICATION.md`
   §2. Le SSO peut rester désactivé.
2. **Rattacher les scopes** nécessaires à l'application (ci-dessous).
3. Chaque requête porte : `X-Application-Code`, `X-Application-Secret`.

```
ETIC_MEMBERS_API=https://auth.etic-insa.com
ETIC_APP_CODE=mon_app
ETIC_APP_SECRET=<secret affiché à la création>
```

---

## 2. Scopes et champs

L'accès est découpé en trois **scopes**, à rattacher à l'application depuis l'admin (carte
« Droits rattachés » de la fiche de l'application). Le rattachement d'une permission à une
application exige `eticmembers.access.manage` ; ces scopes étant des permissions cœur
(`is_system`), leur rattachement exige en plus `eticmembers.critical.manage` :

| Scope | Champs ouverts |
|---|---|
| `eticmembers.directory.read` | `id`, `first_name`, `last_name`, `display_name`, `gender`, `status`, `account_type`, `role`, `position`, `pole`, `mandate_year`, `slack_id`, `hubspot_id` |
| `eticmembers.directory.contact` | `email`, `phone` |
| `eticmembers.directory.photo` | `has_photo` (booléen) ; ouvre aussi `GET /directory/members/{id}/photo` (§3.5) |

Le paramètre `fields=` (liste CSV) choisit les champs retournés :

- **Sans `fields`** : seuls les champs de `directory.read` sont servis — **même si** l'app
  détient les scopes contact ou photo. L'e-mail, le téléphone et `has_photo` ne sont renvoyés
  que **demandés explicitement** (ces niveaux restent opt-in).
- **Champ inconnu** → `422` (`details.unknown_fields`, `details.allowed_fields`). **Champ hors
  scope** → `403 forbidden` explicite (jamais d'omission silencieuse ; `details.fields` liste les
  champs refusés, `details.required_permissions` les scopes manquants).
- Dans la réponse, une **clé absente** = « non demandé » ; un champ **demandé mais vide** =
  `null` explicite. Les deux se distinguent volontairement.

> Les champs sensibles (`google_sub`, jetons, date de naissance, URLs média, horodatages
> admin…) ne sont **jamais** atteignables par l'annuaire, quels que soient les scopes : la
> liste ci-dessus est exhaustive. (Hors annuaire, `GET /api/ext/v1/me`, sous jeton du membre,
> expose sa propre `profile_picture_url` : `AUTHENTICATION.md` §5.)

> **Pour afficher un membre, utilisez `display_name`** : le libellé prêt à afficher calculé
> par ETIC Members (personne : « Prénom Nom » ; compte fonctionnel : son `role` ; sinon
> l'e-mail), servi par défaut (sans `fields`) et jamais vide ; si vous passez `fields`,
> incluez-le. Même règle et même champ que dans le
> SSO (`AUTHENTICATION.md` §3.5) — concaténer `first_name` + `last_name` afficherait une
> chaîne vide sur un compte fonctionnel, qui n'a ni prénom ni nom.

Les objets `position` et `pole` décrivent le poste tenu **sur l'année de mandat visée par la
requête** (paramètre `mandate_year`, défaut : année courante). `position` =
`{code, name, category, is_board}` ; `pole` = `{code, name}`.

---

## 3. Endpoints

Tous en lecture seule, préfixe `/api/ext/v1`, scope minimal `eticmembers.directory.read` — sauf
la photo, qui exige `eticmembers.directory.photo` seul.

| Méthode & chemin | Rôle |
|---|---|
| `GET /directory/officers` | président / secrétaire général / trésorier de l'année courante (siège vacant = `null`) |
| `GET /directory/members` | liste paginée filtrable (enveloppe `Paginated` : `items`, `total`, `limit`, `offset`) |
| `GET /directory/members/{id}` | un membre précis (ex. un `member_id` issu de l'introspection SSO) |
| `GET /directory/members/{id}/photo` | sa photo de profil (§3.5) |
| `GET /directory/reference` | référentiels filtrables : pôles, postes, catégories, statuts |
| `GET /mandates/current` | mandat en cours d'ETIC : `mandate_year`, `start`, `end` (§3.6) |

### 3.1 `GET /directory/officers`

Renvoie `mandate_year` et les **sièges demandés** parmi `president`, `secretary_general`,
`treasurer` — les trois par défaut. Chaque siège demandé est un membre (mis en forme par
`fields`) ou `null` s'il est vacant ; un siège **non demandé est absent** de la réponse (même
convention que `fields` : clé absente = non demandée, `null` = demandée mais vide).

| Param | Valeurs | Défaut | Note |
|---|---|---|---|
| `seats` | liste séparée par des virgules de `president`, `secretary_general`, `treasurer` | les trois | ordre et doublons indifférents ; valeur vide = défaut ; siège inconnu → `422` (`details.unknown_seats`, `details.allowed_seats`) |
| `fields` | voir §2 | voir §2 | s'applique à chaque siège renvoyé |

```bash
curl -H "X-Application-Code: mon_app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/officers?fields=first_name,last_name,gender,position"

# Seulement le président et le secrétaire général :
curl -H "X-Application-Code: mon_app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/officers?seats=president,secretary_general&fields=first_name,last_name"
# → {"mandate_year": "2026-2027", "president": {...}, "secretary_general": {...}}
```

> **Attention — « dirigeants » ≠ « tout le CA ».** Cet endpoint ne couvre que les trois
> postes du bureau. Le Conseil d'administration compte une catégorie de plus (`board`, en
> plus de `president` / `secretary_general` / `treasurer`). Pour obtenir **l'ensemble du
> CA**, utilisez `GET /directory/members` en filtrant par `position_category` (une valeur
> par appel) ou par `group` si un groupe regroupe tout le CA dans votre configuration RBAC.

### 3.2 `GET /directory/members`

Liste paginée. Réponse : `{ "items": [...], "total": N, "limit": L, "offset": O }`.

Filtres (query params) :

| Param | Valeurs | Défaut | Note |
|---|---|---|---|
| `status` | `active`, `alumni`, `disabled`, `all` | `active` | `all` lève le filtre actif-seul |
| `account_type` | `person`, `functional` | — | |
| `pole` | code de pôle | — | voir `/directory/reference` |
| `position_category` | `president`, `secretary_general`, `treasurer`, `board`, `member`, `other` | — | une seule valeur |
| `position_code` | code de poste | — | voir `/directory/reference` |
| `group` | code de groupe | — | appartenance **effective** (directe + héritée d'un poste). L'héritage est toujours évalué sur l'année de mandat **courante**, quel que soit `mandate_year` |
| `mandate_year` | `current` ou `YYYY-YYYY` (seconde année = première + 1, ex. `2025-2026`) | `current` | année-contexte des filtres de poste et des champs `position`/`pole`/`mandate_year` ; autre format ou années incohérentes → `422` |
| `slack_id` / `hubspot_id` | identifiant exact | — | lookup inverse. `hubspot_id` est l'**identifiant d'utilisateur HubSpot** (siège CRM, numérique — le `userId` des requêtes signées HubSpot), **jamais un identifiant de contact** ; unique par membre. Un satellite peut l'inscrire au nom du membre juste après le SSO : `AUTHENTICATION.md` §3.10 |
| `search` | texte | — | prénom, nom, `role` ; l'e-mail **seulement avec** le scope contact — sans lui, l'e-mail est ignoré en silence (pas de `403`) |
| `sort_by` | `name`, `first_name`, `last_name`, `email`, `status` | `name` | |
| `sort_dir` | `asc`, `desc` | `asc` | |
| `limit` | 1–200 | 50 | |
| `offset` | ≥ 0 | 0 | |

```bash
# Membres d'une catégorie de poste, avec quelques champs seulement
curl -H "X-Application-Code: mon_app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/members?position_category=board&fields=first_name,last_name,position,pole"

# Lookup inverse depuis un identifiant Slack (le champ email requiert le scope contact)
curl -H "X-Application-Code: mon_app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/members?slack_id=U0XXXX&fields=first_name,last_name,email"
```

### 3.3 `GET /directory/members/{id}`

Un membre par son UUID (mêmes `fields` / `mandate_year` que la liste). Utile pour enrichir
un `member_id` obtenu à l'introspection SSO. Le membre est servi **quel que soit son statut**
(`active`, `alumni` ou `disabled` : pas de filtre actif-seul sur un id précis) ; id inconnu →
`404 not_found`, id qui n'est pas un UUID → `422`. Ce chemin n'est **pas** soumis au limiteur
de débit (le limiteur compare le chemin exact, qui varie ici avec l'id).

### 3.4 `GET /directory/reference`

Renvoie les vocabulaires contrôlés pour construire les filtres : `poles`, `positions`
(chaque poste avec son pôle), `position_categories`, `statuses`. À appeler une fois et à
mettre en cache.

### 3.5 `GET /directory/members/{id}/photo`

La photo de profil d'un membre, telle que déposée : `image/jpeg`, `image/png` ou `image/webp`
(le `Content-Type` le dit). Scope `eticmembers.directory.photo` seul. Membre servi quel que
soit son statut, comme §3.3 ; membre inconnu ou sans photo → `404 not_found` (le champ
`has_photo` le dit sans télécharger). Servie `no-store`, comme le reste de l'API : la lire au
moment de l'usage, ne pas la conserver.

### 3.6 `GET /mandates/current`

Le mandat **d'ETIC** qui contient la date du jour — pas celui d'un membre : `current_mandate`
de `GET /me` (`AUTHENTICATION.md` §3.6) est le mandat du membre connecté, absent s'il n'en a
pas, et peut déjà porter sur l'année suivante pendant une passation. Ici, la réponse ne dépend
que de la date et du réglage d'ETIC Members ; elle ne contient aucune donnée personnelle.
Scope `eticmembers.directory.read`, aucun paramètre.

```bash
curl -H "X-Application-Code: mon_app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/mandates/current"
# → {"mandate_year": "2026-2027", "start": "2026-04-01", "end": "2027-03-31"}
```

| Champ | Contenu |
|---|---|
| `mandate_year` | `YYYY-YYYY`, même format que tous les `mandate_year` de l'API (`/me`, annuaire) |
| `start` | premier jour du mandat, **inclus** (`YYYY-MM-DD`) : le jour de bascule |
| `end` | dernier jour du mandat, **inclus** : la veille de la bascule suivante |

- **Calcul.** Un mandat `YYYY-(YYYY+1)` commence le jour de bascule de l'année `YYYY`. Ce jour
  est le réglage « Date de bascule du mandat » des paramètres d'ETIC Members (`MM-JJ`, 1er avril
  par défaut) — le même qui décide de l'année courante partout ailleurs (droits hérités des
  postes, bureau, annuaire). La date du jour est celle de Paris.
- **Un seul réglage, sans historique.** Modifier la date de bascule déplace aussitôt `start` et
  `end` (et peut changer `mandate_year` si la nouvelle date est déjà passée ou pas encore
  atteinte). Relisez la route plutôt que de calculer vous-même la bascule suivante.
- **Bascule au `02-29`** : une année non bissextile, le mandat commence le 1er mars.
- La réponse change au plus une fois par jour : la mettre en cache jusqu'au lendemain suffit.

---

## 4. Erreurs et bonnes pratiques

| Situation | Réponse |
|---|---|
| En-têtes d'identifiants d'app absents | `401 unauthenticated` « Identification application requise. » |
| `code` inconnu ou secret faux (indistinguables) | `401 unauthenticated` « Identifiants d'application invalides. » |
| App révoquée (secret valide) | `403 application_revoked` |
| Scope `eticmembers.directory.read` manquant (`.photo` pour la photo) | `403 forbidden`, `details.required_permission` |
| Champ demandé hors scope (`fields=email` sans le scope contact…) | `403 forbidden`, `details.fields` + `details.required_permissions`. Aucun **filtre** ne déclenche de `403` : `search` ignore simplement l'e-mail sans le scope contact |
| Champ inconnu, siège inconnu (`seats`), filtre invalide (`status`, `account_type`, `position_category`, `sort_by`, `sort_dir`, `mandate_year`, `limit`/`offset` hors bornes…) | `422` |
| `GET /directory/members/{id}` : id inconnu / pas un UUID | `404 not_found` / `422` (membre servi quel que soit son statut) |
| `GET /directory/members/{id}/photo` : id inconnu ou membre sans photo | `404 not_found` |
| Trop de requêtes (`/members` : 60/min par IP et par application, 300 global ; `/officers`, `/reference`, `/mandates/current` : 30/min par IP et par application, 120 global ; global et par application ne comptent que les identifiants valides ; `/members/{id}` et `/members/{id}/photo` non plafonnés) | `429`, `code: rate_limited`, `details.retry_after_seconds` + en-tête `Retry-After` |

Les erreurs suivent l'enveloppe standard `{"error": {"code", "message", "details"}}`, `details`
toujours présent (`{}` s'il est vide, depuis le 2026-11-16 : il était omis auparavant).

**Bonnes pratiques :**

- **Paginez** avec `limit`/`offset` plutôt que de multiplier les appels.
- **Demandez le minimum de champs** via `fields=` (moins de données, moins de scope requis).
- **Mettez en cache** côté satellite ce qui change rarement (dirigeants, référentiels).
- Ces lectures sont **rate-limitées** (sauf `/members/{id}`) et **journalisées** dans l'audit
  d'ETIC Members (une trace par application, endpoint et jeu de champs, par fenêtre glissante
  de 24 h et par processus API) : évitez les boucles serrées.


# Lire les données membres via l'annuaire (API externe)

> **Version du document** 1.0 · **Révision** 2026-09-05 · **Se réfère à** l'API externe ETIC Members **v1**, endpoints `/api/ext/v1/directory/*`.
> Historique et règle de versionnage : §5 en fin de document.

L'annuaire permet à une application (automatisation, génération de documents, script…) de
récupérer des ensembles précis de **données membres** en machine-à-machine, **sans
utilisateur connecté** : seuls les identifiants d'application suffisent. C'est le pendant
« lecture de données » de `docs/EXTERNAL_AUTHENTICATION.md` (qui, lui, couvre la connexion
des utilisateurs via SSO). Le SSO n'a **pas** besoin d'être activé pour utiliser l'annuaire.

---

## 0. À lire en premier (résumé pour intégrateur / agent)

- **Ce n'est PAS un accès base de données.** Aucune connexion SQL, aucune `DATABASE_URL` :
  uniquement des requêtes HTTPS `GET` vers `https://auth.etic-insa.com/api/ext/v1/directory`,
  portant les deux en-têtes d'application. Pourquoi c'est un invariant : voir
  `docs/EXTERNAL_AUTHENTICATION.md` §1.
- **Authentification = les deux en-têtes d'application** (`X-Application-Code` /
  `X-Application-Secret`), sur chaque appel. Aucun jeton utilisateur ici. Enregistrement de
  l'app et obtention des identifiants : `docs/EXTERNAL_AUTHENTICATION.md` §2.
- **Deux scopes** gouvernent ce qui est lisible ; par défaut on ne voit que le socle, et
  **jamais** l'e-mail ni le téléphone sans les demander explicitement (§2).
- **Lecture seule, rate-limitée, journalisée.** Paginez, mettez en cache ce qui change
  rarement, et demandez uniquement les champs nécessaires.
- **Arbre de décision rapide :**
  - besoin des dirigeants actuels (président / secrétaire général / trésorier) →
    `GET /directory/officers`
  - besoin d'une liste filtrée de membres → `GET /directory/members`
  - un membre précis par son id → `GET /directory/members/{id}`
  - les valeurs de filtres disponibles (pôles, postes, catégories, statuts) →
    `GET /directory/reference`

---

## 1. Prérequis

1. **Enregistrer l'application** et obtenir ses identifiants — voir
   `docs/EXTERNAL_AUTHENTICATION.md` §2. Le SSO peut rester désactivé.
2. **Rattacher les scopes** nécessaires à l'application (ci-dessous).
3. Chaque requête porte : `X-Application-Code`, `X-Application-Secret`.

```
ETIC_MEMBERS_API=https://auth.etic-insa.com
ETIC_APP_CODE=mon-app
ETIC_APP_SECRET=<secret affiché à la création>
```

---

## 2. Scopes et champs

L'accès est découpé en deux **scopes**, à rattacher à l'application depuis l'admin (onglet
permissions de l'app ; ce rattachement exige `eticmembers.access.manage` **et**
`eticmembers.critical.manage`) :

| Scope | Champs ouverts |
|---|---|
| `eticmembers.directory.read` | `id`, `first_name`, `last_name`, `display_name`, `gender`, `status`, `account_type`, `role`, `position`, `pole`, `mandate_year`, `slack_id`, `hubspot_id` |
| `eticmembers.directory.contact` | `email`, `phone` |

Le paramètre `fields=` (liste CSV) choisit les champs retournés :

- **Sans `fields`** : seuls les champs de `directory.read` sont servis — **même si** l'app
  détient le scope contact. L'e-mail et le téléphone ne sont renvoyés que **demandés
  explicitement** (le contact reste opt-in).
- **Champ inconnu** → `422`. **Champ hors scope** → `403` explicite (jamais d'omission
  silencieuse ; le détail liste la permission requise).
- Dans la réponse, une **clé absente** = « non demandé » ; un champ **demandé mais vide** =
  `null` explicite. Les deux se distinguent volontairement.

> Les champs sensibles (`google_sub`, jetons, date de naissance, URLs média, horodatages
> admin…) ne sont **jamais** atteignables par cette API, quels que soient les scopes : la
> liste ci-dessus est exhaustive.

> **Pour afficher un membre, demandez `display_name`** : le libellé prêt à afficher calculé
> par ETIC Members (personne : « Prénom Nom » ; compte fonctionnel : son `role` ; sinon
> l'e-mail), jamais vide dès lors qu'il est demandé. Même règle et même champ que dans le
> SSO (`AUTHENTICATION.md` §3.5) — concaténer `first_name` + `last_name` afficherait une
> chaîne vide sur un compte fonctionnel, qui n'a ni prénom ni nom.

Les objets `position` et `pole` décrivent le poste tenu **sur l'année de mandat visée par la
requête** (paramètre `mandate_year`, défaut : année courante). `position` =
`{code, name, category, is_board}` ; `pole` = `{code, name}`.

---

## 3. Endpoints

Tous en lecture seule, préfixe `/api/ext/v1`, scope minimal `eticmembers.directory.read`.

| Méthode & chemin | Rôle |
|---|---|
| `GET /directory/officers` | président / secrétaire général / trésorier de l'année courante (siège vacant = `null`) |
| `GET /directory/members` | liste paginée filtrable (enveloppe `Paginated` : `items`, `total`, `limit`, `offset`) |
| `GET /directory/members/{id}` | un membre précis (ex. un `member_id` issu de l'introspection SSO) |
| `GET /directory/reference` | référentiels filtrables : pôles, postes, catégories, statuts |

### 3.1 `GET /directory/officers`

Renvoie **exactement trois sièges** — `president`, `secretary_general`, `treasurer` — plus
`mandate_year`. Chaque siège est un membre (mis en forme par `fields`) ou `null` s'il est
vacant.

```bash
curl -H "X-Application-Code: mon-app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/officers?fields=first_name,last_name,gender,position"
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
| `group` | code de groupe | — | appartenance **effective** (directe + héritée) |
| `mandate_year` | `current` ou une année | `current` | année-contexte des filtres de poste et des champs `position`/`pole`/`mandate_year` |
| `slack_id` / `hubspot_id` | identifiant exact | — | lookup inverse |
| `search` | texte | — | ne couvre l'e-mail **qu'avec** le scope contact |
| `sort_by` | `name`, `first_name`, `last_name`, `email`, `status` | `name` | |
| `sort_dir` | `asc`, `desc` | `asc` | |
| `limit` | 1–200 | 50 | |
| `offset` | ≥ 0 | 0 | |

```bash
# Membres d'une catégorie de poste, avec quelques champs seulement
curl -H "X-Application-Code: mon-app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/members?position_category=board&fields=first_name,last_name,position,pole"

# Lookup inverse depuis un identifiant Slack (le champ email requiert le scope contact)
curl -H "X-Application-Code: mon-app" -H "X-Application-Secret: $ETIC_APP_SECRET" \
  "https://auth.etic-insa.com/api/ext/v1/directory/members?slack_id=U0XXXX&fields=first_name,last_name,email"
```

### 3.3 `GET /directory/members/{id}`

Un membre par son UUID (mêmes `fields` / `mandate_year` que la liste). Utile pour enrichir
un `member_id` obtenu à l'introspection SSO.

### 3.4 `GET /directory/reference`

Renvoie les vocabulaires contrôlés pour construire les filtres : `poles`, `positions`
(chaque poste avec son pôle), `position_categories`, `statuses`. À appeler une fois et à
mettre en cache.

---

## 4. Erreurs et bonnes pratiques

| Situation | Réponse |
|---|---|
| Identifiants d'app absents/faux | `401` |
| App révoquée, scope manquant, champ ou filtre hors scope | `403` (le détail liste la permission requise) |
| Champ inconnu, filtre invalide (`status`, `account_type`, `position_category`, `sort_by`, `mandate_year`…) | `422` |
| Trop de requêtes | `429` + en-tête `Retry-After` |

Les erreurs suivent l'enveloppe standard `{"error": {"code", "message", "details?"}}`.

**Bonnes pratiques :**

- **Paginez** avec `limit`/`offset` plutôt que de multiplier les appels.
- **Demandez le minimum de champs** via `fields=` (moins de données, moins de scope requis).
- **Mettez en cache** côté satellite ce qui change rarement (dirigeants, référentiels).
- Ces lectures sont **rate-limitées** et **journalisées** dans l'audit d'ETIC Members (une
  trace par application, endpoint et jeu de champs) : évitez les boucles serrées.

---

## 5. Historique des versions

| Version | Date | Changements |
|---|---|---|
| **1.0** | 2026-09-05 | Première version numérotée. Annuaire machine-à-machine : scopes `directory.read` / `directory.contact`, sélection `fields=`, filtres, pagination, référentiels, erreurs. Ajout du champ `display_name` (§2) — additif. |

**Règle de versionnage** — *majeure* (1.x → 2.0) : un changement qui casse une intégration existante (champ retiré ou renommé, comportement ou prérequis modifié). *Mineure* (1.0 → 1.1) : un ajout rétrocompatible ou une précision (nouveau champ, nouvel endpoint, exemple). Une correction de forme ne change que la **date de révision**. Le numéro et la date sont mis à jour dans le commit qui modifie le document.

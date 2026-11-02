# ETIC Members — Schéma de base de données (ERD)

> **Source de vérité : les modèles SQLAlchemy** (`backend/app/models/`) et les migrations
> Alembic (`backend/alembic/versions/`). Ce document les décrit ; il doit être mis à jour
> dans le même commit que toute migration qui change le schéma.
>
> Révision Alembic décrite ici : **`0035_drop_satellite_traces`** (dernière migration de schéma :
> `0034_member_theme` ; 0035 ne fait que purger des lignes de `logs`).

SGBD : PostgreSQL 18 — l'instance mutualisée **ETIC Data** (`etic-data-cb7s2d`), base
`eticmembers`, externe au compose depuis le 2026-08-30. Trois rôles : `eticmembers_owner`
(migrations : propriétaire de la base et des tables), `eticmembers_app` (runtime : DML seul)
et `etic_backup` (lecture seule, pour les sauvegardes de toute l'instance). Voir
`ARCHITECTURE.md` §3.1 et `scripts/init_db_roles.sql`. Les tests tournent sur SQLite via
les types portables de `app/models/base.py` (`Uuid` → `CHAR(32)`, `JSONB` → `JSON`,
`INET` → `VARCHAR(45)`).

Immutabilité du journal d'audit : la migration `0029_logs_append_only` retire
`UPDATE/DELETE/TRUNCATE` sur **`logs`** au rôle runtime (`eticmembers_app`). Le runtime ne
peut qu'ajouter et lire — même compromis, il ne réécrit pas l'historique. (PostgreSQL
uniquement ; simple avertissement si le rôle n'existe pas, pour ne pas casser dev/tests.)

Conventions communes :

- clé primaire `id` en `UUID` (`uuid4` généré côté application) ;
- horodatages en `TIMESTAMP WITH TIME ZONE`, `created_at`/`updated_at` fournis par
  `TimestampMixin` (`server_default now()`, `updated_at` rafraîchi à chaque `UPDATE`) ;
- codes fonctionnels (`code`) en snake_case (pour `permissions.code` : segments snake_case
  séparés par des points, hors joker `*`), uniques, indexés et **immuables** après
  création ;
- `is_system = true` marque une ligne critique, non supprimable via l'API standard ;
- `positions` n'a **pas** de `is_system` : un poste est critique tant qu'il accorde au moins
  un groupe critique (dérivé de `position_groups`, cf. §2.7).

## 1. Diagramme

```mermaid
erDiagram
    members ||--o{ member_groups : "appartient à"
    groups  ||--o{ member_groups : "contient"
    groups  ||--o{ group_permissions : "accorde"
    permissions ||--o{ group_permissions : "accordée par"

    poles ||--o{ positions : "regroupe"
    positions ||--o{ position_groups : "octroie"
    groups ||--o{ position_groups : "octroyé par"

    members ||--o{ mandates : "titulaire de"
    positions ||--o{ mandates : "exercé via"

    applications ||--o{ application_permissions : "déclare"
    permissions  ||--o{ application_permissions : "déclarée par"

    applications ||--o{ sso_authorization_codes : "cible de"
    members      ||--o{ sso_authorization_codes : "émis pour"
    applications ||--o{ sso_refresh_tokens : "cible de"
    members      ||--o{ sso_refresh_tokens : "session de"

    members      ||--o{ logs : "acteur de"
    applications ||--o{ logs : "origine de"
    members      ||--o{ server_events : "résolu par"

    members ||--o| scheduled_status_changes : "statut programmé pour"
    members ||--o{ scheduled_status_changes : "programmé par"
    members ||--o{ handover_drafts : "modifié par"
    members ||--o{ member_import_drafts : "modifié par"
    members ||--o{ backup_runs : "demandée par"

    members {
        uuid id PK
        varchar google_sub UK "255, indexé"
        varchar email UK "320, indexé"
        boolean email_verified "défaut false"
        varchar gender "10, CHECK male|female, personne uniquement"
        varchar first_name "255, personne uniquement"
        varchar last_name "255, personne uniquement"
        varchar phone "30, personne uniquement"
        date birth_date "personne uniquement"
        varchar role "255, compte fonctionnel uniquement"
        text profile_picture_url
        text membership_form_url
        varchar hubspot_id "64, personne uniquement, identifiant UTILISATEUR HubSpot numérique, unique si non NULL"
        varchar slack_id "64, personne uniquement"
        text notes "les deux types de compte, plafond .env NOTES_MAX_LENGTH"
        varchar status "20, CHECK active|alumni|disabled, défaut active, indexé"
        varchar account_type "20, CHECK person|functional, défaut person, indexé"
        timestamptz disabled_at
        timestamptz last_login_at "indexé"
        integer token_version "défaut 1, révocation des sessions"
        varchar theme "10, CHECK system|light|dark, défaut system"
        timestamptz created_at
        timestamptz updated_at
    }

    groups {
        uuid id PK
        varchar code UK "100"
        varchar name "255"
        text description
        boolean is_system "défaut false"
        timestamptz created_at
        timestamptz updated_at
    }

    permissions {
        uuid id PK
        varchar code UK "100, préfixé {app_code}."
        varchar name "255"
        text description
        varchar scope "100"
        boolean is_system "défaut false"
        timestamptz created_at
        timestamptz updated_at
    }

    member_groups {
        uuid member_id PK,FK "-> members.id, CASCADE"
        uuid group_id PK,FK "-> groups.id, CASCADE"
        uuid created_by FK "-> members.id, SET NULL"
        timestamptz created_at
        timestamptz updated_at
    }

    group_permissions {
        uuid group_id PK,FK "-> groups.id, CASCADE"
        uuid permission_id PK,FK "-> permissions.id, CASCADE"
        uuid created_by FK "-> members.id, SET NULL"
        timestamptz created_at
        timestamptz updated_at
    }

    poles {
        uuid id PK
        varchar code UK "100"
        varchar name "255"
        text description
        boolean is_system "défaut false"
        timestamptz created_at
        timestamptz updated_at
    }

    positions {
        uuid id PK
        varchar code UK "100"
        varchar name "255"
        text description
        varchar category "50, indexé, liste contrôlée"
        uuid pole_id FK "-> poles.id, RESTRICT, indexé"
        boolean is_board "dérivé de category"
        timestamptz created_at
        timestamptz updated_at
    }

    position_groups {
        uuid position_id PK,FK "-> positions.id, CASCADE"
        uuid group_id PK,FK "-> groups.id, CASCADE"
        uuid created_by FK "-> members.id, SET NULL"
        timestamptz created_at
        timestamptz updated_at
    }

    mandates {
        uuid id PK
        uuid member_id FK "-> members.id, CASCADE, indexé"
        uuid position_id FK "-> positions.id, RESTRICT, indexé"
        varchar mandate_year "9, format YYYY-YYYY, indexé"
        timestamptz created_at
        timestamptz updated_at
    }

    applications {
        uuid id PK
        varchar code UK "100"
        varchar name "255"
        text description
        text base_url
        boolean is_active "défaut true"
        varchar secret_hash "64, SHA-256 hex"
        varchar previous_secret_hash "64, ancien secret accepté jusqu'à previous_secret_expires_at"
        timestamptz previous_secret_expires_at "NULL hors fenêtre de recouvrement"
        boolean sso_enabled "défaut false"
        text redirect_uris "une URI par ligne, match exact"
        timestamptz created_at
        timestamptz updated_at
    }

    sso_authorization_codes {
        uuid id PK
        varchar code_hash UK "64, SHA-256 hex, indexé"
        uuid application_id FK "-> applications.id, CASCADE, indexé"
        uuid member_id FK "-> members.id, CASCADE, indexé"
        text redirect_uri
        integer token_version "instantané de members.token_version, défaut 1"
        varchar code_challenge "128, PKCE S256, NULL sans PKCE"
        timestamptz expires_at
        timestamptz used_at "NULL tant que non consommé"
        timestamptz created_at
        timestamptz updated_at
    }

    sso_refresh_tokens {
        uuid id PK
        varchar token_hash UK "64, SHA-256 hex, indexé"
        uuid application_id FK "-> applications.id, CASCADE, indexé"
        uuid member_id FK "-> members.id, CASCADE, indexé"
        uuid family_id "indexé, partagé par la chaîne de rotation"
        integer token_version "instantané de members.token_version"
        timestamptz issued_at
        timestamptz expires_at "expiration ABSOLUE de la famille, indexé"
        timestamptz used_at "NULL tant que non consommé par un rafraîchissement"
        uuid replaced_by_id FK "-> sso_refresh_tokens.id, SET NULL, indexé"
        timestamptz revoked_at "indexé"
    }

    application_permissions {
        uuid application_id PK,FK "-> applications.id, CASCADE"
        uuid permission_id PK,FK "-> permissions.id, CASCADE"
        timestamptz created_at
        timestamptz updated_at
    }

    logs {
        uuid id PK
        uuid actor_member_id FK "-> members.id, SET NULL, indexé"
        uuid application_id FK "-> applications.id, SET NULL"
        varchar action "100, indexé"
        varchar resource_type "100"
        uuid resource_id "indexé, pas de FK"
        jsonb old_value
        jsonb new_value
        inet ip_address
        text user_agent
        timestamptz created_at "indexé"
    }

    server_events {
        uuid id PK
        varchar level "20, warning|error|critical, défaut error, indexé"
        varchar source "50, indexé"
        varchar message "500"
        text detail
        jsonb context
        varchar http_method "10"
        varchar path "500"
        integer status_code
        boolean resolved "indexé, défaut false"
        timestamptz resolved_at
        uuid resolved_by_member_id FK "-> members.id, SET NULL"
        timestamptz created_at "indexé"
    }

    app_settings {
        varchar key PK "100"
        text value
        timestamptz created_at
        timestamptz updated_at
    }

    scheduled_status_changes {
        uuid id PK
        uuid member_id FK "-> members.id, CASCADE, UK"
        varchar target_status "20, CHECK active-alumni-disabled"
        date apply_on "indexé"
        uuid created_by FK "-> members.id, SET NULL"
        timestamptz created_at
        timestamptz updated_at
    }

    handover_drafts {
        uuid id PK
        varchar target_year "9, format YYYY-YYYY"
        jsonb payload "état UI de la préparation"
        uuid updated_by FK "-> members.id, SET NULL"
        timestamptz completed_at "null tant que non enregistré"
        integer version "verrou optimiste, incrémenté à chaque sauvegarde"
        boolean singleton "constant true, UNIQUE : au plus une ligne"
        timestamptz created_at
        timestamptz updated_at
    }

    member_import_drafts {
        uuid id PK
        varchar file_name "255, nom du fichier CSV"
        jsonb payload "lignes éditées + mapping des colonnes"
        uuid updated_by FK "-> members.id, SET NULL"
        timestamptz completed_at "null tant que non importé"
        integer version "verrou optimiste, incrémenté à chaque sauvegarde"
        boolean singleton "constant true, UNIQUE : au plus une ligne"
        timestamptz created_at
        timestamptz updated_at
    }

    backup_runs {
        uuid id PK
        varchar target "16, indexé : database | media"
        varchar database_name "64, nullable, indexé : base de l'instance ETIC Data (ou globals)"
        bigint size_bytes "taille de l'artefact produit, nullable"
        varchar status "16 : pending | running | success | failed, défaut pending"
        uuid requested_by FK "-> members.id, SET NULL"
        timestamptz started_at "null tant que non prise en charge"
        timestamptz finished_at "null tant que non terminée"
        text message "cause de l'échec, le cas échéant"
        timestamptz created_at "instant de la demande"
        timestamptz updated_at
    }
```

## 2. Tables

### 2.1 `members` — comptes connus de l'association

Deux types de comptes, discriminés par `account_type` (`CHECK person|functional`) :

- **`person`** : une personne physique. Porte `gender` (civilité, `male|female`, affichée
  « M » / « Mme »), `first_name`, `last_name`, `phone`, `birth_date`, `hubspot_id`,
  `slack_id` ; `role` reste `NULL`. `gender` est nullable en base — les membres antérieurs
  à son introduction n'en ont pas — mais l'interface l'exige d'une personne : le dialogue de
  complétion de profil s'ouvre à la connexion tant qu'il manque.
- **`functional`** : un compte de fonction (ex. `responsable.dsi@…`). Porte `role` (le
  libellé affiché) ; les champs « personne » ci-dessus restent `NULL`. Un compte
  fonctionnel n'a ni mandat ni bulletin d'adhésion.

**`hubspot_id` est une clé de rapprochement d'identité, pas une donnée de profil.** Sa
sémantique est fixée : l'**identifiant d'utilisateur HubSpot** (le siège CRM de la personne —
le `userId` des requêtes signées HubSpot, l'`id` de son API utilisateurs), **numérique**,
**jamais un identifiant de contact** ni une adresse e-mail. Les satellites s'en servent pour
relier l'utilisateur HubSpot connecté au membre (annuaire `?hubspot_id=`, cf.
`docs/etic-members-external/DIRECTORY_API.md`) et peuvent l'inscrire une fois, au nom du
membre, juste après le SSO (`PATCH /api/ext/v1/me`, `AUTHENTICATION.md` §3.10). D'où :
index unique partiel `uq_members_hubspot_id` (`WHERE hubspot_id IS NOT NULL`, migration
`0031`) — violation traduite en `409 conflict` (`field: hubspot_id`, `reason:
hubspot_id_taken`) sur le chemin admin et l'import CSV — et format validé à l'entrée
(chiffres seulement, `schemas/member.validate_hubspot_id`) sur tous les chemins d'écriture.
Le renseigner au nom d'un autre (formulaire, import CSV) **transfère ses droits** au détenteur
du compte HubSpot visé — ETIC Docs y lie l'utilisateur HubSpot pour de bon : l'administrateur
doit donc détenir toutes les permissions du membre (`members.require_hubspot_id_authority`,
`403 identity_anchor_escalation`, même règle que l'e-mail d'une ligne `bootstrap:`) ; le vider
reste libre.
Une fiche portant autre chose qu'un identifiant numérique (saisie antérieure à cette règle)
ne peut correspondre à aucun utilisateur HubSpot : la migration `0031` les compte dans son
journal, à nettoyer depuis l'admin ; elle **refuse** de s'appliquer tant que deux fiches
portent la même valeur.

`notes` (texte libre) est **commun aux deux types** : il n'appartient à aucun des deux
ensembles ci-dessus, donc une conversion de type ne le vide jamais. Il est modifiable par un
administrateur (`members.manage`) sur la fiche, et par le membre lui-même sur son profil
(`profile.update`, comme le téléphone). La colonne est un `TEXT` sans borne SQL : la longueur
maximale est une règle métier portée par la validation Pydantic et réglée dans le `.env`
(`NOTES_MAX_LENGTH`, défaut 800) — l'ajuster ne demande donc aucune migration.

La règle « un champ appartient à exactement un type de compte » est portée par
`Member.PERSON_ONLY_FIELDS` / `Member.FUNCTIONAL_ONLY_FIELDS` et appliquée au niveau
service, pas par une contrainte SQL.

`status` (`CHECK active|alumni|disabled`) : un membre `disabled` est refusé à
l'authentification et sur les applications satellites. `last_login_at` enregistre la
dernière authentification (UI d'admin ou application satellite), `NULL` si jamais connecté.

`token_version` est la **génération de session** du membre. Elle est inscrite dans le jeton émis
à la connexion et relue à chaque requête : incrémenter la colonne invalide instantanément tous
les jetons du membre, sur tous ses appareils. C'est ce qui donne un sens à la déconnexion
(`POST /auth/logout`) et à la désactivation d'un compte — les jetons sont *stateless*, donc sans
ce compteur un jeton volé restait valable jusqu'à son expiration, soit **30 jours** avec « rester
connecté », et le seul remède était de changer `SESSION_SECRET`, ce qui déconnecte tout le monde.
Les jetons d'app des satellites SSO portent le même instantané (`tv`) : l'incrément les rend
inactifs dès l'introspection suivante, et fait échouer le rafraîchissement de leurs familles
(`sso_refresh_tokens.token_version`).

`theme` (migration `0034`, `NOT NULL`, défaut `system`) est le thème de l'interface
d'administration choisi par le membre : `system` suit `prefers-color-scheme`, `light` / `dark` le
forcent. Préférence d'interface et non donnée de profil : elle est servie dans
`GET /me → preferences` quelles que soient les permissions, modifiable par le membre via
`PATCH /me/preferences` sans permission, et non journalisée. Stockée sur le compte pour suivre le
membre d'un navigateur à l'autre ; le navigateur n'en garde qu'une copie (`localStorage`
`etic-theme`, écrite par `useThemeApplique` d'`@etic-insa/ui` et relue par son script
`theme-boot.js`, copié dans `admin-frontend/public/`) pour peindre la première image sans flash.

### 2.2 `groups` — groupes métier (RBAC)

Seul le groupe `superadministrateur` est seedé (porteur du joker `*`, `is_system = true`).
C'est un groupe **cœur** (`CORE_GROUP_CODES`) : non supprimable, tag critique inamovible et
joker indétachable, même pour un superadministrateur. Tous les autres groupes sont créés et
administrés depuis l'interface.

### 2.3 `permissions` — permissions disponibles

Chaque `code` est préfixé par le code de l'application propriétaire :
`{app_code}.{ressource}.{action}`. L'application centrale utilise le préfixe
`eticmembers.` (ex. `eticmembers.members.read`) ; une application satellite utilise son
`applications.code` (ex. `eticdocs.read`). Les codes câblés dans le code de l'application
(« permissions cœur », `CORE_PERMISSION_CODES` dans `app/core/constants.py`) ne sont ni
supprimables ni dé-critiquables, même par un superadministrateur — l'API les expose avec
`is_core=true`. Le préfixe est validé à la création contre les
applications déclarées.

Le code spécial **`*`** (`WILDCARD_PERMISSION`) est un joker : le membre qui le détient
(via le groupe `superadministrateur`) passe tous les contrôles de permission.

### 2.4 `member_groups` — appartenance membre → groupe

Clé primaire composée `(member_id, group_id)`. `created_by` conserve l'auteur de
l'attribution. Toute attribution/retrait est journalisé dans `logs`.

### 2.5 `group_permissions` — permissions accordées à un groupe

Clé primaire composée `(group_id, permission_id)`.

### 2.6 `poles` — liste contrôlée des pôles

Liste administrable depuis l'interface (permission `eticmembers.org.manage`) ;
aucun pôle n'est seedé.

Un pôle **n'est pas** un groupe de permissions : il organise les membres, pas leurs droits.
Un pôle est référencé par les *postes* qu'il contient (`positions.pole_id`) ; un pôle encore
porteur de postes ne peut pas être supprimé (`ON DELETE RESTRICT`, garde dans
`app.services.poles`).

### 2.7 `positions` — postes officiels de l'association

**Criticité dérivée.** Un poste ne porte pas de tag `is_system`. Il est *critique* si et
seulement s'il accorde au moins un groupe critique (`position_groups` → `groups.is_system`).
La propriété est calculée à la lecture (`Position.is_critical`, exposée en lecture seule par
l'API), donc elle ne peut jamais diverger des droits réellement conférés : détacher le
dernier groupe critique déclasse le poste dans la même transaction, et le rend supprimable.

Ce détachement exige lui-même l'autorité `eticmembers.critical.manage` : sans elle on ne peut
ni déclasser un poste critique, ni — par conséquent — le supprimer.

Un poste est une fonction organisationnelle contrôlée (Président, Responsable DSI,
Chargé SI…). Il porte :

- **`category`** : la catégorie contrôlée, lisible par la machine —
  `president | secretary_general | treasurer | board | member | other`
  (`app.core.constants.MANDATE_TYPE_LABELS`) ;
- **`pole_id`** : le pôle auquel la fonction appartient. Chaque poste appartient à
  exactement **un** pôle ; une fonction exercée dans plusieurs pôles (« Membre ») est donc
  modélisée comme un poste par pôle (`membre_marketing`, `membre_si`…) ;
- **`is_board`** : persisté mais **dérivé** de `category` (`compute_is_board`, jamais posé
  directement par un appelant). Vrai pour `president`, `secretary_general`, `treasurer`,
  `board` (`app.core.constants.BOARD_CATEGORIES`).

Les catégories `president`, `secretary_general` et `treasurer` sont des postes de bureau :
**au plus un titulaire par année de mandat** (`MANDATE_OFFICER_TYPES`, vérifié au niveau
service).

### 2.8 `position_groups` — groupes octroyés par un poste

Clé primaire composée `(position_id, group_id)`. Les groupes listés ici sont accordés
**dynamiquement** à qui détient le poste sur le mandat *courant* — ils ne sont jamais écrits
dans `member_groups`. Voir `app.services.rbac.effective_group_ids`.

Cette table est la source de la criticité d'un poste (§2.7). Attacher **ou détacher** un
groupe critique exige l'autorité `eticmembers.critical.manage` : ne garder que l'ensemble
résultant laisserait déclasser un poste critique pour ensuite le supprimer.

### 2.9 `mandates` — prise de poste d'une personne sur une année

Un mandat relie un **membre** à un **poste** pour une année de mandat. Tout ce qui décrit la
fonction (catégorie, libellé, pôle, groupes obligatoires) vit sur `positions` : le mandat ne
duplique aucune métadonnée, il ne porte que la clé étrangère.

- `mandate_year` : format `YYYY-YYYY` (ex. `2026-2027`), validé au niveau service.
- Unicité `uq_mandate_member_year` sur `(member_id, mandate_year)` : **pas de cumul des
  mandats**, une personne n'occupe qu'un seul poste par année. Prendre une autre fonction est
  une *modification* du mandat existant, jamais un second mandat. Ni le poste ni le pôle ne
  discriminent un mandat (le pôle est déduit du poste).
- `position_id` est en `ON DELETE RESTRICT` : un poste encore porteur de mandats ne peut pas
  être supprimé.
- `Mandate.pole` est une **propriété Python en lecture seule** (`self.position.pole.code`),
  pas une colonne — elle préserve un champ `pole` plat dans l'API et la table d'admin.

La table sert l'historique et le temporel (« être officiellement président sur une
période »), distinct des droits (« avoir les droits du président », porté par les groupes).

### 2.10 `applications` — applications satellites

`secret_hash` contient le digest SHA-256 hexadécimal du secret partagé de l'application,
utilisé pour l'authentification backend-à-backend (`app/auth/satellite.py`). Un `code`
inconnu et un secret faux répondent le même `401` : la table ne sert jamais d'oracle
d'existence.

`previous_secret_hash` / `previous_secret_expires_at` (migration `0033`) : rotation **avec
recouvrement**. `POST /applications/{id}/rotate-secret` déplace le hash courant dans
`previous_secret_hash`, accepté jusqu'à `previous_secret_expires_at` (défaut
`APPLICATION_SECRET_OVERLAP_SECONDS` = 24 h), le temps de redéployer le satellite sans
coupure. Un seul ancien secret à la fois (une seconde rotation dans la fenêtre écrase le
précédent) ; `NULL` tant qu'aucune rotation n'a eu lieu, et remis à `NULL` par une
révocation — la fenêtre ne survit pas à `is_active = false`. Chaque appel encore signé avec
l'ancien secret est audité (`application.previous_secret_used`, une trace par heure).
`POST /applications/{id}/revoke-previous-secret` remet les deux colonnes à `NULL` sans
attendre l'échéance (secret fuité), audité `application.previous_secret_revoked`.

**Révoquer ou supprimer.** La révocation (`PATCH /applications/{id}` avec
`is_active = false`, auditée `application.revoked`) est réversible : l'application ne
s'authentifie plus, mais tout est conservé. `DELETE /applications/{id}` (`204`, audité
`application.deleted`) supprime définitivement : ses scopes (`application_permissions`), ses
codes et jetons SSO (`CASCADE`, les sessions de ses membres prennent fin) et les permissions
de son préfixe `<code>.…`, avec leurs liens aux groupes et aux autres applications (chacune
auditée `permission.deleted`). Sans cela, elles resteraient orphelines, et une future
application du même code en hériterait. Seul le journal reste : `logs.application_id` passe
à `NULL`. Détruire un lien vers une permission critique exige `critical.manage`, comme le
retrait unitaire. Le préfixe se compare littéralement : `_`, légal dans un code, n'est pas
un joker `LIKE`.

Colonnes SSO (voir `ARCHITECTURE.md` §13 et `docs/etic-members-external/AUTHENTICATION.md`) :

- `sso_enabled` : l'application peut faire transiter ses utilisateurs par le flux
  `/authorize`. Non impliqué par la possession d'un secret — une app purement consommatrice
  d'API le laisse à `false`.
- `redirect_uris` : liste blanche des URLs de retour SSO, **une par ligne, comparaison
  exacte** (pas de préfixe : un open redirect naît d'une comparaison laxiste). `base_url`
  reste documentaire et ne joue aucun rôle dans le SSO. Validation à l'écriture : https
  obligatoire hors localhost en production, ni query ni fragment.

### 2.11 `application_permissions` — permissions déclarées par une application

Clé primaire composée `(application_id, permission_id)`. Documente quelles permissions sont
utilisées par quelle application ; facilite l'audit et la détection de permissions
inutilisées.

Depuis le SSO, cette table fait aussi office de **scopes déclarés** : à l'introspection,
une application ne voit des permissions du membre que celles de son propre préfixe
(`<app_code>.…`) plus celles explicitement rattachées ici
(`rbac.effective_permissions_for_app`). Rattacher `eticmembers.members.read` à une app est
donc l'acte, audité, qui l'autorise à connaître cette permission-là de ses utilisateurs.
Le joker `*` (toujours retiré des scopes) et les codes du préfixe propre (déjà visibles) sont
refusés au rattachement : aucune ligne sans effet n'y est créée.

### 2.11 bis `sso_authorization_codes` — codes SSO à usage unique

Pont entre la redirection navigateur du flux SSO et l'échange serveur-à-serveur
(`app/models/sso_code.py`, `app/services/sso.py`) :

| Colonne | Rôle |
|---|---|
| `code_hash` | SHA-256 hexadécimal du code remis au navigateur — le clair n'est **jamais** stocké ni journalisé |
| `application_id` / `member_id` | à qui et pour quelle app le code a été émis (FK `ON DELETE CASCADE`) |
| `redirect_uri` | URL de retour exacte de l'émission, re-comparée à l'échange |
| `token_version` | instantané de `members.token_version` à l'émission (migration `0032`, `NOT NULL`, défaut `1`) ; un logout entre la redirection et l'échange fait échouer l'échange (`token_version_mismatch`) — même règle que les jetons de rafraîchissement |
| `code_challenge` | PKCE S256 (RFC 7636), optionnel : `BASE64URL(SHA-256(code_verifier))` sans padding. La méthode n'est pas stockée : seule `S256` est acceptée, et l'endpoint d'autorisation refuse toute autre valeur avant d'émettre le code. Présent, l'échange exige le `code_verifier` correspondant (`pkce_mismatch` sinon) ; `NULL`, un verifier envoyé est ignoré |
| `expires_at` | émission + `SSO_CODE_TTL_SECONDS` (60 s par défaut) |
| `used_at` | usage unique : réclamé par `UPDATE … WHERE used_at IS NULL` atomique (un seul gagnant, quel que soit le nombre de workers) |

Les lignes expirées depuis plus d'une heure sont purgées par le **balayage horaire** de
`main.py` (`services/sso.purge_stale`), et non plus à chaque échange : une ligne périmée n'est de
toute façon jamais acceptée. Un code ayant échoué à l'échange reste brûlé : le rejouer après
un échec ne fonctionne pas non plus.

### 2.11 ter `sso_refresh_tokens` — jetons de rafraîchissement SSO

La moitié « durée » du SSO satellite (`app/models/sso_refresh_token.py`,
`app/services/sso.py`). Le jeton d'accès reste un JWT apatride d'une heure, révoqué par
l'introspection ; ce jeton-ci, opaque et **stateful**, sert uniquement à en obtenir un
nouveau serveur-à-serveur (`POST /api/ext/v1/sso/token`, `grant_type=refresh_token`), sans
repasser par le navigateur.

| Colonne | Rôle |
|---|---|
| `token_hash` | SHA-256 hexadécimal du jeton remis au satellite — le clair n'est **jamais** stocké |
| `application_id` / `member_id` | pour quelle app et quel membre (FK `ON DELETE CASCADE`) |
| `family_id` | partagé par toute la chaîne née d'un échange de code : révoquer la famille tue la chaîne entière. Pour une famille créée depuis la migration `0032`, vaut l'`id` de sa ligne racine : rotation et révocation verrouillent cette seule ligne (`SELECT … FOR UPDATE`) au lieu de toute la famille. Les familles antérieures (identifiant aléatoire, sans ligne racine correspondante) tournent sans ce verrou, protégées par la réclamation atomique, et disparaissent en 30 jours au plus |
| `token_version` | instantané de `members.token_version` à l'émission ; un logout ou une désactivation (qui l'incrémentent) fait échouer tout rafraîchissement de la famille |
| `issued_at` / `expires_at` | `expires_at` est l'expiration **absolue** de la famille (`SSO_REFRESH_TOKEN_TTL_SECONDS`, 30 j), héritée à chaque rotation, jamais prolongée |
| `used_at` / `replaced_by_id` | rotation : le jeton consommé est **conservé** (pas supprimé) avec son successeur, pour reconnaître un rejeu tardif — qui révoque la famille (détection de vol) |
| `revoked_at` | révocation (`/sso/revoke`, rejeu, logout, désactivation) |

Le successeur d'un jeton est **dérivé** de son prédécesseur (HMAC clé `INTERNAL_JWT_SECRET`),
ce qui permet, dans la fenêtre de grâce `SSO_REFRESH_REUSE_GRACE_SECONDS` (10 s), de rendre
la même réponse à deux requêtes parallèles porteuses du même ancien jeton sans stocker de
clair. Les jetons eux-mêmes ne sont pas signés : faire tourner `INTERNAL_JWT_SECRET` ne les
invalide pas — `backend/scripts/revoke_sso_sessions.py --yes` (depuis `backend/`) révoque toutes les familles d'un coup
(audit `sso.all_tokens_revoked`). Purge par le **balayage horaire** de `main.py` (plus par
requête) des familles expirées et des lignes révoquées depuis plus longtemps que la grâce ;
les lignes consommées vivent jusqu'à l'expiration de la famille. D'où les index
`expires_at`, `revoked_at` (balayage) et `replaced_by_id` (remontée de la chaîne lors d'un
rejeu dans la grâce), ajoutés par la migration `0032`.

### 2.12 `logs` — journal d'audit des actions utilisateur

**Append-only** : aucune mise à jour ni suppression via l'API. `resource_id` est un UUID nu,
sans clé étrangère, car il pointe vers des tables différentes selon `resource_type` — et il
doit survivre à la suppression de la ressource.

Exemples d'`action` : `member.created`, `member.updated`, `member.disabled`,
`member.deleted`, `group.created`, `member_group.added`, `permission.created`,
`group_permission.added`, `mandate.created`, `position.created`, `pole.deleted`,
`authz.denied`, `directory.read`, `sso.token_issued`, `sso.token_exchange_failed`,
`sso.token_refreshed`, `sso.refresh_failed`, `sso.refresh_reuse_detected`,
`sso.all_tokens_revoked`, `sso.introspection_failed`,
`application.secret_rotated`, `application.previous_secret_used`,
`application.previous_secret_revoked`. Les échecs d'échange et de
rafraîchissement sont dédupliqués sur 2 min (même acteur, application, raison et famille),
l'introspection échouée sur 30 min (`audit.DEDUP_WINDOW`) ; le trafic satellite routinier est plafonné en mémoire
(`directory.read`, `sso.token_refreshed` : une trace par jour par clé ;
`application.previous_secret_used` : une par heure) ; les mutations et les incidents
(`sso.refresh_reuse_detected`) jamais. `sso.code_issued` n'est plus écrit (lignes
historiques seulement) : une connexion satellite = une ligne `sso.token_issued`. Ne sont pas
journalisées : la déconnexion satellite (`POST /sso/revoke`) et la lecture des droits
(`GET /authz/permissions`) — les anciennes lignes `sso.token_revoked` et `authz.read` ont été
supprimées par la migration `0035_drop_satellite_traces`.

> La table s'appelle `logs` (renommée depuis `audit_logs` par la migration
> `0004_rename_audit_logs_to_logs`). Le chemin réseau reste `/api/v1/audit-logs` pour que les
> filtres anti-pub qui bloquent `/logs` ne cassent pas la fonctionnalité.

### 2.13 `server_events` — incidents techniques

Distincte de `logs` : elle enregistre les incidents *techniques* (exceptions non gérées,
sauvegardes échouées, tâches de fond en erreur) pour que les administrateurs suivent la santé
de la plateforme depuis l'UI.

Écrite par `app.services.server_events.record` **sur sa propre transaction**, afin qu'une
entrée survive au rollback de la transaction de requête qui l'a déclenchée. Une ligne peut
être marquée `resolved` mais n'est jamais modifiée ni supprimée autrement.

### 2.14 `app_settings` — réglages modifiables par un administrateur

Clé/valeur (`key` est la clé primaire, pas d'`id` UUID). Contient la valeur *vivante* des
réglages qu'un administrateur peut changer depuis la page « Paramètres » (permission
`eticmembers.settings.manage`) sans redéploiement : rétention et cadence CRON des sauvegardes
(base et médias), date de bascule et première année de mandat, plafonds de taille des envois
(photo, bulletin d'adhésion, corps de requête) — la liste fait foi dans `REGISTRY`
(`services/app_settings.py`).

**Seules les clés surchargées sont stockées** : une clé absente signifie « utiliser la valeur
par défaut du `.env` » (voir `app.core.config.Settings` et `app.services.app_settings`). Les
valeurs sont stockées en texte et converties vers leur type réel par le registre de réglages.

Cette table est lue **hors requête HTTP** : le service `backup` y relit ses cadences CRON et
ses rétentions avant chaque cycle (`app.maintenance.schedule`). Une valeur écrite ici change
donc le comportement réel des sauvegardes, sans redémarrage des conteneurs.

### 2.15 `scheduled_status_changes` — changements de statut programmés (passation)

Porte les statuts décidés lors de la **passation annuelle** (utilitaire de la page
« Mandat ») : ils ne sont **pas appliqués à l'enregistrement**, mais le jour de la bascule
de mandat (`apply_on` = date de début de l'année de mandat préparée). Une tâche de fond de
l'API (démarrée dans le lifespan, balayage horaire) applique les lignes échues via
`app.services.handover.apply_due_status_changes`, journalise `member.status_applied` (acteur :
`created_by`) puis **consomme la ligne**.

- Une seule ligne en attente par membre (`member_id` unique) : re-planifier remplace.
- `target_status` : liste contrôlée (`CHECK`), mêmes valeurs que `members.status`.
- Passage à `disabled` : `members.disabled_at` est posé (l'accès est coupé dès la requête
  suivante, les sessions relisant le statut en base) ; réactivation : remis à `NULL`.
- Ligne dont le statut cible est déjà porté par le membre : consommée sans effet ni audit
  (idempotent).

### 2.16 `handover_drafts` — brouillon partagé de la passation

État de préparation de la passation annuelle, sauvegardé côté serveur pour qu'un
administrateur puisse **reprendre au même point** depuis n'importe quel navigateur. **Un seul
brouillon existe à la fois — garanti par la base**, et non par convention : `singleton` est une
colonne constamment vraie sous index UNIQUE, donc deux sauvegardes concurrentes sur une table
vide ne peuvent pas insérer toutes les deux.

- `payload` (JSONB) : état opaque de l'UI (décisions par mandat, nouvelles lignes) — la
  validation stricte n'a lieu qu'à la prévisualisation/l'enregistrement.
- `version` : **verrou optimiste**. Chaque sauvegarde porte la version qu'elle a lue ; si elle
  ne correspond plus, elle est refusée (409 `draft_conflict`) et le client se voit remettre la
  version courante et le nom du dernier auteur. Sans lui, l'autosauvegarde continue de deux
  administrateurs préparant la même passation les faisait s'écraser mutuellement, en silence et
  indéfiniment, sans qu'aucun des deux ne l'apprenne jamais.
- `completed_at` : posé quand la passation a été enregistrée en base ; le brouillon est
  conservé pour proposer « reprendre » ou « repartir de zéro » à la réouverture. **Un brouillon
  achevé est en lecture seule** : toute sauvegarde y est refusée (409 `draft_completed`). C'est
  ce qui empêche l'onglet resté ouvert d'un autre administrateur de rouvrir, à sa prochaine
  autosauvegarde, une passation que la base considère comme terminée. Le `payload` n'est pas
  purgé à l'enregistrement (contrairement à `member_import_drafts`, §2.17).
- La sauvegarde du brouillon n'est pas auditée (autosave continu) ; l'enregistrement
  (`mandate.handover_committed`) et l'annulation (`mandate.handover_cancelled`) le sont.

### 2.17 `member_import_drafts` — brouillon partagé de l'import CSV

État de l'**import de membres** en cours (utilitaire de la page « Membres » : plusieurs
dizaines de membres ajoutés depuis un CSV au format Google Workspace), sauvegardé côté
serveur pour qu'un administrateur puisse **reprendre au même point** depuis n'importe quel
navigateur. Mêmes règles que `handover_drafts` : **un seul brouillon à la fois** (colonne
`singleton` sous index UNIQUE), **verrou optimiste** sur `version` (409 `draft_conflict`), et
**brouillon achevé en lecture seule** (409 `draft_completed`).

- `payload` (JSONB) : état opaque de l'UI (lignes du tableau telles qu'éditées, décision
  par ligne — importer / ignorer —, poste d'affectation par ligne (`position_id`, ou
  `position_name` : cellule « Poste » du CSV pas encore résolue),
  colonnes reconnues et ignorées du fichier).
  La validation stricte n'a lieu qu'à la validation/l'enregistrement
  (`app.services.member_import`).
- **Aucun membre n'existe tant que l'import n'est pas confirmé** : le brouillon ne touche
  jamais la table `members`. La création se fait via `services.members.create_member` /
  `update_member`, dans la transaction de la requête (tout ou rien).
- **Poste d'affectation** : une ligne peut porter un poste, sièges du CA compris ; la
  confirmation crée alors un mandat (`mandates`) sur l'année de mandat en cours via
  `services.mandates.create_mandate`, dans la même transaction. Exige aussi
  `eticmembers.org.manage`. Un siège d'officier (président, trésorier, secrétaire général) déjà
  occupé cette année, ou réclamé par deux lignes du fichier, bloque la ligne dès l'aperçu.
- `completed_at` : posé quand l'import a été enregistré ; le brouillon est conservé pour
  proposer « reprendre » ou « repartir de zéro » à la réouverture. Le `payload` est alors
  **purgé** : il contient une copie des données personnelles des recrues (nom, e-mail,
  téléphone, date de naissance) tirée du CSV, qui n'a plus aucune raison d'exister une fois les
  membres créés dans leur propre table. La purge n'est définitive que parce qu'un brouillon
  achevé est en lecture seule (voir `handover_drafts`).
- La sauvegarde du brouillon n'est pas auditée (autosave continu) ; l'enregistrement
  (`member.import_committed` — il nomme chaque membre écrit, le poste attribué, le nombre de
  mandats créés et l'année de mandat —, plus un `member.created` / `member.updated` par membre
  et un `mandate.created` par poste attribué) et
  l'annulation (`member.import_cancelled`) le sont.

### 2.18 `backup_runs` — historique des sauvegardes (forcées et planifiées)

File d'attente du bouton **« Sauvegarder maintenant »** (page « Gestion serveur » →
« Sauvegardes ») ET trace des cycles planifiés.

L'API **ne fait pas** la sauvegarde : les dumps (`pg_dump`) et les archives média sont
produits par le conteneur `backup` — le seul à détenir le client PostgreSQL et la clé de
chiffrement du bucket S3 où vivent toutes les sauvegardes. Le bouton dépose donc une ligne
`pending` ici ; le service de sauvegarde, qui interroge déjà la base toutes les quelques
secondes en attendant son prochain tick CRON (`app.maintenance.schedule.wait_for_any`), la
réclame, lance son cycle habituel et écrit le résultat (`success` / `failed` + `message`).

- `target` : `database` (dumps par base) ou `media` (archive complète) — les deux cibles
  sont indépendantes (une sauvegarde media n'empêche pas un dump).
- `database_name` (depuis `0028_backup_run_database`) : le service backup dumpe **toutes**
  les bases de l'instance ETIC Data — chaque base laisse **son** run (`eticmembers`,
  `eticdocs`, `globals` pour le dump des rôles/GRANTs), avec `size_bytes` (taille de
  l'artefact) et la durée (`started_at` → `finished_at`). `NULL` = run **agrégé** d'une
  sauvegarde forcée (le bilan du cycle complet, écrit à la clôture du run réclamé) ou run
  `media`. L'historique d'avant la bascule est backfillé avec `'etic'` (l'ancienne base
  locale) et reste consultable, étiqueté comme tel.
- `status` : `pending` → `running` → `success` | `failed`. Une ligne réclamée par personne
  (service arrêté) ou interrompue est passée en `failed` au bout de 60 minutes
  (`services/backup_runs._STALE_AFTER`), sinon le bouton resterait bloqué « en cours »
  indéfiniment.
- Une seule sauvegarde active par cible : demander la même pendant qu'une autre tourne
  répond 409.
- La demande est auditée (`backup.run_requested`) ; le résultat, lui, n'est écrit que dans
  cette table.

## 3. Tenir ce document à jour

Toute migration Alembic qui ajoute, supprime ou renomme une table ou une colonne doit, dans
le même commit :

1. mettre à jour le diagramme Mermaid (§1) et la fiche de la table concernée (§2) ;
2. mettre à jour le diagramme DATABASE.erd.json ;
3. mettre à jour la révision Alembic citée en tête de ce fichier ;
4. répercuter le changement dans `ARCHITECTURE.md` §7 s'il touche une règle structurante
   (liste des tables, listes contrôlées, format d'un champ).

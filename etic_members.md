# Cahier des charges — ETIC Members, application centrale de gestion des membres et des droits de l’association Etic

## 1. Présentation générale

### 1.1 Contexte

La junior entreprise **Etic INSA Technologies** souhaite mettre en place plusieurs applications internes ou satellites destinées à ses membres et son conseil d’administration. Légalement une junior entreprise est une association.

Ces applications auront besoin d’un socle commun pour :

* authentifier les utilisateurs ;
* identifier précisément le membre connecté ;
* récupérer ses informations métier ;
* connaître ses groupes et rôles ;
* déterminer ses permissions effectives ;
* exposer ces informations à travers une API centrale.
Tous les membres disposent déjà forcément d’un compte Google et d’une adresse e-mail Google unique. Le système devra donc utiliser **Google OAuth / OpenID Connect** comme fournisseur d’authentification.

L’application centrale ne doit pas remplacer Google pour l’authentification. Elle doit uniquement s’appuyer sur l’identité vérifiée fournie par Google pour faire le lien avec une base de données métier interne.

---

## 2. Problème à résoudre

Sans système centralisé, chaque application satellite risque de :

* gérer ses propres utilisateurs ;
* dupliquer les informations membres ;
* coder ses propres règles de droits ;
* stocker localement des permissions incohérentes ;
* dépendre directement de noms de groupes de permissions ou de rôles ;
* être difficile à maintenir lors des changements de mandat ou de responsabilités.

Le projet vise à créer une **source de vérité unique** pour les membres, les groupes et les permissions, accessible par toutes les autres applications et services.

---

## 3. Objectifs du projet

L’application centrale doit permettre de :

* connecter les utilisateurs via Google ;
* vérifier l’identité Google côté backend ;
* associer un compte Google à un membre connu ;
* stocker les informations métier des membres ;
* gérer les groupes de permissions ;
* gérer les permissions ;
* calculer les permissions effectives d’un membre à partir de ses groupes de permissions ;
* exposer une API centrale consommable par les applications satellites ;
* fournir les informations du membre connecté via un endpoint `/me` ;
* permettre aux applications satellites de vérifier des permissions explicites ;
* administrer les membres, groupes et permissions ;
* journaliser les actions sensibles ;
* proposer une interface d’administration centralisée pour consulter l’ensemble des membres, paramétrer les groupes de droits et leurs permissions, gérer les pôles, et visualiser les rôles par mandat.

---

## 4. Périmètre fonctionnel

Le projet inclut :

* authentification via Google OAuth / OpenID Connect ;
* vérification backend des tokens Google ;
* base de données métier des membres ;
* gestion des membres ;
* gestion des groupes ;
* gestion des permissions ;
* gestion des associations membre-groupe ;
* gestion des associations groupe-permission ;
* gestion des pôles ;
* stockage du bulletin d'adhésion à l'association en pdf ;
* stockage de la photo de profil modifiable ;
* récupération du président actuel ;
* récupération du conseil d’administration actuel ;
* API REST centrale ;
* documentation OpenAPI / Swagger ;
* interface d’administration centralisée et endpoints associés ;
* journalisation des actions sensibles ;
* déploiement Docker ;
* sauvegarde de la base de données et des fichiers médias.

---

## 5. Hors périmètre

Le projet n’inclut pas :

* développement d’un système d’authentification maison ;
* gestion de mots de passe ;
* gestion de la double authentification Google ;
* gestion de la sécurité du compte Google ;
* remplacement complet de Google Workspace ;
* synchronisation bidirectionnelle complexe avec Google ;
* gestion RH avancée ;
* système de paie ou comptabilité ;
* gestion documentaire complète ;
* développement de toutes les applications satellites.

Les applications satellites devront consommer l’API centrale, mais leur développement reste hors périmètre de ce cahier des charges.

---

# 6. Architecture générale

## 6.1 Architecture cible

```text
Google OAuth / OpenID Connect
        ↓
Application centrale / API membres
        ↓
Base de données métier
        ↓
Applications satellites
```

## 6.2 Rôle des composants

### Google OAuth / OpenID Connect

Google est responsable de :

* l’authentification des utilisateurs ;
* la vérification du compte Google ;
* la fourniture d’un identifiant stable `sub` ;
* la fourniture de l’adresse e-mail ;
* la fourniture du statut de vérification de l’e-mail ;
* éventuellement la fourniture du prénom, nom et avatar.

Google ne stocke pas les droits métier de l’association.

### Application centrale / API membres

L’application centrale est responsable de :

* vérifier les tokens Google ;
* extraire l’identité Google ;
* retrouver le membre correspondant en base ;
* refuser l’accès aux comptes inconnus ;
* gérer les données métier ;
* calculer les permissions effectives ;
* exposer les endpoints utilisés par les applications satellites ;
* appliquer les règles d’autorisation sur ses propres endpoints ;
* journaliser les actions sensibles.

### Base de données métier

La base de données est la **source de vérité métier**.

Elle stocke :

* les membres ;
* les identifiants Google associés ;
* les groupes ;
* les permissions ;
* les associations membre-groupe ;
* les associations groupe-permission ;
* les mandats (rôles de chaque personne durant chaque mandat);
* le président actuel ;
* les membres actuels du conseil d’administration ;
* l’historique utile.

### Applications satellites

Les applications satellites sont consommatrices de l’API centrale.

Elles doivent :

* utiliser Google pour connecter l’utilisateur ;
* transmettre le token au backend ou à l’API centrale ;
* demander les informations utilisateur via `/me` ;
* vérifier les permissions via l’API centrale ;
* éviter de coder leur logique autour des noms de groupes ;
* éviter de stocker durablement une copie locale des permissions.

---

# 7. Principes de conception

## 7.1 Séparation authentification / métier

Le système doit séparer strictement :

* **authentification** : assurée par Google ;
* **identité métier** : stockée dans la base centrale ;
* **autorisations** : calculées par l’API centrale.

Google répond à la question :

```text
Qui est cette personne ?
```

La base métier répond à la question :

```text
Quel membre de l’association est-ce ?
```

Le système RBAC répond à la question :

```text
Qu’a-t-il le droit de faire ?
```

## 7.2 Identifiant principal

Le champ `google_sub` doit être utilisé comme identifiant technique stable.

L’adresse e-mail doit être unique, mais ne doit pas être considérée comme clé technique principale, car elle peut changer.

Règles :

* `members.id` : identifiant interne UUID ;
* `members.google_sub` : identifiant Google stable, unique ;
* `members.email` : identifiant secondaire unique ;
* les applications satellites ne doivent pas utiliser l’e-mail comme identifiant principal durable.

---

# 8. Modèle de données

## 8.1 Vue d’ensemble

Le modèle de données recommandé est relationnel.

Base recommandée : **PostgreSQL**.

Tables principales :

* `members`
* `groups`
* `permissions`
* `member_groups`
* `group_permissions`
* `poles`
* `positions`
* `position_groups`
* `mandates`
* `applications`
* `application_permissions`
* `logs`
* `server_events`
* `app_settings`

> Le schéma détaillé (colonnes, types, index, clés étrangères) et son diagramme entité-association
> sont maintenus dans **`DATABASE.md`**, aligné sur les modèles SQLAlchemy et les migrations Alembic.

---

## 8.2 Table `members`

### Rôle

Stocker les membres connus de l’association.

### Champs principaux

| Champ                 | Type recommandé | Obligatoire | Description                        |
| --------------------- | --------------: | ----------: | ---------------------------------- |
| `id`                  |            UUID |         Oui | Identifiant interne du membre      |
| `google_sub`          |         VARCHAR |         Oui | Identifiant stable Google          |
| `email`               |         VARCHAR |         Oui | Adresse e-mail Google              |
| `email_verified`      |         BOOLEAN |         Oui | Statut de l'email (défaut `false`) |
| `account_type`        |         VARCHAR |         Oui | `person` ou `functional`           |
| `first_name`          |         VARCHAR |         Non | Prénom (compte `person`)           |
| `last_name`           |         VARCHAR |         Non | Nom (compte `person`)              |
| `phone`               |         VARCHAR |         Non | Téléphone (compte `person`)        |
| `birth_date`          |            DATE |         Non | Date de naissance (compte `person`) |
| `role`                |         VARCHAR |         Non | Libellé du poste (compte `functional`) |
| `profile_picture_url` |            TEXT |         Non | Photo Google éventuelle            |
| `membership_form_url` |            TEXT |         Non | URL du bulletin d’adhésion PDF     |
| `hubspot_id`          |         VARCHAR |         Non | Identifiant HubSpot (compte `person`) |
| `slack_id`            |         VARCHAR |         Non | Identifiant Slack (compte `person`) |
| `status`              |         VARCHAR |         Oui | Statut métier du membre            |
| `created_at`          |       TIMESTAMP |         Oui | Date de création                   |
| `updated_at`          |       TIMESTAMP |         Oui | Date de dernière modification      |
| `disabled_at`         |       TIMESTAMP |         Non | Date de désactivation              |
| `last_login_at`       |       TIMESTAMP |         Non | Dernière authentification          |

### Types de compte (liste contrôlée)

| `account_type` | Description |
| -------------- | ----------- |
| `person`       | Une personne physique. Porte les champs d’identité ; `role` reste `NULL`. |
| `functional`   | Un compte de fonction (ex. `responsable.dsi@…`). Porte `role` ; les champs d’identité restent `NULL`. Conserve ses groupes et permissions, mais n’a ni mandat ni bulletin d’adhésion. |

### Contraintes

* clé primaire : `id`
* unicité : `google_sub`
* unicité : `email`
* `status` doit appartenir à une liste contrôlée (`CHECK`).
* `account_type` doit appartenir à une liste contrôlée (`CHECK`).

### Statuts recommandés

```text
active
alumni
disabled
```

### Règles de cohérence

* Un membre `disabled` ne doit pas pouvoir accéder aux applications satellites.
* Un compte Google non associé à un membre actif doit être refusé.
* Les champs propres à un type de compte doivent rester `NULL` sur l’autre type.

---

## 8.3 Table `groups`

### Rôle

Stocker les groupes métier ou rôles associatifs.

### Champs principaux

| Champ         | Type recommandé | Obligatoire | Description                       |
| ------------- | --------------: | ----------: | --------------------------------- |
| `id`          |            UUID |         Oui | Identifiant interne du groupe     |
| `code`        |         VARCHAR |         Oui | Code stable du groupe             |
| `name`        |         VARCHAR |         Oui | Nom lisible                       |
| `description` |            TEXT |         Non | Description du groupe             |
| `is_system`   |         BOOLEAN |         Oui | Indique si le groupe est critique |
| `created_at`  |       TIMESTAMP |         Oui | Date de création                  |
| `updated_at`  |       TIMESTAMP |         Oui | Date de modification              |

### Exemples de groupes

```text
superadministrateur
membre
conseil_administration
president
tresorier
secretaire
administrateur_application
```

### Contraintes

* clé primaire : `id`
* unicité : `code`
* `code` doit être stable et ne pas dépendre du libellé affiché.

### Règles de cohérence

* Les groupes système critiques ne doivent pas être supprimables depuis une interface standard.
* Modifier le nom affiché d’un groupe ne doit pas modifier son code stable.

---

## 8.4 Table `permissions`

### Rôle

Stocker les permissions disponibles dans le système.

### Champs principaux

| Champ         | Type recommandé | Obligatoire | Description                          |
| ------------- | --------------: | ----------: | ------------------------------------ |
| `id`          |            UUID |         Oui | Identifiant interne de la permission |
| `code`        |         VARCHAR |         Oui | Code stable de permission            |
| `name`        |         VARCHAR |         Oui | Nom lisible                          |
| `description` |            TEXT |         Non | Description                          |
| `scope`       |         VARCHAR |         Non | Domaine fonctionnel                  |
| `is_system`   |         BOOLEAN |         Oui | Permission critique ou système       |
| `created_at`  |       TIMESTAMP |         Oui | Date de création                     |
| `updated_at`  |       TIMESTAMP |         Oui | Date de modification                 |

### Exemples de permissions

```text
*
eticmembers.profile.read
eticmembers.profile.update
eticmembers.members.read
eticmembers.members.create
eticmembers.members.update
eticmembers.members.delete
eticmembers.members.disable
eticmembers.groups.read
eticmembers.groups.manage
eticmembers.permissions.read
eticmembers.permissions.manage
eticmembers.apps.read
eticmembers.apps.manage
eticmembers.board.read
eticmembers.board.manage
eticmembers.president.read
eticmembers.president.manage
eticmembers.settings.read
eticmembers.settings.manage
eticmembers.logs.read
eticdocs.read
eticdocs.manage
```

### Contraintes

* clé primaire : `id`
* unicité : `code`
* le code doit être stable ;
* le code doit suivre une convention claire :

```text
{app_code}.ressource.action
```

Chaque code est préfixé par le code de l’application propriétaire. Les permissions de l’application centrale utilisent le préfixe `eticmembers.` (ex. `eticmembers.members.read`) ; celles d’une application satellite utilisent son `applications.code` (ex. `eticdocs.read`). Le préfixe est validé à la création contre les applications déclarées.

### Permission joker

Le code spécial `*` est un joker : le membre qui le détient, via le groupe `superadministrateur`, passe tous les contrôles de permission — y compris la garde qui protège les groupes et permissions marqués `is_system`.

---

## 8.5 Table `member_groups`

### Rôle

Stocker l’appartenance des membres aux groupes.

### Champs principaux

| Champ        | Type recommandé | Obligatoire | Description                     |
| ------------ | --------------: | ----------: | ------------------------------- |
| `member_id`  |            UUID |         Oui | Référence vers `members.id`     |
| `group_id`   |            UUID |         Oui | Référence vers `groups.id`      |
| `created_at` |       TIMESTAMP |         Oui | Date d’attribution              |
| `created_by` |            UUID |         Non | Membre ayant attribué le groupe |

### Contraintes

* clé primaire composée : `(member_id, group_id)`
* clé étrangère : `member_id` vers `members.id`
* clé étrangère : `group_id` vers `groups.id`

### Règles de cohérence

* Un même membre ne doit pas être deux fois dans le même groupe.
* L’attribution ou le retrait d’un groupe doit être journalisé.
* Les groupes critiques doivent être attribués uniquement par des membres autorisés.

---

## 8.6 Table `group_permissions`

### Rôle

Stocker les permissions accordées à chaque groupe.

### Champs principaux

| Champ           | Type recommandé | Obligatoire | Description                        |
| --------------- | --------------: | ----------: | ---------------------------------- |
| `group_id`      |            UUID |         Oui | Référence vers `groups.id`         |
| `permission_id` |            UUID |         Oui | Référence vers `permissions.id`    |
| `created_at`    |       TIMESTAMP |         Oui | Date d’association                 |
| `created_by`    |            UUID |         Non | Membre ayant associé la permission |

### Contraintes

* clé primaire composée : `(group_id, permission_id)`
* clé étrangère : `group_id` vers `groups.id`
* clé étrangère : `permission_id` vers `permissions.id`

### Règles de cohérence

* Une même permission ne doit pas être associée deux fois au même groupe.
* Toute modification doit être journalisée.
* Les permissions système critiques doivent être modifiables uniquement par des administrateurs autorisés.

---

## 8.7 Table `mandates`

### Rôle

Stocker les mandats, rôles historiques ou responsabilités temporelles.

Chaque entrée de cette table correspond à la prise de poste d’une personne sur une année de mandat donnée.

Cette table est utile pour représenter :

* le président actuel ;
* les anciens présidents ;
* les membres actuels du conseil d’administration ;
* les anciens membres du conseil d’administration ;
* les postes rattachés à une année de mandat.

### Champs principaux

| Champ          | Type recommandé | Obligatoire | Description                          |
| -------------- | --------------: | ----------: | ------------------------------------ |
| `id`           |            UUID |         Oui | Identifiant du mandat                |
| `member_id`    |            UUID |         Oui | Membre concerné                      |
| `position_id`  |            UUID |         Oui | Poste officiel tenu (voir §8.12)     |
| `mandate_year` |         VARCHAR |         Oui | Année de mandat                      |
| `created_at`   |       TIMESTAMP |         Oui | Date de création                     |
| `updated_at`   |       TIMESTAMP |         Oui | Date de modification                 |

Un mandat relie un **membre** à un **poste** pour une année de mandat. Tout ce qui décrit la fonction elle-même — la catégorie contrôlée, le libellé lisible, le pôle et les groupes obligatoires — appartient au poste référencé (table `positions`, §8.12). Le mandat ne duplique donc aucune métadonnée de fonction : il ne porte que la clé étrangère.

En lecture, l’API et la table d’administration exposent malgré tout un champ `pole` plat : il est résolu à travers le poste (`positions.pole_id` → `poles.code`) et non stocké sur le mandat.

### Catégories de poste (liste contrôlée)

La catégorie est la classe stable et exploitable par la machine ; elle vit sur `positions.category`. Valeurs autorisées et libellé par défaut :

| `category`          | Libellé par défaut |
| ------------------- | ------------------ |
| `president`         | Président                |
| `secretary_general` | Secrétaire général       |
| `treasurer`         | Trésorier                |
| `board`             | Conseil d'administration |
| `member`            | Membre                   |
| `other`             | Autre                    |

Les catégories `president`, `secretary_general` et `treasurer` sont des postes de bureau : au plus un titulaire par année de mandat (voir contraintes).

### Contraintes

* clé primaire : `id`
* clé étrangère : `member_id` vers `members.id` (`ON DELETE CASCADE`)
* clé étrangère : `position_id` vers `positions.id` (`ON DELETE RESTRICT` : un poste encore porteur de mandats n’est pas supprimable)
* `mandate_year` doit suivre le format `YYYY-YYYY`, par exemple `2026-2027`.
* unicité : `(member_id, position_id, mandate_year)` — une personne tient un poste donné au plus une fois par année. Le pôle ne discrimine plus un mandat : il est déduit du poste.
* une même année de mandat peut contenir plusieurs entrées, et l’ensemble de ces entrées permet de reconstituer le mandat de l’année concernée.
* les postes de bureau (`category` = `president`, `secretary_general`, `treasurer`) sont limités à un seul titulaire par année de mandat.

### Règle importante

Le groupe `president` peut servir aux droits, mais la table `mandates` doit servir à représenter le mandat historique et temporel.

Cela évite de confondre :

```text
avoir les droits du président
```

et

```text
être officiellement président sur une période donnée
```

---

## 8.8 Table `applications`

### Rôle

Référencer les applications satellites connues.

### Champs principaux

| Champ         | Type recommandé | Obligatoire | Description                  |
| ------------- | --------------: | ----------: | ---------------------------- |
| `id`          |            UUID |         Oui | Identifiant de l’application |
| `code`        |         VARCHAR |         Oui | Code stable                  |
| `name`        |         VARCHAR |         Oui | Nom lisible                  |
| `description` |            TEXT |         Non | Description                  |
| `base_url`    |            TEXT |         Non | URL principale               |
| `is_active`   |         BOOLEAN |         Oui | Application active ou non    |
| `created_at`  |       TIMESTAMP |         Oui | Date de création             |
| `updated_at`  |       TIMESTAMP |         Oui | Date de modification         |

### Exemples

```text
intranet
gestion_evenements
gestion_documents
outil_votes
```

---

## 8.9 Table `application_permissions`

### Rôle

Optionnelle.

Permet d’associer explicitement certaines permissions à une application satellite.

### Champs principaux

| Champ            | Type recommandé | Obligatoire | Description           |
| ---------------- | --------------: | ----------: | --------------------- |
| `application_id` |            UUID |         Oui | Application concernée |
| `permission_id`  |            UUID |         Oui | Permission utilisée   |
| `created_at`     |       TIMESTAMP |         Oui | Date d’association    |

### Utilité

Cette table permet :

* de documenter quelles permissions sont utilisées par quelle application ;
* d’éviter les permissions inutilisées ;
* de faciliter l’audit des droits ;
* de générer une documentation des permissions par application.

---

## 8.10 Table `logs`

### Rôle

Journaliser les actions sensibles des utilisateurs.

> La table est nommée `logs` (renommée depuis `audit_logs`). Le chemin réseau reste
> `/api/v1/audit-logs`, afin que les filtres anti-pub bloquant `/logs` ne cassent pas la
> fonctionnalité.

### Champs principaux

| Champ             | Type recommandé | Obligatoire | Description                     |
| ----------------- | --------------: | ----------: | ------------------------------- |
| `id`              |            UUID |         Oui | Identifiant du log              |
| `actor_member_id` |            UUID |         Non | Membre ayant réalisé l’action   |
| `application_id`  |            UUID |         Non | Application satellite à l’origine |
| `action`          |         VARCHAR |         Oui | Action réalisée                 |
| `resource_type`   |         VARCHAR |         Oui | Type de ressource               |
| `resource_id`     |            UUID |         Non | Identifiant de la ressource     |
| `old_value`       |           JSONB |         Non | Ancienne valeur                 |
| `new_value`       |           JSONB |         Non | Nouvelle valeur                 |
| `ip_address`      |            INET |         Non | Adresse IP                      |
| `user_agent`      |            TEXT |         Non | User-Agent                      |
| `created_at`      |       TIMESTAMP |         Oui | Date de l’événement             |

### Contraintes

* clé primaire : `id`
* table en **ajout seul** : aucune mise à jour ni suppression via l’API.
* `resource_id` est un UUID nu, **sans clé étrangère** : il désigne une table différente selon `resource_type` et doit survivre à la suppression de la ressource.

### Exemples d’actions

```text
member.created
member.updated
member.disabled
member.deleted
group.created
group.updated
group.deleted
member_group.added
member_group.removed
permission.created
permission.updated
permission.deleted
group_permission.added
group_permission.removed
mandate.created
mandate.updated
mandate.deleted
position.created
position.deleted
pole.created
pole.deleted
authz.denied
```

---

## 8.11 Table `poles`

### Rôle

Stocker la liste contrôlée et administrable des pôles de l’association.

Un pôle organise les membres ; il ne porte **aucun droit**. Il est distinct d’un groupe de permissions (voir §17.1).

### Champs principaux

| Champ         | Type recommandé | Obligatoire | Description                    |
| ------------- | --------------: | ----------: | ------------------------------ |
| `id`          |            UUID |         Oui | Identifiant du pôle            |
| `code`        |         VARCHAR |         Oui | Code stable du pôle            |
| `name`        |         VARCHAR |         Oui | Nom lisible                    |
| `description` |            TEXT |         Non | Description                    |
| `is_system`   |         BOOLEAN |         Oui | Pôle critique, non supprimable |
| `created_at`  |       TIMESTAMP |         Oui | Date de création               |
| `updated_at`  |       TIMESTAMP |         Oui | Date de modification           |

### Valeurs initiales

```text
marketing
si
commercial
tresorerie
presidence
performance
```

### Contraintes

* clé primaire : `id`
* unicité : `code`
* un pôle est référencé par les **postes** qu’il contient (`positions.pole_id`), jamais directement par un mandat ;
* un pôle encore porteur de postes n’est pas supprimable (`ON DELETE RESTRICT`).

---

## 8.12 Table `positions`

### Rôle

Stocker les **postes** officiels de l’association : les fonctions organisationnelles contrôlées (Président, Responsable DSI, Chargé SI…).

Le poste porte tout ce qui décrit la fonction — sa catégorie, son pôle, son appartenance au bureau et les groupes qu’il octroie — de sorte qu’un mandat (§8.7) n’ait qu’à le référencer.

### Champs principaux

| Champ         | Type recommandé | Obligatoire | Description                              |
| ------------- | --------------: | ----------: | ---------------------------------------- |
| `id`          |            UUID |         Oui | Identifiant du poste                     |
| `code`        |         VARCHAR |         Oui | Code stable du poste                     |
| `name`        |         VARCHAR |         Oui | Nom lisible                              |
| `description` |            TEXT |         Non | Description                              |
| `category`    |         VARCHAR |         Oui | Catégorie contrôlée (voir §8.7)          |
| `pole_id`     |            UUID |         Oui | Pôle auquel la fonction appartient       |
| `is_board`    |         BOOLEAN |         Oui | Le titulaire siège au conseil d’administration |
| `is_system`   |         BOOLEAN |         Oui | Poste critique, non supprimable          |
| `created_at`  |       TIMESTAMP |         Oui | Date de création                         |
| `updated_at`  |       TIMESTAMP |         Oui | Date de modification                     |

### Contraintes

* clé primaire : `id`
* unicité : `code`
* clé étrangère : `pole_id` vers `poles.id` (`ON DELETE RESTRICT`)
* `category` doit appartenir à la liste contrôlée des catégories de poste (§8.7).

### Règles de cohérence

* Un poste appartient à **exactement un** pôle : le pôle qualifie la *fonction*, pas la personne-année qui l’occupe. Une fonction exercée dans plusieurs pôles (« Membre ») est donc modélisée comme un poste par pôle : `membre_marketing`, `membre_si`, etc.
* `is_board` est **dérivé** de `category` (vrai pour `president`, `secretary_general`, `treasurer`, `board`) : il est persisté mais jamais fourni directement par un appelant.
* Un poste encore porteur de mandats n’est pas supprimable.

---

## 8.13 Table `position_groups`

### Rôle

Stocker les groupes qu’un poste octroie obligatoirement à son titulaire (voir §17).

### Champs principaux

| Champ         | Type recommandé | Obligatoire | Description                     |
| ------------- | --------------: | ----------: | ------------------------------- |
| `position_id` |            UUID |         Oui | Référence vers `positions.id`   |
| `group_id`    |            UUID |         Oui | Référence vers `groups.id`      |
| `created_at`  |       TIMESTAMP |         Oui | Date d’association              |
| `created_by`  |            UUID |         Non | Membre ayant associé le groupe  |

### Contraintes

* clé primaire composée : `(position_id, group_id)`
* clé étrangère : `position_id` vers `positions.id`
* clé étrangère : `group_id` vers `groups.id`

### Règles de cohérence

* L’octroi est **dynamique** : les groupes ne sont accordés que tant que le membre détient le poste sur le mandat **courant**. Ils ne sont jamais écrits dans `member_groups`.

---

## 8.14 Table `server_events`

### Rôle

Journaliser les **incidents techniques** : exceptions non gérées, sauvegardes échouées, tâches de fond en erreur. Distincte de `logs`, qui trace les actions des utilisateurs.

Elle permet aux administrateurs de suivre la santé de la plateforme depuis l’interface.

### Champs principaux

| Champ                   | Type recommandé | Obligatoire | Description                              |
| ----------------------- | --------------: | ----------: | ---------------------------------------- |
| `id`                    |            UUID |         Oui | Identifiant de l’événement               |
| `level`                 |         VARCHAR |         Oui | `warning`, `error` ou `critical`         |
| `source`                |         VARCHAR |         Oui | Origine : `exception`, `backup`, `task`… |
| `message`               |         VARCHAR |         Oui | Résumé lisible                           |
| `detail`                |            TEXT |         Non | Trace complète, déjà expurgée            |
| `context`               |           JSONB |         Non | Contexte structuré                       |
| `http_method`           |         VARCHAR |         Non | Méthode HTTP si issue d’une requête      |
| `path`                  |         VARCHAR |         Non | Chemin HTTP si issue d’une requête       |
| `status_code`           |         INTEGER |         Non | Code de statut HTTP                      |
| `resolved`              |         BOOLEAN |         Oui | Incident marqué résolu                   |
| `resolved_at`           |       TIMESTAMP |         Non | Date de résolution                       |
| `resolved_by_member_id` |            UUID |         Non | Membre ayant résolu l’incident           |
| `created_at`            |       TIMESTAMP |         Oui | Date de l’événement                      |

### Règles de cohérence

* L’écriture se fait sur **sa propre transaction**, afin qu’une entrée survive au rollback de la transaction de requête qui l’a déclenchée.
* Une ligne peut être marquée résolue, mais n’est jamais modifiée ni supprimée autrement.
* Le détail est expurgé de tout secret ou token à l’écriture.

---

## 8.15 Table `app_settings`

### Rôle

Stocker la valeur **vivante** des réglages qu’un administrateur peut modifier depuis la page « Paramètres » (permission `eticmembers.settings.manage`) sans redéploiement : rétention des sauvegardes, cadence CRON des sauvegardes, date de bascule de l’année de mandat.

### Champs principaux

| Champ        | Type recommandé | Obligatoire | Description                  |
| ------------ | --------------: | ----------: | ---------------------------- |
| `key`        |         VARCHAR |         Oui | Clé du réglage (clé primaire) |
| `value`      |            TEXT |         Oui | Valeur, stockée en texte     |
| `created_at` |       TIMESTAMP |         Oui | Date de création             |
| `updated_at` |       TIMESTAMP |         Oui | Date de modification         |

### Contraintes

* clé primaire : `key` (cette table n’a pas d’`id` UUID).

### Règles de cohérence

* **Seules les clés surchargées sont stockées** : une clé absente signifie « utiliser la valeur par défaut du `.env` ».
* Les valeurs sont converties vers leur type réel par le registre de réglages.

---

# 9. Gestion de l’authentification

## 9.1 Principe général

L’authentification doit être réalisée avec **Google OAuth / OpenID Connect**.

Flux général :

1. L’utilisateur clique sur “Se connecter avec Google”.
2. L’utilisateur est redirigé vers Google.
3. Google authentifie l’utilisateur.
4. Google renvoie un token à l’application.
5. Le backend vérifie le token.
6. Le backend extrait le `sub`.
7. Le backend recherche le membre correspondant en base.
8. Si le membre existe et est actif, l’accès est autorisé.
9. Sinon, l’accès est refusé.

---

## 9.2 Données Google à récupérer

Le backend doit récupérer au minimum :

```text
sub
email
email_verified
```

Il peut également récupérer :

```text
given_name
family_name
picture
name
```

Le champ `sub` est obligatoire pour l’association avec un membre.

---

## 9.3 Règles de vérification du token

Le backend doit vérifier :

* le type de token attendu ;
* la signature du token ;
* l’émetteur ;
* l’audience ;
* l’expiration ;
* la date d’émission ;
* le `sub` ;
* le statut `email_verified` ;
* éventuellement le domaine de l’e-mail si l’association veut restreindre à un domaine Google précis.

Un token non vérifié doit être refusé.

Un token expiré doit être refusé.

Un token dont l’audience ne correspond pas au client OAuth attendu doit être refusé.

Un e-mail non vérifié doit être refusé.

Pour une application web, le flux recommandé est :

```text
Authorization Code Flow avec PKCE
```

L’API centrale ne doit accepter qu’un token dont l’usage est clairement défini.

Pour l’identification d’un utilisateur, le token attendu doit être un **ID token OpenID Connect** valide, destiné au client OAuth autorisé.

Les tokens doivent être refusés par défaut si :

* leur audience ne correspond pas exactement à un client OAuth autorisé ;
* leur type est ambigu ;
* ils proviennent d’un client OAuth non déclaré ;
* ils sont transmis dans une URL ;
* ils apparaissent dans les logs applicatifs.

---

## 9.4 Association avec la base métier

Après vérification du token :

1. Extraire `sub`.
2. Chercher un membre avec `members.google_sub = sub`.
3. Si aucun membre n’est trouvé :

   * refuser l’accès par défaut ;
   * ou créer un membre uniquement si l’auto-enrôlement a été explicitement activé.
4. Vérifier que le membre n’est pas désactivé.
5. Retourner les informations métier utiles.

---

## 9.5 Auto-enrôlement

Par défaut, l’auto-enrôlement doit être désactivé.

### Comportement recommandé

```text
Compte Google inconnu → accès refusé
```

### Option possible

L’auto-enrôlement peut être ajouté ultérieurement, mais uniquement avec validation explicite.

Dans ce cas :

* le compte Google est ajouté comme membre `active` ;
* aucun droit sensible n’est accordé automatiquement (les droits proviennent des groupes RBAC, aucun n’est attribué) ;
* un administrateur doit attribuer ses groupes ;
* l’action doit être journalisée.

---

## 9.6 Gestion des sessions

L’application centrale peut fonctionner selon deux approches.

### Option A — Token Google transmis à l’API centrale

L’application satellite transmet le token Google à l’API centrale.

Avantages :

* simple à comprendre ;
* peu de logique de session à maintenir ;
* adapté à un premier MVP.

Limites :

* chaque backend satellite doit gérer correctement les tokens ;
* nécessite une validation stricte à chaque appel ou un cache court.

### Option B — Session applicative interne

Après validation Google, l’application centrale crée sa propre session ou son propre token interne.

Avantages :

* meilleure maîtrise des sessions ;
* possibilité de révocation interne ;
* meilleure séparation entre Google et les applications satellites.

Limites :

* plus complexe ;
* nécessite une gestion sécurisée des sessions, cookies ou JWT internes.

### Recommandation

Pour une association étudiante avec moyens limités :

* utiliser une validation Google côté backend pour le MVP ;
* prévoir une évolution vers une session interne si plusieurs applications satellites nécessitent une expérience SSO plus avancée.

Si des sessions internes sont ajoutées, elles doivent respecter les règles suivantes :

* expiration courte ou raisonnable ;
* révocation possible côté serveur ;
* renouvellement des sessions après connexion ;
* cookies `HttpOnly`, `Secure` et `SameSite` si des cookies sont utilisés ;
* protection CSRF pour les actions sensibles utilisant des cookies ;
* aucune donnée sensible stockée durablement côté navigateur.

---

# 10. Gestion des droits

## 10.1 Modèle RBAC

Le modèle de droits doit être fondé sur le principe suivant :

```text
Membre → Groupes → Permissions
```

Un membre appartient à un ou plusieurs groupes.

Chaque groupe possède une ou plusieurs permissions.

Les permissions effectives d’un membre sont l’union des permissions de tous ses groupes.

---

## 10.2 Exemples

### Membre classique

Groupes :

```text
membre
```

Permissions :

```text
eticmembers.profile.read
```

### Membre du conseil d’administration

Groupes :

```text
membre
conseil_administration
```

Permissions :

```text
eticmembers.profile.read
eticmembers.members.read
eticmembers.board.read
eticmembers.president.read
```

### Président

Groupes :

```text
membre
conseil_administration
president
```

Permissions :

```text
eticmembers.profile.read
eticmembers.members.read
eticmembers.members.create
eticmembers.members.update
eticmembers.members.delete
eticmembers.groups.manage
eticmembers.permissions.manage
eticmembers.apps.manage
eticmembers.board.read
eticmembers.board.manage
eticmembers.president.read
eticmembers.president.manage
eticmembers.settings.manage
```

---

## 10.3 Règle de conception majeure

Les applications satellites ne doivent pas coder leurs règles autour des noms de groupes.

À éviter :

```text
if user is president
```

À faire :

```text
if user has permission members.delete
```

Cette règle est essentielle.

Elle permet de modifier les droits du groupe `president` sans modifier le code des applications satellites.

---

## 10.4 Permissions minimales à prévoir

### Profil

```text
eticmembers.profile.read
eticmembers.profile.update
```

### Membres

```text
eticmembers.members.read
eticmembers.members.create
eticmembers.members.update
eticmembers.members.delete
eticmembers.members.disable
```

### Groupes

```text
eticmembers.groups.read
eticmembers.groups.manage
```

### Permissions

```text
eticmembers.permissions.read
eticmembers.permissions.manage
```

### Applications

```text
eticmembers.apps.read
eticmembers.apps.manage
```

### Applications satellites

```text
eticdocs.read
eticdocs.manage
```

### Association

```text
eticmembers.board.read
eticmembers.board.manage
eticmembers.president.read
eticmembers.president.manage
```

### Paramètres

```text
eticmembers.settings.read
eticmembers.settings.manage
```

### Audit

```text
eticmembers.logs.read
```

---

## 10.5 Vérification d’une permission

Une application satellite doit vérifier une permission avant d’autoriser une action sensible.

Exemple :

```text
Action demandée : supprimer un membre
Permission nécessaire : members.delete
```

Flux :

1. L’utilisateur demande l’action.
2. L’application récupère l’identité du membre via `/me`.
3. L’application vérifie que `eticmembers.members.delete` est présente dans les permissions.
4. Si oui, l’action est autorisée.
5. Sinon, l’action est refusée.

Pour les actions critiques, l’application satellite peut appeler explicitement :

```http
POST /authz/check
```

---

# 11. API centrale

## 11.1 Principes généraux

L’API doit être une API REST JSON.

Format recommandé :

```text
/api/v1
```

Exemple :

```http
GET /api/v1/me
```

L’API doit être documentée avec OpenAPI / Swagger.

Toutes les réponses doivent être en JSON.

Toutes les erreurs doivent suivre un format standard.

---

## 11.2 Format standard des erreurs

Exemple :

```json
{
  "error": {
    "code": "forbidden",
    "message": "Permission insuffisante.",
    "details": {
      "required_permission": "members.delete"
    }
  }
}
```

Codes d’erreur recommandés :

| Code HTTP | Cas                               |
| --------: | --------------------------------- |
|     `400` | Requête invalide                  |
|     `401` | Non authentifié                   |
|     `403` | Permission insuffisante           |
|     `404` | Ressource introuvable             |
|     `409` | Conflit d’unicité ou de cohérence |
|     `422` | Données invalides                 |
|     `500` | Erreur serveur                    |

---

## 11.3 Endpoints utilisateur connecté

### `GET /me`

Rôle : récupérer les informations complètes du membre connecté.

Permission nécessaire :

```text
Aucune permission spécifique, mais utilisateur authentifié et membre actif obligatoire.
```

Réponse attendue :

```json
{
  "member_id": "uuid",
  "google_sub": "google-sub-id",
  "email": "membre@association.fr",
  "first_name": "Jean",
  "last_name": "Dupont",
  "status": "active",
  "groups": ["president", "conseil_administration"],
  "permissions": [
    "members.read",
    "members.create",
    "members.update",
    "members.delete",
    "apps.manage"
  ]
}
```

Erreurs possibles :

* `401` : token absent, invalide ou expiré ;
* `403` : membre désactivé ;
* `404` : compte Google non associé à un membre.

---

### `GET /me/groups`

Rôle : récupérer les groupes du membre connecté.

Réponse :

```json
{
  "member_id": "uuid",
  "groups": [
    {
      "id": "uuid",
      "code": "president",
      "name": "Président"
    }
  ]
}
```

---

### `GET /me/permissions`

Rôle : récupérer les permissions effectives du membre connecté.

Réponse :

```json
{
  "member_id": "uuid",
  "permissions": [
    "members.read",
    "members.update",
    "members.delete"
  ]
}
```

---

## 11.4 Endpoint de vérification d’autorisation

### `POST /authz/check`

Rôle : vérifier si le membre connecté possède une permission.

Corps de requête :

```json
{
  "permission": "members.delete"
}
```

Réponse si autorisé :

```json
{
  "allowed": true,
  "permission": "members.delete"
}
```

Réponse si refusé :

```json
{
  "allowed": false,
  "permission": "members.delete"
}
```

Permission nécessaire :

```text
Utilisateur authentifié.
```

Remarque :

Cet endpoint ne doit pas permettre de contourner les contrôles internes de l’API centrale. Chaque endpoint sensible doit aussi vérifier ses propres permissions côté serveur.

---

# 12. Endpoints de gestion des membres

## 12.1 `GET /members`

Rôle : lister les membres.

Permission nécessaire :

```text
eticmembers.members.read
```

Paramètres possibles :

| Paramètre | Description                     |
| --------- | ------------------------------- |
| `status`  | Filtrer par statut              |
| `group`   | Filtrer par groupe              |
| `search`  | Recherche nom, prénom ou e-mail |
| `limit`   | Nombre de résultats             |
| `offset`  | Pagination                      |

Réponse :

```json
{
  "items": [
    {
      "id": "uuid",
      "email": "membre@association.fr",
      "first_name": "Jean",
      "last_name": "Dupont",
      "status": "active"
    }
  ],
  "limit": 50,
  "offset": 0,
  "total": 1
}
```

---

## 12.2 `GET /members/{id}`

Rôle : récupérer le détail d’un membre.

Permission nécessaire :

```text
eticmembers.members.read
```

Réponse :

```json
{
  "id": "uuid",
  "google_sub": "google-sub-id",
  "email": "membre@association.fr",
  "email_verified": true,
  "first_name": "Jean",
  "last_name": "Dupont",
  "status": "active",
  "groups": ["membre", "president"],
  "mandates": [
    {
      "id": "uuid",
      "position_id": "uuid",
      "position": "Chargé Commercial",
      "category": "member",
      "pole": "commercial",
      "mandate_year": "2025-2026"
    },
    {
      "id": "uuid",
      "position_id": "uuid",
      "position": "Président",
      "category": "president",
      "pole": "presidence",
      "mandate_year": "2026-2027"
    }
  ],
  "permissions": ["eticmembers.profile.read", "eticmembers.members.read"]
}
```

La réponse doit permettre à l’interface d’administration d’afficher, pour chaque membre, l’historique des postes associés à ses mandats et de distinguer clairement les années de mandat précédentes et courante.

---

## 12.3 `POST /members`

Rôle : créer un membre.

Permission nécessaire :

```text
eticmembers.members.create
```

Corps de requête :

```json
{
  "google_sub": "google-sub-id",
  "email": "membre@association.fr",
  "first_name": "Jean",
  "last_name": "Dupont",
  "status": "active"
}
```

Règles :

* `google_sub` obligatoire ;
* `email` obligatoire ;
* `google_sub` unique ;
* `email` unique ;
* journalisation obligatoire.

Erreurs possibles :

* `409` si `google_sub` existe déjà ;
* `409` si `email` existe déjà ;
* `422` si données invalides.

---

## 12.4 `PATCH /members/{id}`

Rôle : modifier un membre.

Permission nécessaire :

```text
eticmembers.members.update
```

Corps de requête possible :

```json
{
  "email": "nouvelle.adresse@association.fr",
  "first_name": "Jean",
  "last_name": "Dupont",
  "status": "inactive"
}
```

Règles :

* toute modification sensible doit être journalisée ;
* le changement de `google_sub` doit être interdit ou fortement restreint ;
* la modification du statut doit désactiver les accès si le statut devient `disabled`.

---

## 12.5 `DELETE /members/{id}`

Rôle : supprimer un membre.

Permission nécessaire :

```text
eticmembers.members.delete
```

Recommandation :

Utiliser une suppression logique plutôt qu’une suppression physique.

Comportement recommandé :

```text
status = disabled
```

Raison :

* conservation de l’historique ;
* traçabilité ;
* cohérence des logs ;
* éviter de casser les références historiques.

---

## 12.6 `POST /members/{id}/disable`

Rôle : désactiver un membre sans le supprimer.

Permission nécessaire :

```text
eticmembers.members.disable
```

Réponse :

```json
{
  "id": "uuid",
  "status": "disabled",
  "disabled_at": "2026-06-08T12:00:00Z"
}
```

---

# 13. Endpoints de gestion des groupes

## 13.1 `GET /groups`

Rôle : lister les groupes.

Permission nécessaire :

```text
eticmembers.groups.read
```

Réponse :

```json
{
  "items": [
    {
      "id": "uuid",
      "code": "president",
      "name": "Président",
      "description": "Président de l’association"
    }
  ]
}
```

---

## 13.2 `POST /groups`

Rôle : créer un groupe.

Permission nécessaire :

```text
eticmembers.groups.manage
```

Corps de requête :

```json
{
  "code": "responsable_evenements",
  "name": "Responsable événements",
  "description": "Groupe des responsables événements"
}
```

Règles :

* `code` unique ;
* `code` en minuscules recommandé ;
* pas d’espaces ;
* préférer le snake_case.

---

## 13.3 `PATCH /groups/{id}`

Rôle : modifier un groupe.

Permission nécessaire :

```text
eticmembers.groups.manage
```

Corps de requête :

```json
{
  "name": "Responsables événements",
  "description": "Groupe chargé des événements"
}
```

Règles :

* le changement de `code` doit être interdit par défaut ;
* les groupes système ne doivent pas être modifiables sans autorisation spéciale.

---

## 13.4 `DELETE /groups/{id}`

Rôle : supprimer un groupe.

Permission nécessaire :

```text
eticmembers.groups.manage
```

Règles :

* refuser la suppression si le groupe est système ;
* refuser ou demander confirmation si des membres sont encore associés ;
* journaliser la suppression.

---

## 13.5 `POST /members/{id}/groups`

Rôle : attribuer un groupe à un membre.

Permission nécessaire :

```text
eticmembers.groups.manage
```

Corps de requête :

```json
{
  "group_code": "conseil_administration"
}
```

Réponse :

```json
{
  "member_id": "uuid",
  "group_code": "conseil_administration",
  "assigned": true
}
```

---

## 13.6 `DELETE /members/{id}/groups/{group_code}`

Rôle : retirer un groupe à un membre.

Permission nécessaire :

```text
eticmembers.groups.manage
```

Réponse :

```json
{
  "member_id": "uuid",
  "group_code": "conseil_administration",
  "removed": true
}
```

---

# 14. Endpoints de gestion des permissions

## 14.1 `GET /permissions`

Rôle : lister les permissions.

Permission nécessaire :

```text
eticmembers.permissions.read
```

Réponse :

```json
{
  "items": [
    {
      "id": "uuid",
      "code": "members.read",
      "name": "Lire les membres",
      "description": "Permet de consulter les membres"
    }
  ]
}
```

---

## 14.2 `POST /permissions`

Rôle : créer une permission.

Permission nécessaire :

```text
eticmembers.permissions.manage
```

Corps de requête :

```json
{
  "code": "events.manage",
  "name": "Gérer les événements",
  "description": "Permet de créer, modifier et supprimer des événements"
}
```

Exemple de permission spécifique à une application satellite :

```json
{
  "code": "eticdocs.manage",
  "name": "Gérer les documents EticDocs",
  "description": "Permet de gérer les documents de l'application satellite EticDocs"
}
```

Règles :

* `code` unique ;
* format recommandé : `resource.action` ;
* éviter les permissions trop vagues ;
* journalisation obligatoire.

---

## 14.3 `PATCH /permissions/{id}`

Rôle : modifier une permission.

Permission nécessaire :

```text
eticmembers.permissions.manage
```

Règles :

* le changement du `code` doit être interdit par défaut ;
* modifier le nom ou la description est autorisé ;
* toute modification doit être journalisée.

---

## 14.4 `DELETE /permissions/{id}`

Rôle : supprimer une permission.

Permission nécessaire :

```text
eticmembers.permissions.manage
```

Règles :

* refuser la suppression si la permission est système ;
* refuser la suppression si la permission est encore utilisée, sauf confirmation explicite ;
* journaliser l’action.

---

## 14.5 `POST /groups/{id}/permissions`

Rôle : associer une permission à un groupe.

Permission nécessaire :

```text
eticmembers.permissions.manage
```

Corps de requête :

```json
{
  "permission_code": "members.delete"
}
```

Réponse :

```json
{
  "group_id": "uuid",
  "permission_code": "members.delete",
  "assigned": true
}
```

---

## 14.6 `DELETE /groups/{id}/permissions/{permission_code}`

Rôle : retirer une permission d’un groupe.

Permission nécessaire :

```text
eticmembers.permissions.manage
```

Réponse :

```json
{
  "group_id": "uuid",
  "permission_code": "members.delete",
  "removed": true
}
```

---

# 15. Endpoints liés à l’association

## 15.1 `GET /association/current-president`

Rôle : récupérer le président actuel de l’association.

Permission nécessaire :

```text
eticmembers.president.read
```

Réponse :

```json
{
  "id": "uuid",
  "first_name": "Jean",
  "last_name": "Dupont",
  "email": "president@association.fr",
  "mandate": {
    "position": "Président",
    "category": "president",
    "pole": "presidence",
    "mandate_year": "2026-2027"
  }
}
```

Règles :

* le président actuel doit être déterminé depuis la table `mandates` ;
* il ne doit y avoir qu’un seul président actuel ;
* si aucun président actuel n’est défini, retourner une erreur claire.

---

## 15.2 `GET /association/current-board`

Rôle : récupérer les membres actuels du conseil d’administration.

Permission nécessaire :

```text
eticmembers.board.read
```

Réponse :

```json
{
  "items": [
    {
      "id": "uuid",
      "first_name": "Jean",
      "last_name": "Dupont",
      "email": "jean.dupont@association.fr",
      "position_id": "uuid",
      "position": "Président",
      "category": "president",
      "is_board": true,
      "pole": "presidence",
      "mandate_year": "2026-2027"
    }
  ]
}
```

---

## 15.3 `POST /association/mandates`

Rôle : créer un mandat.

Permission nécessaire :

```text
eticmembers.board.manage
```

Corps de requête :

```json
{
  "member_id": "uuid",
  "position_id": "uuid",
  "mandate_year": "2026-2027"
}
```

Règles :

* la création d’un mandat doit être journalisée ;
* une entrée de mandat correspond à une prise de poste sur une année de mandat donnée ;
* `position_id` est obligatoire et doit référencer un poste existant (voir §8.12) ; la catégorie, le libellé et le pôle sont lus depuis ce poste et ne sont jamais fournis à la création ;
* deux entrées avec la même combinaison `member_id` / `position_id` / `mandate_year` doivent être refusées ;
* les postes de bureau (`category` = `president`, `secretary_general`, `treasurer`) sont limités à un seul titulaire par année de mandat ;
* les incohérences d’année de mandat doivent être refusées.

---

# 16. Applications satellites

## 16.1 Principe d’intégration

Les applications satellites doivent utiliser l’API centrale comme source de vérité pour :

* identifier l’utilisateur connecté ;
* récupérer ses informations métier ;
* récupérer ses groupes ;
* récupérer ses permissions ;
* vérifier ses autorisations.

Elles ne doivent pas maintenir de copie durable des permissions.

Un cache temporaire est acceptable si :

* sa durée est courte ;
* il est invalidé régulièrement ;
* il ne sert pas de source de vérité ;
* les actions critiques revérifient les permissions côté serveur.

### 16.1.1 Sécurité d’intégration

Une application satellite ne doit pas être considérée comme fiable uniquement parce qu’elle est appelée depuis un domaine autorisé par CORS.

Pour les appels backend-to-backend, l’API centrale doit pouvoir identifier :

* le membre concerné ;
* l’application satellite appelante ;
* la permission ou la ressource demandée.

Chaque application satellite doit donc être déclarée dans la table `applications` et disposer d’un mécanisme d’authentification applicative.

Mécanismes possibles :

* secret applicatif robuste ;
* JWT signé par l’application satellite ;
* authentification mTLS si l’infrastructure le permet.

Règles :

* une application satellite révoquée ne doit plus pouvoir appeler l’API centrale ;
* une application satellite ne doit vérifier ou utiliser que les permissions qui lui sont associées ;
* les appels sensibles doivent être journalisés avec l’utilisateur et l’application appelante ;
* CORS ne doit jamais être utilisé comme unique mécanisme de sécurité.

---

## 16.2 Flux standard

```text
1. L’utilisateur se connecte avec Google.
2. L’application satellite récupère un token Google.
3. Le frontend transmet le token au backend satellite.
4. Le backend satellite vérifie le token ou le transmet à l’API centrale.
5. L’API centrale vérifie le token.
6. L’API centrale extrait le `sub`.
7. L’API centrale recherche le membre en base.
8. L’API centrale retourne le membre, ses groupes et ses permissions.
9. L’application satellite autorise ou refuse l’action.
```

---

## 16.3 Exemple d’utilisation

Une application satellite veut afficher une page d’administration des membres.

Permission nécessaire :

```text
eticmembers.members.read
```

Flux :

```text
GET /me
→ vérifier que "members.read" est dans permissions
→ afficher ou refuser la page
```

Pour une suppression de membre :

```text
POST /authz/check
{
  "permission": "members.delete"
}
```

Si `allowed = true`, l’action peut être proposée à l’utilisateur.

Le backend de l’application satellite doit tout de même protéger son propre endpoint.

---

# 17. Administration

## 17.1 Fonctionnalités nécessaires

L’interface d’administration centralisée, complétée si besoin par des endpoints dédiés, doit permettre de gérer les éléments suivants.

Les pôles sont des entités métier d’organisation des membres, distinctes des groupes de droits et sans impact direct sur le calcul des permissions.

* afficher la liste des membres ;
* rechercher un membre ;
* ajouter un membre ;
* modifier un membre ;
* désactiver un membre ;
* supprimer logiquement un membre ;
* afficher les rôles et mandats de chaque membre sur l’historique complet ;
* créer un groupe ;
* modifier un groupe ;
* supprimer un groupe ;
* paramétrer les groupes de droits et les permissions qui leur sont associées ;
* attribuer un membre à un groupe ;
* retirer un membre d’un groupe ;
* créer une permission ;
* modifier une permission ;
* associer une permission à un groupe ;
* retirer une permission d’un groupe ;
* ajouter un pôle ;
* supprimer un pôle ;
* afficher les permissions effectives d’un membre ;
* afficher les membres d’un groupe ;
* afficher les permissions d’un groupe ;
* gérer le président actuel ;
* gérer les membres du conseil d’administration ;
* consulter les logs d’audit.

---

## 17.2 Interface d’administration

Deux options sont possibles.

### Option A — Interface web dédiée

Avantages :

* meilleure expérience utilisateur ;
* plus simple pour les administrateurs non techniques ;
* adaptée à une gestion régulière.

Limites :

* demande plus de développement ;
* nécessite de sécuriser aussi le frontend.

### Option B — API uniquement avec Swagger au départ

Avantages :

* plus rapide pour un MVP ;
* moins de développement frontend ;
* suffisant pour une première version technique.

Limites :

* moins accessible aux non-techniciens ;
* risque d’erreurs de manipulation.

### Recommandation

Pour le MVP :

```text
API complète + Swagger sécurisé
```

Swagger doit être considéré comme une interface d’administration technique.

En production :

* Swagger doit être protégé par authentification ;
* l’accès doit nécessiter une permission administrative dédiée ;
* les endpoints destructeurs doivent rester protégés par leurs permissions serveur ;
* Swagger ne doit pas exposer de secrets, tokens ou exemples contenant des données réelles ;
* si possible, l’accès doit être limité à un réseau interne, un VPN ou une allowlist IP.

Puis, en phase suivante :

```text
Interface d’administration simple
```

---

# 18. Sécurité

## 18.1 Validation des tokens Google

Le backend doit systématiquement vérifier les tokens Google.

Règles obligatoires :

* ne jamais faire confiance à un token envoyé par le frontend sans vérification ;
* vérifier la signature ;
* vérifier l’émetteur ;
* vérifier l’audience ;
* vérifier l’expiration ;
* vérifier `email_verified`;
* extraire le `sub` uniquement après validation complète.

---

## 18.2 Contrôle d’accès

Chaque endpoint sensible doit vérifier les permissions nécessaires.

Exemples :

| Endpoint                     | Permission                        |
| ---------------------------- | --------------------------------- |
| `GET /members`               | `eticmembers.members.read`        |
| `POST /members`              | `eticmembers.members.create`      |
| `PATCH /members/{id}`        | `eticmembers.members.update`      |
| `DELETE /members/{id}`       | `eticmembers.members.delete`      |
| `GET /groups`                | `eticmembers.groups.read`         |
| `POST /groups`               | `eticmembers.groups.manage`       |
| `GET /permissions`           | `eticmembers.permissions.read`    |
| `POST /permissions`          | `eticmembers.permissions.manage`  |
| `GET /mandate/current-board` | `eticmembers.board.read`          |
| `POST /mandate/mandates`     | `eticmembers.board.manage`        |
| `GET /audit-logs`            | `eticmembers.logs.read`           |

---

## 18.3 Principe du moindre privilège

Chaque groupe doit recevoir uniquement les permissions nécessaires.

Un membre classique ne doit pas recevoir de permission administrative.

Les permissions critiques doivent être limitées :

```text
eticmembers.members.delete
eticmembers.groups.manage
eticmembers.permissions.manage
eticmembers.settings.manage
```

Les actions qui modifient les droits doivent être protégées contre l’auto-élévation.

Règles minimales :

* un utilisateur ne doit pas pouvoir s’attribuer directement un groupe critique ;
* un utilisateur ne doit pas pouvoir augmenter ses propres permissions effectives ;
* les groupes et permissions système ne doivent être modifiables que par des administrateurs explicitement autorisés ;
* les changements de droits critiques doivent être journalisés et facilement auditables.

---

## 18.4 Gestion des comptes désactivés

Un membre désactivé doit être refusé même si son compte Google est valide.

Règle :

```text
Token Google valide + membre disabled = accès refusé
```

Le départ d’un membre de l’association doit entraîner :

* désactivation du membre ;
* retrait éventuel des groupes sensibles ;
* conservation de l’historique ;
* journalisation de l’action.

Les applications satellites ne doivent pas conserver durablement des permissions mises en cache.

Pour les actions sensibles, les permissions doivent être revérifiées côté serveur.

Toute session interne ou cache de permissions doit pouvoir être invalidé après :

* désactivation d’un membre ;
* retrait d’un groupe sensible ;
* modification d’une permission critique ;
* révocation d’une application satellite.

---

## 18.5 Protection des données personnelles

La base contient des données personnelles.

Mesures attendues :

* accès restreint à la base ;
* chiffrement TLS pour les échanges HTTP ;
* sauvegardes protégées ;
* logs sans données sensibles inutiles ;
* suppression ou anonymisation possible si nécessaire ;
* documentation des données stockées ;
* accès aux logs limité aux administrateurs autorisés.

---

## 18.6 Gestion des erreurs

L’API ne doit pas exposer :

* stack traces ;
* secrets ;
* tokens ;
* détails internes de base de données ;
* informations sensibles sur les comptes Google.

Les erreurs doivent être explicites pour le développeur, mais sobres pour l’utilisateur.

---

## 18.7 Secrets

Les secrets ne doivent jamais être stockés dans le code.

À stocker en variables d’environnement :

```text
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
DATABASE_URL
JWT_SECRET éventuel
SESSION_SECRET éventuel
ADMIN_BOOTSTRAP_EMAIL éventuel
```

Les secrets doivent être propres à chaque environnement.

Ils doivent pouvoir être remplacés en cas de fuite ou de départ d’un administrateur.

---

## 18.8 Fichiers et documents membres

Le système peut stocker des fichiers sensibles, notamment :

* bulletins d’adhésion PDF ;
* photos de profil modifiables.

Ces fichiers ne doivent pas être exposés publiquement sans contrôle d’accès.

Règles minimales :

* stockage privé par défaut ;
* accès via endpoint autorisé ou URL signée de courte durée ;
* validation du type de fichier, de la taille et du contenu réel ;
* refus des formats dangereux pour les photos, notamment SVG ou HTML ;
* journalisation des modifications et accès sensibles ;
* suppression ou anonymisation selon les règles de conservation applicables.

### Stockage persistant

Les fichiers médias sont stockés sur le disque (répertoire `MEDIA_ROOT`), en dehors
de la base de données. Ce répertoire **doit** être monté sur un volume persistant,
distinct du système de fichiers éphémère du conteneur applicatif. Sans cela, les
photos et bulletins seraient perdus à chaque redéploiement.

Règles de stockage :

* un fichier par membre et par type, nommé de façon déterministe (identifiant du
  membre) : un remplacement **écrase** le fichier précédent et n’accumule jamais de
  copies ;
* écriture **atomique** (fichier temporaire puis renommage) : un envoi interrompu ne
  peut jamais corrompre ni faire disparaître le fichier déjà en place ;
* chaque enregistrement de fichier met à jour la référence correspondante en base
  (`profile_picture_url`, `membership_form_url`).

### Nettoyage automatique des médias (reaper)

Un processus de nettoyage périodique garantit qu’aucun fichier inutile ne subsiste
sur le disque ni dans les sauvegardes. Son principe est **piloté par la base** : la
seule source de vérité est l’ensemble des fichiers encore référencés par une ligne
membre.

À chaque exécution, le reaper :

1. calcule l’ensemble des fichiers référencés en base ;
2. supprime **définitivement** tout fichier présent sur le disque qui n’est plus
   référencé — par exemple la photo d’un membre purgé, ou une référence remise à
   vide ;
3. **ne supprime jamais** un fichier plus récent qu’un délai de grâce configurable
   (`MEDIA_REAP_MIN_AGE_SECONDS`, 1 h par défaut).

Le délai de grâce est une sécurité indispensable : lors d’un envoi, le fichier est
écrit sur le disque **avant** que sa référence ne soit validée (commit) en base, et
le reaper lit la base dans une transaction distincte. Sans ce délai, un fichier
fraîchement envoyé pourrait sembler « non référencé » et être supprimé entre son
écriture et le commit. Un fichier réellement orphelin est simplement supprimé lors
d’un cycle ultérieur.

Le nettoyage s’exécute **avant** chaque sauvegarde des médias, de sorte que rien
d’inutile n’est propagé dans les copies de sauvegarde. En cas d’erreur d’accès à la
base, le reaper s’interrompt **sans supprimer aucun fichier** (aucune suppression de
masse sur incident transitoire).

---

## 18.9 Protection de l’administration

Les endpoints d’administration concentrent les risques les plus élevés.

Ils doivent appliquer :

* authentification obligatoire ;
* permissions serveur à chaque endpoint ;
* validation stricte des entrées ;
* pagination et limites de taille ;
* protection contre les actions accidentelles ou destructrices ;
* journalisation des modifications sensibles.

Les actions suivantes doivent être considérées comme critiques :

* ajout d’un membre à un groupe sensible ;
* attribution d’une permission sensible ;
* modification d’un groupe ou d’une permission système ;
* désactivation d’un administrateur ;
* modification du président ou du conseil d’administration.

---

# 19. Journalisation et audit

## 19.1 Actions à journaliser

Actions obligatoires :

* création d’un membre ;
* modification d’un membre ;
* désactivation d’un membre ;
* suppression d’un membre ;
* création d’un groupe ;
* modification d’un groupe ;
* suppression d’un groupe ;
* ajout d’un membre à un groupe ;
* retrait d’un membre d’un groupe ;
* création d’une permission ;
* modification d’une permission ;
* suppression d’une permission ;
* ajout d’une permission à un groupe ;
* retrait d’une permission à un groupe ;
* création ou modification d’un mandat ;
* modification du président actuel ;
* modification du conseil d’administration ;
* refus d’accès à une permission critique.

---

## 19.2 Données à stocker

Chaque événement d’audit doit contenir idéalement :

* utilisateur ayant fait l’action ;
* action réalisée ;
* date ;
* application appelante si l’action vient d’une application satellite ;
* type de ressource ;
* ressource concernée ;
* ancienne valeur ;
* nouvelle valeur ;
* adresse IP ;
* user-agent.

Les journaux d’audit doivent être conçus pour être difficiles à modifier après coup.

Règles :

* aucune suppression ou modification via l’API standard ;
* accès limité aux utilisateurs autorisés ;
* données sensibles minimisées ou masquées dans `old_value` et `new_value` ;
* absence de tokens, secrets ou fichiers complets dans les logs ;
* conservation définie selon les obligations de l’association.

Exemple :

```json
{
  "actor_member_id": "uuid",
  "action": "member_group.added",
  "resource_type": "member",
  "resource_id": "uuid",
  "old_value": {
    "groups": ["membre"]
  },
  "new_value": {
    "groups": ["membre", "conseil_administration"]
  },
  "created_at": "2026-06-08T12:00:00Z"
}
```

---

# 20. Contraintes techniques

## 20.1 Backend

Options possibles :

### FastAPI

Avantages :

* rapide à développer ;
* excellent support OpenAPI ;
* simple à déployer ;
* adapté aux petites équipes ;
* très bon choix si l’équipe connaît Python.

Limites :

* nécessite de structurer proprement le projet pour éviter un code désorganisé ;
* moins opinionated que Django.

### NestJS

Avantages :

* architecture très structurée ;
* adapté aux applications plus grandes ;
* bon choix si l’équipe connaît TypeScript.

Limites :

* plus lourd ;
* courbe d’apprentissage plus forte.

### Django

Avantages :

* administration intégrée ;
* ORM mature ;
* gestion rapide d’un back-office.

Limites :

* plus monolithique ;
* moins naturel pour une API pure si mal configuré.

### Recommandation

Pour une association étudiante avec moyens limités :

```text
FastAPI + PostgreSQL + SQLAlchemy/Alembic + OpenAPI
```

Alternative pertinente si besoin d’un back-office très rapide :

```text
Django + Django REST Framework
```

---

## 20.2 Base de données

Recommandation :

```text
PostgreSQL
```

Raisons :

* fiable ;
* robuste ;
* adapté aux relations membres/groupes/permissions ;
* support JSONB utile pour les logs ;
* facile à déployer avec Docker ;
* largement documenté.

---

## 20.3 Documentation API

Obligatoire :

```text
OpenAPI / Swagger
```

La documentation doit inclure :

* endpoints ;
* schémas de requêtes ;
* schémas de réponses ;
* erreurs possibles ;
* permissions nécessaires ;
* exemples.

---

## 20.4 Déploiement

Recommandation :

```text
Docker Compose
```

Services minimaux :

```text
api
postgres
reverse-proxy
```

Services optionnels :

```text
admin-frontend
backup
monitoring
```

Reverse proxy recommandé :

```text
Traefik ou Nginx
```

Pour une petite infrastructure, Traefik est pratique si plusieurs applications satellites sont déployées sur le même VPS.

Règles de durcissement minimales :

* PostgreSQL ne doit pas être exposé publiquement ;
* les conteneurs doivent utiliser des images maintenues et des versions maîtrisées ;
* l’API doit tourner avec le moins de privilèges possible ;
* le reverse proxy doit gérer TLS, redirection HTTPS et en-têtes de sécurité ;
* les logs du reverse proxy ne doivent pas contenir de tokens.

---

# 21. Déploiement

## 21.1 Variables d’environnement

Variables minimales :

```text
APP_ENV=production
APP_BASE_URL=https://auth.Etic.example
DATABASE_URL=postgresql://user:password@postgres:5432/Etic
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=https://auth.Etic.example/auth/callback/google
ALLOWED_ORIGINS=https://app1.Etic.example,https://app2.Etic.example
LOG_LEVEL=info
```

Variables optionnelles :

```text
SESSION_SECRET=...
INTERNAL_JWT_SECRET=...
ADMIN_BOOTSTRAP_EMAIL=...
BACKUP_MAX_COUNT=8                     # nombre de dumps de la base conservés
```

Variables de stockage et sauvegarde des médias :

```text
MEDIA_ROOT=/app/var/media              # racine des fichiers, sur volume persistant
MEDIA_BACKUP_INTERVAL_SECONDS=86400    # cadence du cycle médias (défaut : quotidien)
MEDIA_BACKUP_SNAPSHOTS=14              # nombre d'instantanés datés conservés
MEDIA_REAP_MIN_AGE_SECONDS=3600        # délai de grâce du nettoyage (défaut : 1 h)
```

---

## 21.2 URL de callback Google

L’URL de callback configurée dans Google Cloud doit correspondre exactement à l’URL exposée par l’application.

Exemple :

```text
https://auth.Etic.example/auth/callback/google
```

En environnement local :

```text
http://localhost:8000/auth/callback/google
```

---

## 21.3 Migrations

Les modifications de schéma doivent être gérées avec un outil de migration.

Recommandation si FastAPI :

```text
Alembic
```

Règles :

* aucune modification manuelle non versionnée en production ;
* chaque évolution de schéma doit avoir une migration ;
* les migrations doivent être testées avant déploiement.

---

## 21.4 Sauvegardes

Deux jeux de données distincts doivent être sauvegardés : la **base PostgreSQL** et
les **fichiers médias** (photos et bulletins d’adhésion), qui vivent sur le disque et
ne sont **pas** capturés par les dumps PostgreSQL.

### Base de données

Minimum recommandé :

```text
1 sauvegarde quotidienne
30 jours de rétention
```

Les sauvegardes doivent être :

* automatisées ;
* testées périodiquement ;
* stockées hors du conteneur PostgreSQL ;
* protégées contre les accès non autorisés ;
* chiffrées si elles sont stockées hors de l’infrastructure principale ;
* restaurées périodiquement en environnement de test.

### Fichiers médias

Les médias doivent disposer d’au moins une copie de secours **en tout temps**, tout
en évitant l’accumulation inutile de stockage. Le cycle de sauvegarde s’exécute
périodiquement (quotidien par défaut) et enchaîne :

1. **Nettoyage** — exécution du reaper (voir §18.8) : suppression des fichiers non
   référencés, pour ne jamais sauvegarder de données inutiles ;
2. **Miroir** — une copie complète et à jour des médias, présente en permanence
   (redondance) et qui répercute les suppressions : elle ne grossit jamais au-delà
   de ce qui est réellement utilisé ;
3. **Instantanés datés** — des instantanés en liens physiques (*hardlinks*) vers le
   miroir : les fichiers inchangés ne consomment quasiment aucun espace
   supplémentaire, ce qui offre une restauration à un instant donné (protection
   contre une suppression accidentelle) à moindre coût. Seuls les
   `MEDIA_BACKUP_SNAPSHOTS` instantanés les plus récents sont conservés.

Garde-fou : la synchronisation refuse d’écraser un miroir non vide lorsque la source
est vide (par exemple si le volume des médias n’est pas monté), afin de transformer
une panne de montage en erreur visible et récupérable plutôt qu’en perte de données
silencieuse.

Comme pour la base, ces sauvegardes doivent être stockées hors du conteneur
applicatif, protégées contre les accès non autorisés, et — pour une redondance
réelle face à une perte de disque ou d’hôte — idéalement répliquées hors site
(stockage objet distant).

---

## 21.5 Monitoring minimal

Le système doit exposer ou permettre de vérifier :

* disponibilité de l’API ;
* disponibilité de PostgreSQL ;
* erreurs serveur ;
* temps de réponse ;
* espace disque ;
* échec des sauvegardes.

Endpoint recommandé :

```http
GET /health
```

Réponse :

```json
{
  "status": "ok",
  "database": "ok"
}
```

---

## 21.6 Logs

Les logs applicatifs doivent inclure :

* erreurs serveur ;
* accès refusés ;
* appels aux endpoints sensibles ;
* démarrage et arrêt de l’application ;
* erreurs de connexion à la base ;
* erreurs de validation de token.

Les logs ne doivent pas contenir :

* tokens complets ;
* secrets ;
* mots de passe ;
* données personnelles inutiles.

Les tokens ou identifiants sensibles présents accidentellement dans des headers ou paramètres doivent être masqués avant écriture dans les logs.

---

# 22. Critères d’acceptation

## 22.1 Authentification

* Un membre enregistré peut se connecter avec son compte Google.
* Un compte Google non enregistré est refusé.
* Un token Google invalide est refusé.
* Un token expiré est refusé.
* Un token avec une mauvaise audience est refusé.
* Un token d’un type non prévu par le flux d’authentification est refusé.
* Un token issu d’un client OAuth non autorisé est refusé.
* Un compte dont l’e-mail n’est pas vérifié est refusé.
* Un membre désactivé est refusé même avec un token Google valide.

---

## 22.2 Membres

* Un administrateur autorisé peut créer un membre.
* Un administrateur autorisé peut modifier un membre.
* Un administrateur autorisé peut désactiver un membre.
* Deux membres ne peuvent pas avoir le même `google_sub`.
* Deux membres ne peuvent pas avoir la même adresse e-mail.
* La suppression logique d’un membre conserve l’historique.

---

## 22.3 Groupes et permissions

* Un groupe peut être créé avec un code unique.
* Une permission peut être créée avec un code unique.
* Un membre peut être ajouté à un groupe.
* Un membre peut être retiré d’un groupe.
* Une permission peut être associée à un groupe.
* Une permission peut être retirée d’un groupe.
* Une permission ajoutée à un groupe s’applique à tous les membres de ce groupe.
* Une permission retirée à un groupe disparaît pour tous les membres concernés.
* Un utilisateur ne peut pas augmenter ses propres permissions effectives.
* Un groupe ou une permission système ne peut pas être modifié sans autorisation spécifique.

---

## 22.4 API `/me`

* L’endpoint `/me` retourne le bon `member_id`.
* L’endpoint `/me` retourne le bon `google_sub`.
* L’endpoint `/me` retourne les groupes du membre.
* L’endpoint `/me` retourne les permissions effectives.
* L’endpoint `/me` refuse un compte inconnu.
* L’endpoint `/me` refuse un membre désactivé.

---

## 22.5 Autorisation

* Une application satellite peut vérifier une permission via `/authz/check`.
* Une application satellite non déclarée est refusée.
* Une application satellite révoquée est refusée.
* Une action est autorisée si la permission est présente.
* Une action est refusée si la permission est absente.
* Les endpoints sensibles vérifient les permissions côté serveur.
* Les applications satellites peuvent se baser sur les permissions sans connaître les groupes.
* Une action critique revérifie les permissions côté serveur même si un cache existe.

---

## 22.6 Association

* Le président actuel peut être récupéré via `/association/current-president`.
* Les membres actuels du conseil d’administration peuvent être récupérés via `/association/current-board`.
* Il ne peut pas y avoir deux présidents actuels simultanément.
* Les anciens mandats peuvent être conservés.

---

## 22.7 Audit

* La création d’un membre est journalisée.
* La modification d’un membre est journalisée.
* La désactivation d’un membre est journalisée.
* Les changements de groupes sont journalisés.
* Les changements de permissions sont journalisés.
* Les changements de mandats sont journalisés.
* Les refus d’accès critiques peuvent être journalisés.
* Un utilisateur autorisé peut consulter les logs d’audit.
* Les logs ne contiennent pas de tokens complets, secrets ou fichiers sensibles.
* Les anciennes et nouvelles valeurs sensibles sont minimisées ou masquées.

---

## 22.8 Fichiers membres

* Un fichier membre n’est pas accessible sans autorisation.
* Un fichier trop volumineux ou d’un type interdit est refusé.
* Une photo de profil au format dangereux, notamment SVG ou HTML, est refusée.
* Les accès ou modifications de documents sensibles sont journalisés.

---

# 23. Roadmap

## Phase 1 — MVP authentification Google + base membres

Objectifs :

* créer le projet backend ;
* configurer Google OAuth / OpenID Connect ;
* vérifier les tokens côté backend ;
* refuser les tokens dont le type, l’audience ou le client OAuth ne sont pas attendus ;
* créer la table `members` ;
* associer `google_sub` à un membre ;
* refuser les comptes inconnus ;
* exposer `/me` avec les informations de base.

Livrables :

* API backend fonctionnelle ;
* base PostgreSQL ;
* documentation OpenAPI ;
* connexion Google opérationnelle ;
* tests d’authentification ;
* tests de refus des tokens invalides, expirés, mal typés ou issus d’un client non autorisé.

---

## Phase 2 — Gestion des groupes et permissions

Objectifs :

* créer les tables `groups`, `permissions`, `member_groups`, `group_permissions` ;
* implémenter le calcul des permissions effectives ;
* créer les endpoints de gestion des groupes ;
* créer les endpoints de gestion des permissions ;
* protéger les endpoints avec les permissions ;
* empêcher l’auto-élévation de privilèges.

Livrables :

* RBAC fonctionnel ;
* endpoints groupes ;
* endpoints permissions ;
* tests unitaires du calcul des droits ;
* tests de non-régression sur les groupes et permissions critiques.

---

## Phase 3 — API `/me` complète et vérification des permissions

Objectifs :

* enrichir `/me` avec groupes et permissions ;
* créer `/me/groups` ;
* créer `/me/permissions` ;
* créer `/authz/check` ;
* documenter le flux d’intégration pour les applications satellites ;
* identifier et authentifier les applications satellites appelantes.

Livrables :

* API exploitable par les applications satellites ;
* exemples d’intégration ;
* documentation des permissions ;
* mécanisme de révocation d’une application satellite.

---

## Phase 4 — Administration

Objectifs :

* permettre la gestion complète des membres ;
* permettre la gestion complète des groupes ;
* permettre la gestion complète des permissions ;
* afficher les permissions effectives d’un membre ;
* gérer les membres du conseil d’administration ;
* gérer le président actuel.

Livrables :

* endpoints d’administration ;
* Swagger sécurisé ;
* éventuellement interface web d’administration simple.

---

## Phase 5 — Audit, logs et sécurité avancée

Objectifs :

* créer la table `logs` ;
* journaliser les actions sensibles ;
* ajouter les logs applicatifs structurés ;
* améliorer la gestion des erreurs ;
* ajouter les sauvegardes automatisées ;
* ajouter un monitoring minimal.

Livrables :

* audit exploitable ;
* logs propres ;
* sauvegardes automatisées ;
* endpoint `/health`.

---

## Phase 6 — Intégration avec les applications satellites

Objectifs :

* intégrer une première application satellite ;
* valider le flux complet d’authentification ;
* valider la récupération de `/me` ;
* valider la vérification de permissions ;
* documenter les bonnes pratiques d’intégration.

Livrables :

* première application satellite connectée ;
* documentation développeur ;
* exemples de code ;
* procédure d’ajout d’une nouvelle application satellite.

---

# 24. Recommandation finale

La solution recommandée est :

```text
Google OAuth / OpenID Connect
FastAPI
PostgreSQL
SQLAlchemy
Alembic
OpenAPI / Swagger
Docker Compose
Traefik ou Nginx
```

Cette stack est adaptée à une association étudiante car elle est :

* peu coûteuse ;
* simple à héberger sur un VPS ;
* suffisamment robuste pour plusieurs applications internes ;
* facile à documenter ;
* maintenable par une petite équipe technique ;
* compatible avec une évolution progressive.

Le point le plus important du projet est de ne pas mélanger les responsabilités.

Google doit uniquement authentifier.

La base centrale doit porter les données métier.

L’API centrale doit calculer les droits.

Les applications satellites doivent vérifier des permissions explicites, pas des noms de groupes.

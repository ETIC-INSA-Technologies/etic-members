# Cahier des charges — ETIC Members, application centrale de gestion des membres et des droits de l’association Etic

> **Rôle de ce document.** Ce cahier fixe le **quoi** et le **pourquoi** : les besoins, les règles
> métier et les critères d’acceptation. Il ne duplique pas ce que des documents vivants décrivent
> mieux et plus fidèlement :
>
> | Question | Source de vérité |
> |---|---|
> | Conventions d’implémentation, couches, carte permission → endpoint | `ARCHITECTURE.md` |
> | Schéma de la base (colonnes, types, index, ERD) | `DATABASE.md` |
> | Contrat exact de l’API (schémas de requête/réponse) | OpenAPI — `/docs` (généré par FastAPI) |
> | Variables d’environnement | `.env.example` (commenté) |
> | Installation, développement, déploiement | `README.md` |
>
> **Règle de maintenance** : quand une règle métier change, ce document est mis à jour ; quand seul
> un détail d’implémentation change (colonne, forme JSON, variable), seuls les documents vivants
> bougent. La numérotation des sections est **stable** — le code la référence (`cahier §X.Y`).
>
> **État du projet** : le système décrit ici est implémenté et déployé (backend FastAPI, interface
> d’administration React, sauvegardes, audit). Les choix historiques d’avant-projet sont notés
> « **Décision** » avec l’option retenue.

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
* gestion des postes (fonctions officielles) et des groupes qu’ils octroient (voir §17.3) ;
* gestion des mandats (qui tient quel poste sur quelle année de mandat) ;
* comptes fonctionnels (adresses de fonction, ex. `responsable.dsi@…`) ;
* réglages applicatifs modifiables sans redéploiement (page « Paramètres ») ;
* suivi des incidents techniques et de la santé du serveur (page « Gestion serveur ») ;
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
* `backup_runs`

> Le schéma détaillé (colonnes, types, index, clés étrangères) et son diagramme entité-association
> sont maintenus dans **`DATABASE.md`**, aligné sur les modèles SQLAlchemy et les migrations Alembic.
> Les sous-sections ci-dessous ne décrivent donc que le **rôle** de chaque table, ses **listes
> contrôlées** et ses **règles de cohérence** — les colonnes exactes ne sont pas dupliquées ici.

---

## 8.2 Table `members`

### Rôle

Stocker les membres connus de l’association : identité Google (`google_sub`, `email`,
`email_verified`), profil métier (civilité, nom, téléphone, date de naissance, identifiants
HubSpot/Slack), fichiers (`profile_picture_url`, `membership_form_url`), statut et dates de vie
du compte.

### Types de compte (liste contrôlée)

| `account_type` | Description |
| -------------- | ----------- |
| `person`       | Une personne physique. Porte les champs d’identité ; `role` reste `NULL`. |
| `functional`   | Un compte de fonction (ex. `responsable.dsi@…`). Porte `role` ; les champs d’identité restent `NULL`. Conserve ses groupes et permissions, mais n’a ni mandat ni bulletin d’adhésion. |

### Contraintes

* unicité : `google_sub` ; unicité : `email` ;
* `status`, `account_type` et `gender` appartiennent à des listes contrôlées (`CHECK`).

### Civilité (liste contrôlée)

`gender` vaut `male` ou `female` (affichés « M » et « Mme »), et n’existe que pour une personne.
La colonne accepte `NULL` — les membres antérieurs à son introduction n’en ont pas — mais
l’interface l’exige d’une personne : le dialogue de complétion de profil s’ouvre à la connexion
tant qu’elle manque, et l’enregistre par `PATCH /me` (§11.3). L’import CSV, lui, ne l’exige pas : un fichier de recrutement la
porte rarement, et le membre la renseigne à sa première connexion.

### Statuts (liste contrôlée)

```text
active
alumni
disabled
```

### Règles de cohérence

* Un membre `disabled` ne doit pas pouvoir accéder aux applications satellites.
* Un compte Google non associé à un membre actif doit être refusé.
* Les champs propres à un type de compte doivent rester `NULL` sur l’autre type.

### Règle d’évolution — toute nouvelle information sur un membre

Les informations d’un membre sont exposées par plusieurs surfaces qui doivent rester
**cohérentes entre elles** : le formulaire de création, l’utilitaire d’import CSV (§17.4) et le
fichier d’exemple qu’il propose au téléchargement. Un champ ajouté au modèle sans être répercuté
sur l’import produirait le défaut suivant : deux façons de créer un membre, l’une capable de
renseigner le champ, l’autre non.

**Toute colonne ajoutée à `members` doit donc, dans le même commit :**

1. être **ajoutée à la liste des champs importables** (§17.4) — donc au tableau éditable, à sa
   validation, à la reconnaissance des colonnes du CSV et au récapitulatif d’import ;
2. apparaître comme **une colonne du fichier d’exemple ETIC Members**, avec un en-tête explicite
   et une valeur d’exemple représentative ;
3. **ou bien** être déclarée **non importable**, avec sa raison, dans la liste des exclusions du
   §17.4 (c’est le cas légitime de `google_sub`, des fichiers, et de tout champ qu’un CSV ne peut
   pas porter ou qu’un import ne doit pas pouvoir fixer).

Il n’existe pas de troisième possibilité : un champ est importable et documenté comme tel, ou il
est explicitement exclu et la raison en est écrite.

La liste des champs importables est **unique et servie par l’API** (`GET /members/import/schema`,
§12.7) : elle pilote à la fois la reconnaissance des colonnes du CSV, la validation dans le
tableau et la génération des deux fichiers d’exemple. Ajouter un champ à cette liste suffit donc à
le propager partout ; c’est cette unicité qui rend la règle ci-dessus tenable, et elle doit être
préservée par toute évolution.

---

## 8.3 Table `groups`

### Rôle

Stocker les groupes métier ou rôles associatifs (`code` stable, nom lisible, indicateur
`is_system` pour les groupes critiques).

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

### Règles de cohérence

* `code` est unique, stable, et ne dépend pas du libellé affiché : modifier le nom d’un groupe ne
  modifie jamais son code.
* Les groupes système critiques ne doivent pas être supprimables depuis une interface standard.

---

## 8.4 Table `permissions`

### Rôle

Stocker les permissions disponibles dans le système (`code` stable, nom lisible, indicateur
`is_system` pour les permissions critiques).

### Exemples de permissions

```text
*
eticmembers.critical.manage
eticmembers.profile.read
eticmembers.profile.update
eticmembers.members.read
eticmembers.members.manage
eticmembers.org.read
eticmembers.org.manage
eticmembers.access.manage
eticmembers.settings.manage
eticmembers.system.manage
eticdocs.read
eticdocs.manage
```

### Contraintes

* `code` unique et stable ;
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

Stocker l’appartenance des membres aux groupes (association `member_id` / `group_id`, avec
traçabilité de l’attributeur).

### Règles de cohérence

* Un même membre ne doit pas être deux fois dans le même groupe.
* L’attribution ou le retrait d’un groupe doit être journalisé.
* Les groupes critiques doivent être attribués uniquement par des membres autorisés.

---

## 8.6 Table `group_permissions`

### Rôle

Stocker les permissions accordées à chaque groupe (association `group_id` / `permission_id`, avec
traçabilité de l’attributeur).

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

Un mandat relie un **membre** à un **poste** (voir §8.12) pour une année de mandat. Tout ce qui décrit la fonction elle-même — la catégorie contrôlée, le libellé lisible, le pôle et les groupes obligatoires — appartient au poste référencé (table `positions`, §8.12). Le mandat ne duplique donc aucune métadonnée de fonction : il ne porte que la clé étrangère.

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

* un poste encore porteur de mandats n’est pas supprimable (`ON DELETE RESTRICT`) ; la suppression
  d’un membre emporte ses mandats (`ON DELETE CASCADE`) ;
* `mandate_year` doit suivre le format `YYYY-YYYY`, avec la seconde année suivant la première, par
  exemple `2026-2027`.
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

Référencer les applications satellites connues (`code` stable, nom, URL principale, indicateur
`is_active` — une application révoquée passe à `false` et perd tout accès, voir §16.1.1).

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

Chaque entrée porte l’acteur, l’application appelante éventuelle, l’action, la ressource visée,
les anciennes/nouvelles valeurs (JSONB), l’adresse IP et le User-Agent (détail : §19.2).

### Contraintes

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

* `code` unique ;
* un pôle est référencé par les **postes** qu’il contient (`positions.pole_id`), jamais directement par un mandat ;
* un pôle encore porteur de postes n’est pas supprimable (`ON DELETE RESTRICT`).

---

## 8.12 Table `positions`

### Rôle

Stocker les **postes** officiels de l’association : les fonctions organisationnelles contrôlées (Président, Responsable DSI, Chargé SI…).

Le poste porte tout ce qui décrit la fonction — sa catégorie contrôlée (voir §8.7), son pôle, son
appartenance au bureau (`is_board`) et les groupes qu’il octroie — de sorte qu’un mandat (§8.7)
n’ait qu’à le référencer.

### Règles de cohérence

* Un poste appartient à **exactement un** pôle : le pôle qualifie la *fonction*, pas la personne-année qui l’occupe. Une fonction exercée dans plusieurs pôles (« Membre ») est donc modélisée comme un poste par pôle : `membre_marketing`, `membre_si`, etc.
* `is_board` est **dérivé** de `category` (vrai pour `president`, `secretary_general`, `treasurer`, `board`) : il est persisté mais jamais fourni directement par un appelant.
* Un poste encore porteur de mandats n’est pas supprimable.

---

## 8.13 Table `position_groups`

### Rôle

Stocker les groupes qu’un poste octroie obligatoirement à son titulaire (voir §17.3).

### Règles de cohérence

* L’octroi est **dynamique** : les groupes ne sont accordés que tant que le membre détient le poste sur le mandat **courant**. Ils ne sont jamais écrits dans `member_groups`.

---

## 8.14 Table `server_events`

### Rôle

Journaliser les **incidents techniques** : exceptions non gérées, sauvegardes échouées, tâches de fond en erreur. Distincte de `logs`, qui trace les actions des utilisateurs.

Elle permet aux administrateurs de suivre la santé de la plateforme depuis l’interface
(page « Gestion serveur »). Chaque événement porte un niveau (`warning`, `error`, `critical`),
une origine (`exception`, `backup`, `task`…), le contexte HTTP éventuel et un état de résolution.

### Règles de cohérence

* L’écriture se fait sur **sa propre transaction**, afin qu’une entrée survive au rollback de la transaction de requête qui l’a déclenchée.
* Une ligne peut être marquée résolue, mais n’est jamais modifiée ni supprimée autrement.
* Le détail est expurgé de tout secret ou token à l’écriture.

---

## 8.15 Table `app_settings`

### Rôle

Stocker la valeur **vivante** des réglages qu’un administrateur peut modifier depuis la page « Paramètres » (permission `eticmembers.settings.manage`) sans redéploiement : rétention des sauvegardes, cadence CRON des sauvegardes, date de bascule de l’année de mandat, première année du sélecteur de mandats.

### Règles de cohérence

* clé primaire : `key` (cette table n’a pas d’`id` UUID) ; la valeur est stockée en texte.
* une clé absente signifie « utiliser la valeur par défaut du `.env` » — rien n’est perdu à un
  redéploiement, et une surcharge d’administrateur persiste.
* Les valeurs sont validées à l’écriture et converties vers leur type réel par le registre de
  réglages (`services/app_settings.py`), unique point de vérité de la liste des réglages.

---

## 8.16 Table `member_import_drafts`

### Rôle

Stocker l’**import CSV de membres en cours** (§17.4) : les lignes du fichier telles qu’éditées
dans le tableau, la décision prise sur chacune (importer / ignorer) et les colonnes
reconnues ou ignorées du fichier. Le brouillon est côté serveur pour qu’un administrateur puisse
reprendre l’import **au même point depuis n’importe quel navigateur**.

### Règles de cohérence

* **un seul brouillon existe à la fois** : chaque sauvegarde remplace le précédent ;
* le contenu est un état d’interface **opaque** (JSONB) : un brouillon peut être arbitrairement
  incomplet, la validation stricte n’a lieu qu’à la validation et à l’enregistrement ;
* **un brouillon n’est jamais un membre** : cette table ne touche pas `members`, et aucune ligne
  n’est créée avant la confirmation explicite de l’import ;
* `completed_at` marque un import mené à son terme ; le brouillon est conservé pour proposer
  « reprendre » ou « repartir de zéro » à la réouverture de l’utilitaire.

---

## 8.17 Table `backup_runs`

### Rôle

Tracer les **sauvegardes forcées depuis l’interface** (bouton « Sauvegarder maintenant » de la
page « Gestion serveur » → « Sauvegardes », voir §21.4) : une ligne par demande, avec sa cible
(base de données ou médias), son état et, en cas d’échec, sa cause.

Cette table est aussi la **file d’attente** entre l’interface et le service qui exécute réellement
la sauvegarde : l’API ne produit ni dump ni instantané (elle ne monte les volumes de sauvegarde
qu’en lecture seule), elle y dépose une demande que le service de sauvegarde réclame lors de son
prochain scrutin de la base — le même que celui qui attend sa cadence CRON (§8.15).

### Règles de cohérence

* `target` appartient à la liste contrôlée `database` | `media` ; les deux cibles sont
  **indépendantes** (une sauvegarde des médias n’empêche pas un dump) ;
* `status` suit le cycle `pending` → `running` → `success` | `failed` ;
* **une seule sauvegarde active par cible** : une nouvelle demande est refusée (409) tant que la
  précédente n’est pas terminée ;
* une demande que **personne ne réclame** (service de sauvegarde arrêté) ou interrompue en cours
  d’exécution passe en `failed` au bout d’un délai de garde, faute de quoi le bouton resterait
  « en cours » indéfiniment ;
* la demande est journalisée dans `logs` (§8.10) ; le **résultat** n’est écrit que dans cette
  table, et un échec de sauvegarde reste par ailleurs un incident technique (`server_events`,
  §8.14).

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

Par défaut, l’auto-enrôlement est **désactivé** :

```text
Compte Google inconnu → accès refusé
```

Il peut être activé explicitement via `AUTO_ENROLL=true`. Dans ce cas :

* le compte Google est ajouté comme membre `active` ;
* aucun droit sensible n’est accordé automatiquement (les droits proviennent des groupes RBAC, aucun n’est attribué) ;
* un administrateur doit attribuer ses groupes ;
* l’action doit être journalisée.

---

## 9.6 Gestion des sessions

**Décision** : l’ID token Google est validé côté backend **à chaque appel** (pas de session
interne). C’est simple, sans état, et suffisant tant que le volume reste celui d’une association.
Une couche de session interne (ou JWT inter-services) reste une évolution possible — les secrets
`SESSION_SECRET` / `INTERNAL_JWT_SECRET` sont réservés à cet effet mais non câblés.

Si des sessions internes sont ajoutées un jour, elles devront respecter les règles suivantes :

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
eticmembers.org.read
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
eticmembers.members.manage
eticmembers.access.manage
eticmembers.org.read
eticmembers.org.manage
eticmembers.settings.manage
eticmembers.system.manage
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
if user has permission eticmembers.members.manage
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
eticmembers.members.manage
```

### Organisation (mandats, pôles, postes)

Une seule paire gère la partie organisationnelle. Qui peut gérer les mandats/postes peut
attribuer le poste de président — il n'existe pas de permission `president.*` séparée.

```text
eticmembers.org.read
eticmembers.org.manage
```

### Droits d'accès (groupes + permissions + applications)

Une seule permission couvre la consultation et la gestion des groupes, des permissions
et des applications satellites déclarées.

```text
eticmembers.access.manage
```

### Applications satellites

Exemples — ces permissions ne sont pas seedées : elles sont créées depuis l'interface au
moment de déclarer l'application satellite.

```text
eticdocs.read
eticdocs.manage
```

### Réglages

Une seule permission **critique** ouvre la page des réglages de ETIC Members (lecture et
écriture).

```text
eticmembers.settings.manage
```

### Système (logs + gestion serveur)

Une seule permission couvre toute la partie système : la consultation (logs d'audit,
métriques, sauvegardes, stockage) comme les actions serveur (résolution d'incidents,
suppression de fichiers stockés, déclenchement d'une sauvegarde).

```text
eticmembers.system.manage
```

### Éléments critiques

Autorisation spéciale qui protège le tag « critique » (`is_system`) : requise pour le
poser/retirer et pour toucher aux groupes/permissions critiques. Attachée à aucun groupe
par défaut (seul le superadministrateur la détient via `*`).

```text
eticmembers.critical.manage
```

### Permissions cœur (indestructibles)

Toutes les permissions ci-dessus (`*` compris) sont câblées dans le code de l'application :
leur suppression casserait les endpoints qu'elles protègent. Elles forment la liste
`CORE_PERMISSION_CODES` (`backend/app/core/constants.py`) et sont **indestructibles** :
suppression refusée et tag critique inamovible, y compris pour un superadministrateur.
Le seed ré-affirme `is_system=true` sur ces codes à chaque démarrage, et l'API les expose
avec `is_core=true` pour que l'interface les signale (badge « indispensable »).

---

## 10.5 Vérification d’une permission

Une application satellite doit vérifier une permission avant d’autoriser une action sensible.

Exemple :

```text
Action demandée : supprimer un membre
Permission nécessaire : eticmembers.members.manage
```

Flux :

1. L’utilisateur demande l’action.
2. L’application récupère l’identité du membre via `/me`.
3. L’application vérifie que `eticmembers.members.manage` est présente dans les permissions.
4. Si oui, l’action est autorisée.
5. Sinon, l’action est refusée.

Pour les actions critiques, l’application satellite ne se contente pas des permissions qu’elle
a mises en cache : elle les redemande au serveur, qui refait autorité.

```http
POST /api/ext/v1/sso/introspect
```

L’introspection relit le statut du membre **et** recalcule ses permissions à chaque appel : un
membre désactivé, ou dont les droits viennent de changer, est donc vu comme tel immédiatement,
sans attendre l’expiration de son jeton applicatif.

> **`POST /authz/check` n’est PAS accessible aux satellites.** Cet endpoint vit dans l’API
> d’administration (`/api/v1`, §11.4) et exige un **jeton de session** : il répond au *membre
> connecté*, à propos de lui-même. Un satellite s’authentifie avec les identifiants de son
> application et n’en possède pas. Ses deux seules sources d’autorisation sont l’introspection
> ci-dessus et `GET /api/ext/v1/me/permissions`.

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

> Les schémas de requête/réponse exacts sont générés automatiquement : **l’OpenAPI (`/docs`) fait
> foi**. Les sections §11 à §15 décrivent le rôle, la permission requise et les règles métier de
> chaque endpoint — pas la forme précise des payloads.

---

## 11.2 Format standard des erreurs

Exemple :

```json
{
  "error": {
    "code": "forbidden",
    "message": "Permission insuffisante.",
    "details": {
      "required_permission": "eticmembers.members.manage"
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

Réponse (schéma exact : OpenAPI `/docs`) :

```json
{
  "member_id": "uuid",
  "google_sub": "google-sub-id",
  "email": "membre@association.fr",
  "first_name": "Jean",
  "last_name": "Dupont",
  "role": null,
  "account_type": "person",
  "status": "active",
  "groups": ["president", "conseil_administration"],
  "permissions": ["eticmembers.members.read", "eticmembers.org.read"],
  "is_superadmin": false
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
    "eticmembers.members.read",
    "eticmembers.members.manage"
  ]
}
```

---

## 11.4 Endpoint de vérification d’autorisation

### `POST /authz/check`

Rôle : vérifier si le membre connecté possède une permission.

Audience : **l’API d’administration** (`/api/v1`), donc un **jeton de session**. Le membre
n’interroge que ses propres permissions. Une application satellite ne peut pas appeler cet
endpoint — elle s’authentifie avec les identifiants de son application et passe par
`POST /api/ext/v1/sso/introspect` ou `GET /api/ext/v1/me/permissions` (cf. §10.5).

Corps de requête :

```json
{
  "permission": "eticmembers.members.manage"
}
```

Réponse si autorisé :

```json
{
  "allowed": true,
  "permission": "eticmembers.members.manage"
}
```

Réponse si refusé :

```json
{
  "allowed": false,
  "permission": "eticmembers.members.manage"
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

Paramètres :

| Paramètre      | Description                                        |
| -------------- | -------------------------------------------------- |
| `status`       | Filtrer par statut                                 |
| `group`        | Filtrer par code de groupe                         |
| `account_type` | Filtrer par type de compte (`person`/`functional`) |
| `search`       | Recherche nom, prénom, rôle ou e-mail              |
| `sort_by`      | Champ de tri (liste contrôlée)                     |
| `sort_dir`     | `asc` ou `desc`                                    |
| `limit`        | Nombre de résultats                                |
| `offset`       | Pagination                                         |

Réponse : enveloppe paginée `{ items, total, limit, offset }`. Chaque ligne inclut notamment
`is_superadmin` (détention du joker `*`), pour que l’interface signale les super-administrateurs.

---

## 12.2 `GET /members/{id}`

Rôle : récupérer le détail d’un membre.

Permission nécessaire :

```text
eticmembers.members.read
```

La réponse contient le profil complet, les groupes attribués directement, les **groupes hérités**
des postes tenus sur le mandat courant (avec le poste qui les impose), l’historique complet des
mandats (poste, catégorie, pôle, année) et les permissions effectives.

Elle doit permettre à l’interface d’administration d’afficher, pour chaque membre, l’historique des postes associés à ses mandats et de distinguer clairement les années de mandat précédentes et courante.

---

## 12.3 `POST /members`

Rôle : créer un membre.

Permission nécessaire :

```text
eticmembers.members.manage
```

Règles :

* `email` obligatoire et unique ;
* `google_sub` unique, mais **optionnel** : un membre ajouté par e-mail seul reçoit un
  identifiant provisoire (`bootstrap:<email>`) et son vrai `sub` Google est rattaché
  automatiquement à sa première connexion (sur e-mail **vérifié** uniquement) ;
* les champs propres à l’autre type de compte sont refusés/remis à `NULL` (voir §8.2) ;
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
eticmembers.members.manage
```

Mise à jour partielle : seuls les champs fournis sont modifiés.

Règles :

* toute modification sensible doit être journalisée (seuls les champs réellement changés) ;
* le changement de `google_sub` doit être interdit ou fortement restreint ;
* la modification du statut doit désactiver les accès si le statut devient `disabled` (et
  effacer `disabled_at` à la réactivation) ;
* la conversion vers un compte fonctionnel est refusée tant que le membre a des mandats ou un
  bulletin d’adhésion ; les champs de l’autre type de compte sont remis à `NULL` (voir §8.2).

---

## 12.5 `DELETE /members/{id}`

Rôle : supprimer un membre.

Permission nécessaire :

```text
eticmembers.members.manage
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
eticmembers.members.manage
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

## 12.7 `/members/import/*` — import CSV de membres

Endpoints de l’utilitaire d’import en masse (comportement et règles métier : §17.4). Tous exigent
la même permission que la création manuelle d’un membre :

```text
eticmembers.members.manage
```

| Endpoint | Rôle |
| -------- | ---- |
| `GET /members/import/schema` | Liste des **champs importables** et de leurs règles (obligatoire, type, longueur maximale, valeurs autorisées, en-têtes CSV reconnus), plafond de lignes, et contenu des deux fichiers d’exemple. |
| `GET`/`PUT`/`DELETE /members/import/draft` | Brouillon partagé unique de l’import en cours (reprise depuis n’importe quel navigateur). |
| `POST /members/import/validate` | Validation de l’ensemble du tableau : formats, contraintes de la base, doublons internes au fichier, et **rapprochement de chaque ligne avec les membres existants** (création ou mise à jour, déduite de l’e-mail). **N’écrit rien.** |
| `POST /members/import/commit` | Enregistrement effectif, en une transaction (tout ou rien). Refuse (409) tant qu’une ligne porte une erreur bloquante. |

`GET /members/import/schema` est la **source unique** de la liste des champs importables : le
front n’en tient pas de copie (voir la règle d’évolution du §8.2).

---

# 13. Endpoints de gestion des groupes

## 13.1 `GET /groups`

Rôle : lister les groupes.

Permission nécessaire :

```text
eticmembers.access.manage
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
eticmembers.access.manage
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
eticmembers.access.manage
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
eticmembers.access.manage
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
eticmembers.access.manage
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
eticmembers.access.manage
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
eticmembers.access.manage
```

Réponse :

```json
{
  "items": [
    {
      "id": "uuid",
      "code": "eticmembers.members.read",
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
eticmembers.access.manage
```

Corps de requête :

```json
{
  "code": "eticmembers.events.manage",
  "name": "Gérer les événements",
  "description": "Permet de créer, modifier et supprimer des événements"
}
```

Le préfixe (`eticmembers.` ou le code d’une application satellite déclarée) est **validé à la
création** (voir §8.4) : un code sans préfixe connu est refusé.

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
eticmembers.access.manage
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
eticmembers.access.manage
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
eticmembers.access.manage
```

Corps de requête :

```json
{
  "permission_code": "eticmembers.members.manage"
}
```

Réponse :

```json
{
  "group_id": "uuid",
  "permission_code": "eticmembers.members.manage",
  "assigned": true
}
```

---

## 14.6 `DELETE /groups/{id}/permissions/{permission_code}`

Rôle : retirer une permission d’un groupe.

Permission nécessaire :

```text
eticmembers.access.manage
```

Réponse :

```json
{
  "group_id": "uuid",
  "permission_code": "eticmembers.members.manage",
  "removed": true
}
```

---

# 15. Endpoints liés à l’association

Les endpoints de cette section vivent sous le préfixe **`/api/v1/mandate`**.

### Année de mandat courante

L’année de mandat « courante » n’est pas l’année civile : elle est délimitée par la **date de
bascule** (`mandate_changeover`, réglage `MM-JJ`, défaut 1er avril). Le mandat `YYYY-(YYYY+1)`
court du jour de bascule de l’année `YYYY` à la veille de celui de l’année `YYYY+1`.

Le sélecteur d’années (`GET /mandate/mandate-years`) va de la première année configurée
(`mandate_start_year`) à l’année courante, et révèle l’année **suivante** un mois avant la
bascule, pour permettre d’enregistrer le nouveau bureau en avance.

## 15.1 `GET /mandate/current-president`

Rôle : récupérer le président actuel de l’association.

Permission nécessaire : `eticmembers.org.read`

Règles :

* le président actuel doit être déterminé depuis la table `mandates` (poste de catégorie
  `president` sur l’année de mandat courante) — jamais depuis un nom de groupe ;
* il ne doit y avoir qu’un seul président actuel ;
* si aucun président actuel n’est défini, retourner une erreur claire (`404`).

`GET /mandate/current-officers` (permission `eticmembers.org.read`) retourne de la même façon
le bureau courant : président, trésorier et secrétaire général — chaque clé absente si le poste
n’est pas pourvu.

---

## 15.2 `GET /mandate/current-board`

Rôle : récupérer tous les mandats de l’année de mandat courante (le « trombinoscope » du mandat).

Permission nécessaire : `eticmembers.org.read`

Endpoints de consultation associés (même permission) :

* `GET /mandate/mandates?mandate_year=YYYY-YYYY` — les mandats d’une année donnée (courante si
  omise) ;
* `GET /mandate/mandate-years` — années existantes, année courante et années sélectionnables.

---

## 15.3 `POST /mandate/mandates`, `PATCH /mandate/mandates/{id}`, `DELETE /mandate/mandates/{id}`

Rôle : créer, modifier, supprimer un mandat.

Permission nécessaire : `eticmembers.org.manage`

Corps de création : `{ member_id, position_id, mandate_year }`.

Règles :

* toute mutation de mandat doit être journalisée ;
* une entrée de mandat correspond à une prise de poste sur une année de mandat donnée ;
* `position_id` est obligatoire et doit référencer un poste existant (voir §8.12) ; la catégorie, le libellé et le pôle sont lus depuis ce poste et ne sont jamais fournis à la création ;
* un compte fonctionnel ne peut pas détenir de mandat ;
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

> **Mécanisme retenu (implémenté)** : secret applicatif robuste (en-têtes
> `X-Application-Code` / `X-Application-Secret`, haché SHA-256 en base) pour identifier
> l’application, plus un **SSO centralisé** : ETIC Members authentifie l’utilisateur
> (Google) et délivre au satellite, via un code à usage unique, un **jeton utilisateur
> scoped à l’application** (`aud = code de l’app`, signé `INTERNAL_JWT_SECRET`). Le
> satellite valide ce jeton par **introspection** (`POST /api/ext/v1/sso/introspect`),
> qui relit le membre et ses permissions en base — c’est le mécanisme de révocation. Les
> permissions retournées sont filtrées à celles de l’application (son préfixe + les
> permissions rattachées via `application_permissions`, qui font office de scopes).
> L’API externe consommée par les satellites est isolée sous `/api/ext/v1`, disjointe de
> l’API d’administration `/api/v1`. Détails : `ARCHITECTURE.md` §13,
> `docs/etic-members-external/AUTHENTICATION.md` et `docs/etic-members-external/DIRECTORY_API.md`.

---

## 16.2 Flux standard

```text
1. L’utilisateur ouvre l’application satellite ; pas de session locale.
2. Le satellite redirige le navigateur vers ETIC Members :
   https://auth…/api/v1/auth/sso/authorize?app=<code>&redirect_uri=<callback>&state=<anti-CSRF>
   (endpoint de l’API, servi sans le SPA ; PKCE S256 optionnel)
3. ETIC Members authentifie l’utilisateur avec Google (ou réutilise sa session).
4. ETIC Members redirige vers le satellite avec un code à usage unique (TTL 60 s).
5. Le backend satellite échange le code : POST /api/ext/v1/sso/token
   (authentifié par son code + secret d’application).
6. L’API centrale vérifie le code, identifie le membre, délivre un jeton d’application.
7. À chaque requête, le backend satellite introspecte le jeton :
   POST /api/ext/v1/sso/introspect → identité + permissions à jour, filtrées pour l’app.
8. L’application satellite autorise ou refuse l’action.
```

L’utilisateur ne se connecte donc qu’à un seul endroit (ETIC Members) ; le satellite ne
voit jamais de credentials Google et ne stocke aucun mot de passe.

---

## 16.3 Exemple d’utilisation

Une application satellite `cave` veut afficher une page de gestion de stock.

Permission nécessaire (déclarée par l’application, préfixée par son code) :

```text
cave.stock.read
```

Flux :

```text
POST /api/ext/v1/sso/introspect { "token": "<jeton>" }
→ vérifier active = true et que "cave.stock.read" est dans permissions
→ afficher ou refuser la page
```

Pour connaître le profil complet (mandat courant, pôle, groupes) :

```text
GET /api/ext/v1/me   (en-têtes application + Authorization: Bearer <jeton>)
```

Le backend de l’application satellite doit tout de même protéger son propre endpoint :
la vérification a lieu côté serveur du satellite, jamais uniquement dans son frontend.

---

# 17. Administration

## 17.1 Fonctionnalités nécessaires

L’interface d’administration centralisée, complétée si besoin par des endpoints dédiés, doit permettre de gérer les éléments suivants.

Les pôles sont des entités métier d’organisation des membres, distinctes des groupes de droits et sans impact direct sur le calcul des permissions.

* afficher la liste des membres ;
* rechercher un membre ;
* ajouter un membre ;
* **importer plusieurs membres depuis un fichier CSV** (utilitaire dédié, voir §17.4) ;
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
* ajouter, renommer, supprimer un pôle ;
* créer, modifier, supprimer un **poste** et paramétrer les groupes qu’il octroie (voir §17.3) ;
* gérer les comptes fonctionnels (vue dédiée, distincte des personnes) ;
* afficher les permissions effectives d’un membre (directes et héritées du poste) ;
* afficher les membres d’un groupe ;
* afficher les permissions d’un groupe ;
* gérer les applications satellites déclarées ;
* gérer le président actuel ;
* gérer les membres du conseil d’administration et les mandats de chaque année ;
* consulter les logs d’audit ;
* modifier les réglages applicatifs (page « Paramètres », voir §8.15) ;
* suivre la santé du serveur : métriques, incidents techniques, état des sauvegardes, fichiers
  stockés (page « Gestion serveur », permission `eticmembers.system.manage`) ;
* **forcer une sauvegarde** de la base ou des médias sans attendre la cadence CRON (voir §21.4).

---

## 17.2 Interface d’administration

**Décision** : une interface web dédiée (React + TypeScript, `admin-frontend/`) est construite et
couvre toutes les fonctionnalités du §17.1. Swagger reste un outil technique de développement.

En production :

* Swagger (`/docs`, `/redoc`, `/openapi.json`) est **désactivé** par défaut ; s’il devait être
  réactivé, il faudrait le protéger par authentification et une permission administrative dédiée,
  et si possible le limiter à un réseau interne, un VPN ou une allowlist IP ;
* les endpoints destructeurs doivent rester protégés par leurs permissions serveur ;
* Swagger ne doit pas exposer de secrets, tokens ou exemples contenant des données réelles.

---

## 17.3 Postes (fonctions officielles)

Les **postes** sont les fonctions officielles de l’association (Président, Responsable DSI,
Chargé SI…). Ils forment une liste contrôlée, administrable, distincte à la fois des groupes de
droits et des pôles. Modèle : §8.12 ; endpoints : `GET/POST/PATCH/DELETE /positions` (lecture :
`eticmembers.org.read`, mutation : `eticmembers.org.manage`).

Règles métier :

* un poste appartient à **exactement un pôle** ; une même fonction exercée dans plusieurs pôles
  est modélisée comme un poste par pôle ;
* la **catégorie** contrôlée du poste (§8.7) détermine son appartenance au bureau et au conseil
  d’administration (`is_board` est dérivé, jamais fourni par un appelant) ;
* un poste peut imposer des **groupes de fonction** (`position_groups`) : le titulaire les reçoit
  **dynamiquement**, uniquement tant qu’il tient le poste sur le mandat de l’année **courante**.
  Ils ne sont jamais copiés dans `member_groups` : à la fin du mandat, les droits disparaissent
  d’eux-mêmes, sans opération de nettoyage ;
* attacher un groupe `is_system` à un poste exige l’autorisation d’administration système
  (anti-escalade, voir §18.3) ;
* un poste `is_system` n’est ni modifiable ni supprimable via l’API standard ;
* un poste encore référencé par des mandats (courants ou historiques) n’est pas supprimable.

Ce mécanisme est la réponse au changement de mandat annuel : reconduire le bureau se fait en
créant les mandats de la nouvelle année, sans toucher aux groupes de qui que ce soit.

---

## 17.4 Utilitaire d’import CSV de membres

Accessible depuis la page « Membres » (bouton « Importer un CSV », page dédiée `/members/import`,
permission `eticmembers.members.manage`). Il sert principalement aux **recrutements** : ajouter
plusieurs dizaines de membres d’un coup. Endpoints : §12.7.

### Champs importables

La liste ci-dessous est la **spécification servie par l’API** (`GET /members/import/schema`) ;
elle pilote la reconnaissance des colonnes, la validation et les fichiers d’exemple. Les règles
(obligatoire, format, valeurs autorisées, longueur maximale) sont **exactement** celles de la
création manuelle d’un membre (§12.3) : un membre importé est indiscernable d’un membre créé au
formulaire, et l’import réutilise le même service de création.

| Champ | Obligatoire | Règles |
| ----- | ----------- | ------ |
| `email` | **oui** | Identifiant unique du membre. Unicité vérifiée en base ; le compte Google est lié à la première connexion. |
| `gender` | non | Civilité. Liste contrôlée (`male`, `female`) ; « M » / « Mme » sont acceptés dans le fichier et normalisés. |
| `first_name` | non | 255 caractères max. |
| `last_name` | non | 255 caractères max. |
| `phone` | non | Normalisé en E.164 (`+33…`). |
| `birth_date` | non | `JJ/MM/AAAA` ou `AAAA-MM-JJ`, stocké en ISO. |
| `status` | non | Liste contrôlée (`active`, `alumni`, `disabled`). Défaut : `active`. |
| `hubspot_id` | non | 64 caractères max. |
| `slack_id` | non | 64 caractères max. |

### Champs volontairement **non** importables

| Champ | Raison |
| ----- | ------ |
| `google_sub` | Complété automatiquement à la première connexion, à partir de l’e-mail vérifié. Un CSV ne doit pas pouvoir fixer l’identité Google d’un compte. |
| `account_type`, `role` | L’import ne crée que des **personnes**. Un compte fonctionnel est une boîte de fonction, créée à la main (§8.2). |
| `profile_picture_url`, `membership_form_url` | Fichiers : non exprimables dans un CSV (voir §18.8). |
| `email_verified`, `disabled_at`, horodatages | Dérivés du cycle de vie du compte, jamais fournis par un appelant. |

Toute évolution de ces deux listes suit la règle d’évolution du §8.2.

### Fichiers d’exemple

Deux modèles sont proposés au téléchargement, et **doivent le rester** :

* **Exemple ETIC Members** — une colonne par champ importable, en-têtes explicites (« E-mail »,
  « Date de naissance »…). C’est le seul modèle qui couvre **tous** les champs, et donc celui que
  la règle du §8.2 impose de compléter à chaque ajout d’information sur un membre.
* **Exemple Google Workspace** — le modèle d’import en masse d’utilisateurs Google, **à la colonne
  près**, afin que le même fichier crée les comptes Google des recrues *et* les importe ici. Il ne
  peut donc porter que les champs auxquels Google associe une colonne : la date de naissance, le
  statut et les identifiants HubSpot/Slack en sont absents et se saisissent dans le tableau.
  **Aucune colonne ne doit y être ajoutée** : Google refuse un fichier dont il ne reconnaît pas
  les en-têtes.

Les deux fichiers sont **générés à partir de la spécification des champs**, jamais maintenus à la
main, et le second doit rester importable tel quel dans les deux systèmes.

### Déroulement

1. dépôt du fichier (glisser-déposer ou sélection) ; les colonnes reconnues du format Google sont
   associées automatiquement aux champs, les colonnes inconnues sont **ignorées sans bloquer** ;
2. l’interface indique les colonnes reconnues, les colonnes ignorées et les champs qu’aucune
   colonne ne renseigne ;
3. tableau éditable : correction ligne à ligne, erreurs affichées **au niveau du champ concerné**,
   recherche, filtres par état, compteurs, suppression ou exclusion d’une ligne ;
4. validation (front pour la correction immédiate, **serveur faisant foi**) : champs obligatoires,
   formats, valeurs autorisées, longueurs maximales, doublons internes au fichier, et
   rapprochement de chaque ligne avec les membres déjà enregistrés ;
5. récapitulatif explicite (membres créés, membres complétés — avec, pour chacun, **les valeurs
   qui changeront** —, lignes ignorées, doublons, erreurs restantes, **champs qui seront
   renseignés**) ;
6. confirmation explicite, puis enregistrement en une transaction.

### Règles métier

* **Rien n’est écrit en base avant la confirmation finale.** L’import en cours vit dans un
  brouillon serveur unique (§8.16), reprenable depuis n’importe quel navigateur.
* **Création ou mise à jour est déduit, jamais demandé.** L’e-mail est l’identifiant unique d’un
  membre (§7.2, §8.2) : une ligne dont l’adresse est déjà en base **complète ce membre**, toute
  autre ligne **en crée un**. L’administrateur n’arbitre rien — la seule décision qui lui reste
  sur une ligne est de l’**importer** ou de l’**ignorer**.
* **Une mise à jour ne fait que remplir.** Seuls les champs que le fichier renseigne sont écrits ;
  une cellule vide vaut « non fourni », jamais « effacer ». Un import ne peut donc ni créer de
  doublon, ni supprimer une information existante.
* **Rien n’est pour autant silencieux** : le tableau nomme, sur chaque ligne concernée, le membre
  qui sera complété, et le récapitulatif détaille valeur par valeur ce qui changera — avant la
  confirmation.
* Une ligne tombant sur un **compte fonctionnel** est **bloquante** : l’import ne traite que des
  personnes (§8.2), et ne convertit pas un compte de fonction. Il faut l’ignorer ou corriger
  l’adresse.
* L’import est **impossible tant qu’une ligne porte une erreur bloquante**.
* L’enregistrement est **tout ou rien** : une erreur annule l’ensemble de l’opération.
* Chaque membre créé ou modifié est journalisé comme s’il l’avait été à la main, plus une entrée
  de synthèse pour l’import.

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

Chaque endpoint sensible doit vérifier les permissions nécessaires, côté serveur, via une garde
déclarative unique (une permission par route).

Exemples :

| Endpoint                     | Permission                        |
| ---------------------------- | --------------------------------- |
| `GET /members`               | `eticmembers.members.read`        |
| `DELETE /members/{id}`       | `eticmembers.members.manage`      |
| `POST /mandate/mandates`     | `eticmembers.org.manage`        |
| `GET /audit-logs`            | `eticmembers.system.manage`         |

> La carte **complète et vérifiée** permission → endpoint est maintenue dans
> **`ARCHITECTURE.md` §9** ; elle n’est pas dupliquée ici.

---

## 18.3 Principe du moindre privilège

Chaque groupe doit recevoir uniquement les permissions nécessaires.

Un membre classique ne doit pas recevoir de permission administrative.

Les permissions critiques doivent être limitées :

```text
eticmembers.access.manage
eticmembers.settings.manage
eticmembers.system.manage
eticmembers.critical.manage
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
* création, modification ou suppression d’un mandat ;
* création, modification ou suppression d’un pôle ou d’un poste (y compris ses groupes octroyés) ;
* modification du président actuel ;
* modification du conseil d’administration ;
* modification d’un réglage applicatif ;
* création, modification ou révocation d’une application satellite ;
* envoi ou suppression d’un fichier membre (photo, bulletin d’adhésion) ;
* refus d’accès à une permission critique.

## 19.1 bis Actions volontairement non journalisées

Le journal ne doit contenir que des événements exploitables : un journal noyé sous le bruit
ne se lit plus, et l’espace disque n’est pas gratuit. Ne sont donc **pas** journalisés :

* **la lecture d’une photo de profil** : l’avatar est rechargé par chaque ligne de liste et
  chaque réaffichage — une entrée par lecture enterrerait le journal. L’envoi et la
  suppression d’une photo, eux, restent journalisés ;
* **le refus d’accès sur une requête de lecture** (`GET`) : un membre qui n’a pas la
  permission d’une section se la voit refuser à chaque chargement de page et à chaque
  rafraîchissement de l’interface. Seules les *tentatives d’action* (`POST`, `PUT`, `PATCH`,
  `DELETE`) sont journalisées ; le 403 est évidemment toujours renvoyé au client.

Les événements de lecture qu’un client répète de lui-même (ouverture d’un bulletin
d’adhésion, refus répété) sont **dédupliqués** : une entrée par acteur et par événement sur
une fenêtre glissante, au lieu d’une entrée par appel HTTP.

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

**Décision** : la stack retenue et en place est

```text
Python 3.12 + FastAPI + SQLAlchemy 2.x + Alembic + Pydantic v2
```

Elle a été choisie (face à NestJS et Django) pour sa rapidité de développement, son excellent
support OpenAPI et sa maintenabilité par une petite équipe. Les conventions d’implémentation
(couches, gestion d’erreurs, style) sont fixées dans `ARCHITECTURE.md`.

---

## 20.2 Base de données

**Décision** : PostgreSQL 16 — fiable, adapté aux relations membres/groupes/permissions, JSONB
pour l’audit, simple à déployer avec Docker. Les tests s’exécutent sur SQLite en mémoire grâce à
des types portables (voir `backend/app/models/base.py`).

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

**Décision** : Docker Compose, déployé sur **Dokploy**. Services de la stack :

```text
api            # backend FastAPI
admin-frontend # interface d’administration (nginx)
backup         # sauvegardes (bases + médias) vers le bucket S3, chiffrées
postgres       # base de données — DEV UNIQUEMENT (simulateur de l’instance ETIC Data)
```

TLS/HTTPS est terminé par le **Traefik de Dokploy** sur le réseau externe `dokploy-network` :
la stack n’embarque pas son propre reverse proxy.

Règles de durcissement minimales :

* PostgreSQL ne doit pas être exposé publiquement ;
* les conteneurs doivent utiliser des images maintenues et des versions maîtrisées ;
* l’API doit tourner avec le moins de privilèges possible ;
* le reverse proxy doit gérer TLS, redirection HTTPS et en-têtes de sécurité ;
* les logs du reverse proxy ne doivent pas contenir de tokens.

---

# 21. Déploiement

## 21.1 Variables d’environnement

La liste complète, commentée et à jour vit dans **`.env.example`** (racine du dépôt) — c’est la
source de vérité ; ce cahier n’en duplique pas l’inventaire.

Variables structurantes :

```text
APP_ENV, LOG_LEVEL, DATABASE_URL
GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_ALLOWED_HOSTED_DOMAIN
AUTH_MODE (google|mock — jamais mock en production), AUTO_ENROLL
ALLOWED_ORIGINS, ADMIN_BOOTSTRAP_EMAIL
MEDIA_ROOT + variables de sauvegarde (voir §21.4)
```

Rappels :

* certaines variables ne sont que des **défauts** surchargables depuis la page « Paramètres »
  (voir §8.15) : cadences CRON et rétention des sauvegardes, date de bascule et première année
  de mandat ;
* les secrets sont propres à chaque environnement et remplaçables (voir §18.7).

---

## 21.2 URL de redirection OAuth

Le flux est **Authorization Code + PKCE, initié par le frontend** : l’URL de redirection
enregistrée dans Google Cloud est celle du **frontend d’administration** (`/auth/callback`),
qui transmet ensuite le code au backend (`POST /api/v1/auth/google/token`) pour l’échange
confidentiel côté serveur.

Exemple :

```text
https://admin.etic.example/auth/callback
```

En environnement local :

```text
http://localhost:5173/auth/callback
```

L’URL configurée dans Google Cloud doit correspondre **exactement** à celle utilisée par le
frontend, pour chaque environnement.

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
périodiquement et enchaîne :

1. **Nettoyage** — exécution du reaper (voir §18.8) : suppression des fichiers non
   référencés, pour ne jamais sauvegarder de données inutiles. Un **refus** du reaper
   (anomalie détectée, rien supprimé) est un échec de cycle : rien n’est archivé ;
2. **Archive complète** — une archive datée de l’ensemble des médias vivants, chiffrée
   et envoyée dans le stockage objet distant (voir ci-dessous). Chaque archive est un
   point de restauration autonome ; seules les `MEDIA_BACKUP_SNAPSHOTS` archives les
   plus récentes sont conservées.

Garde-fous : l’archivage refuse d’opérer si le volume média n’est pas identifiable
(sentinelle absente : montage manquant ou chemin erroné), et refuse d’archiver un stock
vide lorsque l’archive précédente contenait des fichiers — afin de transformer une panne
de montage en erreur visible et récupérable plutôt qu’en perte de données silencieuse.

### Stockage des sauvegardes : objet distant, chiffré (S3)

**Décision (2026-08-30, révisée le jour même : « S3 seul »)** : les sauvegardes ne sont
plus stockées sur l’hôte — ni dumps locaux, ni miroir, ni instantanés. Le service de
sauvegarde pousse chaque artefact vérifié (dumps par base, globals, archives média) dans
un bucket Object Storage S3 tiers (OVH, bucket « ETIC Data »), **seul lieu où une
sauvegarde existe** ; il survit par construction à la perte de l’hôte. Règles :

* **chiffrement côté client obligatoire** (AES-256-GCM, clé détenue par l’opérateur et
  conservée hors de l’hôte) : conformément à l’exigence ci-dessus, aucun artefact ne
  quitte l’infrastructure en clair, et l’envoi est refusé en l’absence de clé ;
* **vérification avant et après** : seuls les artefacts vérifiés partent ; l’objet est
  relu après envoi et son manifeste n’est déposé qu’ensuite (pas de manifeste = pas de
  sauvegarde — un envoi interrompu n’est jamais compté ni proposé à la restauration) ;
* **rétention par cible, élagage prudent** : `db_backup_max_count` dumps par base,
  `media_backup_max_count` archives média ; une cible n’est élaguée qu’après un envoi
  réussi de cette cible ;
* **supervision** : la page « Gestion serveur » → « Sauvegardes » est l’inventaire du
  bucket (état par base, artefacts complets/incomplets) ; un stockage non configuré (en
  production), une configuration inopérante, un bucket injoignable, une sauvegarde en
  retard ou un envoi interrompu sont des incidents techniques (§8.14) ;
* **restauration** : un artefact ramené depuis le bucket est déchiffré, authentifié et
  contrôlé (sha256 du manifeste, `pg_restore --list` rejoué) avant toute écriture ; la
  procédure apparie le dump avec l’archive média la plus proche dans le temps.

### Sauvegarde à la demande

En plus de la cadence automatique, un administrateur (`eticmembers.system.manage`) peut
**forcer une sauvegarde immédiate** depuis la page « Gestion serveur » → onglet
« Sauvegardes » : un bouton « Sauvegarder maintenant » par section (base de données,
médias) déclenche le cycle habituel de la cible concernée, sans attendre son CRON.

La sauvegarde n’est pas produite par l’API : celle-ci ne monte les volumes de sauvegarde
qu’en **lecture seule** (elle les inventorie), tandis que `pg_dump` et la synchronisation
des médias s’exécutent dans les services de sauvegarde. Le bouton **dépose donc une
demande** (table `backup_runs`, §8.17) que le service concerné réclame lors de son
prochain scrutin de la base — le même que celui qui lui fait relire sa cadence — puis
exécute avant d’en écrire le résultat. Il s’ensuit que :

* la sauvegarde est **asynchrone** : l’interface affiche « en cours » et se met à jour
  d’elle-même dès que le service a rendu son verdict (quelques secondes) ;
* une seule sauvegarde peut être en cours par cible ;
* l’issue est affichée sous le bouton, **y compris un échec** — qui, par définition, ne
  laisse rien sur le volume et resterait sinon invisible ;
* si le service de sauvegarde est arrêté, la demande expire au bout d’un délai de garde
  et le bouton redevient disponible : l’interface ne peut pas rester bloquée.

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
GET /api/health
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
* Un administrateur autorisé peut importer plusieurs membres depuis un CSV (§17.4), et aucun
  membre n’est créé avant la confirmation finale.
* Un import ne peut pas créer de doublon : une ligne dont l’e-mail est déjà en base complète le
  membre correspondant au lieu d’en créer un second.
* Un import ne peut pas effacer une information : une cellule vide du fichier ne modifie rien.
* **Toute information ajoutée à un membre est soit importable — champ du tableau d’import et
  colonne du fichier d’exemple ETIC Members — soit explicitement déclarée non importable avec sa
  raison** (règle d’évolution du §8.2).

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

* Une application satellite vérifie une permission via `POST /api/ext/v1/sso/introspect` (qui
  relit le statut du membre et recalcule ses permissions à chaque appel) ou
  `GET /api/ext/v1/me/permissions`. Elle ne peut PAS utiliser `/authz/check` : cet endpoint
  relève de l’API d’administration et exige un jeton de session (cf. §10.5).
* Une application satellite non déclarée est refusée.
* Une application satellite révoquée est refusée.
* Une action est autorisée si la permission est présente.
* Une action est refusée si la permission est absente.
* Les endpoints sensibles vérifient les permissions côté serveur.
* Les applications satellites peuvent se baser sur les permissions sans connaître les groupes.
* Une action critique revérifie les permissions côté serveur même si un cache existe.

---

## 22.6 Association

* Le président actuel peut être récupéré via `/mandate/current-president`.
* Les membres actuels du conseil d’administration peuvent être récupérés via `/mandate/current-board`.
* Il ne peut pas y avoir deux présidents actuels simultanément (ni deux trésoriers, ni deux secrétaires généraux).
* Les anciens mandats peuvent être conservés.
* Les groupes octroyés par un poste disparaissent des permissions effectives dès que le mandat n’est plus celui de l’année courante.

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

Les phases de construction initiales (1 à 5) sont **livrées** : authentification Google,
RBAC complet, API `/me` + `/authz/check`, interface d’administration couvrant tout le §17.1,
audit, incidents serveur, sauvegardes automatisées (base + médias) et la sonde de santé (`/api/health`).

## Reste à faire — intégration des applications satellites

Objectifs :

* intégrer une première application satellite ;
* valider le flux complet d’authentification et l’identification applicative (§16.1.1) ;
* valider la récupération de `/me` et la vérification de permissions depuis une application
  tierce ;
* documenter les bonnes pratiques d’intégration.

Livrables :

* première application satellite connectée ;
* documentation développeur ;
* exemples de code ;
* procédure d’ajout d’une nouvelle application satellite.

Les évolutions envisageables au-delà (non engagées) : sessions internes / SSO avancé (§9.6).
Le stockage hors site des sauvegardes (§21.4) est réalisé depuis le 2026-08-30 — et c’est depuis le même jour le seul stockage de sauvegarde (« S3 seul »).

---

# 24. Recommandation finale

La stack en place :

```text
Google OAuth / OpenID Connect (Authorization Code + PKCE)
FastAPI + SQLAlchemy 2.x + Alembic + Pydantic v2
PostgreSQL 16
React + TypeScript + Vite (admin)
OpenAPI / Swagger
Docker Compose sur Dokploy (TLS par le Traefik de Dokploy)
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

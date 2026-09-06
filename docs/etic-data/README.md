# ETIC Data — Instance PostgreSQL mutualisée

> **Version du document** 1.0 · **Révision** 2026-09-05 · **Décrit** l'instance `etic-data-cb7s2d` (PostgreSQL 18.6), en service depuis le 2026-08-30.
> Historique et règle de versionnage : « Historique des versions du document » en fin de page. La section « Historique » ci-dessous, elle, retrace la vie de l'instance.

Instance PostgreSQL unique du VPS ETIC, hébergeant les bases de données de toutes les applications de l'association (ETIC Members, ETIC Docs). Une base par application, cloisonnée par rôles. Provisionnée et mise en service le 2026-08-30.

## Identité du service

| | |
|---|---|
| Déploiement | Projet Dokploy `etic-data`, service base de données natif (service Swarm `etic-data-cb7s2d`) |
| Image | `postgres:18` (18.6, Debian) |
| Hôte / port | `etic-data-cb7s2d:5432` — DNS résolu uniquement depuis `dokploy-network` |
| Exposition | **Aucun port publié.** Injoignable depuis Internet (vérifié : `Endpoint.Ports=null`, scan externe en timeout) |
| Volume | `etic-data-cb7s2d-data` |
| Locale / encodage | `en_US.utf8` / UTF8 |
| Superuser | `etic_admin` — administration uniquement, jamais utilisé par une application |

## Bases et rôles

| Base | Owner (DDL, migrations) | Runtime (DML) | Application |
|---|---|---|---|
| `eticmembers` | `eticmembers_owner` | `eticmembers_app` | ETIC Members |
| `eticdocs` | `eticdocs_owner` | `eticdocs_app` | ETIC Docs |

Rôle transverse : `etic_backup` — lecture seule (`pg_read_all_data`), CONNECT sur les deux bases. Utilisé exclusivement par le service de sauvegarde d'ETIC Members, qui sauvegarde et supervise **toute** l'instance.

**Pourquoi owner/app ?** Le propriétaire d'une table ignore les REVOKE sur ses propres objets. En séparant le rôle qui crée les tables (owner, migrations) du rôle qui les utilise (app, runtime), on peut retirer `UPDATE/DELETE` au runtime sur les journaux d'audit : l'application, même compromise, ne peut pas réécrire l'historique.

**Cloisonnement** : `REVOKE CONNECT ON DATABASE ... FROM PUBLIC` sur chaque base (et sur `postgres`) ; chaque rôle ne peut se connecter qu'à sa base — vérifié par test réel (connexion croisée refusée). `ALTER DEFAULT PRIVILEGES` owner→app est en place : les tables créées par les migrations sont automatiquement accessibles en DML au rôle runtime, sans GRANT manuel.

## Modèle de sécurité

Chaque mur protège contre une menace précise :

| Menace | Protection |
|---|---|
| Internet | Aucun port publié |
| Bug applicatif / injection SQL | Rôle `_app` sans DDL, journal d'audit non modifiable |
| Fuite du `.env` d'une app | Bases séparées, CONNECT restreint |
| App compromise → autre app | Rôles et bases distincts, pas de cross-DB (dblink/fdw interdits) |
| Accès VPS / admin Dokploy | Aucune protection technique possible — gouvernance : cercle SSH/admin restreint et nommé, permissions par projet Dokploy, rotation des secrets à la passation |

Le socket local du conteneur est en auth `trust` : ouvrir un terminal dans le conteneur = tous les droits sur l'instance. Les permissions du projet Dokploy `etic-data` sont donc la vraie frontière d'accès administrateur.

## Traçabilité

Le catalogue est la source de vérité : `\l+` (bases, owners, commentaires), `\du+` (rôles, commentaires). Chaque base et chaque rôle porte un `COMMENT ON` indiquant son usage et sa date de provisionnement. Le provisionnement est rejouable via des scripts SQL idempotents versionnés dans les dépôts applicatifs (`scripts/init_db_roles.sql`), secrets injectés à l'exécution — jamais commités.

## Sauvegardes

Assurées par le service backup d'ETIC Members (rôle `etic_backup`), avec l'interface de gestion serveur d'ETIC Members comme monitoring : par exécution, un `pg_dump -Fc` **par base** + un `pg_dumpall --globals-only --no-role-passwords` (rôles sans mots de passe — ceux-ci vivent dans le gestionnaire de secrets), chaque artefact vérifié par `pg_restore --list`, un run enregistré par base. Les bases sont **découvertes dans le catalogue** (`pg_database`, hors templates et `postgres`) à chaque cycle, côté service et côté page de supervision : une base créée sur l'instance est dumpée et surveillée sans redéploiement, dès lors que `etic_backup` a `CONNECT` dessus (sinon : run en échec + incident nommant la base — bruyant, pas silencieux).

**Le bucket S3 est le seul lieu de stockage des sauvegardes** (« S3 seul », 2026-08-30) : aucun volume de sauvegarde sur le VPS. Chaque artefact vérifié est chiffré côté client (AES-256-GCM, clé détenue par l'opérateur — jamais sur le bucket ni sur l'hôte) et poussé dans le bucket Object Storage S3 `etic-data-backups` (OVH, Strasbourg, endpoint `https://s3.sbg.io.cloud.ovh.net/`), un dossier par base (`eticmembers/`, `eticdocs/`, `globals/`, `media/`), rétention par base. Le manifeste d'un objet n'est déposé qu'après vérification et relecture : un objet sans manifeste est un envoi interrompu, jamais compté. ⚠️ La clé `BACKUP_S3_ENCRYPTION_KEY` vit dans le gestionnaire de secrets : la perdre, c'est perdre toutes les sauvegardes.

**Restauration** (opération d'admin, nécessite `etic_admin`) — depuis le conteneur `backup` d'ETIC Members, tout vient du bucket :

```bash
docker compose exec backup python -m app.maintenance.restore --list     # que restaurer ?
docker compose exec -e RESTORE_PGUSER=etic_admin -e RESTORE_PGPASSWORD=… \
  backup python -m app.maintenance.restore --dump <base>_<ts>.dump      # base (+ médias appariés si eticmembers)
```

soit, à la main : `python -m app.maintenance.restore --pull <base>_<ts>.dump --dest /tmp/r` (téléchargé, déchiffré, vérifié), puis :

```bash
pg_restore -h etic-data-cb7s2d -U etic_admin -d <base> --clean --if-exists \
  --no-owner --no-privileges --role=<base>_owner --single-transaction <artefact>.dump
```

Après restauration d'une base, rejouer son durcissement applicatif — pour `eticmembers` :
`REVOKE UPDATE, DELETE, TRUNCATE ON logs FROM eticmembers_app;` (le `--no-privileges`
fait sauter ce REVOKE et Alembic ne le rejouera pas ; `app.maintenance.restore` d'ETIC
Members le fait automatiquement). Les globals se rejouent avec `psql -f globals_<ts>.sql`
(récupéré par `--pull`), puis re-saisie des mots de passe des rôles.

## Administration

Accès : terminal du conteneur via Dokploy (projet `etic-data`) ou SSH, puis `psql -U etic_admin -d postgres`. En scripté : `docker exec -i <conteneur> psql -U etic_admin -d postgres -f - < script.sql`.

Ajouter une application : créer `<app>_owner` + `<app>_app`, la base `OWNER <app>_owner` (`TEMPLATE template0`, locale `en_US.utf8`), `REVOKE CONNECT FROM PUBLIC`, `GRANT CONNECT` aux deux rôles + `etic_backup`, `GRANT USAGE ON SCHEMA public` à `_app`, `ALTER DEFAULT PRIVILEGES` owner→app, `COMMENT ON` base et rôles. Rien à faire côté sauvegardes : le `GRANT CONNECT … TO etic_backup` suffit, la base est découverte au cycle suivant (dump immédiat au redémarrage du service backup si elle n'en a aucun) et apparaît sur la page « Gestion serveur » avec son dossier dans le bucket.

Format des URLs applicatives — **le schéma dépend du pilote de l'application**. Pour ETIC
Members (SQLAlchemy + psycopg 3), c'est `postgresql+psycopg://` : un `postgresql://` nu fait
chercher psycopg2 à SQLAlchemy, absent de l'image, et l'API redémarre en boucle
(`ModuleNotFoundError: psycopg2`). Pas de guillemets autour des valeurs dans Dokploy.

```
DATABASE_URL       = postgresql+psycopg://<app>_app:<secret>@etic-data-cb7s2d:5432/<base>
DATABASE_URL_OWNER = postgresql+psycopg://<app>_owner:<secret>@etic-data-cb7s2d:5432/<base>
```

## Historique

- **2026-08-30** — Provisionnement (2 bases, 5 rôles) et migration des données ETIC Members : dump `pg_dump -Fc` (client 18) de la base `etic` (PG 16 locale au compose Members), restauration vérifiée (20 tables, comptages identiques). Le même jour : sauvegardes basculées en « **S3 seul** » (bucket `etic-data-backups`, artefacts chiffrés, plus aucun volume de sauvegarde sur le VPS) et purge du filet de rollback de la migration (dump pré-migration, ancien volume postgres du compose Members, anciens `etic-*.sql.gz`).

---

## Historique des versions du document

| Version | Date | Changements |
|---|---|---|
| **1.0** | 2026-09-05 | Première version numérotée. Identité du service, bases et rôles, sauvegardes « S3 seul », restauration, administration, format des URLs applicatives. |

**Règle de versionnage** — *majeure* (1.x → 2.0) : un changement structurel de l'instance (base, rôle, stratégie de sauvegarde, hôte) qui invalide une procédure décrite ici. *Mineure* (1.0 → 1.1) : un ajout ou une précision (nouvelle application hébergée, complément de procédure). Une correction de forme ne change que la **date de révision**. Le numéro et la date sont mis à jour dans le commit qui modifie le document.

-- ============================================================================
-- ETIC Data — provisionnement des bases et des rôles de l'instance mutualisée.
--
-- Double rôle de ce fichier :
--   1. TRACE VERSIONNÉE de ce qui a été fait sur l'instance de production
--      (etic-data-cb7s2d, postgres:18) lors de sa mise en service le 2026-08-30 ;
--   2. INIT DU DEV : exécuté par le postgres jetable du profil compose "dev"
--      (via scripts/init-dev-etic-data.sh) pour simuler l'instance à l'identique —
--      indispensable pour tester le service backup multi-bases en local.
--
-- IDEMPOTENT : chaque CREATE est gardé par un WHERE NOT EXISTS + \gexec, les
-- GRANT/REVOKE/COMMENT sont naturellement rejouables. Relancer le script sur une
-- instance déjà provisionnée ne change rien et n'échoue pas.
--
-- SECRETS : les mots de passe sont injectés en variables psql — JAMAIS en dur ici.
--   psql -v ON_ERROR_STOP=1 -d postgres \
--        --set=eticmembers_owner_password='<secret>' \
--        --set=eticmembers_app_password='<secret>' \
--        --set=etic_backup_password='<secret>' \
--        -f scripts/init_db_roles.sql
--
-- Modèle de sécurité (voir docs/etic-data/README.md) :
--   eticmembers_owner  migrations Alembic (DDL) — propriétaire de la base et des tables
--   eticmembers_app    runtime de l'application (DML seul, pas de CREATE)
--   etic_backup        service de sauvegarde — lecture seule sur TOUTES les bases
-- Le superuser de l'instance n'apparaît nulle part dans ce dépôt ni dans l'env de
-- l'application : c'est un identifiant d'opérateur.
--
-- La base `eticdocs` appartient à une AUTRE application (ETIC Docs) : ce script la crée
-- (et la cloisonne) pour que l'instance soit complète, mais ses propres rôles
-- (eticdocs_owner / eticdocs_app) sont provisionnés par le dépôt d'ETIC Docs. La seule
-- interaction d'ETIC Members avec elle est le pg_dump en LECTURE du service backup.
-- ============================================================================

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- Rôles (idempotents ; mots de passe injectés, jamais en dur)
-- ---------------------------------------------------------------------------

SELECT format('CREATE ROLE eticmembers_owner LOGIN PASSWORD %L', :'eticmembers_owner_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'eticmembers_owner')
\gexec

SELECT format('CREATE ROLE eticmembers_app LOGIN PASSWORD %L', :'eticmembers_app_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'eticmembers_app')
\gexec

SELECT format('CREATE ROLE etic_backup LOGIN PASSWORD %L', :'etic_backup_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'etic_backup')
\gexec

-- Lecture seule sur TOUTES les bases de l'instance (rôle prédéfini PostgreSQL 14+) :
-- c'est tout ce que détient le service backup — il ne peut rien écrire nulle part.
GRANT pg_read_all_data TO etic_backup;

COMMENT ON ROLE eticmembers_owner IS
  'ETIC Members — migrations (DDL). Propriétaire de la base eticmembers. Provisionné le 2026-08-30.';
COMMENT ON ROLE eticmembers_app IS
  'ETIC Members — runtime (DML seul, pas de CREATE). Provisionné le 2026-08-30.';
COMMENT ON ROLE etic_backup IS
  'Sauvegardes ETIC Data — lecture seule (pg_read_all_data) sur toutes les bases. Utilisé par le service backup d''ETIC Members. Provisionné le 2026-08-30.';

-- ---------------------------------------------------------------------------
-- Bases (idempotentes ; CREATE DATABASE ne peut pas tourner dans une transaction,
-- \gexec exécute chaque ordre séparément en autocommit)
-- ---------------------------------------------------------------------------

SELECT 'CREATE DATABASE eticmembers OWNER eticmembers_owner'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'eticmembers')
\gexec

SELECT 'CREATE DATABASE eticdocs'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'eticdocs')
\gexec

COMMENT ON DATABASE eticmembers IS
  'ETIC Members (gestion des membres, RBAC, SSO). Owner: eticmembers_owner. Provisionnée le 2026-08-30.';
COMMENT ON DATABASE eticdocs IS
  'ETIC Docs. Rôles provisionnés par le dépôt ETIC Docs. Provisionnée le 2026-08-30.';

-- ---------------------------------------------------------------------------
-- Cloisonnement : personne ne se connecte nulle part par défaut, puis on rouvre
-- au strict nécessaire. (Un rôle « valide » d''une app ne doit pas pouvoir ne
-- serait-ce que se connecter à la base d''une autre.)
-- ---------------------------------------------------------------------------

REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE eticmembers FROM PUBLIC;
REVOKE CONNECT ON DATABASE eticdocs FROM PUBLIC;

GRANT CONNECT ON DATABASE eticmembers TO eticmembers_owner, eticmembers_app, etic_backup;
-- eticdocs : le service backup lit ; les rôles applicatifs d'ETIC Docs recevront leur
-- CONNECT via le script du dépôt ETIC Docs.
GRANT CONNECT ON DATABASE eticdocs TO etic_backup;

-- ---------------------------------------------------------------------------
-- Dans eticmembers : schéma + privilèges par défaut owner -> app.
-- Toute table créée par une migration FUTURE (rôle owner) est automatiquement
-- accessible en DML au rôle runtime : les migrations n'ont PAS à porter de GRANT.
-- (Exception assumée : la migration 0029 RETIRE ensuite UPDATE/DELETE/TRUNCATE
-- sur la table `logs` — journal d'audit immuable pour le runtime.)
-- ---------------------------------------------------------------------------

\connect eticmembers

GRANT USAGE ON SCHEMA public TO eticmembers_app;
GRANT USAGE ON SCHEMA public TO etic_backup;

-- Rattrapage pour des objets déjà présents (migration de données antérieure au script).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO eticmembers_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO eticmembers_app;

ALTER DEFAULT PRIVILEGES FOR ROLE eticmembers_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO eticmembers_app;
ALTER DEFAULT PRIVILEGES FOR ROLE eticmembers_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO eticmembers_app;

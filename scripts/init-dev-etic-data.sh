#!/bin/sh
# Init du postgres JETABLE du profil compose "dev" : joue scripts/init_db_roles.sql pour
# simuler l'instance mutualisée ETIC Data (deux bases + trois rôles, cloisonnés comme en
# prod). Monté dans /docker-entrypoint-initdb.d/ — l'image postgres:18 l'exécute une
# seule fois, à la création du volume.
#
# Le .sql lui-même est monté HORS de docker-entrypoint-initdb.d (à /init_db_roles.sql) :
# s'il y était, l'entrypoint de l'image l'exécuterait une seconde fois, directement,
# sans les variables de mot de passe — et échouerait.
#
# Mots de passe DE DEV uniquement (égaux au nom du rôle par défaut). En production, le
# provisionnement est une opération d'opérateur, avec de vrais secrets injectés :
#   psql ... --set=eticmembers_owner_password='<secret>' ... -f scripts/init_db_roles.sql
set -eu

psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  --set=eticmembers_owner_password="${DEV_ETICMEMBERS_OWNER_PASSWORD:-eticmembers_owner}" \
  --set=eticmembers_app_password="${DEV_ETICMEMBERS_APP_PASSWORD:-eticmembers_app}" \
  --set=etic_backup_password="${DEV_ETIC_BACKUP_PASSWORD:-etic_backup}" \
  -f /init_db_roles.sql

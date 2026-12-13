#!/bin/bash
# Exécuté une seule fois à la création de la base : rôle applicatif sans privilège superuser.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -q -U postgres -d profila -v pw="$PROFILA_APP_PASSWORD" <<'SQL'
CREATE ROLE profila_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'pw';
ALTER DATABASE profila OWNER TO profila_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO profila_app;
SQL
echo "Rôle profila_app créé"

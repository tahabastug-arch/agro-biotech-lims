#!/usr/bin/env bash
set -euo pipefail

: "${LIMS_OWNER_PASSWORD:?LIMS_OWNER_PASSWORD must be set}"
: "${LIMS_APP_PASSWORD:?LIMS_APP_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v db_name="$POSTGRES_DB" \
  -v owner_pw="$LIMS_OWNER_PASSWORD" \
  -v app_pw="$LIMS_APP_PASSWORD" <<-'EOSQL'
  \o /dev/null
  SELECT set_config('agro_init.db_name', :'db_name', false);
  SELECT set_config('agro_init.owner_pw', :'owner_pw', false);
  SELECT set_config('agro_init.app_pw', :'app_pw', false);
  \o
  DO $$
  DECLARE
    v_db text := current_setting('agro_init.db_name');
    v_owner_pw text := current_setting('agro_init.owner_pw');
    v_app_pw text := current_setting('agro_init.app_pw');
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_owner') THEN
      EXECUTE format(
        'CREATE ROLE lims_owner LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
        v_owner_pw
      );
    ELSE
      EXECUTE format(
        'ALTER ROLE lims_owner WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
        v_owner_pw
      );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_app') THEN
      EXECUTE format(
        'CREATE ROLE lims_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
        v_app_pw
      );
    ELSE
      EXECUTE format(
        'ALTER ROLE lims_app WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
        v_app_pw
      );
    END IF;

    EXECUTE format('ALTER DATABASE %I OWNER TO lims_owner', v_db);
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', v_db);
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO lims_owner, lims_app', v_db);
  END
  $$;
EOSQL

-- Local development / test bootstrap only. Passwords below are throwaway values for the
-- local container and must never be reused elsewhere. Synthetic data only.
--
-- Roles (ARCHITECTURE.md §1a, DATA_MODEL.md §2.2):
--   octopus_owner    NOLOGIN; owns schema objects and SECURITY DEFINER functions
--   octopus_migrator LOGIN; runs Alembic and does SET ROLE octopus_owner for DDL
--   octopus_app      LOGIN; DML only; NOBYPASSRLS; never an owner
CREATE ROLE octopus_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE octopus_migrator LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
  PASSWORD 'octopus_migrator_local_dev';
CREATE ROLE octopus_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
  PASSWORD 'octopus_app_local_dev';
GRANT octopus_owner TO octopus_migrator WITH INHERIT FALSE, SET TRUE;

CREATE DATABASE octopus OWNER octopus_owner;
CREATE DATABASE octopus_test OWNER octopus_owner;

REVOKE ALL ON DATABASE octopus FROM PUBLIC;
REVOKE ALL ON DATABASE octopus_test FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE octopus TO octopus_migrator, octopus_app;
GRANT CONNECT, TEMPORARY ON DATABASE octopus_test TO octopus_migrator, octopus_app;

\connect octopus
ALTER SCHEMA public OWNER TO octopus_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO octopus_app;

\connect octopus_test
ALTER SCHEMA public OWNER TO octopus_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO octopus_app;

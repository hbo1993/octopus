"""Create the Octopus database and roles on a managed PostgreSQL server (idempotent).

Production counterpart of infra/postgres/init/01-roles.sql, for servers without a superuser
such as Azure Database for PostgreSQL Flexible Server (PostgreSQL 16+). It runs as the server
administrator before every `alembic upgrade head` (the migrate job) and:

- creates octopus_owner (NOLOGIN, owns the schema), octopus_migrator and octopus_app if missing;
- sets the two login passwords from the environment, so rotating a secret is one redeploy;
- creates the `octopus` database owned by octopus_owner and locks down its public schema.

Environment: PGHOST, PGUSER, PGPASSWORD (administrator), OCTOPUS_MIGRATOR_DB_PASSWORD,
OCTOPUS_APP_DB_PASSWORD, optional OCTOPUS_DB_NAME (default "octopus") and PGSSLMODE
(default require).
"""

from __future__ import annotations

import asyncio
import os
import re
import sys
from typing import Any

import asyncpg  # pyright: ignore[reportMissingTypeStubs]

ROLES = (
    ("octopus_owner", "NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS"),
    ("octopus_migrator", "LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS"),
    ("octopus_app", "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS"),
)

_SUPERUSER_ONLY = frozenset({"NOSUPERUSER", "NOBYPASSRLS"})


def _env(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        sys.exit(f"bootstrap_db: {name} is not set")
    return value


async def _sql(conn: Any, template: str, *args: str) -> str:
    """Build a statement on the server with format(): %I quotes names, %L quotes values."""
    return str(
        await conn.fetchval(
            f"SELECT format('{template}', $1::text{', $2::text' if len(args) > 1 else ''})", *args
        )
    )


async def _connect(database: str) -> Any:
    return await asyncpg.connect(  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
        host=_env("PGHOST"),
        user=_env("PGUSER"),
        password=_env("PGPASSWORD"),
        database=database,
        ssl=os.environ.get("PGSSLMODE", "require"),
    )


async def main() -> None:
    db = os.environ.get("OCTOPUS_DB_NAME", "octopus")
    if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", db):
        sys.exit("bootstrap_db: OCTOPUS_DB_NAME must be lowercase letters, digits and _")
    passwords = {
        "octopus_migrator": _env("OCTOPUS_MIGRATOR_DB_PASSWORD"),
        "octopus_app": _env("OCTOPUS_APP_DB_PASSWORD"),
    }
    conn = await _connect("postgres")
    try:
        admin = await conn.fetchval("SELECT current_user")
        for role, options in ROLES:
            if not await conn.fetchval("SELECT 1 FROM pg_roles WHERE rolname = $1", role):
                await conn.execute(f"CREATE ROLE {role} {options}")
                print(f"bootstrap_db: created role {role}")
            else:
                # Re-apply what an administrator may change; SUPERUSER and BYPASSRLS are
                # checked below instead (only a superuser may alter them).
                kept = " ".join(o for o in options.split() if o not in _SUPERUSER_ONLY)
                await conn.execute(f"ALTER ROLE {role} {kept}")
        unsafe = await conn.fetch(
            "SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])"
            " AND (rolsuper OR rolbypassrls)",
            [role for role, _ in ROLES],
        )
        if unsafe:
            names = ", ".join(r["rolname"] for r in unsafe)
            sys.exit(f"bootstrap_db: {names} must not be SUPERUSER or BYPASSRLS")
        for role, password in passwords.items():
            # Passwords never go into an f-string: the server quotes them with format(%L).
            await conn.execute(await _sql(conn, "ALTER ROLE %I PASSWORD %L", role, password))
        await conn.execute("GRANT octopus_owner TO octopus_migrator WITH INHERIT FALSE, SET TRUE")
        # The administrator needs SET on octopus_owner to create a database it owns.
        await conn.execute(
            await _sql(conn, "GRANT octopus_owner TO %I WITH INHERIT FALSE, SET TRUE", str(admin))
        )
        if not await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", db):
            await conn.execute(f'CREATE DATABASE "{db}" OWNER octopus_owner')
            print(f"bootstrap_db: created database {db}")
        await conn.execute(f'REVOKE ALL ON DATABASE "{db}" FROM PUBLIC')
        await conn.execute(
            f'GRANT CONNECT, TEMPORARY ON DATABASE "{db}" TO octopus_migrator, octopus_app'
        )
    finally:
        await conn.close()

    conn = await _connect(db)
    try:
        owner = await conn.fetchval(
            "SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'public'"
        )
        if owner != "octopus_owner":
            # Plain PostgreSQL: public belongs to pg_database_owner, i.e. octopus_owner here.
            # Azure Flexible Server: it belongs to azure_pg_admin, whose member is the admin.
            if owner == "pg_database_owner":
                await conn.execute("SET ROLE octopus_owner")
                await conn.execute("ALTER SCHEMA public OWNER TO octopus_owner")
                await conn.execute("RESET ROLE")
            else:
                # Changing a schema's owner also needs CREATE on the database for the user
                # running it; lend it to the admin for this one statement.
                await conn.execute("SET ROLE octopus_owner")
                await conn.execute(
                    await _sql(conn, "GRANT CREATE ON DATABASE %I TO %I", db, str(admin))
                )
                await conn.execute("RESET ROLE")
                await conn.execute("ALTER SCHEMA public OWNER TO octopus_owner")
                await conn.execute("SET ROLE octopus_owner")
                await conn.execute(
                    await _sql(conn, "REVOKE CREATE ON DATABASE %I FROM %I", db, str(admin))
                )
                await conn.execute("RESET ROLE")
        await conn.execute("SET ROLE octopus_owner")
        await conn.execute("REVOKE ALL ON SCHEMA public FROM PUBLIC")
        await conn.execute("GRANT USAGE ON SCHEMA public TO octopus_app")
        await conn.execute("RESET ROLE")
    finally:
        await conn.close()
    print("bootstrap_db: done")


if __name__ == "__main__":
    asyncio.run(main())

#!/bin/sh
# Healthcheck del contenedor db (PD-02, T-02.5b): PostgreSQL acepta conexiones y el repositorio de WAL existe.
# La primera vez (instalación nueva o actualización desde una versión sin pgBackRest) crea la stanza: hasta entonces
# archive_command falla y el WAL se acumula en pg_wal, así que el contenedor no se da por sano sin ella.
set -eu
pg_isready -q -U app_migrator -d clinicsign || exit 1
[ -f /var/lib/pgbackrest/archive/clinicsign/archive.info ] && exit 0
pgbackrest --stanza=clinicsign stanza-create >/dev/null

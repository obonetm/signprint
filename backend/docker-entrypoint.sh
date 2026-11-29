#!/bin/sh
# Compone DATABASE_URL a partir de un Docker secret (PD-02, ADR-0011): db_app_password en el backend (rol
# clinicsign_app) y db_password en db-migrate (app_migrator): la contraseña nunca va en el .env ni
# aparece en `docker inspect`. Si DATABASE_URL ya viene definida (desarrollo, CI), se respeta.
# La contraseña la genera setup-install.sh con `openssl rand -hex`, así que no necesita escaparse en la URL.
set -e

if [ -z "$DATABASE_URL" ]; then
    if [ -z "$DB_PASSWORD_FILE" ] || [ ! -s "$DB_PASSWORD_FILE" ]; then
        echo "Falta el secreto de la base de datos (DB_PASSWORD_FILE). Ejecute setup-install.sh o scripts/migrate-secrets.sh." >&2
        exit 1
    fi
    DATABASE_URL="postgresql://${DB_USER:-clinicsign_app}:$(cat "$DB_PASSWORD_FILE")@${DB_HOST:-db}:${DB_PORT:-5432}/${DB_NAME:-clinicsign}?schema=public"
    export DATABASE_URL
fi

exec "$@"

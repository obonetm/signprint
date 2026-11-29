#!/bin/sh
# Compone DATABASE_URL a partir del Docker secret db_password (PD-02): la contraseña nunca va en el .env ni
# aparece en `docker inspect`. Si DATABASE_URL ya viene definida (desarrollo, CI), se respeta.
# La contraseña la genera setup-install.sh con `openssl rand -hex`, así que no necesita escaparse en la URL.
set -e

if [ -z "$DATABASE_URL" ]; then
    if [ -z "$DB_PASSWORD_FILE" ] || [ ! -s "$DB_PASSWORD_FILE" ]; then
        echo "Falta el secreto de la base de datos (DB_PASSWORD_FILE). Ejecute setup-install.sh o scripts/migrate-secrets.sh." >&2
        exit 1
    fi
    DATABASE_URL="postgresql://${DB_USER:-clinicsign}:$(cat "$DB_PASSWORD_FILE")@${DB_HOST:-db}:${DB_PORT:-5432}/${DB_NAME:-clinicsign}?schema=public"
    export DATABASE_URL
fi

exec "$@"

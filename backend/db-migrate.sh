#!/bin/sh
# Servicio db-migrate de docker-compose (PD-02, ADR-0011). Se ejecuta una vez antes del backend, como app_migrator
# (el superusuario del contenedor de PostgreSQL), y termina:
#   1. aplica las migraciones pendientes;
#   2. fija la contraseña del rol de la aplicación clinicsign_app con el secreto db_app_password;
#   3. carga los datos iniciales.
# El backend en ejecución no tiene el secreto db_password: solo puede conectarse como clinicsign_app, sujeto a RLS.
set -e

APP_PASSWORD="$(cat "${DB_APP_PASSWORD_FILE:?Falta DB_APP_PASSWORD_FILE}")"
# Generada con `openssl rand -hex 32`: solo hexadecimal, así va sin escapar en el SQL y en la URL
case "$APP_PASSWORD" in
    ''|*[!0-9a-f]*) echo "El secreto db_app_password debe ser hexadecimal (openssl rand -hex 32)." >&2; exit 1 ;;
esac

npx prisma migrate deploy
printf "ALTER ROLE clinicsign_app WITH LOGIN PASSWORD '%s';" "$APP_PASSWORD" \
    | npx prisma db execute --stdin --url "$DATABASE_URL" >/dev/null
unset APP_PASSWORD
echo "Rol clinicsign_app listo."
node dist-seed/prisma/seed.js

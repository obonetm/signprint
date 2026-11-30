#!/bin/bash
# Migra los secretos de un despliegue existente (.env) a archivos para Docker secrets.
# Uso: ./scripts/migrate-secrets.sh [ruta/al/.env]      (SECRETS_DIR=./secrets por defecto)
# - Copia JWT_SECRET, SUPERADMIN_JWT_SECRET, CRYPTO_SECRET, ENGINE_API_KEY y ENGINE_CERT_PASSWORD del .env a
#   $SECRETS_DIR/<nombre> y los comenta en el .env (se guarda una copia .bak).
# - Si ENGINE_API_KEY no existe aún (instalaciones anteriores a la autenticación del motor) la genera.
# - Si DB_PASSWORD o DB_APP_PASSWORD no existen (instalaciones anteriores a PostgreSQL, PD-02) las genera.
# - Si PGBACKREST_CIPHER_PASS no existe (instalaciones anteriores al archivado de WAL, T-02.5b) la genera.
# - Si no existen agent_ca_key y agent_ca_cert (instalaciones anteriores a los agentes con certificado, T-05.1) crea la CA de agentes.
# - Si no existe first_run_token (instalaciones anteriores a /setup, T-09.1) lo crea: docker-compose.yml lo monta.
# - Si no existen tls_cert y tls_key (anteriores a T-06.1) copia cert.pem y key.pem de SSL_CERTS_PATH.
# - Si no existe offline_queue_key (anteriores a PD-07, ADR-0016) la genera.
# - NO regenera los secretos existentes: CRYPTO_SECRET debe conservarse (cifra las contraseñas de los .p12).
set -e

# shellcheck source=scripts/secret-perms.sh
. "$(dirname "$0")/secret-perms.sh"
# shellcheck source=scripts/agent-ca.sh
. "$(dirname "$0")/agent-ca.sh"
# shellcheck source=scripts/first-run-token.sh
. "$(dirname "$0")/first-run-token.sh"
# shellcheck source=scripts/tls-cert.sh
. "$(dirname "$0")/tls-cert.sh"
# shellcheck source=scripts/offline-queue-key.sh
. "$(dirname "$0")/offline-queue-key.sh"
umask 077   # los secretos nunca existen con permisos de lectura para otros, ni un instante

ENV_FILE="${1:-.env}"
SECRETS_DIR="${SECRETS_DIR:-./secrets}"

[ -f "$ENV_FILE" ] || { echo "No existe $ENV_FILE"; exit 1; }

mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"
BACKUP="$ENV_FILE.bak.$(date +%Y%m%d%H%M%S)"
cp "$ENV_FILE" "$BACKUP"
chmod 600 "$BACKUP"

for pair in JWT_SECRET:jwt_secret SUPERADMIN_JWT_SECRET:superadmin_jwt_secret CRYPTO_SECRET:crypto_secret ENGINE_API_KEY:engine_api_key ENGINE_CERT_PASSWORD:engine_cert_password DB_PASSWORD:db_password DB_APP_PASSWORD:db_app_password PGBACKREST_CIPHER_PASS:pgbackrest_cipher_pass; do
    var="${pair%%:*}"
    file="${pair##*:}"
    value="$(grep -E "^${var}=" "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r')"
    # Como Docker Compose, un valor entre comillas ("…" o '…') se guarda sin ellas: si se copiaran, el secreto
    # cambiaría y, con CRYPTO_SECRET, las contraseñas de los .p12 ya cifradas quedarían ilegibles
    case "$value" in
        \"*\") value="${value#\"}"; value="${value%\"}" ;;
        \'*\') value="${value#\'}"; value="${value%\'}" ;;
    esac

    if [ -n "$value" ]; then
        printf '%s' "$value" > "$SECRETS_DIR/$file"
        sed -i.tmp "s|^${var}=.*|# ${var}: movido a ${SECRETS_DIR}/${file}|" "$ENV_FILE"
        rm -f "$ENV_FILE.tmp"
        echo "✓ $var → $SECRETS_DIR/$file"
    elif [ -s "$SECRETS_DIR/$file" ] || { [ "$var" = ENGINE_CERT_PASSWORD ] && [ -f "$SECRETS_DIR/$file" ]; }; then
        echo "= $var: ya existe $SECRETS_DIR/$file (sin cambios)"
    elif [ "$var" = ENGINE_API_KEY ] || [ "$var" = DB_PASSWORD ] || [ "$var" = DB_APP_PASSWORD ] || [ "$var" = PGBACKREST_CIPHER_PASS ]; then
        openssl rand -hex 32 | tr -d '\n' > "$SECRETS_DIR/$file"
        echo "+ $var: generada (no existía)"
    elif [ "$var" = ENGINE_CERT_PASSWORD ]; then
        : > "$SECRETS_DIR/$file"
        echo "+ $var: archivo vacío (sin certificado de clínica)"
    else
        echo "✗ Falta $var en $ENV_FILE y no existe $SECRETS_DIR/$file. Abortando (restaura $BACKUP si hace falta)."
        exit 1
    fi
    secure_secret "$SECRETS_DIR/$file"
done

ensure_agent_ca "$SECRETS_DIR"
# T-09.1: docker-compose.yml monta first_run_token; en una instalación con SuperAdmin el token no sirve para nada
ensure_first_run_token "$SECRETS_DIR"
# ADR-0016: clave de la cola de firmas sin conexión (anteriores a PD-07)
ensure_offline_queue_key "$SECRETS_DIR"
# T-06.1: el certificado TLS pasa del bind mount (SSL_CERTS_PATH/cert.pem y key.pem) a los secrets tls_cert y tls_key.
# Si no hay ninguno, se avisa sin abortar: docker compose no arrancará hasta colocarlo (ver la guía de IT).
SSL_CERTS_DIR="$(grep -E '^SSL_CERTS_PATH=' "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r"')"
ensure_tls_cert "$SECRETS_DIR" "${SSL_CERTS_DIR:-./volumes/certs}" false || echo "⚠️  Sin certificado TLS: coloque tls_cert y tls_key en $SECRETS_DIR antes de docker compose up."

grep -q '^SECRETS_DIR=' "$ENV_FILE" || printf '\nSECRETS_DIR=%s\n' "$SECRETS_DIR" >> "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo
echo "Hecho. Copia del .env original: $BACKUP (contiene los secretos en claro: bórrala cuando compruebes que todo funciona)."
echo "Reinicia con: docker compose up -d --build"

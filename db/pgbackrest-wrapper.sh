#!/bin/sh
# Lanza pgBackRest con la contraseña del repositorio leída del Docker secret (PD-02, T-02.5b). La variable solo
# existe en este proceso: no aparece en `docker inspect` ni en la configuración.
set -eu
SECRET="${PGBACKREST_CIPHER_PASS_FILE:-/run/secrets/pgbackrest_cipher_pass}"
if [ -z "${PGBACKREST_REPO1_CIPHER_PASS:-}" ]; then
    [ -s "$SECRET" ] || { echo "pgbackrest: falta el secreto $SECRET (contraseña del repositorio de WAL)" >&2; exit 1; }
    PGBACKREST_REPO1_CIPHER_PASS="$(cat "$SECRET")"
    export PGBACKREST_REPO1_CIPHER_PASS
fi
exec /usr/bin/pgbackrest "$@"

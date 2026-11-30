#!/bin/bash
# Token de un solo uso de la configuración inicial /setup (T-09.1).
#
# - Lo cargan setup-install.sh y migrate-secrets.sh (función ensure_first_run_token): crea $SECRETS_DIR/first_run_token
#   si no existe. Se monta en el backend como Docker secret (FIRST_RUN_TOKEN_FILE).
# - Uso directo: ./scripts/first-run-token.sh --renew   (SECRETS_DIR=./secrets por defecto)
#   Genera un token nuevo, válido 1 hora, si el anterior caducó antes de hacer la configuración inicial.
#   Escribe sobre el mismo archivo (mismo inodo) para que el contenedor lo vea sin reiniciar.
#
# El token nunca se escribe en la salida: se lee del archivo (p. ej. `sudo cat secrets/first_run_token`).
# En cuanto existe un SuperAdmin, /setup responde 404 aunque el token siga en disco: el archivo debe seguir existiendo
# porque docker-compose.yml lo monta.

# shellcheck source=scripts/secret-perms.sh
. "$(dirname "${BASH_SOURCE[0]}")/secret-perms.sh"

write_first_run_token() {
    local dir="$1"
    # printf > archivo trunca y reescribe el mismo inodo (el bind mount del secreto sigue apuntando a él)
    (umask 077; openssl rand -hex 32 | tr -d '\n' > "$dir/first_run_token")
    secure_secret "$dir/first_run_token"
}

ensure_first_run_token() {
    local dir="$1"
    if [ -s "$dir/first_run_token" ]; then
        echo "ℹ️  $dir/first_run_token ya existe: se conserva."
        secure_secret "$dir/first_run_token"
    else
        write_first_run_token "$dir"
        echo "🔑 Token de configuración inicial creado en $dir/first_run_token (válido 1 hora para /setup)."
    fi
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    set -e
    SECRETS_DIR="${SECRETS_DIR:-./secrets}"
    case "${1:-}" in
        --renew)
            [ -d "$SECRETS_DIR" ] || { echo "No existe $SECRETS_DIR"; exit 1; }
            write_first_run_token "$SECRETS_DIR"
            echo "Token nuevo en $SECRETS_DIR/first_run_token, válido 1 hora. Ábralo con: sudo cat $SECRETS_DIR/first_run_token"
            echo "y úselo en https://<servidor>/setup. Si ya existe un SuperAdmin, /setup no está disponible."
            ;;
        *)
            echo "Uso: $0 --renew"
            exit 2
            ;;
    esac
fi

#!/bin/bash
# Clave de la cola de firmas sin conexión (ADR-0016, PD-07). La cargan setup-install.sh y migrate-secrets.sh.
#
# ensure_offline_queue_key <secrets_dir>: crea $SECRETS_DIR/offline_queue_key (RSA-4096, PEM, 0600, solo el backend) si
# no existe. NUNCA se regenera: las firmas que las tablets guardaron sin conexión van selladas con su clave pública y,
# con otra clave, ya no se podrían recibir. Va en la copia de claves (scripts/backup.sh --keys) con el resto de secretos.

# shellcheck source=scripts/secret-perms.sh
. "$(dirname "${BASH_SOURCE[0]}")/secret-perms.sh"

ensure_offline_queue_key() {
    local dir="$1"
    if [ -s "$dir/offline_queue_key" ]; then
        echo "ℹ️  $dir/offline_queue_key ya existe: se conserva."
    else
        (umask 077; openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out "$dir/offline_queue_key" 2>/dev/null) || {
            echo "❌ No se pudo generar la clave de la cola sin conexión (openssl genpkey)."
            return 1
        }
        echo "🔐 Clave de la cola de firmas sin conexión creada en $dir/offline_queue_key (ADR-0016)."
    fi
    secure_secret "$dir/offline_queue_key"
}

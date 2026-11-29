#!/bin/bash
# Restauración de una copia de backup.sh (plan de evolución, tarea F1).
#
# Uso (desde la carpeta de la instalación):
#   BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore.sh <copia.tar.gz.enc> --drill
#       Ensayo: descifra y comprueba las huellas; si es de datos, la restaura en un PostgreSQL temporal y la verifica
#       (restore-test.sh: recuentos, cadena de auditoría y un PDF firmado). NO toca nada.
#       Hágalo cada trimestre y guarde la salida como evidencia del ensayo.
#   BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore.sh <copia.tar.gz.enc> --yes
#       Restauración real. Datos: la verifica igual que el ensayo; para el backend, aparta los PDF (*.pre-restore-FECHA)
#       y la BD actual (renombrada a clinicsign_pre_restore_FECHA, no se borra), restaura y ejecuta db-migrate. Claves: aparta y sustituye secretos, claves biométricas públicas,
#       certificado del motor, licencia y .env; después hay que reiniciar todo (docker compose up -d).
#
# Nada se borra: lo que había queda apartado junto al original hasta que IT compruebe la restauración.
set -euo pipefail
umask 077

die() { echo "[restore] ERROR: $*" >&2; exit 1; }
log() { echo "[restore] $(date '+%Y-%m-%d %H:%M:%S') $*"; }

ARCHIVE="${1:-}"; ACTION="${2:-}"
[ -n "$ARCHIVE" ] && [ -f "$ARCHIVE" ] || die "indique la copia (.tar.gz.enc)"
[ "$ACTION" = "--drill" ] || [ "$ACTION" = "--yes" ] || die "indique --drill (ensayo, no modifica nada) o --yes (restaurar)"
[ -f docker-compose.yml ] || die "ejecútelo desde la carpeta de la instalación (donde está docker-compose.yml)"
[ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ] || die "defina BACKUP_PASSPHRASE_FILE"

env_value() { [ -f .env ] && grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '"' || true; }
UPLOADS="$(env_value UPLOADS_VOLUME_PATH)"; UPLOADS="${UPLOADS:-./volumes/uploads}"
KEYS_DIR="$(env_value KEYS_VOLUME_PATH)";   KEYS_DIR="${KEYS_DIR:-./volumes/keys}"
CERT_DIR="$(env_value ENGINE_CERT_DIR)";    CERT_DIR="${CERT_DIR:-./volumes/engine-cert}"
SECRETS="$(env_value SECRETS_DIR)";         SECRETS="${SECRETS:-./secrets}"

# 1. Huella del archivo cifrado (detecta copias dañadas en el traslado)
if [ -f "$ARCHIVE.sha256" ]; then
    ( cd "$(dirname "$ARCHIVE")" && sha256sum -c --quiet "$(basename "$ARCHIVE").sha256" ) || die "la huella del archivo cifrado no coincide"
    log "Huella del archivo cifrado: correcta"
else
    log "AVISO: no hay $ARCHIVE.sha256; se omite la comprobación del archivo cifrado"
fi

# 2. Descifrar y extraer en una carpeta temporal
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$BACKUP_PASSPHRASE_FILE" -in "$ARCHIVE" \
  | tar -C "$WORK" -xzf - || die "no se pudo descifrar (¿contraseña correcta?) o el archivo está dañado"
NAME="$(ls "$WORK")"
SRC="$WORK/$NAME"
[ -f "$SRC/MANIFEST.sha256" ] || die "la copia no tiene MANIFEST.sha256"

# 3. Huella de cada archivo
( cd "$SRC" && sha256sum -c --quiet MANIFEST.sha256 ) || die "algún archivo no coincide con el manifiesto"
log "Manifiesto: $(wc -l < "$SRC/MANIFEST.sha256") archivos con la huella correcta"

case "$NAME" in
  clinicsign-datos-*)  KIND="data" ;;
  clinicsign-claves-*) KIND="keys" ;;
  *) die "copia de tipo desconocido: $NAME" ;;
esac

if [ "$KIND" = "data" ]; then
    [ -s "$SRC/db/clinicsign.dump" ] || die "la copia no contiene el volcado de PostgreSQL: es anterior a PD-02 (SQLite). Restáurela con esa versión y migre los datos (T-02.4, guía de IT)"
    log "Verificando la copia en un PostgreSQL temporal (restore-test.sh)…"
    "$(dirname "$0")/restore-test.sh" "$ARCHIVE" || die "la verificación de la copia ha fallado: no se restaura nada"
fi

if [ "$ACTION" = "--drill" ]; then
    log "ENSAYO CORRECTO ($NAME). No se ha modificado nada."
    exit 0
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
set_aside() { [ -e "$1" ] && mv "$1" "$1.pre-restore-$STAMP" && log "Apartado: $1.pre-restore-$STAMP"; return 0; }

if [ "$KIND" = "data" ]; then
    # shellcheck source=scripts/pg-common.sh
    . "$(dirname "$0")/pg-common.sh"
    DB="${DB_CONTAINER:-clinicsign-db}"
    OLD_DB="${PG_DB}_pre_restore_$(date +%Y%m%d%H%M%S)"
    log "Parando el backend…"
    docker compose stop backend
    set_aside "$UPLOADS"
    cp -a "$SRC/uploads" "$UPLOADS"
    chown -R 1000:1000 "$UPLOADS" 2>/dev/null || log "AVISO: chown 1000:1000 falló (ejecute como root)"
    # La BD actual se aparta con otro nombre (no se borra) y se crea una vacía para el volcado
    pg_psql "$DB" postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$PG_DB' AND pid <> pg_backend_pid()" >/dev/null
    pg_psql "$DB" postgres -c "ALTER DATABASE \"$PG_DB\" RENAME TO \"$OLD_DB\""
    log "Apartada la BD actual: $OLD_DB"
    pg_psql "$DB" postgres -c "CREATE DATABASE \"$PG_DB\""
    docker exec -i "$DB" psql -X -q -U "$PG_USER" -d postgres < "$SRC/db/roles.sql" >/dev/null 2>&1 || true   # «ya existe» es esperable
    docker exec -i "$DB" pg_restore -U "$PG_USER" -d "$PG_DB" --exit-on-error < "$SRC/db/clinicsign.dump" || die "pg_restore falló: la BD anterior sigue en $OLD_DB"
    log "Aplicando migraciones pendientes y la contraseña del rol de la aplicación (db-migrate)…"
    docker compose run --rm db-migrate
    docker compose up -d backend
    log "RESTAURACIÓN DE DATOS TERMINADA. Compruebe /api/health, la auditoría (verificar integridad) y algún PDF firmado."
else
    [ -d "$SRC/secrets" ] && { set_aside "$SECRETS"; cp -a "$SRC/secrets" "$SECRETS"; }
    [ -d "$SRC/keys" ] && { set_aside "$KEYS_DIR"; cp -a "$SRC/keys" "$KEYS_DIR"; chown -R 1000:1000 "$KEYS_DIR" 2>/dev/null || true; }
    [ -d "$SRC/engine-cert" ] && { set_aside "$CERT_DIR"; cp -a "$SRC/engine-cert" "$CERT_DIR"; }
    [ -f "$SRC/license.key" ] && { set_aside license.key; cp -a "$SRC/license.key" license.key; }
    [ -f "$SRC/.env" ] && { set_aside .env; cp -a "$SRC/.env" .env; }
    log "RESTAURACIÓN DE CLAVES TERMINADA. Reinicie todo: docker compose up -d --force-recreate"
fi

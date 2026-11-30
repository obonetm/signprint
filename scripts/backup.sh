#!/bin/bash
# Copia de seguridad cifrada de ClinicSign (plan de evolución, tarea F1).
#
# Uso (desde la carpeta de la instalación, la del docker-compose.yml):
#   BACKUP_DEST=/mnt/nas/clinicsign BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/backup.sh          # datos
#   BACKUP_DEST=/mnt/usb/clinicsign-claves BACKUP_PASSPHRASE_FILE=/root/clinicsign-claves.pass ./scripts/backup.sh --keys  # claves
#
# Modo datos (por defecto): base de datos + PDF (uploads). La BD (PostgreSQL, PD-02) se vuelca en caliente y de forma
#   coherente con `pg_dump` (formato custom) dentro del contenedor de la BD, junto con los roles (`pg_dumpall
#   --roles-only`, sin contraseñas) y el recuento de filas por tabla, que comprueban restore.sh y restore-test.sh.
#   Además hace la copia física de pgBackRest (T-02.5b), base de la recuperación a un instante con el WAL archivado:
#   completa el día PGBACKREST_FULL_DAY y diferencial el resto. Queda en el repositorio de pgBackRest
#   (PGBACKREST_REPO_PATH, cifrado), no en BACKUP_DEST; pgBackRest borra las antiguas según su retención.
# Modo --keys: secretos (./secrets), claves biométricas PÚBLICAS (volumen keys; la privada nunca se copia: T-01.1), certificado del motor,
#   licencia y .env. Va SEPARADO de los datos, a otro destino y con otra contraseña: quien tenga una copia
#   de los datos no debe tener también con qué descifrar la biometría ni falsificar sesiones.
#
# Cada copia es un .tar.gz cifrado con AES-256 (openssl, PBKDF2 de 600 000 iteraciones) más un .sha256.
# Dentro va un MANIFEST.sha256 con la huella de cada archivo, que comprueba restore.sh.
#
# Variables:
#   BACKUP_DEST             carpeta de destino (obligatoria; un NAS o disco distinto del servidor)
#   BACKUP_PASSPHRASE_FILE  archivo con la contraseña de cifrado (obligatoria; permisos 600, fuera de BACKUP_DEST)
#   BACKUP_RETENTION_DAYS   días que se conservan las copias en BACKUP_DEST (por defecto 30; 0 = no borrar)
#   DB_CONTAINER            contenedor de PostgreSQL (por defecto clinicsign-db)
#   PGBACKREST_FULL_DAY     día de la semana de la copia física completa (1 = lunes … 7 = domingo; por defecto 7)
#   La ubicación de los volúmenes se lee del .env (UPLOADS_VOLUME_PATH, KEYS_VOLUME_PATH,
#   ENGINE_CERT_DIR, SECRETS_DIR) con los mismos valores por defecto que docker-compose.yml.
#
# Programación diaria (cron de root, 02:30):
#   30 2 * * * cd /opt/clinicsign && BACKUP_DEST=/mnt/nas/clinicsign BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/backup.sh >> /var/log/clinicsign-backup.log 2>&1
set -euo pipefail
umask 077

MODE="data"
[ "${1:-}" = "--keys" ] && MODE="keys"

die() { echo "[backup] ERROR: $*" >&2; exit 1; }
log() { echo "[backup] $(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ -f docker-compose.yml ] || die "ejecútelo desde la carpeta de la instalación (donde está docker-compose.yml)"
[ -n "${BACKUP_DEST:-}" ] || die "defina BACKUP_DEST (carpeta de destino)"
[ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ] || die "defina BACKUP_PASSPHRASE_FILE (archivo con la contraseña, no vacío)"
command -v openssl >/dev/null || die "falta openssl"
# shellcheck source=scripts/pg-common.sh
. "$(dirname "$0")/pg-common.sh"

# Valores del .env (solo las rutas; nunca se ejecuta el archivo)
env_value() { [ -f .env ] && grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '"' || true; }
UPLOADS="$(env_value UPLOADS_VOLUME_PATH)"; UPLOADS="${UPLOADS:-./volumes/uploads}"
KEYS_DIR="$(env_value KEYS_VOLUME_PATH)";   KEYS_DIR="${KEYS_DIR:-./volumes/keys}"
CERT_DIR="$(env_value ENGINE_CERT_DIR)";    CERT_DIR="${CERT_DIR:-./volumes/engine-cert}"
SECRETS="$(env_value SECRETS_DIR)";         SECRETS="${SECRETS:-./secrets}"
DB="${DB_CONTAINER:-clinicsign-db}"
RETENTION="${BACKUP_RETENTION_DAYS:-30}"

mkdir -p "$BACKUP_DEST"
STAMP="$(date +%Y%m%d-%H%M%S)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ "$MODE" = "data" ]; then
    NAME="clinicsign-datos-$STAMP"
    mkdir -p "$WORK/$NAME/db"

    # Volcado coherente con el servicio en marcha: pg_dump trabaja sobre una instantánea transaccional
    log "Volcando la base de datos (pg_dump, en caliente)…"
    docker exec "$DB" pg_dump -U "$PG_USER" -d "$PG_DB" --format=custom > "$WORK/$NAME/db/clinicsign.dump" \
        || die "no se pudo volcar la base de datos (¿está en marcha $DB?)"
    [ -s "$WORK/$NAME/db/clinicsign.dump" ] || die "el volcado de la BD está vacío"
    # Roles (app_user, app_superadmin, clinicsign_app…) sin contraseñas: las políticas de RLS y los permisos los nombran
    docker exec "$DB" pg_dumpall -U "$PG_USER" --roles-only --no-role-passwords > "$WORK/$NAME/db/roles.sql" \
        || die "no se pudieron volcar los roles"
    pg_counts "$DB" "$PG_DB" > "$WORK/$NAME/db/counts.txt" || die "no se pudieron contar las filas"
    log "Base de datos: $(awk -F'|' '{s+=$2} END {print s+0}' "$WORK/$NAME/db/counts.txt") filas en $(wc -l < "$WORK/$NAME/db/counts.txt") tablas"

    # Copia física de pgBackRest (T-02.5b). Va después del volcado: si falla, el volcado ya está hecho
    FULL_DAY="${PGBACKREST_FULL_DAY:-7}"
    case "$FULL_DAY" in [1-7]) ;; *) die "PGBACKREST_FULL_DAY debe ser un día de la semana de 1 a 7" ;; esac
    PITR_TYPE="diff"; [ "$(date +%u)" = "$FULL_DAY" ] && PITR_TYPE="full"
    log "Copia física de pgBackRest ($PITR_TYPE; la primera siempre es completa)…"
    docker exec "$DB" db-healthcheck || die "el repositorio de pgBackRest no está listo (docker logs $DB)"
    docker exec "$DB" pgbackrest --stanza="$PGBR_STANZA" --type="$PITR_TYPE" backup \
        || die "falló la copia de pgBackRest: la recuperación a un instante no tiene copia reciente"
    log "pgBackRest: $(pgbr_summary "$DB")"

    log "Copiando los PDF ($UPLOADS)…"
    [ -d "$UPLOADS" ] || die "no existe $UPLOADS"
    cp -a "$UPLOADS" "$WORK/$NAME/uploads"
else
    NAME="clinicsign-claves-$STAMP"
    mkdir -p "$WORK/$NAME"
    log "Copiando secretos, claves biométricas públicas, certificado del motor, licencia y .env…"
    [ -d "$SECRETS" ] && cp -a "$SECRETS" "$WORK/$NAME/secrets"
    if [ -d "$KEYS_DIR" ]; then
        cp -a "$KEYS_DIR" "$WORK/$NAME/keys"
        # T-01.1: una clave PRIVADA biométrica no debe estar en el servidor ni en sus copias
        if [ -f "$WORK/$NAME/keys/biometric_private.pem" ]; then
            rm -f "$WORK/$NAME/keys/biometric_private.pem"
            log "AVISO: hay una clave privada biométrica en $KEYS_DIR y NO se ha copiado. Solo deben tenerla los custodios: retírela del servidor (docs/CEREMONIA_CLAVES.md)."
        fi
    fi
    [ -d "$CERT_DIR" ] && cp -a "$CERT_DIR" "$WORK/$NAME/engine-cert"
    [ -f license.key ] && cp -a license.key "$WORK/$NAME/"
    [ -f .env ] && cp -a .env "$WORK/$NAME/"
    [ -n "$(ls -A "$WORK/$NAME")" ] || die "no hay nada que copiar"
fi

( cd "$WORK/$NAME" && find . -type f ! -name MANIFEST.sha256 -print0 | sort -z | xargs -0 sha256sum > MANIFEST.sha256 )
FILES="$(wc -l < "$WORK/$NAME/MANIFEST.sha256")"

OUT="$BACKUP_DEST/$NAME.tar.gz.enc"
log "Cifrando ($FILES archivos) en $OUT…"
tar -C "$WORK" -czf - "$NAME" \
  | openssl enc -aes-256-cbc -salt -pbkdf2 -iter 600000 -pass "file:$BACKUP_PASSPHRASE_FILE" -out "$OUT.part"
mv "$OUT.part" "$OUT"
( cd "$BACKUP_DEST" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256" )

if [ "$RETENTION" -gt 0 ] 2>/dev/null; then
    PREFIX="clinicsign-datos-"; [ "$MODE" = "keys" ] && PREFIX="clinicsign-claves-"
    find "$BACKUP_DEST" -maxdepth 1 -type f -name "${PREFIX}*.tar.gz.enc*" -mtime +"$RETENTION" -print -delete | sed 's/^/[backup] borrada por antigüedad: /'
fi

log "Copia terminada: $OUT ($(du -h "$OUT" | cut -f1), $FILES archivos)"

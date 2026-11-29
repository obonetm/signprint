#!/bin/bash
# Restauración de una copia de backup.sh (plan de evolución, tarea F1).
#
# Uso (desde la carpeta de la instalación):
#   BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore.sh <copia.tar.gz.enc> --drill
#       Ensayo: descifra, comprueba las huellas y la integridad de la BD y cuenta los PDF. NO toca nada.
#       Hágalo cada trimestre y guarde la salida como evidencia del ensayo.
#   BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore.sh <copia.tar.gz.enc> --yes
#       Restauración real. Datos: para el backend, aparta la BD y los PDF actuales (*.pre-restore-FECHA),
#       pone los de la copia y vuelve a arrancar. Claves: aparta y sustituye secretos, claves biométricas públicas,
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
DB_DIR="$(env_value DB_VOLUME_PATH)";       DB_DIR="${DB_DIR:-./volumes/db}"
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
    [ -f "$SRC/db/dev.db" ] || die "la copia no contiene la base de datos"
    # El motor no corre como root: necesita poder leer la copia temporal (solo lectura)
    chmod 755 "$SRC/db"; chmod 644 "$SRC/db/dev.db"
    # 4. Integridad de la BD con el intérprete del motor (Python trae sqlite3; el host no tiene por qué)
    RESULT="$(docker compose run --rm --no-deps -T -v "$SRC/db:/restore:ro" --entrypoint python python-engine -c "
import sqlite3
c = sqlite3.connect('file:/restore/dev.db?mode=ro', uri=True)
ok = c.execute('pragma integrity_check').fetchone()[0]
docs = c.execute('select count(*) from Document').fetchone()[0]
signed = c.execute(\"select count(*) from Document where status = 'COMPLETED'\").fetchone()[0]
print(ok, docs, signed)
")" || die "no se pudo comprobar la BD (¿está construida la imagen del motor?)"
    read -r INTEGRITY DOCS SIGNED <<< "$(echo "$RESULT" | tail -1)"
    [ "$INTEGRITY" = "ok" ] || die "integridad de la BD: $RESULT"
    PDFS="$(find "$SRC/uploads" -type f -name '*.pdf' 2>/dev/null | wc -l)"
    log "BD íntegra: $DOCS documentos ($SIGNED firmados); $PDFS PDF en la copia"
fi

if [ "$ACTION" = "--drill" ]; then
    log "ENSAYO CORRECTO ($NAME). No se ha modificado nada."
    exit 0
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
set_aside() { [ -e "$1" ] && mv "$1" "$1.pre-restore-$STAMP" && log "Apartado: $1.pre-restore-$STAMP"; return 0; }

if [ "$KIND" = "data" ]; then
    log "Parando el backend…"
    docker compose stop backend
    set_aside "$DB_DIR"; set_aside "$UPLOADS"
    mkdir -p "$DB_DIR"
    cp -a "$SRC/db/dev.db" "$DB_DIR/dev.db"
    cp -a "$SRC/uploads" "$UPLOADS"
    chown -R 1000:1000 "$DB_DIR" "$UPLOADS" 2>/dev/null || log "AVISO: chown 1000:1000 falló (ejecute como root)"
    log "Arrancando el backend (aplica migraciones pendientes si la copia es de una versión anterior)…"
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

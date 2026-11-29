#!/bin/bash
# Prueba de restauración de una copia de datos de backup.sh en un PostgreSQL TEMPORAL (PD-02, T-02.5). No toca la
# instalación: ni la BD en marcha ni los volúmenes.
#
# Uso (desde la carpeta de la instalación, con las imágenes construidas):
#   BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore-test.sh <clinicsign-datos-*.tar.gz.enc>
#
# Comprueba, y termina con error si algo falla:
#   1. la huella del archivo cifrado y la de cada archivo (MANIFEST.sha256);
#   2. que el volcado se restaura sin errores en un contenedor postgres:16-alpine sin red;
#   3. que el recuento de filas de cada tabla coincide con el que se anotó al hacer la copia;
#   4. la cadena de auditoría de cada departamento, con el código del propio backend (verifyAuditChain);
#   5. que un PDF firmado al azar coincide con la huella SHA-256 que guarda la BD.
# Programación semanal recomendada (cron de root, lunes 05:00), sobre la copia más reciente:
#   0 5 * * 1 cd /opt/clinicsign && BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore-test.sh "$(ls -t /mnt/nas/clinicsign/clinicsign-datos-*.tar.gz.enc | head -1)" >> /var/log/clinicsign-restore-test.log 2>&1
set -euo pipefail
umask 077

die() { echo "[restore-test] ERROR: $*" >&2; exit 1; }
log() { echo "[restore-test] $(date '+%Y-%m-%d %H:%M:%S') $*"; }

ARCHIVE="${1:-}"
[ -n "$ARCHIVE" ] && [ -f "$ARCHIVE" ] || die "indique la copia de datos (.tar.gz.enc)"
[ -f docker-compose.yml ] || die "ejecútelo desde la carpeta de la instalación (donde está docker-compose.yml)"
[ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ] || die "defina BACKUP_PASSPHRASE_FILE"
command -v openssl >/dev/null || die "falta openssl"
# shellcheck source=scripts/pg-common.sh
. "$(dirname "$0")/pg-common.sh"

# Imagen con el código del backend: la del servicio backend o la de db-migrate (se construyen del mismo Dockerfile)
if [ -z "${BACKEND_IMAGE:-}" ]; then
    for img in $(docker compose config --images 2>/dev/null | grep -E 'backend|db-migrate'); do
        docker image inspect "$img" >/dev/null 2>&1 && { BACKEND_IMAGE="$img"; break; }
    done
fi
[ -n "${BACKEND_IMAGE:-}" ] || die "no está construida la imagen del backend (docker compose build backend)"

TMP="clinicsign-restore-test-$$"
WORK="$(mktemp -d)"
cleanup() { docker rm -f "$TMP" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

# 1. Huellas
if [ -f "$ARCHIVE.sha256" ]; then
    ( cd "$(dirname "$ARCHIVE")" && sha256sum -c --quiet "$(basename "$ARCHIVE").sha256" ) || die "la huella del archivo cifrado no coincide"
fi
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$BACKUP_PASSPHRASE_FILE" -in "$ARCHIVE" \
  | tar -C "$WORK" -xzf - || die "no se pudo descifrar (¿contraseña correcta?) o el archivo está dañado"
NAME="$(ls "$WORK")"
SRC="$WORK/$NAME"
case "$NAME" in clinicsign-datos-*) ;; *) die "no es una copia de datos: $NAME" ;; esac
( cd "$SRC" && sha256sum -c --quiet MANIFEST.sha256 ) || die "algún archivo no coincide con el manifiesto"
[ -s "$SRC/db/clinicsign.dump" ] || die "la copia no contiene el volcado de PostgreSQL (¿es anterior a PD-02?)"
log "Huellas correctas ($(wc -l < "$SRC/MANIFEST.sha256") archivos)"

# 2. PostgreSQL temporal, sin red; contraseña de un solo uso (solo existe mientras dura la prueba)
PW="$(openssl rand -hex 16)"
docker run -d --name "$TMP" --network none -e POSTGRES_USER="$PG_USER" -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB="$PG_DB" \
    postgres:16-alpine >/dev/null || die "no se pudo arrancar el PostgreSQL temporal"
# La imagen arranca un servidor provisional para inicializar la BD: se espera al definitivo
for _ in $(seq 1 60); do docker logs "$TMP" 2>&1 | grep -q 'PostgreSQL init process complete' && break; sleep 1; done
pg_wait "$TMP" || die "el PostgreSQL temporal no arranca"

docker exec -i "$TMP" psql -X -q -U "$PG_USER" -d postgres < "$SRC/db/roles.sql" >/dev/null 2>&1 || true   # «ya existe» es esperable
[ "$(pg_psql "$TMP" postgres -tA -c "SELECT count(*) FROM pg_roles WHERE rolname IN ('app_user','app_superadmin','clinicsign_app')")" = "3" ] \
    || die "faltan los roles de la aplicación en la copia (roles.sql)"
docker exec -i "$TMP" pg_restore -U "$PG_USER" -d "$PG_DB" --exit-on-error < "$SRC/db/clinicsign.dump" \
    || die "el volcado no se restaura sin errores"
log "Volcado restaurado en un PostgreSQL temporal"

# 3. Recuentos
if ! diff <(pg_counts "$TMP" "$PG_DB") "$SRC/db/counts.txt" > "$WORK/counts.diff"; then
    cat "$WORK/counts.diff" >&2
    die "los recuentos no coinciden con los de la copia"
fi
log "Recuentos: $(awk -F'|' '{s+=$2} END {print s+0}' "$SRC/db/counts.txt") filas en $(wc -l < "$SRC/db/counts.txt") tablas, iguales a los de la copia"

# 4. Cadena de auditoría de cada departamento, con el código del backend (comparte la red del contenedor temporal).
#    Los secretos son de usar y tirar: solo los pide la carga de la configuración, aquí no se firma ni se cifra nada.
CHAIN_JS="
const { runAsSystem } = require('./dist/lib/tenant-context');
const prisma = require('./dist/lib/prisma').default;
const { verifyAuditChain } = require('./dist/services/audit.service');
(async () => {
  const tenants = await runAsSystem('prueba de restauración', () => prisma.tenant.findMany({ select: { id: true } }));
  let broken = 0;
  for (const t of tenants) {
    const r = await verifyAuditChain(t.id);
    console.log((r.ok ? 'OK ' : 'ROTA ') + t.id + ' ' + r.checked + (r.ok ? '' : ' ' + r.firstBroken.reason));
    if (!r.ok) broken++;
  }
  await prisma.\$disconnect();
  process.exit(broken ? 1 : 0);
})().catch(e => { console.error(e.message); process.exit(2); });"
CHAIN="$(docker run --rm --network "container:$TMP" --entrypoint node \
    -e DATABASE_URL="postgresql://$PG_USER:$PW@127.0.0.1:5432/$PG_DB" -e LOG_LEVEL=silent \
    -e JWT_SECRET="$(openssl rand -hex 32)" -e SUPERADMIN_JWT_SECRET="$(openssl rand -hex 32)" -e CRYPTO_SECRET="$(openssl rand -hex 32)" \
    "$BACKEND_IMAGE" -e "$CHAIN_JS")" || { echo "$CHAIN" >&2; die "la cadena de auditoría no está íntegra"; }
log "Cadena de auditoría íntegra en $(echo "$CHAIN" | grep -c '^OK ') departamentos ($(echo "$CHAIN" | awk '{s+=$3} END {print s+0}') registros)"

# 5. Un PDF firmado al azar frente a su huella en la BD
PDF="$(pg_psql "$TMP" "$PG_DB" -tA -F '|' -c "SELECT \"signedPdfPath\", \"signedPdfSha256\" FROM \"Document\" WHERE status = 'COMPLETED' AND \"signedPdfPath\" IS NOT NULL AND \"signedPdfSha256\" IS NOT NULL ORDER BY random() LIMIT 1")"
if [ -z "$PDF" ]; then
    log "Sin documentos firmados con huella: se omite la comprobación de PDF"
else
    REL="${PDF%%|*}"; WANT="${PDF##*|}"
    case "$REL" in /*|*..*) die "ruta de PDF no válida en la BD: $REL" ;; esac
    [ -f "$SRC/uploads/$REL" ] || die "falta en la copia el PDF firmado de un documento ($REL)"
    GOT="$(sha256sum "$SRC/uploads/$REL" | cut -d' ' -f1)"
    [ "$GOT" = "$WANT" ] || die "el PDF firmado $REL no coincide con su huella en la BD"
    log "PDF firmado al azar: huella correcta"
fi

log "PRUEBA DE RESTAURACIÓN CORRECTA ($NAME). No se ha modificado la instalación."

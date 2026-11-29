#!/bin/bash
# Pruebas de restauración en un PostgreSQL TEMPORAL y sin red (PD-02, T-02.5 y T-02.5b). No tocan los datos de la
# instalación ni sus volúmenes.
#
# Uso (desde la carpeta de la instalación, con las imágenes construidas):
#   BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore-test.sh <clinicsign-datos-*.tar.gz.enc>
#   ./scripts/restore-test.sh --pitr          # recuperación a un instante con pgBackRest (necesita clinicsign-db en marcha)
#
# Modo copia (volcado de backup.sh). Comprueba, y termina con error si algo falla:
#   1. la huella del archivo cifrado y la de cada archivo (MANIFEST.sha256);
#   2. que el volcado se restaura sin errores en un contenedor postgres:16-alpine sin red;
#   3. que el recuento de filas de cada tabla coincide con el que se anotó al hacer la copia;
#   4. la cadena de auditoría de cada departamento, con el código del propio backend (verifyAuditChain);
#   5. que un PDF firmado al azar coincide con la huella SHA-256 que guarda la BD.
#
# Modo --pitr (archivado continuo de WAL con pgBackRest, T-02.5b). Comprueba:
#   1. la integridad del repositorio (`pgbackrest verify`) y que hay al menos una copia física;
#   2. crea un punto de restauración con nombre en la BD en marcha (solo escribe un registro en el WAL, ningún dato)
#      y espera a que su segmento de WAL esté archivado (`pgbackrest check`);
#   3. restaura la última copia física más el WAL hasta ese punto en un contenedor temporal sin red, con el
#      repositorio montado en solo lectura, y lo promueve;
#   4. que la recuperación se detuvo exactamente en ese punto: ni antes (falta WAL) ni después (el LSN de un segundo
#      punto creado justo detrás no se ha aplicado);
#   5. que está el último registro de auditoría confirmado antes del punto y la cadena de auditoría de cada departamento.
#
# Programación semanal recomendada (cron de root, lunes 05:00), sobre la copia más reciente, y a continuación la de PITR:
#   0 5 * * 1 cd /opt/clinicsign && BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore-test.sh "$(ls -t /mnt/nas/clinicsign/clinicsign-datos-*.tar.gz.enc | head -1)" >> /var/log/clinicsign-restore-test.log 2>&1 && ./scripts/restore-test.sh --pitr >> /var/log/clinicsign-restore-test.log 2>&1
set -euo pipefail
umask 077

die() { echo "[restore-test] ERROR: $*" >&2; exit 1; }
log() { echo "[restore-test] $(date '+%Y-%m-%d %H:%M:%S') $*"; }

MODE="dump"
if [ "${1:-}" = "--pitr" ]; then MODE="pitr"; shift; fi
ARCHIVE="${1:-}"
[ -f docker-compose.yml ] || die "ejecútelo desde la carpeta de la instalación (donde está docker-compose.yml)"
if [ "$MODE" = "dump" ]; then
    [ -n "$ARCHIVE" ] && [ -f "$ARCHIVE" ] || die "indique la copia de datos (.tar.gz.enc) o --pitr"
    [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ] || die "defina BACKUP_PASSPHRASE_FILE"
fi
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
# -v: también el volumen anónimo de datos que crea la imagen de postgres
cleanup() { docker rm -f -v "$TMP" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

# Cadena de auditoría de cada departamento, con el código del backend (comparte la red del contenedor temporal $1,
# donde PostgreSQL acepta a $PG_USER con la contraseña de un solo uso $2). Los secretos son de usar y tirar: solo los
# pide la carga de la configuración, aquí no se firma ni se cifra nada.
check_audit_chain() {
    local c="$1" pw="$2" chain js
    js="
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
    chain="$(docker run --rm --network "container:$c" --entrypoint node \
        -e DATABASE_URL="postgresql://$PG_USER:$pw@127.0.0.1:5432/$PG_DB" -e LOG_LEVEL=silent \
        -e JWT_SECRET="$(openssl rand -hex 32)" -e SUPERADMIN_JWT_SECRET="$(openssl rand -hex 32)" -e CRYPTO_SECRET="$(openssl rand -hex 32)" \
        "$BACKEND_IMAGE" -e "$js")" || { echo "$chain" >&2; die "la cadena de auditoría no está íntegra"; }
    log "Cadena de auditoría íntegra en $(echo "$chain" | grep -c '^OK ') departamentos ($(echo "$chain" | awk '{s+=$3} END {print s+0}') registros)"
}

# ── Modo --pitr: recuperación a un instante con pgBackRest (T-02.5b) ──────────────────────────────────────────────
if [ "$MODE" = "pitr" ]; then
    DB="${DB_CONTAINER:-clinicsign-db}"
    [ "$(docker inspect -f '{{.State.Running}}' "$DB" 2>/dev/null)" = "true" ] || die "el contenedor $DB no está en marcha"
    # Misma imagen, repositorio y contraseña que el contenedor en marcha (rutas del host, tal como las montó compose)
    mount_src() { docker inspect -f "{{range .Mounts}}{{if eq .Destination \"$2\"}}{{.Source}}{{end}}{{end}}" "$1"; }
    DB_IMAGE="$(docker inspect -f '{{.Image}}' "$DB")"
    REPO="$(mount_src "$DB" /var/lib/pgbackrest)"
    PASSFILE="$(mount_src "$DB" /run/secrets/pgbackrest_cipher_pass)"
    [ -n "$REPO" ] && [ -n "$PASSFILE" ] || die "$DB no tiene el repositorio de pgBackRest (¿imagen anterior a T-02.5b? docker compose up -d --build db)"

    # 1. Repositorio
    docker exec "$DB" pgbackrest --stanza="$PGBR_STANZA" verify >/dev/null \
        || die "pgbackrest verify: hay copias o segmentos de WAL dañados o que faltan en el repositorio"
    docker exec "$DB" pgbackrest --stanza="$PGBR_STANZA" info | grep -qE '(full|diff|incr) backup:' \
        || die "no hay ninguna copia física de pgBackRest: ejecute antes backup.sh"
    log "Repositorio de pgBackRest íntegro: $(pgbr_summary "$DB")"

    # 2. Punto de restauración (y un segundo justo detrás, que la recuperación NO debe aplicar)
    LAST_AUDIT="$(pg_psql "$DB" "$PG_DB" -tA -c 'SELECT id FROM "AuditLog" ORDER BY "timestamp" DESC, id DESC LIMIT 1')"
    TARGET="restore-test-$(date +%Y%m%d-%H%M%S)-$$"
    LSN_TARGET="$(pg_psql "$DB" postgres -tA -c "SELECT pg_create_restore_point('$TARGET')")"
    LSN_AFTER="$(pg_psql "$DB" postgres -tA -c "SELECT pg_create_restore_point('$TARGET-despues')")"
    # check cambia de segmento de WAL y espera a que se archive: a partir de aquí el punto está en el repositorio
    docker exec "$DB" pgbackrest --stanza="$PGBR_STANZA" check >/dev/null || die "el WAL no se está archivando (pgbackrest check)"
    log "Punto de restauración $TARGET (LSN $LSN_TARGET) archivado"

    # 3. Restauración en un PostgreSQL temporal sin red, con el repositorio en solo lectura. archive_mode=off: el
    #    servidor restaurado no debe archivar nada (y su nueva línea temporal no se mezcla con la de producción)
    docker run -d --name "$TMP" --network none --user 70:70 --read-only --tmpfs /tmp --tmpfs /var/run/postgresql \
        -v "$REPO:/var/lib/pgbackrest:ro" -v "$PASSFILE:/run/secrets/pgbackrest_cipher_pass:ro" \
        --entrypoint sh "$DB_IMAGE" -c \
        'pgbackrest --stanza="$1" --type=name --target="$2" --target-action=promote restore && exec postgres -c archive_mode=off' \
        sh "$PGBR_STANZA" "$TARGET" >/dev/null || die "no se pudo arrancar el contenedor de restauración"
    PROMOTED=""
    for _ in $(seq 1 "${PITR_TIMEOUT:-1800}"); do
        if [ "$(docker inspect -f '{{.State.Running}}' "$TMP")" != "true" ]; then
            docker logs --tail 40 "$TMP" >&2
            die "la restauración de pgBackRest falló"
        fi
        if [ "$(docker exec "$TMP" psql -X -tA -U "$PG_USER" -d postgres -c 'SELECT pg_is_in_recovery()' 2>/dev/null)" = "f" ]; then
            PROMOTED=1; break
        fi
        sleep 1
    done
    [ -n "$PROMOTED" ] || die "la recuperación no terminó en ${PITR_TIMEOUT:-1800} s (PITR_TIMEOUT)"
    log "Copia física y WAL restaurados en un PostgreSQL temporal y promovido"

    # 4. Se detuvo exactamente en el punto
    docker logs "$TMP" 2>&1 | grep -q "recovery stopping at restore point \"$TARGET\"" \
        || { docker logs --tail 40 "$TMP" >&2; die "la recuperación no se detuvo en el punto $TARGET"; }
    [ "$(pg_psql "$TMP" postgres -tA -c "SELECT pg_last_wal_replay_lsn() >= '$LSN_TARGET'::pg_lsn AND pg_last_wal_replay_lsn() < '$LSN_AFTER'::pg_lsn")" = "t" ] \
        || die "el WAL aplicado no termina en el punto $TARGET (LSN $LSN_TARGET)"
    log "Recuperación detenida en el punto pedido: el WAL posterior no se ha aplicado"

    # 5. Datos: último registro de auditoría anterior al punto, recuentos y cadena de auditoría
    if [ -n "$LAST_AUDIT" ]; then
        [[ "$LAST_AUDIT" =~ ^[0-9a-f-]{36}$ ]] || die "id de auditoría inesperado"
        [ "$(pg_psql "$TMP" "$PG_DB" -tA -c "SELECT count(*) FROM \"AuditLog\" WHERE id = '$LAST_AUDIT'")" = "1" ] \
            || die "falta el último registro de auditoría anterior al punto de restauración"
        log "Último registro de auditoría anterior al punto: presente"
    fi
    log "Recuentos: $(pg_counts "$TMP" "$PG_DB" | awk -F'|' '{s+=$2} END {print s+0}') filas en $(echo "$PG_TABLES" | wc -w | tr -d ' ') tablas"
    PW="$(openssl rand -hex 16)"
    pg_psql "$TMP" postgres -c "ALTER ROLE $PG_USER PASSWORD '$PW'" >/dev/null   # solo en la copia temporal
    check_audit_chain "$TMP" "$PW"

    log "PRUEBA DE RECUPERACIÓN A UN INSTANTE CORRECTA ($TARGET). No se ha modificado la instalación."
    exit 0
fi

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

# 4. Cadena de auditoría de cada departamento
check_audit_chain "$TMP" "$PW"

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
